/**
 * tuareg-cross-grid.ts — Tuareg Agadez-cross lattice that scrolls (animated).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models the Tuareg cross (croix d'Agadez) repeated on a grid: each cell holds
 * a plus/cross glyph carved from the cell's center cross-arms. A cell's palette
 * band buckets from its (col + row) lattice index; an arm-mask darkens the
 * cell's corners so the cross silhouette reads. The host-resolved `crossScroll`
 * param scrolls the lattice diagonally. The shader contains NO time math —
 * `crossScroll` is host-resolved per frame.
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

const PATTERN_NAME = 'tuareg-cross-grid';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Diagonal lattice offset added to BOTH axes. Host-resolved before
  // buildUniforms / generate(). NO time math in the shader. Default 0.
  {
    type: 'slider',
    key: 'crossScroll',
    label: 'Cross Scroll',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of cross cells across the shorter axis.
  {
    type: 'slider',
    key: 'crosses',
    label: 'Cross Cells',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 7,
  },
  // Arm thickness of the cross glyph (fraction of the cell half-width).
  {
    type: 'slider',
    key: 'armWidth',
    label: 'Arm Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Corner darkening — contrast of the cross silhouette against the cell ground.
  {
    type: 'slider',
    key: 'cornerDark',
    label: 'Corner Dark',
    min: 0,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.55,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 scrolls the lattice exactly one cell per 4s loop.
 * Depth = 1 = one cell, so the crosses return to their start at the loop
 * boundary (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  crossScroll: {
    paramKey: 'crossScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — cross cells cycle through palette[0..7]
export const tuaregCrossGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tuareg Cross Grid',
  description: 'Tuareg Agadez-cross lattice scrolling diagonally across the field',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/fract()/abs() ops per pixel, no loops/noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tuareg-cross-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const crossScroll = getParam(options, paramDefs, 'crossScroll');
      const crosses = getParam(options, paramDefs, 'crosses');
      const armWidth = getParam(options, paramDefs, 'armWidth');
      const cornerDark = getParam(options, paramDefs, 'cornerDark');

      return {
        u_crosses: crosses * granularity, // granularity folded here
        u_crossScroll: crossScroll,
        u_armWidth: armWidth,
        u_cornerDark: cornerDark,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const crosses = getParam(options, paramDefs, 'crosses') * granularity;
    const crossScroll = getParam(options, paramDefs, 'crossScroll');
    const armWidth = getParam(options, paramDefs, 'armWidth');
    const cornerDark = getParam(options, paramDefs, 'cornerDark');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y - height / 2) / shortEdge * crosses + crossScroll;
      const row = Math.floor(gy);
      // Distance from the cell center on the y-axis, [0, 0.5].
      const fy = Math.abs(gy - Math.floor(gy) - 0.5);
      for (let x = 0; x < width; x++) {
        const gx = (x - width / 2) / shortEdge * crosses + crossScroll;
        const col = Math.floor(gx);
        const fx = Math.abs(gx - Math.floor(gx) - 0.5);

        const bandRaw = col + row;
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Cross mask: a pixel is "on the cross" if it lies within armWidth of
        // either axis through the cell center. Corners (outside both) darken.
        const onCross = fx < armWidth || fy < armWidth;
        const shade = onCross ? 1 : 1 - cornerDark;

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
