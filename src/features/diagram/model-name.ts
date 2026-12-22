// The model a diagram's audit records, as a person reads it: "gpt-6-luna"
// is "GPT-6 Luna", "muse-ember-1.1" is "Muse Ember 1.1". Only the recorded
// id is named; anything that does not look like a model id is shown as is.

const NAMES: Record<string, string> = {
  gpt: "GPT",
  claude: "Claude",
  gemini: "Gemini",
  muse: "Muse",
  llama: "Llama",
};

// Ids that don't read like a name: Amazon Bedrock's carry the maker and the
// model's size, Sarvam's joins the version to the family.
const WHOLE_NAMES: Record<string, string> = {
  "deepseekv4.1-flash-1214": "DeepSeek V4.1 Flash",
  "qwen.qwen3-coder-480b-a35b-instruct": "Qwen3 Coder",
};

const ID = /^[a-z][a-z0-9.]*(?:-[a-z0-9.]+)*$/;
const DATED = /-\d{4}-\d{2}-\d{2}$/;
const VERSION = /^\d+(?:\.\d+)*$/;

function word(part: string) {
  if (VERSION.test(part)) return part;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

export function modelDisplayName(id: string): string {
  const raw = id.trim();
  const lower = raw.toLowerCase();
  if (WHOLE_NAMES[lower]) return WHOLE_NAMES[lower];
  if (!ID.test(lower)) return raw;
  const parts = lower.replace(DATED, "").split("-");
  const [family, ...rest] = parts;
  if (!family) return raw;
  // "gpt-6.2-sol": the version joins the family, as OpenAI writes it.
  if (family === "gpt" && rest[0] && VERSION.test(rest[0])) {
    return [`GPT-${rest[0]}`, ...rest.slice(1).map(word)].join(" ");
  }
  // "o4-mini" stays as OpenAI writes it.
  if (/^o\d/.test(family)) return lower;
  // "claude-opus-5-5": trailing numbers are one version, "5.5".
  const words: string[] = [];
  const numbers: string[] = [];
  for (const part of rest) {
    if (/^\d+$/.test(part) && words.length > 0) numbers.push(part);
    else {
      if (numbers.length) words.push(numbers.splice(0).join("."));
      words.push(word(part));
    }
  }
  if (numbers.length) words.push(numbers.join("."));
  return [NAMES[family] ?? word(family), ...words].join(" ");
}
