/**
 * Wave 5 batch 1 (pgen#2054) — topographic + topographic-drift unification.
 *
 * CPU-vs-CPU acceptance tests (no browser):
 *
 *   (a) Byte-stable static: the unified `topographic` with default params and
 *       NO modulation renders byte-identical to the captured POST-pgen#3592 static
 *       `topographic` baseline, at BOTH 1280×600 and 400×400. This is now a
 *       within-build byte-stability self-snapshot, NOT a cross-code match
 *       against pre-epic output — pgen#3592 (Param Parity) made generate()
 *       seed-randomize fbmGain via getStaticParamKeys(paramDefs) (replacing the
 *       old hand-written key list, which pinned it at its defaultValue). fbmGain
 *       is an inert scalar (an fbm() gain argument) that doesn't gate any
 *       additional rand()-consuming branch, so the draw count is unchanged —
 *       only the WRITTEN value differs, hence the fixture was regenerated
 *       against the unified pattern's own current output.
 *
 *   (b) Default-preset drift parity: the unified pattern rendered WITH the
 *       bundled default preset + explicit offsets=0 (via the §8 CPU modulation
 *       pre-pass) is byte-identical to the SAME pattern rendered with the
 *       offset params injected manually as `circularTimeOffset(t, T, depth)`.
 *       Both rows are byte-exact at t ∈ {0, T/4, T/2, 3T/4}.
 *
 *   (d) Static byte-stable gate: render(mod undefined) === render(mod
 *       {enabled:false}) === render(mod {}) === the POST-pgen#3592 static baseline
 *       (self-snapshot, same one asserted by test (a)).
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  hasActiveModulation,
  resolveModulatedParams,
  timeSecForFrame,
  type ColorScheme,
  type ParamModulation,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { topographic } from '../topographic.js';

// node-canvas Path2D polyfill
class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'topographic-unify-baseline.json',
);
interface Baseline {
  seed: number;
  fps: number;
  durationMs: number;
  scheme: ColorScheme;
  static: Record<string, string>;
  driftFrameIndices: number[];
}
const fx = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Baseline;

const SCHEME = fx.scheme;
const SEED = fx.seed;
const FPS = fx.fps;
const T = fx.durationMs / 1000;
const SIZES: [number, number][] = [[1280, 600], [400, 400]];
const DEPTH = 2; // legacy timeRadius default — the default preset depth

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

function render(
  width: number,
  height: number,
  params: Record<string, number> | undefined,
  frameIndex: number | undefined,
  modulations: Record<string, ParamModulation> | undefined,
): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const timeSec = frameIndex === undefined ? undefined : timeSecForFrame(frameIndex, FPS);

  let effective = params;
  if (modulations && hasActiveModulation(topographic.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, topographic.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: topographic.paramDefs,
      center,
      timeSec: timeSec ?? 0,
      durationSec: T,
    });
  }

  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(SEED),
    colorScheme: SCHEME,
    params: effective,
    ...(frameIndex === undefined ? {} : { frameIndex, timeSec }),
  };
  topographic.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('topographic unification (#2054 batch 1)', () => {
  it('exposes the 7-param list: 3 static + contourOffsetX/Y (motion-offset) + colorRotation/fbmGain (#2461)', () => {
    const keys = (topographic.paramDefs ?? []).map((d) => d.key);
    expect(keys).toEqual(['noiseScale', 'contourLevels', 'octaves', 'contourOffsetX', 'contourOffsetY', 'colorRotation', 'fbmGain']);
    for (const key of ['contourOffsetX', 'contourOffsetY']) {
      const d = (topographic.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
      expect(d?.type).toBe('slider');
      expect(d?.type === 'slider' && (d as { defaultValue?: number }).defaultValue).toBe(0);
    }
  });

  // ── Granularity (pgen#2098, A-type relabel) ───────────────────────────────────
  it('noiseScale is the granularity control (A-type relabel, no flag)', () => {
    const g = (topographic.paramDefs ?? []).find((d) => d.key === 'noiseScale');
    expect(g?.type).toBe('slider');
    if (g?.type !== 'slider') throw new Error('noiseScale must be a slider');
    // Relabelled per the locked pgen#2095 spec row; A-type keeps its range/default
    // and stays seed-randomized → MUST NOT carry the granularity flag.
    expect(g.label).toBe('Noise Scale (Granularity)');
    expect(g.granularity).toBeFalsy();
  });

  it('ships a default modulation preset (drift) that is an active modulation', () => {
    const preset = topographic.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(topographic.paramDefs, preset)).toBe(true);
    // X = sine rate 1 phase 0.25 (== cos); Y = sine rate 1 phase 0 (== sin).
    const x = preset!.contourOffsetX.sources[0];
    const y = preset!.contourOffsetY.sources[0];
    expect(x).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 });
    expect(y).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 });
    expect(preset!.contourOffsetX.depths).toEqual([DEPTH]);
    expect(preset!.contourOffsetY.depths).toEqual([DEPTH]);
  });

  it('carries the GPU shader module with offset uniforms (no time math)', async () => {
    expect(topographic.gpu).toBeDefined();
    const src = (await topographic.gpu!.loadFragSource());
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_contourOffsetX;');
    expect(code).toContain('uniform float u_contourOffsetY;');
    expect(code).not.toContain('u_timeRadius');
    expect(code).not.toContain('u_timeSec');
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  describe('(a) byte-stable static — post-#3592 self-snapshot', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params, no modulation == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate', () => {
    const disabled: Record<string, ParamModulation> = {
      contourOffsetX: {
        paramKey: 'contourOffsetX',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 }],
        depths: [DEPTH],
      },
    };
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: undefined === empty === disabled === static baseline`, () => {
        const undefMod = render(w, h, undefined, 0, undefined);
        const emptyMod = render(w, h, undefined, 0, {});
        const disabledMod = render(w, h, undefined, 0, disabled);
        expect(emptyMod).toBe(undefMod);
        expect(disabledMod).toBe(undefMod);
        expect(undefMod).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (b) Default preset == manual circularTimeOffset injection ─────────────
  describe('(b) default preset reproduces circularTimeOffset drift (byte-exact)', () => {
    const preset = topographic.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual cos/sin injection`, () => {
          const tau = (timeSecForFrame(f, FPS) / T) % 1;
          const manual = render(
            w,
            h,
            {
              contourOffsetX: Math.cos(2 * Math.PI * tau) * DEPTH,
              contourOffsetY: Math.sin(2 * Math.PI * tau) * DEPTH,
            },
            f,
            undefined,
          );
          const presetResolved = render(w, h, { contourOffsetX: 0, contourOffsetY: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the drift actually moves: two phases differ', () => {
      const f0 = render(400, 400, { contourOffsetX: 0, contourOffsetY: 0 }, fx.driftFrameIndices[1], preset);
      const f2 = render(400, 400, { contourOffsetX: 0, contourOffsetY: 0 }, fx.driftFrameIndices[3], preset);
      expect(f0).not.toBe(f2);
    });
  });
});
