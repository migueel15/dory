export const providerLabels: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity" };

export function claudeModelName(id: string): string | undefined {
  const match = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:[.-](\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (!match) return undefined;
  const [, family, major, minor] = match;
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}

// modelName is how a model reads in the interface: Opus 5.5, GPT-5.5.
export const modelName = (id: string) => claudeModelName(id) ?? id.replace(/^gpt-/, "GPT-");

// parseModelId recognizes a model id in inline code, alone or after its
// provider. It asks for a version, so `claude-code` is not a model.
const MODEL_ID = /^(?:(claude|codex|opencode|antigravity|openai|anthropic|google)\/)?((?:claude-(?:opus|sonnet|haiku|fable)-|gpt-|gemini-|deepseek-[vr]|grok-|glm-|kimi-k)\d[\w.-]*)$/;
export function parseModelId(text: string): { provider: string; id: string } | undefined {
  const m = MODEL_ID.exec(text);
  return m ? { provider: m[1] ?? m[2], id: m[2] } : undefined;
}
