/**
 * susuki-wave.ts — Japanese pampas grass (薄 / 芒 susuki) — tall blades rising
 * from the ground and bending in a traveling wind wave (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029).
 *
 * Susuki (薄) is autumn pampas/silver grass: tall slender blades that grow up
 * from a baseline and bow over at the tip. A host-resolved `wave` phase sends a
 * traveling bend across the field so the whole stand of grass leans and ripples
 * in the wind. The shader contains NO time math — `wave` is host-resolved per
 * frame; default 0 = static.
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

const PATTERN_NAME = 'susuki-wave';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'wave',
    label: 'Wave',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Blade Spacing',
    min: 14,
    max: 90,
    step: 1,
    defaultValue: 36,
  },
  {
    type: 'slider',
    key: 'bladeWidth',
    label: 'Blade Width',
    min: 0.06,
    max: 0.5,
    step: 0.005,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'bend',
    label: 'Bend Amount',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 rocks `wave` once per 4s loop, sending the bend traveling
 * across the grass. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  wave: {
    paramKey: 'wave',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: indexed — blades colored from palette[1..7], bg = palette[0]
export const susukiWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Susuki Wave',
  description: 'Tall pampas-grass blades rising and bending in a traveling wind wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': per-pixel column lookup + a couple trig ops, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./susuki-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const wave = getParam(options, paramDefs, 'wave');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const bladeWidth = getParam(options, paramDefs, 'bladeWidth');
      const bend = getParam(options, paramDefs, 'bend');
      return {
        u_wave: wave,
        u_cellSize: cellSize / granularity,
        u_bladeWidth: bladeWidth,
        u_bend: bend,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const bladeWidth = getParam(options, paramDefs, 'bladeWidth');
    const bend = getParam(options, paramDefs, 'bend');
    const wave = getParam(options, paramDefs, 'wave');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const col = Math.max(cellSize, 4);
    const halfW = bladeWidth * col * 0.5;
    const H = Math.max(height, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Height fraction from the ground: 0 at the bottom, 1 at the top.
      const up = 1 - y / H;
      for (let x = 0; x < width; x++) {
        const ci = Math.floor(x / col);
        const h = hash21(ci, 0);
        // Per-blade base bend (static curl) + traveling wave bend.
        // The bend grows with height (tip leans more than the root).
        const tipLean = up * up;
        const phase = ci * 0.6 + h * TWO_PI;
        const bendShift =
          bend * col * 1.8 * tipLean * Math.sin(phase + wave * TWO_PI);
        const center = (ci + 0.5) * col + bendShift;
        const dxc = Math.abs(x - center);

        const idx = (y * width + x) * 4;
        if (dxc < halfW) {
          const bucket = 1 + (Math.floor(h * (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1));
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
