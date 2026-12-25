/**
 * ring-sweep-fade.ts — concentric rings from the canvas center crossed by a
 * vertical sweep highlight that fades across them. circles-rings batch
 * (basic-149, pgen#2934). The `sweep` phase param (-1..1) slides a vertical
 * highlight band left→right, brightening the rings it overlaps. NO time math in
 * the .frag — `sweep` is host-resolved per frame; at sweep=0 the highlight sits
 * at the center column and the render is byte-identical to the static branch.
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

const PATTERN_NAME = 'ring-sweep-fade';
const PALETTE_SIZE = 8;
const BASE_CELL = 26;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — sweep phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'sweep',
    label: 'Sweep',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'sweepWidth',
    label: 'Sweep Width',
    min: 0.08,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Ring Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex2',
    label: 'Sweep Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweep: {
    paramKey: 'sweep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg + ring color + sweep highlight color
export const ringSweepFade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ring Sweep Fade',
  description: 'Concentric rings crossed by a vertical sweep highlight that fades across them',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ring-sweep-fade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweep = getParam(options, paramDefs, 'sweep');
      const sweepWidth = getParam(options, paramDefs, 'sweepWidth');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const fgIndex2 = getParam(options, paramDefs, 'fgIndex2');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_sweep: sweep,
        u_sweepWidth: sweepWidth,
        u_fgIndex: fgIndex,
        u_fgIndex2: fgIndex2,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweep = getParam(options, paramDefs, 'sweep');
    const sweepWidth = getParam(options, paramDefs, 'sweepWidth');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));
    const fgIndex2 = Math.round(getParam(options, paramDefs, 'fgIndex2'));

    const cellScale = fr(BASE_CELL * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const hiIdx = Math.min(fgIndex2 + 1, PALETTE_SIZE - 1);
    const sweepPos = fr(fr(sweep * 0.5) + 0.5);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const invW = fr(1 / Math.max(1, width));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = fr(y - cy);
      for (let x = 0; x < width; x++) {
        const dx = fr(x - cx);
        const dist = fr(Math.sqrt(fr(fr(dx * dx) + fr(dy * dy))));
        const ring = Math.floor(fr(dist / cellScale));
        const baseLit = ((ring % 2) + 2) % 2 === 0;

        const nx = fr(x * invW);
        const inSweep = fr(Math.abs(fr(nx - sweepPos))) < sweepWidth;

        let idx: number;
        if (baseLit) {
          idx = inSweep ? hiIdx : litIdx;
        } else {
          idx = 0;
        }

        const [r, g, b] = colors[idx];
        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
