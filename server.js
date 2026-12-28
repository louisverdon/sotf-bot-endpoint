/**
 * SoTF — reference "Bring Your Own Endpoint" (BYOE) server for an AI-driven bot.
 *
 * Clone this, run it on your PC (`npm install && npm start`), expose it over a
 * public HTTPS URL (see README — a tunnel such as ngrok), and register that URL
 * as your bot's endpoint in SoTF. In a running NON-DETERMINISTIC world, the SoTF
 * runner periodically (~1 min) sends your bot its context, HMAC-signed, and you
 * reply with a *program* of game actions. SoTF stores only your endpoint URL and
 * a shared secret — never your LLM key, which stays a secret on YOUR host.
 *
 * Contract (versioned + additive, see sotf-contract.js):
 *   Request  POST, JSON, signed: { v, bot:{id,name}, tick, context:{weather},
 *            self, vision, history }  (new fields only grow; ignore what you don't use)
 *            header  x-sotf-signature: sha256=<hex HMAC-SHA256 of the raw body>
 *   Response JSON: { actions: [ ...game actions... ] }   (1..64 actions)
 *
 * The returned actions are re-validated by SoTF against its bot schema, so only
 * legal actions ever take effect — a bad answer is ignored (the bot holds).
 *
 * Env:
 *   SOTF_SHARED_SECRET : your SoTF key, from your SoTF profile (Profile ->
 *                        Generate my SoTF key). One key for all your endpoint
 *                        bots. Required.
 *   PORT               : local port to listen on (default 8787).
 *   ANTHROPIC_API_KEY  : your own LLM key — only if you wire up an LLM (see README).
 */

import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { extractActions } from './sotf-contract.js';

const DEFAULT_PORT = 8787;
const MAX_BODY_BYTES = 64 * 1024; // the real request is tiny; reject anything large

/** The editable behaviour program, read fresh on every call. */
const BEHAVIOR_FILE = new URL('./behavior.json', import.meta.url);

/** Used only when behavior.json is missing/unreadable, so a bot still gets a legal reply. */
const DEFAULT_BEHAVIOR = { actions: [{ type: 'move', direction: 'n', distance: 1 }] };

/**
 * Decide the bot's next program. It reads `./behavior.json` on EVERY call and
 * returns it as-is, so you change your bot's behaviour by editing that file — no
 * code change, no restart; the next decision (~1/min) picks it up. SoTF loops the
 * returned program (one `move` = keep walking). If the file can't be read a safe
 * default is used; if it parses but isn't a valid program it is still sent (SoTF
 * ignores it and your bot holds) and a warning is logged. Wire in your own logic —
 * a rule or an LLM — by replacing this body. Keep the reply within the contract
 * (sotf-contract.js).
 *
 * @param {object} input - the signed request body SoTF sent: { v, bot, tick,
 *   context, self, vision, history } (see sotf-contract.js / README). Unused by
 *   the behaviour-driven default; branch on `input.self` / `input.vision` to react.
 * @returns {{ actions: object[] }}
 */
export function decide(input) {
  let program;
  try {
    program = JSON.parse(readFileSync(BEHAVIOR_FILE, 'utf8'));
  } catch (err) {
    console.warn(
      `[sotf-bot-endpoint] could not read behavior.json (${err.message}); using the default program.`,
    );
    return DEFAULT_BEHAVIOR;
  }
  if (!extractActions(program)) {
    console.warn(
      '[sotf-bot-endpoint] behavior.json is not a valid program — SoTF will ignore it and your bot will hold. See sotf-contract.js.',
    );
  }
  return program;
}

/** Constant-time verify of the SoTF HMAC signature over the raw request body. */
export function verifySignature(secret, rawBody, header) {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const got = header.slice('sha256='.length);
  if (got.length !== expected.length) return false;
  // Equal-length hex strings → compare their bytes in constant time.
  return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(got, 'utf8'));
}

/** Build the HTTP server. The shared secret is read per request from the env. */
export function buildServer() {
  return http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('SoTF bot endpoint. POST /decide with an x-sotf-signature header.');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'text/plain' });
      res.end('POST /decide only');
      return;
    }

    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        res.writeHead(413, { 'content-type': 'text/plain' });
        res.end('request too large');
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return;
      const secret = process.env.SOTF_SHARED_SECRET;
      if (!secret) {
        console.warn('[sotf-bot-endpoint] call received but SOTF_SHARED_SECRET is not set → 500');
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('SOTF_SHARED_SECRET not configured');
        return;
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      if (!verifySignature(secret, rawBody, req.headers['x-sotf-signature'])) {
        console.warn(
          '[sotf-bot-endpoint] call REJECTED: bad or missing x-sotf-signature — does your .env key match your SoTF key?',
        );
        res.writeHead(401, { 'content-type': 'text/plain' });
        res.end('bad signature');
        return;
      }
      let input;
      try {
        input = JSON.parse(rawBody);
      } catch {
        console.warn('[sotf-bot-endpoint] call REJECTED: body was not valid JSON → 400');
        res.writeHead(400, { 'content-type': 'text/plain' });
        res.end('bad JSON');
        return;
      }
      const decision = decide(input);
      const out = JSON.stringify(decision);
      const n = Array.isArray(decision.actions) ? decision.actions.length : 0;
      console.log(
        `[sotf-bot-endpoint] ✓ called by bot ${input?.bot?.id ?? '?'} "${input?.bot?.name ?? '?'}" ` +
          `at tick ${input?.tick ?? '?'} → returning ${n} action(s)`,
      );
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(out),
      });
      res.end(out);
    });
  });
}

// Listen only when run directly (not when imported by the test).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  if (!process.env.SOTF_SHARED_SECRET) {
    console.warn('[sotf-bot-endpoint] SOTF_SHARED_SECRET is not set — every call will get 500.');
  }
  buildServer().listen(port, () => {
    console.log(`[sotf-bot-endpoint] listening on http://localhost:${port}  (POST /decide)`);
  });
}
