import { describe, expect, it } from "vitest";
import { checkOwner, consentPage } from "../src/pages";
import { STATE_COOKIE, recoverHandle, shortState, stateCookie, withHandle } from "../src/state";

describe("short WHOOP state", () => {
  it("is exactly eight URL-safe characters, and random", () => {
    const states = new Set(Array.from({ length: 200 }, shortState));
    for (const s of states) expect(s).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(states.size).toBe(200);
  });

  const callback = (state: string, cookie?: string) =>
    new Request(`https://w.example/callback?code=c&state=${state}`, cookie ? { headers: { Cookie: cookie } } : {});
  const cookieFor = (short: string, handle: string) => stateCookie(short, handle).split(";")[0];

  it("recovers the library's handle when WHOOP's state matches this browser's cookie", () => {
    const req = callback("Ab3_x-9Z", `other=1; ${cookieFor("Ab3_x-9Z", "LONG-HANDLE")}`);
    expect(recoverHandle(req)).toBe("LONG-HANDLE");
    expect(new URL(withHandle(req, "LONG-HANDLE").url).searchParams.get("state")).toBe("LONG-HANDLE");
  });

  it("refuses a mismatched state, a missing cookie, or a malformed cookie", () => {
    expect(recoverHandle(callback("WRONG123", cookieFor("Ab3_x-9Z", "H")))).toBeNull();
    expect(recoverHandle(callback("Ab3_x-9Z"))).toBeNull();
    expect(recoverHandle(callback("Ab3_x-9Z", `${STATE_COOKIE}=nodot`))).toBeNull();
    expect(recoverHandle(callback("Ab3_x-9Z", `${STATE_COOKIE}=Ab3_x-9Z.`))).toBeNull();
  });

  it("sets a Secure, HttpOnly, host-only cookie that expires in ten minutes", () => {
    const c = stateCookie("s", "h");
    expect(c).toMatch(/^__Host-/);
    for (const part of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=600"]) expect(c).toContain(part);
    expect(c).not.toContain("Domain=");
  });
});

describe("owner check", () => {
  it("lets only the configured WHOOP user in", () => {
    expect(checkOwner("10129", "10129")).toEqual({ ok: true });
    expect(checkOwner("10129", " 10129 ")).toEqual({ ok: true });
    expect(checkOwner("99999", "10129").ok).toBe(false);
  });

  it("fails closed with no owner set, and tells you which id to set", () => {
    const r = checkOwner("10129", undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.html).toContain("10129");
    expect(checkOwner("10129", "").ok).toBe(false);
  });

  it("doesn't reveal the owner's id to someone else", () => {
    const r = checkOwner("99999", "10129");
    if (!r.ok) expect(r.html).not.toContain("10129");
  });
});

describe("consent page", () => {
  const details = {
    clientId: "x",
    clientName: `<script>alert("hi")</script>`,
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
    redirectHost: "claude.ai",
    redirectIsLoopback: false,
    scope: ["whoop:read"],
  };

  it("escapes the client's self-chosen name", () => {
    const html = consentPage(details, `h"><x`);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&#60;script&#62;");
    expect(html).not.toContain(`h"><x`);
    expect(html).toContain("claude.ai");
  });

  it("warns when tokens would go to an app on this computer", () => {
    expect(consentPage({ ...details, redirectIsLoopback: true }, "h")).toMatch(/app on your computer/);
    expect(consentPage(details, "h")).not.toMatch(/app on your computer/);
  });
});
