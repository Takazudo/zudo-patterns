/**
 * ring-rotate-glide.ts — a ring crossed by angular wedge spokes that glide
 * around the center on a phase rotation. circles-rings batch (basic-149, pgen#2934).
 * The `rotate` phase param (-1..1) advances the wedge parity around the circle
 * so the alternating spokes appear to spin. The field is centered on the canvas.
 * NO time math in the .frag — `rotate` is host-resolved per frame; at rotate=0
 * the render is byte-identical to the static branch.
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

const PATTERN_NAME = 'ring-rotate-glide';
const PALETTE_SIZE = 8;
const BASE_CELL = 30;

const fr = Math.fround;
const TWO_PI = fr(Math.PI * 2);

const paramDefs: ParamDef[] = [
  // Motion carrier — rotate phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'rotate',
    label: 'Rotate',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'spokeCount',
    label: 'Spoke Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Spoke Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  rotate: {
    paramKey: 'rotate',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg spoke color, wedges rotate
export const ringRotateGlide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ring Rotate Glide',
  description: 'Concentric rings crossed by angular wedge spokes that glide around the center',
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
    loadFragSource: () => import('./ring-rotate-glide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rotate = getParam(options, paramDefs, 'rotate');
      const spokeCount = getParam(options, paramDefs, 'spokeCount');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_rotate: rotate,
        u_spokeCount: spokeCount,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rotate = getParam(options, paramDefs, 'rotate');
    const spokeCount = Math.round(getParam(options, paramDefs, 'spokeCount'));
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = fr(y - cy);
      for (let x = 0; x < width; x++) {
        const dx = fr(x - cx);
        const dist = fr(Math.sqrt(fr(fr(dx * dx) + fr(dy * dy))));
        const ring = Math.floor(fr(dist / cellScale));
        // Angle 0..1 around the circle, advanced by the rotate phase.
        const ang = fr(fr(Math.atan2(dy, dx) / TWO_PI) + rotate);
        const wedge = Math.floor(fr(fr(ang - Math.floor(ang)) * spokeCount));
        const parity = (((ring + wedge) % 2) + 2) % 2;
        const idx = parity === 0 ? litIdx : 0;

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
