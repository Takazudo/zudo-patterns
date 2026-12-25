/**
 * ikat-blur-march.ts — vertical ikat warp bands with feathered/blurred edges
 * whose color columns march sideways (animated GLSL pattern).
 *
 * Cultural Patterns family indian-sea.
 *
 * Ikat is the resist-dye weaving tradition where warp threads are bound and
 * dyed before weaving, giving each color band a characteristic feathered,
 * blurred edge from thread misalignment. Here vertical bands run the full
 * height; a deterministic sinusoidal displacement jitters each band boundary
 * (the feather), and a modulatable `marchPhase` shifts the band→palette
 * mapping so color columns march horizontally. The shader contains NO time
 * math — `marchPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'ikat-blur-march';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Feather frequency — how many sinusoidal wiggles per band height the warp
// edge displacement runs. Fixed by the ikat look; deterministic in CPU + GPU.
const FEATHER_FREQ = 3.0;

// Base vertical band count across the short edge. Folded by granularity (busier
// = more bands). Feather amplitude / sharpness / color rate are sliders below.
const BASE_BANDS = 9;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Horizontal march phase added to the band→palette mapping. Host pre-resolves
  // it (resolveModulatedParams runs before buildUniforms/generate). NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Sinusoidal edge displacement amplitude (in band units) — the ikat feather.
  {
    type: 'slider',
    key: 'featherAmp',
    label: 'Feather Amp',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // How crisp the band boundary is — higher = harder edge between columns.
  {
    type: 'slider',
    key: 'bandSharpness',
    label: 'Band Sharpness',
    min: 0.5,
    max: 8,
    step: 0.05,
    defaultValue: 3,
  },
  // Palette bands per warp column — how fast color cycles horizontally.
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
 * Sawtooth LFO at rate=1 ramps marchPhase by one full column period per 4s loop,
 * so the ikat color columns march horizontally and wrap seamlessly. Integer rate
 * guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — warp bands cycle through palette[0..7]
export const ikatBlurMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ikat Blur March',
  description: 'Vertical ikat warp bands with feathered edges marching color sideways — minimal GPU cost',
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
    loadFragSource: () => import('./ikat-blur-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');
      const featherAmp = getParam(options, paramDefs, 'featherAmp');
      const bandSharpness = getParam(options, paramDefs, 'bandSharpness');
      const colorRate = getParam(options, paramDefs, 'colorRate');

      return {
        u_bands: BASE_BANDS * granularity,
        u_marchPhase: marchPhase,
        u_featherAmp: featherAmp,
        u_bandSharpness: bandSharpness,
        u_colorRate: colorRate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bands = BASE_BANDS * granularity;
    const marchPhase = getParam(options, paramDefs, 'marchPhase');
    const featherAmp = getParam(options, paramDefs, 'featherAmp');
    const bandSharpness = getParam(options, paramDefs, 'bandSharpness');
    const colorRate = getParam(options, paramDefs, 'colorRate');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * bands;
      // Deterministic sinusoidal feather displacement — identical in the .frag.
      const feather = featherAmp * Math.sin(uy * FEATHER_FREQ * TWO_PI);
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * bands;

        // Displace the horizontal band coordinate by the feathered edge.
        const warpX = ux + feather;
        const colIdx = Math.floor(warpX);

        const idx = (y * width + x) * 4;
        const bandRaw = Math.floor(colIdx * colorRate + marchPhase);
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [cr, cg, cb] = colors[bucket];
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
