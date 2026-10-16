/**
 * Real-browser checks of the page-level command families (page.*, el.*, input.*, wait.*, js.*,
 * capture.*, console.*, network.*, cookies.*, storage.*, emulate.*, dialog.*, download.*), run by
 * `scripts/smoke.mjs` against the fixtures of `smoke-fixtures.mjs`.
 */
import { rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const refFor = (text, pattern) => new RegExp(`\\[(e\\d+)\\] ${pattern}`).exec(text ?? '')?.[1];

/**
 * @param {{
 *   call: (method: string, params?: object, timeoutMs?: number) => Promise<any>,
 *   check: (name: string, ok: unknown, detail?: unknown) => void,
 *   log: (...args: unknown[]) => void,
 *   base: string,
 *   tmp: string,
 *   setSettings: (patch: object) => Promise<void>,
 *   events: { event: string, data: any }[],
 * }} t
 */
export async function runPageChecks(t) {
  const { call, check, base } = t;
  const ok = async (method, params = {}, timeoutMs) => {
    const r = await call(method, params, timeoutMs);
    if (!r.ok) t.log(`  ${method} → ${r.error?.code}: ${r.error?.message}`);
    return r.ok ? r.result : undefined;
  };
  const evaluate = async (expression) => (await ok('js.eval', { expression }))?.value;

  const opened = await ok('tab.open', { url: `${base}/app`, active: true });
  check('open fixture app', opened?.title === 'Fixture App', opened);
  // Zoom is per host in Chromium and the tab checks zoomed this host to 1.5: reset it.
  await ok('tab.zoom', { factor: 1 });

  // --- page.map ---------------------------------------------------------------------------------
  const map = await ok('page.map');
  const text = map?.text ?? '';
  t.log(`map: ${map?.count} elements\n${text.split('\n').slice(0, 40).join('\n')}`);
  check(
    'map header',
    text.startsWith('# Fixture App — ') && /\(viewport \d+x\d+, scroll 0\/\d+\)/.test(text),
    text.split('\n')[0],
  );
  check('map heading with level', /heading "Fixture App" level=1/.test(text), text);
  check('map textbox via <label for>', /textbox "Email" type=email value="" required/.test(text), text);
  check(
    'map password masked & labelled by wrapping label',
    /textbox "Password" type=password value=""/.test(text),
    text,
  );
  check('map combobox value', /combobox "" value="Red"|combobox value="Red"/.test(text), text);
  check('map checkbox state', /checkbox "I agree" unchecked/.test(text), text);
  check('map link with absolute href', text.includes(`link "Home link" -> ${base}/a`), text);
  check('map shadow DOM button', /button "Shadow Button"/.test(text), text);
  check('map same-origin iframe content', /button "Frame Button"/.test(text), text);
  check('map role=button widget', /button "Custom widget"/.test(text), text);
  check('map skips display:none', !text.includes('Hidden button'), text);
  const json = await ok('page.map', { format: 'json', viewportOnly: true });
  const first = json?.elements?.[0];
  check(
    'map json has role/name/tag/rect/attrs/states',
    first && typeof first.rect?.width === 'number' && first.tag && Array.isArray(first.states) && first.attrs,
    first,
  );
  const again = await ok('page.map');
  check(
    'refs are stable across maps',
    refFor(again?.text, 'button "Sign in"') === refFor(text, 'button "Sign in"'),
  );
  const within = await ok('page.map', { within: 'css=form', max: 3 });
  check(
    'map --within/--max',
    within?.count === 3 && within?.truncated === true && !within.text.includes('Click me'),
    within,
  );
  const all = await ok('page.map', { all: true });
  check(
    'map --all includes text blocks',
    /text "Welcome to the fixture\. Price \$12\.50"|paragraph "Welcome/.test(all?.text),
    all?.text,
  );

  // --- reading ----------------------------------------------------------------------------------
  const pageText = await ok('page.text');
  check(
    'page.text visible text',
    pageText?.text.includes('Welcome to the fixture. Price $12.50') &&
      !pageText.text.includes('Hidden button'),
    pageText,
  );
  const cut = await ok('page.text', { maxChars: 10 });
  check('page.text maxChars', cut?.text.length === 10 && cut.truncated === true, cut);
  const html = await ok('page.html', { locator: '#intro' });
  check('page.html outer', html?.html.startsWith('<p id="intro">'), html);
  const md = (await ok('page.markdown', { locator: 'css=main' }))?.markdown ?? '';
  check('markdown table', md.includes('| Name | Qty |\n| --- | --- |\n| Apple | 3 |'), md);
  check('markdown code fence with language', md.includes('```js\nconst x = 1;\n```'), md);
  check('markdown list + link', md.includes('- One\n- Two [link two]('), md);
  check('markdown bold', md.includes('**fixture**'), md);
  const links = await ok('page.links', { filter: 'two' });
  check('page.links filter', links?.count === 1 && links.links[0].href === `${base}/b`, links);
  const forms = await ok('page.forms');
  const login = forms?.forms.find((f) => f.name === 'login');
  check(
    'page.forms fields with labels and options',
    login?.fields.some((f) => f.label === 'Email' && f.required) &&
      login.fields.some((f) => f.options?.length === 2) &&
      login.method === 'post',
    forms,
  );
  const found = await ok('page.find', { text: '$12.50' });
  check(
    'page.find smallest element',
    found?.matches[0]?.tag === 'p' && /^e\d+$/.test(found.matches[0].ref),
    found,
  );
  const regex = await ok('page.find', { text: '\\$\\d+\\.\\d{2}', regex: true });
  check('page.find regex', regex?.count === 1, regex);
  const query = await ok('page.query', { selector: 'li a', attrs: ['href', 'ref'] });
  check(
    'page.query attrs',
    query?.items[0]?.attrs.href === `${base}/b` && /^e\d+$/.test(query.items[0].attrs.ref),
    query,
  );
  const info = await ok('page.info');
  check(
    'page.info',
    info?.readyState === 'complete' && info.frames.some((f) => f.url.endsWith('/frame')),
    info,
  );
  const a11y = await ok('page.accessibility');
  check('page.accessibility (CDP)', /button "Sign in"/.test(a11y?.text ?? ''), a11y?.text?.slice(0, 500));
  const el = await ok('el.info', { locator: 'role=button[name="sign in"]' });
  check(
    'el.info via role locator',
    el?.tag === 'button' && el.enabled && el.visible && el.attrs.id === 'submit',
    el,
  );

  // --- interaction (CDP trusted input) ----------------------------------------------------------
  const counterRef = refFor(text, 'button "Click me"');
  let r = await ok('el.click', { locator: counterRef });
  check('el.click by ref (cdp)', r?.driver === 'cdp' && (await evaluate('window.clicks')) === 1, r);
  r = await ok('el.click', { locator: 'text=Clicked 1' });
  check('el.click by text', (await evaluate('window.clicks')) === 2, r);
  await ok('el.click', { locator: 'role=button[name="Shadow Button"]' });
  check('click inside shadow DOM', (await evaluate('window.shadowClicked')) === true);
  await ok('el.click', { locator: 'text="Frame Button"' });
  check('click inside same-origin iframe', (await evaluate('window.frameClicked')) === true);
  r = await call('el.click', { locator: '#covered', timeoutMs: 300 });
  check(
    'covered element → E_ELEMENT_NOT_INTERACTABLE naming the overlay',
    r.error?.code === 'E_ELEMENT_NOT_INTERACTABLE' && /div#veil/.test(r.error.message),
    r,
  );
  r = await call('el.click', { locator: '#does-not-exist', timeoutMs: 200 });
  check('missing element → E_ELEMENT_NOT_FOUND', r.error?.code === 'E_ELEMENT_NOT_FOUND', r);
  await ok('el.hover', { locator: '#custom' });
  check('el.hover', (await evaluate('window.hovered')) === true);
  await ok('el.fill', { locator: '#email', value: 'agent@example.com' });
  check(
    'el.fill updates value and fires input',
    (await evaluate('[email.value, window.lastInput]'))?.join() === 'agent@example.com,agent@example.com',
  );
  await ok('el.type', { locator: '#bio', text: 'hello\nworld' });
  check('el.type with newline', (await evaluate('bio.value')) === 'hello\nworld');
  await ok('el.type', { locator: '#bio', text: 'new', clear: true });
  check('el.type --clear', (await evaluate('bio.value')) === 'new');
  r = await ok('el.select', { locator: '#color', values: ['Green'] });
  check('el.select by label', r?.selected?.[0] === 'g' && (await evaluate('color.value')) === 'g', r);
  r = await call('el.select', { locator: '#color', values: ['Blue'] });
  check('el.select unknown option → E_INVALID_PARAMS', r.error?.code === 'E_INVALID_PARAMS', r);
  r = await ok('el.check', { locator: '#agree' });
  check('el.check', r?.changed === true && (await evaluate('agree.checked')) === true, r);
  r = await ok('el.check', { locator: '#agree' });
  check('el.check is idempotent', r?.changed === false, r);
  await ok('el.uncheck', { locator: 'role=checkbox[name="I agree"]' });
  check('el.uncheck', (await evaluate('agree.checked')) === false);
  await ok('input.press', { keys: ['Control+A', 'Backspace'], locator: '#email' });
  check('input.press chords', (await evaluate('email.value')) === '', await evaluate('email.value'));
  await ok('el.fill', { locator: '#email', value: 'agent@example.com' });
  await ok('el.focus', { locator: '#pw' });
  await ok('input.press', { keys: ['a', 'B', 'Enter'] });
  const pressed = await evaluate(
    '[pw.value, window.submitted, document.activeElement.id, window.keys.slice(-3).join()]',
  );
  check('input.press into focused field + Enter submits', pressed?.slice(0, 2).join() === 'aB,true', pressed);
  await ok('el.drag', { from: '#dragsrc', to: '#droptarget' });
  check('el.drag (HTML5)', (await evaluate('droptarget.textContent')) === 'Dropped payload');
  const upload = join(t.tmp, 'upload.txt');
  await writeFile(upload, 'upload me');
  r = await ok('el.upload', { locator: '#file', files: [upload] });
  check(
    'el.upload (CDP DOM.setFileInputFiles)',
    r?.files === 1 && (await evaluate('file.files[0].name')) === 'upload.txt',
    r,
  );
  r = await ok('input.scroll', { to: 'bottom' });
  check('input.scroll to bottom', r?.atBottom === true, r);
  await ok('input.scroll', { to: 'top' });
  await ok('el.scrollIntoView', { locator: '#file' });
  r = await ok('input.mouse', { action: 'click', x: 5, y: 5 });
  check('input.mouse', r?.driver === 'cdp', r);

  // --- scripting fallback (debugger disabled) ---------------------------------------------------
  await t.setSettings({ debugger: 'never' });
  await new Promise((resolve) => setTimeout(resolve, 200));
  r = await ok('el.click', { locator: '#counter' });
  check(
    'el.click synthetic (scripting driver)',
    r?.driver === 'scripting' && (await evaluate('window.clicks')) === 3,
    r,
  );
  r = await ok('js.eval', { expression: 'document.querySelector("h1")' });
  check(
    'js.eval scripting driver describes DOM nodes',
    r?.driver === 'scripting' && r.value === '<h1>' && r.type === 'node',
    r,
  );
  await ok('el.fill', { locator: '#email', value: 'synthetic@x.y' });
  check('el.fill synthetic', (await evaluate('window.lastInput')) === 'synthetic@x.y');
  await ok('el.type', { locator: '#bio', text: 'xy', clear: true });
  check('el.type synthetic', (await evaluate('bio.value')) === 'xy');
  await ok('input.press', { keys: ['Shift+Tab'], locator: '#bio' });
  r = await call('page.accessibility');
  check('CDP-only command refused with debugger=never', r.error?.code === 'E_UNSUPPORTED', r);
  const shotScripting = await ok('capture.screenshot', { format: 'jpeg', quality: 50 });
  check('captureVisibleTab screenshot', shotScripting?.driver === 'scripting' && shotScripting.width > 0, {
    ...shotScripting,
    data: undefined,
  });
  await t.setSettings({ debugger: 'auto' });
  await new Promise((resolve) => setTimeout(resolve, 200));

  // --- waiting ----------------------------------------------------------------------------------
  await ok('tab.reload');
  r = await ok('wait.selector', { locator: '#late' });
  check('wait.selector visible', r?.ok === true && typeof r.waitedMs === 'number', r);
  r = await ok('wait.text', { text: 'loaded later' });
  check('wait.text', r?.ok === true, r);
  r = await ok('wait.selector', { locator: '#hidden', state: 'hidden', timeoutMs: 500 });
  check('wait.selector hidden', r?.ok === true, r);
  r = await call('wait.selector', { locator: '#never', timeoutMs: 300 });
  check('wait.selector timeout → E_TIMEOUT', r.error?.code === 'E_TIMEOUT', r);
  r = await ok('wait.function', { expression: 'document.readyState === "complete" && 42' });
  check('wait.function returns the value', r?.value === 42, r);
  r = await ok('wait.url', { pattern: '*/app' });
  check('wait.url', r?.url === `${base}/app`, r);
  r = await ok('wait.idle', { idleMs: 300 });
  check('wait.idle (CDP)', r?.ok === true, r);

  // --- js ---------------------------------------------------------------------------------------
  r = await ok('js.eval', { expression: 'document.title' });
  check('js.eval string', r?.value === 'Fixture App' && r.type === 'string' && r.driver === 'cdp', r);
  r = await ok('js.eval', {
    expression: '({ n: NaN, big: 10n, el: document.body, list: [1, 2], nested: { d: new Date(0) } })',
  });
  check(
    'js.eval JSON-safe objects',
    r?.value?.n === 'NaN' &&
      r.value.big === '10n' &&
      r.value.el === '<body>' &&
      r.value.nested.d === '1970-01-01T00:00:00.000Z',
    r,
  );
  r = await ok('js.eval', {
    expression: 'new Promise((res) => setTimeout(() => res(args[0] * 2), 10))',
    args: [21],
  });
  check('js.eval awaits promises with args', r?.value === 42, r);
  r = await call('js.eval', { expression: 'missingFn()' });
  check(
    'js.eval exception → E_SCRIPT_ERROR with stack',
    r.error?.code === 'E_SCRIPT_ERROR' && /ReferenceError/.test(r.error.message) && r.error.data?.stack,
    r,
  );
  r = await ok('js.eval', { expression: 'typeof window.clicks', world: 'isolated' });
  check('js.eval isolated world', r?.value === 'undefined', r);
  r = await ok('js.run', {
    code: 'const [a, b] = args; await new Promise(r => setTimeout(r, 5)); return a + b;',
    args: [2, 3],
  });
  check('js.run', r?.value === 5, r);
  r = await ok('js.inject', { code: 'window.__injected = (window.__injected || 0) + 1;', runAt: 'now' });
  check(
    'js.inject runAt=now',
    /^inj-\d+$/.test(r?.id ?? '') && (await evaluate('window.__injected')) === 1,
    r,
  );
  await ok('tab.reload');
  check('js.inject re-applied after navigation', (await evaluate('window.__injected')) === 1);
  r = await ok('js.uninject');
  check('js.uninject', r?.removed === 1, r);
  await ok('tab.reload');
  check('uninjected script no longer runs', (await evaluate('window.__injected')) === null);

  // --- capture ----------------------------------------------------------------------------------
  const shot = await ok('capture.screenshot');
  check('screenshot png', shot?.format === 'png' && shot.width > 0 && shot.data.startsWith('iVBOR'), {
    ...shot,
    data: shot?.data?.slice(0, 10),
  });
  const elShot = await ok('capture.screenshot', { locator: '#submit', format: 'webp' });
  check('element screenshot', elShot?.format === 'webp' && elShot.width > 10 && elShot.width < 200, {
    ...elShot,
    data: undefined,
  });
  const pdf = await ok('capture.pdf', { landscape: true });
  check('capture.pdf', pdf?.bytes > 1000 && pdf.data.startsWith('JVBER'), { bytes: pdf?.bytes });
  const mhtml = await ok('capture.snapshot');
  check(
    'capture.snapshot (MHTML)',
    mhtml?.bytes > 500 && Buffer.from(mhtml.data, 'base64').toString().includes('Fixture App'),
    { bytes: mhtml?.bytes },
  );

  // --- console & network ------------------------------------------------------------------------
  r = await ok('console.start');
  check('console.start (cdp)', r?.capturing === true && r.driver === 'cdp', r);
  await evaluate(
    'console.warn("warned from test", { a: 1 }); setTimeout(() => { throw new Error("boom") }, 0); 1',
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  r = await ok('console.read', { level: 'warn' });
  check(
    'console.read captures warnings and uncaught errors',
    r?.messages.some((m) => m.level === 'warn' && m.text === 'warned from test {a: 1}') &&
      r.messages.some((m) => m.level === 'error' && /boom/.test(m.text)),
    r,
  );
  check(
    'console.message events',
    t.events.some((e) => e.event === 'console.message'),
  );
  r = await ok('console.read', { clear: true });
  r = await ok('console.read');
  check('console.read clear', r?.messages.length === 0, r);
  await ok('console.stop');

  r = await ok('network.start', { captureBodies: true });
  check('network.start (cdp)', r?.driver === 'cdp', r);
  await evaluate('fetch("/data.json").then((r) => r.json())');
  await evaluate('fetch("/missing-resource").then((r) => r.status)');
  await new Promise((resolve) => setTimeout(resolve, 300));
  r = await ok('network.read', { filter: 'data.json' });
  const entry = r?.requests?.[0];
  check(
    'network.read entry',
    entry?.status === 200 &&
      entry.method === 'GET' &&
      entry.type === 'fetch' &&
      entry.mimeType === 'application/json',
    r,
  );
  r = await ok('network.read', { failed: true });
  check('network.read failed filter', r?.requests.length >= 1 && r.requests.every((q) => q.failed), r);
  const har = await ok('network.har');
  const harEntry = har?.har.log.entries.find((e) => e.request.url.endsWith('/data.json'));
  check(
    'network.har with bodies',
    har?.har.log.version === '1.2' && harEntry?.response.content.text === '{"ok":true}',
    harEntry,
  );
  r = await ok('network.block', { patterns: ['*blocked.js*'] });
  check('network.block', r?.blocked?.includes('*blocked.js*'), r);
  r = await ok('js.eval', { expression: 'fetch("/blocked.js").then(() => "loaded", () => "blocked")' });
  check('blocked request fails', r?.value === 'blocked', r);
  r = await ok('network.unblock');
  check('network.unblock', r?.blocked?.length === 0, r);
  r = await ok('js.eval', { expression: 'fetch("/blocked.js").then(() => "loaded", () => "blocked")' });
  check('unblocked request loads', r?.value === 'loaded', r);
  check(
    'network.request events',
    t.events.some((e) => e.event === 'network.request'),
  );
  await ok('network.stop');

  // --- cookies & storage ------------------------------------------------------------------------
  r = await ok('cookies.set', { name: 'smoke', value: 'yes' });
  check('cookies.set', r?.cookie?.name === 'smoke', r);
  r = await ok('cookies.get', { name: 'smoke' });
  check(
    'cookies.get',
    r?.cookies?.[0]?.value === 'yes' && (await evaluate('document.cookie')).includes('smoke=yes'),
    r,
  );
  r = await call('cookies.get', { url: 'https://not-controlled.example' });
  check('cookies scoped to controlled tabs → E_PERMISSION', r.error?.code === 'E_PERMISSION', r);
  r = await ok('cookies.clear');
  check('cookies.clear', r?.removed >= 1 && !(await evaluate('document.cookie')).includes('smoke='), r);
  await ok('storage.set', { key: 'k', value: 'v' });
  r = await ok('storage.get');
  check('storage.get/set', r?.entries?.k === 'v' && r.origin === base, r);
  r = await ok('storage.clear', { key: 'k' });
  check('storage.clear', r?.removed === 1 && (await evaluate('localStorage.getItem("k")')) === null, r);

  // --- emulation --------------------------------------------------------------------------------
  r = await ok('emulate.viewport', { width: 400, height: 700, deviceScaleFactor: 2 });
  const metrics = await evaluate('[innerWidth, innerHeight, devicePixelRatio].join()');
  check('emulate.viewport', metrics === '400,700,2', { r, metrics });
  await ok('emulate.media', { colorScheme: 'dark' });
  check('emulate.media', (await evaluate('matchMedia("(prefers-color-scheme: dark)").matches')) === true);
  await ok('emulate.timezone', { timezoneId: 'Asia/Tokyo' });
  check(
    'emulate.timezone',
    (await evaluate('Intl.DateTimeFormat().resolvedOptions().timeZone')) === 'Asia/Tokyo',
  );
  r = await call('emulate.timezone', { timezoneId: 'Mars/Base' });
  check('invalid timezone → E_INVALID_PARAMS', r.error?.code === 'E_INVALID_PARAMS', r);
  await ok('emulate.device', { name: 'iPhone 15' });
  // Mobile emulation without a meta viewport lays out at 980 px; the screen is the device's.
  const device = await evaluate('[navigator.userAgent, screen.width, navigator.maxTouchPoints]');
  check('emulate.device', device?.[0].includes('iPhone') && device[1] === 393 && device[2] > 0, device);
  await ok('emulate.geolocation', { latitude: 48.85, longitude: 2.29 });
  await ok('emulate.offline', { offline: true });
  check('emulate.offline', (await evaluate('navigator.onLine')) === false);
  await ok('emulate.reset');
  check(
    'emulate.reset',
    (await evaluate('navigator.onLine')) === true &&
      !(await evaluate('navigator.userAgent')).includes('iPhone') &&
      (await evaluate('screen.width')) !== 393,
  );

  // --- dialogs ----------------------------------------------------------------------------------
  r = await ok('dialog.policy', { action: 'accept', promptText: 'typed' });
  check('dialog.policy', r?.action === 'accept', r);
  r = await ok('js.eval', { expression: '[confirm("Sure?"), prompt("Name?", "x")]' });
  check('dialogs auto-accepted (cdp)', r?.value?.join() === 'true,typed', r);
  r = await ok('dialog.list');
  check(
    'dialog.list',
    r?.dialogs.length === 2 && r.dialogs[0].type === 'confirm' && r.dialogs[0].handled === 'accepted',
    r,
  );
  await ok('dialog.policy', { action: 'dismiss' });
  r = await ok('js.eval', { expression: 'confirm("again?")' });
  check('dialog dismissed', r?.value === false, r);
  await ok('dialog.policy', { action: 'none' });
  check(
    'dialog.opened events',
    t.events.some((e) => e.event === 'dialog.opened'),
  );

  // --- downloads --------------------------------------------------------------------------------
  const downloadName = `tabctl-smoke-${process.pid}.txt`;
  r = await ok('download.url', { url: `${base}/download.txt`, filename: downloadName, wait: true }, 20_000);
  check('download.url --wait', r?.state === 'complete' && r.filename.endsWith(downloadName), r);
  if (r?.filename) await rm(r.filename, { force: true });
  else await rm(join(homedir(), 'Downloads', downloadName), { force: true });
  r = await ok('download.list');
  check(
    'download.list',
    r?.downloads.some((d) => d.url.endsWith('/download.txt')),
    r,
  );
  check(
    'download events',
    t.events.some((e) => e.event === 'download.changed'),
  );

  // --- refs invalidate on navigation ------------------------------------------------------------
  const staleRef = refFor((await ok('page.map'))?.text, 'button "Sign in"');
  await ok('tab.reload');
  r = await call('el.click', { locator: staleRef });
  check(
    'stale ref → E_REF_NOT_FOUND with hint',
    r.error?.code === 'E_REF_NOT_FOUND' && /map/.test(r.error.hint ?? ''),
    r,
  );

  // --- performance ------------------------------------------------------------------------------
  await ok('tab.navigate', { url: `${base}/big` });
  const timings = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    const big = await ok('page.map', { max: 10_000 });
    timings.push(performance.now() - started);
    if (i === 0) check('map big page', big?.count === 3750, big?.count);
  }
  timings.sort((a, b) => a - b);
  const median = timings[2];
  t.log(
    `page.map on ~6 250-node page: median ${median.toFixed(1)} ms (round trip incl. JSON), runs ${timings.map((x) => x.toFixed(0)).join('/')}`,
  );
  check('page.map 5 000+ nodes under 150 ms (SPEC §9)', median < 150, timings);

  const long = await ok('tab.navigate', { url: `${base}/long` });
  check('navigate to long page', long?.title === 'Long');
  const full = await ok('capture.screenshot', { fullPage: true });
  check('full-page screenshot height', full?.height >= 3000, { width: full?.width, height: full?.height });
}
