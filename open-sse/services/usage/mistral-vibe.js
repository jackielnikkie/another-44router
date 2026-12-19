/**
 * Mistral Vibe usage — Vibe allowance comes from the same billing endpoints the
 * Vibe CLI uses:
 *   GET /v1/billing/budget        -> vibe_budget / api_budget windows
 *   GET /v1/billing/subscription  -> plan name / payg flags
 * Auth: the sign-in exchange Vibe key as Bearer + Vibe User-Agent.
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { MISTRAL_VIBE_USER_AGENT } from "../../utils/mistralVibeWire.js";
import { parseResetTime, toFiniteNumber } from "./shared.js";

const API_BASE = "https://api.mistral.ai/v1";

function percentWindow(pool) {
  if (!pool || typeof pool !== "object") return null;
  const raw = Number(pool.usage_percentage);
  if (!Number.isFinite(raw)) return null;
  const usedPct = Math.max(0, Math.min(100, raw));
  const budget = toFiniteNumber(pool.initial_budget, 0);
  const currency = pool.currency || "USD";
  // Show money when the window carries a budget (0 / 10 USD), else percent.
  const total = budget > 0 ? Math.round(budget * 100) / 100 : 100;
  const used = budget > 0 ? Math.round(((budget * usedPct) / 100) * 100) / 100 : Math.round(usedPct * 100) / 100;
  return {
    used,
    total,
    remainingPercentage: Math.max(0, Math.round(100 - usedPct)),
    resetAt: parseResetTime(pool.reset_at),
    unlimited: false,
    ...(budget > 0 ? { unit: currency, currency, initialBudget: total } : {}),
  };
}

/**
 * @param {string|null|undefined} credential - Vibe API key (accessToken from sign-in)
 * @param {object|null} proxyOptions
 */
export async function getMistralVibeUsage(credential = null, proxyOptions = null) {
  if (!credential || typeof credential !== "string" || !credential.trim()) {
    return { message: "Mistral Vibe sign-in not available. Sign in with Mistral to view usage." };
  }

  const headers = {
    Authorization: `Bearer ${credential.trim()}`,
    Accept: "application/json",
    "User-Agent": MISTRAL_VIBE_USER_AGENT,
  };

  try {
    const readJson = async (path) => {
      const res = await proxyAwareFetch(`${API_BASE}${path}`, { method: "GET", headers }, proxyOptions);
      return { res };
    };
    const [budgetRead, subRead] = await Promise.all([
      readJson("/billing/budget"),
      readJson("/billing/subscription").catch(() => ({ res: null })),
    ]);
    const response = budgetRead.res;

    if (response.status === 401 || response.status === 403) {
      return {
        plan: "Mistral Vibe",
        message: "Mistral Vibe authentication expired. Please sign in again.",
      };
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        plan: "Mistral Vibe",
        message: `Mistral Vibe usage API error (${response.status})${errText ? `: ${errText.slice(0, 120)}` : ""}`,
      };
    }

    const budget = await response.json().catch(() => null);
    const subscription = subRead.res?.ok ? await subRead.res.json().catch(() => null) : null;

    const quotas = {};
    const vibe = percentWindow(budget?.vibe_budget);
    if (vibe) quotas["Vibe allowance"] = vibe;
    const api = percentWindow(budget?.api_budget);
    if (api && toFiniteNumber(budget?.api_budget?.initial_budget, 0) > 0) {
      quotas["API allowance"] = api;
    }

    if (Object.keys(quotas).length === 0) {
      return {
        plan: "Mistral Vibe",
        message: "Mistral Vibe connected. Billing budget was not reported for this account.",
        quotas: {},
      };
    }

    const planName = typeof subscription?.plan_name === "string" ? subscription.plan_name.toUpperCase() : "";
    return {
      plan: "Mistral Vibe",
      ...(planName ? { planName } : {}),
      quotas,
    };
  } catch (error) {
    return { message: `Mistral Vibe usage error: ${error.message}` };
  }
}
