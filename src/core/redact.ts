/** Redacts tokens, device secrets and authorization headers from logs/errors. */

const SECRET_KEYS = /(token|secret|authorization|password|signature|api[-_]?key)/i;
const BEARER = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

export function redactString(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out.replace(BEARER, '$1[REDACTED]');
  out = out.replace(/(\b(?:token|device_secret|deviceSecret|authorization|password)\b\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]');
  out = out.replace(/("(?:token|device_secret|deviceSecret|authorization|password)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"');
  // Never leak server endpoints/hosts in user-visible error text or logs.
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, '[endpoint]');
  out = out.replace(/\b[\w.-]*workers\.dev\b/gi, '[endpoint]');
  out = out.replace(/\b[\w.-]*zerops\.app\b/gi, '[endpoint]');
  return out;
}

/** Redact an API base URL and its hostname wherever they appear in text. */
export function redactEndpoint(text: string, apiBase?: string | null): string {
  let out = text;
  if (!apiBase) return out;
  const trimmed = apiBase.trim();
  if (!trimmed) return out;
  let hostname = '';
  try {
    hostname = new URL(trimmed).hostname;
  } catch {
    hostname = trimmed.replace(/^https?:\/\//i, '').split('/')[0] ?? '';
  }
  const needles = [trimmed, hostname].filter((needle) => needle.length >= 3);
  for (const needle of needles) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '[endpoint]');
  }
  return out;
}

export function redactValue(value: unknown, secrets: readonly string[] = [], depth = 0): unknown {
  if (depth > 6) return '[Truncated]';
  if (typeof value === 'string') return redactString(value, secrets);
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message, secrets),
      ...(value.stack ? { stack: redactString(value.stack, secrets) } : {}),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, secrets, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEYS.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactValue(entry, secrets, depth + 1);
    }
  }
  return out;
}

export function redactArgs(args: readonly unknown[], secrets: readonly string[] = []): unknown[] {
  return args.map((arg) => redactValue(arg, secrets));
}
