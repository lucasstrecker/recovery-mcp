/**
 * The MCP tools Claude can call.
 *
 * Each tool has a name, a description written for Claude (it reads these to
 * decide which tool fits a question), an input schema, and a handler. Every
 * tool is read-only and marked with readOnlyHint, so Claude knows it changes
 * nothing. Day counts are capped so one question can't burn through WHOOP's
 * 10,000-requests-a-day limit.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import * as S from "./summaries";
import { PATHS, WhoopError, type WhoopClient } from "./whoop";

// 180 days keeps the biggest call (trends) to about two dozen WHOOP requests, well
// under the 50 outbound requests a free Worker may make per request.
const MAX_DAYS = 180;
const days = (fallback: number) =>
  z.number().int().min(1).max(MAX_DAYS).default(fallback).describe("How many days back to look");

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

/** Wrap a handler so results become MCP text content and errors become readable messages. */
function json<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      const result = await fn(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      // Only the status and our own message are reported: never WHOOP's response body.
      const message = err instanceof WhoopError ? err.message : "Unexpected error talking to WHOOP.";
      return { content: [{ type: "text" as const, text: message }], isError: true };
    }
  };
}

export function registerWhoopTools(server: McpServer, getClient: () => WhoopClient): void {
  server.registerTool(
    "whoop_today",
    {
      title: "Today on WHOOP",
      description:
        "Today's snapshot: the current cycle's recovery (score, HRV, resting heart rate), last " +
        "night's sleep, and strain so far. Use for 'how am I today?' questions. Recovery can be " +
        "missing early in the day until WHOOP scores the sleep.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    json(async () => {
      const client = getClient();
      const cycle = await client.latestCycle();
      if (!cycle) return { message: "No WHOOP cycles found yet." };
      const date = S.localDate(cycle.start, cycle.timezone_offset);
      const [recovery, sleep] = await Promise.all([
        client.recoveryForCycle(cycle.id),
        client.sleepForCycle(cycle.id),
      ]);
      return {
        date,
        recovery: recovery ? S.summarizeRecovery(recovery, date) : "not scored yet",
        sleep: sleep ? S.summarizeSleep(sleep) : "no sleep found for this cycle",
        strain_so_far: S.summarizeCycle(cycle),
      };
    }),
  );

  server.registerTool(
    "whoop_recovery",
    {
      title: "Recovery history",
      description:
        "Daily recovery, newest first: recovery %, green/yellow/red band, HRV (rMSSD, ms), " +
        "resting heart rate, SpO2 and skin temperature.",
      inputSchema: z.object({ days: days(7) }),
      annotations: readOnly,
    },
    json(async ({ days }: { days: number }) => {
      const client = getClient();
      const [recs, cycles] = await Promise.all([client.recoveries(days), client.cycles(days + 1)]);
      const dates = S.cycleDates(cycles);
      return recs.map((r) => S.summarizeRecovery(r, dates.get(r.cycle_id) ?? null));
    }),
  );

  server.registerTool(
    "whoop_sleep",
    {
      title: "Sleep history",
      description:
        "Sleeps, newest first: hours asleep vs. hours needed, light/deep (slow-wave)/REM hours, " +
        "sleep performance, consistency and efficiency, disturbances, respiratory rate.",
      inputSchema: z.object({
        days: days(7),
        include_naps: z.boolean().default(false).describe("Include naps as well as main sleeps"),
      }),
      annotations: readOnly,
    },
    json(async ({ days, include_naps }: { days: number; include_naps: boolean }) => {
      const sleeps = await getClient().sleeps(days);
      return sleeps.filter((s) => include_naps || !s.nap).map(S.summarizeSleep);
    }),
  );

  server.registerTool(
    "whoop_strain",
    {
      title: "Day strain",
      description:
        "Day strain per physiological cycle, newest first: strain (0-21), calories, average and " +
        "max heart rate, and steps when available. The newest cycle may still be in progress.",
      inputSchema: z.object({ days: days(7) }),
      annotations: readOnly,
    },
    json(async ({ days }: { days: number }) => (await getClient().cycles(days)).map(S.summarizeCycle)),
  );

  server.registerTool(
    "whoop_workouts",
    {
      title: "Workouts",
      description:
        "Workouts, newest first: sport, duration, strain, heart rate, calories, distance and " +
        "minutes in each heart-rate zone. Optionally filter by sport name.",
      inputSchema: z.object({
        days: days(14),
        sport: z
          .string()
          .optional()
          .describe("Case-insensitive part of a sport name, e.g. 'run', 'cycling', 'strength'"),
      }),
      annotations: readOnly,
    },
    json(async ({ days, sport }: { days: number; sport?: string }) => {
      const all = (await getClient().workouts(days)).map(S.summarizeWorkout);
      if (!sport) return all;
      const needle = sport.toLowerCase();
      return all.filter((w) => String(w.sport ?? "").toLowerCase().includes(needle));
    }),
  );

  server.registerTool(
    "whoop_trends",
    {
      title: "Trends",
      description:
        "Trend summary: average, min, max and latest for recovery, HRV, resting heart rate, sleep " +
        "hours, sleep performance and day strain; the last 7 days vs. the days before; and a " +
        "count of green/yellow/red days. Use for 'how has my HRV been trending?'.",
      inputSchema: z.object({ days: days(30) }),
      annotations: readOnly,
    },
    json(async ({ days }: { days: number }) => {
      const client = getClient();
      const [r, s, c] = await Promise.all([client.recoveries(days), client.sleeps(days), client.cycles(days)]);
      return S.buildTrends(r, s, c);
    }),
  );

  server.registerTool(
    "whoop_body",
    {
      title: "Body measurements",
      description: "Height (m), weight (kg), and the max heart rate WHOOP uses for your zones.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    json(async () => (await getClient().body()) ?? {}),
  );

  server.registerTool(
    "whoop_check_connection",
    {
      title: "Check the WHOOP connection",
      description:
        "Diagnostics: calls each WHOOP endpoint once and reports whether it answered. Use when a " +
        "WHOOP tool fails, or right after first connecting.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    json(async () => {
      const client = getClient();
      const result: Record<string, string> = {};
      const probe = async (name: string, fn: () => Promise<unknown>) => {
        try {
          result[name] = (await fn()) === null ? "not found (404)" : "ok";
        } catch (err) {
          result[name] = err instanceof WhoopError ? `error ${err.status}` : "error";
        }
      };
      await probe(PATHS.profile, () => client.profile());
      await probe(PATHS.body, () => client.body());
      const cycle = await client.latestCycle().catch(() => null);
      result[PATHS.cycles] = cycle ? "ok" : "no cycles or error";
      await probe(PATHS.recoveries, () => client.get(PATHS.recoveries, { limit: 1 }));
      await probe(PATHS.sleeps, () => client.get(PATHS.sleeps, { limit: 1 }));
      await probe(PATHS.workouts, () => client.get(PATHS.workouts, { limit: 1 }));
      if (cycle) {
        await probe("/v2/cycle/{id}/recovery", () => client.recoveryForCycle(cycle.id));
        await probe("/v2/cycle/{id}/sleep", () => client.sleepForCycle(cycle.id));
      }
      return result;
    }),
  );
}
