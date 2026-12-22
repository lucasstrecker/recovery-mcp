/**
 * The sign-in pages: how Claude gets permission to call this server.
 *
 * This Worker is an OAuth server for Claude, and an OAuth *client* of WHOOP.
 * Connecting the connector in Claude walks through four steps:
 *
 *   1. GET  /authorize  Claude sends you here. We show a consent page that names
 *                       the app asking and where its tokens will go.
 *   2. POST /authorize  You click Allow. We send you to WHOOP's sign-in.
 *   3. GET  /callback   WHOOP sends you back with a code. We swap it for WHOOP
 *                       tokens, check that the WHOOP account is yours, and only
 *                       then finish the authorization back to Claude.
 *   4. The OAuth library hands Claude its own token. Your WHOOP tokens never go
 *      to Claude: they're stored encrypted in the grant's `props`.
 *
 * The owner check in step 3 is what keeps this yours. Anyone can find the URL
 * and start step 1, but unless WHOOP says they're ALLOWED_WHOOP_USER_ID, they
 * get nothing.
 */

import { AuthorizationError, CimdFetchError, authorizationErrorRedirect } from "@cloudflare/workers-oauth-provider";
import { checkOwner, consentPage, escape, page } from "./pages";
import { clearStateCookie, recoverHandle, shortState, stateCookie, withHandle } from "./state";
import type { Env, Props } from "./types";
import { WHOOP_AUTH_URL, WHOOP_SCOPES, WhoopClient, exchangeCode } from "./whoop";

/** The one scope this server grants to Claude. */
export const SERVER_SCOPE = "whoop:read";

const callbackUrl = (request: Request) => `${new URL(request.url).origin}/callback`;

async function showConsent(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  return page("Connect WHOOP", consentPage(details, consent.handle), 200, consent.headers);
}

async function handleDecision(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  // Only now, after Allow, do we start the trip to WHOOP.
  const approved = await oauth.approveConsent(request, handle, { scope: [SERVER_SCOPE] });
  const { state: handleForLibrary, headers } = await oauth.beginUpstream(approved.request, {
    headers: approved.headers,
  });
  const short = shortState();
  headers.append("Set-Cookie", stateCookie(short, handleForLibrary));

  const whoop = new URL(WHOOP_AUTH_URL);
  whoop.searchParams.set("response_type", "code");
  whoop.searchParams.set("client_id", env.WHOOP_CLIENT_ID);
  whoop.searchParams.set("redirect_uri", callbackUrl(request));
  whoop.searchParams.set("scope", WHOOP_SCOPES.join(" "));
  whoop.searchParams.set("state", short);
  headers.set("Location", whoop.toString());
  return new Response(null, { status: 302, headers });
}

async function handleCallback(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const handle = recoverHandle(request);
  if (!handle) {
    return page("Sign-in expired", "<p>This sign-in didn't start in this browser, or it expired. Connect again from Claude.</p>", 400);
  }
  const { request: original, headers } = await oauth.finishUpstream(withHandle(request, handle));
  headers.append("Set-Cookie", clearStateCookie());

  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  if (params.get("error") || !code) {
    // You declined at WHOOP, or WHOOP failed: tell Claude it was denied.
    headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
    return new Response(null, { status: 302, headers });
  }

  const tokens = await exchangeCode(
    { clientId: env.WHOOP_CLIENT_ID, clientSecret: env.WHOOP_CLIENT_SECRET },
    code,
    callbackUrl(request),
  );
  const profile = await new WhoopClient(tokens.accessToken).profile();
  if (!profile) return page("Couldn't read your WHOOP profile", "<p>Try connecting again.</p>", 502, headers);

  const whoopUserId = String(profile.user_id);
  const owner = checkOwner(whoopUserId, env.ALLOWED_WHOOP_USER_ID);
  if (!owner.ok) return page("Not connected", owner.html, 403, headers);

  const props: Props = {
    whoopUserId,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    whoopExpiresAt: Date.now() + tokens.expiresIn * 1000,
  };
  const { redirectTo } = await oauth.completeAuthorization({
    request: original, // recovered from storage, never from the URL or a form
    userId: whoopUserId,
    metadata: {},
    scope: original.scope,
    props,
  });
  headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers });
}

/** The OAuth library sends every non-/mcp request here. */
export const authHandler: ExportedHandler<Env> = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/authorize" && request.method === "GET") return await showConsent(request, env);
      if (pathname === "/authorize" && request.method === "POST") return await handleDecision(request, env);
      if (pathname === "/callback" && request.method === "GET") return await handleCallback(request, env);
      if (pathname === "/") return page("WHOOP MCP server", "<p>Add <code>/mcp</code> on this host as a custom connector in Claude.</p>");
      return new Response("Not found", { status: 404 });
    } catch (error) {
      // Validated client + redirect URI: safe to send the error back to it.
      if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
      if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
        const message = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
        return page("Couldn't connect", `<p>${escape(message)}</p><p>Start again from Claude.</p>`, 400);
      }
      // Log only the kind of failure, never tokens or health data.
      const detail = error instanceof Error && "status" in error ? error.message : error instanceof Error ? error.name : "unknown";
console.error("auth handler error:", detail);
return page("Something went wrong", `<p>Try connecting again from Claude.</p><p>${escape(detail)}</p>`, 500);
    }
  },
};
