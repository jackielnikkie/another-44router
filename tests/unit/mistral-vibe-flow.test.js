import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const dbMock = vi.hoisted(() => ({
  createProviderConnection: vi.fn(async (data) => ({ id: "conn-new", ...data })),
  updateProviderConnection: vi.fn(async (id, data) => ({ id, provider: "mistral-vibe", ...data })),
  getProviderConnectionById: vi.fn(async () => null),
  getProviderConnections: vi.fn(async () => []),
}));

vi.mock("@/models", () => dbMock);

const flow = await import("../../src/lib/oauth/mistralVibeFlow.js");

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

describe("Mistral Vibe sign-in flow", () => {
  let now;
  let nowSpy;

  beforeEach(() => {
    now = 1_700_000_000_000;
    nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.clearAllMocks();
    dbMock.getProviderConnections.mockResolvedValue([]);
    dbMock.getProviderConnectionById.mockResolvedValue(null);
  });

  afterEach(() => {
    nowSpy.mockRestore();
  });

  async function startWith(fetchMock) {
    global.fetch = fetchMock;
    const res = await flow.startMistralVibeSignIn();
    return res;
  }

  it("starts sign-in with PKCE and polls/exchanges into a saved connection", async () => {
    const calls = [];
    global.fetch = vi.fn(async (url, options) => {
      calls.push({ url: String(url), options });
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in") && options?.method === "POST") {
        const body = JSON.parse(options.body);
        expect(body.code_challenge_method).toBe("S256");
        expect(body.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
        return jsonResponse({
          process_id: "proc-1",
          sign_in_url: "https://console.mistral.ai/sign-in?x=1",
          poll_url: "https://console.mistral.ai/api/vibe/sign-in/poll/tok",
          expires_at: new Date(now + 20 * 60 * 1000).toISOString(),
        });
      }
      if (u.endsWith("/poll/tok")) return jsonResponse({ status: "pending" });
      throw new Error(`unexpected url ${u}`);
    });
    const authUrl = await flow.startMistralVibeSignIn();
    expect(authUrl.authUrl).toContain("console.mistral.ai/sign-in");
    expect(authUrl.state).toBeTruthy();
    // verifier never leaves server
    expect(JSON.stringify(authUrl)).not.toContain("codeVerifier");
    const pollCountBefore = calls.filter((c) => c.url.endsWith("/poll/tok")).length;
    expect(pollCountBefore).toBe(0);

    const pending = await flow.getMistralVibeSessionStatus(authUrl.state);
    expect(pending.status).toBe("pending");
    const pollCountAfter = calls.filter((c) => c.url.endsWith("/poll/tok")).length;
    expect(pollCountAfter).toBe(1);

    // Immediate second status must not hit upstream (15s cadence).
    const gated = await flow.getMistralVibeSessionStatus(authUrl.state);
    expect(gated.status).toBe("pending");
    expect(calls.filter((c) => c.url.endsWith("/poll/tok")).length).toBe(1);

    // After 15s, poll returns completed + exchange_token; exchange returns the API key.
    now += 16000;
    let exchangeBody = null;
    global.fetch = vi.fn(async (url, options) => {
      const u = String(url);
      if (u.endsWith("/poll/tok")) return jsonResponse({ status: "completed", exchange_token: "ex-1" });
      if (u.includes("/vibe/sign-in/proc-1/exchange")) {
        exchangeBody = JSON.parse(options.body);
        return jsonResponse({ api_key: "mstr-secret-key" });
      }
      throw new Error(`unexpected url ${u}`);
    });
    const done = await flow.getMistralVibeSessionStatus(authUrl.state);
    expect(done.status).toBe("done");
    expect(exchangeBody.exchange_token).toBe("ex-1");
    expect(exchangeBody.code_verifier).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(dbMock.createProviderConnection).toHaveBeenCalledTimes(1);
    const saved = dbMock.createProviderConnection.mock.calls[0][0];
    expect(saved).toMatchObject({
      provider: "mistral-vibe",
      authType: "oauth",
      accessToken: "mstr-secret-key",
      testStatus: "active",
    });
    expect(saved.name).toBe("Mistral Vibe #1");
  });

  it("numbers additional accounts separately for multi-account use", async () => {
    dbMock.getProviderConnections.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    const authUrl = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-2",
          sign_in_url: "https://console.mistral.ai/sign-in?x=2",
          poll_url: "https://console.mistral.ai/poll/tok2",
        });
      }
      if (u.endsWith("/poll/tok2")) return jsonResponse({ status: "completed", exchange_token: "ex-2" });
      if (u.includes("/exchange")) return jsonResponse({ api_key: "mstr-second" });
      throw new Error(`unexpected ${u}`);
    }));
    const status = await flow.getMistralVibeSessionStatus(authUrl.state);
    expect(status.status).toBe("done");
    expect(dbMock.createProviderConnection.mock.calls[0][0].name).toBe("Mistral Vibe #3");
    expect(dbMock.createProviderConnection.mock.calls[0][0].email).toBeUndefined();
  });

  it("handles denied and expired sign-ins as errors", async () => {
    const denied = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-3",
          sign_in_url: "https://console.mistral.ai/sign-in?x=3",
          poll_url: "https://console.mistral.ai/poll/deny",
        });
      }
      return jsonResponse({ status: "denied" });
    }));
    const deniedStatus = await flow.getMistralVibeSessionStatus(denied.state);
    expect(deniedStatus).toEqual({ status: "error", error: "Mistral sign-in was denied" });

    const expired = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-4",
          sign_in_url: "https://console.mistral.ai/sign-in?x=4",
          poll_url: "https://console.mistral.ai/poll/exp",
          expires_at: new Date(now - 1000).toISOString(),
        });
      }
      throw new Error("should not poll expired session");
    }));
    const expiredStatus = await flow.getMistralVibeSessionStatus(expired.state);
    expect(expiredStatus.status).toBe("error");
    expect(expiredStatus.error).toMatch(/expired/i);
  });

  it("backs off on HTTP 429 without failing the sign-in", async () => {
    let pollCalls = 0;
    const session = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-5",
          sign_in_url: "https://console.mistral.ai/sign-in?x=5",
          poll_url: "https://console.mistral.ai/poll/429",
        });
      }
      pollCalls++;
      return jsonResponse({ error: "rate_limited" }, 429);
    }));
    const first = await flow.getMistralVibeSessionStatus(session.state);
    expect(first.status).toBe("pending");
    expect(first.retryAfterMs).toBe(30000);
    now += 16000; // >15s but <30s backoff
    const backoff = await flow.getMistralVibeSessionStatus(session.state);
    expect(backoff.status).toBe("pending");
    expect(backoff.retryAfterMs).toBe(14000);
    expect(pollCalls).toBe(1);
    now += 15000;
    expect((await flow.getMistralVibeSessionStatus(session.state)).status).toBe("pending");
    expect(pollCalls).toBe(2);
  });

  it("returns retryAfterMs/nextPollAt and gates forced checks to >=15s", async () => {
    let pollCalls = 0;
    const session = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-6",
          sign_in_url: "https://console.mistral.ai/sign-in?x=6",
          poll_url: "https://console.mistral.ai/poll/timing",
        });
      }
      pollCalls++;
      return jsonResponse({ status: "pending" });
    }));
    const t0 = now;
    const first = await flow.getMistralVibeSessionStatus(session.state);
    expect(first).toEqual({ status: "pending", nextPollAt: t0 + 15000, retryAfterMs: 15000 });
    expect(pollCalls).toBe(1);

    now = t0 + 5000;
    const gated = await flow.getMistralVibeSessionStatus(session.state, { force: true });
    expect(gated).toEqual({ status: "pending", nextPollAt: t0 + 15000, retryAfterMs: 10000 });
    expect(pollCalls).toBe(1);

    now = t0 + 15000;
    const second = await flow.getMistralVibeSessionStatus(session.state, { force: true });
    expect(second).toEqual({ status: "pending", nextPollAt: t0 + 30000, retryAfterMs: 15000 });
    expect(pollCalls).toBe(2);
  });

  it("fails after consecutive non-OK poll responses", async () => {
    let pollCalls = 0;
    const statuses = [500, 502, 500];
    const session = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-7",
          sign_in_url: "https://console.mistral.ai/sign-in?x=7",
          poll_url: "https://console.mistral.ai/poll/err",
        });
      }
      const status = statuses[pollCalls++] ?? 500;
      return jsonResponse({ error: "upstream" }, status);
    }));
    expect((await flow.getMistralVibeSessionStatus(session.state)).status).toBe("pending");
    now += 15000;
    expect((await flow.getMistralVibeSessionStatus(session.state)).status).toBe("pending");
    now += 15000;
    const failed = await flow.getMistralVibeSessionStatus(session.state);
    expect(failed.status).toBe("error");
    expect(failed.error).toContain("HTTP 500");
    expect(pollCalls).toBe(3);
  });

  it("fails after repeated network exceptions during polling", async () => {
    let pollCalls = 0;
    const session = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-8",
          sign_in_url: "https://console.mistral.ai/sign-in?x=8",
          poll_url: "https://console.mistral.ai/poll/net",
        });
      }
      pollCalls++;
      throw new TypeError("fetch failed");
    }));
    expect((await flow.getMistralVibeSessionStatus(session.state)).status).toBe("pending");
    now += 15000;
    expect((await flow.getMistralVibeSessionStatus(session.state)).status).toBe("pending");
    now += 15000;
    const failed = await flow.getMistralVibeSessionStatus(session.state);
    expect(failed.status).toBe("error");
    expect(failed.error).toMatch(/fetch failed/);
    expect(pollCalls).toBe(3);
  });

  it("refuses an exchanged key that is not a Vibe key", async () => {
    const session = await startWith(vi.fn(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/vibe/sign-in")) {
        return jsonResponse({
          process_id: "proc-9",
          sign_in_url: "https://console.mistral.ai/sign-in?x=9",
          poll_url: "https://console.mistral.ai/poll/nonvibe",
        });
      }
      if (u.endsWith("/poll/nonvibe")) return jsonResponse({ status: "completed", exchange_token: "ex-9" });
      if (u.includes("/exchange")) return jsonResponse({ api_key: "studio-api-key" });
      if (u.endsWith("/api/vibe/whoami")) {
        return jsonResponse({ plan_type: "API", is_vibe_api_key: false });
      }
      throw new Error(`unexpected ${u}`);
    }));
    const status = await flow.getMistralVibeSessionStatus(session.state);
    expect(status.status).toBe("error");
    expect(status.error).toMatch(/non-Vibe/i);
    expect(dbMock.createProviderConnection).not.toHaveBeenCalled();
  });

  it("returns unknown for an unknown state", async () => {
    expect(await flow.getMistralVibeSessionStatus("nope")).toEqual({ status: "unknown" });
  });
});
