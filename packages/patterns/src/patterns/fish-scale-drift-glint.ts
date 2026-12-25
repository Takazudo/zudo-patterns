/**
 * fish-scale-drift-glint — drifting fish-scale rows with a sweeping glint (animated)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * Staggered rows of semicircular fish-scale arcs. Each scale is shaded by a
 * radial ramp (dark rim → bright crown) hard-bucketed into palette indices, and
 * a glint highlight sweeps horizontally across the rows, driven by the
 * host-resolved `driftPhase` param (default 0). CPU generate() byte-matches the
 * GPU u_modActive==0.0 static branch. No time math in the shader.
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

const PATTERN_NAME = 'fish-scale-drift-glint';
const PALETTE_SIZE = 8;

const BASE_RADIUS = 44;

const paramDefs: ParamDef[] = [
  // Motion carrier — horizontal glint drift (pixels); host-resolved, default 0.
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -1024,
    max: 1024,
    step: 0.5,
    defaultValue: 0,
  },
  // Structural — radial shading rings per scale.
  {
    type: 'slider',
    key: 'shadeRings',
    label: 'Shade Rings',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  // Structural — half-width of the sweeping glint band (pixels).
  {
    type: 'slider',
    key: 'glintWidth',
    label: 'Glint Width',
    min: 20,
    max: 240,
    step: 1,
    defaultValue: 90,
  },
  // Structural — glint brightness boost (0 = none).
  {
    type: 'slider',
    key: 'glintGain',
    label: 'Glint Gain',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/** Sawtooth LFO ramps the glint fully across the canvas width per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [512],
  },
};

// scheme-mode: indexed — scales shade through palette[0..7]
export const fishScaleDriftGlint: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Fish Scale Drift Glint',
  description: 'Staggered fish-scale rows with a glint sweeping across them',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': nearest-scale test + radial ramp + a sweep test per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./fish-scale-drift-glint.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const shadeRings = getParam(options, paramDefs, 'shadeRings');
      const glintWidth = getParam(options, paramDefs, 'glintWidth');
      const glintGain = getParam(options, paramDefs, 'glintGain');

      return {
        u_radius: BASE_RADIUS / granularity, // granularity folded here
        u_driftPhase: driftPhase,
        u_shadeRings: shadeRings,
        u_glintWidth: glintWidth,
        u_glintGain: glintGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const radius = BASE_RADIUS / granularity;
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const shadeRings = getParam(options, paramDefs, 'shadeRings');
    const glintWidth = getParam(options, paramDefs, 'glintWidth');
    const glintGain = getParam(options, paramDefs, 'glintGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const rowH = radius;
    const colW = radius * 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let bestCx = 0;
        let bestCy = 0;
        let bestD = Infinity;
        for (let dr = 0; dr <= 1; dr++) {
          const row = Math.floor(y / rowH) - dr;
          const cy = row * rowH;
          const parity = row - Math.floor(row / 2) * 2;
          const xOff = parity === 0 ? 0 : radius;
          const col = Math.floor((x - xOff) / colW + 0.5);
          const cx = col * colW + xOff;
          const dx = x - cx;
          const dy = y - cy;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            bestCx = cx;
            bestCy = cy;
          }
        }

        const dist = Math.sqrt(bestD) / radius; // [0,~]
        // Radial ramp: rim (dist≈1) dark → crown (dist≈0) bright. Hard ring bucket.
        const ramp = Math.min(1, dist);
        const ringRaw = (1 - ramp) * shadeRings; // bright crown → high index
        const ring = Math.min(shadeRings - 1, Math.floor(ringRaw));
        // Map ring → palette index 1..7 (crown brightest).
        const paletteIdx = 1 + (ring % (PALETTE_SIZE - 1));

        // Glint sweep: bright boost where |x - drift| within glintWidth.
        const gx = ((x - driftPhase) % width + width) % width;
        const center = width * 0.5;
        const glintDist = Math.abs(gx - center);
        const glint = glintDist < glintWidth ? glintGain * (1 - glintDist / glintWidth) : 0;

        let r: number;
        let g: number;
        let b: number;
        if (dist <= 1) {
          const [fr, fg, fb] = colors[paletteIdx];
          r = Math.min(255, Math.round(fr + 255 * glint));
          g = Math.min(255, Math.round(fg + 255 * glint));
          b = Math.min(255, Math.round(fb + 255 * glint));
        } else {
          [r, g, b] = colors[0];
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
