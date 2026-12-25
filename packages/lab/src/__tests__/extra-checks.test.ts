import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runChecks, type CheckOptions } from '../checks.ts';
import { renderMonoSheet, renderOverview } from '../contact-sheet.ts';
import { loadPatternFile } from '../load-pattern.ts';
import { foreignShare } from '../pixels.ts';

const FILE = fileURLToPath(new URL('./fixtures/extra-fixtures.ts', import.meta.url));
/** Below the 60 ms that the slow fixtures wait, far above what they need without waiting. */
const LIMIT_MS = 40;

async function failures(slug: string, options: CheckOptions): Promise<Record<string, string>> {
  const results = runChecks(await loadPatternFile(FILE, slug), { extraLimitMs: LIMIT_MS, ...options });
  return Object.fromEntries(results.filter(({ status }) => status === 'fail').map(({ id, detail }) => [id, detail]));
}

describe('extra checks', () => {
  it('pass for a sound pattern', async () => {
    expect(await failures('extra-sound', { mono: true, wide: true, fuzz: true, extraLimitMs: 1500 })).toEqual({});
  });

  it.each(['extra-stays-full', 'extra-sparse'])('%s passes with --small', async (slug) => {
    const results = runChecks(await loadPatternFile(FILE, slug), { small: true });
    expect(results.find(({ id }) => id === 'small')).toMatchObject({ status: 'pass' });
  });

  it.each<[string, keyof CheckOptions, RegExp]>([
    ['extra-wood', 'mono', /Blue only.*#b5793a.*Grey only.*#b5793a/],
    ['extra-turned-hue', 'mono', /Blue only/],
    ['extra-slow-banner', 'wide', /728x90.*3000x200/],
    ['extra-slow-tall', 'wide', /200x3000/],
    ['extra-slow-fine', 'wide', /1500x500 at granularity ×4/],
    ['extra-goes-empty', 'small', /300x158 at granularity ×5.*728x90 at granularity ×4.*120x90 at granularity ×4/],
    ['extra-crash-tiny', 'fuzz', /1x1: threw no room/],
    ['extra-crash-maximum', 'fuzz', /every slider at its maximum: threw too large/],
    ['extra-slow-corner', 'fuzz', /granularity at its maximum: \d+ ms/],
    ['extra-unsteady', 'fuzz', /different pixels each time/],
  ])('%s fails only with --%s', async (slug, option, reason) => {
    expect(await failures(slug, {})).toEqual({});
    expect(await failures(slug, { [option]: true })).toEqual({ [option]: expect.stringMatching(reason) });
  });

  it('counts a hue only outside the allowed range', () => {
    const image = Uint8ClampedArray.of(47, 109, 181, 255, 181, 121, 58, 255, 90, 92, 95, 255, 255, 255, 255, 255);
    expect(foreignShare(image, [190, 235])).toEqual({ share: 0.25, example: '#b5793a' });
    expect(foreignShare(image, null)).toEqual({ share: 0.5, example: '#2f6db5' });
  });

  it('draws one row per pattern in an overview', async () => {
    const [full, empty] = await Promise.all(['extra-stays-full', 'extra-goes-empty'].map((slug) => loadPatternFile(FILE, slug)));
    const one = renderOverview([full]);
    const two = renderOverview([full, empty]);
    expect(two.width).toBe(one.width);
    expect(two.height).toBeGreaterThan(one.height + 150);
  });

  it('draws both palettes for a look by eye', async () => {
    const sheet = renderMonoSheet(await loadPatternFile(FILE, 'extra-sound'));
    expect(sheet.width).toBeGreaterThan(1800);
    expect(sheet.height).toBeGreaterThan(700);
  });
});
