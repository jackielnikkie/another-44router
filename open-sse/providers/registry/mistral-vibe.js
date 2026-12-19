// Mistral Vibe — free Vibe-allowance account sign-in (PKCE, console.mistral.ai).
// Sign-in exchanges a Mistral account approval for a Vibe API key (plan_type
// CHAT). The key calls the OpenAI-compatible Mistral API with the Vibe client
// wire shape (see open-sse/utils/mistralVibeWire.js) so usage bills the Vibe
// allowance, not the API allowance. OAuth sign-in only — no API key paste.
// Each sign-in becomes its own connection so accounts rotate/fall back natively.
export default {
  id: "mistral-vibe",
  priority: 25,
  alias: "mv",
  aliases: ["mistral-vibe-cli", "mvibe"],
  uiAlias: "mv",
  display: {
    name: "Mistral Vibe",
    icon: "auto_awesome",
    color: "#FF7000",
    textIcon: "MV",
    website: "https://chat.mistral.ai/code/extensions",
    notice: {
      text: "Sign in with a Mistral account to use the Free Vibe allowance. Add multiple accounts for fallback.",
    },
  },
  category: "free",
  hasFree: true,
  authType: "oauth",
  authModes: ["oauth"],
  hasOAuth: true,
  transport: {
    baseUrl: "https://api.mistral.ai/v1/chat/completions",
    format: "openai",
    validateUrl: "https://api.mistral.ai/v1/models",
    // Quota reads /v1/billing/budget + /v1/billing/subscription; registry url is
    // kept for metadata consumers that expect a URL.
    usage: {
      url: "https://api.mistral.ai/v1/billing/budget",
    },
    auth: {
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    },
    quirks: {
      dropClientMetadata: true,
    },
  },
  oauth: {
    custom: true,
    signInUrl: "https://console.mistral.ai/api/vibe/sign-in",
  },
  // Static fallback mirrors the Free/Grandfree Vibe seat catalog entries
  // (surface=vibe-code, requires != higher_plan); the live catalog replaces it.
  models: [
    { id: "mistral-medium-latest", name: "Mistral Medium 3.5" },
    { id: "mistral-medium", name: "Mistral Medium 3.5 (alias)" },
    { id: "mistral-medium-3.5", name: "Mistral Medium 3.5 (alias)" },
    { id: "mistral-vibe-cli-latest", name: "Mistral Vibe CLI Latest" },
    { id: "mistral-5-0-nano", name: "Mistral 5 Nano (Preview)" },
    { id: "mistral-5-nano", name: "Mistral 5 Nano (alias)" },
    { id: "mistral-nano-5-0", name: "Mistral 5 Nano (alias)" },
    { id: "zai-glm-5-3-flash-vibe-free", name: "GLM 5.3 Flash (Vibe Free)" },
    { id: "zai-glm-5-3-flash", name: "GLM 5.3 Flash (Vibe Free alias)" },
  ],
  serviceKinds: ["llm"],
  features: {
    usage: true,
  },
};
