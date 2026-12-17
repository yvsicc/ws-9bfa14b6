import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let proc: ChildProcess | null = null;
let dir = "";

/** Starts a fresh local copy of the team server (real Worker runtime, local D1 and Durable Objects). */
export async function setup({ provide }: { provide: (k: string, v: string) => void }) {
  const port = 8800 + Math.floor(Math.random() * 150);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-server-test-"));
  proc = spawn("npx", ["wrangler", "dev", "--local", "--port", String(port), "--var", "DEV_AUTH:1", "--persist-to", dir], {
    cwd: path.resolve(__dirname, ".."),
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  let log = "";
  proc.stdout?.on("data", (d) => (log += d));
  proc.stderr?.on("data", (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(url + "/config");
      if (r.ok) {
        provide("server", url);
        return;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Server didn't start:\n" + log);
}

export async function teardown() {
  proc?.kill("SIGTERM");
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}

declare module "vitest" {
  export interface ProvidedContext {
    server: string;
  }
}
