import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/localDb", () => ({
  getApiKeys: vi.fn(async () => [{ key: "test-key", isActive: true }]),
}));
vi.mock("@/shared/constants/config", () => ({ UPDATER_CONFIG: { appPort: 4444 } }));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: vi.fn(async () => "cli-token"),
}));
vi.mock("next/server", () => ({
  NextResponse: {
    json(body, init = {}) {
      return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  },
}));

const { pingModelByKind } = await import("../../src/app/api/models/test/ping.js");
const { POST } = await import("../../src/app/api/models/test/route.js");

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("pingModelByKind latency", () => {
  let fetchMock;
  let nowSpy;
  let now;

  beforeEach(() => {
    now = 1000;
    nowSpy = vi.spyOn(Date, "now").mockImplementation(() => {
      now += 5;
      return now;
    });
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    nowSpy.mockRestore();
  });

  it.each([
    ["llm", () => jsonResponse({ choices: [{ message: { content: "hi" } }] }), "/api/v1/chat/completions"],
    ["embedding", () => jsonResponse({ data: [{ embedding: [0.1] }] }), "/api/v1/embeddings"],
    ["image", () => jsonResponse({ data: [{ b64_json: "abc" }] }), "/api/v1/images/generations"],
    ["stt", () => jsonResponse({ text: "hello" }), "/api/v1/audio/transcriptions"],
    ["tts", () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }), "/api/v1/audio/speech"],
    ["systemone", () => jsonResponse({ answers: { probe: true } }), "/api/v1/systemone"],
  ])("returns latencyMs for %s", async (kind, makeResponse, expectedPath) => {
    fetchMock.mockResolvedValue(makeResponse());
    const result = await pingModelByKind("mistral-vibe/mistral-medium-latest", kind, "http://127.0.0.1:4444");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(expectedPath),
      expect.any(Object),
    );
    expect(result.ok).toBe(true);
    expect(result.error).toBeNull();
    expect(typeof result.latencyMs).toBe("number");
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.status).toBe(200);
  });

  it("returns latencyMs on upstream HTTP failures", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { message: "bad model" } }, 502));
    const result = await pingModelByKind("mistral-vibe/nope", "llm", "http://127.0.0.1:4444");
    expect(result.ok).toBe(false);
    expect(result.status).toBe(502);
    expect(result.error).toBe("HTTP 502: bad model");
    expect(typeof result.latencyMs).toBe("number");
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe("POST /api/models/test consistency + validation", () => {
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns consistent shape with latencyMs/status", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ choices: [{ message: { content: "hi" } }] }));
    const res = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mistral-vibe/mistral-medium-latest" }),
    }));
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, error: null, status: 200 });
    expect(typeof body.latencyMs).toBe("number");
    expect(body.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("rejects missing model with consistent JSON shape", async () => {
    const res = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      ok: false,
      latencyMs: 0,
      error: "Model required",
      status: 400,
    });
  });

  it("rejects invalid JSON and non-string model/kind", async () => {
    const badJson = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      body: "{",
    }));
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ ok: false, error: "Invalid JSON body", status: 400 });

    const badModel = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: 123 }),
    }));
    expect(badModel.status).toBe(400);
    expect(await badModel.json()).toMatchObject({ ok: false, status: 400 });

    const badKind = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mistral-vibe/x", kind: 42 }),
    }));
    expect(badKind.status).toBe(400);
    expect(await badKind.json()).toMatchObject({ ok: false, status: 400 });
  });

  it("returns consistent 500 shape when the internal call throws", async () => {
    fetchMock.mockRejectedValue(new Error("connect ECONNREFUSED"));
    const res = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "mistral-vibe/mistral-medium-latest" }),
    }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, error: "connect ECONNREFUSED", status: 500 });
    expect(typeof body.latencyMs).toBe("number");
  });
});
