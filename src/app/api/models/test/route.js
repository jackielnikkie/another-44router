import { NextResponse } from "next/server";
import { pingModelByKind } from "./ping";

// POST /api/models/test - Ping a single model via internal completions or embeddings
export async function POST(request) {
  const startedAt = Date.now();
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, latencyMs: 0, error: "Invalid JSON body", status: 400 },
      { status: 400 }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { ok: false, latencyMs: 0, error: "Invalid request body", status: 400 },
      { status: 400 }
    );
  }

  const { model, kind } = body;
  if (typeof model !== "string" || !model.trim()) {
    return NextResponse.json(
      { ok: false, latencyMs: 0, error: "Model required", status: 400 },
      { status: 400 }
    );
  }
  if (kind !== undefined && kind !== null && typeof kind !== "string") {
    return NextResponse.json(
      { ok: false, latencyMs: 0, error: "Invalid model kind", status: 400 },
      { status: 400 }
    );
  }

  try {
    const result = await pingModelByKind(model.trim(), kind || "llm");
    const latencyMs = typeof result?.latencyMs === "number" && Number.isFinite(result.latencyMs)
      ? result.latencyMs
      : Date.now() - startedAt;
    const status = typeof result?.status === "number" ? result.status : null;
    const ok = result?.ok === true;
    return NextResponse.json({
      ...result,
      ok,
      latencyMs,
      error: ok ? null : (result?.error || "Model not reachable"),
      status,
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err?.message || "Model test failed",
      status: 500,
    }, { status: 500 });
  }
}
