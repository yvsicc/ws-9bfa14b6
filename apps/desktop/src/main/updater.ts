import { app } from "electron";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { UpdateState } from "../shared/types";
import updateConfig from "./update-config.json";

/**
 * Automatic updates from the Netlify update site.
 * - latest.json says what's newest. It's signed with the release key (ed25519); unsigned or tampered files are refused.
 * - UI-only updates are a small bundle from the same site and apply on the next reload.
 * - Full app updates download from the release (GitHub) and install on restart.
 */

export interface Manifest {
  version: string;
  notes: string;
  date: string;
  minVersion?: string;
  ui?: { version: string; minAppVersion: string; url: string; sha512: string } | null;
  platforms: Record<string, { url: string; sha512: string; kind: "zip" | "nsis" | "appimage"; size?: number }>;
}

interface UiBundle {
  version: string;
  files: Record<string, string>;
}

const CHECK_EVERY = 30 * 60_000;

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

export function verifySignature(data: Buffer, signatureB64: string, publicKeyB64: string): boolean {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    return crypto.verify(null, data, key, Buffer.from(signatureB64.trim(), "base64"));
  } catch {
    return false;
  }
}

function sha512(buf: Buffer) {
  return crypto.createHash("sha512").update(buf).digest("base64");
}

function platformKey() {
  return `${process.platform}-${process.arch}`;
}

export class Updater {
  state: UpdateState;
  private timer: NodeJS.Timeout | null = null;
  private pendingApp: { version: string; file: string; kind: "zip" | "nsis" | "appimage" } | null = null;
  private busy = false;
  /** Interface bundle downloaded but not running yet (it starts on the next reload). */
  private downloadedUi: string | null = null;
  private feedUrl: string | null;
  private publicKey: string;

  constructor(
    private dataDir: string,
    private emit: (s: UpdateState) => void,
    opts: { feedUrl?: string | null; publicKey?: string | null } = {},
  ) {
    this.feedUrl = (opts.feedUrl ?? process.env.ADAPT_UPDATE_URL ?? updateConfig.feedUrl ?? "").replace(/\/+$/, "") || null;
    this.publicKey = opts.publicKey ?? process.env.ADAPT_UPDATE_PUBLIC_KEY ?? updateConfig.publicKey ?? "";
    this.state = {
      status: this.feedUrl && this.publicKey ? "idle" : "disabled",
      currentVersion: app.getVersion(),
      uiVersion: this.activeUiVersion(),
      available: null,
      progress: null,
      error: null,
      lastChecked: null,
      feedUrl: this.feedUrl,
    };
  }

  private set(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch };
    this.emit(this.state);
  }

  start() {
    if (this.state.status === "disabled") return;
    setTimeout(() => void this.check().catch(() => {}), 8000);
    this.timer = setInterval(() => void this.check().catch(() => {}), CHECK_EVERY);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /* ---------------- UI bundles ---------------- */

  private uiRoot() {
    return path.join(this.dataDir, "ui");
  }

  /** The newest verified UI bundle that fits this app version, if it's newer than the built-in one. */
  activeUiVersion(): string | null {
    const meta = this.readUiMeta();
    if (!meta) return null;
    if (compareVersions(meta.version, app.getVersion()) <= 0) return null;
    if (compareVersions(app.getVersion(), meta.minAppVersion) < 0) return null;
    const index = path.join(this.uiRoot(), meta.version, "index.html");
    return fs.existsSync(index) ? meta.version : null;
  }

  private readUiMeta(): { version: string; minAppVersion: string } | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.uiRoot(), "active.json"), "utf8"));
    } catch {
      return null;
    }
  }

  /** Path to load the window from: a downloaded UI bundle, or null for the one inside the app. */
  uiIndex(): string | null {
    const v = this.activeUiVersion();
    return v ? path.join(this.uiRoot(), v, "index.html") : null;
  }

  private async fetchBuf(url: string, onProgress?: (n: number) => void): Promise<Buffer> {
    const res = await fetch(url, { redirect: "follow", headers: { "cache-control": "no-cache" } });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
    const total = Number(res.headers.get("content-length")) || 0;
    const chunks: Buffer[] = [];
    let got = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      got += value.length;
      if (total && onProgress) onProgress(got / total);
    }
    return Buffer.concat(chunks);
  }

  private abs(url: string) {
    return /^https?:\/\//.test(url) ? url : `${this.feedUrl}/${url.replace(/^\/+/, "")}`;
  }

  async check(): Promise<UpdateState> {
    if (this.state.status === "disabled" || this.busy) return this.state;
    this.busy = true;
    this.set({ status: this.state.status === "ready" ? "ready" : "checking", error: null });
    try {
      const raw = await this.fetchBuf(`${this.feedUrl}/latest.json?t=${Date.now()}`);
      const sig = (await this.fetchBuf(`${this.feedUrl}/latest.json.sig?t=${Date.now()}`)).toString("utf8");
      if (!verifySignature(raw, sig, this.publicKey)) throw new Error("The update information isn't signed by the Adapt release key. Ignoring it.");
      const m = JSON.parse(raw.toString("utf8")) as Manifest;
      const current = app.getVersion();
      this.set({ lastChecked: Date.now() });

      if (compareVersions(m.version, current) > 0) {
        await this.downloadApp(m);
        return this.state;
      }
      const haveUi = [this.state.uiVersion, this.downloadedUi].filter((v): v is string => !!v).sort(compareVersions).pop() ?? "0";
      if (m.ui && compareVersions(m.ui.version, current) > 0 && compareVersions(m.ui.version, haveUi) > 0 && compareVersions(current, m.ui.minAppVersion) >= 0) {
        await this.downloadUi(m);
        return this.state;
      }
      if (this.state.status !== "ready") this.set({ status: "idle", available: null, progress: null });
      return this.state;
    } catch (e) {
      this.set({ status: this.state.status === "ready" ? "ready" : "error", error: (e as Error).message, progress: null });
      return this.state;
    } finally {
      this.busy = false;
    }
  }

  private async downloadUi(m: Manifest) {
    const ui = m.ui!;
    this.set({ status: "downloading", available: { version: ui.version, notes: m.notes, kind: "ui" }, progress: 0 });
    const gz = await this.fetchBuf(this.abs(ui.url), (p) => this.set({ progress: p }));
    if (sha512(gz) !== ui.sha512) throw new Error("The downloaded update didn't match its checksum. Ignoring it.");
    const bundle = JSON.parse(zlib.gunzipSync(gz).toString("utf8")) as UiBundle;
    if (bundle.version !== ui.version) throw new Error("The update bundle has the wrong version.");
    const dir = path.join(this.uiRoot(), ui.version);
    const tmp = dir + ".tmp";
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [rel, b64] of Object.entries(bundle.files)) {
      const target = path.resolve(tmp, rel);
      if (!target.startsWith(path.resolve(tmp) + path.sep)) throw new Error("The update bundle has a bad file name.");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(b64, "base64"));
    }
    if (!fs.existsSync(path.join(tmp, "index.html"))) throw new Error("The update bundle has no index.html.");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    fs.writeFileSync(path.join(this.uiRoot(), "active.json"), JSON.stringify({ version: ui.version, minAppVersion: ui.minAppVersion }));
    // Keep only the newest two bundles.
    const versions = fs.readdirSync(this.uiRoot()).filter((d) => /^\d+\.\d+\.\d+/.test(d) && !d.endsWith(".tmp")).sort(compareVersions);
    for (const old of versions.slice(0, -2)) fs.rmSync(path.join(this.uiRoot(), old), { recursive: true, force: true });
    this.downloadedUi = ui.version;
    this.set({ status: "ready", progress: 1 });
  }

  private async downloadApp(m: Manifest) {
    if (!app.isPackaged) {
      this.set({ status: "idle", available: { version: m.version, notes: m.notes, kind: "app" }, error: "A new version is out. Development builds don't install updates." });
      return;
    }
    const asset = m.platforms[platformKey()];
    if (!asset) throw new Error(`Version ${m.version} is out, but there's no ${platformKey()} build of it yet.`);
    this.set({ status: "downloading", available: { version: m.version, notes: m.notes, kind: "app" }, progress: 0 });
    const buf = await this.fetchBuf(this.abs(asset.url), (p) => this.set({ progress: p }));
    if (sha512(buf) !== asset.sha512) throw new Error("The downloaded update didn't match its checksum. Ignoring it.");
    const dir = path.join(this.dataDir, "updates", m.version);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, path.basename(new URL(this.abs(asset.url)).pathname));
    fs.writeFileSync(file, buf);
    this.pendingApp = { version: m.version, file, kind: asset.kind };
    this.set({ status: "ready", progress: 1 });
  }

  /** True if an update is waiting. Installs it and restarts the app. */
  install(relaunchUi: () => void): boolean {
    if (this.state.status !== "ready") return false;
    if (!this.pendingApp) {
      // UI update: just reload the window from the new bundle.
      relaunchUi();
      this.set({ status: "idle", available: null, progress: null, uiVersion: this.activeUiVersion() });
      return true;
    }
    const { file, kind } = this.pendingApp;
    if (kind === "zip" && process.platform === "darwin") {
      const appPath = path.resolve(app.getPath("exe"), "../../..");
      if (appPath.startsWith("/Volumes/") || appPath.includes("/AppTranslocation/")) {
        this.set({ status: "error", error: "Move Adapt into your Applications folder first, then restart it. It can't update itself from where it is now." });
        return false;
      }
      const stage = path.join(path.dirname(file), "staged");
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      const script = `#!/bin/sh
while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done
/usr/bin/ditto -x -k "${file}" "${stage}" || exit 1
NEW="$(/usr/bin/find "${stage}" -maxdepth 1 -name '*.app' | head -n 1)"
[ -d "$NEW" ] || exit 1
/bin/rm -rf "${appPath}.old"
/bin/mv "${appPath}" "${appPath}.old" && /bin/mv "$NEW" "${appPath}" && /bin/rm -rf "${appPath}.old"
/usr/bin/open "${appPath}"
`;
      const sh = path.join(path.dirname(file), "install.sh");
      fs.writeFileSync(sh, script, { mode: 0o755 });
      spawn("/bin/sh", [sh], { detached: true, stdio: "ignore" }).unref();
    } else if (kind === "nsis" && process.platform === "win32") {
      spawn(file, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
    } else if (kind === "appimage" && process.platform === "linux" && process.env.APPIMAGE) {
      const target = process.env.APPIMAGE;
      const tmp = target + ".new";
      fs.copyFileSync(file, tmp);
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, target);
      spawn(target, [], { detached: true, stdio: "ignore" }).unref();
    } else {
      return false;
    }
    app.quit();
    return true;
  }
}
