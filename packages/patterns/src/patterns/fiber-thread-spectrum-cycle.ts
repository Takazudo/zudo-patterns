/**
 * fiber-thread-spectrum-cycle.ts — vertical warp threads cycling through palette
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * Columns of warp threads each show a palette color; the `threadCycle` phase
 * rotates the per-column color index so the spectrum marches across the fabric.
 * Phase is host-resolved per frame — NO time math in the shader.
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

const PATTERN_NAME = 'fiber-thread-spectrum-cycle';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadCycle',
    label: 'Thread Cycle',
    min: 0,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'threadCount',
    label: 'Thread Count',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'weftDarken',
    label: 'Weft Darken',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.35,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  threadCycle: {
    paramKey: 'threadCycle',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [8], // one full palette wrap (PALETTE_SIZE) per loop → seamless
  },
};

// scheme-mode: indexed — warp threads cycle through palette[0..7]
export const fiberThreadSpectrumCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Fiber Thread Spectrum Cycle',
  description: 'Vertical warp threads marching through the full palette spectrum',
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
    loadFragSource: () => import('./fiber-thread-spectrum-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const threadCycle = getParam(options, paramDefs, 'threadCycle');
      const threadCount = getParam(options, paramDefs, 'threadCount');
      const weftDarken = getParam(options, paramDefs, 'weftDarken');
      return {
        u_threads: threadCount * granularity,
        u_threadCycle: threadCycle,
        u_weftDarken: weftDarken,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const threads = getParam(options, paramDefs, 'threadCount') * granularity;
    const threadCycle = getParam(options, paramDefs, 'threadCycle');
    const weftDarken = getParam(options, paramDefs, 'weftDarken');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / shortEdge;
      // Weft rows: alternate slight darkening to read as horizontal threads.
      const weftRow = Math.floor(v * threads);
      const weftShade = ((weftRow % 2) + 2) % 2 === 0 ? 1 : 1 - weftDarken;
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;

        const col = Math.floor(u * threads);
        // Per-column palette index, cycled by phase. Buckets 1..7 (skip bg 0).
        const cycledRaw = Math.floor(col + threadCycle);
        const bucket = 1 + (((cycledRaw % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1));

        const [cr, cg, cb] = colors[bucket % PALETTE_SIZE];
        const idx = (y * width + x) * 4;
        data[idx] = cr * weftShade;
        data[idx + 1] = cg * weftShade;
        data[idx + 2] = cb * weftShade;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
