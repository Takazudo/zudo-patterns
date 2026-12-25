/**
 * barber-pole-helix-scroll.ts — animated GLSL pattern: a climbing helix of bands
 *
 * Stripes & Lines family, animated. Diagonal palette bands (sheared by a tilt
 * factor) scroll perpendicular to their own slant, recreating the rising-helix
 * illusion of a spinning barbershop pole. Motion comes from a host-resolved
 * `scrollPhase` that advances the band coordinate; NO time math in the shader.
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

const PATTERN_NAME = 'barber-pole-helix-scroll';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Number of diagonal bands across the canvas width (before granularity).
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  // Diagonal shear: how far the band shifts horizontally per unit of height.
  {
    type: 'slider',
    key: 'tilt',
    label: 'Tilt',
    min: -1.5,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.7,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Band scroll offset (in bands) added perpendicular to the slant. Host
  // pre-resolves modulation; NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 scrolls scrollPhase by exactly one band per
 * 4s loop. Integer rate + one-band depth → the helix returns to its start at the
 * loop boundary, so the bands climb endlessly yet seamlessly (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — diagonal bands cycle through palette[0..7]
export const barberPoleHelixScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Barber Pole Helix Scroll',
  description: 'Diagonal palette bands climbing perpendicular to their slant like a spinning barbershop pole',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one sheared band coordinate + a floor() bucket per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./barber-pole-helix-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const tilt = getParam(options, paramDefs, 'tilt');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');

      return {
        u_bandCount: bandCount * granularity, // granularity folded into band count
        u_tilt: tilt,
        u_scrollPhase: scrollPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount') * granularity;
    const tilt = getParam(options, paramDefs, 'tilt');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // u/v normalized; v flipped so 0=top to match the GLSL flip below.
      const v = y / Math.max(1, height - 1);
      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1);

        // Sheared diagonal band coordinate; scrolls by scrollPhase.
        const band = (u + v * tilt) * bandCount + scrollPhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [r, g, b] = colors[bucket];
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
