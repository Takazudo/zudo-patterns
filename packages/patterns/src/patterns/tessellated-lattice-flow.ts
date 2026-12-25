/**
 * tessellated-lattice-flow.ts — interlaced tessellation lattice flowing (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * A repeating square lattice whose per-tile diagonal distance field reads as
 * interlocking arabesque tiles. The tile-edge band selects a palette color; the
 * whole field flows along the lattice diagonal via the host-resolved `flowOffset`
 * param so the tessellation appears to glide. The shader contains NO time math.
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

const PATTERN_NAME = 'tessellated-lattice-flow';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'flowOffset',
    label: 'Lattice Flow',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Lattice tile density. Default 8 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'latticeDensity',
    label: 'Lattice Density',
    min: 2,
    max: 32,
    step: 0.5,
    defaultValue: 8,
  },
  // Number of concentric edge bands per tile (tile interlace ring count).
  {
    type: 'slider',
    key: 'edgeBands',
    label: 'Edge Bands',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // Diamond vs square tile blend — 0 = square chebyshev, 1 = diamond manhattan.
  {
    type: 'slider',
    key: 'diamondMix',
    label: 'Diamond Mix',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowOffset: {
    paramKey: 'flowOffset',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// Per-tile interlace metric — blend of chebyshev (square) and manhattan (diamond).
function tileMetric(fx: number, fy: number, diamondMix: number): number {
  const cx = Math.abs(fx - 0.5);
  const cy = Math.abs(fy - 0.5);
  const cheb = Math.max(cx, cy);
  const manh = (cx + cy) * 0.70710678;
  return cheb * (1 - diamondMix) + manh * diamondMix;
}

// scheme-mode: indexed — tile edge bands cycle through palette[0..7]
export const tessellatedLatticeFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tessellated Lattice Flow',
  description: 'Interlocking arabesque tile lattice flowing along the diagonal',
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
    loadFragSource: () => import('./tessellated-lattice-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowOffset = getParam(options, paramDefs, 'flowOffset');
      const latticeDensity = getParam(options, paramDefs, 'latticeDensity');
      const edgeBands = getParam(options, paramDefs, 'edgeBands');
      const diamondMix = getParam(options, paramDefs, 'diamondMix');
      return {
        u_latticeK: latticeDensity * granularity,
        u_flowOffset: flowOffset,
        u_edgeBands: edgeBands,
        u_diamondMix: diamondMix,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const latticeDensity = getParam(options, paramDefs, 'latticeDensity');
    const latticeK = latticeDensity * granularity;
    const flowOffset = getParam(options, paramDefs, 'flowOffset');
    const edgeBands = getParam(options, paramDefs, 'edgeBands');
    const diamondMix = getParam(options, paramDefs, 'diamondMix');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge;

        // Flow shifts the lattice along the diagonal before tiling.
        const lx = ux * latticeK + flowOffset;
        const ly = uy * latticeK + flowOffset;

        const fx = lx - Math.floor(lx);
        const fy = ly - Math.floor(ly);

        const metric = tileMetric(fx, fy, diamondMix);
        // Concentric edge band index within the tile.
        const band = Math.floor(metric * 2 * edgeBands);
        const bucketRaw = band;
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
