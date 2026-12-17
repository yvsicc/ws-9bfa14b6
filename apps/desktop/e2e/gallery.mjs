// Screenshots of every main screen for a visual review. No Claude turns, so it costs nothing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { composer, git, launch, makeChecker, setFolder, signIn, startServer, teamUp } from "./lib.mjs";

const t = makeChecker("gallery");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-gallery-"));
const ws = path.join(root, "website");
fs.mkdirSync(ws);
fs.writeFileSync(path.join(ws, "index.html"), "<h1>hi</h1>\n");
git(ws, "init", "-q", "-b", "main");
git(ws, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
git(ws, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "start");
const server = await startServer(path.join(root, "server"));
const alice = await launch("alice");
const bob = await launch("bob");
await setFolder(alice, ws);
await setFolder(bob, ws);
const shot = (who, label) => t.shot(who, label);

try {
  await shot(alice, "home-signed-out");
  await alice.page.click("text=Sign in");
  await alice.page.fill('input[placeholder="adapt-team-server.you.workers.dev"]', server.url);
  await alice.page.click('button:has-text("Connect")');
  await alice.page.waitForSelector('input[placeholder="Pick a name, like sam"]');
  await shot(alice, "sign-in");
  await alice.page.keyboard.press("Escape");
  await signIn(alice, server.url, "alice");
  await signIn(bob, server.url, "bob");
  await teamUp(alice, bob, "Design crew");
  await shot(alice, "team-page");

  await alice.page.click('aside button:has-text("New session")');
  await alice.page.waitForSelector("text=What's Design crew building?");
  await alice.page.click('button:has-text("Private")');
  await shot(alice, "home-team-sync-menu");
  await alice.page.keyboard.press("Escape");
  await alice.page.click('button:has-text("To my Claude")');
  await alice.page.click("text=Team only");
  await composer(alice.page, "Let's redo the landing page. @bob can you look at the copy?");
  await alice.page.waitForSelector("text=started this session");
  await alice.page.click('button:has-text("To my Claude")');
  await alice.page.click("text=Team only");
  await composer(alice.page, "I'll get my Claude to sketch the layout once you're in.");
  await shot(alice, "session-team-only");

  await bob.page.click("nav >> text=Let's redo the landing page");
  await bob.page.waitForSelector("text=Choose folder");
  await shot(bob, "session-not-set-up");
  await bob.page.locator('textarea[aria-label="Message"]').fill("Sure. @ali");
  await bob.page.waitForSelector("text=@alice-claude");
  await shot(bob, "mention-popup");
  await bob.page.locator('textarea[aria-label="Message"]').fill("");
  await composer(bob.page, "Looking now. The headline is too long.");
  await alice.page.waitForSelector("text=The headline is too long");
  await shot(alice, "session-reply");

  await bob.page.click('aside button:has-text("Inbox")');
  await shot(bob, "inbox");
  await bob.page.click('button[title="Account and settings"]');
  await bob.page.click("div[role=dialog] button:has-text(\"Teams\")");
  await shot(bob, "settings-teams");
  await bob.page.click("div[role=dialog] button:has-text(\"General\")");
  await shot(bob, "settings-general");
  await bob.page.click("div[role=dialog] button:has-text(\"Updates\")");
  await shot(bob, "settings-updates");
  await bob.page.keyboard.press("Escape");

  await alice.page.click("nav >> text=Design crew");
  await alice.page.click('main button:has-text("Invite")');
  await alice.page.click('button:has-text("Make invite link")');
  await alice.page.waitForSelector("input[readonly]");
  await shot(alice, "invite-made");
  await alice.page.keyboard.press("Escape");
  await alice.page.click('button[aria-label="Remove @bob"]');
  await shot(alice, "remove-confirm");
  await alice.page.keyboard.press("Escape");

  await alice.page.setViewportSize?.({ width: 960, height: 640 });
  await alice.page.click("nav >> text=Let's redo the landing page");
  await shot(alice, "narrow-window");
  t.check("gallery captured", true);
} catch (e) {
  console.log("ERROR", e);
  t.check("gallery captured", false, String(e).slice(0, 300));
  await shot(alice, "error");
  await shot(bob, "error");
} finally {
  await alice.close();
  await bob.close();
  server.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(t.done() ? 1 : 0);
