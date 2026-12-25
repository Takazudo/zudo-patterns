/**
 * arrow-stream-flow.ts — rows of chevron arrows streaming sideways (animated GLSL pattern)
 *
 * Batch 279 — zigzag-chevron +5 (animated).
 *
 * A grid of forward-pointing chevron arrowheads, one color per row, whose
 * horizontal position is offset by a host-resolved phase param (`flowPhase`),
 * so the arrows stream sideways. The shader contains NO time math — `flowPhase`
 * is host-resolved per frame (default 0 ⇒ static output matching the CPU
 * u_modActive==0.0 branch).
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

const PATTERN_NAME = 'arrow-stream-flow';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal stream offset in cells. Host runs resolveModulatedParams BEFORE
  // buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Arrow cell size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 18,
    max: 140,
    step: 1,
    defaultValue: 48,
  },
  // Arrowhead thickness as a fraction of the cell.
  {
    type: 'slider',
    key: 'thickness',
    label: 'Thickness',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps flowPhase across exactly one cell per 4s loop (depth = 1),
 * so the arrows stream one full cell and wrap seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — rows cycle through palette[1..7], bg = palette[0]
export const arrowStreamFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Arrow Stream Flow',
  description: 'Rows of chevron arrows streaming sideways',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': fract/abs + one branch per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./arrow-stream-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const thickness = getParam(options, paramDefs, 'thickness');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');

      // Same fold order as generate(): cell shrinks as granularity grows.
      const cellScale = Math.fround(cellSize / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cellScale: cellScale,
        u_thickness: thickness,
        u_flowPhase: flowPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const thickness = getParam(options, paramDefs, 'thickness');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');

    const cellScale = Math.fround(cellSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / cellScale);
      const rowF = ((row % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1);
      const rowBucket = rowF + 1;
      const ly = y / cellScale - Math.floor(y / cellScale);

      for (let x = 0; x < width; x++) {
        const sx = x + flowPhase * cellScale;
        const lx = sx / cellScale - Math.floor(sx / cellScale);

        // Chevron arrowhead V crease.
        const v = Math.abs(lx - 0.5) * 2;
        const dist = Math.abs(ly - v);
        const ink = dist < thickness;

        const [cr, cg, cb] = ink ? colors[rowBucket] : colors[0];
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
