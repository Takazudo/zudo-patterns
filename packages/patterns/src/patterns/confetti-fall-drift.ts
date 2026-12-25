/**
 * confetti-fall-drift.ts — animated GLSL pattern: confetti drift
 *
 * Dots & Spots family, animated. A field of small colored confetti dots falling
 * downward, each on its own column with a gentle horizontal sway and a varied
 * fall speed, wrapping vertically so the cascade loops seamlessly. Motion is
 * host-resolved via `fallPhase` (NO time math in the shader).
 *
 * CPU/GPU parity is STRUCTURAL: CPU sine hash, GPU highp hash22() + u_seed;
 * appearance + fall match, exact dot coords do not.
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

const PATTERN_NAME = 'confetti-fall-drift';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 9;

const paramDefs: ParamDef[] = [
  // Confetti dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.06,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.16,
  },
  // Horizontal sway amplitude as fraction of a cell.
  {
    type: 'slider',
    key: 'swayAmount',
    label: 'Sway Amount',
    min: 0,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.3,
  },
  // Spread of per-dot fall speed (0 = uniform, 1 = wide variance).
  {
    type: 'slider',
    key: 'speedSpread',
    label: 'Speed Spread',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global fall phase (0..1 wraps one cell of descent). Host pre-resolves; NO
  // time math. Default MUST be 0.
  {
    type: 'slider',
    key: 'fallPhase',
    label: 'Fall Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 ramps fallPhase across one full cell of
 * descent per 4s loop. The vertical wrap is at the cell boundary, so the
 * cascade returns exactly to its start at the loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  fallPhase: {
    paramKey: 'fallPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

/** Deterministic [0,1) hash — CPU sine hash (structural parity). */
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: semantic — bg + fg confetti dots cascading downward
export const confettiFallDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Confetti Fall Drift',
  description: 'Small colored confetti dots cascading downward with gentle sway',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel 3x3 lattice scan with falling+swaying confetti.
  perfScore: {
    reference: { isolated_p75_ms: 3.0, composite_4_p75_ms: 7.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./confetti-fall-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const swayAmount = getParam(options, paramDefs, 'swayAmount');
      const speedSpread = getParam(options, paramDefs, 'speedSpread');
      const fallPhase = getParam(options, paramDefs, 'fallPhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_swayAmount: swayAmount,
        u_speedSpread: speedSpread,
        u_fallPhase: fallPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const swayAmount = getParam(options, paramDefs, 'swayAmount');
    const speedSpread = getParam(options, paramDefs, 'speedSpread');
    const fallPhase = getParam(options, paramDefs, 'fallPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;
    const dotPx = dotRadius * cell;
    const invDot = 1 / dotPx;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const baseCol = Math.floor(x / cell);
        const baseRow = Math.floor(y / cell);

        let accR = bgR;
        let accG = bgG;
        let accB = bgB;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const col = baseCol + i;
            const row = baseRow + j;
            const hx = hash21(col + 0.5, row + 1.3);
            const ho = hash21(col + 3.7, row + 5.2);
            const hs = hash21(col + 9.1, row + 8.4);
            const hc = hash21(col + 7.3, row + 2.9);
            // Per-dot fall speed and home x within the cell.
            const speed = 1 + speedSpread * (hs - 0.5) * 2;
            // Descent fraction wraps in [0,1) so the column loops.
            const frac = ((fallPhase * speed + hx) % 1 + 1) % 1;
            const dotX = (col + 0.5 + Math.cos((frac + ho) * TWO_PI) * swayAmount) * cell;
            const dotY = (row + frac) * cell;
            const dx = x - dotX;
            const dy = y - dotY;
            const dist = Math.sqrt(dx * dx + dy * dy) * invDot;
            if (dist < 1) {
              const ci = 1 + Math.floor(hc * (PALETTE_SIZE - 1));
              const [fr, fg2, fb] = colors[ci];
              const disc = 1 - dist * dist;
              accR = bgR + (fr - bgR) * disc;
              accG = bgG + (fg2 - bgG) * disc;
              accB = bgB + (fb - bgB) * disc;
            }
          }
        }

        const idx = (y * width + x) * 4;
        data[idx] = accR;
        data[idx + 1] = accG;
        data[idx + 2] = accB;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
