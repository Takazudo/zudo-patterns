/**
 * aurora-wash-flow.ts — flowing aurora curtain wash (animated GLSL pattern)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Stacks a few horizontally-scrolling sine waves into a vertical "curtain"
 * height field, then buckets that height into palette bands so soft luminous
 * ribbons sweep across the canvas. The wave phase (`flowPhase`) is host-resolved
 * per frame; default 0 ⇒ static. The shader contains NO time math.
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

const PATTERN_NAME = 'aurora-wash-flow';
const PALETTE_SIZE = 8;
const TWO_PI = Math.fround(Math.PI * 2);

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Horizontal wave frequency.
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Frequency',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2,
  },
  // Vertical band density of the curtain height field.
  {
    type: 'slider',
    key: 'curtainBands',
    label: 'Curtain Bands',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — aurora ribbons cycle through palette[0..7]
export const auroraWashFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Aurora Wash Flow',
  description: 'Soft luminous aurora ribbons sweeping across the canvas — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': three sin() + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./aurora-wash-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      const curtainBands = getParam(options, paramDefs, 'curtainBands');
      return {
        u_flowPhase: flowPhase,
        u_waveFreq: waveFreq,
        u_curtainBands: curtainBands,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');
    const curtainBands = getParam(options, paramDefs, 'curtainBands');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = Math.fround(Math.fround(y / shortEdge) * granularity);
      for (let x = 0; x < width; x++) {
        const ux = Math.fround(Math.fround(x / shortEdge) * granularity);

        // Stacked scrolling sine waves form the curtain height field.
        const wx = Math.fround(Math.fround(ux * waveFreq) + flowPhase);
        const s1 = Math.fround(Math.sin(Math.fround(wx * TWO_PI)));
        const s2 = Math.fround(
          Math.sin(Math.fround(Math.fround(wx * Math.fround(2.0)) * Math.PI)),
        );
        const wave = Math.fround(Math.fround(s1 * Math.fround(0.5)) + Math.fround(s2 * Math.fround(0.25)));

        // Curtain coordinate: vertical position offset by the wave.
        const h = Math.fround(Math.fround(uy + wave) * curtainBands);
        const f = Math.fround(h - Math.floor(h));

        const stop = Math.fround(f * PALETTE_SIZE);
        const i0 = Math.floor(stop) % PALETTE_SIZE;
        const i1 = (i0 + 1) % PALETTE_SIZE;
        const frac = Math.fround(stop - Math.floor(stop));

        const [r0, g0, b0] = colors[i0];
        const [r1, g1, b1] = colors[i1];

        const idx = (y * width + x) * 4;
        data[idx] = Math.fround(r0 + Math.fround(Math.fround(r1 - r0) * frac));
        data[idx + 1] = Math.fround(g0 + Math.fround(Math.fround(g1 - g0) * frac));
        data[idx + 2] = Math.fround(b0 + Math.fround(Math.fround(b1 - b0) * frac));
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
