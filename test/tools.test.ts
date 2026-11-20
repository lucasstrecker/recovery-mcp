import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ZodType } from "zod";
import { registerWhoopTools } from "../src/tools";
import { WHOOP_API_BASE, WhoopClient } from "../src/whoop";
import { cycle, fakeFetch, json, recovery, sleep, workout } from "./fixtures";

const P = new URL(WHOOP_API_BASE).pathname;

type Registered = { cfg: { inputSchema: ZodType; annotations?: { readOnlyHint?: boolean } }; cb: (a: unknown) => Promise<any> };

/** Capture tool registrations, then call them the way the MCP SDK would. */
function setup(routes: Parameters<typeof fakeFetch>[0]) {
  const tools: Record<string, Registered> = {};
  const fake = { registerTool: (name: string, cfg: any, cb: any) => (tools[name] = { cfg, cb }) };
  const { fn, calls } = fakeFetch(routes);
  registerWhoopTools(fake as unknown as McpServer, () => new WhoopClient("tok", fn, async () => {}));
  const call = async (name: string, args: unknown = {}) => {
    const t = tools[name];
    const result = await t.cb(t.cfg.inputSchema.parse(args)); // validate input like the SDK does
    return { ...result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
  };
  return { tools, call, calls };
}

const today = cycle(500, "2026-11-20T14:30:00.000Z", null, 6.1);
const yesterday = cycle(499, "2026-11-19T14:00:00.000Z", "2026-11-20T14:30:00.000Z", 14.2);

const routes = {
  [`GET ${P}/v2/cycle`]: (url: URL) =>
    json({ records: url.searchParams.get("limit") === "1" ? [today] : [today, yesterday], next_token: null }),
  [`GET ${P}/v2/cycle/500/recovery`]: () => json(recovery(500, 72)),
  [`GET ${P}/v2/cycle/500/sleep`]: () => json(sleep("s1", "2026-11-20T14:20:00.000Z")),
  [`GET ${P}/v2/recovery`]: () => json({ records: [recovery(500, 72), recovery(499, 30)], next_token: null }),
  [`GET ${P}/v2/activity/sleep`]: () =>
    json({ records: [sleep("s1", "2026-11-20T14:20:00.000Z"), sleep("nap", "2026-11-19T22:00:00.000Z", true)] }),
  [`GET ${P}/v2/activity/workout`]: () => json({ records: [workout("w1", "Running"), workout("w2", "Weightlifting")] }),
  [`GET ${P}/v2/user/measurement/body`]: () => json({ height_meter: 1.8, weight_kilogram: 80, max_heart_rate: 190 }),
  [`GET ${P}/v2/user/profile/basic`]: () => json({ user_id: 10129, email: "x@example.com", first_name: "A", last_name: "B" }),
};

describe("tools", () => {
  it("registers eight read-only tools", () => {
    const { tools } = setup(routes);
    expect(Object.keys(tools).sort()).toEqual([
      "whoop_body", "whoop_check_connection", "whoop_recovery", "whoop_sleep",
      "whoop_strain", "whoop_today", "whoop_trends", "whoop_workouts",
    ]);
    for (const t of Object.values(tools)) expect(t.cfg.annotations?.readOnlyHint).toBe(true);
  });

  it("whoop_today combines the current cycle's recovery, sleep and strain", async () => {
    const { data } = await setup(routes).call("whoop_today");
    expect(data.date).toBe("2026-11-20");
    expect(data.recovery).toMatchObject({ recovery_pct: 72, band: "green" });
    expect(data.sleep).toMatchObject({ id: "s1" });
    expect(data.strain_so_far).toMatchObject({ strain: 6.1, in_progress: true });
  });

  it("whoop_today says so when the recovery isn't scored yet", async () => {
    const r = { ...routes };
    delete r[`GET ${P}/v2/cycle/500/recovery`];
    const { data } = await setup(r).call("whoop_today");
    expect(data.recovery).toBe("not scored yet");
  });

  it("whoop_recovery dates each recovery from its cycle", async () => {
    const { data } = await setup(routes).call("whoop_recovery", { days: 2 });
    expect(data.map((r: any) => [r.date, r.band])).toEqual([["2026-11-20", "green"], ["2026-11-19", "red"]]);
  });

  it("whoop_sleep leaves naps out unless asked", async () => {
    const s = setup(routes);
    expect((await s.call("whoop_sleep")).data).toHaveLength(1);
    expect((await s.call("whoop_sleep", { include_naps: true })).data).toHaveLength(2);
  });

  it("whoop_workouts filters by sport", async () => {
    const { data } = await setup(routes).call("whoop_workouts", { sport: "run" });
    expect(data.map((w: any) => w.sport)).toEqual(["Running"]);
  });

  it("whoop_trends summarizes the period", async () => {
    const { data } = await setup(routes).call("whoop_trends", { days: 14 });
    expect(data).toMatchObject({ green_days: 1, red_days: 1, day_strain: { n: 1, latest: 14.2 } });
  });

  it("rejects day counts outside 1-180", () => {
    const { tools } = setup(routes);
    expect(() => tools.whoop_sleep.cfg.inputSchema.parse({ days: 0 })).toThrow();
    expect(() => tools.whoop_sleep.cfg.inputSchema.parse({ days: 181 })).toThrow();
    expect(tools.whoop_sleep.cfg.inputSchema.parse({})).toEqual({ days: 7, include_naps: false });
  });

  it("returns a readable error instead of throwing", async () => {
    const r = { [`GET ${P}/v2/user/measurement/body`]: () => json({}, 401) };
    const result = await setup(r).call("whoop_body");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/reconnect/i);
  });

  it("whoop_check_connection reports each endpoint", async () => {
    const { data } = await setup(routes).call("whoop_check_connection");
    expect(Object.values(data).every((v) => v === "ok")).toBe(true);
    expect(Object.keys(data)).toHaveLength(8);
  });
});
