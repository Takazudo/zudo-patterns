/**
 * twinkling-star-field.ts — grid of stars that twinkle in/out (animated GLSL pattern)
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * Lays a centered cell grid over the canvas; each cell holds a 4-point star
 * glyph drawn via a distance metric. Per-cell brightness is a floor-bucketed
 * twinkle phase: `floor((hash + twinklePhase) * levels)` selects a palette
 * bucket, so stars cycle through palette bands as `twinklePhase` scrolls. The
 * shader has NO time math — `twinklePhase` is host-resolved per frame. Per-cell
 * hash uses the canonical hash22 (CPU mirror of lib/hash.glsl) so the CPU
 * generate() and the GPU u_modActive==0.0 branch byte-match.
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
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'twinkling-star-field';

const PALETTE_SIZE = 8;
const BASE_CELL = 48; // px per cell at granularity 1

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Host-resolved twinkle phase. Default 0 = static (Convention 2). NO time math.
  {
    type: 'slider',
    key: 'twinklePhase',
    label: 'Twinkle Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Star arm sharpness — higher = pointier star.
  {
    type: 'slider',
    key: 'starSharpness',
    label: 'Star Sharpness',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  // Star radius as fraction of half-cell.
  {
    type: 'slider',
    key: 'starRadius',
    label: 'Star Radius',
    min: 0.2,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.55,
  },
  // Number of twinkle brightness levels (palette buckets a star cycles through).
  {
    type: 'slider',
    key: 'twinkleLevels',
    label: 'Twinkle Levels',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at integer rate scrolls twinklePhase across one full level
 * cycle per 4s loop. Integer rate guarantees a seamless return to the start.
 */
const defaultModulations: Record<string, ParamModulation> = {
  twinklePhase: {
    paramKey: 'twinklePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — stars cycle through palette[0..7]
export const twinklingStarField: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Twinkling Star Field',
  description: 'Grid of stars twinkling through palette bands — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': per-pixel cell math + one hash22, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./twinkling-star-field.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const twinklePhase = getParam(options, paramDefs, 'twinklePhase');
      const starSharpness = getParam(options, paramDefs, 'starSharpness');
      const starRadius = getParam(options, paramDefs, 'starRadius');
      const twinkleLevels = getParam(options, paramDefs, 'twinkleLevels');
      // Same fold order as generate(): cell shrinks with granularity.
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_twinklePhase: twinklePhase,
        u_starSharpness: starSharpness,
        u_starRadius: starRadius,
        u_twinkleLevels: twinkleLevels,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const twinklePhase = getParam(options, paramDefs, 'twinklePhase');
    const starSharpness = getParam(options, paramDefs, 'starSharpness');
    const starRadius = getParam(options, paramDefs, 'starRadius');
    const twinkleLevels = getParam(options, paramDefs, 'twinkleLevels');

    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgr, bgg, bgb] = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Cell index (floor) + local coords in [-0.5,0.5].
        const gx = x / cell;
        const gy = y / cell;
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci - 0.5;
        const ly = gy - cj - 0.5;

        // Per-cell hash (canonical parity hash). Channel 0 = twinkle offset.
        const [h0] = hash22(ci, cj);

        // 4-point star distance metric: |x|^p + |y|^p style sharpened diamond.
        const ax = Math.abs(lx);
        const ay = Math.abs(ly);
        const d = Math.pow(
          Math.pow(ax, starSharpness) + Math.pow(ay, starSharpness),
          1 / starSharpness,
        );

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (d < starRadius * 0.5) {
          // Floor-bucket twinkle: phase scrolls through brightness levels.
          const t = h0 + twinklePhase;
          const levelRaw = Math.floor((t - Math.floor(t)) * twinkleLevels);
          const bucketRaw = (levelRaw % PALETTE_SIZE) + 1;
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const safe = bucket === 0 ? 1 : bucket;
          [r, g, b] = colors[safe];
        }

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
