/**
 * Everything that talks to WHOOP: the OAuth token calls and a small API client.
 *
 * `fetch` is passed in rather than used globally, so tests can hand in a fake
 * one that returns canned WHOOP responses.
 *
 * The client handles the three things every API client has to get right:
 *  - auth: a Bearer token on every call; a 401 means the connection must be renewed
 *  - rate limits: WHOOP allows 100 requests a minute and 10,000 a day. On a 429
 *    we wait (using the X-RateLimit-Reset header when present) and retry
 *  - pagination: collections return { records, next_token }; we send the token
 *    back as the `nextToken` query parameter until it runs out
 */

// --- endpoints ----------------------------------------------------------------
// OAuth URLs are confirmed on developer.whoop.com/docs/developing/oauth.
export const WHOOP_AUTH_URL = "https://api.prod.whoop.com/oauth/oauth2/auth";
export const WHOOP_TOKEN_URL = "https://api.prod.whoop.com/oauth/oauth2/token";

// WHOOP's docs show v1 calls at https://api.prod.whoop.com/developer/v1/... and
// v2 paths such as /v2/activity/sleep, so v2 lives on the same base.
export const WHOOP_API_BASE = "https://api.prod.whoop.com/developer";

// Confirmed in WHOOP's v1 -> v2 migration guide: /v2/activity/sleep(/{id}),
// /v2/activity/workout(/{id}), /v2/cycle/{cycleId}, v2/cycle, v2/recovery and
// v2/cycle/{cycleId}/sleep. The profile, body and recovery-for-cycle paths
// follow the same layout but weren't spelled out in the docs we could read;
// the `whoop_check_connection` tool exercises each one against the live API.
export const PATHS = {
  profile: "/v2/user/profile/basic",
  body: "/v2/user/measurement/body",
  cycles: "/v2/cycle",
  recoveries: "/v2/recovery",
  recoveryForCycle: (id: number) => `/v2/cycle/${id}/recovery`,
  sleeps: "/v2/activity/sleep",
  sleepForCycle: (id: number) => `/v2/cycle/${id}/sleep`,
  workouts: "/v2/activity/workout",
} as const;

// Read-only scopes. "offline" is what gets us a refresh token. read:profile is
// required: it's how the server checks that the person signing in is you.
export const WHOOP_SCOPES = [
  "offline",
  "read:profile",
  "read:body_measurement",
  "read:cycles",
  "read:recovery",
  "read:sleep",
  "read:workout",
];

const PAGE_SIZE = 25; // WHOOP's maximum `limit`
const MAX_RETRIES = 2;
const MAX_WAIT_MS = 10_000; // a Worker request shouldn't sit around for long

// --- record shapes (field names from WHOOP's API reference samples) ------------
type ScoreState = "SCORED" | "PENDING_SCORE" | "UNSCORABLE";

export interface Cycle {
  id: number;
  user_id?: number;
  start: string;
  end?: string | null;
  timezone_offset?: string;
  score_state: ScoreState;
  score?: { strain?: number; kilojoule?: number; average_heart_rate?: number; max_heart_rate?: number };
  step_count?: number | null;
}

export interface Recovery {
  cycle_id: number;
  sleep_id?: string | number;
  user_id?: number;
  created_at?: string;
  score_state: ScoreState;
  score?: {
    user_calibrating?: boolean;
    recovery_score?: number;
    resting_heart_rate?: number;
    hrv_rmssd_milli?: number;
    spo2_percentage?: number;
    skin_temp_celsius?: number;
  };
}

export interface Sleep {
  id: string;
  cycle_id?: number;
  start: string;
  end: string;
  timezone_offset?: string;
  nap: boolean;
  score_state: ScoreState;
  score?: {
    stage_summary?: {
      total_in_bed_time_milli?: number;
      total_awake_time_milli?: number;
      total_no_data_time_milli?: number;
      total_light_sleep_time_milli?: number;
      total_slow_wave_sleep_time_milli?: number;
      total_rem_sleep_time_milli?: number;
      sleep_cycle_count?: number;
      disturbance_count?: number;
    };
    sleep_needed?: {
      baseline_milli?: number;
      need_from_sleep_debt_milli?: number;
      need_from_recent_strain_milli?: number;
      need_from_recent_nap_milli?: number;
    };
    respiratory_rate?: number;
    sleep_performance_percentage?: number;
    sleep_consistency_percentage?: number;
    sleep_efficiency_percentage?: number;
  };
}

export interface Workout {
  id: string;
  start: string;
  end: string;
  timezone_offset?: string;
  sport_name?: string;
  sport_id?: number;
  score_state: ScoreState;
  score?: {
    strain?: number;
    average_heart_rate?: number;
    max_heart_rate?: number;
    kilojoule?: number;
    percent_recorded?: number;
    distance_meter?: number;
    altitude_gain_meter?: number;
    altitude_change_meter?: number;
    zone_durations?: Record<string, number | undefined>;
  };
}

export interface Profile {
  user_id: number;
  email?: string;
  first_name?: string;
  last_name?: string;
}

export interface BodyMeasurement {
  height_meter?: number;
  weight_kilogram?: number;
  max_heart_rate?: number;
}

interface Page<T> {
  records: T[];
  next_token?: string | null;
}

export class WhoopError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;
type Sleeper = (ms: number) => Promise<void>;
const realSleep: Sleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- OAuth token calls --------------------------------------------------------

export interface WhoopTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds the access token lives, as WHOOP reported it. */
  expiresIn: number;
}

interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** Form-encoded POST to WHOOP's token endpoint, as WHOOP's own tutorial does it. */
async function tokenRequest(body: Record<string, string>, fetchFn: Fetch): Promise<WhoopTokens> {
  const res = await fetchFn(WHOOP_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  if (!res.ok) throw new WhoopError(res.status, `WHOOP token endpoint returned ${res.status}`);
  const data = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  if (!data.refresh_token) {
    throw new WhoopError(500, "WHOOP returned no refresh token; is the 'offline' scope requested?");
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: Number(data.expires_in ?? 3600),
  };
}

export function exchangeCode(
  client: OAuthClient,
  code: string,
  redirectUri: string,
  fetchFn: Fetch = fetch,
): Promise<WhoopTokens> {
  return tokenRequest(
    {
      grant_type: "authorization_code",
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: redirectUri,
    },
    fetchFn,
  );
}

/**
 * WHOOP refresh tokens ROTATE: every refresh returns a new refresh token and the
 * old one stops working. The caller must store the new pair straight away.
 */
export function refreshTokens(
  client: OAuthClient,
  refreshToken: string,
  fetchFn: Fetch = fetch,
): Promise<WhoopTokens> {
  return tokenRequest(
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      scope: "offline",
    },
    fetchFn,
  );
}

// --- API client -----------------------------------------------------------------

/** WHOOP wants ISO 8601 timestamps; we always send UTC. */
export function dateRange(days: number, now = new Date()): { start: string; end: string } {
  return { start: new Date(now.getTime() - days * 86_400_000).toISOString(), end: now.toISOString() };
}

export class WhoopClient {
  constructor(
    private accessToken: string,
    private fetchFn: Fetch = (input, init) => fetch(input, init),
    private sleep: Sleeper = realSleep,
  ) {}

  /** GET one resource. Returns null on 404 (e.g. a cycle with no recovery yet). */
  async get<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T | null> {
    const url = new URL(WHOOP_API_BASE + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));

    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(url, { headers: { Authorization: `Bearer ${this.accessToken}` } });
      if (res.ok) return (await res.json()) as T;
      if (res.status === 404) return null;
      if (res.status === 401) {
        throw new WhoopError(401, "WHOOP rejected the token. Disconnect and reconnect the WHOOP connector.");
      }
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < MAX_RETRIES) {
        await this.sleep(waitMs(res, attempt));
        continue;
      }
      throw new WhoopError(
        res.status,
        res.status === 429 ? "WHOOP's rate limit was hit. Try again in a minute." : `WHOOP API error ${res.status}`,
      );
    }
  }

  /** Collect records across pages (newest first), stopping at maxRecords. */
  async collect<T>(path: string, days: number, maxRecords = 400): Promise<T[]> {
    const { start, end } = dateRange(days);
    const out: T[] = [];
    let nextToken: string | undefined;
    do {
      const page = await this.get<Page<T>>(path, { limit: PAGE_SIZE, start, end, nextToken });
      if (!page) break;
      for (const r of page.records ?? []) {
        out.push(r);
        if (out.length >= maxRecords) return out;
      }
      nextToken = page.next_token || undefined;
    } while (nextToken);
    return out;
  }

  profile = () => this.get<Profile>(PATHS.profile);
  body = () => this.get<BodyMeasurement>(PATHS.body);
  cycles = (days: number) => this.collect<Cycle>(PATHS.cycles, days);
  recoveries = async (days: number) => (await this.collect<Recovery>(PATHS.recoveries, days)).sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
  sleeps = (days: number) => this.collect<Sleep>(PATHS.sleeps, days);
  workouts = (days: number) => this.collect<Workout>(PATHS.workouts, days);
  recoveryForCycle = (id: number) => this.get<Recovery>(PATHS.recoveryForCycle(id));
  sleepForCycle = (id: number) => this.get<Sleep>(PATHS.sleepForCycle(id));

  async latestCycle(): Promise<Cycle | null> {
    const page = await this.get<Page<Cycle>>(PATHS.cycles, { limit: 1 });
    return page?.records?.[0] ?? null;
  }
}

/** X-RateLimit-Reset is "seconds until the remaining count resets". */
function waitMs(res: Response, attempt: number): number {
  const header = res.headers.get("X-RateLimit-Reset");
  const reset = header === null ? NaN : Number(header);
  // Fall back to exponential backoff (1s, 2s, ...) when the header is missing.
  const ms = Number.isFinite(reset) && reset >= 0 ? (reset + 1) * 1000 : 1000 * 2 ** attempt;
  return Math.min(ms, MAX_WAIT_MS);
}
