// Mistral Vibe sign-in flow (PKCE, no OAuth client registration):
//   1. POST console.mistral.ai/api/vibe/sign-in {code_challenge, method:S256}
//      -> {process_id, sign_in_url, poll_url, expires_at}
//   2. User approves in browser at sign_in_url.
//   3. GET poll_url (>=15s cadence; faster polling triggers 429)
//      -> pending | completed {exchange_token} | expired/denied/error
//   4. POST /api/vibe/sign-in/{process_id}/exchange {exchange_token, code_verifier}
//      -> {api_key: "mstr..."} (Mistral API key billed on the Vibe allowance)
// Sessions are server-side; the verifier never leaves the server. Each
// sign-in saves a separate connection so multiple accounts work natively.
import { generatePKCE } from "./utils/pkce.js";
import { createProviderConnection, updateProviderConnection, getProviderConnectionById, getProviderConnections } from "@/models";

const CONSOLE_API = "https://console.mistral.ai/api";
const POLL_INTERVAL_MS = 15000;
const RATE_LIMIT_BACKOFF_MS = 30000;
const MAX_CONSECUTIVE_POLL_ERRORS = 3;
const SESSION_TTL_MS = 20 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;

const store = (globalThis.__mistralVibeSessions ??= new Map());

function pruneSessions() {
  const now = Date.now();
  for (const [state, s] of store) {
    if (now - s.createdAt > SESSION_TTL_MS + 5 * 60 * 1000) store.delete(state);
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-json */ }
  return { res, data, text };
}

export async function startMistralVibeSignIn({ reconnectConnectionId } = {}) {
  pruneSessions();
  const { codeVerifier, codeChallenge, state } = generatePKCE(64);
  const { res, data } = await fetchJson(`${CONSOLE_API}/vibe/sign-in`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ code_challenge: codeChallenge, code_challenge_method: "S256" }),
  });
  if (!res.ok || !data?.process_id || !data?.sign_in_url || !data?.poll_url) {
    throw new Error(`Mistral sign-in start failed (${res.status})`);
  }
  const expiresAt = data.expires_at && !Number.isNaN(Date.parse(data.expires_at))
    ? Date.parse(data.expires_at)
    : Date.now() + SESSION_TTL_MS;
  store.set(state, {
    codeVerifier,
    processId: data.process_id,
    pollUrl: data.poll_url,
    expiresAt,
    createdAt: Date.now(),
    nextPollAt: Date.now(),
    status: "pending",
    polling: false,
    consecutiveErrors: 0,
    lastLogKey: null,
    reconnectConnectionId: reconnectConnectionId || null,
    connectionId: null,
    name: null,
  });
  return { authUrl: data.sign_in_url, state };
}

async function saveConnection(session, apiKey) {
  const tokenFields = {
    provider: "mistral-vibe",
    authType: "oauth",
    accessToken: apiKey,
    refreshToken: null,
    expiresAt: null,
    providerSpecificData: { authMethod: "mistral-vibe-pkce" },
    testStatus: "active",
  };
  if (session.reconnectConnectionId) {
    const existing = await getProviderConnectionById(String(session.reconnectConnectionId));
    if (!existing || existing.provider !== "mistral-vibe") {
      throw new Error("Connection to reconnect not found for this provider");
    }
    return updateProviderConnection(existing.id, tokenFields);
  }
  // Never dedupe: every sign-in is a distinct Mistral account.
  const existing = await getProviderConnections({ provider: "mistral-vibe" });
  const name = `Mistral Vibe #${existing.length + 1}`;
  return createProviderConnection({
    ...tokenFields,
    name,
    displayName: name,
  });
}

// Log only on state transitions (session status + HTTP status, never secrets).
function logPoll(session, key, httpStatus) {
  if (session.lastLogKey === key) return;
  session.lastLogKey = key;
  console.log(`[mistral-vibe] status=${session.status} http=${httpStatus ?? "none"}`);
}

async function pollUpstream(session) {
  if (session.status === "done" || session.status === "error") return;
  if (Date.now() > session.expiresAt) {
    session.status = "error";
    session.error = "Mistral sign-in expired; start again";
    return;
  }
  if (session.polling || Date.now() < session.nextPollAt) return;
  session.polling = true;
  let stage = "poll";
  try {
    const { res, data } = await fetchJson(session.pollUrl, { method: "GET", headers: { Accept: "application/json" } });
    if (res.status === 429) {
      session.nextPollAt = Date.now() + RATE_LIMIT_BACKOFF_MS;
      logPoll(session, "poll-429", res.status);
      return;
    }
    if (res.status === 410 || data?.status === "expired") {
      session.status = "error";
      session.error = "Mistral sign-in expired; start again";
      logPoll(session, "expired", res.status);
      return;
    }
    if (!res.ok) {
      session.consecutiveErrors = (session.consecutiveErrors || 0) + 1;
      logPoll(session, `poll-http-${res.status}`, res.status);
      if (session.consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        session.status = "error";
        session.error = `Mistral sign-in poll failed (HTTP ${res.status})`;
        return;
      }
      session.nextPollAt = Date.now() + POLL_INTERVAL_MS;
      return;
    }
    session.consecutiveErrors = 0;
    const status = data?.status;
    if (status === "denied") {
      session.status = "error";
      session.error = "Mistral sign-in was denied";
      logPoll(session, "denied", res.status);
      return;
    }
    if (status === "error") {
      session.status = "error";
      session.error = "Mistral sign-in failed";
      logPoll(session, "upstream-error", res.status);
      return;
    }
    if (status !== "completed") {
      session.nextPollAt = Date.now() + POLL_INTERVAL_MS;
      logPoll(session, "pending", res.status);
      return;
    }
    const exchangeToken = data?.exchange_token;
    if (!exchangeToken) {
      session.status = "error";
      session.error = "Mistral sign-in returned no exchange token";
      logPoll(session, "no-exchange-token", res.status);
      return;
    }
    stage = "exchange";
    const ex = await fetchJson(`${CONSOLE_API}/vibe/sign-in/${encodeURIComponent(session.processId)}/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ exchange_token: exchangeToken, code_verifier: session.codeVerifier }),
    });
    const apiKey = ex.data?.api_key;
    if (!ex.res.ok || typeof apiKey !== "string" || !apiKey.trim()) {
      session.status = "error";
      session.error = `Mistral key exchange failed (${ex.res.status})`;
      logPoll(session, `exchange-http-${ex.res.status}`, ex.res.status);
      return;
    }
    const vibeKey = apiKey.trim();
    // The exchange must yield a Vibe key (plan_type CHAT). A Studio API key
    // cannot use the Vibe allowance; refuse it instead of saving a broken row.
    try {
      const who = await fetchJson("https://console.mistral.ai/api/vibe/whoami", {
        method: "GET",
        headers: { Authorization: `Bearer ${vibeKey}`, Accept: "application/json" },
      });
      if (who.res.ok && who.data && (who.data.is_vibe_api_key === false || (who.data.plan_type && who.data.plan_type !== "CHAT"))) {
        session.status = "error";
        session.error = "Mistral returned a non-Vibe API key; only Vibe sign-in keys can use the Vibe allowance";
        logPoll(session, "exchange-not-vibe", who.res.status);
        return;
      }
    } catch { /* whoami is best-effort; save the exchanged key */ }
    const connection = await saveConnection(session, vibeKey);
    session.codeVerifier = null;
    session.status = "done";
    session.connectionId = connection.id;
    session.name = connection.name || connection.displayName || null;
    logPoll(session, "done", res.status);
  } catch (err) {
    if (stage === "exchange") {
      session.status = "error";
      session.error = "Mistral key exchange failed";
      logPoll(session, "exchange-exception", null);
      return;
    }
    // Network hiccup / timeout: count toward the failure threshold, keep
    // pending until then and retry on the next allowed poll.
    session.consecutiveErrors = (session.consecutiveErrors || 0) + 1;
    logPoll(session, `poll-net-${err?.name || "Error"}`, null);
    if (session.consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
      session.status = "error";
      session.error = `Mistral sign-in poll failed: ${err?.message || "network error"}`;
      return;
    }
    session.nextPollAt = Date.now() + POLL_INTERVAL_MS;
  } finally {
    session.polling = false;
  }
}

export async function getMistralVibeSessionStatus(state, options = {}) {
  const session = state ? store.get(state) : null;
  if (!session) return { status: "unknown" };
  // options.force asks for an immediate client check, but the upstream cadence
  // gate (session.nextPollAt, strictly >=15s) still applies to every poll.
  void options;
  await pollUpstream(session);
  if (session.status === "done") {
    return { status: "done", connectionId: session.connectionId, name: session.name };
  }
  if (session.status === "error") {
    return { status: "error", error: session.error || "Mistral sign-in failed" };
  }
  const now = Date.now();
  return {
    status: "pending",
    nextPollAt: session.nextPollAt,
    retryAfterMs: Math.max(0, session.nextPollAt - now),
  };
}

export function clearMistralVibeSession(state) {
  if (state) store.delete(state);
}
