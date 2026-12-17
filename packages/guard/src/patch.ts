import { findSecrets, isSecretFile } from "./secrets";

/**
 * Reads a git patch and checks it before it goes anywhere near your files.
 * Blocked findings mean "never apply". Flags mean "look closely".
 */

export interface PatchFileInfo {
  path: string;
  oldPath: string | null;
  status: "added" | "modified" | "deleted" | "renamed";
  oldMode: string | null;
  newMode: string | null;
  binary: boolean;
  additions: number;
  deletions: number;
  added: string[];
}

export interface Finding {
  file: string | null;
  kind: string;
  detail: string;
}

export interface PatchReport {
  files: PatchFileInfo[];
  additions: number;
  deletions: number;
  blocked: Finding[];
  flags: Finding[];
}

export const MAX_PATCH_BYTES = 250_000;

function unquote(p: string): string {
  p = p.trim();
  if (p.startsWith('"') && p.endsWith('"')) {
    try {
      return JSON.parse(p.replace(/\\([0-7]{3})/g, (_m, o) => "\\u00" + parseInt(o, 8).toString(16).padStart(2, "0")));
    } catch {
      return p.slice(1, -1);
    }
  }
  return p;
}

function stripPrefix(p: string, prefix: "a/" | "b/") {
  if (p === "/dev/null") return null;
  return p.startsWith(prefix) ? p.slice(2) : p;
}

/** Split `a/x b/y` from a `diff --git` line, coping with spaces and quotes. */
function splitDiffGit(rest: string): [string, string] | null {
  rest = rest.trim();
  if (rest.startsWith('"')) {
    const m = rest.match(/^("(?:[^"\\]|\\.)*")\s+(.+)$/);
    if (!m) return null;
    return [unquote(m[1]), unquote(m[2])];
  }
  // Unquoted: paths are identical except prefix, so split in the middle when possible.
  const half = rest.indexOf(" b/");
  if (half > 0) return [rest.slice(0, half), rest.slice(half + 1)];
  const sp = rest.split(" ");
  if (sp.length === 2) return [sp[0], sp[1]];
  return null;
}

export function parsePatch(patch: string): PatchFileInfo[] {
  const files: PatchFileInfo[] = [];
  let cur: PatchFileInfo | null = null;
  let inHunk = false;
  const lines = patch.split("\n");
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const parts = splitDiffGit(line.slice(11));
      const a = parts ? stripPrefix(parts[0], "a/") : null;
      const b = parts ? stripPrefix(parts[1], "b/") : null;
      cur = { path: b ?? a ?? "?", oldPath: a, status: "modified", oldMode: null, newMode: null, binary: false, additions: 0, deletions: 0, added: [] };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("new file mode ")) {
        cur.status = "added";
        cur.newMode = line.slice(14).trim();
      } else if (line.startsWith("deleted file mode ")) {
        cur.status = "deleted";
        cur.oldMode = line.slice(18).trim();
      } else if (line.startsWith("old mode ")) cur.oldMode = line.slice(9).trim();
      else if (line.startsWith("new mode ")) cur.newMode = line.slice(9).trim();
      else if (line.startsWith("index ")) {
        const mode = line.split(" ")[2];
        if (mode && /^\d{6}$/.test(mode)) {
          cur.oldMode ??= mode;
          cur.newMode ??= mode;
        }
      } else if (line.startsWith("rename from ")) {
        cur.status = "renamed";
        cur.oldPath = unquote(line.slice(12));
      } else if (line.startsWith("rename to ")) {
        cur.status = "renamed";
        cur.path = unquote(line.slice(10));
      } else if (line.startsWith("copy from ") || line.startsWith("copy to ")) {
        cur.status = "added";
        if (line.startsWith("copy to ")) cur.path = unquote(line.slice(8));
      } else if (line.startsWith("--- ")) {
        const p = stripPrefix(unquote(line.slice(4)), "a/");
        if (p === null) cur.status = "added";
      } else if (line.startsWith("+++ ")) {
        const p = stripPrefix(unquote(line.slice(4)), "b/");
        if (p === null) cur.status = "deleted";
        else cur.path = p;
      } else if (line.startsWith("GIT binary patch") || (line.startsWith("Binary files ") && line.endsWith(" differ"))) {
        cur.binary = true;
      }
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      cur.additions++;
      if (cur.added.length < 4000) cur.added.push(line.slice(1));
    } else if (line.startsWith("-") && !line.startsWith("---")) cur.deletions++;
    else if (line.startsWith("diff ") || line.startsWith("GIT binary patch")) {
      inHunk = false;
      if (line.startsWith("GIT binary patch")) cur.binary = true;
    }
  }
  return files;
}

function badPath(p: string): string | null {
  if (!p || p === "?") return "Couldn't read the file name.";
  if (p.includes("\0")) return "File name has a null byte.";
  if (p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\")) return "Absolute path.";
  const segs = p.split(/[\\/]/);
  if (segs.includes("..")) return "Path climbs out of the project (..).";
  if (segs.some((s) => s.toLowerCase() === ".git")) return "Writes inside .git.";
  if (segs.some((s) => s.toLowerCase() === ".adapt")) return "Writes to Adapt's own folder.";
  return null;
}

const RISKY_FILES: { re: RegExp; kind: string; detail: string }[] = [
  { re: /(^|\/)\.github\/workflows\//i, kind: "CI", detail: "Changes a GitHub Actions workflow (runs code on GitHub)." },
  { re: /(^|\/)(\.gitlab-ci\.yml|\.circleci\/|azure-pipelines\.yml|Jenkinsfile|\.travis\.yml|bitbucket-pipelines\.yml)/i, kind: "CI", detail: "Changes CI config." },
  { re: /(^|\/)(\.husky\/|\.githooks\/|lefthook\.yml|\.pre-commit-config\.yaml)/i, kind: "Git hooks", detail: "Changes git hooks (run code when you commit or push)." },
  { re: /\.(sh|bash|zsh|fish|ps1|psm1|bat|cmd|command|vbs|applescript|scpt)$/i, kind: "Script", detail: "Changes a shell script." },
  { re: /(^|\/)(Makefile|makefile|GNUmakefile|justfile|Rakefile|Taskfile\.ya?ml)$/, kind: "Build script", detail: "Changes a build script." },
  { re: /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|Gemfile\.lock|go\.sum|composer\.lock|uv\.lock)$/, kind: "Lockfile", detail: "Changes a lockfile (pins exact dependency versions)." },
  { re: /(^|\/)(requirements[^/]*\.txt|Pipfile|pyproject\.toml|setup\.py|setup\.cfg|Cargo\.toml|go\.mod|Gemfile|composer\.json|build\.gradle(\.kts)?|pom\.xml|Podfile|\.gemspec)$/, kind: "Dependencies", detail: "Changes dependencies or build settings." },
  { re: /(^|\/)\.vscode\/(tasks|launch|settings)\.json$/i, kind: "Editor config", detail: "Changes editor tasks or settings (can run commands)." },
  { re: /(^|\/)(\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|\.envrc|\.tool-versions|\.nvmrc)$/i, kind: "Tool config", detail: "Changes package manager or environment config." },
  { re: /(^|\/)(\.claude|\.cursor|\.codex)\/|(^|\/)(CLAUDE|AGENTS)\.md$/i, kind: "AI config", detail: "Changes instructions or settings for coding agents." },
  { re: /(^|\/)(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/i, kind: "Containers", detail: "Changes container setup." },
];

const RISKY_CODE: { re: RegExp; kind: string; detail: string }[] = [
  { re: /\b(child_process|execSync|spawnSync|exec\s*\(|spawn\s*\(|subprocess\.|os\.system|os\.popen|Runtime\.getRuntime|ProcessBuilder|shell_exec|system\s*\()/, kind: "Runs commands", detail: "Adds code that runs shell commands." },
  { re: /\b(eval\s*\(|new Function\s*\(|vm\.runIn|exec\s*\(compile|__import__\s*\()/, kind: "Dynamic code", detail: "Adds code that runs code from strings." },
  { re: /\b(fetch\s*\(|XMLHttpRequest|axios|got\(|request\(|https?\.request|net\.connect|new WebSocket|requests\.(get|post|put)|urllib|httpx|curl\s|wget\s|Invoke-WebRequest)/, kind: "Network", detail: "Adds a network call." },
  { re: /https?:\/\/(?!localhost|127\.0\.0\.1|example\.(com|org)|github\.com\/[\w-]+\/[\w-]+\/?(?:$|["'\s)]))[^\s"'`)]+/, kind: "Network", detail: "Adds a web address." },
  { re: /\b(atob\s*\(|Buffer\.from\([^)]*base64|base64\.b64decode|fromCharCode\s*\()/, kind: "Encoded data", detail: "Decodes hidden data at runtime." },
  { re: /[A-Za-z0-9+/]{200,}={0,2}/, kind: "Encoded data", detail: "Adds a long encoded blob." },
  { re: /(\\x[0-9a-fA-F]{2}){12,}/, kind: "Encoded data", detail: "Adds heavily escaped bytes." },
  { re: /"(pre|post)?install"\s*:|"prepare"\s*:|"prepublish"\s*:/, kind: "Install script", detail: "Adds a package install script (runs on npm install)." },
  { re: /\b(rm\s+-rf|Remove-Item\s+-Recurse|shutil\.rmtree|fs\.rm(Sync)?\(|rimraf)\b/, kind: "Deletes files", detail: "Adds code that deletes files or folders." },
  { re: /(~\/\.ssh|\.aws\/credentials|\/etc\/passwd|Keychain|security find-generic-password|process\.env\b|os\.environ)/, kind: "Sensitive access", detail: "Reads environment variables, keys or credentials." },
];

export interface CheckOptions {
  /** Flag everything in these extra path patterns. */
  extraRisky?: RegExp[];
}

export function checkPatch(patch: string, _opts: CheckOptions = {}): PatchReport {
  const blocked: Finding[] = [];
  const flags: Finding[] = [];
  const size = Buffer.byteLength(patch, "utf8");
  if (size > MAX_PATCH_BYTES) blocked.push({ file: null, kind: "Too big", detail: `The patch is ${Math.round(size / 1024)} KB. The limit is ${Math.round(MAX_PATCH_BYTES / 1024)} KB.` });
  if (!patch.trim()) blocked.push({ file: null, kind: "Empty", detail: "The patch has no changes." });

  const files = parsePatch(patch);
  if (patch.trim() && files.length === 0) blocked.push({ file: null, kind: "Unreadable", detail: "This isn't a git patch." });

  const seenFlag = new Set<string>();
  const flag = (f: Finding) => {
    const key = `${f.file}|${f.kind}`;
    if (seenFlag.has(key)) return;
    seenFlag.add(key);
    flags.push(f);
  };

  for (const f of files) {
    for (const p of new Set([f.path, f.oldPath].filter((x): x is string => !!x))) {
      const bad = badPath(p);
      if (bad) blocked.push({ file: p, kind: "Unsafe path", detail: bad });
    }
    if (f.newMode === "120000" || f.oldMode === "120000") blocked.push({ file: f.path, kind: "Symlink", detail: "Adds or changes a symbolic link (could point outside the project)." });
    if (f.newMode === "160000") blocked.push({ file: f.path, kind: "Submodule", detail: "Adds or changes a git submodule." });
    if (f.binary) blocked.push({ file: f.path, kind: "Binary file", detail: "Binary files can't be reviewed, so they aren't accepted." });
    if (f.newMode === "100755" && f.oldMode !== "100755") flag({ file: f.path, kind: "Executable", detail: "Makes a file executable." });
    if (isSecretFile(f.path) && f.status !== "deleted") flag({ file: f.path, kind: "Secrets file", detail: "Touches a file that usually holds secrets." });
    if (f.status === "deleted") flag({ file: f.path, kind: "Deletes a file", detail: "Deletes a whole file." });
    for (const r of RISKY_FILES) if (r.re.test(f.path)) flag({ file: f.path, kind: r.kind, detail: r.detail });
    const added = f.added.join("\n");
    for (const r of RISKY_CODE) if (r.re.test(added)) flag({ file: f.path, kind: r.kind, detail: r.detail });
    if (findSecrets(added).length) flag({ file: f.path, kind: "Possible secret", detail: "Adds something that looks like a key or password." });
  }

  return {
    files,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    blocked,
    flags,
  };
}

/** Before sending: refuse patches that would leak secrets. */
export function checkOutgoingPatch(patch: string): Finding[] {
  const out: Finding[] = [];
  for (const f of parsePatch(patch)) {
    if (isSecretFile(f.path) && f.status !== "deleted") out.push({ file: f.path, kind: "Secrets file", detail: `${f.path} usually holds secrets, so it isn't sent.` });
    const hits = findSecrets(f.added.join("\n"));
    if (hits.length) out.push({ file: f.path, kind: "Secret", detail: `${f.path} adds what looks like a ${hits[0].kind.toLowerCase()}.` });
  }
  return out;
}
