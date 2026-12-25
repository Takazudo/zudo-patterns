/**
 * cross-scale-breathe.ts — a grid of plus-crosses whose cell size gently
 * breathes in and out (animated GLSL pattern). crosses-stars-icons batch
 * (basic-150, pgen#2934).
 *
 * The effective cell pulses about its base by (1 + breathe·amp), anchored about
 * the canvas center so the central cross stays fixed while the surrounding grid
 * expands and contracts. A triangle LFO drives `breathe` -1→1→-1 per 4s loop.
 * NO time math in the shader — `breathe` is host-resolved per frame; at
 * breathe=0 the render is byte-identical to the static branch.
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

const PATTERN_NAME = 'cross-scale-breathe';
const PALETTE_SIZE = 8;
const BASE_CELL = 46;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — breathe offset -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'breathe',
    label: 'Breathe',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'breatheAmp',
    label: 'Breathe Amount',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'armRatio',
    label: 'Arm Thickness',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Cross Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Triangle LFO ramps `breathe` -1→1→-1 over one 4s loop so the breathing
 * returns to its start phase without a seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathe: {
    paramKey: 'breathe',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg cross color, crosses expand/contract
export const crossScaleBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cross Scale Breathe',
  description: 'A grid of plus-crosses whose cell size gently breathes about the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cross-scale-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathe = getParam(options, paramDefs, 'breathe');
      const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
      const armRatio = getParam(options, paramDefs, 'armRatio');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_breathe: breathe,
        u_breatheAmp: breatheAmp,
        u_armRatio: armRatio,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathe = getParam(options, paramDefs, 'breathe');
    const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
    const armRatio = getParam(options, paramDefs, 'armRatio');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const eff = fr(cellScale * fr(1 + fr(breathe * breatheAmp)));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / eff);
    const halfArm = fr(armRatio * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const fy = fr(wpy / eff);
      const cellFy = Math.floor(fy);
      const localY = fr(fr(fy - cellFy) - 0.5);
      const ay = fr(Math.abs(localY));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const fx = fr(wpx / eff);
        const cellFx = Math.floor(fx);
        const localX = fr(fr(fx - cellFx) - 0.5);
        const ax = fr(Math.abs(localX));

        // Plus-cross: lit where either the vertical or horizontal arm covers.
        const inV = ax <= halfArm;
        const inH = ay <= halfArm;
        const idx = inV || inH ? litIdx : 0;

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
