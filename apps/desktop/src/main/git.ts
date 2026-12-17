import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GitInfo } from "../shared/types";
import { childEnv } from "./claudeEnv";

export class GitError extends Error {
  constructor(message: string, public stderr: string) {
    super(message);
  }
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export async function git(cwd: string, args: string[], extraEnv: Record<string, string> = {}, timeout = 60_000): Promise<string> {
  const env = { ...(await childEnv()), ...extraEnv, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new GitError(`git ${args[0]} failed: ${(stderr || err.message).trim().split("\n").slice(-3).join(" ")}`, String(stderr)));
      else resolve(String(stdout));
    });
  });
}

async function ok(cwd: string, args: string[]) {
  try {
    await git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

export async function gitInfo(cwd: string): Promise<GitInfo> {
  const info: GitInfo = { isRepo: false, root: null, branch: null, remote: null, dirty: false, hasCommits: false };
  if (!cwd || !fs.existsSync(cwd)) return info;
  try {
    info.root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
    info.isRepo = true;
  } catch {
    return info;
  }
  info.hasCommits = await ok(cwd, ["rev-parse", "--verify", "HEAD"]);
  try {
    info.branch = (await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"])).trim() || null;
  } catch {
    info.branch = null;
  }
  try {
    info.remote = (await git(cwd, ["remote", "get-url", "origin"])).trim() || null;
  } catch {
    info.remote = null;
  }
  try {
    info.dirty = (await git(cwd, ["status", "--porcelain"])).trim().length > 0;
  } catch {
    /* ignore */
  }
  return info;
}

export async function gitInit(cwd: string): Promise<GitInfo> {
  await git(cwd, ["init"]);
  const id = await identityArgs(cwd);
  await git(cwd, ["add", "-A"]);
  await git(cwd, [...id, "commit", "--allow-empty", "-m", "Starting point"]);
  return gitInfo(cwd);
}

export async function headSha(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ["rev-parse", "HEAD"])).trim();
  } catch {
    return null;
  }
}

export async function commitExists(cwd: string, sha: string | null): Promise<boolean> {
  if (!sha || !/^[0-9a-f]{7,64}$/i.test(sha)) return false;
  return ok(cwd, ["cat-file", "-e", `${sha}^{commit}`]);
}

/** Use the person's own git identity; fall back to a neutral one only when none is set. */
async function identityArgs(cwd: string): Promise<string[]> {
  let email = "";
  let name = "";
  try {
    email = (await git(cwd, ["config", "user.email"])).trim();
    name = (await git(cwd, ["config", "user.name"])).trim();
  } catch {
    /* not set */
  }
  const args: string[] = [];
  if (!email) args.push("-c", "user.email=adapt@localhost");
  if (!name) args.push("-c", "user.name=Adapt");
  return args;
}

/**
 * Everything that changed in the working folder compared with the last commit, as a git patch,
 * including new files. Uses a throwaway index so the person's own staging area is untouched.
 */
export async function makePatch(cwd: string, files?: string[]): Promise<{ patch: string; base: string | null }> {
  const base = await headSha(cwd);
  const tmpIndex = path.join(os.tmpdir(), `adapt-index-${crypto.randomUUID()}`);
  const env = { GIT_INDEX_FILE: tmpIndex };
  try {
    if (base) await git(cwd, ["read-tree", "HEAD"], env);
    else await git(cwd, ["read-tree", "--empty"], env);
    const paths = files && files.length ? ["--", ...files] : ["--", "."];
    await git(cwd, ["add", "-A", ...paths], env);
    const patch = await git(cwd, ["diff", "--cached", "--binary", "--no-color", "--no-ext-diff", "--full-index", base ?? EMPTY_TREE, ...paths], env);
    return { patch, base };
  } finally {
    fs.rmSync(tmpIndex, { force: true });
  }
}

export function safeBranchPart(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").replace(/\.{2,}/g, ".").slice(0, 40) || "change";
}

async function freeBranchName(cwd: string, want: string): Promise<string> {
  let name = want;
  for (let i = 2; await ok(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]); i++) name = `${want}-${i}`;
  return name;
}

/**
 * Apply a patch on a new branch, in a separate temporary worktree, so the person's own files and
 * branch are never touched until they choose to merge.
 */
export async function applyToBranch(cwd: string, patch: string, branchWanted: string, base: string | null, message: string): Promise<{ branch: string; commit: string }> {
  const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
  const start = (await commitExists(root, base)) ? base! : (await headSha(root)) ?? null;
  if (!start) throw new GitError("This folder has no commits yet, so there's nothing to apply onto.", "");
  const branch = await freeBranchName(root, branchWanted);
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-apply-"));
  const patchFile = path.join(wt + "-patch.diff");
  fs.writeFileSync(patchFile, patch);
  let created = false;
  try {
    await git(root, ["worktree", "add", "--quiet", "-b", branch, wt, start]);
    created = true;
    try {
      await git(wt, ["apply", "--3way", "--whitespace=nowarn", patchFile]);
    } catch (e) {
      // --3way needs the original file versions. Without them, try a plain apply.
      await git(wt, ["reset", "--hard", "--quiet"]);
      try {
        await git(wt, ["apply", "--index", "--whitespace=nowarn", patchFile]);
      } catch {
        throw new GitError("The change doesn't fit your copy of these files (they differ too much). Ask your Claude to apply it by hand.", (e as GitError).stderr ?? "");
      }
    }
    if (!(await git(wt, ["status", "--porcelain"])).trim()) throw new GitError("The change is already in your copy. Nothing to apply.", "");
    await git(wt, ["add", "-A"]);
    await git(wt, [...(await identityArgs(root)), "commit", "--quiet", "--no-verify", "-m", message]);
    const commit = (await git(wt, ["rev-parse", "HEAD"])).trim();
    return { branch, commit };
  } catch (e) {
    if (created) await ok(root, ["branch", "-D", branch]).catch(() => false);
    throw e;
  } finally {
    await ok(root, ["worktree", "remove", "--force", wt]);
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(patchFile, { force: true });
    await ok(root, ["worktree", "prune"]);
  }
}

/** Merge a branch or commit into the current branch. On conflict, nothing changes. */
export async function mergeInto(cwd: string, ref: string, message: string): Promise<{ ok: true; commit: string } | { ok: false; reason: string }> {
  try {
    await git(cwd, [...(await identityArgs(cwd)), "merge", "--no-ff", "--no-edit", "-m", message, ref]);
    return { ok: true, commit: (await headSha(cwd)) ?? "" };
  } catch (e) {
    await ok(cwd, ["merge", "--abort"]);
    const err = (e as GitError).stderr || (e as Error).message;
    if (/would be overwritten|local changes/i.test(err)) return { ok: false, reason: "You have unsaved changes in the same files. Commit or stash them, then merge again." };
    if (/CONFLICT|conflict/i.test(err)) return { ok: false, reason: "The change conflicts with your copy. Ask your Claude to merge it." };
    return { ok: false, reason: (e as Error).message };
  }
}

export async function currentBranch(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"])).trim() || null;
  } catch {
    return null;
  }
}

export async function remoteDefaultBranch(cwd: string): Promise<string> {
  try {
    const r = (await git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).trim();
    if (r.startsWith("origin/")) return r.slice(7);
  } catch {
    /* no origin/HEAD */
  }
  return (await currentBranch(cwd)) ?? "main";
}

/** A separate working folder on its own branch, so this session's work never mixes with other work. */
export async function createWorktree(repo: string, dir: string, branch: string, base: string): Promise<string> {
  const root = (await git(repo, ["rev-parse", "--show-toplevel"])).trim();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await ok(root, ["fetch", "--quiet", "origin", base]);
  const start = (await ok(root, ["rev-parse", "--verify", "--quiet", `origin/${base}`])) ? `origin/${base}` : "HEAD";
  const name = await freeBranchName(root, branch);
  await git(root, ["worktree", "add", "--quiet", "-b", name, dir, start]);
  return name;
}

export async function commitAll(cwd: string, message: string): Promise<string | null> {
  await git(cwd, ["add", "-A"]);
  if (!(await git(cwd, ["status", "--porcelain"])).trim()) return null;
  await git(cwd, [...(await identityArgs(cwd)), "commit", "--quiet", "-m", message]);
  return headSha(cwd);
}

export async function push(cwd: string, branch: string) {
  await git(cwd, ["push", "--quiet", "-u", "origin", branch], {}, 120_000);
}

export async function fetchRef(cwd: string, branch: string): Promise<string> {
  await git(cwd, ["fetch", "--quiet", "origin", `refs/heads/${branch}`], {}, 120_000);
  return (await git(cwd, ["rev-parse", "FETCH_HEAD"])).trim();
}

export async function diffRange(cwd: string, from: string, to: string): Promise<string> {
  return git(cwd, ["diff", "--binary", "--no-color", "--no-ext-diff", "--full-index", `${from}...${to}`]);
}

/** owner/repo for GitHub remotes, else null. */
export function githubRepo(remote: string | null): { owner: string; repo: string } | null {
  if (!remote) return null;
  const m = remote.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1], repo: m[2] } : null;
}

export function compareUrl(remote: string | null, base: string, branch: string): string | null {
  const gh = githubRepo(remote);
  return gh ? `https://github.com/${gh.owner}/${gh.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1` : null;
}

/** Open a pull request with the person's own `gh` login if they have it. Returns the URL, or null. */
export async function ghCreatePr(cwd: string, o: { title: string; body: string; base: string; head: string }): Promise<string | null> {
  const env = await childEnv();
  return new Promise((resolve) => {
    execFile(
      "gh",
      ["pr", "create", "--title", o.title, "--body", o.body, "--base", o.base, "--head", o.head],
      { cwd, env, timeout: 60_000 },
      (err, stdout) => {
        if (err) return resolve(null);
        const url = String(stdout).trim().split("\n").pop() ?? "";
        resolve(/^https?:\/\//.test(url) ? url : null);
      },
    );
  });
}
