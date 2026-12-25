/**
 * dot-color-cycle-grid.ts — animated GLSL pattern: grid dots cycling color
 *
 * Dots & Spots family, animated. A regular grid of solid dots whose palette
 * index marches around the 7 foreground colors. A host-resolved `cyclePhase`
 * offsets the per-cell base index, so the whole grid rolls through the palette
 * (NO time math in the shader).
 *
 * CPU/GPU parity is structural-exact: a regular lattice (no hash), same index
 * math, so the static frame (cyclePhase=0) matches the GPU u_modActive==0.0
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

const PATTERN_NAME = 'dot-color-cycle-grid';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1; // 7 foreground colors

const BASE_GRID_DIM = 12;

const paramDefs: ParamDef[] = [
  // Dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.1,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.34,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Palette-cycle offset (in fg-color steps). Host pre-resolves; NO time math.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'cyclePhase',
    label: 'Cycle Phase',
    min: -FG_COUNT,
    max: FG_COUNT,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=FG_COUNT ramps cyclePhase across exactly one
 * full palette cycle per 4s loop, so the colors march one period and wrap
 * seamlessly (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  cyclePhase: {
    paramKey: 'cyclePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FG_COUNT],
  },
};

// scheme-mode: indexed — grid dots cycle through palette[1..7]
export const dotColorCycleGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dot Color Cycle Grid',
  description: 'A grid of dots whose colors roll through the palette',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel single nearest-lattice-dot lookup + one mod().
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 3.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dot-color-cycle-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const cyclePhase = getParam(options, paramDefs, 'cyclePhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_cyclePhase: cyclePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const cyclePhase = getParam(options, paramDefs, 'cyclePhase');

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
        const dotX = (col + 0.5) * cell;
        const dotY = (row + 0.5) * cell;
        const dx = x - dotX;
        const dy = y - dotY;
        const distNorm = Math.sqrt(dx * dx + dy * dy) / cell;

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (distNorm < dotRadius) {
          const base = ((col + row) % FG_COUNT + FG_COUNT) % FG_COUNT;
          const shifted = base + cyclePhase;
          const ciRaw = ((Math.floor(shifted) % FG_COUNT) + FG_COUNT) % FG_COUNT;
          const ci = ciRaw + 1;
          const [fr, fg2, fb] = colors[ci];
          r = fr;
          g = fg2;
          b = fb;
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
