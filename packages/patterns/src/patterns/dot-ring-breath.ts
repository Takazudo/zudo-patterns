/**
 * dot-ring-breath.ts — animated GLSL pattern: breathing dot rings
 *
 * Dots & Spots family, animated. Concentric rings of dots centered on the
 * canvas; the whole set of rings breathes — radii expand and contract in unison
 * while dots fade as they reach the outer edge. A pixel is lit when its polar
 * radius lands near a ring band AND its polar angle lands near a dot slot.
 * Motion is host-resolved via `breathePhase` (NO time math in the shader).
 *
 * CPU/GPU parity: deterministic polar math (no hash); the static frame matches
 * the GPU u_modActive==0.0 branch.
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

const PATTERN_NAME = 'dot-ring-breath';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

// Base number of rings packed into the half-diagonal. Granularity scales this.
const BASE_RING_COUNT = 7;

const paramDefs: ParamDef[] = [
  // Dots per ring (angular slot count). Scaled up for outer rings.
  {
    type: 'slider',
    key: 'dotsPerRing',
    label: 'Dots Per Ring',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  // Dot size as fraction of the ring spacing.
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Breathing amplitude — how far ring radii expand/contract.
  {
    type: 'slider',
    key: 'breatheAmount',
    label: 'Breathe Amount',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global breathe phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps breathePhase one full cycle per 4s loop,
 * so the rings inhale and exhale once and return to their start at the loop
 * boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — bg + fg concentric dot rings breathing from center
export const dotRingBreath: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dot Ring Breath',
  description: 'Concentric rings of dots breathing in and out from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel polar transform + ring/angle band test, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 4.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dot-ring-breath.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotsPerRing = getParam(options, paramDefs, 'dotsPerRing');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      const breatheAmount = getParam(options, paramDefs, 'breatheAmount');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');

      return {
        u_ringCount: Math.max(1, Math.round(BASE_RING_COUNT * granularity)),
        u_dotsPerRing: dotsPerRing,
        u_dotSize: dotSize,
        u_breatheAmount: breatheAmount,
        u_breathePhase: breathePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = Math.max(1, Math.round(BASE_RING_COUNT * granularity));
    const dotsPerRing = getParam(options, paramDefs, 'dotsPerRing');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const breatheAmount = getParam(options, paramDefs, 'breatheAmount');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.sqrt(cx * cx + cy * cy);
    const ringSpacing = maxR / ringCount;
    const breathe = 1 + breatheAmount * Math.cos(breathePhase);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const radius = Math.sqrt(dx * dx + dy * dy);
        const angle = Math.atan2(dy, dx) / TWO_PI + 0.5; // [0,1)

        // Which breathing ring is this pixel near?
        const ringPos = radius / (ringSpacing * breathe);
        const ringIdx = Math.round(ringPos);
        const ringDelta = Math.abs(ringPos - ringIdx); // 0 at ring center

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (ringIdx >= 1 && ringDelta < dotSize) {
          // Angular dot slots — inner rings get fewer dots so spacing is even.
          const slots = Math.max(3, Math.round(dotsPerRing * (ringIdx / ringCount)));
          const slotPos = angle * slots;
          const slotDelta = Math.abs(slotPos - Math.round(slotPos));
          if (slotDelta < dotSize) {
            const radial = 1 - ringDelta / dotSize;
            const angular = 1 - slotDelta / dotSize;
            const fade = 1 - ringIdx / (ringCount + 1); // dim toward edge
            const lit = radial * angular * fade;
            const ci = 1 + (((ringIdx * 7) % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1);
            const [fr, fg2, fb] = colors[ci];
            r = bgR + (fr - bgR) * lit;
            g = bgG + (fg2 - bgG) * lit;
            b = bgB + (fb - bgB) * lit;
          }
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
