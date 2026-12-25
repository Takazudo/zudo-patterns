/**
 * bandhani-dot-bloom.ts — radial Bandhani (tie-dye) dot grid blooming outward
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, family indian-sea, batch basic-184 (pgen#2997).
 *
 * Bandhani is the Gujarati/Rajasthani tie-dye craft of tiny resist dots laid in
 * concentric rings. Here a polar dot lattice (rings × angular spokes) is colored
 * by ring index; a modulatable `bloomPhase` shifts the ring→palette mapping so
 * color bands ripple outward from the center. The shader contains NO time math —
 * `bloomPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'bandhani-dot-bloom';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base ring frequency across the short edge (rings per unit). Folded by
// granularity (busier = more rings). The dot radius / spoke count / ring color
// rate are structural sliders below.
const BASE_RING_FREQ = 9;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Outward bloom phase added to the ring→palette mapping. Host pre-resolves it
  // (resolveModulatedParams runs before buildUniforms/generate). NO time math in
  // the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'bloomPhase',
    label: 'Bloom Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Angular spoke count of the dot lattice.
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 18,
  },
  // Dot radius as a fraction of the cell half-size. Larger = fatter dots.
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.42,
  },
  // Palette bands per ring — how fast color cycles outward.
  {
    type: 'slider',
    key: 'ringColorRate',
    label: 'Ring Color Rate',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps bloomPhase by one full ring period per 4s loop,
 * so color bands ripple continuously outward and wrap seamlessly. Integer rate
 * guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  bloomPhase: {
    paramKey: 'bloomPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — dot rings cycle through palette[0..7]
export const bandhaniDotBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Bandhani Dot Bloom',
  description: 'Concentric tie-dye dot rings rippling color outward — minimal GPU cost',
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
    loadFragSource: () => import('./bandhani-dot-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
      const spokes = getParam(options, paramDefs, 'spokes');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      const ringColorRate = getParam(options, paramDefs, 'ringColorRate');

      return {
        u_ringFreq: BASE_RING_FREQ * granularity,
        u_bloomPhase: bloomPhase,
        u_spokes: spokes,
        u_dotSize: dotSize,
        u_ringColorRate: ringColorRate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringFreq = BASE_RING_FREQ * granularity;
    const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
    const spokes = getParam(options, paramDefs, 'spokes');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const ringColorRate = getParam(options, paramDefs, 'ringColorRate');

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

        // Polar lattice cell: ring index and angular spoke index.
        const ringF = radius * ringFreq;
        const ringIdx = Math.floor(ringF);
        const ang01 = angle / TWO_PI + 0.5;
        const spokeF = ang01 * spokes;

        // Local cell coords centered in (-0.5, 0.5].
        const ringFrac = ringF - ringIdx - 0.5;
        const spokeFrac = spokeF - Math.floor(spokeF) - 0.5;

        // Distance to cell center → round dot mask.
        const dd = Math.sqrt(ringFrac * ringFrac + spokeFrac * spokeFrac);

        const idx = (y * width + x) * 4;
        if (dd <= dotSize * 0.5) {
          const bandRaw = Math.floor(ringIdx * ringColorRate + bloomPhase);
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
