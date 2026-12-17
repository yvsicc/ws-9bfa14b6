// Shared GitHub mode and Claude-to-Claude test, against a local "origin" repo (no GitHub needed).
// alice's Claude works on its own branch, pushes, posts a pull request; bob brings it into his copy after
// the safety checks. Then alice's Claude asks bob's Claude something, bob's Claude answers by itself,
// and pausing Claude-to-Claude replies stops it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  claudeIdle, composer, git, launch, makeChecker, pickChip, pickModel, setFolder, signIn, sleep, startServer, teamUp, waitFor, waitText,
} from "./lib.mjs";

const t = makeChecker("github");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-gh-"));
const origin = path.join(root, "origin.git");
const seed = path.join(root, "seed");
const wsA = path.join(root, "alice");
const wsB = path.join(root, "bob");
const worktrees = path.join(root, "worktrees");
git(root, "init", "-q", "--bare", "-b", "main", origin);
fs.mkdirSync(seed);
fs.writeFileSync(path.join(seed, "notes.txt"), "line one\nline two\nline three\n");
git(seed, "init", "-q", "-b", "main");
git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A");
git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "start");
git(seed, "remote", "add", "origin", origin);
git(seed, "push", "-q", "-u", "origin", "main");
git(root, "clone", "-q", origin, wsA);
git(root, "clone", "-q", origin, wsB);
for (const w of [wsA, wsB]) {
  git(w, "config", "user.name", path.basename(w));
  git(w, "config", "user.email", `${path.basename(w)}@example.com`);
}

const server = await startServer(path.join(root, "server"));
const env = { ADAPT_WORKTREES_DIR: worktrees };
const alice = await launch("alice", env);
const bob = await launch("bob", env);
await setFolder(alice, wsA);
await setFolder(bob, wsB);

try {
  await signIn(alice, server.url, "alice");
  await signIn(bob, server.url, "bob");
  await teamUp(alice, bob, "Shippers");
  t.check("team ready", true);

  /* ---------- alice starts a shared GitHub session ---------- */
  await alice.page.click('aside button:has-text("New session")');
  await alice.page.waitForSelector("text=What's Shippers building?");
  await pickChip(alice.page, "Private", "Shared GitHub");
  await pickModel(alice.page);
  await composer(alice.page, "Use the Edit tool to change 'line three' to 'line 3' in notes.txt. Do nothing else, then say done.");
  t.check("a GitHub-mode session starts", await waitText(alice.page, "text=Shared GitHub mode", 15000));
  await claudeIdle(alice.page);
  const aliceTree = fs.readdirSync(path.join(worktrees, "alice"))[0];
  const aliceDir = path.join(worktrees, "alice", aliceTree);
  t.check("alice's Claude worked in its own worktree", fs.readFileSync(path.join(aliceDir, "notes.txt"), "utf8").includes("line 3"));
  t.check("alice's own clone is untouched", fs.readFileSync(path.join(wsA, "notes.txt"), "utf8").includes("line three"));
  const branch = git(aliceDir, "branch", "--show-current").trim();
  t.check("it's on an adapt/alice branch", branch.startsWith("adapt/alice/"), branch);
  await t.shot(alice, "worked");

  await alice.page.click('button[aria-label="More"]');
  await alice.page.click("text=Push and open a pull request");
  await alice.page.fill('div[role="dialog"] input', "Make line three a number");
  await alice.page.click('button:has-text("Push and open")');
  t.check("alice posts a pull request", await waitText(alice.page, "text=Pull request · you", 30000));
  t.check("the branch reached origin", git(origin, "branch", "--list", branch).includes(branch));

  /* ---------- bob brings it in ---------- */
  const title = "Use the Edit tool to change 'line three' to 'line 3' in notes.txt. Do nothing else, then say done.".slice(0, 57) + "…";
  t.check("bob sees the session", await waitText(bob.page, `nav >> text=${title.slice(0, 30)}`, 20000));
  await bob.page.click(`nav >> text=${title.slice(0, 30)}`);
  t.check("bob sees the pull request", await waitText(bob.page, "text=Pull request · @alice", 15000));
  await bob.page.click('button:has-text("Choose folder")');
  t.check("bob's worktree is ready", await waitText(bob.page, "text=Your Claude is set up for this session", 30000));
  await pickModel(bob.page);
  await bob.page.click('button:has-text("Bring into my copy")');
  t.check("the safety checks pass", await waitText(bob.page, "text=Safety checks found nothing worrying", 30000));
  await bob.page.click('button:has-text("View changes")');
  await t.shot(bob, "pr-checked");
  await bob.page.click('button:has-text("Merge into my branch")');
  t.check("bob merges it", await waitText(bob.page, "text=Merged into your branch", 30000));
  const bobTree = path.join(worktrees, "bob", fs.readdirSync(path.join(worktrees, "bob"))[0]);
  t.check("bob's worktree has the change", fs.readFileSync(path.join(bobTree, "notes.txt"), "utf8").includes("line 3"));

  /* ---------- Claude to Claude ---------- */
  await alice.page.click(`nav >> text=${title.slice(0, 30)}`);
  await composer(alice.page, "Reply with exactly this sentence and nothing else: @bob-claude what is the first line of notes.txt in your copy?");
  t.check("bob's Claude answers alice's Claude by itself", await waitText(bob.page, "text=Your Claude is answering alice's Claude", 120000));
  await waitFor(async () => (await alice.page.locator("text=bob's Claude").count()) >= 2, 150000);
  await claudeIdle(bob.page, 150000);
  await sleep(3000);
  t.check("bob's Claude replied in the room", (await alice.page.content()).toLowerCase().includes("line one"));
  await t.shot(alice, "claude-to-claude");

  /* ---------- pausing stops Claude-to-Claude replies ---------- */
  await composer(alice.page, "/pause-claudes");
  t.check("replies paused", await waitText(alice.page, "text=Claude replies paused", 15000));
  // Count bob's Claude's turns straight from the shared log, so a silent turn can't hide.
  const bobTurns = () =>
    bob.page.evaluate(async () => {
      const [team] = await window.adapt.teams();
      const [session] = await window.adapt.teamSessions(team.id);
      const me = (await window.adapt.account()).user.id;
      const entries = await window.adapt.teamEntries(team.id, session.id);
      return entries.filter((e) => e.sender === me && e.payload?.k === "claude.turn" && e.payload.phase === "start").length;
    });
  const before = await bobTurns();
  await composer(alice.page, "Reply with exactly this sentence and nothing else: @bob-claude are you there?");
  await claudeIdle(alice.page, 120000);
  await sleep(8000);
  const after = await bobTurns();
  t.check("bob's Claude stayed quiet while paused", after === before && before > 0, `${before} → ${after}`);
  await t.shot(bob, "paused");
} catch (e) {
  console.log("ERROR", e);
  t.check("no unexpected errors", false, String(e).slice(0, 300));
  await t.shot(alice, "error");
  await t.shot(bob, "error");
} finally {
  await alice.close();
  await bob.close();
  server.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(t.done() ? 1 : 0);
