import './use-fixture-series.ts';
import { fileURLToPath } from 'node:url';
import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { granularitySteps, renderContactSheet } from '../contact-sheet.ts';
import { bundlePatternFile, findPatternFile, loadPattern, loadPatternFile, slugsInFiles } from '../load-pattern.ts';
import { differingShare, dominantShare, measureCalmSpace } from '../pixels.ts';

const fixtures = fileURLToPath(new URL('./fixtures/lab-fixtures.ts', import.meta.url));

describe('loading', () => {
  it('finds a pattern by file name and through the loader map', () => {
    expect(findPatternFile('plain-squares')).toMatch(/patterns\/plain-squares\.ts$/);
    expect(findPatternFile('tall-bars')).toMatch(/patterns\/bars\.ts$/);
    expect(() => findPatternFile('no-such-pattern')).toThrow(/No pattern file/);
    expect(() => findPatternFile('../secret')).toThrow(/Not a pattern slug/);
  });
  it('reads the slugs of a changed file from the registry, not from its name', () => {
    expect(slugsInFiles([findPatternFile('wide-bars'), findPatternFile('broken-shader')])).toEqual([
      'broken-shader',
      'tall-bars',
      'wide-bars',
    ]);
  });
  it('loads an animated pattern with its raw shader import', async () => {
    const { pattern } = await loadPattern('sliding-bands');
    expect(await pattern.gpu?.loadFragSource()).toContain('patternFragCoord');
  });
  it('lists the drawing files a pattern uses, SDK ones included', async () => {
    const { files } = await bundlePatternFile(findPatternFile('plain-squares'));
    expect(files).toEqual([
      'packages/lab/src/__tests__/fixtures/series/src/patterns/plain-squares.ts',
      'packages/sdk/src/setup.ts',
    ]);
  });
});

describe('contact sheet', () => {
  it('stays inside the range of a relabelled granularity slider', () => {
    const slider = { type: 'slider' as const, key: 'rowHeight', label: 'Row Height (Granularity)', step: 1 };
    expect(granularitySteps({ ...slider, min: 4, max: 30, defaultValue: 16 })).toEqual([8, 16, 30]);
    expect(granularitySteps({ ...slider, min: 0.2, max: 5, defaultValue: 1 })).toEqual([0.5, 1, 3]);
  });
  it('adds a row for the neighbours', async () => {
    const good = await loadPatternFile(fixtures, 'lab-good');
    const alone = renderContactSheet(good);
    const compared = renderContactSheet(good, [await loadPatternFile(fixtures, 'lab-no-granularity')]);
    expect(alone.width).toBeGreaterThan(1800);
    expect(compared.width).toBe(alone.width);
    expect(compared.height).toBeGreaterThan(alone.height + 200);
  });
});

describe('pixel measures', () => {
  const image = (paint: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void) => {
    const ctx = createCanvas(600, 400).getContext('2d');
    ctx.fillStyle = '#f5f0e6';
    ctx.fillRect(0, 0, 600, 400);
    paint(ctx);
    return ctx.getImageData(0, 0, 600, 400).data;
  };
  const plain = image(() => {});
  const halfBusy = image((ctx) => {
    ctx.fillStyle = '#202020';
    for (let x = 0; x < 300; x += 16) ctx.fillRect(x, 0, 8, 400);
  });

  it('measures change and flatness', () => {
    expect(differingShare(plain, plain)).toBe(0);
    expect(differingShare(plain, halfBusy)).toBeCloseTo(0.25, 1);
    expect(dominantShare(plain)).toBe(1);
    expect(dominantShare(halfBusy)).toBeCloseTo(0.75, 1);
  });

  it('counts only the calm part and checks title contrast there', () => {
    expect(measureCalmSpace(plain, 600, 400)).toMatchObject({ share: 1 });
    const half = measureCalmSpace(halfBusy, 600, 400);
    expect(half.share).toBeGreaterThan(0.4);
    expect(half.share).toBeLessThan(0.55);
    expect(half.titleContrast).toBeGreaterThan(15);
  });

  it('does not treat fine grain as detail', () => {
    const grainy = Uint8ClampedArray.from(plain, (value, i) => (i % 4 === 3 ? 255 : value + (((i >> 2) * 7919) % 17) - 8));
    expect(measureCalmSpace(grainy, 600, 400).share).toBe(1);
  });

  it('counts only one connected calm region', () => {
    const split = image((ctx) => {
      ctx.fillStyle = '#202020';
      for (let x = 240; x < 360; x += 16) ctx.fillRect(x, 0, 8, 400);
    });
    expect(measureCalmSpace(split, 600, 400).share).toBeLessThan(0.45);
  });
});
