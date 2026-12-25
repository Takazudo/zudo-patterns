/**
 * Tests for the registry-time GPU/CPU fallback assertion (sub-task 1.1).
 *
 * The rule: any PatternGenerator that declares `gpu` MUST also implement
 * `generate`. The assertion runs at module-init time so violations surface
 * immediately on import rather than silently at render time.
 */

import { describe, it, expect } from 'vitest';
import type { PatternGenerator, GpuPatternModule, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { assertGpuPatternsHaveCpuFallback, patternRegistry } from '../index.js';

const STUB_GPU: GpuPatternModule = {
  loadFragSource: () => Promise.resolve('void main() { gl_FragColor = vec4(1.0); }'),
  programName: 'test-stub',
};

describe('assertGpuPatternsHaveCpuFallback', () => {
  it('throws when a pattern has gpu but no generate', () => {
    const badPattern = {
      name: 'bad-gpu-pattern',
      displayName: 'Bad GPU Pattern',
      description: 'Missing CPU fallback',
      gpu: STUB_GPU,
      // generate intentionally omitted — this is the violation under test
    } as unknown as PatternGenerator;

    expect(() => assertGpuPatternsHaveCpuFallback([badPattern])).toThrow(
      /bad-gpu-pattern.*cpu generate\(\)/i,
    );
  });

  it('throws with the offending pattern name in the error message', () => {
    const badPattern = {
      name: 'my-broken-pattern',
      displayName: 'Broken',
      description: 'No CPU fallback',
      gpu: STUB_GPU,
    } as unknown as PatternGenerator;

    expect(() => assertGpuPatternsHaveCpuFallback([badPattern])).toThrow(
      'my-broken-pattern',
    );
  });

  it('does not throw for a pattern with both gpu and generate', () => {
    const goodPattern: PatternGenerator = {
      name: 'good-gpu-pattern',
      displayName: 'Good GPU Pattern',
      description: 'Has CPU fallback',
      gpu: STUB_GPU,
      generate(_ctx: CanvasRenderingContext2D, _opts: PatternOptions) {
        // CPU fallback is present — assertion should pass
      },
    };

    expect(() => assertGpuPatternsHaveCpuFallback([goodPattern])).not.toThrow();
  });

  it('does not throw for a pattern with no gpu field', () => {
    const cpuOnlyPattern: PatternGenerator = {
      name: 'cpu-only-pattern',
      displayName: 'CPU Only',
      description: 'Standard CPU pattern',
      generate(_ctx: CanvasRenderingContext2D, _opts: PatternOptions) {},
    };

    expect(() => assertGpuPatternsHaveCpuFallback([cpuOnlyPattern])).not.toThrow();
  });

  it('does not throw for an empty registry', () => {
    expect(() => assertGpuPatternsHaveCpuFallback([])).not.toThrow();
  });

  it('throws on the first violating pattern and stops', () => {
    const good: PatternGenerator = {
      name: 'good',
      displayName: 'Good',
      description: '',
      gpu: STUB_GPU,
      generate(_ctx: CanvasRenderingContext2D, _opts: PatternOptions) {},
    };
    const bad = {
      name: 'bad',
      displayName: 'Bad',
      description: '',
      gpu: STUB_GPU,
    } as unknown as PatternGenerator;

    // A mix of good and bad — the bad one must trigger the throw
    expect(() => assertGpuPatternsHaveCpuFallback([good, bad])).toThrow('bad');
  });
});

describe('patternRegistry (integration)', () => {
  it('all registered patterns satisfy the GPU/CPU fallback constraint', () => {
    // The assertion already ran at module-init time; importing the registry
    // module without an error means it passed. This test re-runs it explicitly
    // so a future regression appears as a test failure rather than an import
    // error that crashes the entire test suite.
    expect(() => assertGpuPatternsHaveCpuFallback(patternRegistry)).not.toThrow();
  });
});
