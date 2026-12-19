// Route-level acceptance for Mistral Vibe live model listing:
//   GET /api/providers/[connectionId|providerId]/models
// Self-isolating: DATA_DIR points at a temp dir so seeding never touches real data.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
const originalFetch = global.fetch;
let GET;
let createProviderConnection;

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "44router-mistral-vibe-"));
  vi.resetModules();
  ({ GET } = await import("@/app/api/providers/[id]/models/route.js"));
  ({ createProviderConnection } = await import("@/models/index.js"));
});

afterAll(() => {
  try {
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  } catch { /* sqlite file handles may linger on Windows */ }
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

beforeEach(() => {
  global.fetch = vi.fn(async () => Response.json({
    models: [
      {
        id: "mistral-medium-latest",
        label: "Mistral Medium 3.5",
        aliases: ["mistral-medium", "mistral-vibe-cli-latest"],
        max_context_length: 262144,
        capabilities: { completion_chat: true, function_calling: true, vision: true },
        parameters: { reasoning: ["none", "high"] },
      },
      {
        id: "zai-glm-5-3-flash-vibe-free",
        label: "GLM 5.3 Flash (Mistral Hosted)",
        aliases: ["zai-glm-5-3-flash"],
        max_context_length: 262144,
        capabilities: { completion_chat: true, vision: true },
        parameters: { reasoning: [] },
      },
      {
        id: "mistral-large-4-0",
        label: "Mistral Large 4",
        aliases: ["mistral-large-4"],
        max_context_length: 1048576,
        capabilities: { completion_chat: true, vision: true },
        requires: { kind: "higher_plan" },
      },
    ],
  }));
});

afterEach(() => {
  global.fetch = originalFetch;
});

async function seedConnection(overrides = {}) {
  return createProviderConnection({
    provider: "mistral-vibe",
    authType: "oauth",
    accessToken: `mstr-secret-${Date.now()}`,
    name: `Mistral Vibe test ${Math.random()}`,
    providerSpecificData: { authMethod: "mistral-vibe-pkce" },
    testStatus: "active",
    ...overrides,
  });
}

async function requestModels(id) {
  const req = new Request(`http://localhost/api/providers/${id}/models`);
  return GET(req, { params: Promise.resolve({ id }) });
}

describe("GET /api/providers/[id]/models for mistral-vibe", () => {
  it("returns flattened Vibe catalog models for a connection id", async () => {
    const conn = await seedConnection();
    const res = await requestModels(conn.id);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.provider).toBe("mistral-vibe");
    expect(data.connectionId).toBe(conn.id);
    expect(data.models.map((m) => m.id)).toEqual([
      "mistral-medium-latest",
      "mistral-medium",
      "mistral-vibe-cli-latest",
      "zai-glm-5-3-flash-vibe-free",
      "zai-glm-5-3-flash",
    ]);
    expect(data.models.every((m) => m.kind === "llm")).toBe(true);
    expect(data.models.map((m) => m.id)).not.toContain("mistral-large-4-0");
    expect(data.models[0]).toMatchObject({
      name: "Mistral Medium 3.5",
      isVL: true,
      isReasoning: true,
      contextLength: 262144,
    });
    expect(data.models[1]).toMatchObject({ aliasOf: "mistral-medium-latest", kind: "llm" });
    expect(data.models[3]).toMatchObject({ isReasoning: false });
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.mistral.ai/v1/model-catalog?surface=vibe-code",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: expect.stringMatching(/^Bearer mstr-secret-/),
          "User-Agent": expect.stringContaining("Mistral-Vibe"),
        }),
      }),
    );
    expect(JSON.stringify(data)).not.toContain("mstr-secret-");
  });

  it("resolves an active connection when given the provider id", async () => {
    await seedConnection();
    const res = await requestModels("mistral-vibe");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.provider).toBe("mistral-vibe");
    expect(typeof data.connectionId).toBe("string");
    expect(data.connectionId.length).toBeGreaterThan(0);
    expect(data.models.length).toBeGreaterThan(0);
  });

  it("returns a clear JSON error when upstream rejects the key", async () => {
    global.fetch = vi.fn(async () => Response.json(
      { message: "Unauthorized" },
      { status: 401 },
    ));
    const conn = await seedConnection();
    const res = await requestModels(conn.id);
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error).toContain("Failed to fetch models: 401");
    expect(data.error).toContain("Unauthorized");
    expect(data.status).toBe(401);
  });

  it("does not crash for unknown ids or providers without connections", async () => {
    const unknown = await requestModels("00000000-0000-0000-0000-000000000000");
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).error).toBe("Connection not found");

    const noConn = await requestModels("together");
    expect(noConn.status).toBe(404);
    const body = await noConn.json();
    expect(body.error).toMatch(/No connection found for provider together/);
  });
});
