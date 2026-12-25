import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runChecks, type CheckOptions } from '../checks.ts';
import { loadPatternFile } from '../load-pattern.ts';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.ts`, import.meta.url));

async function outcome(slug: string, file = 'lab-fixtures', options?: CheckOptions) {
  const results = runChecks(await loadPatternFile(fixture(file), slug), options);
  return {
    failed: results.filter((result) => result.status === 'fail').map((result) => result.id),
    warned: results.filter((result) => result.status === 'warn').map((result) => result.id),
  };
}

describe('pattern checks', () => {
  it('passes a sound pattern that is not registered', async () => {
    expect(await outcome('lab-good')).toEqual({ failed: [], warned: [] });
  });

  it.each([
    ['lab-no-granularity', 'granularity'],
    ['lab-dead-control', 'control:unused'],
    ['lab-blank', 'painted'],
    ['lab-transparent', 'painted'],
    ['lab-flooded', 'two-colours'],
    ['lab-unstable', 'deterministic'],
  ])('fails %s on %s', async (slug, id) => {
    expect((await outcome(slug)).failed).toContain(id);
  });

  it.each([
    ['lab-lost-colour', /^"undefined" is no plain hex, rgb\(\) or hsl\(\) colour \(seed lab-\d+\)$/],
    ['lab-lost-stop', /^"rgba\(0, 0, 0, NaN\)" is no plain hex, rgb\(\) or hsl\(\) colour \(seed lab-one\)$/],
  ])('fails %s on nothing but its colour', async (slug, detail) => {
    const results = runChecks(await loadPatternFile(fixture('lab-fixtures'), slug));
    expect(results.filter(({ status }) => status !== 'pass')).toEqual([
      { id: 'colours', status: 'fail', detail: expect.stringMatching(detail) },
    ]);
  });

  it('reports a crash as failed checks', async () => {
    const { failed } = await outcome('lab-crash');
    expect(failed).toEqual(expect.arrayContaining(['painted', 'two-colours', 'control:granularity', 'colours', 'speed']));
  });

  it('finds forbidden calls in code but not in comments', async () => {
    const results = runChecks(await loadPatternFile(fixture('forbidden-calls'), 'lab-forbidden'));
    expect(results.find((result) => result.id === 'source')).toMatchObject({
      status: 'fail',
      detail: expect.stringMatching(/Math\.random.*fillText/),
    });
    const clean = runChecks(await loadPatternFile(fixture('lab-fixtures'), 'lab-good'));
    expect(clean.find((result) => result.id === 'source')?.status).toBe('pass');
  });

  it('accepts a plain tiling and a looping phase', async () => {
    expect(await outcome('lab-tiling')).toEqual({ failed: [], warned: ['seeds'] });
    expect((await outcome('lab-loop')).failed).toEqual([]);
  });

  it('warns when a control changes the number of random draws', async () => {
    expect((await outcome('lab-uneven')).warned).toEqual(['random-draws']);
  });

  it('fails a render over the time limit', async () => {
    expect((await outcome('lab-good', 'lab-fixtures', { renderLimitMs: 0.0001 })).failed).toEqual(['speed']);
  });

  it('names the exports it found when none has the slug', async () => {
    await expect(loadPatternFile(fixture('forbidden-calls'), 'lab-other')).rejects.toThrow(/lab-forbidden/);
  });
});
