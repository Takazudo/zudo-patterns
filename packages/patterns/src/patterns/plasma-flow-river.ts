/**
 * plasma-flow-river.ts — flowing plasma river (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * A domain-warped sine-sum plasma sheared along the X axis so the field reads
 * as a slow horizontal river of molten colour. Motion comes from a modulatable
 * `flowPhase` param that advects the warp and cycles the palette so the river
 * streams sideways. The shader contains NO time math — `flowPhase` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'plasma-flow-river';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base spatial frequency across the short edge. Folded by granularity.
const BASE_FREQ = 5.0;

const paramDefs: ParamDef[] = [
  // Warp amount — how strongly the river meanders vertically. Structural.
  {
    type: 'slider',
    key: 'warp',
    label: 'Warp',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  // Shear — horizontal stretch of the bands so the field reads as a river.
  {
    type: 'slider',
    key: 'shear',
    label: 'Shear',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1.6,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Global flow offset (radians). Host resolves per frame. Default MUST be 0.
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full palette cycle per loop → seamless river flow
  },
};

/** Sine-sum plasma field. Mirrors plasma-flow-river.frag term-for-term. */
function riverField(
  nx: number,
  ny: number,
  freq: number,
  warp: number,
  shear: number,
  phase: number,
): number {
  // Vertical meander warp advected by phase.
  const wy = ny + Math.sin(nx * freq * 0.5 + phase) * warp;
  let v = 0;
  v += Math.sin(nx * (freq / shear) + phase);
  v += Math.sin(wy * freq * 1.4 + phase * 0.7);
  v += Math.sin((nx / shear + wy) * freq * 0.6 - phase * 0.9);
  // v ∈ [-3, 3]; normalize to [0, 1].
  return (v + 3) / 6;
}

// scheme-mode: indexed — the river field cycles through palette[0..7]
export const plasmaFlowRiver: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Plasma Flow River',
  description: 'A slow horizontal river of molten plasma colour streaming sideways',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./plasma-flow-river.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const warp = getParam(options, paramDefs, 'warp');
      const shear = getParam(options, paramDefs, 'shear');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      return {
        u_freq: BASE_FREQ * granularity,
        u_warp: warp,
        u_shear: shear,
        u_flowPhase: flowPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const warp = getParam(options, paramDefs, 'warp');
    const shear = getParam(options, paramDefs, 'shear');
    const freq = BASE_FREQ * granularity;
    const flowPhase = getParam(options, paramDefs, 'flowPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;
        const field = riverField(nx, ny, freq, warp, shear, flowPhase);
        const cycled = field + flowPhase / TWO_PI;
        const bucketRaw = Math.floor(cycled * PALETTE_SIZE);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [r, g, b] = colors[bucket];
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
