/**
 * signal-pulse.ts — concentric signal pulse rings radiating from center
 * (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Maps each pixel to its radius about the canvas center and buckets that radius
 * into evenly-spaced rings. The modulatable `pulsePhase` carrier shifts the ring
 * phase outward, so the rings appear to emit from the center like a radar/signal
 * ping. The shader contains NO time math — `pulsePhase` is host-resolved.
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

const PATTERN_NAME = 'signal-pulse';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved ring phase. Default 0 = static.
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of rings across the radius.
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  // Ring line thickness (fraction of a ring period).
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Falloff toward the edge so far rings fade (purely a brightness scale).
  {
    type: 'slider',
    key: 'falloff',
    label: 'Falloff',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 1.4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full ring period per loop → seamless emission
  },
};

// scheme-mode: indexed — rings cycle through palette[0..7]
export const signalPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Signal Pulse',
  description: 'Concentric signal pulse rings radiating from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + a fract() ring check per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./signal-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const rings = getParam(options, paramDefs, 'rings');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');
      const falloff = getParam(options, paramDefs, 'falloff');
      return {
        u_rings: Math.fround(rings * granularity),
        u_pulsePhase: pulsePhase,
        u_ringWidth: ringWidth,
        u_falloff: falloff,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const falloff = getParam(options, paramDefs, 'falloff');
    const rings = Math.fround(getParam(options, paramDefs, 'rings') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround((y - height / 2) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround((x - width / 2) / shortEdge);

        const r = Math.fround(Math.sqrt(Math.fround(px * px) + Math.fround(py * py)));

        // Ring coordinate: radius scaled to ring index space, shifted outward.
        const rScaled = Math.fround(Math.fround(r * rings) - pulsePhase);
        const ringIdx = Math.floor(rScaled);
        const frac = Math.fround(rScaled - ringIdx);

        // Ring stroke: near the start of each ring period.
        const onRing = frac < ringWidth ? 1 : 0;

        // Edge falloff (brightness scale, parity-safe: same on CPU and GPU).
        const dark = Math.fround(1 / Math.fround(1 + Math.fround(r * falloff)));

        // Bucket: ring color cycles by index (palette[1..7], 7 colors).
        let bucket = 0;
        if (onRing) {
          bucket = (((ringIdx % 7) + 7) % 7) + 1;
        }
        const cr = Math.fround(colors[bucket][0] * dark);
        const cg = Math.fround(colors[bucket][1] * dark);
        const cb = Math.fround(colors[bucket][2] * dark);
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
