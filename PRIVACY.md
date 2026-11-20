# Privacy policy

_recovery-mcp is a personal, self-hosted connector. Whoever deploys it runs it for their own
WHOOP account. This policy describes what the code does._

**What it accesses.** With your permission, the server reads your WHOOP profile, body
measurements, cycles, recovery, sleep and workouts through the WHOOP API, using read-only
scopes. It never writes to your WHOOP account.

**What it stores.** Only the OAuth tokens needed to keep you connected, inside an encrypted
grant in Cloudflare Workers KV. It does not store, cache or log your WHOOP health data.
Data is fetched when Claude calls a tool and returned to that request only.

**Who receives your data.** The results of a tool call go to the Claude conversation that
asked for them, which you started. Nothing is sold, shared with anyone else, or used to
train AI models.

**Security.** All traffic uses HTTPS. Only the WHOOP account set as the owner can sign in.

**Removing access.** Remove the connector in Claude, delete or rotate the app in the WHOOP
Developer Dashboard, or delete the Worker and its KV namespace in Cloudflare. Any of these
cuts off access; deleting the KV namespace removes the stored tokens.

**Contact.** Open an issue on this project's repository.
