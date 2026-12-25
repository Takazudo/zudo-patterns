/**
 * check-scale-breathe.ts — a checkerboard whose cell size gently breathes in and
 * out (animated GLSL pattern). checks-plaids batch (basic-145, pgen#2944).
 *
 * The effective cell size pulses about its base by (1 + breathe·amp), anchored
 * about the canvas center so the central check stays fixed while the surrounding
 * grid expands and contracts. A triangle LFO drives `breathe` -1→1→-1 per 4s
 * loop, so the board inhales and exhales seamlessly. NO time math in the shader
 * — `breathe` is host-resolved per frame; at breathe=0 the render is a plain
 * checkerboard byte-identical to the static branch.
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

const PATTERN_NAME = 'check-scale-breathe';
const PALETTE_SIZE = 8;
const BASE_CELL = 42;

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
    key: 'fgIndex',
    label: 'Check Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Triangle LFO ramps `breathe` -1→1→-1 over one 4s loop — a full inhale/exhale
 * — so the breathing returns to its start phase without a seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathe: {
    paramKey: 'breathe',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg check color, cells expand/contract
export const checkScaleBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Scale Breathe',
  description: 'A checkerboard whose cell size gently breathes in and out about the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./check-scale-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathe = getParam(options, paramDefs, 'breathe');
      const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_breathe: breathe,
        u_breatheAmp: breatheAmp,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathe = getParam(options, paramDefs, 'breathe');
    const breatheAmp = getParam(options, paramDefs, 'breatheAmp');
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

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const celly = Math.floor(fr(wpy / eff));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const cellx = Math.floor(fr(wpx / eff));

        const parity = (((cellx + celly) % 2) + 2) % 2;
        const idx = parity === 0 ? 0 : litIdx;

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
