/**
 * zellige-mosaic-shift.ts — zellige mosaic tile bands shifting (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * A hexagonal-skew mosaic grid (zellij tessera): each tile's polar wedge index
 * about its own center selects a palette tessera color, giving a faceted mosaic.
 * The wedge selection rotates via the host-resolved `mosaicShift` param so the
 * tesserae appear to cycle. The shader contains NO time math.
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

const PATTERN_NAME = 'zellige-mosaic-shift';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'mosaicShift',
    label: 'Mosaic Shift',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Mosaic tile density. Default 9 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'tileDensity',
    label: 'Tile Density',
    min: 2,
    max: 32,
    step: 0.5,
    defaultValue: 9,
  },
  // Tessera wedges per tile — the facet count of each mosaic piece.
  {
    type: 'slider',
    key: 'wedges',
    label: 'Tessera Wedges',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Row skew — staggers alternate rows for the zellij interlock.
  {
    type: 'slider',
    key: 'rowSkew',
    label: 'Row Skew',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  mosaicShift: {
    paramKey: 'mosaicShift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — mosaic tesserae cycle through palette[0..7]
export const zelligeMosaicShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Zellige Mosaic Shift',
  description: 'Faceted zellige tessera mosaic with wedge colors cycling',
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
    loadFragSource: () => import('./zellige-mosaic-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const mosaicShift = getParam(options, paramDefs, 'mosaicShift');
      const tileDensity = getParam(options, paramDefs, 'tileDensity');
      const wedges = getParam(options, paramDefs, 'wedges');
      const rowSkew = getParam(options, paramDefs, 'rowSkew');
      return {
        u_tileK: tileDensity * granularity,
        u_mosaicShift: mosaicShift,
        u_wedges: wedges,
        u_rowSkew: rowSkew,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileDensity = getParam(options, paramDefs, 'tileDensity');
    const tileK = tileDensity * granularity;
    const mosaicShift = getParam(options, paramDefs, 'mosaicShift');
    const wedges = getParam(options, paramDefs, 'wedges');
    const rowSkew = getParam(options, paramDefs, 'rowSkew');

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

        // Lattice coords; alternate rows staggered for the zellij interlock.
        const ly = uy * tileK;
        const row = Math.floor(ly);
        const rowOdd = ((row % 2) + 2) % 2;
        const lx = ux * tileK + rowOdd * rowSkew;

        const col = Math.floor(lx);
        // Local position within the tile, centered.
        const fx = lx - col - 0.5;
        const fy = ly - row - 0.5;

        // Polar wedge index about the tile center.
        const angle = Math.atan2(fy, fx);
        const wedge = Math.floor((angle / TWO_PI + 0.5) * wedges + mosaicShift);

        // Combine tile id + wedge so neighbouring tiles differ.
        const band = wedge + col + row;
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
