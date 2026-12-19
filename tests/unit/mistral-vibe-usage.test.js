import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const BUDGET_URL = "https://api.mistral.ai/v1/billing/budget";
const SUB_URL = "https://api.mistral.ai/v1/billing/subscription";

const BUDGET = {
  vibe_budget: {
    usage_percentage: 12.5,
    initial_budget: 10,
    currency: "USD",
    reset_at: "2027-01-13T00:00:00Z",
    payg_enabled: false,
  },
  api_budget: {
    usage_percentage: 0,
    initial_budget: 0,
    currency: "USD",
    reset_at: "2027-01-13T00:00:00Z",
  },
};
const SUBSCRIPTION = { plan_name: "FREE", payg_enabled: false, vibe_payg_enabled: false };

function response(body, { status = 200 } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockEndpoints({ budget = BUDGET, subscription = SUBSCRIPTION } = {}) {
  proxyAwareFetch.mockImplementation(async (url) => {
    if (url === BUDGET_URL) return response(budget);
    if (url === SUB_URL) return response(subscription);
    throw new Error(`unexpected url ${url}`);
  });
}

describe("mistral-vibe registry usage flags", () => {
  it("is listed for the quota dashboard (oauth only, not apikey)", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("mistral-vibe");
    expect(USAGE_APIKEY_PROVIDERS).not.toContain("mistral-vibe");
  });
});

describe("getUsageForProvider(mistral-vibe)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads billing budget + subscription with the Vibe key and User-Agent", async () => {
    mockEndpoints();

    const usage = await getUsageForProvider({
      provider: "mistral-vibe",
      authType: "oauth",
      accessToken: "mstr_vibe_key",
    });

    expect(usage.plan).toBe("Mistral Vibe");
    expect(usage.planName).toBe("FREE");
    const urls = proxyAwareFetch.mock.calls.map(([url]) => url).sort();
    expect(urls).toEqual([BUDGET_URL, SUB_URL].sort());
    const [, opts] = proxyAwareFetch.mock.calls.find(([url]) => url === BUDGET_URL);
    expect(opts.headers.Authorization).toBe("Bearer mstr_vibe_key");
    expect(opts.headers["User-Agent"]).toMatch(/Mistral-Vibe/);
  });

  it("maps the vibe budget into a 0-100 remainingPercentage window", async () => {
    mockEndpoints();

    const usage = await getUsageForProvider({
      provider: "mistral-vibe",
      accessToken: "mstr_vibe_key",
    });

    expect(usage.message).toBeUndefined();
    expect(usage.quotas["Vibe allowance"]).toMatchObject({
      used: 1.25,
      total: 10,
      remainingPercentage: 88,
      resetAt: "2027-01-13T00:00:00.000Z",
      unit: "USD",
      currency: "USD",
      initialBudget: 10,
    });
    // API allowance with zero initial budget is hidden.
    expect(usage.quotas["API allowance"]).toBeUndefined();
  });

  it("shows the API allowance when the account has a non-zero API budget", async () => {
    mockEndpoints({
      budget: {
        ...BUDGET,
        api_budget: { usage_percentage: 40, initial_budget: 50, currency: "USD", reset_at: "2027-01-13T00:00:00Z" },
      },
    });

    const usage = await getUsageForProvider({
      provider: "mistral-vibe",
      accessToken: "mstr_vibe_key",
    });

    expect(usage.quotas["API allowance"]).toMatchObject({ used: 20, total: 50, remainingPercentage: 60, unit: "USD" });
  });

  it("handles missing credential and auth errors gracefully", async () => {
    const missing = await getUsageForProvider({ provider: "mistral-vibe" });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(missing.message).toMatch(/sign-in/i);

    proxyAwareFetch.mockResolvedValue(response({ error: "invalid" }, { status: 401 }));
    const auth = await getUsageForProvider({ provider: "mistral-vibe", accessToken: "bad" });
    expect(auth.message).toMatch(/auth/i);
  });

  it("does not throw on network failure", async () => {
    proxyAwareFetch.mockRejectedValue(new Error("connect ECONNREFUSED"));

    const usage = await getUsageForProvider({
      provider: "mistral-vibe",
      accessToken: "mstr_vibe_key",
    });

    expect(usage.message).toMatch(/mistral vibe usage error/i);
  });
});

describe("parseQuotaData(mistral-vibe)", () => {
  it("forwards remainingPercentage and resetAt for the dashboard table", () => {
    const rows = parseQuotaData("mistral-vibe", {
      plan: "Mistral Vibe",
      quotas: {
        "Vibe allowance": {
          used: 1.25,
          total: 10,
          remainingPercentage: 88,
          resetAt: "2027-01-13T00:00:00.000Z",
          unit: "USD",
          currency: "USD",
        },
      },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Vibe allowance",
      used: 1.25,
      total: 10,
      remainingPercentage: 88,
      resetAt: "2027-01-13T00:00:00.000Z",
      unit: "USD",
    });
  });

  it("returns empty rows for graceful message-only payload", () => {
    expect(
      parseQuotaData("mistral-vibe", { message: "Quota not exposed", quotas: {} }),
    ).toEqual([]);
  });
});
