/**
 * ryusui-stream-flow.ts — Japanese flowing-water (ryūsui) parallel stream lines
 * with a downstream flow (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Ryūsui (流水) is the stylised flowing-water motif — sinuous parallel current
 * lines. Wavy horizontal stream bands cycle palette colors; a host-resolved
 * `flow` phase carries the current downstream. The shader contains NO time math
 * — `flow` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'ryusui-stream-flow';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'flow',
    label: 'Flow',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Stream Spacing',
    min: 16,
    max: 160,
    step: 1,
    defaultValue: 56,
  },
  {
    type: 'slider',
    key: 'meander',
    label: 'Meander',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'waves',
    label: 'Wave Frequency',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `flow` across one full stream period per 4s loop,
 * carrying the current downstream. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flow: {
    paramKey: 'flow',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — stream bands cycle through palette[0..7]
export const ryusuiStreamFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ryusui Stream Flow',
  description: 'Sinuous parallel water-current lines flowing downstream',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of sin()/floor() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ryusui-stream-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const flow = getParam(options, paramDefs, 'flow');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const meander = getParam(options, paramDefs, 'meander');
      const waves = getParam(options, paramDefs, 'waves');
      return {
        u_flow: flow,
        u_spacing: cellSize / granularity,
        u_meander: meander,
        u_waves: waves,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const spacing = cellSize / granularity;
    const flow = getParam(options, paramDefs, 'flow');
    const meander = getParam(options, paramDefs, 'meander');
    const waves = getParam(options, paramDefs, 'waves');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const sp = Math.max(spacing, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / sp;
      for (let x = 0; x < width; x++) {
        const u = x / sp;
        // Sinuous current: vertical band coordinate meanders with horizontal pos
        // and flow carries it downstream.
        const meanderWave = meander * Math.sin((u * waves + flow) * TWO_PI);
        const band = v + meanderWave;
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
