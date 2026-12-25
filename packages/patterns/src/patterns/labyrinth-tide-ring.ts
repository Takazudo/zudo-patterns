/**
 * labyrinth-tide-ring.ts — concentric labyrinth rings that breathe like a tide
 * (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * Polar about the canvas center: a stack of concentric ring walls (swirled into a
 * labyrinth by an angular term). A host-resolved phase (`tideRingPhase`) shifts the
 * whole ring stack inward/outward so the labyrinth appears to breathe. The radial
 * scale is already center-rooted, so granularity needs no separate base-scale
 * uniform. Closed-form per-pixel. The shader contains NO time math.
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

const PATTERN_NAME = 'labyrinth-tide-ring';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved ring breath offset (default 0 = static).
  {
    type: 'slider',
    key: 'tideRingPhase',
    label: 'Tide Ring',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Ring count across the radius.
  {
    type: 'slider',
    key: 'ringScale',
    label: 'Ring Count',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'swirl',
    label: 'Swirl',
    min: -4,
    max: 4,
    step: 0.05,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps tideRingPhase across one full ring period per 4s loop so the
 * rings march outward continuously and wrap seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  tideRingPhase: {
    paramKey: 'tideRingPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — rings cycle through palette[0..7], bg = palette[0]
export const labyrinthTideRing: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Labyrinth Tide Ring',
  description: 'Concentric labyrinth rings that breathe inward and outward like a tide',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length + one atan per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./labyrinth-tide-ring.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ringScale = getParam(options, paramDefs, 'ringScale');
      const tideRingPhase = getParam(options, paramDefs, 'tideRingPhase');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');
      const swirl = getParam(options, paramDefs, 'swirl');
      return {
        u_ringScale: ringScale * granularity,
        u_tideRingPhase: tideRingPhase,
        u_ringWidth: ringWidth,
        u_swirl: swirl,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseRingScale = getParam(options, paramDefs, 'ringScale');
    const ringScale = fr(baseRingScale * granularity);
    const tideRingPhase = getParam(options, paramDefs, 'tideRingPhase');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const swirl = getParam(options, paramDefs, 'swirl');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = fr(fr(y - fr(height * 0.5)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = fr(fr(x - fr(width * 0.5)) / shortEdge);

        const r = fr(Math.sqrt(fr(fr(px * px) + fr(py * py))));
        const ang = fr(Math.atan2(py, px));

        const ringR = fr(fr(r * ringScale) + fr(fr(ang * swirl) / fr(TWO_PI)));
        const ring = fr(ringR + tideRingPhase);
        const cellF = Math.floor(ring);
        const frac = fr(ring - cellF);

        const onRing = frac <= ringWidth ? 1 : 0;

        const bucket = ((cellF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (onRing) {
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          data[idx] = br0;
          data[idx + 1] = bg0;
          data[idx + 2] = bb0;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
