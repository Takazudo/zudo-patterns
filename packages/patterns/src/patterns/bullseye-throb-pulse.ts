/**
 * bullseye-throb-pulse.ts — concentric bullseye whose bands throb (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * A concentric bullseye of solid color bands about the canvas center. A
 * host-resolved phase param (`throbPhase`, default 0) is added to the radial
 * band coordinate so the whole target appears to pulse in and out. Hard
 * floor() bucketing keeps the static branch byte-identical to the GPU twin.
 * NO time math in the shader — `throbPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'bullseye-throb-pulse';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'throbPhase',
    label: 'Throb Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ──────────────────────────────────────────────────────
  // Number of bullseye bands across the short half-edge. Default 6.
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 6,
  },
  // How many palette colors the bands rotate through (2..7). Default 4.
  {
    type: 'slider',
    key: 'colorSpan',
    label: 'Color Span',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Triangle LFO at rate=1 ramps throbPhase up then back down across one band per
 * 4s loop, producing an in-and-out throb. Integer rate guarantees a seamless
 * loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  throbPhase: {
    paramKey: 'throbPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bullseye bands cycle through palette[0..colorSpan]
export const bullseyeThrobPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Bullseye Throb Pulse',
  description: 'Concentric bullseye target whose bands pulse in and out — minimal GPU cost',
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
    loadFragSource: () => import('./bullseye-throb-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const throbPhase = getParam(options, paramDefs, 'throbPhase');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const colorSpan = getParam(options, paramDefs, 'colorSpan');

      return {
        u_bandScale: Math.fround(bandCount * granularity),
        u_throbPhase: throbPhase,
        u_colorSpan: colorSpan,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const bandScale = Math.fround(bandCount * granularity);
    const throbPhase = getParam(options, paramDefs, 'throbPhase');
    const colorSpan = getParam(options, paramDefs, 'colorSpan');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const halfEdge = shortEdge / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = y - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x - width / 2;

        const r = Math.sqrt(px * px + py * py) / halfEdge;

        // Throb: the band coordinate is pushed in/out by throbPhase.
        const band = r * bandScale + throbPhase;
        const bucketRaw = Math.floor(band);

        // Cycle bands through colorSpan palette entries (offset by 1 to skip bg).
        const span = Math.max(1, Math.floor(colorSpan));
        const ci = (((bucketRaw % span) + span) % span) + 1;

        const [cr, cg, cb] = colors[ci % PALETTE_SIZE];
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
