/**
 * mandala-petal-turn.ts — radial mandala of angular petal segments whose color
 * rings turn/cycle (animated GLSL pattern).
 *
 * indian-sea family.
 *
 * A radial mandala is carved into angular petal segments laid in concentric
 * rings. Each petal cell is colored by ring index; a modulatable `turnPhase`
 * shifts the petal-ring→palette mapping so color appears to rotate around the
 * mandala. The shader contains NO time math — `turnPhase` is host-resolved per
 * frame.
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

const PATTERN_NAME = 'mandala-petal-turn';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base ring frequency across the short edge (rings per unit). Folded by
// granularity (busier = more rings). The petal count / petal width / ring color
// rate are structural sliders below.
const BASE_RING_FREQ = 7;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Turn phase added to the petal-ring→palette mapping. Host pre-resolves it
  // (resolveModulatedParams runs before buildUniforms/generate). NO time math in
  // the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'turnPhase',
    label: 'Turn Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Angular petal segment count of the mandala.
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 16,
  },
  // Petal width as a fraction of the cell half-size. Larger = fatter petals.
  {
    type: 'slider',
    key: 'petalWidth',
    label: 'Petal Width',
    min: 0.1,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.6,
  },
  // Palette bands per ring — how fast color cycles around the mandala.
  {
    type: 'slider',
    key: 'colorRate',
    label: 'Color Rate',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps turnPhase by one full ring period per 4s loop,
 * so the petal color rings turn continuously around the mandala and wrap
 * seamlessly. Integer rate guarantees the LFO returns to its start value at loop
 * end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  turnPhase: {
    paramKey: 'turnPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — petal rings cycle through palette[0..7]
export const mandalaPetalTurn: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mandala Petal Turn',
  description: 'Radial mandala of angular petals turning color around the center — minimal GPU cost',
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
    loadFragSource: () => import('./mandala-petal-turn.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const turnPhase = getParam(options, paramDefs, 'turnPhase');
      const petals = getParam(options, paramDefs, 'petals');
      const petalWidth = getParam(options, paramDefs, 'petalWidth');
      const colorRate = getParam(options, paramDefs, 'colorRate');

      return {
        u_ringFreq: BASE_RING_FREQ * granularity,
        u_turnPhase: turnPhase,
        u_petals: petals,
        u_petalWidth: petalWidth,
        u_colorRate: colorRate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringFreq = BASE_RING_FREQ * granularity;
    const turnPhase = getParam(options, paramDefs, 'turnPhase');
    const petals = getParam(options, paramDefs, 'petals');
    const petalWidth = getParam(options, paramDefs, 'petalWidth');
    const colorRate = getParam(options, paramDefs, 'colorRate');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br, bg, bb] = colors[0];

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Polar lattice cell: ring index and angular petal index.
        const ringF = radius * ringFreq;
        const ringIdx = Math.floor(ringF);
        const ang01 = angle / TWO_PI + 0.5;
        const petalF = ang01 * petals;

        // Angular fraction within the petal cell, centered in (-0.5, 0.5].
        const petalFrac = petalF - Math.floor(petalF) - 0.5;

        // Angular distance to petal center → wedge petal mask.
        const dd = Math.abs(petalFrac);

        const idx = (y * width + x) * 4;
        if (dd <= petalWidth * 0.5) {
          const bandRaw = Math.floor(ringIdx * colorRate + turnPhase);
          const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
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
