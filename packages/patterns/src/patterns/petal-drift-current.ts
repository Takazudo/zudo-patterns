/**
 * petal-drift-current.ts — petals drifting on a current (animated GLSL pattern).
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * A lattice of petal blobs drifts horizontally; each row scrolls by
 * `driftPhase` plus a per-row stagger, and rows wrap seamlessly (the cell index
 * is taken modulo, so a petal exiting the right edge re-enters at the left). A
 * pixel is "petal" when its distance to the nearest cell center is within an
 * elliptical petal radius. Palette band cycles by row. NO time math —
 * `driftPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'petal-drift-current';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Petal rows down the field.
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 7,
  },
  // Petals per row.
  {
    type: 'slider',
    key: 'cols',
    label: 'Columns',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  // Petal radius (fraction of a cell).
  {
    type: 'slider',
    key: 'petalSize',
    label: 'Petal Size',
    min: 0.1,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Vertical squash so blobs read as petals, not circles.
  {
    type: 'slider',
    key: 'squash',
    label: 'Squash',
    min: 0.4,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.7,
  },
  // B-type granularity — folds into the petal columns.
  granularityParam(),
];

/**
 * Sawtooth LFO ramps driftPhase across exactly one cell-width per 4s loop; the
 * wrap-around cell indexing makes the drift seamless at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — petal rows cycle through palette[0..7]
export const petalDriftCurrent: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Petal Drift Current',
  description: 'Petals drifting on a gentle current — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of distance/arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./petal-drift-current.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const rows = getParam(options, paramDefs, 'rows');
      const cols = getParam(options, paramDefs, 'cols');
      const petalSize = getParam(options, paramDefs, 'petalSize');
      const squash = getParam(options, paramDefs, 'squash');

      return {
        u_rows: rows,
        u_cols: Math.fround(cols * granularity), // granularity folded here
        u_driftPhase: driftPhase,
        u_petalSize: petalSize,
        u_squash: squash,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rows = getParam(options, paramDefs, 'rows');
    const cols = Math.fround(getParam(options, paramDefs, 'cols') * granularity);
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const petalSize = getParam(options, paramDefs, 'petalSize');
    const squash = getParam(options, paramDefs, 'squash');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / height) * rows;
      const rowF = Math.floor(gy);
      const fy = gy - rowF - 0.5;
      // Per-row drift: phase plus a stagger so rows don't move in lockstep.
      const rowDrift = driftPhase + rowF * 0.37;
      for (let x = 0; x < width; x++) {
        const gx = (x / width) * cols + rowDrift;
        const colF = Math.floor(gx);
        const fx = gx - colF - 0.5;

        // Elliptical petal distance (squash flattens it vertically).
        const d = Math.sqrt(fx * fx + (fy / squash) * (fy / squash));

        const bucketRaw = rowF;
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (d <= petalSize) {
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
