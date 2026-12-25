/**
 * constructivist-rotate — Constructivist composition of bold angular sectors and
 * radial bands rotating about an off-center hub (animated GLSL pattern).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * Russian Constructivist geometry: the plane is sliced into wide angular sectors
 * crossed by radial bands, each filled from the palette. A host-resolved
 * `rotPhase` turns the whole sector fan about the center so the bold diagonal
 * shapes rotate like an El Lissitzky poster in motion. The shader contains NO
 * time math.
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

const PATTERN_NAME = 'constructivist-rotate';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved rotation (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'rotPhase',
    label: 'Rotation Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of angular sectors. Default 7. Folded by granularity.
  {
    type: 'slider',
    key: 'sectors',
    label: 'Sectors',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 7,
  },
  // Number of radial bands. Default 4.
  {
    type: 'slider',
    key: 'bands',
    label: 'Radial Bands',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps rotPhase over one full revolution (2π) per 4s
 * loop. Integer rate + 2π depth → a full sector-fan turn is a whole number of
 * sector periods, so the composition returns to itself at the seam
 * (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  rotPhase: {
    paramKey: 'rotPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — sector/band cells cycle through palette[0..7]
export const constructivistRotate: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Constructivist Rotate',
  description: 'Constructivist angular sectors and radial bands rotating about the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': polar mapping + atan + a couple of arith ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./constructivist-rotate.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rotPhase = getParam(options, paramDefs, 'rotPhase');
      const sectors = getParam(options, paramDefs, 'sectors');
      const bands = getParam(options, paramDefs, 'bands');

      // Granularity folds into the sector count (busier composition).
      return {
        u_sectors: sectors * granularity,
        u_bands: bands,
        u_rotPhase: rotPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rotPhase = getParam(options, paramDefs, 'rotPhase');
    const sectors = getParam(options, paramDefs, 'sectors') * granularity;
    const bands = getParam(options, paramDefs, 'bands');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);
        // Rotate the sector fan.
        const ang01 = (angle - rotPhase) / TWO_PI + 0.5;

        // Integer sector + band indices.
        const sector = Math.floor(ang01 * sectors);
        const band = Math.floor(radius * bands);

        // Bold constructivist cell index — sector and band cross-mixed.
        const bucketRaw = sector * 3 + band * 2;
        const bucket = (((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE);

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
