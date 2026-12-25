/**
 * vignette-breath-pulse.ts — breathing radial vignette (animated GLSL pattern)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Buckets the radial distance from the canvas center into concentric palette
 * rings and darkens toward the edge for a vignette falloff. A host-resolved
 * phase (`breathPhase`) offsets the ring coordinate so the vignette appears to
 * breathe in and out. Default 0 ⇒ static. The shader contains NO time math.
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

const PATTERN_NAME = 'vignette-breath-pulse';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathPhase',
    label: 'Breath Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of concentric rings packed from center to edge.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  // Edge-darkening strength (vignette falloff).
  {
    type: 'slider',
    key: 'vignette',
    label: 'Vignette',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  breathPhase: {
    paramKey: 'breathPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — concentric rings cycle through palette[0..7]
export const vignetteBreathPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Vignette Breath Pulse',
  description: 'A breathing radial vignette of concentric palette rings — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + a couple of arith ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./vignette-breath-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathPhase = getParam(options, paramDefs, 'breathPhase');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const vignette = getParam(options, paramDefs, 'vignette');
      return {
        u_breathPhase: breathPhase,
        u_ringCount: ringCount,
        u_vignette: vignette,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathPhase = getParam(options, paramDefs, 'breathPhase');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const vignette = getParam(options, paramDefs, 'vignette');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround(Math.fround(y - Math.fround(height * 0.5)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround(Math.fround(x - Math.fround(width * 0.5)) / shortEdge);

        // Radial distance, granularity folded into the ring scale.
        const r = Math.fround(Math.sqrt(Math.fround(px * px) + Math.fround(py * py)));
        const ring = Math.fround(
          Math.fround(Math.fround(r * granularity) * ringCount) + breathPhase,
        );
        const f = Math.fround(ring - Math.floor(ring));

        const stop = Math.fround(f * PALETTE_SIZE);
        const i0 = Math.floor(stop) % PALETTE_SIZE;
        const i1 = (i0 + 1) % PALETTE_SIZE;
        const frac = Math.fround(stop - Math.floor(stop));

        // Vignette falloff darkens toward the edge.
        const dark = Math.fround(Math.fround(1.0) / Math.fround(1.0 + Math.fround(r * vignette)));

        const [r0, g0, b0] = colors[i0];
        const [r1, g1, b1] = colors[i1];
        const mr = Math.fround(r0 + Math.fround(Math.fround(r1 - r0) * frac));
        const mg = Math.fround(g0 + Math.fround(Math.fround(g1 - g0) * frac));
        const mb = Math.fround(b0 + Math.fround(Math.fround(b1 - b0) * frac));

        const idx = (y * width + x) * 4;
        data[idx] = Math.fround(mr * dark);
        data[idx + 1] = Math.fround(mg * dark);
        data[idx + 2] = Math.fround(mb * dark);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
