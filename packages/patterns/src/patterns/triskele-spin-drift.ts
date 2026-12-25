/**
 * triskele-spin-drift.ts — triple-armed celtic triskele field whose spiral arms
 * drift angularly (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * Each lattice cell hosts a triskele (three-armed spiral). Pixels map to a local
 * polar coordinate about the cell centre; an `armCount`-fold angular fold plus a
 * log-spiral twist forms the arms. A host-resolved `spinPhase` rotates the whole
 * arm field so the triskeles appear to spin. The shader contains NO time math —
 * `spinPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'triskele-spin-drift';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Angular spin offset (in turns). Host pre-resolves; NO time math in shader.
  // Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ─
  // Triskele cells across the short edge.
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // Spiral arms per triskele (3 = classic triskele).
  {
    type: 'slider',
    key: 'armCount',
    label: 'Arm Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  // Log-spiral twist strength.
  {
    type: 'slider',
    key: 'twist',
    label: 'Twist',
    min: 0,
    max: 6,
    step: 0.1,
    defaultValue: 2.5,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps spinPhase by one full turn per 4s loop, so the
 * arm field rotates exactly 360° and wraps seamlessly (loopable:true). Integer
 * rate + unit depth guarantee a clean loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — arms + ground cycle through palette[0..7]
export const triskeleSpinDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Triskele Spin Drift',
  description: 'Triple-armed celtic triskeles whose spiral arms slowly spin',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./triskele-spin-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const cellCount = getParam(options, paramDefs, 'cellCount');
      const armCount = getParam(options, paramDefs, 'armCount');
      const twist = getParam(options, paramDefs, 'twist');
      return {
        u_cells: cellCount * granularity,
        u_spinPhase: spinPhase,
        u_armCount: armCount,
        u_twist: twist,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const cells = cellCount * granularity;
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const armCount = getParam(options, paramDefs, 'armCount');
    const twist = getParam(options, paramDefs, 'twist');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * cells;
      for (let x = 0; x < width; x++) {
        const u = (x / shortEdge) * cells;

        // Cell-local coordinate centred at (0.5, 0.5).
        const colF = Math.floor(u);
        const rowF = Math.floor(v);
        const lx = u - colF - 0.5;
        const ly = v - rowF - 0.5;

        const r = Math.sqrt(lx * lx + ly * ly);
        const ang = Math.atan2(ly, lx);

        // Log-spiral arm coordinate, rotated by the host-resolved spin.
        const spiral = ang + twist * r + spinPhase * TWO_PI;
        // Fold into armCount arms; band by radius for the spiral ridges.
        const armBand = Math.floor((spiral / TWO_PI) * armCount + r * cells);

        let bucket: number;
        if (r < 0.45) {
          bucket = ((armBand % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        } else {
          bucket = PALETTE_SIZE - 1; // ground between triskeles
        }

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
