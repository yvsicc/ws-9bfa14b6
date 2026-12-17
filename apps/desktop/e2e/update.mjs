// Update end-to-end test: a local update site (stands in for Netlify) with a signed feed.
// Checks that a signed interface update installs and loads, and that tampered or mismatched files are refused.
import { _electron as electron } from "playwright-core";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, "..");
const shots = path.join(appDir, "test-results", "update");
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const require = createRequire(import.meta.url);
const electronPath = require("electron");
const version = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8")).version;
const bump = (v) => v.split(".").map((n, i) => (i === 2 ? Number(n) + 1 : n)).join(".");
const uiVersion = bump(version);

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

/* ---------- a signing key and a site ---------- */
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pub = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const site = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-update-site-"));
fs.mkdirSync(path.join(site, "ui"));
const sha512 = (b) => crypto.createHash("sha512").update(b).digest("base64");

function bundle(marker) {
  const dir = path.join(appDir, "out/renderer");
  const files = {};
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else files[path.relative(dir, p).split(path.sep).join("/")] = fs.readFileSync(p);
    }
  };
  walk(dir);
  files["index.html"] = Buffer.from(files["index.html"].toString().replace("<body>", `<body><div id="ui-marker" hidden>${marker}</div>`));
  const enc = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.toString("base64")]));
  return zlib.gzipSync(Buffer.from(JSON.stringify({ version: uiVersion, files: enc })));
}

function publish({ tamper = false, badChecksum = false, appVersion = version } = {}) {
  const gz = bundle(`ui-${uiVersion}`);
  fs.writeFileSync(path.join(site, "ui", `ui-${uiVersion}.json.gz`), badChecksum ? Buffer.concat([gz, Buffer.from("x")]) : gz);
  const manifest = {
    version: appVersion,
    notes: "Test interface update",
    date: new Date().toISOString(),
    ui: { version: uiVersion, minAppVersion: version, url: `ui/ui-${uiVersion}.json.gz`, sha512: sha512(gz) },
    platforms: {},
  };
  const json = Buffer.from(JSON.stringify(manifest));
  const sig = crypto.sign(null, json, privateKey).toString("base64");
  fs.writeFileSync(path.join(site, "latest.json"), tamper ? Buffer.from(JSON.stringify({ ...manifest, notes: "evil" })) : json);
  fs.writeFileSync(path.join(site, "latest.json.sig"), sig);
}

const server = http.createServer((req, res) => {
  const p = path.join(site, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(site) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200).end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const feed = `http://127.0.0.1:${server.address().port}`;

const profile = `e2e-update-${Date.now()}`;
const app = await electron.launch({
  executablePath: electronPath,
  args: [appDir],
  env: { ...process.env, ADAPT_PROFILE: profile, ADAPT_NO_KEYCHAIN: "1", ADAPT_UPDATE_URL: feed, ADAPT_UPDATE_PUBLIC_KEY: pub },
});
const page = await app.firstWindow();
await page.waitForSelector("text=What are we building?", { timeout: 30000 });

async function checkNow() {
  return page.evaluate(() => window.adapt.checkForUpdates());
}

try {
  // 1. Tampered feed: refused.
  publish({ tamper: true });
  let s = await checkNow();
  check("a tampered feed is refused", s.status === "error" && /signed/.test(s.error ?? ""), s.error ?? s.status);

  // 2. Right signature, wrong bundle bytes: refused.
  publish({ badChecksum: true });
  s = await checkNow();
  check("a bundle that doesn't match its checksum is refused", s.status === "error" && /checksum/.test(s.error ?? ""), s.error ?? s.status);
  check("nothing was installed", !(await page.$("#ui-marker")));

  // 3. A good interface update installs and loads.
  publish();
  s = await checkNow();
  check("a signed interface update downloads", s.status === "ready" && s.available?.kind === "ui", s.status);
  await page.click('button[title="Settings"]');
  await page.click("text=Updates");
  await page.screenshot({ path: path.join(shots, "01-ready.png") });
  await page.click('button:has-text("Reload now")');
  await page.waitForSelector("#ui-marker", { state: "attached", timeout: 20000 }).catch(() => {});
  const marker = await page.$eval("#ui-marker", (e) => e.textContent).catch(() => null);
  check("the new interface is running", marker === `ui-${uiVersion}`, String(marker));
  await page.waitForSelector("text=What are we building?", { timeout: 20000 });
  check("the app still works after the update", true);
  await page.screenshot({ path: path.join(shots, "02-after.png") });

  // 4. A newer app version in a development build: noticed, not installed.
  publish({ appVersion: bump(bump(version)) });
  s = await checkNow();
  check("a new app version is noticed (dev builds don't install it)", s.available?.kind === "app" && /Development builds/.test(s.error ?? ""), s.error ?? "");
} catch (e) {
  console.log("ERROR", e);
  check("no unexpected errors", false, String(e).slice(0, 300));
  await page.screenshot({ path: path.join(shots, "error.png") }).catch(() => {});
} finally {
  await app.close().catch(() => {});
  server.close();
  fs.rmSync(path.join(os.homedir(), "Library", "Application Support", `Adapt-${profile}`), { recursive: true, force: true });
  fs.rmSync(site, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed. Screenshots: ${shots}`);
process.exit(failed ? 1 : 0);
