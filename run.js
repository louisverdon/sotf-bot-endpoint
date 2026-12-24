/**
 * One command to develop against SoTF: start the endpoint AND open a public
 * tunnel, then print the exact HTTPS URL to copy into SoTF. Ctrl+C stops both.
 *
 *   npm run tunnel
 *
 * It drives a tunnel tool already on your PATH — cloudflared (preferred, no
 * account) or ngrok — so it keeps this repo dependency-free. If neither is
 * installed, the local server still runs and you tunnel it yourself.
 *
 * The URL it prints ends in /decide. Paste it into SoTF → Profile → "My endpoint
 * URL" (SoTF keeps only its origin and uses each bot's own /decide path), or into
 * a bot's behavior.endpoint directly.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildServer } from './server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXE = process.platform === 'win32' ? '.exe' : '';

// Load .env (Node >= 20.12) so `npm run tunnel` just works; otherwise rely on the
// environment, like `npm start` does.
if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env');
  } catch {
    /* no .env file — the secret must come from the environment */
  }
}

const PORT = Number(process.env.PORT ?? 8787);
const PATHNAME = '/decide';

/**
 * Resolve a tunnel tool to something we can spawn, or null. Looks, in order, at
 * an explicit path in `envVar`, a binary dropped next to this script (e.g. a
 * portable `cloudflared.exe` in the project folder — handy on Windows with no
 * admin rights), then the command on PATH.
 */
function resolveTool(name, envVar) {
  const fromEnv = process.env[envVar];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const local = path.join(HERE, `${name}${EXE}`);
  if (existsSync(local)) return local;
  const probe = spawnSync(`${name} --version`, { shell: true, stdio: 'ignore' });
  return probe.status === 0 ? name : null;
}

/** Quote a command path for the shell if it has spaces or odd characters. */
function quote(cmd) {
  return /[^\w.\\/:-]/.test(cmd) ? `"${cmd}"` : cmd;
}

/** First public https URL in a chunk of a tunnel tool's output, if any. */
function findUrl(text) {
  const m = text.match(
    /https:\/\/[-a-z0-9.]+\.(?:trycloudflare\.com|ngrok[-a-z0-9.]*\.app|ngrok\.io)[^\s"']*/i,
  );
  return m ? m[0].replace(/\/+$/, '') : null;
}

function printReady(baseUrl) {
  const url = `${baseUrl}${PATHNAME}`;
  const bar = '='.repeat(60);
  console.log(`\n${bar}`);
  console.log(' SoTF endpoint is LIVE and reachable from the cloud.');
  console.log(' Copy this URL into SoTF → Profile → "My endpoint URL":');
  console.log(`\n     ${url}\n`);
  console.log(' (or set it as a bot\'s behavior.endpoint)');
  console.log(' Press Ctrl+C to stop the server and the tunnel.');
  console.log(`${bar}\n`);
}

function printNoTunnel() {
  console.log(
    [
      '',
      '[sotf] No tunnel tool found on PATH (cloudflared or ngrok).',
      `       The server runs locally on http://localhost:${PORT}, but SoTF needs`,
      '       a PUBLIC https URL. Install one of:',
      '         cloudflared  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
      '         ngrok        https://ngrok.com/download',
      '       No admin rights? Drop a portable cloudflared.exe into this project',
      '       folder (or set the CLOUDFLARED env var to its path) and re-run.',
      `       Or start your own tunnel to port ${PORT} and use its https URL + ${PATHNAME}.`,
      '',
    ].join('\n'),
  );
}

function startTunnel() {
  const cloudflared = resolveTool('cloudflared', 'CLOUDFLARED');
  const ngrok = cloudflared ? null : resolveTool('ngrok', 'NGROK');
  if (!cloudflared && !ngrok) {
    printNoTunnel();
    return;
  }

  const [tool, command] = cloudflared
    ? ['cloudflared', `${quote(cloudflared)} tunnel --url http://localhost:${PORT}`]
    : ['ngrok', `${quote(ngrok)} http ${PORT} --log=stdout --log-format=logfmt`];

  console.log(`[sotf] opening a public tunnel with ${tool}…`);
  const child = spawn(command, { shell: true });

  let printed = false;
  const scan = (buf) => {
    if (printed) return;
    const url = findUrl(buf.toString());
    if (url) {
      printed = true;
      printReady(url);
    }
  };
  child.stdout?.on('data', scan);
  child.stderr?.on('data', scan);
  child.on('exit', (code) => {
    if (!printed) {
      console.error(`[sotf] ${tool} exited (code ${code}) before giving a URL — is it set up?`);
    }
  });

  const stop = () => {
    try {
      child.kill();
    } catch {
      /* already gone */
    }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const server = buildServer();
server.on('error', (err) => {
  console.error(`[sotf] could not start the server on port ${PORT}: ${err.message}`);
  process.exit(1);
});
server.listen(PORT, () => {
  console.log(`[sotf] endpoint listening on http://localhost:${PORT}  (POST ${PATHNAME})`);
  if (!process.env.SOTF_SHARED_SECRET) {
    console.warn('[sotf] SOTF_SHARED_SECRET is not set — calls will get HTTP 500. Put it in .env.');
  }
  startTunnel();
});
