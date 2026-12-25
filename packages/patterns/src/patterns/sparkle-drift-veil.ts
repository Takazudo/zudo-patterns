/**
 * sparkle-drift-veil.ts — drifting veil of sparkles (animated GLSL pattern).
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * A centered cell grid; each cell scatters a single sparkle at a hash-derived
 * sub-cell position (canonical hash22). Sparkles drift downward as the
 * host-resolved `driftPhase` scrolls the sampled grid row; per-sparkle
 * brightness is a floor-bucketed twinkle of a second hash channel. NO time math
 * in the shader. Hard floor() bucketing keeps the CPU/GPU static branch parity.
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
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'sparkle-drift-veil';

const PALETTE_SIZE = 8;
const BASE_CELL = 40;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Sparkle dot radius as fraction of cell.
  {
    type: 'slider',
    key: 'sparkleRadius',
    label: 'Sparkle Radius',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  // Fraction of cells that hold a sparkle (density threshold).
  {
    type: 'slider',
    key: 'sparkleDensity',
    label: 'Sparkle Density',
    min: 0.1,
    max: 1,
    step: 0.01,
    defaultValue: 0.6,
  },
  // Twinkle brightness levels.
  {
    type: 'slider',
    key: 'twinkleLevels',
    label: 'Twinkle Levels',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — sparkles cycle through palette[0..7]
export const sparkleDriftVeil: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sparkle Drift Veil',
  description: 'Drifting veil of twinkling sparkles — minimal GPU cost',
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
    loadFragSource: () => import('./sparkle-drift-veil.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const sparkleRadius = getParam(options, paramDefs, 'sparkleRadius');
      const sparkleDensity = getParam(options, paramDefs, 'sparkleDensity');
      const twinkleLevels = getParam(options, paramDefs, 'twinkleLevels');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_driftPhase: driftPhase,
        u_sparkleRadius: sparkleRadius,
        u_sparkleDensity: sparkleDensity,
        u_twinkleLevels: twinkleLevels,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const sparkleRadius = getParam(options, paramDefs, 'sparkleRadius');
    const sparkleDensity = getParam(options, paramDefs, 'sparkleDensity');
    const twinkleLevels = getParam(options, paramDefs, 'twinkleLevels');

    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgr, bgg, bgb] = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const gx = x / cell;
        // Drift rows downward by integer-shifting the sampled cell row.
        const gy = y / cell - driftPhase;
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci;
        const ly = gy - cj;

        // hash22 channel 0,1 = sparkle position; second hash for density+twinkle.
        const [hx, hy] = hash22(ci, cj);
        const [hd, ht] = hash22(ci + 17, cj + 91);

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (hd < sparkleDensity) {
          const dx = lx - hx;
          const dy = ly - hy;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < sparkleRadius) {
            const levelRaw = Math.floor(ht * twinkleLevels);
            const bucket = ((levelRaw % PALETTE_SIZE) + 1 + PALETTE_SIZE) % PALETTE_SIZE;
            const safe = bucket === 0 ? 1 : bucket;
            [r, g, b] = colors[safe];
          }
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
