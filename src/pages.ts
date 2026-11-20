/**
 * HTML for the sign-in pages, plus the owner check. Kept apart from the OAuth
 * wiring so it can be unit tested without the Workers runtime.
 *
 * Everything shown that came from a client (its name, its redirect host) is
 * HTML-escaped: a client picks its own name, so an unescaped one could run
 * script on this page.
 */

import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";

export const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const SECURITY_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

const STYLE = `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}
button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}code{background:#eee;padding:0 .25rem}</style>`;

export function page(title: string, body: string, status = 200, headers?: Headers): Response {
  const h = headers ?? new Headers();
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) h.set(k, v);
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(title)}</title>${STYLE}<h1>${escape(title)}</h1>${body}`;
  return new Response(html, { status, headers: h });
}

export function consentPage(d: ConsentDescription, handle: string): string {
  const name = escape(d.clientName);
  const origin = d.clientDomain
    ? `Published by <strong>${escape(d.clientDomain)}</strong>.`
    : "This app registered itself, so its name isn't verified.";
  const loopback = d.redirectIsLoopback
    ? "<p><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>"
    : "";
  return `<p><strong>${name}</strong> wants read-only access to your WHOOP data through this server.</p>
<p>${origin} Access will be sent to <strong>${escape(d.redirectHost)}</strong>.</p>${loopback}
<p>Next you'll sign in to WHOOP. Only the WHOOP account set as this server's owner can finish.</p>
<form method="post"><input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></form>`;
}

/**
 * Is this WHOOP account the owner? Fails closed: with no owner configured,
 * nobody gets in, and the page tells you which id to configure.
 */
export function checkOwner(whoopUserId: string, allowed: string | undefined): { ok: true } | { ok: false; html: string } {
  const id = escape(whoopUserId);
  if (!allowed?.trim()) {
    return {
      ok: false,
      html: `<p>This server has no owner set yet, so it let no one in.</p>
<p>You signed in to WHOOP as user <code>${id}</code>. If that's you, run
<code>npx wrangler secret put ALLOWED_WHOOP_USER_ID</code>, enter <code>${id}</code>, then connect again from Claude.</p>`,
    };
  }
  if (allowed.trim() !== whoopUserId) {
    return { ok: false, html: "<p>This WHOOP account isn't allowed to use this server.</p>" };
  }
  return { ok: true };
}
