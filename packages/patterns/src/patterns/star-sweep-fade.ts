/**
 * star-sweep-fade.ts — concentric starburst rings crossed by a vertical sweep
 * band that fades the rings it passes to a dimmer color. crosses-stars-icons
 * batch (basic-150, pgen#2934). The `sweep` phase param (-1..1) slides a vertical
 * highlight column across the field. A sawtooth LFO sweeps it left→right. NO
 * time math in the .frag — `sweep` is host-resolved per frame; at sweep=0 the
 * render is byte-identical to the static branch.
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

const PATTERN_NAME = 'star-sweep-fade';
const PALETTE_SIZE = 8;
const BASE_CELL = 24;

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
    key: 'bandWidth',
    label: 'Sweep Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Ring Color',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweep: {
    paramKey: 'sweep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg + ring color + dimmer swept-band color
export const starSweepFade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Star Sweep Fade',
  description: 'Concentric starburst rings crossed by a vertical sweep band that fades them',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./star-sweep-fade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweep = getParam(options, paramDefs, 'sweep');
      const bandWidth = getParam(options, paramDefs, 'bandWidth');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_sweep: sweep,
        u_bandWidth: bandWidth,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweep = getParam(options, paramDefs, 'sweep');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const w = fr(width);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const fadeIdx = Math.min(fgIndex + 2, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const halfBand = fr(bandWidth * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = fr(y - cy);
      for (let x = 0; x < width; x++) {
        const dx = fr(x - cx);
        const dist = fr(Math.sqrt(fr(fr(dx * dx) + fr(dy * dy))));
        const ring = Math.floor(fr(dist / cellScale));
        const parity = (((ring % 2) + 2) % 2);

        // Horizontal normalized position offset by sweep, wrapped to 0..1.
        const sx = fr(fr(x / w) + sweep);
        let wrap = fr(sx - Math.floor(sx));
        wrap = fr(Math.abs(fr(wrap - 0.5)));
        const inBand = wrap < halfBand;

        let idx = 0;
        if (parity === 0) idx = inBand ? fadeIdx : litIdx;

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
