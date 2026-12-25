/**
 * plaid-thread-drift.ts — woven plaid whose warp+weft threads drift diagonally
 * (animated GLSL pattern)
 *
 * Batch 278 — checks-plaids +5 (animated).
 *
 * Plaid is a sum of two perpendicular thread bands (warp at the base period,
 * weft at 1.5× the period) folded into a palette index. A host-resolved phase
 * (`driftPhase`) is added to BOTH band coordinates, so the whole weave drifts
 * along the diagonal. The shader contains NO time math — `driftPhase` is
 * host-resolved per frame (default 0 ⇒ static output matching the CPU
 * u_modActive==0.0 branch).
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

const PATTERN_NAME = 'plaid-thread-drift';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Diagonal drift offset (band units) added to both warp and weft. Host
  // resolves per frame; default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──────────────────────────────────
  // Thread period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'threadWidth',
    label: 'Thread Width',
    min: 6,
    max: 100,
    step: 1,
    defaultValue: 24,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps driftPhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE), so the weave drifts one full color period and wraps
 * seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — summed thread band cycles through palette[0..7].
export const plaidThreadDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Plaid Thread Drift',
  description: 'Woven plaid whose warp+weft threads drift along the diagonal',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor() + adds per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./plaid-thread-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const threadWidth = getParam(options, paramDefs, 'threadWidth');

      const threadScale = Math.fround(threadWidth / granularity);

      return {
        u_threadScale: threadScale,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const threadWidth = getParam(options, paramDefs, 'threadWidth');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const threadScale = Math.fround(threadWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Warp at base period, weft at 1.5× period; both drift by driftPhase.
        const warp = Math.floor(x / threadScale + driftPhase);
        const weft = Math.floor(y / (threadScale * 1.5) + driftPhase);
        const bandRaw = warp + weft;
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
