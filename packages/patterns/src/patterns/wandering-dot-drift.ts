/**
 * wandering-dot-drift.ts — animated GLSL pattern: dots orbiting cell centers
 *
 * Dots & Spots family, animated. Each dot on a regular lattice wanders in a
 * small circular orbit around its cell center, with a per-cell phase offset so
 * neighbouring dots drift out of step — a gentle wandering field. Motion is
 * host-resolved via `driftPhase` (NO time math in the shader).
 *
 * CPU/GPU parity is structural-exact: a regular lattice (no hash), same orbit
 * math, so the static frame (driftPhase=0) matches the GPU u_modActive==0.0
 * branch.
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

const PATTERN_NAME = 'wandering-dot-drift';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 11;

const paramDefs: ParamDef[] = [
  // Dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.08,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.2,
  },
  // Orbit radius as a fraction of the cell (how far each dot wanders).
  {
    type: 'slider',
    key: 'orbitRadius',
    label: 'Orbit Radius',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global orbit phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps driftPhase one full orbit per 4s loop, so
 * every dot completes exactly one circle and returns to its start at the loop
 * boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — bg + fg dots wandering in small orbits
export const wanderingDotDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wandering Dot Drift',
  description: 'A grid of dots that wander in small circular orbits',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel single nearest-lattice-dot lookup + one sin/cos pair.
  perfScore: {
    reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 3.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wandering-dot-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const orbitRadius = getParam(options, paramDefs, 'orbitRadius');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_orbitRadius: orbitRadius,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const orbitRadius = getParam(options, paramDefs, 'orbitRadius');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / cell);
        const row = Math.floor(y / cell);
        const cellCx = (col + 0.5) * cell;
        const cellCy = (row + 0.5) * cell;

        const cellPhase = (col * 0.37 + row * 0.61) * TWO_PI;
        const ang = driftPhase + cellPhase;
        const ox = Math.cos(ang) * orbitRadius * cell;
        const oy = Math.sin(ang) * orbitRadius * cell;
        const dotX = cellCx + ox;
        const dotY = cellCy + oy;

        const dx = x - dotX;
        const dy = y - dotY;
        const distNorm = Math.sqrt(dx * dx + dy * dy) / cell;

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (distNorm < dotRadius) {
          const t = distNorm / Math.max(dotRadius, 1e-4);
          const ci =
            1 +
            ((((col * 5 + row * 9) % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) %
              (PALETTE_SIZE - 1));
          const [fr, fg2, fb] = colors[ci];
          const disc = 1 - t * t;
          r = bgR + (fr - bgR) * disc;
          g = bgG + (fg2 - bgG) * disc;
          b = bgB + (fb - bgB) * disc;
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
