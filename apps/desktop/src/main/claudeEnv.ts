import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ClaudeStatus } from "../shared/types";

const run = promisify(execFile);
const MIN_VERSION = [2, 1, 326]; // the Agent SDK needs at least this Claude Code

let shellPath: string | null = null;

/** Apps opened from Finder don't get the user's PATH, so read it from their login shell once. */
export async function loginShellPath(): Promise<string> {
  if (shellPath !== null) return shellPath;
  shellPath = process.env.PATH ?? process.env.Path ?? "";
  if (process.platform === "win32") {
    // Claude Code's Windows installer puts claude.exe in ~/.local/bin; npm puts a shim in %APPDATA%/npm.
    const extra = [path.join(os.homedir(), ".local", "bin"), process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : ""].filter(Boolean);
    const parts = new Set(shellPath.split(path.delimiter).filter(Boolean));
    for (const e of extra) parts.add(e);
    shellPath = [...parts].join(path.delimiter);
    return shellPath;
  }
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    const { stdout } = await run(shell, ["-ilc", 'printf "__ADAPT_PATH__%s" "$PATH"'], { timeout: 8000 });
    const m = stdout.split("__ADAPT_PATH__")[1];
    if (m) shellPath = m.trim();
  } catch {
    /* keep process PATH */
  }
  const extra = [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const parts = new Set(shellPath.split(path.delimiter).filter(Boolean));
  for (const e of extra) parts.add(e);
  shellPath = [...parts].join(path.delimiter);
  return shellPath;
}

export async function childEnv(): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  env.PATH = await loginShellPath();
  // Never let a stray API key silently switch someone off their own Claude plan.
  delete env.ANTHROPIC_API_KEY;
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

async function findClaude(): Promise<string | null> {
  const p = await loginShellPath();
  const names = process.platform === "win32" ? ["claude.exe", "claude.cmd", "claude"] : ["claude"];
  for (const dir of p.split(path.delimiter)) {
    for (const n of names) {
      const full = path.join(dir, n);
      try {
        fs.accessSync(full, fs.constants.X_OK);
        if (fs.statSync(full).isFile()) return full;
      } catch {
        /* next */
      }
    }
  }
  return null;
}

function versionOk(v: string): boolean {
  const nums = v.split(".").map((n) => parseInt(n, 10));
  for (let i = 0; i < 3; i++) {
    if ((nums[i] ?? 0) > MIN_VERSION[i]) return true;
    if ((nums[i] ?? 0) < MIN_VERSION[i]) return false;
  }
  return true;
}

let cached: ClaudeStatus | null = null;

export async function claudeStatus(refresh = false): Promise<ClaudeStatus> {
  if (cached && !refresh) return cached;
  const status: ClaudeStatus = {
    found: false, path: null, version: null, versionOk: false, loggedIn: false, authMethod: null, email: null, error: null,
  };
  const bin = await findClaude();
  if (!bin) {
    status.error = "Claude Code isn't installed, or it isn't on your PATH.";
    return (cached = status);
  }
  status.found = true;
  status.path = bin;
  const env = await childEnv();
  try {
    const { stdout } = await run(bin, ["--version"], { env, timeout: 15000 });
    const m = stdout.match(/(\d+\.\d+\.\d+)/);
    status.version = m ? m[1] : stdout.trim();
    status.versionOk = m ? versionOk(m[1]) : false;
  } catch (e) {
    status.error = `Couldn't run Claude Code: ${(e as Error).message}`;
    return (cached = status);
  }
  try {
    const { stdout } = await run(bin, ["auth", "status"], { env, timeout: 15000 });
    const j = JSON.parse(stdout);
    status.loggedIn = !!j.loggedIn;
    status.authMethod = j.authMethod ?? null;
    status.email = j.email ?? null;
  } catch (e) {
    const out = (e as { stdout?: string }).stdout;
    try {
      const j = JSON.parse(out ?? "");
      status.loggedIn = !!j.loggedIn;
    } catch {
      status.error = "Couldn't check whether Claude Code is logged in.";
    }
  }
  return (cached = status);
}
