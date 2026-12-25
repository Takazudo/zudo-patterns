import { describe, it, expect } from 'vitest';
import type { PatternGenerator, GpuPatternModule, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  libModules,
  PATTERN_SHADER_INCLUDES,
} from '@takazudo/zudo-patterns-sdk/glsl';
import { patternRegistry } from '../index.js';
import { bindUniforms, type UniformMap } from './webgl/uniforms.js';
import { createMockWebGL2 } from './webgl/mock-webgl2.js';

// ---------------------------------------------------------------------------
// Helpers & types
// ---------------------------------------------------------------------------

/** A pattern that is guaranteed to have a `gpu` module (type-narrowed). */
type GpuPattern = PatternGenerator & { gpu: GpuPatternModule };

/** Type predicate so `filter` produces a properly-narrowed array. */
function hasGpu(p: PatternGenerator): p is GpuPattern {
  return p.gpu !== undefined;
}

// ---------------------------------------------------------------------------
// Collect GPU patterns from the registry (narrowed type, no `!` needed below)
// ---------------------------------------------------------------------------

const gpuPatterns: GpuPattern[] = patternRegistry.filter(hasGpu);

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('GPU uniforms of the registry', () => {
  it('patternRegistry contains at least one GPU pattern', () => {
    // Sanity check: the registry should always have GPU patterns.
    // If this fails it means the registry import broke, not a GLSL issue.
    expect(gpuPatterns.length).toBeGreaterThan(0);
  });

  it('libModules contains all canonical includes', () => {
    // Confirm the GLSL lib loaded correctly before attempting real GL calls.
    for (const name of PATTERN_SHADER_INCLUDES) {
      expect(
        typeof libModules[name],
        `libModules.${name} should be a string`,
      ).toBe('string');
      expect(
        libModules[name].length,
        `libModules.${name} should be non-empty`,
      ).toBeGreaterThan(0);
    }
  });

  // ---------------------------------------------------------------------------
  // Select-param × GPU-uniform smoke test (pgen#3472)
  //
  // pgen#3469 made every `type: 'select'` param seed-randomized (previously most
  // were pinned to their default), so a select whose option value indexes a
  // GPU uniform array/branch must produce a valid uniform payload at EVERY
  // option value, not just the default. This calls buildUniforms() for each
  // GPU-wired pattern's select options and:
  //   1. asserts buildUniforms doesn't throw and every scalar it returns is
  //      finite (catches undefined/NaN — e.g. an out-of-bounds array read
  //      the pattern forgot to guard),
  //   2. binds the result through the real `bindUniforms` against a mock
  //      WebGL2 context (`mock-webgl2.ts`, used elsewhere in this package's
  //      unit tests) and asserts that doesn't throw either — bindUniforms
  //      throws on unsupported/malformed uniform value shapes, which is
  //      exactly the "undefined-uniform" hazard class pgen#3472 is auditing.
  //
  // Scoped to patterns that declare BOTH a `select` paramDef and a `gpu`
  // module — as of pgen#3472 that is: halftone, moire, nami, topographic.
  // ---------------------------------------------------------------------------

  type GpuSelectPattern = GpuPattern & { paramDefs: NonNullable<PatternGenerator['paramDefs']> };

  function hasSelectParam(p: GpuPattern): p is GpuSelectPattern {
    return (p.paramDefs ?? []).some((d) => d.type === 'select');
  }

  const gpuSelectPatterns: GpuSelectPattern[] = gpuPatterns.filter(hasSelectParam);

  if (gpuSelectPatterns.length > 0) {
    describe('GPU-wired select params produce valid uniforms at every option value', () => {
      for (const pattern of gpuSelectPatterns) {
        const selectDefs = pattern.paramDefs.filter((d) => d.type === 'select');
        for (const def of selectDefs) {
          for (const opt of def.options) {
            it(`pattern "${pattern.name}" select "${def.key}"=${JSON.stringify(opt.value)} builds finite, bindable uniforms`, () => {
              const patternOptions: PatternOptions = {
                width: 16,
                height: 16,
                rand: () => 0,
                colorScheme: {
                  id: 'builtin:smoke-test',
                  name: 'smoke-test',
                  palette: [
                    '#101010', '#e01010', '#10e010', '#1010e0',
                    '#e0e010', '#e010e0', '#10e0e0', '#e0e0e0',
                  ],
                },
                params: { [def.key]: opt.value },
              };

              const buildUniforms = pattern.gpu.buildUniforms;
              if (!buildUniforms) {
                // No buildUniforms means the shader takes no pattern-specific
                // uniforms — nothing for this test to exercise.
                return;
              }

              let uniforms: UniformMap = {};
              expect(() => {
                uniforms = buildUniforms(patternOptions) as UniformMap;
              }).not.toThrow();

              for (const [name, value] of Object.entries(uniforms)) {
                const values = Array.isArray(value) ? value : [value];
                for (const v of values) {
                  expect(
                    Number.isFinite(v as number),
                    `uniform "${name}" for ${pattern.name}.${def.key}=${opt.value} is not finite: ${v}`,
                  ).toBe(true);
                }
              }

              const mockGl = createMockWebGL2();
              const mockProgram = mockGl.createProgram()!;
              expect(() => bindUniforms(mockGl, mockProgram, uniforms)).not.toThrow();
            });
          }
        }
      }
    });
  }
});
