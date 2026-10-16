export interface Column<T> {
  header: string;
  get: (row: T) => unknown;
  /** Maximum cell width (cells are cut with an ellipsis). */
  max?: number;
  align?: 'left' | 'right';
}

/** Single-line, printable form of a cell value. */
export function cellText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.replace(/\s+/g, ' ');
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return JSON.stringify(value);
}

export function truncate(text: string, max: number): string {
  if (max <= 0 || text.length <= max) return text;
  return max <= 1 ? text.slice(0, max) : `${text.slice(0, max - 1)}…`;
}

/**
 * Renders rows as an aligned plain-text table. The last column takes whatever width is left of
 * `width` (never less than 20), so long URLs/titles do not wrap.
 */
export function renderTable<T>(rows: readonly T[], columns: readonly Column<T>[], width = 120): string {
  const cells = rows.map((row) =>
    columns.map((c) => truncate(cellText(c.get(row)), c.max ?? Number.POSITIVE_INFINITY)),
  );
  const widths = columns.map((c, i) =>
    Math.max(c.header.length, ...cells.map((r) => (r[i] as string).length)),
  );
  const lastIndex = columns.length - 1;
  const used = widths.slice(0, lastIndex).reduce((a, b) => a + b + 2, 0);
  widths[lastIndex] = Math.min(widths[lastIndex] as number, Math.max(20, width - used));
  const line = (values: readonly string[]) =>
    values
      .map((v, i) => {
        const w = widths[i] as number;
        const text = truncate(v, w);
        if (i === lastIndex) return text;
        return columns[i]?.align === 'right' ? text.padStart(w) : text.padEnd(w);
      })
      .join('  ')
      .trimEnd();
  return [line(columns.map((c) => c.header)), ...cells.map(line)].join('\n');
}
