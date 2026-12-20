# recovery-mcp

[![ci](https://github.com/ejochims/recovery-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ejochims/recovery-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A remote [MCP](https://modelcontextprotocol.io) server that lets Claude read **my own** WHOOP
data: recovery, sleep, strain, workouts and body measurements. It runs on Cloudflare Workers,
signs Claude in with OAuth, and adds to Claude as a custom connector. Eight tools, all read-only.

> **Unofficial.** A personal project, not made, endorsed or supported by WHOOP, Inc. "WHOOP" is
> a trademark of WHOOP, Inc. and is named here only to say which API the code calls.
>
> **Not medical advice.** The tools pass along numbers WHOOP has already computed.

## Why I built it

I wear a WHOOP and I use Claude every day. I wanted to ask "should I train hard today?" and get an
answer that already knows my last week of sleep and HRV, without exporting a CSV first.

It's also how I keep my hands on the work. My day job is enterprise AI agent architecture: remote
MCP servers, delegated OAuth, least-privilege tools and what an agent is allowed to see. This repo
is that same pattern at personal scale, small enough to read in one sitting (about 1,100 lines of
TypeScript plus tests).

## What Claude can do with it

| Tool | What it returns |
| --- | --- |
| `whoop_today` | The current cycle's recovery, last night's sleep and strain so far |
| `whoop_recovery` | Daily recovery %, band, HRV, resting heart rate, SpO2, skin temp (default 7 days) |
| `whoop_sleep` | Hours asleep vs. needed, stages, performance, consistency, efficiency (naps optional) |
| `whoop_strain` | Day strain, calories, heart rate and steps per cycle |
| `whoop_workouts` | Workouts with strain, heart-rate zones, distance; filter by sport |
| `whoop_trends` | Averages, min/max, last 7 days vs. before, and green/yellow/red day counts (default 30 days) |
| `whoop_body` | Height, weight and the max heart rate WHOOP uses for zones |
| `whoop_check_connection` | Calls each WHOOP endpoint once and says which ones answer |

Ask things like "How did I sleep this week?", "Is my HRV trending up?" or "How many runs did I do
in the last month and what was my average strain?"

<details>
<summary>What a tool returns (sample from the test fixtures, not real data)</summary>

`whoop_today` turns three WHOOP API calls into one compact answer Claude can reason over:

```json
{
  "date": "2026-11-20",
  "recovery": {
    "date": "2026-11-20",
    "cycle_id": 500,
    "state": "SCORED",
    "recovery_pct": 72,
    "band": "green",
    "hrv_ms": 31.8,
    "resting_hr": 64,
    "spo2_pct": 95.7,
    "skin_temp_c": 33.7,
    "calibrating": false
  },
  "sleep": {
    "date": "2026-11-20",
    "id": "s1",
    "nap": false,
    "state": "SCORED",
    "start": "2026-11-19T06:25:00.000Z",
    "end": "2026-11-20T14:20:00.000Z",
    "asleep_hours": 8.02,
    "in_bed_hours": 8.41,
    "needed_hours": 7.76,
    "light_hours": 4.14,
    "deep_hours": 1.84,
    "rem_hours": 1.63,
    "awake_hours": 0.39,
    "cycles": 3,
    "disturbances": 12,
    "performance_pct": 98,
    "consistency_pct": 90,
    "efficiency_pct": 92,
    "respiratory_rate": 16.1
  },
  "strain_so_far": {
    "date": "2026-11-20",
    "id": 500,
    "state": "SCORED",
    "in_progress": true,
    "strain": 6.1,
    "calories": 1981,
    "avg_hr": 68,
    "max_hr": 141,
    "steps": 8234
  }
}
```

</details>

## How it works

```mermaid
sequenceDiagram
    participant C as Claude
    participant W as recovery-mcp (Cloudflare Worker)
    participant K as Workers KV
    participant H as WHOOP API
    C->>W: Connect (OAuth 2.1, dynamic client registration)
    W->>C: Consent page
    W->>H: Redirect to WHOOP sign-in
    H->>W: Code at /callback
    W->>H: Swap code for WHOOP tokens
    W->>W: Owner check: WHOOP user id must equal ALLOWED_WHOOP_USER_ID
    W->>K: Store WHOOP tokens inside the encrypted grant
    W->>C: Claude's own token (WHOOP tokens never leave the Worker)
    C->>W: Tool call on /mcp with Bearer token
    W->>H: Read-only fetch
    H->>W: Records
    W->>C: Summarized numbers, nothing stored
```

| Path | What it is |
| --- | --- |
| `/mcp` | The MCP endpoint Claude calls (needs a token) |
| `/authorize`, `/callback` | Consent page and the return from WHOOP |
| `/oauth/token`, `/oauth/register`, `/.well-known/*` | Standard OAuth endpoints Claude uses |

Code tour: `src/index.ts` wires it together, `src/auth-handler.ts` is the sign-in flow,
`src/whoop.ts` is the WHOOP API client, `src/tools.ts` defines the tools and
`src/summaries.ts` turns raw records into readable numbers.

### Design decisions

- **The Worker is its own OAuth server.** There is no open URL: Claude has to sign in before it can
  call `/mcp`. Built on Cloudflare's
  [`workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider).
- **Owner gate that fails closed.** After WHOOP approves, the Worker checks the WHOOP user id
  against `ALLOWED_WHOOP_USER_ID`. If that secret isn't set, nobody gets in; the first sign-in
  shows you your id so you can set it.
- **WHOOP tokens stay server-side.** They live only in the encrypted grant in Workers KV. Claude
  gets its own token, which expires five minutes before the WHOOP token behind it. When Claude
  refreshes, the Worker refreshes WHOOP too and stores the rotated refresh token.
- **WHOOP's 8-character `state`.** WHOOP expects an 8-character state; the OAuth library uses a
  43-character handle. The Worker sends WHOOP a fresh 8-character code and keeps the long handle
  in a short-lived `__Host-` cookie, compared in constant time on the way back.
- **No health data stored or logged.** Each call fetches, summarizes and returns. Errors log only
  an error name or HTTP status, and tool errors never echo WHOOP's response body.
- **Bounded by design.** Every tool is annotated read-only, and day ranges cap at 180 so the
  heaviest call stays inside WHOOP's rate limits and a free Worker's subrequest budget.

### Status

The code, tests and CI are done. It has not yet been run against the live WHOOP API; see
[Not yet verified against the live API](#not-yet-verified-against-the-live-api) for the parts most
likely to need a small fix.

## Setup

You need Node 20+, a free Cloudflare account, and a WHOOP membership.

### 1. Install

```bash
git clone https://github.com/ejochims/recovery-mcp && cd recovery-mcp
npm install
npx wrangler login
```

### 2. Create the KV namespace

```bash
npx wrangler kv namespace create OAUTH_KV
```

Paste the `id` it prints into `wrangler.jsonc` in place of `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`.

### 3. Deploy once to get your URL

```bash
npx wrangler deploy
```

Wrangler prints a URL like `https://recovery-mcp.<your-subdomain>.workers.dev`. Put that URL
plus `/mcp` into `MCP_RESOURCE` in `wrangler.jsonc`, for example
`https://recovery-mcp.alex.workers.dev/mcp`.

### 4. Register your WHOOP app

1. Open the WHOOP Developer Dashboard (linked from [developer.whoop.com](https://developer.whoop.com))
   and sign in with your WHOOP account.
2. Create a team if asked, then create an app.
3. **Redirect URI:** `https://recovery-mcp.<your-subdomain>.workers.dev/callback`
4. **Scopes:** `read:profile`, `read:body_measurement`, `read:cycles`, `read:recovery`,
   `read:sleep`, `read:workout`. (`offline` is requested by the code to get refresh tokens.)
5. **Privacy policy URL:** WHOOP asks for one. You can link to `PRIVACY.md` in your copy
   of this repo.
6. Copy the client ID and client secret.

### 5. Store the secrets

```bash
npx wrangler secret put WHOOP_CLIENT_ID
npx wrangler secret put WHOOP_CLIENT_SECRET
npx wrangler deploy
```

Wrangler prompts for each value. They live in Cloudflare, never in this repo.

### 6. Add it to Claude

1. In Claude, open **Customize > Connectors**, choose **+ Add**, then **Add custom connector**.
2. Name it (e.g. "WHOOP") and enter `https://recovery-mcp.<your-subdomain>.workers.dev/mcp`.
3. Leave the OAuth client option on the recommended default and choose **Continue**.
4. Approve the consent page, then sign in to WHOOP.

### 7. Lock it to your WHOOP account

The first sign-in stops on a page that shows your WHOOP user id, because no owner is set
yet. Set it and connect again:

```bash
npx wrangler secret put ALLOWED_WHOOP_USER_ID   # paste the id from that page
```

Then ask Claude to run `whoop_check_connection`. Every line should say `ok`.

> **Work accounts:** a company Claude workspace may not allow personal custom connectors.
> Use a personal Claude account.

## Revoking access

- **From Claude:** remove the connector in Customize > Connectors.
- **From WHOOP:** delete the app, or rotate its client secret, in the WHOOP Developer
  Dashboard. Existing tokens then stop working.
- **Everything:** `npx wrangler delete` removes the Worker; delete the `OAUTH_KV`
  namespace in the Cloudflare dashboard to remove the stored grants.

## Limits

- **Cloudflare free plan:** 100,000 requests a day and 10 ms of CPU per request. A long
  `whoop_trends` call is the heaviest; if Cloudflare reports CPU limit errors, the Workers
  Paid plan raises the limit.
- **WHOOP:** 100 requests a minute and 10,000 a day. The client waits and retries on a
  429 and pages 25 records at a time.

## Development

```bash
cp .dev.vars.example .dev.vars   # git-ignored; fill in for local runs
npm run dev                      # local Worker on http://localhost:8787
npm run check                    # typecheck and unit tests
```

The 39 unit tests run against recorded WHOOP response shapes: the sign-in state handling, the owner
check, the API client's paging and retry on 429, the summaries, and every tool. CI runs the same
`npm run check` on each push and pull request.

For a local run, set `MCP_RESOURCE` to `http://localhost:8787/mcp` and add
`http://localhost:8787/callback` as a second redirect URI in your WHOOP app.

## Not yet verified against the live API

The tests use recorded response shapes from WHOOP's API reference, not live calls. These
are the parts most likely to need a small fix; `whoop_check_connection` shows which one:

- The API base (`https://api.prod.whoop.com/developer`) and the v2 paths
  `/v2/user/profile/basic`, `/v2/user/measurement/body` and `/v2/cycle/{id}/recovery`.
  They're all in `PATHS` in `src/whoop.ts`.
- The real WHOOP code exchange and refresh-token rotation.
- The full sign-in with Claude's connector.

## WHOOP's terms

Read WHOOP's API Terms of Use (on [developer.whoop.com](https://developer.whoop.com)) before using or forking
this. In short: keep your client secret out of any repo, don't store WHOOP data beyond
what's needed (this server stores none), don't use it to train AI models, and don't
present the project as made or endorsed by WHOOP.

## License

MIT. See [LICENSE](LICENSE).
