/**
 * expanding-ring-emit.ts — thin rings emitted and expanding outward (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * Thin outline rings are emitted from the canvas center and march outward.
 * Each ring band is bucketed by a hard floor() into a palette color and lit
 * only on the inner sliver of its band so the rings read as crisp expanding
 * circles. A host-resolved phase param (`emitPhase`, default 0) advances the
 * band coordinate. NO time math — `emitPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'expanding-ring-emit';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'emitPhase',
    label: 'Emit Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ──────────────────────────────────────────────────────
  // Number of ring slots across the short half-edge. Default 9.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 28,
    step: 1,
    defaultValue: 9,
  },
  // Ring stroke thickness as a fraction of band width. Default 0.3 (thin).
  {
    type: 'slider',
    key: 'strokeWidth',
    label: 'Stroke Width',
    min: 0.05,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.3,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 advances emitPhase by exactly one ring band per 4s
 * loop, so a fresh ring is emitted at the center each cycle while the outer
 * rings march off-edge. Integer rate guarantees a seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  emitPhase: {
    paramKey: 'emitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — ring outlines cycle through palette[0..7]
export const expandingRingEmit: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Expanding Ring Emit',
  description: 'Thin outline rings emitted from center and expanding outward — minimal GPU cost',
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
    loadFragSource: () => import('./expanding-ring-emit.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const emitPhase = getParam(options, paramDefs, 'emitPhase');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const strokeWidth = getParam(options, paramDefs, 'strokeWidth');

      return {
        u_ringScale: Math.fround(ringCount * granularity),
        u_emitPhase: emitPhase,
        u_strokeWidth: strokeWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const ringScale = Math.fround(ringCount * granularity);
    const emitPhase = getParam(options, paramDefs, 'emitPhase');
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');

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

        const band = r * ringScale - emitPhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Lit only on the inner sliver of the band — a crisp outline ring.
        const frac = band - bucketRaw;
        const lit = frac < strokeWidth;

        const [cr, cg, cb] = lit ? colors[bucket] : colors[0];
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
