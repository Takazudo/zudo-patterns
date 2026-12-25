/**
 * sebka-diaper-scroll.ts — sebka diaper-net lozenge field scrolling (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * The sebka (sebqa) diaper-net is a rhombic lozenge lattice. Here a sheared
 * coordinate frame produces interlocking rhombi whose edge-distance band selects
 * a palette color; the whole net scrolls along its shear axis via the
 * host-resolved `scrollOffset` param. The shader contains NO time math.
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

const PATTERN_NAME = 'sebka-diaper-scroll';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'scrollOffset',
    label: 'Net Scroll',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Lozenge net density. Default 11 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'netDensity',
    label: 'Net Density',
    min: 2,
    max: 32,
    step: 0.5,
    defaultValue: 11,
  },
  // Lozenge shear — the rhombus slant of the diaper net.
  {
    type: 'slider',
    key: 'lozengeShear',
    label: 'Lozenge Shear',
    min: -1.5,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Edge band count per lozenge cell (concentric diaper rings).
  {
    type: 'slider',
    key: 'netBands',
    label: 'Net Bands',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scrollOffset: {
    paramKey: 'scrollOffset',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — diaper-net bands cycle through palette[0..7]
export const sebkaDiaperScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sebka Diaper Scroll',
  description: 'Rhombic sebka diaper-net lozenge field scrolling along its shear',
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
    loadFragSource: () => import('./sebka-diaper-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollOffset = getParam(options, paramDefs, 'scrollOffset');
      const netDensity = getParam(options, paramDefs, 'netDensity');
      const lozengeShear = getParam(options, paramDefs, 'lozengeShear');
      const netBands = getParam(options, paramDefs, 'netBands');
      return {
        u_netK: netDensity * granularity,
        u_scrollOffset: scrollOffset,
        u_lozengeShear: lozengeShear,
        u_netBands: netBands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const netDensity = getParam(options, paramDefs, 'netDensity');
    const netK = netDensity * granularity;
    const scrollOffset = getParam(options, paramDefs, 'scrollOffset');
    const lozengeShear = getParam(options, paramDefs, 'lozengeShear');
    const netBands = getParam(options, paramDefs, 'netBands');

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

        // Sheared lattice + scroll along the shear axis.
        const sx = (ux + uy * lozengeShear) * netK + scrollOffset;
        const sy = (uy - ux * lozengeShear) * netK + scrollOffset;

        // Rhombus edge-distance metric within the cell.
        const fx = Math.abs(sx - Math.floor(sx) - 0.5);
        const fy = Math.abs(sy - Math.floor(sy) - 0.5);
        const lozenge = fx + fy;

        // Concentric diaper-ring band index.
        const band = Math.floor(lozenge * netBands * 2);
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
