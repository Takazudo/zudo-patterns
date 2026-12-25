/**
 * ring-ripple-pulse-glow.ts — concentric rings radiating from the canvas center
 * whose lit/dark banding ripples outward on a phase pulse. circles-rings batch
 * (basic-149, pgen#2934). The `ripple` phase param (-1..1) shifts the ring parity
 * threshold so the bright bands appear to travel outward. NO time math in the
 * .frag — `ripple` is host-resolved per frame; at ripple=0 the render is a
 * plain concentric-ring field byte-identical to the static branch.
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

const PATTERN_NAME = 'ring-ripple-pulse-glow';
const PALETTE_SIZE = 8;
const BASE_CELL = 26;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — ripple phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'ripple',
    label: 'Ripple',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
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
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripple: {
    paramKey: 'ripple',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg ring color, bands ripple outward
export const ringRipplePulseGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ring Ripple Pulse Glow',
  description: 'Concentric rings from the center whose bright bands ripple outward',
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
    loadFragSource: () => import('./ring-ripple-pulse-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripple = getParam(options, paramDefs, 'ripple');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_ripple: ripple,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ripple = getParam(options, paramDefs, 'ripple');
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
        const phase = fr(fr(dist / cellScale) + ripple);
        const ring = Math.floor(phase);
        const idx = ((ring % 2) + 2) % 2 === 0 ? litIdx : 0;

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
