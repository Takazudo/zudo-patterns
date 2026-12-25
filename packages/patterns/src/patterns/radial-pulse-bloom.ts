/**
 * radial-pulse-bloom.ts — animated GLSL pattern: pulsing radial glow rings
 *
 * Foundations family, animated. Concentric soft rings bloom outward from the
 * canvas center, the ring radius pulsing in and out so the whole field reads as
 * a slow breathing glow. Rings cycle through the palette by radius. Motion comes
 * from a host-resolved `pulsePhase`; NO time math in the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'radial-pulse-bloom';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Ring density — rings per unit radius before granularity is folded in.
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 5,
  },
  // How far each ring pulses (amplitude of the radius wobble).
  {
    type: 'slider',
    key: 'pulseAmount',
    label: 'Pulse Amount',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Glow falloff toward the canvas edge (vignette strength).
  {
    type: 'slider',
    key: 'glowFalloff',
    label: 'Glow Falloff',
    min: 0,
    max: 3,
    step: 0.1,
    defaultValue: 1.2,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Pulse phase in radians. Host pre-resolves modulation; NO time math in the
  // shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps pulsePhase through one full cycle per 4s
 * loop, so the rings bloom out and contract back seamlessly. Integer rate →
 * loopable.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — bloom rings cycle through palette[0..7] by radius
export const radialPulseBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Radial Pulse Bloom',
  description: 'Concentric soft rings blooming outward from center with a slow breathing pulse',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one length() + sin() ring term + a falloff per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./radial-pulse-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');
      const pulseAmount = getParam(options, paramDefs, 'pulseAmount');
      const glowFalloff = getParam(options, paramDefs, 'glowFalloff');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      return {
        u_ringDensity: ringDensity * granularity, // granularity folded here
        u_pulseAmount: pulseAmount,
        u_glowFalloff: glowFalloff,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringDensity = getParam(options, paramDefs, 'ringDensity') * granularity;
    const pulseAmount = getParam(options, paramDefs, 'pulseAmount');
    const glowFalloff = getParam(options, paramDefs, 'glowFalloff');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    // Pulse shifts the ring phase in and out.
    const pulse = Math.sin(pulsePhase) * pulseAmount;

    const shortEdge = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - cy) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - cx) / shortEdge;
        const r = Math.sqrt(px * px + py * py);

        // Ring coordinate: rings cycle by radius, pulsing in/out.
        const ringCoord = r * ringDensity + pulse;
        const bucketRaw = Math.floor(ringCoord);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Soft ring intensity (bright at ring centre) + radial glow falloff.
        const within = ringCoord - bucketRaw;
        const ring = Math.sin(within * Math.PI);
        const falloff = 1 / (1 + r * glowFalloff);
        const intensity = Math.max(0, Math.min(1, ring * falloff));

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.round(bgR + (cr - bgR) * intensity);
        data[idx + 1] = Math.round(bgG + (cg - bgG) * intensity);
        data[idx + 2] = Math.round(bgB + (cb - bgB) * intensity);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
