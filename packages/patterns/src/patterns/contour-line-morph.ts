/**
 * contour-line-morph.ts — topographic contour lines that morph/migrate
 * (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Builds a smooth scalar height field from a few summed sinusoids, then buckets
 * it into palette bands. The modulatable `morphPhase` carrier shifts the field
 * level, so the contour bands appear to migrate like a morphing terrain map.
 * The shader contains NO time math — `morphPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'contour-line-morph';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved level shift. Default 0 = static.
  {
    type: 'slider',
    key: 'morphPhase',
    label: 'Morph Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Field frequency (number of waves across the canvas).
  {
    type: 'slider',
    key: 'freq',
    label: 'Frequency',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // Number of contour bands the field is quantized into.
  {
    type: 'slider',
    key: 'levels',
    label: 'Levels',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  // Contour line thickness (fraction of a band).
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.02,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  morphPhase: {
    paramKey: 'morphPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band cycle per loop → seamless migration
  },
};

// scheme-mode: indexed — contour bands cycle through palette[0..7]
export const contourLineMorph: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Contour Line Morph',
  description: 'Topographic contour bands that migrate like a morphing terrain map',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few sin() + a floor() bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./contour-line-morph.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const morphPhase = getParam(options, paramDefs, 'morphPhase');
      const freq = getParam(options, paramDefs, 'freq');
      const levels = getParam(options, paramDefs, 'levels');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      return {
        u_freq: Math.fround(freq * granularity),
        u_morphPhase: morphPhase,
        u_levels: levels,
        u_lineWidth: lineWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const morphPhase = getParam(options, paramDefs, 'morphPhase');
    const levels = getParam(options, paramDefs, 'levels');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const freq = Math.fround(getParam(options, paramDefs, 'freq') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = Math.fround((y - height / 2) / shortEdge);
      for (let x = 0; x < width; x++) {
        const ux = Math.fround((x - width / 2) / shortEdge);

        // Smooth height field: sum of a few sinusoids. Same order as .frag.
        const s1 = Math.fround(Math.sin(Math.fround(ux * freq * TWO_PI)));
        const s2 = Math.fround(Math.sin(Math.fround(uy * freq * TWO_PI)));
        const s3 = Math.fround(
          Math.sin(Math.fround(Math.fround(ux + uy) * Math.fround(freq * 0.7) * TWO_PI)),
        );
        // height in roughly [0,1] after normalization.
        const h = Math.fround(
          Math.fround(Math.fround(s1 + s2 + s3) * Math.fround(1 / 6)) + 0.5,
        );

        // Quantize to levels, shifted by morphPhase.
        const scaled = Math.fround(Math.fround(h + morphPhase) * levels);
        const band = Math.floor(scaled);
        const frac = Math.fround(scaled - band);

        // Contour line where the band fraction is near 0.
        const onLine = frac < lineWidth ? 1 : 0;

        // Bucket selection — mirrors the .frag. Line uses palette[1]; fills
        // cycle palette[2..7] (6 colors) by band index.
        let bucket: number;
        if (onLine) {
          bucket = 1;
        } else {
          bucket = (((band % 6) + 6) % 6) + 2;
        }

        const cr = colors[bucket][0];
        const cg = colors[bucket][1];
        const cb = colors[bucket][2];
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
