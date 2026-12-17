/**
 * GitHub sign-in with the device flow: the app shows a short code, the person types it on github.com.
 * Needs only the OAuth app's public client ID, no secret.
 */
export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresAt: number;
}

async function post(url: string, body: Record<string, string>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, string | number>;
  if (!res.ok) throw new Error((data.error_description as string) || `GitHub said ${res.status}.`);
  return data;
}

export async function startDeviceFlow(clientId: string): Promise<DeviceCode> {
  const d = await post("https://github.com/login/device/code", { client_id: clientId, scope: "read:user" });
  if (d.error) throw new Error(String(d.error_description || d.error));
  return {
    deviceCode: String(d.device_code),
    userCode: String(d.user_code),
    verificationUri: String(d.verification_uri),
    interval: Number(d.interval) || 5,
    expiresAt: Date.now() + (Number(d.expires_in) || 900) * 1000,
  };
}

export async function waitForDeviceFlow(clientId: string, code: DeviceCode, signal: AbortSignal): Promise<string> {
  let interval = code.interval;
  while (!signal.aborted) {
    await new Promise((r) => setTimeout(r, interval * 1000));
    if (signal.aborted) break;
    if (Date.now() > code.expiresAt) throw new Error("The sign-in code expired. Start again.");
    const d = await post("https://github.com/login/oauth/access_token", {
      client_id: clientId,
      device_code: code.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (d.access_token) return String(d.access_token);
    switch (d.error) {
      case "authorization_pending":
        break;
      case "slow_down":
        interval = Number(d.interval) || interval + 5;
        break;
      case "expired_token":
        throw new Error("The sign-in code expired. Start again.");
      case "access_denied":
        throw new Error("Sign-in was cancelled on GitHub.");
      default:
        throw new Error(String(d.error_description || d.error || "GitHub sign-in failed."));
    }
  }
  throw new Error("Sign-in cancelled.");
}
