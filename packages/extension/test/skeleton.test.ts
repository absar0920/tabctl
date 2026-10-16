import { describe, expect, it } from 'vitest';

describe('@tabctl/extension skeleton', () => {
  it('loads', async () => {
    expect(await import('../src/index.js')).toBeDefined();
  });
});
