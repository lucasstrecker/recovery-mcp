/**
 * The `state` we send to WHOOP.
 *
 * The OAuth library gives us a long (43-character) state handle for the trip
 * to WHOOP and back. WHOOP's docs say a self-generated state "must be eight
 * characters long". To satisfy WHOOP either way, we send WHOOP a fresh
 * 8-character code and keep the library's handle in a short-lived, HttpOnly,
 * Secure cookie bound to this browser. At the callback we check that WHOOP
 * returned the same 8 characters, then hand the library its own handle.
 */

export const STATE_COOKIE = "__Host-whoop-state";
const TTL_SECONDS = 600;

/** 6 random bytes -> exactly 8 URL-safe base64 characters. */
export function shortState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

export function stateCookie(short: string, handle: string): string {
  return `${STATE_COOKIE}=${short}.${handle}; Path=/; Max-Age=${TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearStateCookie(): string {
  return `${STATE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

/** Compare two strings without leaking where they differ through timing. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Given the callback request, return the library's state handle if WHOOP's
 * `state` matches the cookie this browser was given, otherwise null.
 */
export function recoverHandle(request: Request): string | null {
  const returned = new URL(request.url).searchParams.get("state");
  const cookie = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${STATE_COOKIE}=`));
  if (!returned || !cookie) return null;
  const value = cookie.slice(STATE_COOKIE.length + 1);
  const dot = value.indexOf(".");
  if (dot < 1) return null;
  const short = value.slice(0, dot);
  const handle = value.slice(dot + 1);
  return safeEqual(short, returned) && handle ? handle : null;
}

/** Rebuild the callback request with the library's handle in place of WHOOP's short state. */
export function withHandle(request: Request, handle: string): Request {
  const url = new URL(request.url);
  url.searchParams.set("state", handle);
  return new Request(url.toString(), { method: "GET", headers: request.headers });
}
