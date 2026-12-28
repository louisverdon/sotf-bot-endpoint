/**
 * SoTF — reference BYOE endpoint, serverless variant (Cloudflare Workers / Deno
 * Deploy). Same contract as server.js (the Node variant); pick whichever host
 * you prefer. Both expose Web Crypto and `export default { fetch }`.
 *
 * Set two secrets on your host:
 *   SOTF_SHARED_SECRET : your SoTF key, from your SoTF profile (Profile ->
 *                        Generate my SoTF key). One key for all your endpoint bots.
 *   ANTHROPIC_API_KEY  : your own LLM key (only if you wire up the LLM below).
 *
 * Contract (versioned + additive, see sotf-contract.js):
 *   Request  POST, JSON, signed: { v, bot:{id,name}, tick, context:{weather},
 *            self, vision, history }  (new fields only grow; ignore what you don't use)
 *            header  x-sotf-signature: sha256=<hex HMAC-SHA256 of the raw body>
 *   Response JSON: { actions: [ ...game actions... ] }   (1..64 actions)
 *
 * SoTF re-validates the actions, so only legal actions take effect.
 */

const enc = new TextEncoder();

/** Constant-time compare of two hex strings. */
function safeEqualHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Verify the SoTF HMAC signature so nobody but SoTF can drive your bot. */
async function verifySignature(secret, rawBody, header) {
  if (!header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return safeEqualHex(hex, header.slice('sha256='.length));
}

/**
 * Decide the bot's next program — a static reply: walk straight, one tile north
 * at a time (SoTF loops it, so the bot keeps walking north). Serverless hosts
 * have no local filesystem, so this variant keeps the program inline: edit it
 * here. (The Node `server.js` instead reads `./behavior.json` on every call, so
 * you can change behaviour without editing code.) Replace the body with your own
 * logic — branch on `input.self` / `input.vision` (see the README example), or
 * call your LLM (commented example at the bottom). Keep the reply within the
 * contract in sotf-contract.js or SoTF will ignore it.
 *
 * @param {object} input - the signed request body: { v, bot, tick, context,
 *   self, vision, history }. Unused by this static default.
 */
function decide(input) {
  return {
    actions: [{ type: 'move', direction: 'n', distance: 1 }],
  };
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response('POST /decide only', { status: 405 });
    }
    const secret = env && env.SOTF_SHARED_SECRET;
    if (!secret) {
      return new Response('SOTF_SHARED_SECRET not configured', { status: 500 });
    }

    const rawBody = await request.text();
    const ok = await verifySignature(secret, rawBody, request.headers.get('x-sotf-signature'));
    if (!ok) {
      console.warn(
        '[sotf-bot-endpoint] call REJECTED: bad or missing x-sotf-signature — does your key match your SoTF key?',
      );
      return new Response('bad signature', { status: 401 });
    }

    let input;
    try {
      input = JSON.parse(rawBody);
    } catch {
      console.warn('[sotf-bot-endpoint] call REJECTED: body was not valid JSON → 400');
      return new Response('bad JSON', { status: 400 });
    }

    const decision = decide(input);
    const n = Array.isArray(decision.actions) ? decision.actions.length : 0;
    console.log(
      `[sotf-bot-endpoint] ✓ called by bot ${input?.bot?.id ?? '?'} "${input?.bot?.name ?? '?'}" ` +
        `at tick ${input?.tick ?? '?'} → returning ${n} action(s)`,
    );
    return new Response(JSON.stringify(decision), {
      headers: { 'content-type': 'application/json' },
    });
  },
};

// ---------------------------------------------------------------------------
// Wiring up a real LLM (optional) — your key, your bill, never shared with SoTF.
//
// async function decideWithLLM(input, env) {
//   const res = await fetch('https://api.anthropic.com/v1/messages', {
//     method: 'POST',
//     headers: {
//       'content-type': 'application/json',
//       'x-api-key': env.ANTHROPIC_API_KEY,          // a secret on YOUR host
//       'anthropic-version': '2023-06-01',
//     },
//     body: JSON.stringify({
//       model: 'claude-haiku-5-5',
//       max_tokens: 256,
//       system:
//         'You drive a bot in a grid world. Reply with ONLY JSON of the form ' +
//         '{"actions":[...]}. The main action is move, either ' +
//         '{"type":"move","direction":"n|e|s|w","distance":1-500,"effort":0-17} or ' +
//         '{"type":"move","to":{"x":<int>,"y":<int>}} to walk to a cell you saw (its x,y are in vision).',
//       messages: [{ role: 'user', content: JSON.stringify(input) }],
//     }),
//   });
//   const data = await res.json();
//   return JSON.parse(data.content[0].text); // -> { actions: [...] }
// }
