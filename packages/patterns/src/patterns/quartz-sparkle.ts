/**
 * quartz-sparkle.ts — twinkling quartz grid (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Tiles the plane into a grid of quartz cells, colors each by a banded sum of
 * its integer indices, then brightens cells whose hashed sparkle-coordinate
 * crosses a hard threshold — like glints catching the light across a quartz
 * surface. A host-resolved phase (`sparklePhase`) scrolls the sparkle coordinate
 * so the glints twinkle. The shader contains NO time math.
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

const PATTERN_NAME = 'quartz-sparkle';
const PALETTE_SIZE = 8;

// Hard sparkle brightness applied to cells above the threshold. Static, byte-stable.
const SPARKLE_GAIN = 1.6;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'sparklePhase',
    label: 'Sparkle Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Quartz cell grid divisions. Default 10 ≡ old constant. Granularity-folded.
  {
    type: 'slider',
    key: 'cellDivisions',
    label: 'Cell Divisions',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  // Fraction of cells that sparkle (lower = sparser glints). Default 0.35.
  {
    type: 'slider',
    key: 'sparkleDensity',
    label: 'Sparkle Density',
    min: 0.05,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.35,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sparklePhase: {
    paramKey: 'sparklePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

/** Deterministic 0..1 hash of two integers. Mirrors the .frag's hash21. */
function hash21(a: number, b: number): number {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

// scheme-mode: indexed — quartz cells cycle through palette[0..7]
export const quartzSparkle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Quartz Sparkle',
  description: 'A quartz grid whose glints twinkle across the surface — minimal GPU cost',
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
    loadFragSource: () => import('./quartz-sparkle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sparklePhase = getParam(options, paramDefs, 'sparklePhase');
      const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
      const sparkleDensity = getParam(options, paramDefs, 'sparkleDensity');

      return {
        u_cellDivisions: cellDivisions * granularity, // divisions + granularity folded
        u_sparklePhase: sparklePhase,
        u_sparkleDensity: sparkleDensity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const cellK = cellDivisions * granularity;
    const sparklePhase = getParam(options, paramDefs, 'sparklePhase');
    const sparkleDensity = getParam(options, paramDefs, 'sparkleDensity');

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

        const col = Math.floor(px * cellK);
        const row = Math.floor(py * cellK);

        // Base cell color from a banded index sum.
        const band = col + row;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Sparkle: hashed per-cell value scrolled by the phase; hard threshold.
        const h = hash21(col, row);
        const scintilla = h + sparklePhase - Math.floor(h + sparklePhase);
        const lit = scintilla < sparkleDensity ? SPARKLE_GAIN : 1;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, cr * lit);
        data[idx + 1] = Math.min(255, cg * lit);
        data[idx + 2] = Math.min(255, cb * lit);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
