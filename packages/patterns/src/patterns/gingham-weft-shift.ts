/**
 * gingham-weft-shift.ts — classic gingham whose weft (horizontal) band marches
 * sideways (animated GLSL pattern)
 *
 * Batch 278 — checks-plaids +5 (animated).
 *
 * Gingham is two perpendicular stripe sets (warp = vertical, weft = horizontal)
 * whose overlap picks a palette bucket: both-on → dark, one-on → mid, both-off →
 * light. The weft band coordinate is offset by a host-resolved phase
 * (`weftPhase`), so the horizontal weave marches sideways. The shader contains
 * NO time math — `weftPhase` is host-resolved per frame (default 0 ⇒ static
 * output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'gingham-weft-shift';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Weft band offset (in band units). Host resolves per frame BEFORE
  // buildUniforms/generate(); default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'weftPhase',
    label: 'Weft Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──────────────────────────────────
  // Check size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'checkSize',
    label: 'Check Size',
    min: 8,
    max: 120,
    step: 1,
    defaultValue: 36,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps weftPhase across exactly two band periods per 4s loop, so
 * the weft marches one full light/dark cycle and wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  weftPhase: {
    paramKey: 'weftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2],
  },
};

// scheme-mode: indexed — light/mid/dark gingham buckets map to palette slots.
export const ginghamWeftShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gingham Weft Shift',
  description: 'Gingham check whose horizontal weave marches sideways',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few mul/add + two floor() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./gingham-weft-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const weftPhase = getParam(options, paramDefs, 'weftPhase');
      const checkSize = getParam(options, paramDefs, 'checkSize');

      // Same fold order as generate(): cells shrink as granularity grows.
      const cellScale = Math.fround(checkSize / granularity);

      return {
        u_cellScale: cellScale,
        u_weftPhase: weftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const checkSize = getParam(options, paramDefs, 'checkSize');
    const weftPhase = getParam(options, paramDefs, 'weftPhase');

    const cellScale = Math.fround(checkSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Warp (vertical stripes) and weft (horizontal stripes, host-shifted).
        const warp = Math.floor(x / cellScale);
        const weft = Math.floor(y / cellScale + weftPhase);
        const warpOn = ((warp % 2) + 2) % 2;
        const weftOn = ((weft % 2) + 2) % 2;
        // overlap count 0/1/2 → light / mid / dark bucket
        const overlap = warpOn + weftOn;
        const bucket = overlap === 2 ? 1 : overlap === 1 ? 4 : 0;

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
