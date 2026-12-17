// Shared helpers for the end-to-end tests: a local team server, app copies, and small waits.
import { _electron as electron } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
export const appDir = path.resolve(here, "..");
const serverDir = path.resolve(appDir, "../server");
const require = createRequire(import.meta.url);
const electronPath = require("electron");

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

export function makeChecker(name) {
  const shots = path.join(appDir, "test-results", name);
  fs.rmSync(shots, { recursive: true, force: true });
  fs.mkdirSync(shots, { recursive: true });
  const results = [];
  return {
    shots,
    results,
    check(label, ok, extra = "") {
      results.push({ label, ok: !!ok });
      console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  " + extra : ""}`);
    },
    async shot(who, label) {
      await who.page.screenshot({ path: path.join(shots, `${String(results.length).padStart(2, "0")}-${who.name}-${label}.png`) }).catch(() => {});
    },
    done() {
      const failed = results.filter((r) => !r.ok).length;
      console.log(`\n${results.length - failed}/${results.length} passed. Screenshots: ${shots}`);
      return failed;
    },
  };
}

export async function startServer(persist) {
  const port = 8790 + Math.floor(Math.random() * 150);
  const url = `http://127.0.0.1:${port}`;
  const start = async () => {
    const proc = spawn("npx", ["wrangler", "dev", "--local", "--port", String(port), "--var", "DEV_AUTH:1", "--persist-to", persist], { cwd: serverDir, stdio: "ignore" });
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(url + "/config")).ok) return proc;
      } catch {}
      await sleep(500);
    }
    throw new Error("server didn't start");
  };
  let proc = await start();
  return {
    url,
    stop() {
      try {
        proc.kill("SIGTERM");
      } catch {}
    },
    async restart() {
      this.stop();
      await sleep(1000);
      proc = await start();
    },
  };
}

export async function launch(name, extraEnv = {}) {
  const profile = `e2e-${name}-${Date.now()}`;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    env: { ...process.env, ADAPT_PROFILE: profile, ADAPT_NO_KEYCHAIN: "1", ...extraEnv },
  });
  const page = await app.firstWindow();
  page.on("pageerror", (e) => console.log(`[${name} page error]`, e.message));
  await page.waitForSelector("text=What are we building?", { timeout: 30000 });
  return {
    name,
    app,
    page,
    profile,
    async close() {
      await app.close().catch(() => {});
      fs.rmSync(path.join(os.homedir(), "Library", "Application Support", `Adapt-${profile}`), { recursive: true, force: true });
    },
  };
}

export async function setFolder(who, folder) {
  await who.app.evaluate(({ ipcMain }, f) => {
    ipcMain.removeHandler("pickFolder");
    ipcMain.handle("pickFolder", () => f);
  }, folder);
}

export async function waitText(page, selector, timeout = 20000) {
  return page.waitForSelector(selector, { timeout }).then(() => true).catch(() => false);
}

export async function waitFor(fn, timeout = 60000, every = 500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(every);
  }
  return false;
}

export async function composer(page, text) {
  const box = page.locator('textarea[aria-label="Message"]');
  await box.click();
  await box.fill(text);
  await page.keyboard.press("Escape").catch(() => {});
  await box.press("Enter");
}

export async function claudeIdle(page, timeout = 180000) {
  await page.waitForSelector('button[title="Stop Claude"]', { timeout: 8000 }).catch(() => {});
  await page.waitForSelector('button[title="Stop Claude"]', { state: "detached", timeout }).catch(() => {});
}

export async function signIn(who, server, login) {
  await who.page.click("text=Sign in");
  await who.page.fill('input[placeholder="adapt-team-server.you.workers.dev"]', server);
  await who.page.click('button:has-text("Connect")');
  await who.page.waitForSelector('input[placeholder="Pick a name, like sam"]', { timeout: 10000 });
  await who.page.fill('input[placeholder="Pick a name, like sam"]', login);
  await who.page.click('div[role="dialog"] button:has-text("Sign in")');
  await who.page.waitForSelector(`text=@${login}`, { timeout: 15000 });
}

/** owner makes a team and invites guest, who joins. */
export async function teamUp(owner, guest, teamName) {
  await owner.page.click('button[aria-label="Team actions"]');
  await owner.page.click("text=New team");
  await owner.page.fill('input[placeholder="Rocket club"]', teamName);
  await owner.page.click('button:has-text("Create team")');
  await owner.page.waitForSelector(`h1:has-text('${teamName}')`, { timeout: 15000 });
  await owner.page.click('main button:has-text("Invite")');
  await owner.page.click('button:has-text("Make invite link")');
  const link = await (await owner.page.waitForSelector("input[readonly]", { timeout: 10000 })).inputValue();
  await owner.page.keyboard.press("Escape");
  await guest.page.click('button[aria-label="Team actions"]');
  await guest.page.click("text=Join a team");
  await guest.page.fill('input[placeholder="https://…/i/…#k=…"]', link);
  await guest.page.waitForSelector("text=invited you to", { timeout: 15000 });
  await guest.page.click('button:has-text("Join team")');
  await guest.page.waitForSelector(`h1:has-text('${teamName}')`, { timeout: 15000 });
  return link;
}

export async function pickModel(page, model = "Haiku") {
  await page.click('button:has-text("Default model")');
  await page.click(`text=${model}`);
}

export async function pickChip(page, current, next) {
  await page.click(`button:has-text("${current}")`);
  await page.click(`text=${next}`);
}
