/**
 * C3 — Unit tests for assertAnimatedPatternsHavePerfScore().
 *
 * Verifies:
 * 1. The real registry passes the assertion without throwing.
 * 2. Synthetically removing perfScore from an animated pattern causes a throw.
 * 3. Non-animated patterns without perfScore do NOT trigger the assertion.
 */

import { describe, it, expect } from 'vitest';
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { patternRegistry, assertAnimatedPatternsHavePerfScore } from '../src/patterns/index.js';

describe('assertAnimatedPatternsHavePerfScore — real registry', () => {
  it('passes on the full pattern registry without throwing', () => {
    expect(() => assertAnimatedPatternsHavePerfScore(patternRegistry)).not.toThrow();
  });

  it('every animated pattern in the registry has perfScore defined', () => {
    const animatedMissingScore = patternRegistry.filter(
      (p) => (p.animatable !== undefined || p.gpu !== undefined) && p.perfScore === undefined,
    );
    expect(animatedMissingScore).toHaveLength(0);
  });

  it('no static (non-animated) pattern has perfScore defined', () => {
    const staticWithScore = patternRegistry.filter(
      (p) => p.animatable === undefined && p.gpu === undefined && p.perfScore !== undefined,
    );
    expect(staticWithScore).toHaveLength(0);
  });
});

describe('assertAnimatedPatternsHavePerfScore — synthetic registries', () => {
  it('throws when an animated pattern (animatable) is missing perfScore', () => {
    const fakeAnimated: PatternGenerator = {
      name: 'test-animated',
      displayName: 'Test Animated',
      description: 'Synthetic animated pattern with no perfScore',
      animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
      // perfScore is intentionally absent
      generate(_ctx, _opts) {},
    };

    expect(() => assertAnimatedPatternsHavePerfScore([fakeAnimated])).toThrow(
      /test-animated.*perfScore/,
    );
  });

  it('throws when an animated pattern (gpu) is missing perfScore', () => {
    const fakeGpu: PatternGenerator = {
      name: 'test-gpu',
      displayName: 'Test GPU',
      description: 'Synthetic GPU pattern with no perfScore',
      gpu: {
        loadFragSource: () => Promise.resolve('void main() { gl_FragColor = vec4(1.0); }'),
        programName: 'test-gpu',
      },
      // perfScore is intentionally absent
      generate(_ctx, _opts) {},
    };

    expect(() => assertAnimatedPatternsHavePerfScore([fakeGpu])).toThrow(
      /test-gpu.*perfScore/,
    );
  });

  it('does NOT throw when a static pattern has no perfScore', () => {
    const fakeStatic: PatternGenerator = {
      name: 'test-static',
      displayName: 'Test Static',
      description: 'Synthetic static pattern — no animatable, no gpu',
      // no animatable, no gpu, no perfScore — all correct
      generate(_ctx, _opts) {},
    };

    expect(() => assertAnimatedPatternsHavePerfScore([fakeStatic])).not.toThrow();
  });

  it('throws specifically on the offending pattern in a mixed registry', () => {
    const ok: PatternGenerator = {
      name: 'animated-ok',
      displayName: 'OK Animated',
      description: 'Has perfScore',
      animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
      perfScore: {
        reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
        tier: 'low',
      },
      generate(_ctx, _opts) {},
    };
    const missing: PatternGenerator = {
      name: 'animated-missing',
      displayName: 'Missing PerfScore',
      description: 'Missing perfScore',
      animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
      generate(_ctx, _opts) {},
    };

    expect(() => assertAnimatedPatternsHavePerfScore([ok, missing])).toThrow(
      /animated-missing.*perfScore/,
    );
  });
});

describe('assertAnimatedPatternsHavePerfScore — shape validation (post-review fix)', () => {
  it('throws when perfScore lacks the reference field', () => {
    const bad = {
      name: 'bad-no-reference',
      displayName: 'Bad',
      description: 'perfScore object exists but missing reference',
      animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
      perfScore: { tier: 'low' } as unknown as PatternGenerator['perfScore'],
      generate(_ctx: unknown, _opts: unknown) {},
    } as PatternGenerator;
    expect(() => assertAnimatedPatternsHavePerfScore([bad])).toThrow(/malformed perfScore/);
  });

  it('throws when reference has non-numeric isolated_p75_ms', () => {
    const bad = {
      name: 'bad-non-numeric',
      displayName: 'Bad',
      description: 'isolated_p75_ms is not a number',
      gpu: { loadFragSource: () => Promise.resolve('void main(){}'), programName: 'x' },
      perfScore: {
        reference: { isolated_p75_ms: 'fast' as unknown as number, composite_4_p75_ms: 2.0 },
        tier: 'low',
      },
      generate(_ctx: unknown, _opts: unknown) {},
    } as PatternGenerator;
    expect(() => assertAnimatedPatternsHavePerfScore([bad])).toThrow(/malformed perfScore/);
  });

  it('throws when reference has NaN composite_4_p75_ms', () => {
    const bad: PatternGenerator = {
      name: 'bad-nan',
      displayName: 'Bad',
      description: 'composite_4_p75_ms is NaN',
      animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
      perfScore: {
        reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: NaN },
        tier: 'low',
      },
      generate(_ctx, _opts) {},
    };
    expect(() => assertAnimatedPatternsHavePerfScore([bad])).toThrow(/malformed perfScore/);
  });

  it('throws when tier is an unknown string', () => {
    const bad = {
      name: 'bad-tier',
      displayName: 'Bad',
      description: 'tier is not one of low/medium/high',
      animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
      perfScore: {
        reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
        tier: 'extreme' as unknown as 'low' | 'medium' | 'high',
      },
      generate(_ctx: unknown, _opts: unknown) {},
    } as PatternGenerator;
    expect(() => assertAnimatedPatternsHavePerfScore([bad])).toThrow(/malformed perfScore/);
  });

  it('passes on a fully valid perfScore', () => {
    const ok: PatternGenerator = {
      name: 'shape-ok',
      displayName: 'OK',
      description: 'Properly shaped perfScore',
      animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
      perfScore: {
        reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 18.0 },
        tier: 'medium',
      },
      generate(_ctx, _opts) {},
    };
    expect(() => assertAnimatedPatternsHavePerfScore([ok])).not.toThrow();
  });
});
