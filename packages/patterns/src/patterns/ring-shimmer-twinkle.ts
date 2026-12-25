/**
 * ring-shimmer-twinkle.ts — concentric rings twinkling in brightness (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * Concentric ring bands about the canvas center, each bucketed into a palette
 * color with a hard floor(). Each ring's brightness shimmers on a per-ring
 * sine wave whose phase is offset by the ring index, then quantized into
 * discrete brightness levels (hard floor — byte-stable). A host-resolved phase
 * param (`shimmerPhase`, default 0) advances every ring's wave so the rings
 * twinkle in a travelling shimmer. NO time math — `shimmerPhase` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'ring-shimmer-twinkle';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Shimmer wave phase in turns added to every ring's wave. Host pre-resolves
  // per frame. NO time math in the shader. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of concentric ring bands across the short half-edge. Default 10.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 28,
    step: 1,
    defaultValue: 10,
  },
  // Discrete brightness levels each ring's shimmer is quantized into. Default 4.
  {
    type: 'slider',
    key: 'twinkleLevels',
    label: 'Twinkle Levels',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // Per-ring phase stagger (turns of wave offset between adjacent rings). Default 0.18.
  {
    type: 'slider',
    key: 'ringStagger',
    label: 'Ring Stagger',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.18,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 advances shimmerPhase by exactly one full wave per 4s
 * loop, so every ring completes one shimmer cycle and returns to its start
 * brightness. Integer rate guarantees a seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — ring bands cycle through palette[0..7]
export const ringShimmerTwinkle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ring Shimmer Twinkle',
  description: 'Concentric rings twinkling in a travelling brightness shimmer — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + a sin + a couple of floor ops per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ring-shimmer-twinkle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const twinkleLevels = getParam(options, paramDefs, 'twinkleLevels');
      const ringStagger = getParam(options, paramDefs, 'ringStagger');

      // ringScale = ringCount * granularity. Same fold order as generate() so
      // the static (u_modActive==0.0) branch byte-matches.
      return {
        u_ringScale: Math.fround(ringCount * granularity),
        u_shimmerPhase: shimmerPhase,
        u_twinkleLevels: twinkleLevels,
        u_ringStagger: ringStagger,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const ringScale = Math.fround(ringCount * granularity);
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const twinkleLevels = getParam(options, paramDefs, 'twinkleLevels');
    const ringStagger = getParam(options, paramDefs, 'ringStagger');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const halfEdge = shortEdge / 2;

    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = y - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x - width / 2;

        const r = Math.sqrt(px * px + py * py) / halfEdge;

        // Which ring band this pixel belongs to (hard floor — byte-stable).
        const ringRaw = Math.floor(r * ringScale);
        const bucket = ((ringRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Per-ring shimmer wave: phase staggered by ring index, advanced by phase.
        const wave = Math.sin((shimmerPhase + ringRaw * ringStagger) * TWO_PI);
        // Map [-1,1] → [0,1) brightness.
        const bright = wave * 0.5 + 0.5;

        // Quantize into discrete twinkle levels (hard floor — byte-stable).
        const level = Math.min(twinkleLevels - 1, Math.floor(bright * twinkleLevels));
        const t = (level + 1) / twinkleLevels;

        const fg = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = bg[0] + (fg[0] - bg[0]) * t;
        data[idx + 1] = bg[1] + (fg[1] - bg[1]) * t;
        data[idx + 2] = bg[2] + (fg[2] - bg[2]) * t;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
