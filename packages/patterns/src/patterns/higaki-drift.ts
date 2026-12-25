/**
 * higaki-drift.ts — Japanese cypress-fence weave (檜垣 / higaki) zigzag plaited
 * fence with a diagonal weave drift (animated GLSL pattern).
 *
 * Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032).
 *
 * Higaki (檜垣) is the cypress-bark fence weave — interlaced strips that form a
 * bold zigzag (triangle-wave) chevron lattice. Each plaited band cycles a palette
 * color; a host-resolved `drift` phase slides the weave diagonally so the fence
 * appears to drift. The shader contains NO time math — `drift` is host-resolved
 * per frame; default 0 = static.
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

const PATTERN_NAME = 'higaki-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'drift',
    label: 'Weave Drift',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'band',
    label: 'Band Width',
    min: 12,
    max: 96,
    step: 1,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'zig',
    label: 'Zigzag Steepness',
    min: 0.3,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `drift` across one full band period per 4s loop,
 * sliding the zigzag weave diagonally. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  drift: {
    paramKey: 'drift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — zigzag fence bands cycle through palette[0..7]
export const higakiDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Higaki Drift',
  description: 'Zigzag plaited cypress-fence weave drifting diagonally',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a triangle-wave + floor()/mod() per pixel, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./higaki-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const drift = getParam(options, paramDefs, 'drift');
      const band = getParam(options, paramDefs, 'band');
      const zig = getParam(options, paramDefs, 'zig');
      return {
        u_drift: drift,
        u_band: band / granularity,
        u_zig: zig,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const band = getParam(options, paramDefs, 'band') / granularity;
    const drift = getParam(options, paramDefs, 'drift');
    const zig = getParam(options, paramDefs, 'zig');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const bw = Math.max(band, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / bw;
      for (let x = 0; x < width; x++) {
        const u = x / bw;
        // Triangle wave on x makes the zigzag chevron of a higaki fence;
        // drift carries the weave along the band axis.
        const tri = Math.abs(((u % 2) + 2) % 2 - 1); // 0..1 zigzag
        const coord = v + zig * tri + drift;
        const bandRaw = Math.floor(coord);
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
