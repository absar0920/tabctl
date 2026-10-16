import type { MapElement } from './protocol.js';

/** Pure formatter of `page.map` output: the compact, token-efficient outline of SPEC §6. */

const quote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** `[e3] textbox "Email" type=email value="" required -> https://…` */
export function formatElement(el: MapElement): string {
  let line = `[${el.ref}] ${el.role}`;
  if (el.name) line += ` ${quote(el.name)}`;
  for (const [key, value] of Object.entries(el.attrs)) {
    if (key === 'href' || key === 'src') continue;
    line +=
      value === true
        ? ` ${key}`
        : ` ${key}=${typeof value === 'string' && /[\s"]/.test(value) ? quote(value) : value}`;
  }
  if (el.value !== undefined) line += ` value=${quote(el.value)}`;
  for (const state of el.states) line += ` ${state}`;
  const target = el.attrs.href ?? el.attrs.src;
  if (typeof target === 'string' && target) line += ` -> ${target}`;
  return line;
}

export interface MapHeader {
  title: string;
  url: string;
  viewport: { width: number; height: number };
  scroll: { y: number; height: number };
}

/** `# Title — URL  (viewport 1280x720, scroll 0/1200)` */
export function formatHeader(h: MapHeader): string {
  const title = h.title.trim() || '(untitled)';
  return `# ${title} — ${h.url}  (viewport ${h.viewport.width}x${h.viewport.height}, scroll ${Math.round(h.scroll.y)}/${Math.round(h.scroll.height)})`;
}

/** Whole outline: header, one line per element, and a truncation note. */
export function formatMap(
  header: MapHeader,
  elements: readonly MapElement[],
  truncated: boolean,
  max: number,
): string {
  const lines = [formatHeader(header)];
  for (const el of elements) lines.push(formatElement(el));
  if (elements.length === 0) lines.push('(no visible interactive elements; try --all)');
  if (truncated) lines.push(`… truncated at ${max} elements (use --max, --within or --viewport-only)`);
  return lines.join('\n');
}
