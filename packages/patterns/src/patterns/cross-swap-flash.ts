/**
 * cross-swap-flash.ts — a grid of plus-crosses split into two parity sets that
 * flash on and off in alternation. crosses-stars-icons batch (basic-150, pgen#2934).
 * The `flash` phase param (-1..1) flips which parity set is lit when it crosses
 * zero, so the two halves blink back and forth. Anchored about the canvas
 * center. NO time math in the .frag — `flash` is host-resolved per frame; at
 * flash>=0 the render is byte-identical to the static branch.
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

const PATTERN_NAME = 'cross-swap-flash';
const PALETTE_SIZE = 8;
const BASE_CELL = 40;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — flash phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'flash',
    label: 'Flash',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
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

const defaultModulations: Record<string, ParamModulation> = {
  flash: {
    paramKey: 'flash',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'square', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg cross color, parity sets flash on/off
export const crossSwapFlash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cross Swap Flash',
  description: 'A grid of plus-crosses whose two parity sets flash on and off in alternation',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cross-swap-flash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flash = getParam(options, paramDefs, 'flash');
      const armRatio = getParam(options, paramDefs, 'armRatio');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_flash: flash,
        u_armRatio: armRatio,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flash = getParam(options, paramDefs, 'flash');
    const armRatio = getParam(options, paramDefs, 'armRatio');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const flashFlag = flash >= 0 ? 0 : 1;

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const halfArm = fr(armRatio * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const fy = fr(wpy / cellScale);
      const cellFy = Math.floor(fy);
      const localY = fr(fr(fy - cellFy) - 0.5);
      const ay = fr(Math.abs(localY));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const fx = fr(wpx / cellScale);
        const cellFx = Math.floor(fx);
        const localX = fr(fr(fx - cellFx) - 0.5);
        const ax = fr(Math.abs(localX));

        const inCross = ax <= halfArm || ay <= halfArm;
        const parity = (((cellFx + cellFy) % 2) + 2) % 2;
        // Lit only when this cell's parity is the active flash phase.
        const lit = inCross && (parity ^ flashFlag) === 0;
        const idx = lit ? litIdx : 0;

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
