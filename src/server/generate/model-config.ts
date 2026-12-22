export type AIProvider =
  "openai" | "openrouter" | "meta" | "bedrock" | "sarvam";
export type GenerationServiceTier = "default" | "priority";

const DEFAULT_PROVIDER: AIProvider = "openai";
const DEFAULT_OPENAI_MODEL = "gpt-6-luna";
const DEFAULT_OPENROUTER_MODEL = "openai/gpt-5.6-terra";
const DEFAULT_META_MODEL = "muse-ember-1.0";
// See bedrock.ts. Never a configured provider, only the backup.
const BEDROCK_MODEL = "qwen.qwen3-coder-480b-a35b-instruct";
// See sarvam.ts. Never a configured provider: it goes ahead of OpenAI.
const SARVAM_MODEL = "deepseekv4.1-flash-1214";
/** Draws public diagrams on OpenAI's free tokens, and backs up the others. */
export const LUNA_MODEL = "gpt-6-luna";
// Muse Ember draws a diagram in about half GPT-6 Luna's time with arrows a
// blind judge found as well supported (experiments/diagram-ember).
const MUSE_EMBER_MODEL_PATTERN = /^muse-ember(?:-\d+(?:\.\d+)?)?$/i;
const MANAGED_OPENAI_MODEL_PATTERN =
  /^gpt-(?:5\.6(?:-(?:sol|terra|luna))?|6-luna)(?:-\d{4}-\d{2}-\d{2})?$/i;

function readEnvValue(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function normalizeProvider(value?: string): AIProvider {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "openrouter") {
    return "openrouter";
  }
  if (normalized === "meta") {
    return "meta";
  }
  return DEFAULT_PROVIDER;
}

export function getProvider(overrideProvider?: string): AIProvider {
  return normalizeProvider(overrideProvider ?? readEnvValue("AI_PROVIDER"));
}

/**
 * The provider one generation runs on. Sarvam and Meta only ever run on
 * GitDiagram's own keys: the key a visitor saves is an OpenAI key, so their
 * generation goes to OpenAI whatever the server uses for its own.
 */
export function getGenerationProvider(params: {
  apiKey?: string;
  /** The live sarvamDiagrams switch. */
  sarvamDiagrams?: boolean;
  complimentaryOnly?: boolean;
}): AIProvider {
  const provider = getProvider();
  if (params.apiKey?.trim()) return provider === "meta" ? "openai" : provider;
  if (
    provider === "openai" &&
    params.sarvamDiagrams &&
    readEnvValue("SARVAM_API_KEY")
  )
    return "sarvam";
  // The offer applies only to 1.1. Keep OpenAI as the underlying provider so
  // expiry needs neither a secret change nor a scheduled deploy.
  const until = readEnvValue("FREE_EMBER_UNTIL");
  if (
    provider === "openai" &&
    !params.complimentaryOnly &&
    until &&
    Date.now() < Date.parse(until) &&
    getModel("meta") === "muse-ember-1.1" &&
    readEnvValue("META_API_KEY")
  )
    return "meta";
  return provider;
}

/**
 * Whether diagrams move to AWS when OpenAI's credit runs out. Off unless asked
 * for: it spends the AWS credits that run the servers, about $45 a day.
 */
export function hasBedrockBackup(): boolean {
  return (
    readEnvValue("BEDROCK_BACKUP_ENABLED") === "true" &&
    Boolean(readEnvValue("BEDROCK_API_KEY"))
  );
}

export function getProviderLabel(provider: AIProvider): string {
  if (provider === "bedrock") return "Amazon Bedrock";
  if (provider === "sarvam") return "Sarvam";
  if (provider === "meta") return "Meta";
  return provider === "openrouter" ? "OpenRouter" : "OpenAI";
}

function isMuseEmberModel(model: string): boolean {
  return MUSE_EMBER_MODEL_PATTERN.test(model.trim());
}

export function supportsExactInputTokenCount(provider: AIProvider): boolean {
  return provider === "openai";
}

export function supportsTextVerbosity(
  provider: AIProvider,
  model: string,
): boolean {
  return (
    provider === "openai" && MANAGED_OPENAI_MODEL_PATTERN.test(model.trim())
  );
}

/** Whether a request may choose which part of its prompt OpenAI caches. */
export function supportsExplicitPromptCache(
  provider: AIProvider,
  model: string,
): boolean {
  return (
    provider === "openai" && MANAGED_OPENAI_MODEL_PATTERN.test(model.trim())
  );
}

/**
 * The standard lane, unless GENERATION_FAST_LANE=1: Fast mode costs double and
 * measured about 3 s quicker on a whole diagram (8.3 s against 11.5 s, see
 * experiments/diagram-haiku). It is funded by GitDiagram, never silently
 * charged to a user's key.
 */
export function getGenerationServiceTier(params: {
  provider: AIProvider;
  model: string;
  apiKey?: string;
}): GenerationServiceTier {
  return readEnvValue("GENERATION_FAST_LANE") === "1" &&
    params.provider === "openai" &&
    !params.apiKey?.trim() &&
    MANAGED_OPENAI_MODEL_PATTERN.test(params.model.trim())
    ? "priority"
    : "default";
}

export function usesSinglePassArchitecture(params: {
  provider: AIProvider;
  model: string;
  apiKey?: string;
}): boolean {
  if (params.apiKey?.trim()) return false;
  if (params.provider === "bedrock" || params.provider === "sarvam")
    return true;
  if (params.provider === "meta") return isMuseEmberModel(params.model);
  return (
    params.provider === "openai" &&
    /^gpt-(?:5\.6|6)-luna(?:-\d{4}-\d{2}-\d{2})?$/i.test(params.model.trim())
  );
}

export function shouldUseExactInputTokenCount(params: {
  provider: AIProvider;
  apiKey?: string;
}): boolean {
  return (
    supportsExactInputTokenCount(params.provider) &&
    Boolean(params.apiKey?.trim())
  );
}

export function getModel(provider = getProvider()): string {
  if (provider === "bedrock") return BEDROCK_MODEL;
  if (provider === "sarvam") return SARVAM_MODEL;
  if (provider === "openrouter") {
    return readEnvValue("OPENROUTER_MODEL") ?? DEFAULT_OPENROUTER_MODEL;
  }
  if (provider === "meta") {
    return readEnvValue("META_MODEL") ?? DEFAULT_META_MODEL;
  }

  return readEnvValue("OPENAI_MODEL") ?? DEFAULT_OPENAI_MODEL;
}
