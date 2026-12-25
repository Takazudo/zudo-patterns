/**
 * charmeuse-satin-sheen-glide.ts — satin floats with a gliding specular sheen
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * Satin weave: long warp floats render as fine vertical bands. A broad specular
 * sheen band glides horizontally across the cloth, brightening the floats it
 * crosses. The `sheenGlide` phase is host-resolved per frame — NO time math.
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

const PATTERN_NAME = 'charmeuse-satin-sheen-glide';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sheenGlide',
    label: 'Sheen Glide',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'floatCount',
    label: 'Float Count',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'sheenSpread',
    label: 'Sheen Spread',
    min: 0.1,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sheenGlide: {
    paramKey: 'sheenGlide',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — satin floats cycle through palette[0..7]
export const charmeuseSatinSheenGlide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Charmeuse Satin Sheen Glide',
  description: 'Satin warp floats brightened by a gliding specular sheen band',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./charmeuse-satin-sheen-glide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sheenGlide = getParam(options, paramDefs, 'sheenGlide');
      const floatCount = getParam(options, paramDefs, 'floatCount');
      const sheenSpread = getParam(options, paramDefs, 'sheenSpread');
      return {
        u_floats: floatCount * granularity,
        u_sheenGlide: sheenGlide,
        u_sheenSpread: sheenSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const floats = getParam(options, paramDefs, 'floatCount') * granularity;
    const sheenGlide = getParam(options, paramDefs, 'sheenGlide');
    const sheenSpread = getParam(options, paramDefs, 'sheenSpread');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;

        const col = Math.floor(u * floats);
        // Alternating fine vertical floats.
        const baseBucket = ((col % 2) + 2) % 2 === 0 ? 1 : 2;

        // Sheen band centered at sheenGlide, wrapping in u.
        const fu = ((u % 1) + 1) % 1;
        const du = Math.abs(fu - sheenGlide);
        const dist = Math.min(du, 1 - du);
        const lit = dist < sheenSpread ? 1 : 0;

        const bucket = lit === 1 ? 6 : baseBucket;

        const [cr, cg, cb] = colors[bucket % PALETTE_SIZE];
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
