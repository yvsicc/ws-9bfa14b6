#!/usr/bin/env node
// Makes the release signing key for automatic updates (free, ed25519).
//   node scripts/gen-update-key.mjs
// - Puts the PUBLIC key into apps/desktop/src/main/update-config.json (it ships inside the app).
// - Saves the PRIVATE key to ~/.adapt-release/update-signing-key (readable only by you).
//   Add it to GitHub: repo Settings > Secrets and variables > Actions > New secret, name ADAPT_UPDATE_KEY.
// Never commit the private key. Anyone with it could push updates to your team.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cfgPath = path.join(root, "apps/desktop/src/main/update-config.json");
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const keyDir = path.join(os.homedir(), ".adapt-release");
const keyFile = path.join(keyDir, "update-signing-key");

if (fs.existsSync(keyFile) && !process.argv.includes("--force")) {
  console.log(`A key already exists at ${keyFile}. Use --force to replace it (apps with the old public key will then refuse new updates).`);
  process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pub = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const priv = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");

fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
fs.writeFileSync(keyFile, priv + "\n", { mode: 0o600 });
cfg.publicKey = pub;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");

console.log("Public key saved in", path.relative(root, cfgPath));
console.log("Private key saved in", keyFile);
console.log("\nNext: add the private key as the GitHub Actions secret ADAPT_UPDATE_KEY:");
console.log(`  gh secret set ADAPT_UPDATE_KEY < "${keyFile}"`);
