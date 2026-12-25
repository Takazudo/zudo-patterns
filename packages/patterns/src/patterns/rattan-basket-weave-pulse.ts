/**
 * rattan-basket-weave-pulse.ts — basket weave with pulsing over/under blocks
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * Basket weave: groups of parallel warp/weft strands cross in over/under blocks.
 * A phase-driven pulse alternately brightens the "over" vs "under" blocks so the
 * weave appears to breathe. The `weavePulse` phase is host-resolved per frame —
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
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'rattan-basket-weave-pulse';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'weavePulse',
    label: 'Weave Pulse',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'blockCount',
    label: 'Block Count',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'strandGap',
    label: 'Strand Gap',
    min: 0,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  weavePulse: {
    paramKey: 'weavePulse',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — basket strands cycle through palette[0..7]
export const rattanBasketWeavePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rattan Basket Weave Pulse',
  description: 'Basket weave whose over/under blocks pulse in brightness',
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
    loadFragSource: () => import('./rattan-basket-weave-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const weavePulse = getParam(options, paramDefs, 'weavePulse');
      const blockCount = getParam(options, paramDefs, 'blockCount');
      const strandGap = getParam(options, paramDefs, 'strandGap');
      return {
        u_blocks: blockCount * granularity,
        u_weavePulse: weavePulse,
        u_strandGap: strandGap,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const blocks = getParam(options, paramDefs, 'blockCount') * granularity;
    const weavePulse = getParam(options, paramDefs, 'weavePulse');
    const strandGap = getParam(options, paramDefs, 'strandGap');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Pulse brightness factor, host-resolved phase. At weavePulse=0 → 1.0 so the
    // static frame is the un-pulsed weave (parity with shader static branch).
    const pulse = 0.65 + 0.35 * Math.cos(weavePulse * TWO_PI);

    for (let y = 0; y < height; y++) {
      const v = y / shortEdge;
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;

        const bx = Math.floor(u * blocks);
        const by = Math.floor(v * blocks);
        const over = ((bx + by) % 2 + 2) % 2; // 0 = over block, 1 = under block

        // Gaps between strands read as background grout.
        const fu = u * blocks - bx;
        const fv = v * blocks - by;
        const inGap = fu < strandGap || fv < strandGap ? 1 : 0;

        const baseBucket = over === 0 ? 1 : 2;
        const bucket = inGap === 1 ? 0 : baseBucket;

        // Over-blocks pulse bright, under-blocks pulse dark (anti-phase).
        const shade = inGap === 1 ? 1 : over === 0 ? pulse : 2 - pulse;

        const [cr, cg, cb] = colors[bucket % PALETTE_SIZE];
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, cr * shade);
        data[idx + 1] = Math.min(255, cg * shade);
        data[idx + 2] = Math.min(255, cb * shade);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
