import { type Column, cellText, renderTable, truncate } from './table.js';

/** Human-readable rendering of command results (TTY default). Unknown shapes fall back to a generic view. */

type Obj = Record<string, unknown>;
type Formatter = (result: Obj, width: number) => string;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const pretty = (v: unknown): string => JSON.stringify(v, null, 2) ?? 'undefined';

const duration = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
};

const bytes = (n: unknown): string => {
  if (typeof n !== 'number' || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

const withTruncation = (text: string, r: Obj): string => {
  if (r.truncated !== true) return text;
  if (typeof r.nextOffset === 'number' && typeof r.length === 'number') {
    const offset = typeof r.offset === 'number' ? r.offset : 0;
    return `${text}\n[characters ${offset}-${offset + text.length} of ${r.length}; more with --offset ${r.nextOffset}]`;
  }
  return `${text}\n[truncated at ${str(r.length) || 'max'} chars]`;
};

/** Table rendering of a list result, with a note when `limit` cut it (`count` counts everything). */
const withListNote = (table: string, shown: number, r: Obj): string =>
  r.truncated === true && typeof r.count === 'number'
    ? `${table}\n[showing ${shown} of ${r.count}; more with --limit]`
    : table;

const shown = (o: Obj): string => (o.visible === false ? 'hidden' : 'yes');

const browserName = (i: Obj): string => {
  const b = isObj(i.browser) ? i.browser : {};
  return `${str(b.name)} ${str(b.version)}`.trim();
};

const instanceColumns: Column<Obj>[] = [
  { header: '', get: (i) => (i.default === true ? '*' : '') },
  { header: 'ID', get: (i) => i.instanceId },
  { header: 'LABEL', get: (i) => i.label, max: 24 },
  { header: 'BROWSER', get: browserName, max: 28 },
  { header: 'PROFILE', get: (i) => i.profile, max: 20 },
  { header: 'CAPABILITIES', get: (i) => (Array.isArray(i.capabilities) ? i.capabilities.join(',') : '') },
];

const tabColumns: Column<Obj>[] = [
  { header: '', get: (t) => (t.current === true ? '*' : '') },
  { header: 'TAB', get: (t) => t.id, align: 'right' },
  { header: 'GROUP', get: (t) => t.groupId, align: 'right' },
  { header: 'STATUS', get: (t) => t.status },
  { header: 'TITLE', get: (t) => t.title, max: 40 },
  { header: 'URL', get: (t) => t.url },
];

const tabLine = (t: Obj): string =>
  `tab ${str(t.id)}${t.current === true ? ' (current)' : ''}  ${str(t.status)}  ${truncate(cellText(t.title), 60)}\n${str(t.url)}`;

const value: Formatter = (r) => {
  const v = r.value;
  return typeof v === 'string' ? v : pretty(v);
};

const ok: Formatter = (r) => {
  const parts = ['ok'];
  if (r.locator !== undefined && r.locator !== null) parts.push(str(r.locator));
  if (r.driver !== undefined) parts.push(`(${str(r.driver)})`);
  const line = parts.join(' ');
  return typeof r.warning === 'string' ? `${line}\nwarning: ${r.warning}` : line;
};

const FORMATTERS: Record<string, Formatter> = {
  'daemon.status': (r, width) => {
    const instances = arr(r.instances);
    const head = `tabctld ${str(r.version)}  pid ${str(r.pid)}  ws://${str(r.host)}:${str(r.port)}  up ${duration(Number(r.uptimeMs) || 0)}`;
    if (instances.length === 0)
      return `${head}\nNo browser connected. Run \`tabctl launch\` or load the extension (\`tabctl extension path\`).`;
    const pinned = r.defaultInstance === undefined ? '' : `\nDefault browser: ${str(r.defaultInstance)}`;
    return `${head}${pinned}\n\n${renderTable(instances, instanceColumns.slice(1), width)}`;
  },
  'browser.list': (r, width) =>
    arr(r.instances).length === 0
      ? 'No browser connected. Run `tabctl launch` or load the extension (`tabctl extension path`).'
      : renderTable(arr(r.instances), instanceColumns, width),
  'browser.use': (r) =>
    r.default === null ? 'Default browser cleared (auto).' : `Default browser: ${str(r.default)}`,
  'group.list': (r, width) => {
    const groups = arr(r.groups);
    const out: string[] = [];
    if (groups.length === 0)
      out.push('No agent group. Create one with `tabctl group create` or `tabctl open <url>`.');
    for (const g of groups) {
      out.push(
        `group ${str(g.groupId)}  "${str(g.title)}"  ${str(g.color)}  window ${str(g.windowId)}${g.native === false ? '  (virtual)' : ''}`,
      );
      const tabs = arr(g.tabs);
      out.push(tabs.length === 0 ? '  (no tabs)' : renderTable(tabs, tabColumns, width).replace(/^/gm, '  '));
    }
    const other = arr(r.uncontrolled);
    if (other.length > 0) {
      out.push('', 'Other tab groups (adopt with `tabctl group adopt <id>`):');
      for (const g of other) out.push(`  group ${str(g.groupId)}  "${str(g.title)}"  ${str(g.color)}`);
    }
    return out.join('\n');
  },
  'tab.list': (r, width) =>
    arr(r.tabs).length === 0 ? 'No controlled tabs.' : renderTable(arr(r.tabs), tabColumns, width),
  'tab.open': tabLine,
  'tab.select': tabLine,
  'tab.activate': tabLine,
  'tab.info': tabLine,
  'tab.duplicate': tabLine,
  'tab.pin': tabLine,
  'tab.mute': tabLine,
  'page.map': (r, width) => {
    // The outline ends with its own "… truncated at <max> elements" line when `max` cut it.
    if (typeof r.text === 'string') return r.text;
    return renderTable(
      arr(r.elements),
      [
        { header: 'REF', get: (e) => e.ref },
        { header: 'ROLE', get: (e) => e.role },
        { header: 'NAME', get: (e) => e.name },
      ],
      width,
    );
  },
  'page.text': (r) => withTruncation(str(r.text), r),
  'page.html': (r) => withTruncation(str(r.html), r),
  'page.markdown': (r) => withTruncation(str(r.markdown), r),
  'page.accessibility': (r) => (typeof r.text === 'string' ? r.text : pretty(r.tree)),
  'page.links': (r, width) =>
    withListNote(
      renderTable(
        arr(r.links),
        [
          { header: 'REF', get: (l) => l.ref },
          { header: 'VISIBLE', get: shown },
          { header: 'TEXT', get: (l) => l.text, max: 40 },
          { header: 'HREF', get: (l) => l.href },
        ],
        width,
      ),
      arr(r.links).length,
      r,
    ),
  'page.find': (r, width) =>
    arr(r.matches).length === 0
      ? 'No matches.'
      : withListNote(
          renderTable(
            arr(r.matches),
            [
              { header: 'REF', get: (m) => m.ref },
              { header: 'VISIBLE', get: shown },
              { header: 'ROLE', get: (m) => m.role },
              { header: 'NAME', get: (m) => m.name, max: 40 },
              { header: 'TEXT', get: (m) => m.text },
            ],
            width,
          ),
          arr(r.matches).length,
          r,
        ),
  'page.query': (r, width) =>
    renderTable(
      arr(r.items),
      [
        { header: 'TEXT', get: (i) => i.text, max: 60 },
        { header: 'ATTRS', get: (i) => (isObj(i.attrs) && Object.keys(i.attrs).length > 0 ? i.attrs : '') },
      ],
      width,
    ),
  'page.forms': (r, width) => {
    const forms = arr(r.forms);
    if (forms.length === 0) return 'No forms.';
    return forms
      .map((f) => {
        const head = `form ${str(f.ref)}${f.name ? ` "${str(f.name)}"` : ''}${f.method ? ` ${str(f.method).toUpperCase()}` : ''}${f.action ? ` ${str(f.action)}` : ''}`;
        const fields = renderTable(
          arr(f.fields),
          [
            { header: 'REF', get: (x) => x.ref },
            { header: 'TYPE', get: (x) => x.type ?? x.tag },
            { header: 'NAME', get: (x) => x.name, max: 24 },
            { header: 'LABEL', get: (x) => x.label, max: 30 },
            { header: 'REQ', get: (x) => (x.required === true ? 'yes' : '') },
            { header: 'VALUE', get: (x) => x.value },
          ],
          width - 2,
        );
        return `${head}\n${fields.replace(/^/gm, '  ')}`;
      })
      .join('\n\n');
  },
  'js.eval': value,
  'js.run': value,
  'script.exec': value,
  'wait.function': value,
  'el.click': ok,
  'el.dblclick': ok,
  'el.hover': ok,
  'el.type': ok,
  'el.fill': ok,
  'el.clear': ok,
  'el.check': ok,
  'el.uncheck': ok,
  'el.focus': ok,
  'el.scrollIntoView': ok,
  'script.list': (r, width) =>
    arr(r.scripts).length === 0
      ? 'No saved scripts. Save one with `tabctl script save <name> <code>`.'
      : renderTable(
          arr(r.scripts),
          [
            { header: 'NAME', get: (s) => s.name },
            { header: 'SIZE', get: (s) => bytes(s.bytes), align: 'right' },
            { header: 'UPDATED', get: (s) => s.updatedAt },
            { header: 'DESCRIPTION', get: (s) => s.description },
          ],
          width,
        ),
  'script.get': (r) => str(r.code),
  'console.read': (r) => {
    const lines = arr(r.messages).map(
      (m) =>
        `[${str(m.level)}] ${str(m.text)}${m.url ? `  (${str(m.url)}${m.line === undefined ? '' : `:${str(m.line)}`})` : ''}`,
    );
    if (Number(r.dropped) > 0) lines.push(`(${str(r.dropped)} older messages dropped)`);
    return lines.length === 0 ? 'No console messages.' : lines.join('\n');
  },
  'network.read': (r, width) =>
    arr(r.requests).length === 0
      ? 'No requests recorded. Start recording with `tabctl network start`.'
      : renderTable(
          arr(r.requests),
          [
            { header: 'METHOD', get: (q) => q.method },
            {
              header: 'STATUS',
              get: (q) => (q.failed === true && !q.status ? 'ERR' : q.status),
              align: 'right',
            },
            { header: 'TYPE', get: (q) => q.type, max: 10 },
            {
              header: 'TIME',
              get: (q) => (typeof q.durationMs === 'number' ? `${Math.round(q.durationMs)}ms` : ''),
              align: 'right',
            },
            { header: 'SIZE', get: (q) => bytes(q.size), align: 'right' },
            { header: 'URL', get: (q) => q.url },
          ],
          width,
        ),
  'cookies.get': (r, width) =>
    arr(r.cookies).length === 0
      ? 'No cookies.'
      : renderTable(
          arr(r.cookies),
          [
            { header: 'NAME', get: (c) => c.name, max: 30 },
            { header: 'DOMAIN', get: (c) => c.domain, max: 30 },
            { header: 'PATH', get: (c) => c.path, max: 20 },
            {
              header: 'FLAGS',
              get: (c) =>
                [c.secure === true ? 'secure' : '', c.httpOnly === true ? 'httpOnly' : '']
                  .filter(Boolean)
                  .join(','),
            },
            { header: 'VALUE', get: (c) => c.value },
          ],
          width,
        ),
  'download.list': (r, width) =>
    arr(r.downloads).length === 0
      ? 'No downloads.'
      : renderTable(
          arr(r.downloads),
          [
            { header: 'ID', get: (d) => d.id, align: 'right' },
            { header: 'STATE', get: (d) => d.state },
            { header: 'SIZE', get: (d) => bytes(d.totalBytes ?? d.bytesReceived), align: 'right' },
            { header: 'FILE', get: (d) => d.filename, max: 40 },
            { header: 'URL', get: (d) => d.url },
          ],
          width,
        ),
  'network.body': (r) =>
    r.base64 === true
      ? `${str(r.mimeType)} body: ${str(r.length)} characters of base64 (print it with --raw)`
      : withTruncation(str(r.text), r),
  'download.wait': (r) =>
    [
      `download ${str(r.id)}  ${str(r.state)}  ${bytes(r.bytesReceived)}`.trimEnd(),
      str(r.filename),
      ...(r.error ? [`error: ${str(r.error)}`] : []),
    ]
      .filter(Boolean)
      .join('\n'),
  'dialog.list': (r, width) =>
    arr(r.dialogs).length === 0
      ? 'No dialogs seen.'
      : renderTable(
          arr(r.dialogs),
          [
            { header: 'TYPE', get: (d) => d.type },
            { header: 'HANDLED', get: (d) => d.handled },
            { header: 'MESSAGE', get: (d) => d.message },
          ],
          width,
        ),
  batch: (r) => {
    const lines = arr(r.results).map((s, i) => {
      if (s.ok === true) {
        const brief = truncate(cellText(s.result), 100);
        return `✓ ${i + 1} ${str(s.method)}  ${brief}`;
      }
      const e = isObj(s.error) ? s.error : {};
      return `✗ ${i + 1} ${str(s.method)}  ${str(e.code)}: ${str(e.message)}${e.hint ? `\n    hint: ${str(e.hint)}` : ''}`;
    });
    lines.push(`${str(r.completed)} step(s) run, ${str(r.failed)} failed`);
    return lines.join('\n');
  },
  'capture.screenshot': (r) =>
    typeof r.path === 'string'
      ? `${r.path}  (${[r.width && r.height ? `${str(r.width)}x${str(r.height)}` : '', bytes(r.bytes)].filter(Boolean).join(', ')})`
      : str(r.data),
  'capture.pdf': (r) => (typeof r.path === 'string' ? `${r.path}  (${bytes(r.bytes)})` : str(r.data)),
  'capture.snapshot': (r) => (typeof r.path === 'string' ? `${r.path}  (${bytes(r.bytes)})` : str(r.data)),
  'network.har': (r) =>
    typeof r.path === 'string' ? `${r.path}  (${str(r.entries)} entries)` : pretty(r.har),
};

/** Generic view: `key: value` lines; arrays of objects become indented tables. */
export function formatGeneric(result: unknown, width = 120): string {
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) {
    const rows = arr(result);
    if (rows.length === result.length && rows.length > 0) return objectTable(rows, width);
    return pretty(result);
  }
  if (!isObj(result)) return pretty(result);
  const keys = Object.keys(result);
  if (keys.length === 0) return 'ok';
  const pad = Math.min(24, Math.max(...keys.map((k) => k.length)));
  const lines: string[] = [];
  for (const key of keys) {
    const v = result[key];
    if (Array.isArray(v) && v.length > 0 && arr(v).length === v.length) {
      lines.push(`${key}:`, objectTable(arr(v), width - 2).replace(/^/gm, '  '));
    } else {
      lines.push(`${`${key}:`.padEnd(pad + 1)} ${cellText(v)}`);
    }
  }
  return lines.join('\n');
}

function objectTable(rows: readonly Obj[], width: number): string {
  const keys: string[] = [];
  for (const row of rows) {
    for (const k of Object.keys(row)) {
      const v = row[k];
      if (!keys.includes(k) && (v === null || typeof v !== 'object')) keys.push(k);
    }
  }
  const columns = keys.slice(0, 7).map((k) => ({ header: k.toUpperCase(), get: (r: Obj) => r[k], max: 50 }));
  return columns.length === 0 ? pretty(rows) : renderTable(rows, columns, width);
}

/** Human text for a wire command result. */
export function formatHuman(method: string | undefined, result: unknown, width = 120): string {
  const f = method === undefined ? undefined : FORMATTERS[method];
  if (f && isObj(result)) return f(result, width);
  if (method === 'schema' || method === 'tools') return pretty(result);
  return formatGeneric(result, width);
}

const RAW_FIELDS = ['text', 'markdown', 'html', 'code', 'value', 'path', 'data'] as const;

/**
 * `--raw`: the bare value: text content, script value, written file path, or (for list results) the
 * array itself. Strings print without quotes; everything else as compact JSON.
 */
export function rawValue(result: unknown): string {
  let v: unknown = result;
  if (isObj(result)) {
    const field = RAW_FIELDS.find((f) => f in result);
    if (field !== undefined) v = result[field];
    else {
      const arrays = Object.keys(result).filter((k) => Array.isArray(result[k]));
      if (arrays.length === 1) v = result[arrays[0] as string];
    }
  }
  if (typeof v === 'string') return v;
  return JSON.stringify(v) ?? 'undefined';
}
