/**
 * twilight-band-shift.ts — animated GLSL pattern: drifting temperature bands
 *
 * Foundations family, animated. Horizontal palette bands stacked top-to-bottom
 * (a layered twilight sky) whose band assignment scrolls vertically, so the
 * whole stack reads as a slow warm→cool temperature shift across the frame.
 * Motion comes from a host-resolved `shiftPhase`; NO time math in the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'twilight-band-shift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Number of horizontal bands across the canvas height (before granularity).
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // Softness of the transition between adjacent bands (0 = hard edges).
  {
    type: 'slider',
    key: 'softness',
    label: 'Band Softness',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Vertical scroll offset (in bands) added to the band coordinate. Host
  // pre-resolves modulation; NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'shiftPhase',
    label: 'Shift Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 scrolls shiftPhase by exactly one band per
 * 4s loop. Integer rate + one-band depth → the band stack returns to its start
 * at the loop boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  shiftPhase: {
    paramKey: 'shiftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — temperature bands cycle through palette[0..7]
export const twilightBandShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Twilight Band Shift',
  description: 'Layered horizontal twilight bands scrolling vertically as a slow temperature shift',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one band coordinate + a smoothstep blend per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./twilight-band-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const softness = getParam(options, paramDefs, 'softness');
      const shiftPhase = getParam(options, paramDefs, 'shiftPhase');

      return {
        u_bandCount: bandCount * granularity, // granularity folded into band count
        u_softness: softness,
        u_shiftPhase: shiftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount') * granularity;
    const softness = getParam(options, paramDefs, 'softness');
    const shiftPhase = getParam(options, paramDefs, 'shiftPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // v: 0 at top, 1 at bottom. Band coordinate scrolls by shiftPhase.
      const v = y / Math.max(1, height - 1);
      const band = v * bandCount + shiftPhase;
      const bucketRaw = Math.floor(band);
      const within = band - bucketRaw; // 0..1 within the band

      const i0 = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      const i1 = (((bucketRaw + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

      // Soft transition: blend the bottom `softness` fraction of each band.
      let blend = 0;
      if (softness > 0 && within > 1 - softness) {
        blend = (within - (1 - softness)) / softness;
      }
      const [r0, g0, b0] = colors[i0];
      const [r1, g1, b1] = colors[i1];
      const r = Math.round(r0 + (r1 - r0) * blend);
      const g = Math.round(g0 + (g1 - g0) * blend);
      const b = Math.round(b0 + (b1 - b0) * blend);

      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
