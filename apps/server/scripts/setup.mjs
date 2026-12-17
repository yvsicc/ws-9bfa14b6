#!/usr/bin/env node
// One-time setup and deploy of the Adapt team server on your free Cloudflare account.
//   npx wrangler login                       (once, opens the browser)
//   GITHUB_CLIENT_ID=Iv1.xxxx npm run server:setup
// Creates the D1 database (if needed), writes its id into wrangler.toml, sets the GitHub client ID, and deploys.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tomlPath = path.join(dir, "wrangler.toml");
const run = (args, opts = {}) => execFileSync("npx", ["wrangler", ...args], { cwd: dir, encoding: "utf8", stdio: ["inherit", "pipe", "pipe"], ...opts });

try {
  run(["whoami"]);
} catch {
  console.error("Not logged in to Cloudflare. Run: npx wrangler login");
  process.exit(1);
}

let toml = fs.readFileSync(tomlPath, "utf8");
if (/database_id = "00000000-0000-0000-0000-000000000000"/.test(toml)) {
  let id = null;
  try {
    const out = run(["d1", "create", "adapt"]);
    id = out.match(/database_id\s*=\s*"([0-9a-f-]{36})"/)?.[1] ?? out.match(/"uuid":\s*"([0-9a-f-]{36})"/)?.[1] ?? null;
  } catch (e) {
    const list = run(["d1", "list", "--json"]);
    id = JSON.parse(list).find((d) => d.name === "adapt")?.uuid ?? null;
    if (!id) throw e;
  }
  if (!id) throw new Error("Couldn't read the new database id. Run `npx wrangler d1 list` and paste it into wrangler.toml.");
  toml = toml.replace(/database_id = "[^"]*"/, `database_id = "${id}"`);
  console.log("Database ready:", id);
}
const clientId = process.env.GITHUB_CLIENT_ID ?? "";
if (clientId) toml = toml.replace(/GITHUB_CLIENT_ID = "[^"]*"/, `GITHUB_CLIENT_ID = "${clientId}"`);
if (process.env.APP_DOWNLOAD_URL) toml = toml.replace(/APP_DOWNLOAD_URL = "[^"]*"/, `APP_DOWNLOAD_URL = "${process.env.APP_DOWNLOAD_URL}"`);
toml = toml.replace(/DEV_AUTH = "[^"]*"/, 'DEV_AUTH = "0"');
fs.writeFileSync(tomlPath, toml);
if (!/GITHUB_CLIENT_ID = "[^"]+"/.test(toml)) console.warn("Warning: GITHUB_CLIENT_ID is empty, so nobody can sign in yet. See the README.");

const out = execFileSync("npx", ["wrangler", "deploy"], { cwd: dir, encoding: "utf8" });
const url = out.match(/https:\/\/[^\s]+\.workers\.dev/)?.[0];
console.log(out.trim().split("\n").slice(-6).join("\n"));
if (url) console.log(`\nYour team server is live at ${url}\nPut this address into Adapt: Sign in > Team server address.`);
