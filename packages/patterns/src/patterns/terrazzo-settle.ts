/**
 * terrazzo-settle.ts — settling terrazzo chips (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Tiles the plane into a grid of terrazzo chips and assigns each chip a palette
 * color from a per-cell hash, so the field reads as scattered stone fragments.
 * A host-resolved phase (`settlePhase`) advances the hashed color index so the
 * chips slowly re-settle into new colors. The shader contains NO time math.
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

const PATTERN_NAME = 'terrazzo-settle';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'settlePhase',
    label: 'Settle Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Terrazzo chip grid divisions. Default 9 ≡ old constant. Granularity-folded.
  {
    type: 'slider',
    key: 'chipDivisions',
    label: 'Chip Divisions',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  // Color spread — how many palette steps the hash spans. Default 7 ≡ old constant.
  {
    type: 'slider',
    key: 'colorSpread',
    label: 'Color Spread',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  settlePhase: {
    paramKey: 'settlePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE], // one full palette cycle per loop → seamless re-settle
  },
};

/** Deterministic 0..1 hash of two integers. Mirrors the .frag's hash21. */
function hash21(a: number, b: number): number {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

// scheme-mode: indexed — terrazzo chips cycle through palette[0..7]
export const terrazzoSettle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Terrazzo Settle',
  description: 'Scattered terrazzo chips that slowly re-settle into new colors — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor()s + one hash sin per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./terrazzo-settle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const settlePhase = getParam(options, paramDefs, 'settlePhase');
      const chipDivisions = getParam(options, paramDefs, 'chipDivisions');
      const colorSpread = getParam(options, paramDefs, 'colorSpread');

      return {
        u_chipDivisions: chipDivisions * granularity, // divisions + granularity folded
        u_settlePhase: settlePhase,
        u_colorSpread: colorSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const chipDivisions = getParam(options, paramDefs, 'chipDivisions');
    const chipK = chipDivisions * granularity;
    const settlePhase = getParam(options, paramDefs, 'settlePhase');
    const colorSpread = getParam(options, paramDefs, 'colorSpread');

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

        const col = Math.floor(px * chipK);
        const row = Math.floor(py * chipK);

        // Per-chip hashed color index, advanced by the settle phase.
        const h = hash21(col, row);
        const band = h * colorSpread + settlePhase;

        const bucketRaw = Math.floor(band);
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
