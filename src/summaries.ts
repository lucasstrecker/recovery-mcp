/**
 * Turn raw WHOOP records into small, readable objects for Claude.
 *
 * Raw WHOOP JSON is verbose: milliseconds, nested score objects, UTC times.
 * These pure functions make it compact (hours instead of milliseconds, a local
 * date on each record, only the fields worth reasoning about). They don't touch
 * the network, which makes them easy to unit test.
 *
 * A record's `score` exists only when score_state is "SCORED". The other
 * states are "PENDING_SCORE" (WHOOP is still working on it) and "UNSCORABLE".
 */

import type { Cycle, Recovery, Sleep, Workout } from "./whoop";

const MS_PER_HOUR = 3_600_000;
const MS_PER_MIN = 60_000;

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const round = (x: unknown, digits = 1): number | null =>
  isNum(x) ? Math.round(x * 10 ** digits) / 10 ** digits : null;
const hours = (ms: unknown) => (isNum(ms) ? round(ms / MS_PER_HOUR, 2) : null);
const minutes = (ms: unknown) => (isNum(ms) ? round(ms / MS_PER_MIN, 1) : null);
const kjToKcal = (kj: unknown) => (isNum(kj) && kj > 0 ? round(kj / 4.184, 0) : null);

/** "2026-11-20T05:10:00.000Z" with offset "-08:00" -> "2026-11-19", the local calendar day. */
export function localDate(timestamp?: string | null, offset?: string | null): string | null {
  if (!timestamp) return null;
  let ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) return null;
  const m = offset?.match(/^([+-])(\d{2}):(\d{2})$/);
  if (m) {
    const sign = m[1] === "+" ? 1 : -1;
    ms += sign * (Number(m[2]) * 60 + Number(m[3])) * MS_PER_MIN;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/** WHOOP's colour bands: green 67-100, yellow 34-66, red 0-33. */
export function recoveryBand(pct: number | null): "green" | "yellow" | "red" | null {
  if (pct === null) return null;
  return pct >= 67 ? "green" : pct >= 34 ? "yellow" : "red";
}

const scored = <T extends { score_state?: string; score?: unknown }>(r: T) =>
  r.score_state === "SCORED" ? (r.score as NonNullable<T["score"]>) : null;

export function summarizeRecovery(rec: Recovery, date: string | null = null) {
  const s = scored(rec);
  const out: Record<string, unknown> = { date, cycle_id: rec.cycle_id, state: rec.score_state };
  if (s) {
    const pct = round(s.recovery_score, 0);
    Object.assign(out, {
      recovery_pct: pct,
      band: recoveryBand(pct),
      hrv_ms: round(s.hrv_rmssd_milli),
      resting_hr: round(s.resting_heart_rate, 0),
      spo2_pct: round(s.spo2_percentage),
      skin_temp_c: round(s.skin_temp_celsius, 2),
      calibrating: s.user_calibrating ?? null,
    });
  }
  return out;
}

export function summarizeSleep(sl: Sleep) {
  const s = scored(sl);
  const out: Record<string, unknown> = {
    date: localDate(sl.end, sl.timezone_offset), // the morning you woke up
    id: sl.id,
    nap: sl.nap,
    state: sl.score_state,
    start: sl.start,
    end: sl.end,
  };
  if (s) {
    const st = s.stage_summary ?? {};
    const need = s.sleep_needed;
    const inBed = st.total_in_bed_time_milli ?? 0;
    const awake = st.total_awake_time_milli ?? 0;
    const noData = st.total_no_data_time_milli ?? 0;
    // need_from_recent_nap_milli is a credit (negative), so a plain sum is right.
    const needed = need
      ? (need.baseline_milli ?? 0) +
        (need.need_from_sleep_debt_milli ?? 0) +
        (need.need_from_recent_strain_milli ?? 0) +
        (need.need_from_recent_nap_milli ?? 0)
      : null;
    Object.assign(out, {
      asleep_hours: hours(inBed - awake - noData),
      in_bed_hours: hours(inBed),
      needed_hours: hours(needed),
      light_hours: hours(st.total_light_sleep_time_milli),
      deep_hours: hours(st.total_slow_wave_sleep_time_milli),
      rem_hours: hours(st.total_rem_sleep_time_milli),
      awake_hours: hours(awake),
      cycles: st.sleep_cycle_count ?? null,
      disturbances: st.disturbance_count ?? null,
      performance_pct: round(s.sleep_performance_percentage, 0),
      consistency_pct: round(s.sleep_consistency_percentage, 0),
      efficiency_pct: round(s.sleep_efficiency_percentage, 0),
      respiratory_rate: round(s.respiratory_rate),
    });
  }
  return out;
}

export function summarizeCycle(c: Cycle) {
  const s = scored(c);
  const out: Record<string, unknown> = {
    date: llocalDate(new Date(Date.parse(c.start) + 6 * 3_600_000).toISOString(), c.timezone_offset)et),
    id: c.id,
    state: c.score_state,
    in_progress: !c.end, // no end time = the cycle you're in right now
  };
  if (s) {
    Object.assign(out, {
      strain: round(s.strain),
      calories: kjToKcal(s.kilojoule),
      avg_hr: s.average_heart_rate ?? null,
      max_hr: s.max_heart_rate ?? null,
    });
  }
  if (isNum(c.step_count)) out.steps = c.step_count;
  return out;
}

const ZONES = ["zero", "one", "two", "three", "four", "five"] as const;

export function summarizeWorkout(w: Workout) {
  const s = scored(w);
  const out: Record<string, unknown> = {
    date: localDate(w.start, w.timezone_offset),
    id: w.id,
    sport: w.sport_name ?? null,
    state: w.score_state,
    start: w.start,
    end: w.end,
  };
  if (w.start && w.end) {
    out.duration_min = round((Date.parse(w.end) - Date.parse(w.start)) / MS_PER_MIN, 1);
  }
  if (s) {
    const z = s.zone_durations;
    Object.assign(out, {
      strain: round(s.strain),
      avg_hr: s.average_heart_rate ?? null,
      max_hr: s.max_heart_rate ?? null,
      calories: kjToKcal(s.kilojoule),
      distance_km: isNum(s.distance_meter) && s.distance_meter > 0 ? round(s.distance_meter / 1000, 2) : null,
      percent_recorded: round(s.percent_recorded, 0),
      zone_minutes: z
        ? Object.fromEntries(ZONES.map((n) => [`zone_${n}`, minutes(z[`zone_${n}_milli`])]))
        : null,
    });
  }
  return out;
}

/** Map cycle id -> local date, so recoveries (which carry no timezone) get a date. */
export function cycleDates(cycles: Cycle[]): Map<number, string | null> {
  return new Map(cycles.map((c) => [c.id, localDate(new Date(Date.parse(c.start) + 6 * 3_600_000).toISOString(), c.timezone_offset))]));
}

// --- trends ----------------------------------------------------------------

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Basic stats plus a "recent vs earlier" comparison. `values` is newest first,
 * which is how WHOOP returns records. Last 7 days vs. the days before is the
 * simplest honest trend signal: is this week better or worse than before?
 */
export function stats(values: unknown[]) {
  const v = values.filter(isNum);
  if (v.length === 0) return null;
  const out: Record<string, number | null> = {
    n: v.length,
    latest: round(v[0]),
    avg: round(avg(v)),
    min: round(Math.min(...v)),
    max: round(Math.max(...v)),
  };
  if (v.length >= 10) {
    const recent = avg(v.slice(0, 7));
    const prior = avg(v.slice(7));
    out.recent_7_avg = round(recent);
    out.prior_avg = round(prior);
    out.change_pct = prior ? round(((recent - prior) / prior) * 100) : null;
  }
  return out;
}

export function buildTrends(recoveries: Recovery[], sleeps: Sleep[], cycles: Cycle[]) {
  const r = recoveries.map((x) => summarizeRecovery(x));
  const s = sleeps.filter((x) => !x.nap).map(summarizeSleep);
  const c = cycles.filter((x) => x.end).map(summarizeCycle); // skip today's unfinished cycle
  const bands = r.map((x) => x.band);
  return {
    recovery_pct: stats(r.map((x) => x.recovery_pct)),
    hrv_ms: stats(r.map((x) => x.hrv_ms)),
    resting_hr: stats(r.map((x) => x.resting_hr)),
    sleep_hours: stats(s.map((x) => x.asleep_hours)),
    sleep_performance_pct: stats(s.map((x) => x.performance_pct)),
    day_strain: stats(c.map((x) => x.strain)),
    green_days: bands.filter((b) => b === "green").length,
    yellow_days: bands.filter((b) => b === "yellow").length,
    red_days: bands.filter((b) => b === "red").length,
    note: "Values are newest first. Bands follow WHOOP's green/yellow/red (67+/34-66/0-33).",
  };
}
