import { describe, it, expect } from "vitest";
import {
  applyMistralVibeWire,
  buildMistralVibeMetadata,
  MISTRAL_VIBE_USER_AGENT,
} from "../../open-sse/utils/mistralVibeWire.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { stripUnsupportedParams } from "../../open-sse/translator/concerns/paramSupport.js";

const BASE_BODY = {
  model: "mistral-medium-latest",
  messages: [
    { role: "user", content: "hello" },
    { role: "assistant", content: "hi", reasoning_content: "secret chain", reasoning: "alt" },
    { role: "user", content: "next" },
  ],
  stream: false,
};

describe("Mistral Vibe wire shaping", () => {
  it("injects Vibe billing metadata so usage hits the Vibe allowance", () => {
    const body = applyMistralVibeWire(BASE_BODY, { connectionId: "conn-1" });
    expect(body.metadata).toMatchObject({
      agent_entrypoint: "cli",
      client_name: "vibe_client",
      call_source: "vibe_code",
      host_kind: "local",
      call_type: "main_call",
    });
    expect(body.metadata.agent_version).toBeTruthy();
    expect(body.metadata.session_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.metadata.message_id).toMatch(/^user-turn-[0-9a-f]{32}$/);
    expect(body.metadata.os).toBeTruthy();
    expect(body.metadata.arch).toBeTruthy();
  });

  it("keeps caller metadata extras but forces the billing markers", () => {
    const body = applyMistralVibeWire(
      {
        ...BASE_BODY,
        metadata: { custom: "keep", call_source: "api", client_name: "other", session_id: "custom-session" },
      },
      {},
    );
    expect(body.metadata.custom).toBe("keep");
    expect(body.metadata.session_id).toBe("custom-session");
    expect(body.metadata.call_source).toBe("vibe_code");
    expect(body.metadata.client_name).toBe("vibe_client");
  });

  it("strips reasoning fields and strict-schema-rejected params", () => {
    const body = applyMistralVibeWire(
      {
        ...BASE_BODY,
        thinking: { type: "enabled" },
        store: false,
        prompt_cache_key: "k",
        stream_options: { include_usage: true },
        client_metadata: { a: 1 },
      },
      {},
    );
    expect(body.thinking).toBeUndefined();
    expect(body.store).toBeUndefined();
    expect(body.prompt_cache_key).toBeUndefined();
    expect(body.stream_options).toBeUndefined();
    expect(body.client_metadata).toBeUndefined();
    expect(body.messages[1].reasoning_content).toBeUndefined();
    expect(body.messages[1].reasoning).toBeUndefined();
    expect(body.messages[1].content).toBe("hi");
    // non-assistant messages carry no reasoning fields
    expect(body.messages[0].content).toBe("hello");
  });

  it("sets temperature/top_p defaults expected by the Vibe client", () => {
    const cold = applyMistralVibeWire({ ...BASE_BODY, temperature: 0 }, {});
    expect(cold.top_p).toBe(1);
    const plain = applyMistralVibeWire(BASE_BODY, {});
    expect(plain.temperature).toBe(1);
  });

  it("derives call_type from the last message role and stable session id", () => {
    const secondary = buildMistralVibeMetadata(
      { messages: [{ role: "user", content: "x" }, { role: "tool", content: "y" }] },
      { connectionId: "conn-1" },
    );
    expect(secondary.call_type).toBe("secondary_call");
    const a = buildMistralVibeMetadata(BASE_BODY, { connectionId: "conn-1" });
    const b = buildMistralVibeMetadata(BASE_BODY, { connectionId: "conn-1" });
    expect(a.session_id).toBe(b.session_id);
  });

  it("executor transformRequest + buildHeaders apply the Vibe wire", () => {
    const executor = new DefaultExecutor("mistral-vibe");
    const credentials = { accessToken: "mstr_vibe", connectionId: "conn-1" };
    const transformed = executor.transformRequest("mistral-medium-latest", BASE_BODY, false, credentials);
    expect(transformed.metadata.call_source).toBe("vibe_code");
    expect(transformed.messages[1].reasoning_content).toBeUndefined();
    const headers = executor.buildHeaders(credentials, false, "https://api.mistral.ai/v1/chat/completions", "mistral-medium-latest", transformed);
    expect(headers["User-Agent"]).toBe(MISTRAL_VIBE_USER_AGENT);
    expect(headers["x-affinity"]).toBe(transformed.metadata.session_id);
    expect(headers.Authorization).toBe("Bearer mstr_vibe");
  });

  it("paramSupport strips Vibe-incompatible fields", () => {
    const body = stripUnsupportedParams("mistral-vibe", "mistral-medium-latest", {
      ...BASE_BODY,
      thinking: {},
      stream_options: {},
      messages: [{ role: "assistant", content: "x", reasoning_content: "y" }],
    });
    expect(body.thinking).toBeUndefined();
    expect(body.stream_options).toBeUndefined();
    expect(body.messages[0].reasoning_content).toBeUndefined();
  });
});
