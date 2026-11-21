#!/usr/bin/env node
/**
 * Smoke test of the built Chromium extension against a fake daemon (no other tabctl package needed):
 *
 *   pnpm --filter @tabctl/extension build && pnpm --filter @tabctl/extension smoke
 *
 * 1. Serves a tiny HTTP fixture and a WebSocket endpoint (/ext) on a random loopback port.
 * 2. Launches Chrome for Testing headless with dist/chrome loaded (env TABCTL_CHROME overrides the binary).
 * 3. Points the extension at the fake daemon by writing its settings through the service worker's
 *    DevTools target (the same trick e2e tests can use), then checks the `hello` frame's InstanceInfo.
 * 4. Drives every group.* and tab.* command plus error paths over the wire and asserts the results.
 * 5. Exercises the page-level families (map, click, fill, eval, screenshot, console, network, ...)
 *    against the fixtures of smoke-fixtures.mjs (see smoke-pages.mjs).
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES } from './smoke-fixtures.mjs';
import { runPageChecks } from './smoke-pages.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = join(root, 'dist', 'chrome');
const verbose = process.argv.includes('--verbose');
const log = (...args) => console.log('[smoke]', ...args);
const debug = (...args) => verbose && console.log('[smoke:debug]', ...args);

function findChrome() {
  if (process.env.TABCTL_CHROME) return process.env.TABCTL_CHROME;
  const base = join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(base)
    ? readdirSync(base)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse()
    : [];
  for (const dir of dirs) {
    const bin = join(base, dir, 'chrome-linux64', 'chrome');
    if (existsSync(bin)) return bin;
  }
  throw new Error('Chrome for Testing not found; set TABCTL_CHROME.');
}

// ---------------------------------------------------------------------------------------------
// Minimal RFC 6455 server side (text frames, ping/close) so the smoke test has no dependencies.
// ---------------------------------------------------------------------------------------------
function acceptWebSocket(req, socket, onText) {
  const key = req.headers['sec-websocket-key'];
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.setNoDelay(true);
  let buffer = Buffer.alloc(0);
  const send = (text, opcode = 0x1) => {
    const payload = Buffer.from(text);
    const len = payload.length;
    const header =
      len < 126
        ? Buffer.from([0x80 | opcode, len])
        : len < 65536
          ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff])
          : Buffer.concat([
              Buffer.from([0x80 | opcode, 127]),
              (() => {
                const b = Buffer.alloc(8);
                b.writeBigUInt64BE(BigInt(len));
                return b;
              })(),
            ]);
    socket.write(Buffer.concat([header, payload]));
  };
  let fragments = [];
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      let len = buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buffer.length < 4) return;
        len = buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buffer.length < 10) return;
        len = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const masked = (buffer[1] & 0x80) !== 0;
      const total = offset + (masked ? 4 : 0) + len;
      if (buffer.length < total) return;
      const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
      const payload = Buffer.from(buffer.subarray(total - len, total));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      buffer = buffer.subarray(total);
      if (opcode === 0x1 || opcode === 0x0) {
        // Large messages arrive fragmented (text frame + continuation frames).
        fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          onText(text);
        }
      } else if (opcode === 0x8) socket.end();
      else if (opcode === 0x9) send(payload, 0xa);
    }
  });
  return {
    send: (frame) => send(JSON.stringify(frame)),
    close: () => socket.destroy(),
    origin: req.headers.origin,
  };
}

// ---------------------------------------------------------------------------------------------
// Fake daemon: HTTP fixture + /ext endpoint with request/response correlation.
// ---------------------------------------------------------------------------------------------
const PAGES = {
  '/a': '<!doctype html><title>Page A</title><h1>A</h1><a href="/b">to b</a>',
  '/b': '<!doctype html><title>Page B</title><h1>B</h1>',
  '/slow': null,
};

function startFakeDaemon() {
  let peer;
  let helloResolve;
  const hello = new Promise((resolve) => {
    helloResolve = resolve;
  });
  const pending = new Map();
  const events = [];
  let seq = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/slow') {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><title>Slow</title>slow');
      }, 400);
      return;
    }
    const fixture = FIXTURES[url.pathname];
    if (fixture) {
      res.writeHead(200, { 'content-type': fixture.type, ...(fixture.headers ?? {}) });
      res.end(fixture.body);
      return;
    }
    const html = PAGES[url.pathname];
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html' });
    res.end(html ?? 'not found');
  });
  server.on('upgrade', (req, socket) => {
    if (!req.url.startsWith('/ext')) return socket.destroy();
    const ws = acceptWebSocket(req, socket, (text) => {
      const frame = JSON.parse(text);
      debug('<-', text.slice(0, 300));
      if (frame.t === 'hello') {
        peer = ws;
        ws.send({ t: 'welcome', v: 1, daemonVersion: 'smoke', instanceId: frame.instance?.instanceId });
        helloResolve({ frame, origin: ws.origin });
      } else if (frame.t === 'res') {
        pending.get(frame.id)?.(frame);
        pending.delete(frame.id);
      } else if (frame.t === 'evt') {
        events.push(frame);
      } else if (frame.t === 'pong') {
        pending.get('pong')?.(frame);
      }
    });
    // The daemon speaks first (pairing challenge; the smoke extension has no token, so it pairs
    // unverified and sends no proof).
    ws.send({ t: 'challenge', v: 1, nonce: randomBytes(32).toString('hex') });
  });
  const call = (method, params = {}, timeoutMs = 15_000) =>
    new Promise((resolve, reject) => {
      const id = `r${++seq}`;
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeoutMs + 2000);
      pending.set(id, (frame) => {
        clearTimeout(timer);
        resolve(frame);
      });
      debug('->', method, JSON.stringify(params));
      peer.send({ t: 'req', id, method, params, timeoutMs });
    });
  const ping = () =>
    new Promise((resolve) => {
      pending.set('pong', resolve);
      peer.send({ t: 'ping', ts: 42 });
    });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ port, hello, call, ping, events, close: () => server.close() });
    });
  });
}

// ---------------------------------------------------------------------------------------------
// DevTools helper: write the extension settings from its own service worker.
// ---------------------------------------------------------------------------------------------
async function cdpEvaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const result = await new Promise((resolve) => {
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === 1) resolve(msg.result);
    };
    ws.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
  });
  ws.close();
  return result;
}

async function waitFor(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// ---------------------------------------------------------------------------------------------
let failures = 0;
function check(name, condition, detail) {
  if (condition) log(`ok   ${name}`);
  else {
    failures++;
    console.error(`[smoke] FAIL ${name}`, detail === undefined ? '' : JSON.stringify(detail, null, 2));
  }
}
const okResult = (frame) => (frame.ok ? frame.result : undefined);

async function main() {
  if (!existsSync(join(extensionDir, 'manifest.json')))
    throw new Error('Build first: pnpm --filter @tabctl/extension build');
  const daemon = await startFakeDaemon();
  const base = `http://127.0.0.1:${daemon.port}`;
  const profile = await mkdtemp(join(tmpdir(), 'tabctl-smoke-'));
  const chrome = spawn(
    findChrome(),
    [
      '--headless=new',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0',
      `--load-extension=${extensionDir}`,
      `--disable-extensions-except=${extensionDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', verbose ? 'inherit' : 'ignore'] },
  );
  const cleanup = async () => {
    chrome.kill('SIGKILL');
    daemon.close();
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  };
  try {
    const started = Date.now();
    const devtoolsPort = await waitFor(
      async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0],
      15_000,
      'DevToolsActivePort',
    );
    const worker = await waitFor(
      async () => {
        const targets = await (await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`)).json();
        // Chrome runs built-in component extensions too; pick ours by manifest name.
        for (const t of targets.filter(
          (t) => t.type === 'service_worker' && t.url.endsWith('/background.js'),
        )) {
          const res = await cdpEvaluate(t.webSocketDebuggerUrl, 'chrome.runtime.getManifest().name');
          if (res?.result?.value === 'tabctl') return t;
        }
        return undefined;
      },
      15_000,
      'extension service worker',
    );
    const extensionId = new URL(worker.url).host;
    log(`chrome up in ${Date.now() - started} ms, extension ${extensionId}`);
    const daemonUrl = `ws://127.0.0.1:${daemon.port}/ext`;
    await cdpEvaluate(
      worker.webSocketDebuggerUrl,
      `chrome.storage.local.get('settings').then((s) => chrome.storage.local.set({ settings: { ...(s.settings ?? {}), daemonUrl: ${JSON.stringify(daemonUrl)}, label: 'smoke' } }))`,
    );
    const { frame: hello, origin } = await Promise.race([
      daemon.hello,
      new Promise((_, reject) => setTimeout(() => reject(new Error('no hello within 10 s')), 10_000)),
    ]);
    log(`hello after ${Date.now() - started} ms`);
    const info = hello.instance ?? {};
    check('hello v1 role=extension', hello.v === 1 && hello.role === 'extension', hello);
    check('Origin is chrome-extension://<id>', origin === `chrome-extension://${extensionId}`, origin);
    check('instanceId is a UUID', /^[0-9a-f-]{36}$/.test(info.instanceId ?? ''), info);
    check('label from settings', info.label === 'smoke', info.label);
    check(
      'browser detected',
      ['Chrome', 'Chromium'].includes(info.browser?.name) && /^\d+\./.test(info.browser?.version ?? ''),
      info.browser,
    );
    check('engine chromium', info.browser?.engine === 'chromium', info.browser);
    check('extensionVersion', info.extensionVersion === '0.1.1', info.extensionVersion);
    for (const cap of [
      'debugger',
      'tabGroups',
      'scripting',
      'downloads',
      'cookies',
      'pageCapture',
      'webNavigation',
    ]) {
      check(`capability ${cap}`, info.capabilities?.includes(cap), info.capabilities);
    }
    const pong = await daemon.ping();
    check('answers ping with pong', pong.ts === 42, pong);

    // --- errors before any group exists
    let r = await daemon.call('tab.info', {});
    check('no group → E_NO_GROUP', r.error?.code === 'E_NO_GROUP', r);
    r = await daemon.call('nope.nothing', {});
    check('unknown method → E_UNKNOWN_METHOD', r.error?.code === 'E_UNKNOWN_METHOD', r);
    r = await daemon.call('tab.zoom', { factor: 'big' });
    check('invalid params → E_INVALID_PARAMS', r.error?.code === 'E_INVALID_PARAMS', r);
    r = await daemon.call('tab.info', { tab: 987654 });
    check('missing tab → E_TAB_NOT_FOUND', r.error?.code === 'E_TAB_NOT_FOUND', r);

    // --- groups and tabs
    r = await daemon.call('tab.open', { url: `${base}/a` });
    const opened = okResult(r);
    check(
      'tab.open auto-creates group and waits for load',
      opened?.status === 'complete' && opened?.title === 'Page A' && opened?.current === true,
      r,
    );
    const groupId = opened?.groupId;
    r = await daemon.call('group.list', { all: true });
    const groups = okResult(r)?.groups ?? [];
    check(
      'group.list shows native agent group',
      groups.length === 1 &&
        groups[0].native === true &&
        groups[0].title === '🤖 Agent' &&
        groups[0].tabs.length === 1,
      r,
    );

    r = await daemon.call('group.create', { title: 'Second', color: 'blue', url: `${base}/b` });
    const second = okResult(r);
    check(
      'group.create',
      second?.title === 'Second' && second?.color === 'blue' && typeof second?.tabId === 'number',
      r,
    );
    r = await daemon.call('tab.open', {
      url: `${base}/b`,
      groupId: second?.groupId,
      wait: 'domcontentloaded',
    });
    check('tab.open in explicit group', okResult(r)?.groupId === second?.groupId, r);
    r = await daemon.call('group.update', { groupId: second?.groupId, title: 'Renamed', collapsed: true });
    check('group.update', okResult(r)?.title === 'Renamed' && okResult(r)?.collapsed === true, r);

    r = await daemon.call('tab.list', {});
    const tabs = okResult(r)?.tabs ?? [];
    check(
      'tab.list lists only controlled tabs',
      tabs.length === 3 && tabs.every((t) => t.groupId !== null),
      r,
    );
    r = await daemon.call('tab.list', { groupId });
    check('tab.list filtered by group', okResult(r)?.tabs.length === 1, r);

    const tabA = opened?.id;
    r = await daemon.call('tab.select', { tab: tabA });
    check('tab.select makes it current', okResult(r)?.current === true, r);
    r = await daemon.call('tab.navigate', { url: `${base}/b` });
    check('tab.navigate waits for load', okResult(r)?.title === 'Page B', r);
    r = await daemon.call('tab.navigate', { url: `${base}/slow`, wait: 'networkidle' });
    check('tab.navigate wait=networkidle', okResult(r)?.title === 'Slow', r);
    r = await daemon.call('tab.back', {});
    check('tab.back', okResult(r)?.title === 'Page B', r);
    r = await daemon.call('tab.forward', {});
    check('tab.forward', okResult(r)?.title === 'Slow', r);
    r = await daemon.call('tab.reload', { hard: true });
    check('tab.reload', okResult(r)?.title === 'Slow', r);
    r = await daemon.call('tab.navigate', { url: `${base}/a#frag` });
    r = await daemon.call('tab.navigate', { url: `${base}/a#other` });
    check('same-document navigation resolves', okResult(r)?.url?.endsWith('#other'), r);
    r = await daemon.call('tab.navigate', { url: 'http://127.0.0.1:1/' });
    check('failed navigation → E_NAVIGATION', r.error?.code === 'E_NAVIGATION', r);
    await daemon.call('tab.navigate', { url: `${base}/a`, wait: 'none' });
    r = await daemon.call('tab.wait', { url: '*/a', state: 'load' });
    check(
      'tab.wait url+state',
      okResult(r)?.title === 'Page A' && typeof okResult(r)?.waitedMs === 'number',
      r,
    );
    r = await daemon.call('tab.wait', { url: '/never-matches/', timeoutMs: 300 });
    check('tab.wait timeout → E_TIMEOUT', r.error?.code === 'E_TIMEOUT', r);
    r = await daemon.call('tab.zoom', { factor: 1.5 });
    check('tab.zoom', okResult(r)?.factor === 1.5, r);
    r = await daemon.call('tab.pin', { pinned: true });
    check('tab.pin refused for native groups (would ungroup)', r.error?.code === 'E_UNSUPPORTED', r);
    r = await daemon.call('tab.pin', { pinned: false });
    check('tab.unpin', okResult(r)?.pinned === false, r);
    r = await daemon.call('tab.mute', {});
    check('tab.mute', okResult(r)?.muted === true, r);
    r = await daemon.call('tab.activate', {});
    check('tab.activate', okResult(r)?.active === true, r);
    r = await daemon.call('tab.duplicate', {});
    const dup = okResult(r);
    check(
      'tab.duplicate joins group and becomes current',
      dup?.groupId === groupId && dup?.current === true && dup?.id !== tabA,
      r,
    );
    r = await daemon.call('tab.close', { tab: dup?.id });
    check('tab.close', okResult(r)?.closed === dup?.id, r);
    r = await daemon.call('tab.info', {});
    check('current tab falls back after close', okResult(r)?.groupId === groupId, r);

    // --- release / adopt / guard
    r = await daemon.call('group.release', { groupId });
    check('group.release', okResult(r)?.released === groupId, r);
    r = await daemon.call('tab.info', { tab: tabA });
    check('released tab → E_TAB_NOT_CONTROLLED', r.error?.code === 'E_TAB_NOT_CONTROLLED', r);
    r = await daemon.call('group.list', { all: true });
    check(
      'released group is an adoption candidate',
      okResult(r)?.uncontrolled?.some((g) => g.groupId === groupId),
      r,
    );
    r = await daemon.call('group.adoptByTitle', { title: '🤖 agent' });
    check(
      'group.adoptByTitle (case-insensitive)',
      okResult(r)?.groupId === groupId && okResult(r)?.tabs.length === 1,
      r,
    );
    r = await daemon.call('group.release', { groupId });
    r = await daemon.call('group.adopt', { groupId });
    check('group.adopt', okResult(r)?.groupId === groupId, r);
    r = await daemon.call('group.close', { groupId: second?.groupId });
    check('group.close', okResult(r)?.tabs === 2, r);
    r = await daemon.call('group.list', {});
    check('closed group is gone', okResult(r)?.groups.length === 1, r);

    const names = new Set(daemon.events.map((e) => e.event));
    for (const name of [
      'group.created',
      'group.released',
      'tab.created',
      'tab.updated',
      'tab.removed',
      'tab.navigated',
    ]) {
      check(`event ${name} emitted`, names.has(name), [...names]);
    }
    check(
      'events carry instanceId',
      daemon.events.every((e) => e.instanceId === info.instanceId),
    );

    await runPageChecks({
      call: daemon.call,
      check,
      log,
      base,
      tmp: profile,
      events: daemon.events,
      setSettings: (patch) =>
        cdpEvaluate(
          worker.webSocketDebuggerUrl,
          `chrome.storage.local.get('settings').then((s) => chrome.storage.local.set({ settings: { ...(s.settings ?? {}), ...${JSON.stringify(patch)} } }))`,
        ),
    });
  } finally {
    await cleanup();
  }
  if (failures > 0) {
    console.error(`[smoke] ${failures} check(s) failed`);
    process.exit(1);
  }
  log('all checks passed');
}

main().catch((error) => {
  console.error('[smoke] error:', error);
  process.exit(1);
});
