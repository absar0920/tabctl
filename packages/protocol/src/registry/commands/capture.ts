import { defineCommand } from '../define.js';
import { OUTPUT_PATH_FLAG, optionalLocator } from '../params.js';

export const captureCommands = [
  defineCommand({
    method: 'capture.screenshot',
    summary: 'Take a screenshot of the viewport, full page, an element, or a clip rectangle.',
    description:
      'The CLI writes the image to a file and prints the path (use --base64 to print data instead). With the debugger it works on background tabs and supports fullPage; without it the tab is activated and only the viewport is captured.',
    params: {
      format: {
        type: 'string',
        enum: ['png', 'jpeg', 'webp'],
        default: 'png',
        description: 'Image format (default png).',
      },
      quality: { type: 'integer', minimum: 0, maximum: 100, description: 'jpeg/webp quality 0-100.' },
      fullPage: {
        type: 'boolean',
        default: false,
        description: 'Capture the whole scrollable page (debugger).',
      },
      locator: optionalLocator('Capture only this element.'),
      clip: {
        type: 'object',
        description: 'Capture this rectangle (CSS pixels relative to the page).',
        properties: {
          x: { type: 'number', description: 'Left.' },
          y: { type: 'number', description: 'Top.' },
          width: { type: 'number', minimum: 1, description: 'Width.' },
          height: { type: 'number', minimum: 1, description: 'Height.' },
        },
        required: ['x', 'y', 'width', 'height'],
        additionalProperties: false,
      },
      scale: { type: 'number', minimum: 0.1, maximum: 4, description: 'Scale factor of the output image.' },
    },
    result: '{data: base64, format, width, height, driver} (CLI: {path, bytes, format, width, height})',
    cli: {
      aliases: [['screenshot'], ['shot']],
      positionals: ['path'],
      flags: [
        OUTPUT_PATH_FLAG('screenshot', 'png'),
        { name: 'base64', type: 'boolean', description: 'Print base64 data instead of writing a file.' },
      ],
    },
    examples: [
      'tabctl screenshot',
      'tabctl screenshot page.png --full-page',
      'tabctl shot --locator e4k3f --format jpeg',
    ],
  }),
  defineCommand({
    method: 'capture.pdf',
    summary: 'Print the page to PDF (Chromium debugger).',
    description: 'The CLI writes the PDF to a file and prints the path. Uses print CSS.',
    params: {
      landscape: { type: 'boolean', default: false, description: 'Landscape orientation.' },
      printBackground: {
        type: 'boolean',
        default: true,
        description: 'Include background graphics (default true).',
      },
      paperFormat: {
        type: 'string',
        enum: ['Letter', 'Legal', 'Tabloid', 'Ledger', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
        default: 'A4',
        description: 'Paper size (default A4).',
      },
      scale: {
        type: 'number',
        minimum: 0.1,
        maximum: 2,
        default: 1,
        description: 'Rendering scale (default 1).',
      },
      pageRanges: { type: 'string', description: 'Pages to print, e.g. "1-3, 5".' },
    },
    result: '{data: base64, bytes} (CLI: {path, bytes})',
    cli: {
      aliases: [['pdf']],
      positionals: ['path'],
      flags: [
        OUTPUT_PATH_FLAG('page', 'pdf'),
        { name: 'base64', type: 'boolean', description: 'Print base64.' },
      ],
    },
    examples: ['tabctl pdf report.pdf', 'tabctl capture pdf --landscape --paper-format Letter'],
    requires: ['debugger'],
  }),
  defineCommand({
    method: 'capture.snapshot',
    summary: 'Save the page as a single-file MHTML archive.',
    description: 'Includes HTML, CSS and images. Chromium only (pageCapture permission).',
    result: '{data: base64, bytes} (CLI: {path, bytes})',
    cli: {
      aliases: [['mhtml']],
      positionals: ['path'],
      flags: [
        OUTPUT_PATH_FLAG('page', 'mhtml'),
        { name: 'base64', type: 'boolean', description: 'Print base64.' },
      ],
    },
    examples: ['tabctl mhtml archive.mhtml'],
    requires: ['pageCapture'],
  }),
];
