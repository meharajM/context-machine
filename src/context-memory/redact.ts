const marker = '[REDACTED]';

// Best-effort patterns. Never persist transcripts or tool output.
export function redactText(text: string): string {
  return text
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi, marker)
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, marker)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[A-Za-z0-9_-]{30,}|ya29\.[A-Za-z0-9_-]{15,})/g, marker)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, marker)
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]{12,}/gi, marker)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi, marker)
    .replace(/\b(?:[\w.+-]+)@[\w.-]+\.[A-Za-z]{2,}\b/g, marker)
    .replace(/\b(?:[\w-]*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key|accountkey|credential)[\w-]*)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, marker)
    .replace(/(?:\/Users\/[^\s/]+|\/home\/[^\s/]+|[A-Za-z]:\\Users\\[^\s\\]+)(?:[\/\\][^\s,;]*)?/g, marker)
    .replace(/\x1b\[[0-9;]*[A-Za-z]|[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

export function redactSnapshot<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as T;
  if (Array.isArray(value)) return value.map(redactSnapshot) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactSnapshot(item)])) as T;
  }
  return value;
}
