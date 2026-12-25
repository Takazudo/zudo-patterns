/**
 * halo-throb-glow.ts — soft radial halo that throbs in glow radius (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * A radial glow halo about the canvas center. Distance from center is mapped to
 * a brightness that falls off outward, then quantized into discrete glow rings
 * with a hard floor() so the static branch is byte-stable. A host-resolved
 * phase param (`throbPhase`, default 0) lifts the falloff so the halo throbs in
 * and out. NO time math — `throbPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'halo-throb-glow';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Throb offset added to the glow falloff. Host-resolved per frame.
  {
    type: 'slider',
    key: 'throbPhase',
    label: 'Throb Phase',
    min: -2,
    max: 2,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders ──────────────────────────────────────────────────────
  // Number of discrete glow rings the halo is quantized into. Default 6.
  {
    type: 'slider',
    key: 'glowLevels',
    label: 'Glow Levels',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Falloff steepness — higher concentrates the glow near the center. Default 1.6.
  {
    type: 'slider',
    key: 'falloff',
    label: 'Falloff',
    min: 0.4,
    max: 4,
    step: 0.05,
    defaultValue: 1.6,
  },
  // Foreground glow color index (1..7). Default 1.
  {
    type: 'slider',
    key: 'glowColor',
    label: 'Glow Color',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 1,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Triangle LFO at rate=1 ramps throbPhase up then back over the 4s loop, so the
 * halo swells and recedes seamlessly. Integer rate guarantees a clean loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  throbPhase: {
    paramKey: 'throbPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg = palette[0], glow = palette[glowColor]
export const haloThrobGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Halo Throb Glow',
  description: 'Soft radial halo that swells and recedes in discrete glow rings — minimal GPU cost',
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
    loadFragSource: () => import('./halo-throb-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const throbPhase = getParam(options, paramDefs, 'throbPhase');
      const glowLevels = getParam(options, paramDefs, 'glowLevels');
      const falloff = getParam(options, paramDefs, 'falloff');
      const glowColor = getParam(options, paramDefs, 'glowColor');

      // falloff folds with granularity (busier = steeper / more rings).
      return {
        u_falloffK: Math.fround(falloff * granularity),
        u_throbPhase: throbPhase,
        u_glowLevels: glowLevels,
        u_glowColor: glowColor,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const falloff = getParam(options, paramDefs, 'falloff');
    const falloffK = Math.fround(falloff * granularity);
    const throbPhase = getParam(options, paramDefs, 'throbPhase');
    const glowLevels = getParam(options, paramDefs, 'glowLevels');
    const glowColor = getParam(options, paramDefs, 'glowColor');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const halfEdge = shortEdge / 2;

    const bg = colors[0];
    const ci = Math.max(1, Math.min(PALETTE_SIZE - 1, Math.floor(glowColor)));
    const fg = colors[ci];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = y - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x - width / 2;

        const r = Math.sqrt(px * px + py * py) / halfEdge;

        // Glow falls off from 1 at center to 0 outward; throb lifts the whole field.
        const glowRaw = 1 / (1 + r * r * falloffK) + throbPhase;
        const glow = glowRaw < 0 ? 0 : glowRaw > 1 ? 1 : glowRaw;

        // Quantize into discrete glow rings (hard floor — byte-stable).
        const level = Math.min(glowLevels - 1, Math.floor(glow * glowLevels));
        const t = (level + 1) / glowLevels;

        const idx = (y * width + x) * 4;
        data[idx] = bg[0] + (fg[0] - bg[0]) * t;
        data[idx + 1] = bg[1] + (fg[1] - bg[1]) * t;
        data[idx + 2] = bg[2] + (fg[2] - bg[2]) * t;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
