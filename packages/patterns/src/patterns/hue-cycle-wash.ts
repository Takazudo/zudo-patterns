/**
 * hue-cycle-wash.ts — animated GLSL pattern: cycling diagonal palette wash
 *
 * Foundations family, animated. A smooth diagonal gradient that sweeps through
 * the full palette, the palette offset cycling so the whole wash continuously
 * shifts hue across the frame. Motion comes from a host-resolved `cyclePhase`;
 * NO time math in the shader.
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

const PATTERN_NAME = 'hue-cycle-wash';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Gradient angle in turns (0 = left→right, 0.25 = top→bottom).
  {
    type: 'slider',
    key: 'angle',
    label: 'Wash Angle',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.125,
  },
  // How many full palette sweeps span the gradient before granularity folds in.
  {
    type: 'slider',
    key: 'sweeps',
    label: 'Palette Sweeps',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Palette offset (in palette steps) added to the wash coordinate. Host
  // pre-resolves modulation; NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'cyclePhase',
    label: 'Cycle Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=PALETTE_SIZE cycles cyclePhase through exactly
 * one full palette rotation per 4s loop, so the wash returns to its start at the
 * loop boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  cyclePhase: {
    paramKey: 'cyclePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — wash sweeps smoothly through palette[0..7]
export const hueCycleWash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Hue Cycle Wash',
  description: 'A smooth diagonal gradient sweeping continuously through the full palette',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one dot-product gradient coord + a palette mix per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./hue-cycle-wash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const angle = getParam(options, paramDefs, 'angle');
      const sweeps = getParam(options, paramDefs, 'sweeps');
      const cyclePhase = getParam(options, paramDefs, 'cyclePhase');

      return {
        u_angle: angle,
        u_sweeps: sweeps * granularity, // granularity folded into the sweep count
        u_cyclePhase: cyclePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const angle = getParam(options, paramDefs, 'angle');
    const sweeps = getParam(options, paramDefs, 'sweeps') * granularity;
    const cyclePhase = getParam(options, paramDefs, 'cyclePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const theta = angle * Math.PI * 2;
    const ax = Math.cos(theta);
    const ay = Math.sin(theta);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = y / Math.max(1, height - 1);
      for (let x = 0; x < width; x++) {
        const nx = x / Math.max(1, width - 1);

        // Projected gradient coordinate in [0,1] along the wash direction.
        const g = (nx * ax + ny * ay) * 0.5 + 0.5;
        // Palette coordinate, cycling by cyclePhase.
        const palCoord = g * sweeps * PALETTE_SIZE + cyclePhase;
        const bucketRaw = Math.floor(palCoord);
        const within = palCoord - bucketRaw;
        const i0 = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const i1 = (((bucketRaw + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [r0, g0, b0] = colors[i0];
        const [r1, g1, b1] = colors[i1];
        const idx = (y * width + x) * 4;
        data[idx] = Math.round(r0 + (r1 - r0) * within);
        data[idx + 1] = Math.round(g0 + (g1 - g0) * within);
        data[idx + 2] = Math.round(b0 + (b1 - b0) * within);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
