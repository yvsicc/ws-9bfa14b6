import fs from "node:fs";
import path from "node:path";

export type JailResult = { ok: true; resolved: string } | { ok: false; reason: string };

/** realpath of the closest part of `p` that exists, with the rest appended. Defeats symlink escapes. */
export function realpathLoose(p: string): string {
  const missing: string[] = [];
  let cur = path.resolve(p);
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      missing.push(path.basename(cur));
      cur = parent;
    }
  }
}

function samePathOrInside(child: string, parent: string): boolean {
  const caseless = process.platform === "darwin" || process.platform === "win32";
  const c = caseless ? child.toLowerCase() : child;
  const p = caseless ? parent.toLowerCase() : parent;
  if (c === p) return true;
  const rel = path.relative(p, c);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function isInside(workspace: string, target: string): boolean {
  const ws = realpathLoose(workspace);
  const t = realpathLoose(path.resolve(ws, target));
  return samePathOrInside(t, ws);
}

/**
 * May something write to `target`? Only inside the workspace, never inside a .git folder,
 * never inside one of the `denied` folders (for example the app's own config).
 */
export function checkWritePath(workspace: string, target: string, denied: string[] = []): JailResult {
  if (!target || typeof target !== "string") return { ok: false, reason: "No file path given." };
  const ws = realpathLoose(workspace);
  const resolved = realpathLoose(path.resolve(ws, target));
  if (!samePathOrInside(resolved, ws)) {
    return { ok: false, reason: `Blocked: ${target} is outside the workspace folder.` };
  }
  const rel = path.relative(ws, resolved);
  if (rel.split(path.sep).some((seg) => seg.toLowerCase() === ".git")) {
    return { ok: false, reason: `Blocked: writing inside .git is not allowed (${target}).` };
  }
  for (const d of denied) {
    if (samePathOrInside(resolved, realpathLoose(d))) {
      return { ok: false, reason: `Blocked: ${target} is a protected folder.` };
    }
  }
  return { ok: true, resolved };
}
