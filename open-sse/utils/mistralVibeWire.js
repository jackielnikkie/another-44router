// Mistral Vibe request shaping: the Vibe client identity is the billing switch.
// Without it Mistral bills an account's API allowance (Free = 0) and answers 402
// billing_no_api_budget_configured; with it the Vibe allowance is billed.
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";

export const MISTRAL_VIBE_VERSION = "3.2.4";
export const MISTRAL_VIBE_USER_AGENT = `mistral-client-python/Mistral-Vibe/${MISTRAL_VIBE_VERSION}`;

function hashHex(value, len = 32) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, len);
}

function detectTerminal() {
  const env = process.env;
  if (env.WT_SESSION) return "windows_terminal";
  if (env.TERM_PROGRAM) {
    const map = {
      vscode: "vscode",
      iTerm: "iterm2",
      "iTerm.app": "iterm2",
      Apple_Terminal: "apple_terminal",
      Hyper: "hyper",
      vscode_vscode: "vscode",
      Cursor: "cursor",
    };
    if (map[env.TERM_PROGRAM]) return map[env.TERM_PROGRAM];
  }
  if (env.JETBRAINS_IDE) return "jetbrains";
  if (env.KITTY_WINDOW_ID) return "kitty";
  if (env.WEZTERM_PANE) return "wezterm";
  if (env.GHOSTTY_RESOURCES_DIR) return "ghostty";
  if (env.ALACRITTY_SOCKET) return "alacritty";
  return "unknown";
}

function lastUserMessage(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") return messages[i];
  }
  return null;
}

function messageText(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  try {
    return JSON.stringify(message.content ?? "");
  } catch {
    return String(message.content ?? "");
  }
}

export function deriveSessionId(body, credentials) {
  const existing = body?.metadata?.session_id;
  if (typeof existing === "string" && existing) return existing;
  const user = lastUserMessage(body);
  const text = messageText(user);
  if (!text) return randomUUID();
  const scope = credentials?.connectionId || credentials?.apiKey || credentials?.accessToken || "";
  const h = hashHex(`${scope}:${text}`, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function buildMistralVibeMetadata(body, credentials) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const last = messages[messages.length - 1];
  const user = lastUserMessage(body);
  const sessionId = deriveSessionId(body, credentials);
  const turnSeed = messageText(user) || randomUUID();
  return {
    agent_entrypoint: "cli",
    agent_version: MISTRAL_VIBE_VERSION,
    client_name: "vibe_client",
    client_version: MISTRAL_VIBE_VERSION,
    os: process.platform === "win32" ? "windows" : process.platform,
    arch: process.arch === "x64" ? "amd64" : process.arch === "ia32" ? "386" : process.arch,
    os_version: os.release(),
    version: MISTRAL_VIBE_VERSION,
    terminal_emulator: detectTerminal(),
    session_id: sessionId,
    call_type: last?.role === "user" || !last ? "main_call" : "secondary_call",
    call_source: "vibe_code",
    host_kind: "local",
    message_id: `user-turn-${hashHex(turnSeed, 32)}`,
  };
}

// Shape a final OpenAI chat-completions body into the Vibe wire contract.
export function applyMistralVibeWire(body, credentials) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;

  const callerMeta =
    body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
      ? body.metadata
      : {};
  const attribution = buildMistralVibeMetadata(body, credentials);
  const metadata = {
    ...attribution,
    ...callerMeta,
    // Billing markers always win so caller metadata cannot move the request to
    // the API allowance.
    call_source: "vibe_code",
    client_name: "vibe_client",
    host_kind: "local",
    call_type: attribution.call_type,
    session_id: callerMeta.session_id || attribution.session_id,
    message_id: callerMeta.message_id || attribution.message_id,
  };

  const result = { ...body, metadata };
  if (result.temperature === undefined) result.temperature = 1;
  if (result.temperature === 0 && result.top_p === undefined) result.top_p = 1;
  delete result.thinking;
  delete result.store;
  delete result.prompt_cache_key;
  delete result.stream_options;
  delete result.client_metadata;

  if (Array.isArray(result.messages)) {
    result.messages = result.messages.map((message) => {
      if (!message || message.role !== "assistant") return message;
      if (message.reasoning_content === undefined && message.reasoning === undefined && message.reasoning_details === undefined) {
        return message;
      }
      const { reasoning_content, reasoning, reasoning_details, ...rest } = message;
      return rest;
    });
  }
  return result;
}

export function mistralVibeHeaders(sessionId) {
  const headers = { "User-Agent": MISTRAL_VIBE_USER_AGENT };
  if (sessionId) headers["x-affinity"] = sessionId;
  return headers;
}
