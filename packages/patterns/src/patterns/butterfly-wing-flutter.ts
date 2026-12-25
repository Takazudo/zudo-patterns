/**
 * butterfly-wing-flutter.ts — a field of butterflies flapping (animated GLSL).
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * A lattice of butterflies; each cell is mirrored about its vertical center so
 * the two wings are symmetric. A modulatable `flutterPhase` compresses and
 * expands the horizontal coordinate (wing spread) so the wings flap open and
 * shut. Within a wing, a rose-curve threshold carves the wing silhouette and
 * concentric bands give wing-scale rings. A per-cell stagger desynchronises the
 * flapping. NO time math — `flutterPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'butterfly-wing-flutter';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'flutterPhase',
    label: 'Flutter Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Butterflies across the short edge.
  {
    type: 'slider',
    key: 'cells',
    label: 'Cells',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 5,
  },
  // Wing reach (fraction of a cell).
  {
    type: 'slider',
    key: 'wingReach',
    label: 'Wing Reach',
    min: 0.25,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.5,
  },
  // Flap amplitude (how much the wing spread compresses).
  {
    type: 'slider',
    key: 'flapAmp',
    label: 'Flap Amplitude',
    min: 0,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.4,
  },
  // Wing-scale ring band density.
  {
    type: 'slider',
    key: 'scaleBands',
    label: 'Scale Bands',
    min: 1,
    max: 10,
    step: 0.5,
    defaultValue: 4,
  },
  // B-type granularity — folds into the cell count.
  granularityParam(),
];

/**
 * Sine LFO flaps flutterPhase over one open→shut→open cycle per 4s loop; the
 * sine returns to its start at loop end so `loopable: true` holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flutterPhase: {
    paramKey: 'flutterPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — wings cycle through palette[0..7]
export const butterflyWingFlutter: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Butterfly Wing Flutter',
  description: 'A field of butterflies flapping their wings — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one atan + cos + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./butterfly-wing-flutter.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flutterPhase = getParam(options, paramDefs, 'flutterPhase');
      const cells = getParam(options, paramDefs, 'cells');
      const wingReach = getParam(options, paramDefs, 'wingReach');
      const flapAmp = getParam(options, paramDefs, 'flapAmp');
      const scaleBands = getParam(options, paramDefs, 'scaleBands');

      return {
        u_cells: Math.fround(cells * granularity), // granularity folded here
        u_flutterPhase: flutterPhase,
        u_wingReach: wingReach,
        u_flapAmp: flapAmp,
        u_scaleBands: scaleBands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = Math.fround(getParam(options, paramDefs, 'cells') * granularity);
    const flutterPhase = getParam(options, paramDefs, 'flutterPhase');
    const wingReach = getParam(options, paramDefs, 'wingReach');
    const flapAmp = getParam(options, paramDefs, 'flapAmp');
    const scaleBands = getParam(options, paramDefs, 'scaleBands');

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

        // Per-cell flap stagger so butterflies beat out of sync.
        const stagger = (cellX * 0.4 + cellY * 0.6) * TWO_PI;
        // Wing spread: flapping compresses |x| toward the body.
        const spread = 1 - flapAmp * (0.5 + 0.5 * Math.sin(flutterPhase + stagger));
        // Mirror about the vertical body axis: both wings symmetric.
        const wx = Math.abs(fx) / Math.max(spread, 0.0001);
        const wy = fy;

        const r = Math.sqrt(wx * wx + wy * wy);
        const angle = Math.atan2(wy, wx);
        // Two-lobe rose-curve wing silhouette (upper + lower wing).
        const lobe = Math.abs(Math.cos(angle));
        const reach = wingReach * (0.5 + 0.5 * lobe);

        const idx = (y * width + x) * 4;
        if (r <= reach && reach > 0.0001) {
          const band = Math.floor((r / Math.max(reach, 0.0001)) * scaleBands);
          const cellHash = (cellX * 3 + cellY * 9) % PALETTE_SIZE;
          const bucketRaw = band + cellHash;
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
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
