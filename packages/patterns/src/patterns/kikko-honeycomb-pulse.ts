/**
 * kikko-honeycomb-pulse.ts — Japanese tortoise-shell (kikkō) hexagon lattice
 * with concentric rings pulsing radially (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Kikkō (亀甲) is the hexagonal tortoise-shell motif. Each hex carries
 * concentric color rings; a host-resolved `pulse` phase drives the rings
 * outward and a brightness wave. NO time math in the shader — `pulse` is
 * host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'kikko-honeycomb-pulse';
const PALETTE_SIZE = 8;
const SQRT3_2 = 0.8660254;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'pulse',
    label: 'Pulse',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Hex Size',
    min: 24,
    max: 160,
    step: 1,
    defaultValue: 64,
  },
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'pulseAmp',
    label: 'Pulse Amount',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `pulse` across one full ring period per 4s loop,
 * driving the rings outward. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulse: {
    paramKey: 'pulse',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

/** Flat-top hex distance metric. Must match hexDist() in the .frag. */
function hexDist(px: number, py: number): number {
  const ax = Math.abs(px);
  const ay = Math.abs(py);
  return Math.max(ax, ax * 0.5 + ay * SQRT3_2);
}

// scheme-mode: indexed — hex rings cycle through palette[0..7]
export const kikkoHoneycombPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kikko Honeycomb Pulse',
  description: 'Tortoise-shell hexagons with concentric rings pulsing radially',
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
    loadFragSource: () => import('./kikko-honeycomb-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulse = getParam(options, paramDefs, 'pulse');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const pulseAmp = getParam(options, paramDefs, 'pulseAmp');
      return {
        u_pulse: pulse,
        u_hexSize: cellSize / granularity,
        u_ringCount: ringCount,
        u_pulseAmp: pulseAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const hexSize = cellSize / granularity;
    const pulse = getParam(options, paramDefs, 'pulse');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const pulseAmp = getParam(options, paramDefs, 'pulseAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const hs = Math.max(hexSize, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const row = Math.floor(y / (hs * SQRT3_2));
        const xoff = x + (row % 2) * hs * 0.5;
        const col = Math.floor(xoff / hs);
        let cx = (col + 0.5) * hs;
        const cy = (row + 0.5) * hs * SQRT3_2;
        cx -= (row % 2) * hs * 0.5;
        const px = (x - cx) / hs;
        const py = (y - cy) / hs;

        const d = hexDist(px, py);
        const ring = Math.floor(d * ringCount * 2 + pulse);
        const bandRaw = col + row + ring;
        const bucketRaw = Math.floor(bandRaw);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const wave = 0.5 + 0.5 * Math.sin(d * (Math.PI * 2) - pulse * 1.5);
        const bright = 1 - pulseAmp + pulseAmp * wave;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * bright;
        data[idx + 1] = cg * bright;
        data[idx + 2] = cb * bright;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
