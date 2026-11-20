import { describe, expect, it } from "vitest";
import * as S from "../src/summaries";
import { cycle, recovery, sleep, workout } from "./fixtures";

describe("localDate", () => {
  it("shifts UTC into the record's own timezone", () => {
    expect(S.localDate("2026-11-20T05:10:00.000Z", "-08:00")).toBe("2026-11-19");
    expect(S.localDate("2026-11-20T05:10:00.000Z", "+05:30")).toBe("2026-11-20");
    expect(S.localDate("2026-11-20T05:10:00.000Z", undefined)).toBe("2026-11-20");
    expect(S.localDate(null, "-08:00")).toBeNull();
  });
});

describe("recoveryBand", () => {
  it("uses WHOOP's green/yellow/red cut-offs, including the edges", () => {
    expect(S.recoveryBand(67)).toBe("green");
    expect(S.recoveryBand(66)).toBe("yellow");
    expect(S.recoveryBand(34)).toBe("yellow");
    expect(S.recoveryBand(33)).toBe("red");
    expect(S.recoveryBand(0)).toBe("red");
    expect(S.recoveryBand(null)).toBeNull();
  });
});

describe("summaries", () => {
  it("summarizes a recovery", () => {
    expect(S.summarizeRecovery(recovery(1, 44), "2026-11-19")).toEqual({
      date: "2026-11-19",
      cycle_id: 1,
      state: "SCORED",
      recovery_pct: 44,
      band: "yellow",
      hrv_ms: 31.8,
      resting_hr: 64,
      spo2_pct: 95.7,
      skin_temp_c: 33.7,
      calibrating: false,
    });
  });

  it("leaves out scores that aren't ready", () => {
    const pending = { ...recovery(1, 50), score_state: "PENDING_SCORE" as const };
    expect(S.summarizeRecovery(pending)).toEqual({ date: null, cycle_id: 1, state: "PENDING_SCORE" });
  });

  it("converts sleep milliseconds to hours and dates it by wake-up morning", () => {
    const s = S.summarizeSleep(sleep("a", "2026-11-19T14:50:00.000Z"));
    expect(s.date).toBe("2026-11-19");
    expect(s.asleep_hours).toBe(8.02); // in bed minus awake minus no-data
    expect(s.in_bed_hours).toBe(8.41);
    expect(s.needed_hours).toBe(7.76); // the nap credit is subtracted
    expect(s.deep_hours).toBe(1.84);
    expect(s.performance_pct).toBe(98);
    expect(s.efficiency_pct).toBe(92);
  });

  it("summarizes a cycle, marking an unfinished one as in progress", () => {
    const c = S.summarizeCycle(cycle(7, "2026-11-20T14:00:00.000Z", null));
    expect(c).toMatchObject({ id: 7, date: "2026-11-20", in_progress: true, strain: 12.3, calories: 1981, steps: 8234 });
  });

  it("summarizes a workout with duration, distance and zones", () => {
    const w = S.summarizeWorkout(workout("w1", "Running"));
    expect(w).toMatchObject({ sport: "Running", duration_min: 45.5, distance_km: 1.77, calories: 375, strain: 8.2 });
    expect(w.zone_minutes).toEqual({ zone_zero: 5, zone_one: 10, zone_two: 15, zone_three: 15, zone_four: 10, zone_five: 5 });
  });
});

describe("trends", () => {
  it("returns null stats when there's no data", () => {
    expect(S.stats([])).toBeNull();
    expect(S.stats([null, undefined])).toBeNull();
  });

  it("compares the last 7 values with the ones before once there are 10+", () => {
    const values = [70, 70, 70, 70, 70, 70, 70, 50, 50, 50];
    expect(S.stats(values)).toEqual({
      n: 10, latest: 70, avg: 64, min: 50, max: 70, recent_7_avg: 70, prior_avg: 50, change_pct: 40,
    });
    expect(S.stats([1, 2, 3])).not.toHaveProperty("recent_7_avg");
  });

  it("builds trends, skipping naps and the unfinished cycle", () => {
    const t = S.buildTrends(
      [recovery(3, 80), recovery(2, 50), recovery(1, 20)],
      [sleep("a", "2026-11-19T14:50:00.000Z"), sleep("nap", "2026-11-18T22:00:00.000Z", true, 10)],
      [cycle(3, "2026-11-20T14:00:00.000Z", null, 4), cycle(2, "2026-11-19T14:00:00.000Z", "2026-11-20T14:00:00.000Z", 15)],
    );
    expect(t.green_days).toBe(1);
    expect(t.yellow_days).toBe(1);
    expect(t.red_days).toBe(1);
    expect(t.sleep_performance_pct?.n).toBe(1); // the nap is ignored
    expect(t.day_strain).toMatchObject({ n: 1, latest: 15 }); // today's partial cycle is ignored
    expect(t.recovery_pct).toMatchObject({ avg: 50, latest: 80 });
  });
});
