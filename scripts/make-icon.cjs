// Renders the app icon (1024x1024 PNG) from SVG using Electron itself. Run: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#23262b"/>
      <stop offset="1" stop-color="#0f1012"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.3" cy="0.8" r="0.8">
      <stop offset="0" stop-color="#4fd1a5" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#4fd1a5" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bg)"/>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#glow)"/>
  <rect x="101.5" y="101.5" width="821" height="821" rx="183.5" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="3"/>
  <g transform="translate(512 512) scale(17) translate(-16 -16)" fill="none" >
    <rect x="3" y="7" width="16" height="16" rx="6" stroke="#4fd1a5" stroke-width="3"/>
    <rect x="13" y="9" width="16" height="16" rx="6" stroke="#ececef" stroke-width="3"/>
    <path d="M 14.553 7.204 A 6 6 0 0 1 18.977 13.523" stroke="#4fd1a5" stroke-width="3" stroke-linecap="butt"/>
  </g>
</svg>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await win.loadURL("data:text/html," + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`));
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const out = path.resolve(__dirname, "../apps/desktop/build/icon.png");
  fs.writeFileSync(out, img.resize({ width: 1024, height: 1024 }).toPNG());
  fs.writeFileSync(path.resolve(__dirname, "../apps/desktop/build/icon.svg"), svg);
  console.log("wrote", out);
  app.quit();
});
