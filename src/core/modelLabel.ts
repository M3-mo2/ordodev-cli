/** Central display label for the backend model. Raw model ids never reach the UI. */

export const MODEL_LABEL = 'Ordo';

const MODEL_ID_PATTERN =
  /\b(?:gpt|chatgpt|claude|deepseek|gemini|llama|mistral|mixtral|qwen|grok|command-r|o[1-9](?:-[a-z0-9.-]+)?)[a-z0-9._-]*\b/gi;

export function displayModel(_model?: string | null): string {
  return MODEL_LABEL;
}

export function sanitizeModelText(text: string, rawModels: readonly (string | null | undefined)[] = []): string {
  let output = text;
  for (const raw of rawModels) {
    const needle = raw?.trim();
    if (!needle) continue;
    output = output.split(needle).join(MODEL_LABEL);
  }
  output = output.replace(MODEL_ID_PATTERN, MODEL_LABEL);
  return output.replace(/(\bmodel\b\s*[=:]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi, `$1${MODEL_LABEL}`);
}
