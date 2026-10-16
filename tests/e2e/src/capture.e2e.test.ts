import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cliFor, fixtureUrl } from './harness/context.js';
import { type CreatedGroup, closeGroup, createGroup } from './harness/fixtures.js';
import { imageInfo } from './harness/images.js';

const ctx = inject('e2e');
const cli = cliFor(ctx);
const url = (path: string) => fixtureUrl(ctx, path);

interface Written {
  path: string;
  bytes: number;
  format?: string;
  width?: number;
  height?: number;
}

let group: CreatedGroup;
let tab: string;
let out: string;
let viewport: { width: number; height: number };
beforeAll(async () => {
  group = await createGroup(cli, 'E2E Capture', url('/long.html'));
  tab = String(group.tabId);
  out = await mkdtemp(join(tmpdir(), 'tabctl-e2e-capture-'));
  const { value } = await cli.ok<{ value: [number, number] }>([
    'eval',
    '[innerWidth, innerHeight]',
    '--tab',
    tab,
  ]);
  viewport = { width: value[0], height: value[1] };
});
afterAll(async () => {
  await closeGroup(cli, group?.groupId);
  if (out) await rm(out, { recursive: true, force: true });
});

const t = (...args: string[]) => [...args, '--tab', tab];
const file = (name: string) => join(out, name);

/** Runs a capture command that writes `name` and checks the file matches what the CLI reported. */
async function capture(name: string, ...args: string[]): Promise<{ result: Written; bytes: Buffer }> {
  const result = await cli.ok<Written>(t(...args, file(name)));
  expect(result.path).toBe(file(name));
  const bytes = await readFile(result.path);
  expect(bytes.length).toBe(result.bytes);
  return { result, bytes };
}

describe('capture.screenshot', () => {
  it('viewport PNG matches the viewport size', async () => {
    const { result, bytes } = await capture('viewport.png', 'screenshot');
    const info = imageInfo(bytes);
    expect(info).toEqual({ format: 'png', width: viewport.width, height: viewport.height });
    expect(result).toMatchObject({ format: 'png', width: info.width, height: info.height });
  });

  it('fullPage PNG is taller than the viewport (whole document)', async () => {
    const { value: doc } = await cli.ok<{ value: [number, number] }>(
      t('eval', '[document.documentElement.clientWidth, document.documentElement.scrollHeight]'),
    );
    const { bytes } = await capture('full.png', 'screenshot', '--full-page');
    const info = imageInfo(bytes);
    expect(info.height).toBeGreaterThan(viewport.height);
    // The whole document: its layout width (without the scrollbar) and full scroll height.
    expect([info.width, info.height]).toEqual(doc);
  });

  it('element screenshot is clipped to the element', async () => {
    const { rect } = await cli.ok<{ rect: { width: number; height: number } }>(t('inspect', '#s3'));
    const { bytes } = await capture('element.png', 'screenshot', '--locator', '#s3');
    const info = imageInfo(bytes);
    expect(Math.abs(info.width - rect.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(info.height - rect.height)).toBeLessThanOrEqual(1);
  });

  it('clip rectangle and scale', async () => {
    const clip = JSON.stringify({ x: 10, y: 20, width: 200, height: 100 });
    const { bytes } = await capture('clip.png', 'screenshot', '--clip', clip);
    expect(imageInfo(bytes)).toMatchObject({ width: 200, height: 100 });
    const { bytes: half } = await capture('scaled.png', 'screenshot', '--clip', clip, '--scale', '0.5');
    expect(imageInfo(half)).toMatchObject({ width: 100, height: 50 });
  });

  it('jpeg quality changes the encoded size; webp works too', async () => {
    const low = await capture('low.jpg', 'screenshot', '--format', 'jpeg', '--quality', '5');
    const high = await capture('high.jpg', 'screenshot', '--format', 'jpeg', '--quality', '95');
    expect(imageInfo(low.bytes)).toMatchObject({ format: 'jpeg', width: viewport.width });
    expect(imageInfo(high.bytes).format).toBe('jpeg');
    expect(high.bytes.length).toBeGreaterThan(low.bytes.length);
    const webp = await capture('shot.webp', 'screenshot', '--format', 'webp');
    expect(imageInfo(webp.bytes)).toMatchObject({ format: 'webp', width: viewport.width });
  });

  it('--base64 prints the data instead of writing a file', async () => {
    const result = await cli.ok<{ data: string; format: string }>(t('screenshot', '--base64'));
    expect(imageInfo(Buffer.from(result.data, 'base64')).format).toBe('png');
  });
});

describe('capture.pdf and capture.snapshot', () => {
  it('pdf writes a PDF document; landscape and paper format are applied', async () => {
    const portrait = await capture('page.pdf', 'pdf');
    expect(portrait.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(portrait.bytes.toString('latin1')).toMatch(/\/MediaBox\s*\[\s*0 0 59[45]/); // A4 portrait width
    const landscape = await capture('landscape.pdf', 'pdf', '--landscape', '--paper-format', 'Letter');
    expect(landscape.bytes.toString('latin1')).toMatch(/\/MediaBox\s*\[\s*0 0 792 612/);
  });

  it('snapshot writes an MHTML archive of the page', async () => {
    await cli.ok(t('goto', url('/index.html')));
    const { bytes } = await capture('page.mhtml', 'mhtml');
    const text = bytes.toString('utf8');
    expect(text).toMatch(/^From: <Saved by Blink>|MIME-Version: 1\.0/m);
    expect(text).toContain('E2E Home');
    expect(text).toContain('unicorn-7731');
    expect((await stat(file('page.mhtml'))).size).toBe(bytes.length);
  });
});
