/**
 * cell-membrane-pulse.ts — living cells with pulsing membranes (animated GLSL).
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * A lattice of cells; within each cell the distance to the nucleus (cell center)
 * defines a membrane shell. A modulatable `pulsePhase` swells and shrinks each
 * cell's membrane radius so the tissue appears to pulse with life. A staggered
 * per-cell phase offset makes neighbouring cells beat slightly out of sync,
 * giving an organic shimmer. Palette band from a per-cell hash. NO time math —
 * `pulsePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'cell-membrane-pulse';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Cells across the short edge.
  {
    type: 'slider',
    key: 'cells',
    label: 'Cells',
    min: 2,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  // Base membrane radius (fraction of a cell).
  {
    type: 'slider',
    key: 'membrane',
    label: 'Membrane Radius',
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.4,
  },
  // Pulse amplitude (how much the membrane swells).
  {
    type: 'slider',
    key: 'pulseAmp',
    label: 'Pulse Amplitude',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.12,
  },
  // Membrane shell thickness (fraction of a cell).
  {
    type: 'slider',
    key: 'shell',
    label: 'Shell Thickness',
    min: 0.03,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
  },
  // B-type granularity — folds into the cell count.
  granularityParam(),
];

/**
 * Sine LFO pulses pulsePhase over one full beat per 4s loop; the sine returns
 * to its start at loop end so `loopable: true` holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — cells cycle through palette[0..7]
export const cellMembranePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cell Membrane Pulse',
  description: 'Living cells whose membranes pulse with an organic shimmer — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + sin + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cell-membrane-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const cells = getParam(options, paramDefs, 'cells');
      const membrane = getParam(options, paramDefs, 'membrane');
      const pulseAmp = getParam(options, paramDefs, 'pulseAmp');
      const shell = getParam(options, paramDefs, 'shell');

      return {
        u_cells: Math.fround(cells * granularity), // granularity folded here
        u_pulsePhase: pulsePhase,
        u_membrane: membrane,
        u_pulseAmp: pulseAmp,
        u_shell: shell,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = Math.fround(getParam(options, paramDefs, 'cells') * granularity);
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const membrane = getParam(options, paramDefs, 'membrane');
    const pulseAmp = getParam(options, paramDefs, 'pulseAmp');
    const shell = getParam(options, paramDefs, 'shell');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / shortEdge) * cells;
      const cellY = Math.floor(gy);
      const fy = gy - cellY - 0.5;
      for (let x = 0; x < width; x++) {
        const gx = (x / shortEdge) * cells;
        const cellX = Math.floor(gx);
        const fx = gx - cellX - 0.5;

        const d = Math.sqrt(fx * fx + fy * fy);
        // Per-cell stagger so cells beat slightly out of phase.
        const stagger = (cellX * 0.5 + cellY * 0.3) * TWO_PI;
        const radius = membrane + pulseAmp * Math.sin(pulsePhase + stagger);
        // Membrane shell = annulus around the pulsing radius.
        const inShell = Math.abs(d - radius) <= shell;

        const cellHash = (cellX * 5 + cellY * 11) % PALETTE_SIZE;
        const bucket = ((cellHash % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (inShell) {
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
