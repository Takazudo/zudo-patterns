/**
 * error-diffusion-crawl.ts — crawling error-diffusion speckle (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * An error-diffusion-style speckle field (hashed per dither-cell against a
 * smooth gradient) whose sampling origin crawls diagonally with a host-resolved
 * `crawlPhase`, so the speckle appears to march. NO time math in the shader —
 * `crawlPhase` is host-resolved per frame. At crawlPhase=0 (neutral) GPU and
 * CPU outputs match pixel-for-pixel.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'error-diffusion-crawl';

const PALETTE_SIZE = 8;
const BASE_CELL = 5; // base speckle cell size in px (folded by granularity)

// Deterministic 2D hash → [0,1). Mirrors hash01() in the .frag exactly.
function hash01(ix: number, iy: number): number {
  const s = Math.sin(ix * 12.9898 + iy * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'crawlPhase',
    label: 'Crawl Phase',
    min: -64,
    max: 64,
    step: 0.1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'coverage',
    label: 'Coverage',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.45,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  crawlPhase: {
    paramKey: 'crawlPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [16], // crawl 16 cells per loop → seamless march
  },
};

// scheme-mode: indexed — speckle ink uses palette[7] over palette[0] (bg).
export const errorDiffusionCrawl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Error Diffusion Crawl',
  description: 'Crawling error-diffusion speckle marching diagonally',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one hash + gradient compare per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./error-diffusion-crawl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const crawlPhase = getParam(options, paramDefs, 'crawlPhase');
      const coverage = getParam(options, paramDefs, 'coverage');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_crawlPhase: Math.fround(crawlPhase),
        u_coverage: Math.fround(coverage),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const crawlPhase = getParam(options, paramDefs, 'crawlPhase');
    const coverage = getParam(options, paramDefs, 'coverage');
    const cell = BASE_CELL / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const shortEdge = Math.min(width, height);
    const ink = colors[7];
    const bg = colors[0];

    for (let y = 0; y < height; y++) {
      const cy = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const cx = Math.floor(x / cell);

        // Crawl the speckle origin diagonally by the host-resolved phase.
        const h = hash01(cx + crawlPhase, cy + crawlPhase);
        // Smooth diagonal gradient drives the dither density.
        const grad = ((cx * cell) + (cy * cell)) / (shortEdge * 2);
        const localCov = coverage + (grad - 0.5) * 0.6;

        const on = h < localCov ? 1 : 0;
        const c = on ? ink : bg;

        const idx = (y * width + x) * 4;
        data[idx] = c[0];
        data[idx + 1] = c[1];
        data[idx + 2] = c[2];
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
