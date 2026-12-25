/**
 * peripheral-drift-rotate.ts — grid of sawtooth micro-gradients whose orientation rotates (animated GLSL pattern)
 *
 * Batch 281 — optical-illusions +5 (animated).
 *
 * A peripheral-drift illusion field: each grid cell carries a 4-step sawtooth
 * luminance micro-gradient (dark → light), arranged so adjacent cells alternate
 * orientation. A host-resolved phase param (`rotatePhase`) rotates every cell's
 * gradient axis, and the asymmetric luminance steps fool peripheral vision into
 * seeing illusory drift. The shader contains NO time math — `rotatePhase` is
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

const PATTERN_NAME = 'peripheral-drift-rotate';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Rotation of the per-cell gradient axis (radians).
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'rotatePhase',
    label: 'Rotate Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Cell size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 16,
    max: 120,
    step: 1,
    defaultValue: 48,
  },
  // Number of luminance steps in the sawtooth micro-gradient.
  {
    type: 'slider',
    key: 'steps',
    label: 'Steps',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps rotatePhase through one full 2π turn per 4s loop so the
 * gradient orientation spins continuously and wraps seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  rotatePhase: {
    paramKey: 'rotatePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — luminance steps cycle through palette[0..7]
export const peripheralDriftRotate: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Peripheral Drift Rotate',
  description: 'Grid of sawtooth micro-gradients whose orientation rotates',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': cell math + one cos/sin + dot + floor() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.1, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./peripheral-drift-rotate.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rotatePhase = getParam(options, paramDefs, 'rotatePhase');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const steps = getParam(options, paramDefs, 'steps');

      // Same fold order as generate(): cell shrinks as granularity grows.
      const cell = Math.fround(cellSize / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cell,
        u_steps: steps,
        u_rotatePhase: rotatePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rotatePhase = getParam(options, paramDefs, 'rotatePhase');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const steps = getParam(options, paramDefs, 'steps');

    const cell = Math.fround(cellSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cellX = Math.floor(x / cell);
        const cellY = Math.floor(y / cell);
        const localX = (x / cell) - Math.floor(x / cell) - 0.5;
        const localY = (y / cell) - Math.floor(y / cell) - 0.5;

        const base = (((cellX + cellY) % 2) + 2) % 2 === 1 ? 1.5707963 : 0;
        const ang = base + rotatePhase;
        const ax = Math.cos(ang);
        const ay = Math.sin(ang);

        const proj = localX * ax + localY * ay + 0.5;
        const stepRaw = Math.floor(proj * steps);
        const bucket = ((stepRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
