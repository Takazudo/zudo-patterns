/**
 * scatter-drift-field — field of scattered dots (jittered per cell) that drift
 * horizontally with a host-resolved phase (animated GLSL pattern).
 *
 * Dots & Spots family, batch basic-143 (epic pgen#2934 Basics Wave 1).
 *
 * Each grid cell holds one dot whose center is jittered by a hash of the cell
 * index, so the field reads as a random scatter rather than a rigid grid. A
 * host-resolved `driftPhase` scrolls the whole field horizontally (the sample x
 * is shifted before flooring), so the scatter glides sideways and wraps
 * seamlessly. The shader contains NO time math.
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
// Byte-exact CPU↔GPU hash mirror of lib/hash.glsl (hash22). Using the canonical
// helper keeps the static u_modActive==0.0 branch bit-identical to generate().
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'scatter-drift-field';

const PALETTE_SIZE = 8;
const BASE_CELL = 48;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved drift phase (px). Default 0 = static.
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -200,
    max: 200,
    step: 0.5,
    defaultValue: 0,
  },
  // Dot radius in px (pre-granularity). Default 6.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps driftPhase across one full cell per 4s loop so
 * the scatter scrolls one cell sideways and wraps exactly at the seam
 * (loopable: true). Depth = BASE_CELL — one cell of travel.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_CELL],
  },
};

// scheme-mode: indexed — dots cycle through palette[1..7]; bg = palette[0]
export const scatterDriftField: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Scatter Drift Field',
  description: 'Randomly scattered dots that drift sideways and wrap seamlessly',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a hash + a circle test, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scatter-drift-field.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');

      const cell = BASE_CELL / granularity;

      return {
        u_cell: cell,
        u_dotRadius: dotRadius / granularity,
        u_driftPhase: driftPhase / granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const driftPhase = getParam(options, paramDefs, 'driftPhase') / granularity;
    const dotRadius = getParam(options, paramDefs, 'dotRadius') / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Drift shifts the sample x leftward; field scrolls right.
        const sx = x + driftPhase;
        const sy = y;

        const ci = Math.floor(sx / cell);
        const ri = Math.floor(sy / cell);

        // Jitter the dot center within the cell by a per-cell hash.
        const [jx, jy] = hash22(ci, ri);
        const cx = (ci + jx) * cell;
        const cy = (ri + jy) * cell;

        const dx = sx - cx;
        const dy = sy - cy;
        const inside = dx * dx + dy * dy <= dotRadius * dotRadius;

        const colorIdx = (((ci - ri) % 7) + 7) % 7 + 1; // 1..7

        let r: number;
        let g: number;
        let b: number;
        if (inside) {
          const [cr, cg, cb] = colors[colorIdx];
          r = cr;
          g = cg;
          b = cb;
        } else {
          r = bg[0];
          g = bg[1];
          b = bg[2];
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
