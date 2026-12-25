/**
 * yanagi-sway.ts — Japanese willow (柳 yanagi) — long drooping strands hanging
 * from the top, swaying laterally in the wind (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029).
 *
 * Yanagi (柳) is the weeping-willow motif: long vertical strands that fall from
 * the top edge, each curving gently. A host-resolved `sway` phase shifts every
 * strand sideways — more at the free hanging tip than at the anchored top — so
 * the curtain sways laterally. Distinct from sasa-sway: yanagi = long hanging
 * curtains swaying left-right, NOT compact radiating spears. The shader contains
 * NO time math — `sway` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'yanagi-sway';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway',
    min: -1,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Strand Spacing',
    min: 24,
    max: 140,
    step: 1,
    defaultValue: 64,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 0.04,
    max: 0.4,
    step: 0.005,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'curl',
    label: 'Curl',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 rocks `sway` left-right once per 4s loop, swaying the
 * hanging strands. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sway: {
    paramKey: 'sway',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: indexed — strands colored from palette[1..7], bg = palette[0]
export const yanagiSway: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Yanagi Sway',
  description: 'Long drooping willow strands hanging from the top, swaying laterally',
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
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./yanagi-sway.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const sway = getParam(options, paramDefs, 'sway');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const strandWidth = getParam(options, paramDefs, 'strandWidth');
      const curl = getParam(options, paramDefs, 'curl');
      return {
        u_sway: sway,
        u_cellSize: cellSize / granularity,
        u_strandWidth: strandWidth,
        u_curl: curl,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const strandWidth = getParam(options, paramDefs, 'strandWidth');
    const curl = getParam(options, paramDefs, 'curl');
    const sway = getParam(options, paramDefs, 'sway');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const col = Math.max(cellSize, 6);
    const halfW = strandWidth * col * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Depth fraction from the top (0 at top edge, 1 at the bottom of canvas).
      const depth = y / Math.max(height, 1);
      // Lateral sway grows with depth (tip swings more than the anchored top).
      const swayShift = sway * col * 0.9 * depth;
      for (let x = 0; x < width; x++) {
        const ci = Math.floor(x / col);
        const h = hash21(ci, 0);
        // Strand centerline: column center + intrinsic curl + sway shift.
        const center =
          (ci + 0.5) * col +
          curl * col * 0.5 * Math.sin(depth * TWO_PI + h * TWO_PI) +
          swayShift;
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
