/**
 * Entry point: one Cloudflare Worker that is both
 *   - an OAuth 2.1 server for Claude (so only you can call it), and
 *   - a stateless MCP server at /mcp with read-only WHOOP tools.
 *
 * Request flow:
 *   /mcp                    -> OAuthProvider checks Claude's Bearer token, then
 *                              the MCP handler runs with your decrypted props
 *   /authorize, /callback   -> auth-handler.ts (consent page + WHOOP sign-in)
 *   /oauth/token, /oauth/register, /.well-known/* -> served by the OAuth library
 */

import { McpServer } from "@modelcontextprotocol/server";
import { OAuthError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { SERVER_SCOPE, authHandler } from "./auth-handler";
import { registerWhoopTools } from "./tools";
import type { Env, Props } from "./types";
import { WhoopClient, WhoopError, refreshTokens } from "./whoop";

/** Give Claude's token a little less life than the WHOOP token behind it. */
const MARGIN_SECONDS = 300;
const ttlFor = (expiresAtMs: number) =>
  Math.max(60, Math.floor((expiresAtMs - Date.now()) / 1000) - MARGIN_SECONDS);

function createServer(): McpServer {
  const server = new McpServer({ name: "recovery-mcp", version: "0.1.0" });
  registerWhoopTools(server, () => {
    const props = getMcpAuthContext()?.props as Props | undefined;
    if (!props?.accessToken) throw new WhoopError(401, "Not connected to WHOOP. Reconnect the connector.");
    return new WhoopClient(props.accessToken);
  });
  return server;
}

const mcpHandler = createMcpHandler(createServer);

export default new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: {
    fetch(request: Request, env: Env, ctx: ExecutionContext) {
      return mcpHandler(request, env, ctx);
    },
  },
  defaultHandler: authHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  // Claude registers itself as a client (dynamic client registration), or
  // identifies itself with a Client ID Metadata Document. Registering gets a
  // client nothing on its own: it still has to pass the WHOOP owner check.
  clientRegistrationEndpoint: "/oauth/register",
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: [SERVER_SCOPE],
  // Every token is bound to the URL Claude connects to.
  resourceMetadata: { resource: env.MCP_RESOURCE },
  // Stay connected while you use it; a grant idle for 30 days expires.
  refreshTokenTTL: 30 * 86_400,
  refreshTokenIdleTTL: 30 * 86_400,

  /**
   * Runs whenever Claude gets or refreshes its token. This is where the WHOOP
   * token is kept fresh: WHOOP access tokens last about an hour, so we make
   * Claude's token expire a few minutes sooner. When Claude refreshes, we
   * refresh WHOOP too and store the new (rotated) WHOOP tokens in the grant.
   */
  async tokenExchangeCallback({ grantType, props, env }) {
    const current = props as Props;
    if (grantType === "authorization_code") {
      return { accessTokenTTL: ttlFor(current.whoopExpiresAt) };
    }
    if (grantType !== "refresh_token") return;

    let tokens;
    try {
      tokens = await refreshTokens(
        { clientId: env.WHOOP_CLIENT_ID, clientSecret: env.WHOOP_CLIENT_SECRET },
        current.refreshToken,
      );
    } catch (err) {
      const status = err instanceof WhoopError ? err.status : 0;
      if (status === 400 || status === 401) {
        // WHOOP access was revoked or the refresh token is gone: drop this
        // grant so Claude asks you to reconnect instead of retrying forever.
        throw new OAuthError("invalid_grant", { description: "WHOOP access was revoked or expired" });
      }
      throw new OAuthError("temporarily_unavailable", { description: "WHOOP is unavailable", statusCode: 503 });
    }
    const next: Props = {
      ...current,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken, // the old one no longer works
      whoopExpiresAt: Date.now() + tokens.expiresIn * 1000,
    };
    return { newProps: next, accessTokenTTL: ttlFor(next.whoopExpiresAt) };
  },

  // Errors are logged by category only: no tokens, no health data.
  onError({ status, code }) {
    console.warn(`oauth error ${status} ${code}`);
  },
});
