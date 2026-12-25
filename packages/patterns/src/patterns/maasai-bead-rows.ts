/**
 * maasai-bead-rows.ts — Maasai beadwork rows that scroll sideways (animated).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models Maasai beaded collars: stacked horizontal rows of round beads, each row
 * a single palette color, beads packed along the row. The row index buckets the
 * palette; a circular bead mask within each cell rounds the beads and darkens the
 * inter-bead gaps. The host-resolved `beadScroll` param scrolls each row of beads
 * sideways (alternating rows counter-scroll for a woven shimmer). The shader
 * contains NO time math — `beadScroll` is host-resolved per frame.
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

const PATTERN_NAME = 'maasai-bead-rows';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal bead offset added to the per-row bead coordinate. Host-resolved
  // before buildUniforms / generate(). NO time math in the shader. Default 0.
  {
    type: 'slider',
    key: 'beadScroll',
    label: 'Bead Scroll',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of bead rows across the shorter axis.
  {
    type: 'slider',
    key: 'rows',
    label: 'Bead Rows',
    min: 2,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  // Beads per row, relative to the row count (aspect of each bead cell).
  {
    type: 'slider',
    key: 'beadsPerRow',
    label: 'Beads Per Row',
    min: 2,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  // Bead roundness / gap darkening — how much the inter-bead gaps recede.
  {
    type: 'slider',
    key: 'beadGap',
    label: 'Bead Gap',
    min: 0,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.45,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 scrolls each row exactly one bead per 4s loop. Depth =
 * 1 = one bead, so the rows return to their start at the loop boundary
 * (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  beadScroll: {
    paramKey: 'beadScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bead rows cycle through palette[0..7]
export const maasaiBeadRows: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Maasai Bead Rows',
  description: 'Stacked rows of Maasai beads scrolling sideways with a woven shimmer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/fract()/length() ops per pixel, no loops/noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./maasai-bead-rows.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const beadScroll = getParam(options, paramDefs, 'beadScroll');
      const rows = getParam(options, paramDefs, 'rows');
      const beadsPerRow = getParam(options, paramDefs, 'beadsPerRow');
      const beadGap = getParam(options, paramDefs, 'beadGap');

      return {
        u_rows: rows * granularity, // granularity folded here
        u_beadScroll: beadScroll,
        u_beadsPerRow: beadsPerRow,
        u_beadGap: beadGap,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rows = getParam(options, paramDefs, 'rows') * granularity;
    const beadScroll = getParam(options, paramDefs, 'beadScroll');
    const beadsPerRow = getParam(options, paramDefs, 'beadsPerRow');
    const beadGap = getParam(options, paramDefs, 'beadGap');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ry = (y - height / 2) / shortEdge * rows;
      const row = Math.floor(ry);
      const fy = ry - Math.floor(ry) - 0.5; // [-0.5, 0.5] within the row
      // Alternating rows counter-scroll for a woven shimmer.
      const dir = (((row % 2) + 2) % 2) === 0 ? 1 : -1;
      const bucket = (((row % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE);
      for (let x = 0; x < width; x++) {
        const bx = (x - width / 2) / shortEdge * beadsPerRow + beadScroll * dir;
        const fx = bx - Math.floor(bx) - 0.5; // [-0.5, 0.5] within the bead

        // Round bead mask: distance from cell center; gaps (outside radius 0.5)
        // darken. Hard step matches the GPU static branch.
        const dist = Math.sqrt(fx * fx + fy * fy);
        const shade = dist < 0.5 ? 1 : 1 - beadGap;

        const [cr, cg, cb] = colors[bucket];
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
