import type { InviteInfo } from "@adapt/protocol/types";
import { escapeHtml } from "./util";

/** The page someone sees when they open an invite link in a browser. The key in the link (#k=...) never reaches this server. */
export function invitePage(info: InviteInfo | null, origin: string, downloadUrl: string | null): string {
  const ok = info && !info.used && !info.expired;
  const title = !info ? "Invite not found" : info.used ? "Invite already used" : info.expired ? "Invite expired" : `Join ${escapeHtml(info.teamName)}`;
  const body = !info
    ? "<p>This invite doesn't exist, or the team was deleted. Ask for a new link.</p>"
    : !ok
      ? `<p>${info.used ? "Someone already used this invite." : "This invite has expired."} Ask @${escapeHtml(info.invitedBy.login)} for a new one.</p>`
      : `<p><b>@${escapeHtml(info.invitedBy.login)}</b> invited you to the team <b>${escapeHtml(info.teamName)}</b> on Adapt.${
          info.lockedLogin ? ` This invite is for <b>@${escapeHtml(info.lockedLogin)}</b>.` : ""
        }</p>
        <p class="muted">Each person works with their own Claude, on their own machine. Chats are end-to-end encrypted.</p>
        <a id="open" class="btn" href="#">Open in Adapt</a>
        ${downloadUrl ? `<a class="btn ghost" href="${escapeHtml(downloadUrl)}">Download Adapt</a>` : ""}
        <p class="muted small">If nothing happens, open Adapt, choose <b>Join a team</b> and paste this page's full address.</p>
        <p class="muted small">Expires ${new Date(info.expiresAt).toUTCString()}.</p>`;
  const code = info ? escapeHtml(info.code) : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Adapt</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0e10;color:#ececef;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
  .card{max-width:440px;margin:24px;padding:32px;border:1px solid #2a2a2f;border-radius:20px;background:#1a1a1d}
  h1{font-size:24px;margin:16px 0 8px;letter-spacing:-.01em}
  .muted{color:#9a9aa3}.small{font-size:13px}
  .btn{display:inline-block;margin:10px 8px 4px 0;padding:10px 18px;border-radius:12px;background:#4fd1a5;color:#06281d;font-weight:600;text-decoration:none}
  .btn.ghost{background:transparent;color:#ececef;border:1px solid #2a2a2f}
</style></head>
<body><div class="card">
<svg width="34" height="34" viewBox="0 0 32 32" fill="none"><rect x="3" y="7" width="16" height="16" rx="6" stroke="#4fd1a5" stroke-width="3"/><rect x="13" y="9" width="16" height="16" rx="6" stroke="#ececef" stroke-width="3"/><path d="M 14.553 7.204 A 6 6 0 0 1 18.977 13.523" stroke="#4fd1a5" stroke-width="3"/></svg>
<h1>${title}</h1>${body}
</div>
<script>
  (function(){
    var a=document.getElementById("open"); if(!a) return;
    var k=(location.hash.match(/k=([A-Za-z0-9_-]+)/)||[])[1]||"";
    a.href="adapt://join?server="+encodeURIComponent(${JSON.stringify(origin)})+"&code="+encodeURIComponent(${JSON.stringify(code)})+(k?"&k="+k:"");
  })();
</script>
</body></html>`;
}
