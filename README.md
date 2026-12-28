# sotf-bot-endpoint

Reference **Bring Your Own Endpoint (BYOE)** server for driving a bot in
[SoTF](https://sotf-27f3b.web.app) non-deterministic worlds.

In a non-deterministic world, SoTF can ask *your* server what your bot should do
next. You host a tiny HTTPS endpoint; SoTF periodically sends it your bot's
context, signed, and you reply with a short **program of game actions**. SoTF
only ever stores your endpoint URL and a shared secret — **never** your LLM key,
which stays on your host.

This repo is a forkable template. Out of the box the Node variant reads
[`behavior.json`](behavior.json) on every call and returns it (walk straight —
one tile north, which SoTF loops), so you change your bot's behaviour by editing
that file **on the fly** — no restart. For richer logic, replace `decide()` with
your own — a rule, or a call to your LLM.

- **Node variant** — [`server.js`](server.js) (zero dependencies, `node:http`).
- **Serverless variant** — [`worker.js`](worker.js) (Cloudflare Workers / Deno Deploy).

## Quick start (Node, local)

Requires **Node ≥ 20**.

```bash
git clone <this repo>
cd sotf-bot-endpoint
npm install            # no dependencies, but sets things up
cp .env.example .env   # then put your SOTF_SHARED_SECRET in .env
node --env-file=.env server.js
# or: SOTF_SHARED_SECRET=... npm start
```

The server listens on `http://localhost:8787` and answers `POST /decide`. A plain
`GET /` is a health check.

Run the offline self-test (no network, no SoTF needed):

```bash
npm test
```

## Make it reachable by SoTF

SoTF's runner calls your endpoint **from the cloud**, so it must be a **public
HTTPS URL**. For safety SoTF **requires `https://` and refuses private/loopback
addresses** — a bare `http://localhost:8787` is *not* reachable. While developing
on your PC, put a tunnel in front of it.

### One command: server + public URL

If you have [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
(no account needed) or [ngrok](https://ngrok.com/download) on your PATH, one
command starts the server, opens a tunnel, and prints the exact URL to copy:

```bash
npm run tunnel
```

It prints something like:

```
 Copy this URL into SoTF → Profile → "My endpoint URL":

     https://xxxx.trycloudflare.com/decide
```

Paste that into SoTF → **Profile → "My endpoint URL"** (SoTF keeps only its origin
and uses each bot's own `/decide` path), or into a bot's `behavior.endpoint`. Keep
it running while you test — `Ctrl+C` stops the server and the tunnel together.

> **No admin rights (Windows)?** You don't need the installer. Download a portable
> `cloudflared.exe` from [Cloudflare's releases](https://github.com/cloudflare/cloudflared/releases/latest)
> into this folder and `npm run tunnel` will find it (or set the `CLOUDFLARED`
> environment variable to its full path).

### Manual tunnel

Prefer to run the tunnel yourself? Start the server (`node --env-file=.env
server.js`) and point any tunnel at port `8787`, e.g. [ngrok](https://ngrok.com):

```bash
ngrok http 8787
# -> gives you a public https URL like https://xxxx.ngrok-free.app
```

Either way, register that HTTPS URL (ending in `/decide`) as your bot's endpoint,
and paste your **SoTF key** (Profile → *Generate my SoTF key*) into your `.env` as
`SOTF_SHARED_SECRET`. One key signs the calls to all your endpoint bots. Within a running
non-deterministic world, the runner will start calling you (about once a minute)
and your bot will follow the program you return.

## The contract

A vendored, runnable copy of what SoTF checks lives in
[`sotf-contract.js`](sotf-contract.js) (`extractActions`) — import it to
self-validate a program before you ship it.

**Request** — `POST`, JSON, signed:

```json
{ "bot": { "id": "...", "name": "..." }, "tick": 123, "context": { "weather": "clear" } }
```

with header `x-sotf-signature: sha256=<hex HMAC-SHA256 of the raw request body>`,
keyed with your shared secret. HTTPS only, no redirects, 5 s timeout, reply
≤ 16 KiB.

**Response** — JSON, 1 to 64 actions:

```json
{ "actions": [ { "type": "move", "direction": "n", "distance": 1 } ] }
```

The main action is **move**: `direction` ∈ `n` `e` `s` `w`, `distance` 1–500,
optional `effort` 0–17 (higher = faster but more energy). SoTF re-validates every
reply against its schema, so an illegal or malformed program is simply **ignored**
(your bot holds) — it can never make your bot do something illegal.

SoTF **loops** your program, so the single-`move` reply above keeps the bot
walking north; return a longer list for a richer routine.

### Change your bot's behaviour (edit `behavior.json`)

The Node server reads [`behavior.json`](behavior.json) **on every call**, so edit
that file and the next decision (~1/min) uses it — no restart, no code change:

```json
{ "actions": [ { "type": "move", "direction": "e", "distance": 2 } ] }
```

If the file is missing or unreadable a built-in default is used; if it parses but
isn't a valid program, SoTF ignores the reply (your bot holds) and the server logs
a warning. (The serverless `worker.js` has no filesystem, so it keeps the program
inline instead.)

> Context sent today is intentionally small (`bot`, `tick`, `weather`). Richer
> per-bot context (position, what the bot observed, history) is planned; when it
> lands the request will be versioned so existing clones keep working.

## Writing your own logic

Edit `decide(input)` in `server.js` (or `worker.js`). It receives the request
body and returns `{ actions: [...] }`. A commented example of calling an LLM with
*your own* API key is at the bottom of each file.

## Environment

| Variable | Required | Meaning |
|---|---|---|
| `SOTF_SHARED_SECRET` | yes | Your SoTF key, from your profile (one key for all your endpoint bots). |
| `PORT` | no | Local port (default `8787`). |
| `ANTHROPIC_API_KEY` | no | Your LLM key, only if you wire up an LLM. Never sent to SoTF. |

## License

[MIT](LICENSE).
