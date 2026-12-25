/**
 * tartan-sett-cycle.ts — tartan sett bands that cycle their colors (animated
 * GLSL pattern)
 *
 * Batch 278 — checks-plaids +5 (animated).
 *
 * A tartan sett is a repeating run of unequal-width bands. Here a fixed 6-band
 * sett tiles across both axes; the warp band index and weft band index sum into
 * a palette bucket. A host-resolved phase (`cyclePhase`) shifts every bucket
 * forward, so the sett cycles through the palette in place. The shader contains
 * NO time math — `cyclePhase` is host-resolved per frame (default 0 ⇒ static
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

const PATTERN_NAME = 'tartan-sett-cycle';

const PALETTE_SIZE = 8;

// Fixed 6-band sett of cumulative thread counts (in sett units). A coordinate's
// sett band is the count of thresholds it exceeds within one sett period of 12.
// Cumulative thresholds: 2, 5, 6, 9, 11, 12 → band widths 2,3,1,3,2,1.
const SETT_PERIOD = 12;
const SETT_THRESHOLDS = [2, 5, 6, 9, 11, 12];

function settBand(coord: number): number {
  const p = ((coord % SETT_PERIOD) + SETT_PERIOD) % SETT_PERIOD;
  let band = 0;
  for (let i = 0; i < SETT_THRESHOLDS.length; i++) {
    if (p >= SETT_THRESHOLDS[i]) band = i + 1;
  }
  return band; // 0..5
}

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Palette-index shift applied to every sett band. Host-resolved per frame;
  // default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'cyclePhase',
    label: 'Cycle Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──────────────────────────────────
  // Sett-unit size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'settScale',
    label: 'Sett Scale',
    min: 4,
    max: 48,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps cyclePhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE), so the sett cycles one full color period and wraps
 * seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  cyclePhase: {
    paramKey: 'cyclePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — (warp band + weft band + shift) cycles palette[0..7].
export const tartanSettCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tartan Sett Cycle',
  description: 'Tartan sett bands cycling through the palette in place',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a short fixed-length sett loop + adds per pixel, no fbm.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tartan-sett-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cyclePhase = getParam(options, paramDefs, 'cyclePhase');
      const settScale = getParam(options, paramDefs, 'settScale');

      const unitScale = Math.fround(settScale / granularity);

      return {
        u_unitScale: unitScale,
        u_cyclePhase: cyclePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const settScale = getParam(options, paramDefs, 'settScale');
    const cyclePhase = getParam(options, paramDefs, 'cyclePhase');

    const unitScale = Math.fround(settScale / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const shift = Math.floor(cyclePhase);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const warpBand = settBand(Math.floor(x / unitScale));
        const weftBand = settBand(Math.floor(y / unitScale));
        const raw = warpBand + weftBand + shift;
        const bucket = ((raw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
