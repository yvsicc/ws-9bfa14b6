/**
 * Finds things that look like secrets, so they never leave this machine by accident:
 * not in chat messages, step summaries, or change requests.
 */
export interface SecretHit {
  kind: string;
  index: number;
  length: number;
}

const RULES: { kind: string; re: RegExp }[] = [
  { kind: "Private key", re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { kind: "AWS access key", re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[0-9A-Z]{16}\b/g },
  { kind: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{40,255})\b/g },
  { kind: "Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "OpenAI key", re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}\b/g },
  { kind: "Stripe key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: "Slack token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
  { kind: "Slack webhook", re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/g },
  { kind: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "npm token", re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: "JWT", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { kind: "Database URL with password", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:@/]+:[^\s@/]{3,}@[^\s]+/g },
  {
    kind: "Password or key in config",
    re: /\b(?:api[_-]?key|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|password|passwd|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']([^"'\s$<>{}]{8,})["']/gi,
  },
];

export function findSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const { kind, re } of RULES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (m.index === undefined) continue;
      hits.push({ kind, index: m.index, length: m[0].length });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  // Drop overlaps, keep the first.
  const out: SecretHit[] = [];
  let end = -1;
  for (const h of hits) {
    if (h.index < end) continue;
    out.push(h);
    end = h.index + h.length;
  }
  return out;
}

/** Replace anything secret-looking with [redacted: kind]. */
export function redactSecrets(text: string): { text: string; hits: SecretHit[] } {
  const hits = findSecrets(text);
  if (!hits.length) return { text, hits };
  let out = "";
  let at = 0;
  for (const h of hits) {
    out += text.slice(at, h.index) + `[redacted: ${h.kind}]`;
    at = h.index + h.length;
  }
  return { text: out + text.slice(at), hits };
}

const SECRET_FILES = [
  /(^|\/)\.env(\.[^/]*)?$/i,
  /(^|\/)\.envrc$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|p12|pfx|key|keystore|jks|ppk|kdbx|asc|gpg)$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)\.aws\/credentials$/i,
  /(^|\/)credentials(\.json)?$/i,
  /(^|\/)service[-_]?account.*\.json$/i,
  /(^|\/)secrets?\.(json|ya?ml|toml)$/i,
];

export function isSecretFile(path: string): boolean {
  return SECRET_FILES.some((r) => r.test(path.replace(/\\/g, "/")));
}
