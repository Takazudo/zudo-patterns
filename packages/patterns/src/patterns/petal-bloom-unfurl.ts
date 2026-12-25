/**
 * petal-bloom-unfurl.ts — a flower blooming open, petal by petal (animated GLSL).
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * Maps each pixel to polar coords about the canvas center. A rose-curve radius
 * threshold `r <= petalShape * |cos(petalCount * angle / 2)|` carves the petal
 * silhouette; the threshold is scaled by a "bloom" factor derived from the
 * modulatable `bloomPhase`, so petals unfurl outward from the bud and fold back
 * for a seamless loop. Palette band cycles by petal index. NO time math —
 * `bloomPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'petal-bloom-unfurl';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Bloom phase (radians). Host-resolved per frame; shader has NO time math.
  // Default MUST be 0 (neutral → bud fully open at the static reference).
  {
    type: 'slider',
    key: 'bloomPhase',
    label: 'Bloom Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Number of petals (rose-curve lobes).
  {
    type: 'slider',
    key: 'petalCount',
    label: 'Petal Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  // Overall flower radius (fraction of the short edge).
  {
    type: 'slider',
    key: 'petalShape',
    label: 'Petal Reach',
    min: 0.2,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.6,
  },
  // Concentric ring banding density inside each petal.
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 5,
  },
  // B-type granularity — folds into ring density (busier toward higher).
  granularityParam(),
];

/**
 * Sine LFO breathes bloomPhase across one open→fold cycle per 4s loop; the
 * sine returns to its start exactly at loop end so `loopable: true` holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  bloomPhase: {
    paramKey: 'bloomPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — petals + rings cycle through palette[0..7]
export const petalBloomUnfurl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Petal Bloom Unfurl',
  description: 'A flower blooming open petal by petal — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one atan + cos + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./petal-bloom-unfurl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
      const petalCount = getParam(options, paramDefs, 'petalCount');
      const petalShape = getParam(options, paramDefs, 'petalShape');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');

      return {
        u_bloomPhase: bloomPhase,
        u_petalCount: petalCount,
        u_petalShape: petalShape,
        u_ringDensity: Math.fround(ringDensity * granularity), // granularity folded here
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
    const petalCount = getParam(options, paramDefs, 'petalCount');
    const petalShape = getParam(options, paramDefs, 'petalShape');
    const ringDensity = Math.fround(getParam(options, paramDefs, 'ringDensity') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    // Bloom envelope: 0.55..1.0 as bloomPhase swings, so petals breathe open.
    const bloom = 0.775 + 0.225 * Math.sin(bloomPhase);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const r = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Rose-curve petal silhouette, scaled by the bloom envelope.
        const lobe = Math.abs(Math.cos((petalCount * angle) / 2));
        const reach = petalShape * lobe * bloom;

        const idx = (y * width + x) * 4;
        if (r <= reach && reach > 0.0001) {
          // Petal index from the angular lobe, concentric ring band from radius.
          const petalIdx = Math.floor((angle / TWO_PI + 0.5) * petalCount);
          const ring = Math.floor((r / Math.max(reach, 0.0001)) * ringDensity);
          const bucketRaw = petalIdx + ring;
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
