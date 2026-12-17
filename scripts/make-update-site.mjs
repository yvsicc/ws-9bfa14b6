#!/usr/bin/env node
// Builds the Netlify update site: a signed latest.json plus a small UI bundle.
// The big installers stay on GitHub Releases; latest.json points at them.
//
//   node scripts/make-update-site.mjs --version 0.2.0 --assets dist/ --download-base https://github.com/me/adapt/releases/download/v0.2.0 --out site
//   node scripts/make-update-site.mjs --ui-only --ui-version 0.2.1 --previous https://adapt-updates.netlify.app/latest.json --out site
//
// Needs ADAPT_UPDATE_KEY (the private key from gen-update-key.mjs) in the environment.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
    return acc;
  }, []),
);
const out = path.resolve(args.out ?? "site");
const keyB64 = (process.env.ADAPT_UPDATE_KEY ?? "").trim();
if (!keyB64) {
  console.error("ADAPT_UPDATE_KEY isn't set. Run scripts/gen-update-key.mjs and add the key as a secret.");
  process.exit(1);
}
const key = crypto.createPrivateKey({ key: Buffer.from(keyB64, "base64"), format: "der", type: "pkcs8" });
const sha512 = (buf) => crypto.createHash("sha512").update(buf).digest("base64");
const appVersion = JSON.parse(fs.readFileSync(path.join(root, "apps/desktop/package.json"), "utf8")).version;

function uiBundle(version) {
  const dir = path.join(root, "apps/desktop/out/renderer");
  if (!fs.existsSync(path.join(dir, "index.html"))) throw new Error("Build the app first (npm run build).");
  const files = {};
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else files[path.relative(dir, p).split(path.sep).join("/")] = fs.readFileSync(p).toString("base64");
    }
  };
  walk(dir);
  return zlib.gzipSync(Buffer.from(JSON.stringify({ version, files })), { level: 9 });
}

function platformOf(name) {
  if (/mac.*arm64.*\.zip$|arm64.*mac.*\.zip$/i.test(name)) return ["darwin-arm64", "zip"];
  if (/mac.*\.zip$/i.test(name)) return ["darwin-x64", "zip"];
  if (/\.exe$/i.test(name) && !/blockmap/i.test(name)) return [/arm64/i.test(name) ? "win32-arm64" : "win32-x64", "nsis"];
  if (/\.AppImage$/i.test(name)) return [/arm64/i.test(name) ? "linux-arm64" : "linux-x64", "appimage"];
  return null;
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "ui"), { recursive: true });

let manifest;
if (args["ui-only"]) {
  const prevUrl = args.previous;
  if (!prevUrl) throw new Error("--ui-only needs --previous <url of the current latest.json>");
  manifest = await (await fetch(prevUrl)).json();
} else {
  const version = args.version ?? appVersion;
  const base = String(args["download-base"] ?? "").replace(/\/+$/, "");
  if (!base) throw new Error("--download-base is required (where the installers live).");
  const assets = path.resolve(args.assets ?? "dist");
  const platforms = {};
  for (const f of fs.readdirSync(assets)) {
    const p = platformOf(f);
    if (!p) continue;
    const buf = fs.readFileSync(path.join(assets, f));
    platforms[p[0]] = { url: `${base}/${encodeURIComponent(f)}`, sha512: sha512(buf), kind: p[1], size: buf.length };
  }
  if (!Object.keys(platforms).length) throw new Error(`No installers found in ${assets}.`);
  manifest = { version, notes: String(args.notes ?? ""), date: new Date().toISOString(), minVersion: args["min-version"] ?? undefined, ui: null, platforms };
}

const uiVersion = args["ui-version"] ?? null;
if (uiVersion) {
  const gz = uiBundle(uiVersion);
  const name = `ui/ui-${uiVersion}.json.gz`;
  fs.writeFileSync(path.join(out, name), gz);
  manifest.ui = { version: uiVersion, minAppVersion: args["ui-min-app"] ?? manifest.version, url: name, sha512: sha512(gz) };
  if (args.notes) manifest.notes = String(args.notes);
}

const json = Buffer.from(JSON.stringify(manifest, null, 2));
fs.writeFileSync(path.join(out, "latest.json"), json);
fs.writeFileSync(path.join(out, "latest.json.sig"), crypto.sign(null, json, key).toString("base64"));
fs.writeFileSync(
  path.join(out, "_headers"),
  "/latest.json\n  Cache-Control: no-cache\n/latest.json.sig\n  Cache-Control: no-cache\n/ui/*\n  Cache-Control: public, max-age=31536000, immutable\n",
);
const links = Object.entries(manifest.platforms)
  .map(([k, v]) => `<li><a href="${v.url}">${k.replace("darwin", "Mac").replace("win32", "Windows").replace("linux", "Linux")}</a></li>`)
  .join("");
fs.writeFileSync(
  path.join(out, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>Adapt ${manifest.version}</title><body style="font:15px/1.6 -apple-system,Segoe UI,sans-serif;background:#0e0e10;color:#ececef;max-width:520px;margin:60px auto;padding:0 20px"><h1>Adapt ${manifest.version}</h1><p>Download for your computer:</p><ul>${links}</ul><p style="color:#9a9aa3">Mac: the first time, right-click the app and choose Open. After that, Adapt updates itself.</p></body>`,
);
console.log(`Update site written to ${out}: app ${manifest.version}${manifest.ui ? `, interface ${manifest.ui.version}` : ""}, ${Object.keys(manifest.platforms).length} platforms.`);
