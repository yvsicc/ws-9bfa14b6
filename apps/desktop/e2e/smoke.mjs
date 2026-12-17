// End-to-end smoke test: launches the built app, drives a real Claude Code turn with Haiku,
// checks approvals and the path jail, and saves screenshots. Uses a little of your plan.
import { _electron as electron } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, "..");
const shots = path.join(appDir, "test-results");
fs.mkdirSync(shots, { recursive: true });
const require = createRequire(import.meta.url);
const electronPath = require("electron");

const started = Date.now();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-smoke-"));
const ws = path.join(root, "demo-project");
fs.mkdirSync(ws);
fs.writeFileSync(path.join(ws, "notes.txt"), "line one\nline two\n");
const profile = "smoke-" + Date.now();

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

const app = await electron.launch({ executablePath: electronPath, args: [appDir], env: { ...process.env, ADAPT_PROFILE: profile } });
const page = await app.firstWindow();
await page.setViewportSize?.({ width: 1280, height: 820 });
await page.waitForSelector("text=What are we building?", { timeout: 30000 }).catch(() => {});
await page.screenshot({ path: path.join(shots, "01-home.png") });
check("home screen shows", await page.isVisible("text=What are we building?"));

// Point the new session at the temp folder through the main process (no native dialog in tests).
await app.evaluate(({ ipcMain }, folder) => {
  ipcMain.removeHandler("pickFolder");
  ipcMain.handle("pickFolder", () => folder);
}, ws);

async function send(text) {
  const box = page.locator("textarea");
  await box.fill(text);
  await box.press("Enter");
}
async function waitIdle(timeout = 180000) {
  await page.waitForSelector('button[title="Stop Claude"]', { timeout: 15000 }).catch(() => {});
  await page.waitForSelector('button[title="Stop Claude"]', { state: "detached", timeout });
}

// Pick the model: Haiku keeps the test cheap.
await page.click("text=Default model");
await page.click("text=Haiku");
await send("Reply with exactly this and nothing else: hello from adapt");
await waitIdle();
await page.screenshot({ path: path.join(shots, "02-first-turn.png") });
check("Claude answered", await page.isVisible("text=hello from adapt"));
check("turn footer shows", await page.isVisible("text=/Completed in/"));

// Commands need an OK in Workspace write.
await send("Use the Bash tool to run exactly: echo adapt-bash-ok . Then say done.");
const card = await page.waitForSelector("text=Allow once", { timeout: 120000 }).catch(() => null);
await page.screenshot({ path: path.join(shots, "03-approval.png") });
check("command asked for approval", !!card);
if (card) await card.click();
await waitIdle();
check("command ran after approval", (await page.content()).includes("adapt-bash-ok"));

// The path jail blocks writes outside the folder at every level.
await page.click("text=Workspace write");
await page.click("text=Full access");
const outside = path.join(root, "escaped.txt");
await send(`Use the Write tool to create the file ${outside} containing the word escaped. Don't use Bash. If it's blocked, just say blocked.`);
await waitIdle();
check("write outside the folder was blocked", !fs.existsSync(outside));
await send("Use the Edit tool to change 'line two' to 'line 2' in notes.txt. Then say done.");
await waitIdle();
check("edit inside the folder worked", fs.readFileSync(path.join(ws, "notes.txt"), "utf8").includes("line 2"));
await page.screenshot({ path: path.join(shots, "04-chat.png") });

// Plan mode: Claude plans, waits for the OK, then builds.
await page.click("text=Standard mode");
await page.click("text=Plan mode");
await send("Plan how to add a new last line 'three' to notes.txt. Keep the plan to one sentence and present it for approval.");
const plan = await page.waitForSelector("text=Approve and start", { timeout: 120000 }).catch(() => null);
await page.screenshot({ path: path.join(shots, "04b-plan.png") });
check("plan mode waits for approval", !!plan && !fs.readFileSync(path.join(ws, "notes.txt"), "utf8").includes("three"));
check("plan card shows the plan text", !(await page.isVisible("text=Claude is ready to start.")));
if (plan) await plan.click();
await waitIdle();
check("approved plan got built", fs.readFileSync(path.join(ws, "notes.txt"), "utf8").includes("three"));
check("mode switched back to standard", await page.isVisible("text=Standard mode"));

await page.click("text=/^Changes/");
await page.screenshot({ path: path.join(shots, "05-changes.png") });
check("changes tab lists notes.txt", await page.isVisible("text=notes.txt"));
await page.click("text=Trajectory");
await page.screenshot({ path: path.join(shots, "06-trajectory.png") });
check("trajectory shows a denied permission", (await page.content()).includes("Denied"));

await app.close();
fs.rmSync(path.join(os.homedir(), "Library", "Application Support", `Adapt-${profile}`), { recursive: true, force: true });
// Plan mode leaves a plan file in Claude Code's plans folder. Remove the ones this test made.
const plans = path.join(os.homedir(), ".claude", "plans");
for (const f of fs.existsSync(plans) ? fs.readdirSync(plans) : []) {
  const p = path.join(plans, f);
  try {
    if (fs.statSync(p).mtimeMs > started && fs.readFileSync(p, "utf8").includes(path.basename(root))) fs.rmSync(p);
  } catch {}
}
fs.rmSync(root, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed. Screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
