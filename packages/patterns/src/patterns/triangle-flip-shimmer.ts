/**
 * triangle-flip-shimmer.ts — flipping triangular grid (animated GLSL pattern)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * A square grid is split into two triangles per cell along alternating
 * diagonals. Each triangle gets a palette band from floor(cellSum + flipPhase),
 * so as `flipPhase` scrolls the triangles appear to flip/recolor in waves.
 * Integer floor-bucket math (no sin-hash) keeps CPU↔GPU byte parity robust.
 * The shader contains NO time math — `flipPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'triangle-flip-shimmer';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Band scroll added to the floor-bucket. Host-resolved per frame; default 0
  // = neutral static output (Convention 2). NO time math in the shader.
  {
    type: 'slider',
    key: 'flipPhase',
    label: 'Flip Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────
  // Number of triangle cells across the short edge. Drives the lattice scale.
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  // How fast the palette band advances per cell of column index.
  {
    type: 'slider',
    key: 'bandStep',
    label: 'Band Step',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  granularityParam(),
];

/**
 * One full palette cycle of flipPhase per 4s loop → seamless flip rush.
 * Integer rate guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flipPhase: {
    paramKey: 'flipPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — triangle bands cycle through palette[0..7]
export const triangleFlipShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Triangle Flip Shimmer',
  description: 'Triangular grid whose tiles flip and recolor in scrolling bands',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./triangle-flip-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flipPhase = getParam(options, paramDefs, 'flipPhase');
      const cellCount = getParam(options, paramDefs, 'cellCount');
      const bandStep = getParam(options, paramDefs, 'bandStep');
      // u_cellScale folds granularity (higher granularity = bigger cells = fewer).
      return {
        u_cellScale: Math.fround(cellCount / granularity),
        u_flipPhase: flipPhase,
        u_bandStep: bandStep,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flipPhase = getParam(options, paramDefs, 'flipPhase');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const bandStep = getParam(options, paramDefs, 'bandStep');

    // Same fold/order as buildUniforms for byte parity.
    const cellScale = Math.fround(cellCount / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * cellScale;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * cellScale;

        const cellX = Math.floor(ux);
        const cellY = Math.floor(uy);
        const lx = ux - cellX;
        const ly = uy - cellY;

        // Alternating diagonal per cell decides which triangle half we're in.
        const flipDiag = ((cellX + cellY) % 2 + 2) % 2;
        const tri = flipDiag === 0
          ? (lx + ly < 1 ? 0 : 1)
          : (lx < ly ? 0 : 1);

        const band = cellX * bandStep + cellY + tri + flipPhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
