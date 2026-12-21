// Generated from standards/components/model-routing/catalog.json.
// Do not edit directly; run components/model-routing/generate-catalog-data.mjs.

export const MODEL_CATALOG_UPDATED_AT = "2026-12-21";

export const MODEL_CATALOG_ENTRIES = [
  {
    id: "claude-haiku-5-5",
    provider: "anthropic",
    tier: "fast",
    supportsEffort: true,
    defaultMaxContextTokens: 1000000,
  },
  {
    id: "gemini-2.5-flash-lite",
    provider: "google",
    tier: "fast",
    supportsEffort: false,
    defaultMaxContextTokens: 1000000,
  },
  {
    id: "gpt-5-mini",
    provider: "openai",
    tier: "fast",
    supportsEffort: false,
    defaultMaxContextTokens: 400000,
  },
  {
    id: "claude-sonnet-5-6",
    provider: "anthropic",
    tier: "balanced",
    supportsEffort: true,
    defaultMaxContextTokens: 1000000,
  },
  {
    id: "gpt-5",
    provider: "openai",
    tier: "balanced",
    supportsEffort: true,
    defaultMaxContextTokens: 400000,
  },
  {
    id: "gemini-2.5-pro",
    provider: "google",
    tier: "balanced",
    supportsEffort: true,
    defaultMaxContextTokens: 1000000,
  },
  {
    id: "claude-opus-5-6",
    provider: "anthropic",
    tier: "frontier",
    supportsEffort: true,
    defaultMaxContextTokens: 1000000,
  },
  {
    id: "gpt-5-pro",
    provider: "openai",
    tier: "frontier",
    supportsEffort: true,
    defaultMaxContextTokens: 400000,
  },
  {
    id: "qwen3-coder-32b",
    provider: "ollama",
    tier: "fast",
    supportsEffort: false,
    defaultMaxContextTokens: 131072,
  },
] as const;
