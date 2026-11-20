import { describe, expect, it } from "vitest";
import { WHOOP_API_BASE, WhoopClient, WhoopError, exchangeCode, refreshTokens } from "../src/whoop";
import { cycle, fakeFetch, json } from "./fixtures";

const P = new URL(WHOOP_API_BASE).pathname; // "/developer"
const noSleep = async () => {};

describe("WhoopClient", () => {
  it("sends the bearer token and follows next_token across pages", async () => {
    const pages: Record<string, unknown> = {
      first: { records: [cycle(3, "2026-11-20T14:00:00Z", null), cycle(2, "2026-11-19T14:00:00Z", "2026-11-20T14:00:00Z")], next_token: "abc" },
      abc: { records: [cycle(1, "2026-11-18T14:00:00Z", "2026-11-19T14:00:00Z")], next_token: null },
    };
    const { fn, calls } = fakeFetch({
      [`GET ${P}/v2/cycle`]: (url) => json(pages[url.searchParams.get("nextToken") ?? "first"]),
    });
    const records = await new WhoopClient("tok", fn, noSleep).cycles(7);

    expect(records.map((r) => r.id)).toEqual([3, 2, 1]);
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[0].init?.headers).get("Authorization")).toBe("Bearer tok");
    expect(calls[0].url.searchParams.get("limit")).toBe("25");
    expect(calls[0].url.searchParams.get("start")).toMatch(/Z$/);
    expect(calls[0].url.searchParams.has("nextToken")).toBe(false);
    expect(calls[1].url.searchParams.get("nextToken")).toBe("abc");
  });

  it("returns null on 404 (e.g. no recovery yet for this cycle)", async () => {
    const { fn } = fakeFetch({});
    expect(await new WhoopClient("tok", fn, noSleep).recoveryForCycle(42)).toBeNull();
  });

  it("waits for X-RateLimit-Reset and retries on 429", async () => {
    let n = 0;
    const waits: number[] = [];
    const { fn } = fakeFetch({
      [`GET ${P}/v2/user/measurement/body`]: () =>
        ++n === 1 ? json({}, 429, { "X-RateLimit-Reset": "3" }) : json({ weight_kilogram: 80 }),
    });
    const client = new WhoopClient("tok", fn, async (ms) => void waits.push(ms));
    expect(await client.body()).toEqual({ weight_kilogram: 80 });
    expect(waits).toEqual([4000]);
  });

  it("gives up with a clear message after repeated 429s", async () => {
    const { fn, calls } = fakeFetch({ [`GET ${P}/v2/user/measurement/body`]: () => json({}, 429) });
    const err = await new WhoopClient("tok", fn, noSleep).body().catch((e) => e);
    expect(err).toBeInstanceOf(WhoopError);
    expect(err.status).toBe(429);
    expect(err.message).toMatch(/rate limit/);
    expect(calls).toHaveLength(3); // first try + 2 retries
  });

  it("turns a 401 into a reconnect message without retrying", async () => {
    const { fn, calls } = fakeFetch({ [`GET ${P}/v2/user/profile/basic`]: () => json({}, 401) });
    const err = await new WhoopClient("tok", fn, noSleep).profile().catch((e) => e);
    expect(err.status).toBe(401);
    expect(err.message).toMatch(/reconnect/i);
    expect(calls).toHaveLength(1);
  });

  it("never puts WHOOP's response body into the error", async () => {
    const { fn } = fakeFetch({ [`GET ${P}/v2/user/profile/basic`]: () => new Response("secret stuff", { status: 400 }) });
    const err = await new WhoopClient("tok", fn, noSleep).profile().catch((e) => e);
    expect(err.message).not.toContain("secret");
  });
});

describe("OAuth token calls", () => {
  const client = { clientId: "cid", clientSecret: "csecret" };
  const tokenRoute = (check: (body: URLSearchParams) => void) =>
    fakeFetch({
      "POST /oauth/oauth2/token": (_url, init) => {
        check(new URLSearchParams(String(init?.body)));
        return json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600, token_type: "bearer" });
      },
    });

  it("exchanges an authorization code with a form-encoded body", async () => {
    let body!: URLSearchParams;
    const { fn, calls } = tokenRoute((b) => (body = b));
    const t = await exchangeCode(client, "the-code", "https://w.example/callback", fn);
    expect(t).toEqual({ accessToken: "new-access", refreshToken: "new-refresh", expiresIn: 3600 });
    expect(new Headers(calls[0].init?.headers).get("Content-Type")).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      client_id: "cid",
      client_secret: "csecret",
      redirect_uri: "https://w.example/callback",
    });
  });

  it("refreshes with scope=offline and returns the rotated refresh token", async () => {
    let body!: URLSearchParams;
    const { fn } = tokenRoute((b) => (body = b));
    const t = await refreshTokens(client, "old-refresh", fn);
    expect(t.refreshToken).toBe("new-refresh");
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("old-refresh");
    expect(body.get("scope")).toBe("offline");
  });

  it("fails loudly when WHOOP returns no refresh token", async () => {
    const { fn } = fakeFetch({ "POST /oauth/oauth2/token": () => json({ access_token: "a", expires_in: 3600 }) });
    await expect(refreshTokens(client, "r", fn)).rejects.toThrow(/offline/);
  });

  it("reports the status when the token endpoint refuses", async () => {
    const { fn } = fakeFetch({ "POST /oauth/oauth2/token": () => json({ error: "invalid_grant" }, 400) });
    const err = await refreshTokens(client, "r", fn).catch((e) => e);
    expect(err).toBeInstanceOf(WhoopError);
    expect(err.status).toBe(400);
  });
});
