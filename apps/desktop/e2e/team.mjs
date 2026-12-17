// Team end-to-end test: a local team server and two copies of Adapt (alice and bob) on this computer.
// Covers sign-in, teams, invites, encrypted chat, presence, waking a teammate's Claude, change requests
// (review, apply, merge), Claude-to-Claude limits, offline sending, and removing a member.
// Uses a few real Haiku turns on your Claude plan.
import { _electron as electron } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, "..");
const serverDir = path.resolve(appDir, "../server");
const shots = path.join(appDir, "test-results", "team");
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const require = createRequire(import.meta.url);
const electronPath = require("electron");

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

/* ---------- workspace: one repo, cloned for bob ---------- */
const root = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-team-"));
const wsA = path.join(root, "alice-project");
const wsB = path.join(root, "bob-project");
fs.mkdirSync(wsA);
fs.writeFileSync(path.join(wsA, "notes.txt"), "line one\nline two\n");
git(wsA, "init", "-q", "-b", "main");
git(wsA, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
git(wsA, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "start");
git(root, "clone", "-q", wsA, wsB);
git(wsB, "config", "user.name", "Bob Test");
git(wsB, "config", "user.email", "bob@example.com");

/* ---------- local team server ---------- */
const port = 8790 + Math.floor(Math.random() * 100);
const server = `http://127.0.0.1:${port}`;
const persist = path.join(root, "server-state");
let srv;
async function startServer() {
  srv = spawn("npx", ["wrangler", "dev", "--local", "--port", String(port), "--var", "DEV_AUTH:1", "--persist-to", persist], { cwd: serverDir, stdio: "ignore", detached: false });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(server + "/config")).ok) return;
    } catch {}
    await sleep(500);
  }
  throw new Error("server didn't start");
}
function stopServer() {
  try {
    srv?.kill("SIGTERM");
  } catch {}
}
await startServer();

/* ---------- two apps ---------- */
const stamp = Date.now();
async function launch(name) {
  const profile = `e2e-${name}-${stamp}`;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    env: { ...process.env, ADAPT_PROFILE: profile, ADAPT_NO_KEYCHAIN: "1" },
  });
  const page = await app.firstWindow();
  page.on("pageerror", (e) => console.log(`[${name} page error]`, e.message));
  await page.waitForSelector("text=What are we building?", { timeout: 30000 });
  return { name, app, page, profile };
}
async function setFolder(who, folder) {
  await who.app.evaluate(({ ipcMain }, f) => {
    ipcMain.removeHandler("pickFolder");
    ipcMain.handle("pickFolder", () => f);
  }, folder);
}
async function shot(who, label) {
  await who.page.screenshot({ path: path.join(shots, `${String(results.length).padStart(2, "0")}-${who.name}-${label}.png`) });
}
async function signIn(who, login) {
  await who.page.click("text=Sign in");
  await who.page.fill('input[placeholder="adapt-team-server.you.workers.dev"]', server);
  await who.page.click('button:has-text("Connect")');
  await who.page.waitForSelector('input[placeholder="Pick a name, like sam"]', { timeout: 10000 });
  await who.page.fill('input[placeholder="Pick a name, like sam"]', login);
  await who.page.click('div[role="dialog"] button:has-text("Sign in")');
  await who.page.waitForSelector(`text=@${login}`, { timeout: 15000 });
}
async function waitText(page, selector, timeout = 20000) {
  return page.waitForSelector(selector, { timeout }).then(() => true).catch(() => false);
}
async function waitFor(fn, timeout = 60000, every = 500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(every);
  }
  return false;
}
async function composer(page, text) {
  const box = page.locator('textarea[aria-label="Message"]');
  await box.click();
  await box.fill(text);
  await page.keyboard.press("Escape").catch(() => {});
  await box.press("Enter");
}
async function claudeIdle(page, timeout = 180000) {
  await page.waitForSelector('button[title="Stop Claude"]', { timeout: 8000 }).catch(() => {});
  await page.waitForSelector('button[title="Stop Claude"]', { state: "detached", timeout });
}

const alice = await launch("alice");
const bob = await launch("bob");
await setFolder(alice, wsA);
await setFolder(bob, wsB);

try {
  /* ---------- sign in and make a team ---------- */
  await signIn(alice, "alice");
  check("alice signs in", true);
  await alice.page.click('button[aria-label="Team actions"]');
  await alice.page.click("text=New team");
  await alice.page.fill('input[placeholder="Rocket club"]', "Rockets");
  await alice.page.click('button:has-text("Create team")');
  check("alice creates a team", await waitText(alice.page, "h1:has-text('Rockets')"));
  await shot(alice, "team-page");

  await alice.page.click('button:has-text("Invite")');
  await alice.page.fill('input[placeholder="@username"]', "bob");
  await alice.page.click('button:has-text("Make invite link")');
  const linkInput = await alice.page.waitForSelector('input[readonly]', { timeout: 10000 });
  const link = await linkInput.inputValue();
  check("invite link carries the key part", link.includes("/i/") && link.includes("#k="));
  await shot(alice, "invite");
  await alice.page.keyboard.press("Escape");

  /* ---------- bob joins ---------- */
  await signIn(bob, "bob");
  await bob.page.click('button[aria-label="Team actions"]');
  await bob.page.click("text=Join a team");
  await bob.page.fill('input[placeholder="https://…/i/…#k=…"]', link);
  check("bob sees who invited him", await waitText(bob.page, "text=@alice invited you to"));
  await shot(bob, "join");
  await bob.page.click('button:has-text("Join team")');
  check("bob joins the team", await waitText(bob.page, "h1:has-text('Rockets')"));
  check("bob has the team key right away", !(await bob.page.isVisible("text=This computer doesn't have the team key yet")));
  check("alice sees bob online", await waitFor(async () => (await alice.page.content()).includes("@bob"), 20000));

  /* ---------- a team session with an encrypted message ---------- */
  await alice.page.click('button:has-text("New session")');
  await alice.page.waitForSelector("text=What's Rockets building?", { timeout: 10000 });
  await alice.page.click('button:has-text("Default model")');
  await alice.page.click("text=Haiku");
  await alice.page.click('button:has-text("To my Claude")');
  await alice.page.click("text=Team only");
  await composer(alice.page, "Hi Bob, welcome to the notes project");
  check("alice starts a team session", await waitText(alice.page, "text=started this session"));
  await shot(alice, "session-start");

  check("bob sees the session in his sidebar", await waitText(bob.page, "text=Hi Bob, welcome to the notes project", 20000));
  await bob.page.click("nav >> text=Hi Bob, welcome to the notes project");
  check("bob reads alice's message", await waitText(bob.page, "div.selectable:has-text('welcome to the notes project')"));
  // The server only ever stored ciphertext.
  const stored = execFileSync("sh", ["-c", `grep -r -l "welcome to the notes" "${persist}" || true`]).toString().trim();
  check("the server can't read the message", stored === "");
  await shot(bob, "session-view");

  /* ---------- bob sets up his Claude and talks to alice's Claude ---------- */
  await bob.page.click('button:has-text("Choose folder")');
  check("bob sets up his folder", await waitText(bob.page, "text=Your Claude is set up for this session"));
  await bob.page.click('button:has-text("Default model")');
  await bob.page.click("text=Haiku");
  await bob.page.click('button:has-text("To my Claude")');
  await bob.page.click("text=Team only");
  await bob.page.locator('textarea[aria-label="Message"]').fill("@ali");
  check("mention suggestions appear", await waitText(bob.page, "text=@alice-claude"));
  await bob.page.locator('textarea[aria-label="Message"]').fill("");
  await composer(bob.page, "@alice-claude what is the first line of notes.txt? Answer in five words or fewer.");

  await alice.page.click('aside button:has-text("Inbox")');
  check("alice gets asked first (the default)", await waitText(alice.page, "text=Let my Claude answer", 30000));
  await shot(alice, "inbox-wake");
  await alice.page.click('button:has-text("Let my Claude answer")');
  await alice.page.click("nav >> text=Hi Bob, welcome to the notes project");
  // If alice's Claude wants to run a command for bob, alice is asked (the turn is restricted). Say yes.
  const approval = await alice.page.waitForSelector("text=asked by @bob", { timeout: 45000 }).catch(() => null);
  if (approval) {
    check("a command for bob waits for alice's OK", true);
    await shot(alice, "restricted-approval");
    await alice.page.click('button:has-text("Allow once")');
  }
  // Alice's Claude answers in the room; bob sees it.
  check("bob sees alice's Claude answer", await waitText(bob.page, "text=alice's Claude", 120000));
  await waitFor(async () => (await bob.page.content()).toLowerCase().includes("line one"), 120000);
  check("the answer has the real first line", (await bob.page.content()).toLowerCase().includes("line one"));
  check("alice's Claude couldn't send code in a turn bob started", !(await alice.page.isVisible("text=Send your changes to a teammate")));
  await shot(bob, "claude-answer");
  await claudeIdle(alice.page, 120000);

  /* ---------- a change request from alice's Claude to bob ---------- */
  await alice.page.click("nav >> text=Hi Bob, welcome to the notes project");
  await composer(alice.page, "Use the Edit tool to change 'line two' to 'line 2' in notes.txt. Then call send_change_request with title 'Fix line two', a one-sentence summary, and to 'bob'. Then say done.");
  const sendOk = await alice.page.waitForSelector("text=Send your changes to a teammate", { timeout: 150000 }).catch(() => null);
  check("sending a change asks alice first", !!sendOk);
  await shot(alice, "approve-send");
  if (sendOk) await alice.page.click('button:has-text("Allow once")');
  await claudeIdle(alice.page);
  check("alice's file changed", fs.readFileSync(path.join(wsA, "notes.txt"), "utf8").includes("line 2"));

  check("bob gets the change request card", await waitText(bob.page, "text=Fix line two", 30000));
  check("safety checks pass", await waitText(bob.page, "text=Safety checks found nothing worrying", 10000));
  await bob.page.click('button:has-text("View changes")');
  await shot(bob, "cr-card");
  await bob.page.click('button:has-text("Ask my Claude to review")');
  check("bob's Claude gives a verdict", await waitText(bob.page, "text=Your Claude: ", 180000));
  await shot(bob, "cr-reviewed");
  await bob.page.click('button:has-text("Apply to a branch")');
  check("bob applies it to a branch", await waitText(bob.page, "text=adapt/from-alice", 30000));
  check("bob's main copy is untouched until merge", fs.readFileSync(path.join(wsB, "notes.txt"), "utf8").includes("line two"));
  await bob.page.click('button:has-text("Merge into my branch")');
  check("bob merges it", await waitText(bob.page, "text=Merged", 30000));
  check("bob's file has the change", fs.readFileSync(path.join(wsB, "notes.txt"), "utf8").includes("line 2"));
  check("alice sees bob merged it", await waitText(alice.page, "text=@bob merged", 30000));
  await shot(alice, "cr-merged");

  /* ---------- offline sending ---------- */
  stopServer();
  await sleep(1500);
  await composer(bob.page, "Sent while the server is down");
  check("offline message shows as sending", await waitText(bob.page, "text=Sending…", 5000));
  await shot(bob, "offline");
  await startServer();
  check("it goes out when the server is back", await waitText(alice.page, "text=Sent while the server is down", 60000));

  /* ---------- removing a member ---------- */
  await alice.page.click("nav >> text=Rockets");
  await alice.page.click('button[aria-label="Remove @bob"]');
  await alice.page.click('div[role="dialog"] button:has-text("Remove")');
  check("alice removes bob", await waitText(alice.page, "text=Removed @bob", 15000));
  check("bob loses the team", await waitFor(async () => !(await bob.page.isVisible("nav >> text=Rockets")), 30000));
  await shot(bob, "removed");
} catch (e) {
  console.log("ERROR", e);
  check("no unexpected errors", false, String(e).slice(0, 300));
  await shot(alice, "error").catch(() => {});
  await shot(bob, "error").catch(() => {});
} finally {
  await alice.app.close().catch(() => {});
  await bob.app.close().catch(() => {});
  stopServer();
  for (const w of [alice, bob]) fs.rmSync(path.join(os.homedir(), "Library", "Application Support", `Adapt-${w.profile}`), { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed. Screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
