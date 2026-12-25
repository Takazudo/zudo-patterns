/**
 * same-komon-pulse.ts — Same-komon (鮫小紋) shark-skin fine dots, shimmering (animated GLSL pattern).
 *
 * Batch D: Geometric Wagara (pgen#3031).
 *
 * Same-komon is the fine-dot "shark skin" komon — minute dots arranged in
 * dense concentric arced rows (like a fan of overlapping scales). A
 * host-resolved `shimmer` phase cycles a palette index across the arc rows so
 * the field subtly glints; default 0 = static. The shader contains NO time math
 * — `shimmer` is host-resolved per frame.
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

const PATTERN_NAME = 'same-komon-pulse';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'shimmer',
    label: 'Shimmer',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Dot Spacing',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `shimmer` once per 4s loop, drifting the lit arc
 * row across the field. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmer: {
    paramKey: 'shimmer',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — dot rows pick palette colors; gaps use bg
export const sameKomonPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Same Komon Pulse',
  description: 'Fine shark-skin dots in dense arced rows with a subtle shimmer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel arc distance + dot test, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./same-komon-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      const shimmer = getParam(options, paramDefs, 'shimmer');
      return {
        u_shimmer: shimmer,
        u_spacing: cellSize / granularity,
        u_dotSize: dotSize,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const spacing = Math.max(cellSize / granularity, 1);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const shimmer = getParam(options, paramDefs, 'shimmer');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Arc center anchored above the canvas so rows fan downward like shark skin.
    const cx = width * 0.5;
    const cy = -height * 0.6;
    const armCount = PALETTE_SIZE - 1;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const radius = Math.sqrt(dx * dx + dy * dy);
        // Which arc row this pixel belongs to.
        const rowF = radius / spacing;
        const row = Math.floor(rowF);
        // Dots staggered along each arc by angle; finer rows farther out.
        const ang = Math.atan2(dy, dx);
        const along = (ang * radius) / spacing;
        const col = Math.floor(along);
        // Local position inside the dot cell.
        const lr = rowF - row - 0.5;
        const lc = along - col - 0.5;
        const d = Math.sqrt(lr * lr + lc * lc);

        let bucket: number;
        if (d > dotSize) {
          bucket = 0;
        } else {
          // Shimmer shifts the palette index by the row count.
          const shift = Math.floor(shimmer * armCount);
          const armRaw = row + shift;
          bucket = (((armRaw % armCount) + armCount) % armCount) + 1;
        }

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
