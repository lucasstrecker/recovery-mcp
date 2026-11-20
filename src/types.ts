/** Bindings and secrets the Worker expects. See wrangler.jsonc and the README. */
export interface Env {
  /** KV namespace the OAuth library keeps clients, grants and (hashed) tokens in. */
  OAUTH_KV: KVNamespace;
  /** Helpers the OAuth library injects for the /authorize and /callback pages. */
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
  /** The URL Claude connects to, e.g. https://recovery-mcp.<you>.workers.dev/mcp (a var). */
  MCP_RESOURCE: string;
  /** From your WHOOP Developer Dashboard app (secrets). */
  WHOOP_CLIENT_ID: string;
  WHOOP_CLIENT_SECRET: string;
  /** Your WHOOP user id. Only this WHOOP member can connect (a secret). */
  ALLOWED_WHOOP_USER_ID?: string;
}

/**
 * What the server remembers about a connection. The OAuth library encrypts
 * this with a key derived from Claude's token, so it's unreadable in KV.
 */
export interface Props {
  whoopUserId: string;
  accessToken: string;
  refreshToken: string;
  /** Unix ms when the WHOOP access token expires. */
  whoopExpiresAt: number;
  [key: string]: unknown;
}

// Lets `import { env } from "cloudflare:workers"` see the same bindings.
declare global {
  namespace Cloudflare {
    interface Env {
      MCP_RESOURCE: string;
      OAUTH_KV: KVNamespace;
      WHOOP_CLIENT_ID: string;
      WHOOP_CLIENT_SECRET: string;
      ALLOWED_WHOOP_USER_ID?: string;
    }
  }
}
