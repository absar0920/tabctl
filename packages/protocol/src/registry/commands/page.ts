import { defineCommand } from '../define.js';
import { LIMIT, MAX_CHARS, OFFSET, optionalLocator } from '../params.js';

export const pageCommands = [
  defineCommand({
    method: 'page.map',
    summary:
      'Map the page: list visible interactive/meaningful elements with refs (e1k3f, e2k3f...) for other commands.',
    description:
      'The primary way to "see" a page. Walks the DOM (open shadow roots and same-origin iframes included) and prints a compact outline: `[e3k3f] textbox "Email" value="" required`. Pass the refs as locators to click/fill/etc. A ref is `e<n>` plus a tag of the page (document) that issued it, so refs expire on navigation (E_REF_NOT_FOUND): re-run map after the page changes. Use --all to include text blocks, --within to map one region, --viewport-only to cut output.',
    readOnly: true,
    params: {
      all: {
        type: 'boolean',
        default: false,
        description: 'Also include non-interactive text blocks (paragraphs, list items, cells).',
      },
      within: optionalLocator('Only map inside this element.'),
      viewportOnly: {
        type: 'boolean',
        default: false,
        description: 'Only elements currently in the viewport.',
      },
      max: {
        type: 'integer',
        minimum: 1,
        default: 500,
        description: 'Maximum number of elements (default 500).',
      },
      format: {
        type: 'string',
        enum: ['text', 'json'],
        default: 'text',
        description:
          '`text` (compact outline for LLMs) or `json` (role, name, tag, rect, attributes, state).',
      },
    },
    result:
      '{url, title, viewport:{width,height}, scroll:{x,y,height}, count, truncated, text?: string, elements?: [{ref, role, name, tag, rect, value?, attrs, states}]}',
    cli: { aliases: [['map']] },
    examples: [
      'tabctl map',
      'tabctl map --all --within "css=main"',
      'tabctl map --viewport-only --format json',
    ],
  }),
  defineCommand({
    method: 'page.text',
    summary: 'Get the visible text of the page or an element (whitespace-normalized).',
    description: 'Cheaper than html for reading content. Hidden elements are skipped.',
    readOnly: true,
    params: {
      locator: optionalLocator('Element to read (default: whole page).'),
      maxChars: MAX_CHARS,
      offset: OFFSET,
    },
    result: '{text, length, offset, nextOffset?, truncated}',
    cli: { aliases: [['text']], positionals: ['locator'] },
    examples: [
      'tabctl text',
      'tabctl text "css=article" --max-chars 4000',
      'tabctl text --max-chars 4000 --offset 4000',
    ],
  }),
  defineCommand({
    method: 'page.html',
    summary: 'Get the HTML of the page or an element.',
    description:
      'outer=true (default) includes the element tag itself. Can be large: use a locator, or read it in chunks with maxChars + offset.',
    readOnly: true,
    params: {
      locator: optionalLocator('Element to serialize (default: document).'),
      outer: {
        type: 'boolean',
        default: true,
        description: 'outerHTML (true, default) or innerHTML (false).',
      },
      maxChars: MAX_CHARS,
      offset: OFFSET,
    },
    result: '{html, length, offset, nextOffset?, truncated}',
    cli: { aliases: [['html']], positionals: ['locator'] },
    examples: ['tabctl html "#main" --outer false', 'tabctl page html --max-chars 20000'],
  }),
  defineCommand({
    method: 'page.markdown',
    summary: 'Convert the main content (or an element) to Markdown.',
    description:
      'Readability-lite: picks the main content block, drops nav/ads/scripts, keeps headings, links, lists, tables, code. Best format for an LLM to read an article. Long pages: read in chunks with maxChars + offset (nextOffset).',
    readOnly: true,
    params: {
      locator: optionalLocator('Element to convert (default: detected main content).'),
      maxChars: MAX_CHARS,
      offset: OFFSET,
    },
    result: '{markdown, title, length, offset, nextOffset?, truncated}',
    cli: { aliases: [['markdown'], ['md']], positionals: ['locator'] },
    examples: ['tabctl md', 'tabctl markdown "css=#content"', 'tabctl md --max-chars 8000 --offset 8000'],
  }),
  defineCommand({
    method: 'page.links',
    summary: 'List links on the page (text and absolute href).',
    description: 'Filter is a case-insensitive substring matched against link text and href.',
    readOnly: true,
    params: {
      filter: {
        type: 'string',
        description: 'Only links whose text or href contains this (case-insensitive).',
      },
      limit: LIMIT(500),
    },
    result: '{links: [{ref, text, href, visible}], count, truncated}',
    cli: { aliases: [['links']], positionals: ['filter'] },
    examples: ['tabctl links', 'tabctl links pricing'],
  }),
  defineCommand({
    method: 'page.forms',
    summary: 'List forms and their fields with labels, current values and refs.',
    description:
      'Use it before filling a form: gives each field a ref, its label, type, value, required flag and options.',
    readOnly: true,
    result:
      '{forms: [{ref, name?, action?, method?, fields: [{ref, tag, type, name, label, value, required, disabled, options?}]}]}',
    cli: { aliases: [['forms']] },
    examples: ['tabctl page forms'],
  }),
  defineCommand({
    method: 'page.find',
    summary: 'Find elements containing text (or matching a regex) and return refs.',
    description:
      'Searches all text in the page, including hidden elements: visible matches come first and each match has `visible` (a hidden one cannot be clicked until it is shown). Returns the smallest elements containing each match, with refs usable as locators; `count` counts every match, `truncated` is set when `limit` cut the list. Faster than map when you know what you are looking for.',
    readOnly: true,
    params: {
      text: { type: 'string', minLength: 1, description: 'Text to search for (case-insensitive substring).' },
      regex: {
        type: 'boolean',
        default: false,
        description: 'Treat `text` as a JavaScript regular expression.',
      },
      limit: LIMIT(50),
    },
    required: ['text'],
    result: '{matches: [{ref, role, name, text, tag, visible}], count, truncated}',
    cli: { aliases: [['find']], positionals: ['text'] },
    examples: ['tabctl find "Add to cart"', 'tabctl find "\\$\\d+\\.\\d{2}" --regex'],
  }),
  defineCommand({
    method: 'page.query',
    summary: 'Extract structured data with a CSS selector (text plus chosen attributes).',
    description:
      'For scraping lists: each match returns its text and the requested attributes (e.g. href, src, data-id). Special attrs: `value`, `html`, `ref`.',
    readOnly: true,
    params: {
      selector: { type: 'string', minLength: 1, description: 'CSS selector.' },
      attrs: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'Attributes to include per match (default none; `ref` adds a usable ref).',
      },
      limit: LIMIT(100),
    },
    required: ['selector'],
    result: '{items: [{text, attrs: {...}}], count, truncated}',
    cli: { aliases: [['query']], positionals: ['selector', 'attrs'] },
    examples: ['tabctl query "a.product" href data-sku', 'tabctl page query "table tr" --limit 20'],
  }),
  defineCommand({
    method: 'page.info',
    summary: 'Get page details: URL, title, readyState, viewport, scroll position, document size, frames.',
    description: 'Runs in the page; use tab.info for browser-level tab data.',
    readOnly: true,
    result:
      '{url, title, readyState, viewport:{width,height,deviceScaleFactor}, scroll:{x,y}, document:{width,height}, frames: [{url, name}]}',
    examples: ['tabctl page info'],
  }),
  defineCommand({
    method: 'page.accessibility',
    summary: 'Get the compacted accessibility tree (roles, names, states) via the debugger.',
    description:
      'Uses CDP Accessibility.getFullAXTree, so it reflects what screen readers see. Chromium only. For most agent tasks `map` is cheaper.',
    readOnly: true,
    params: {
      interestingOnly: {
        type: 'boolean',
        default: true,
        description: 'Drop ignored/generic nodes (default true).',
      },
      maxDepth: { type: 'integer', minimum: 1, description: 'Limit tree depth.' },
      format: {
        type: 'string',
        enum: ['text', 'json'],
        default: 'text',
        description: '`text` indented outline or `json` tree.',
      },
    },
    result: '{text?: string, tree?: {role, name, value?, states, children}}',
    cli: { aliases: [['a11y']] },
    examples: ['tabctl a11y', 'tabctl page accessibility --format json --max-depth 6'],
    requires: ['debugger'],
  }),
];
