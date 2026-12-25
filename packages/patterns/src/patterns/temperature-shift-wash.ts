/**
 * temperature-shift-wash.ts — drifting warm/cool temperature wash (animated)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Splits the canvas into a soft warm/cool blend along a horizontal ramp and
 * shifts the warm-cool boundary back and forth with a host-resolved phase
 * (`shiftPhase`), reading as the scene's color temperature drifting. Cool tone
 * = palette[6], warm tone = palette[4]. Default 0 ⇒ static. NO time math.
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

const PATTERN_NAME = 'temperature-shift-wash';
const PALETTE_SIZE = 8;
const TWO_PI = Math.fround(Math.PI * 2);

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shiftPhase',
    label: 'Shift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Softness of the warm/cool transition (ramp spread).
  {
    type: 'slider',
    key: 'spread',
    label: 'Spread',
    min: 0.2,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  // Ramp tilt, in turns (0 = horizontal blend).
  {
    type: 'slider',
    key: 'rampTilt',
    label: 'Ramp Tilt',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shiftPhase: {
    paramKey: 'shiftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — warm/cool blend across palette[0..7]
export const temperatureShiftWash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Temperature Shift Wash',
  description: 'A warm/cool wash whose temperature boundary drifts back and forth — minimal GPU cost',
  paramDefs,
  defaultModulations,

  // Tier 'low': one dot product + a tanh-like blend per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.8 },
    tier: 'low',
  },

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  gpu: {
    loadFragSource: () => import('./temperature-shift-wash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
      const spread = getParam(options, paramDefs, 'spread');
      const rampTilt = getParam(options, paramDefs, 'rampTilt');
      return {
        u_shiftPhase: shiftPhase,
        u_spread: spread,
        u_rampTilt: rampTilt,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
    const spread = getParam(options, paramDefs, 'spread');
    const rampTilt = getParam(options, paramDefs, 'rampTilt');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const ang = Math.fround(rampTilt * TWO_PI);
    const ca = Math.fround(Math.cos(ang));
    const sa = Math.fround(Math.sin(ang));
    // Boundary sweeps across [-0.6, 0.6] as the phase ramps.
    const boundary = Math.fround(Math.fround(0.6) * Math.sin(Math.fround(shiftPhase * TWO_PI)));

    // Cool tone = palette[6], warm tone = palette[4].
    const [cr, cg, cb] = colors[6];
    const [wr, wg, wb] = colors[4];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround(Math.fround(y - Math.fround(height * 0.5)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround(Math.fround(x - Math.fround(width * 0.5)) / shortEdge);

        // Ramp coordinate along the tilted axis, granularity folded in.
        const proj = Math.fround(
          Math.fround(Math.fround(px * ca) + Math.fround(py * sa)) * granularity,
        );
        // Smooth 0..1 warm-cool blend centered on the drifting boundary.
        const z = Math.fround(Math.fround(proj - boundary) / spread);
        // 0.5 + 0.5*z/(1+|z|) — a smooth, bounded sigmoid-ish ramp.
        const blend = Math.fround(
          Math.fround(0.5) +
            Math.fround(Math.fround(0.5) * Math.fround(z / Math.fround(1.0 + Math.abs(z)))),
        );

        const idx = (y * width + x) * 4;
        data[idx] = Math.fround(cr + Math.fround(Math.fround(wr - cr) * blend));
        data[idx + 1] = Math.fround(cg + Math.fround(Math.fround(wg - cg) * blend));
        data[idx + 2] = Math.fround(cb + Math.fround(Math.fround(wb - cb) * blend));
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
