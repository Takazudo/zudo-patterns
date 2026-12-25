/**
 * orbiting-dot-rings — grid of cells, each holding a dot that orbits around its
 * cell center, all driven by a host-resolved orbit phase (animated GLSL pattern).
 *
 * Dots & Spots family, batch basic-143 (epic pgen#2934 Basics Wave 1).
 *
 * Each cell's dot is offset from the cell center by a fixed orbit radius at an
 * angle = orbitPhase + per-cell hashed start angle, so the whole field of dots
 * circles in a staggered orbital dance as the host-resolved `orbitPhase`
 * advances. The shader contains NO time math.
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
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';
// Byte-exact CPU↔GPU hash mirror of lib/hash.glsl (hash21).
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'orbiting-dot-rings';

const PALETTE_SIZE = 8;
const BASE_CELL = 44;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved orbit phase (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Dot radius as a fraction of the half-cell. Default 0.3.
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Orbit radius as a fraction of the half-cell. Default 0.5.
  {
    type: 'slider',
    key: 'orbitRadius',
    label: 'Orbit Radius',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps orbitPhase across one full 2π revolution per 4s
 * loop, so every dot completes a whole orbit and returns to its start at the
 * seam (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — dots cycle through palette[1..7]; bg = palette[0]
export const orbitingDotRings: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orbiting Dot Rings',
  description: 'Grid of dots each orbiting its cell center in a staggered dance',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a hash + a sin/cos + a circle test, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./orbiting-dot-rings.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      const orbitRadius = getParam(options, paramDefs, 'orbitRadius');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_dotSize: dotSize,
        u_orbitRadius: orbitRadius,
        u_orbitPhase: orbitPhase,
        u_gridOrigin: [ox, oy],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const orbitRadius = getParam(options, paramDefs, 'orbitRadius');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = cell * 0.5;
    const dotR = half * dotSize;
    const orbR = half * orbitRadius;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const lx = x - ox;
        const ly = y - oy;

        const ci = Math.floor(lx / cell);
        const ri = Math.floor(ly / cell);

        const cellCx = ci * cell + half;
        const cellCy = ri * cell + half;

        // Per-cell start angle → staggered orbits.
        const startAngle = hash21(ci, ri) * TWO_PI;
        const angle = orbitPhase + startAngle;
        const dotCx = cellCx + Math.cos(angle) * orbR;
        const dotCy = cellCy + Math.sin(angle) * orbR;

        const dx = lx - dotCx;
        const dy = ly - dotCy;
        const inside = dx * dx + dy * dy <= dotR * dotR;

        const colorIdx = (((ci * 3 + ri * 2) % 7) + 7) % 7 + 1; // 1..7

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
