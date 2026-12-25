/**
 * orbit-cluster-swirl.ts — animated GLSL pattern: orbiting dot clusters
 *
 * Dots & Spots family, animated. A lattice of cluster centers, each surrounded
 * by a small ring of satellite dots that orbit the center. As the host advances
 * `orbitPhase`, every satellite sweeps around its cluster. Motion is
 * host-resolved (NO time math in the shader).
 *
 * CPU/GPU parity is STRUCTURAL: CPU sine hash, GPU highp hash22() + u_seed;
 * orbit motion + appearance match, exact satellite count layout is regular.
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

const PATTERN_NAME = 'orbit-cluster-swirl';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 6;
// Satellites per cluster. Hardcoded structural constant (loop bound in CPU+GPU).
const SATELLITES = 5;

const paramDefs: ParamDef[] = [
  // Satellite dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.04,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.09,
  },
  // Orbit radius (satellite distance from cluster center) as fraction of cell.
  {
    type: 'slider',
    key: 'orbitRadius',
    label: 'Orbit Radius',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Brightness of the cluster center dot relative to satellites.
  {
    type: 'slider',
    key: 'coreBrightness',
    label: 'Core Brightness',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global orbit phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps orbitPhase one full revolution per 4s
 * loop, so every satellite returns to its start at the loop boundary
 * (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Deterministic [0,1) hash — CPU sine hash (structural parity). */
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: semantic — bg + fg satellite dots orbiting lattice cluster cores
export const orbitClusterSwirl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orbit Cluster Swirl',
  description: 'Small dots orbiting lattice cluster centers in a slow swirl',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel 3x3 cluster scan, each evaluating SATELLITES dots.
  perfScore: {
    reference: { isolated_p75_ms: 4.0, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./orbit-cluster-swirl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const orbitRadius = getParam(options, paramDefs, 'orbitRadius');
      const coreBrightness = getParam(options, paramDefs, 'coreBrightness');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_orbitRadius: orbitRadius,
        u_coreBrightness: coreBrightness,
        u_orbitPhase: orbitPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const orbitRadius = getParam(options, paramDefs, 'orbitRadius');
    const coreBrightness = getParam(options, paramDefs, 'coreBrightness');
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;
    const dotPx = dotRadius * cell;
    const orbitPx = orbitRadius * cell;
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
        for (let cj = -1; cj <= 1; cj++) {
          for (let ci2 = -1; ci2 <= 1; ci2++) {
            const col = baseCol + ci2;
            const row = baseRow + cj;
            const ho = hash21(col + 3.7, row + 5.2);
            const hc = hash21(col + 7.3, row + 2.9);
            const spin = hash21(col + 1.9, row + 6.1) > 0.5 ? 1 : -1;
            const centerX = (col + 0.5) * cell;
            const centerY = (row + 0.5) * cell;
            const cdx = x - centerX;
            const cdy = y - centerY;
            const cdist = Math.sqrt(cdx * cdx + cdy * cdy) * invDot;

            const colorIdx = 1 + Math.floor(hc * (PALETTE_SIZE - 1));
            const [fr, fg2, fb] = colors[colorIdx];

            // Cluster core dot.
            if (cdist < 1) {
              const disc = (1 - cdist * cdist) * coreBrightness;
              accR = bgR + (fr - bgR) * disc;
              accG = bgG + (fg2 - bgG) * disc;
              accB = bgB + (fb - bgB) * disc;
            }

            // Orbiting satellites.
            for (let s = 0; s < SATELLITES; s++) {
              const base = (s / SATELLITES) * TWO_PI + ho * TWO_PI;
              const ang = base + spin * orbitPhase;
              const sx = centerX + Math.cos(ang) * orbitPx;
              const sy = centerY + Math.sin(ang) * orbitPx;
              const sdx = x - sx;
              const sdy = y - sy;
              const sdist = Math.sqrt(sdx * sdx + sdy * sdy) * invDot;
              if (sdist < 1) {
                const disc = 1 - sdist * sdist;
                accR = bgR + (fr - bgR) * disc;
                accG = bgG + (fg2 - bgG) * disc;
                accB = bgB + (fb - bgB) * disc;
              }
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
