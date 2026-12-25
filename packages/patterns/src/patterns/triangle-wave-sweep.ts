/**
 * triangle-wave-sweep.ts — sweeping triangle-wave bands (animated GLSL)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * Vertical color bands are displaced by a triangle wave of the row index, then
 * floor-bucketed into the palette. `sweepPhase` scrolls the bands horizontally
 * so the zig-zag front sweeps across the canvas. Integer floor-bucket math
 * (triangle wave via abs/fract, no sin-hash) keeps CPU↔GPU byte parity robust.
 * NO time math — `sweepPhase` is host-resolved.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'triangle-wave-sweep';
const PALETTE_SIZE = 8;

// Triangle wave on [0,1) period → ranges [0,1]. Pure float ops, parity-safe.
function triWave(t: number): number {
  const f = t - Math.floor(t);
  return Math.abs(f * 2 - 1);
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Vertical bands across the short edge.
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Amplitude of the row-driven triangle-wave displacement (in band units).
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amplitude',
    min: 0,
    max: 4,
    step: 0.05,
    defaultValue: 2,
  },
  // Vertical frequency of the triangle wave.
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Frequency',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — wave bands cycle through palette[0..7]
export const triangleWaveSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Triangle Wave Sweep',
  description: 'Zig-zag triangle-wave color bands sweeping across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./triangle-wave-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      return {
        u_bandScale: Math.fround(bandCount / granularity),
        u_sweepPhase: sweepPhase,
        u_waveAmp: waveAmp,
        u_waveFreq: waveFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');

    const bandScale = Math.fround(bandCount / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * waveFreq;
      const disp = (triWave(uy) * 2 - 1) * waveAmp;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * bandScale;

        const band = ux + disp + sweepPhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
