/**
 * newsprint-flicker.ts — flickering newsprint dot grid (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * A fine newsprint halftone grid whose per-cell dot coverage flickers with a
 * host-resolved `flickerPhase` modulated by a per-cell hash, so the print
 * appears to scintillate like cheap newsprint. NO time math in the shader —
 * `flickerPhase` is host-resolved per frame. At flickerPhase=0 (neutral) GPU
 * and CPU outputs match pixel-for-pixel.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'newsprint-flicker';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 7; // base newsprint cell size in px (folded by granularity)

// Deterministic 2D hash → [0,1). Mirrors hash01() in the .frag exactly.
function hash01(ix: number, iy: number): number {
  const s = Math.sin(ix * 269.5 + iy * 183.3) * 43758.5453;
  return s - Math.floor(s);
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flickerPhase',
    label: 'Flicker Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'flickerDepth',
    label: 'Flicker Depth',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flickerPhase: {
    paramKey: 'flickerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — newsprint ink uses palette[6] over palette[0] (bg).
export const newsprintFlicker: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Newsprint Flicker',
  description: 'Fine newsprint halftone grid that scintillates',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one hash + length() + threshold per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./newsprint-flicker.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flickerPhase = getParam(options, paramDefs, 'flickerPhase');
      const flickerDepth = getParam(options, paramDefs, 'flickerDepth');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_flickerPhase: Math.fround(flickerPhase),
        u_flickerDepth: Math.fround(flickerDepth),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flickerPhase = getParam(options, paramDefs, 'flickerPhase');
    const flickerDepth = getParam(options, paramDefs, 'flickerDepth');
    const cell = BASE_CELL / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const ink = colors[6];
    const bg = colors[0];
    const baseR = 0.55;

    for (let y = 0; y < height; y++) {
      const cy = Math.floor(y / cell);
      const localY = (y - cy * cell) / cell - 0.5;
      for (let x = 0; x < width; x++) {
        const cx = Math.floor(x / cell);
        const localX = (x - cx * cell) / cell - 0.5;

        const dist = Math.sqrt(localX * localX + localY * localY) * 2;
        // Per-cell hash makes each dot flicker out of phase with its neighbors.
        const cellHash = hash01(cx, cy);
        const radius = baseR + flickerDepth * Math.cos(flickerPhase + cellHash * TWO_PI);

        const c = dist <= radius ? ink : bg;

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
