/**
 * kuginuki-shift.ts — Kuginuki (釘抜) nail-puller crest, concentric square frames,
 * phase-shifting (animated GLSL pattern).
 *
 * Batch D: Geometric Wagara (pgen#3031).
 *
 * Kuginuki is the nail-puller (kugi-nuki) family crest — a set of nested square
 * frames (the metal washer behind a nail-pulling tool), tiled across the canvas.
 * A host-resolved `shift` phase rolls the palette outward through the concentric
 * frames; default 0 = static. The shader contains NO time math — `shift` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'kuginuki-shift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'shift',
    label: 'Frame Shift',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Crest Size',
    min: 40,
    max: 240,
    step: 1,
    defaultValue: 110,
  },
  {
    type: 'slider',
    key: 'frames',
    label: 'Frame Count',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `shift` once per 4s loop, rolling the palette
 * through the concentric frames. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shift: {
    paramKey: 'shift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — each concentric frame ring picks a palette color
export const kuginukiShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kuginuki Shift',
  description: 'Nested square crest frames with an outward-rolling palette phase shift',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel Chebyshev distance + floor, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kuginuki-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const frames = getParam(options, paramDefs, 'frames');
      const shift = getParam(options, paramDefs, 'shift');
      return {
        u_shift: shift,
        u_cell: cellSize / granularity,
        u_frames: frames,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(cellSize / granularity, 1);
    const frames = Math.max(Math.round(getParam(options, paramDefs, 'frames')), 1);
    const shift = getParam(options, paramDefs, 'shift');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const armCount = PALETTE_SIZE - 1;
    // Discrete palette roll: shift=0 → 0 (static byte-match).
    const roll = Math.floor(shift * armCount);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Local coord inside the cell, centered, normalized to [-0.5, 0.5].
        const lx = (((x % cell) + cell) % cell) / cell - 0.5;
        const ly = (((y % cell) + cell) % cell) / cell - 0.5;
        // Chebyshev distance → which nested square frame.
        const cheb = Math.max(Math.abs(lx), Math.abs(ly));
        const frame = Math.floor(cheb * frames * 2);

        const armRaw = frame + roll;
        const bucket = (((armRaw % armCount) + armCount) % armCount) + 1;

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
