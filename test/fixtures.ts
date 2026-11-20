// Sample WHOOP v2 records, shaped like the response samples in WHOOP's API reference.
import type { Cycle, Recovery, Sleep, Workout } from "../src/whoop";

export const cycle = (id: number, start: string, end: string | null, strain = 12.3): Cycle => ({
  id,
  user_id: 10129,
  start,
  end,
  timezone_offset: "-08:00",
  score_state: "SCORED",
  score: { strain, kilojoule: 8288.297, average_heart_rate: 68, max_heart_rate: 141 },
  step_count: 8234,
});

export const recovery = (cycle_id: number, pct: number, hrv = 31.8): Recovery => ({
  cycle_id,
  sleep_id: "ecfc6a15-4661-442f-a9a4-f160dd7afae8",
  user_id: 10129,
  score_state: "SCORED",
  score: {
    user_calibrating: false,
    recovery_score: pct,
    resting_heart_rate: 64,
    hrv_rmssd_milli: hrv,
    spo2_percentage: 95.6875,
    skin_temp_celsius: 33.7,
  },
});

export const sleep = (id: string, end: string, nap = false, perf = 98): Sleep => ({
  id,
  cycle_id: 93845,
  start: "2026-11-19T06:25:00.000Z",
  end,
  timezone_offset: "-08:00",
  nap,
  score_state: "SCORED",
  score: {
    stage_summary: {
      total_in_bed_time_milli: 30272735,
      total_awake_time_milli: 1403507,
      total_no_data_time_milli: 0,
      total_light_sleep_time_milli: 14905851,
      total_slow_wave_sleep_time_milli: 6630370,
      total_rem_sleep_time_milli: 5879573,
      sleep_cycle_count: 3,
      disturbance_count: 12,
    },
    sleep_needed: {
      baseline_milli: 27395716,
      need_from_sleep_debt_milli: 352230,
      need_from_recent_strain_milli: 208595,
      need_from_recent_nap_milli: -12312,
    },
    respiratory_rate: 16.11328125,
    sleep_performance_percentage: perf,
    sleep_consistency_percentage: 90,
    sleep_efficiency_percentage: 91.69533848,
  },
});

export const workout = (id: string, sport: string): Workout => ({
  id,
  start: "2026-11-19T15:00:00.000Z",
  end: "2026-11-19T15:45:30.000Z",
  timezone_offset: "-08:00",
  sport_name: sport,
  sport_id: 1,
  score_state: "SCORED",
  score: {
    strain: 8.2463,
    average_heart_rate: 123,
    max_heart_rate: 146,
    kilojoule: 1569.34033203125,
    percent_recorded: 100,
    distance_meter: 1772.77035916,
    altitude_gain_meter: 46.64384460449,
    altitude_change_meter: -0.781372010707855,
    zone_durations: {
      zone_zero_milli: 300000,
      zone_one_milli: 600000,
      zone_two_milli: 900000,
      zone_three_milli: 900000,
      zone_four_milli: 600000,
      zone_five_milli: 300000,
    },
  },
});

/** A fake fetch: routes by "METHOD path" to a handler, and records every call. */
export function fakeFetch(routes: Record<string, (url: URL, init?: RequestInit) => Response>) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push({ url, init });
    const handler = routes[`${init?.method ?? "GET"} ${url.pathname}`];
    return handler ? handler(url, init) : new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fn, calls };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
