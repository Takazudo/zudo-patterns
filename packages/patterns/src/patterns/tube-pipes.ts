/**
 * tube-pipes.ts — animated 3D-pipes maze (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645.
 *
 * The classic 3D-pipes screensaver maze: each grid cell carries either a
 * straight run (horizontal or vertical) or an elbow joint connecting two edges,
 * chosen deterministically per cell by hash. A pixel's distance to the cell's
 * pipe centerline drives a round, lit-metal cylinder shade (sqrt(1-(d/r)^2)
 * plus a specular pop). A host-resolved `flowPhase` flows a highlight band along
 * the pipe length. The shader contains NO time math — flowPhase is host-resolved.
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

const PATTERN_NAME = 'tube-pipes';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Pipe radius as a fraction of cell size.
const TUBE_RADIUS_FRAC = 0.22;
// flowPhase sweep depth for one seamless loop.
const FLOW_PERIOD = TWO_PI;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tubeRadius',
    label: 'Tube Radius',
    min: 0.5,
    max: 1.6,
    step: 0.02,
    defaultValue: 1,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // seedRandomize:false (0 PRNG draws; no randomizeDefaults), not modulatable.
  //
  // Base pipe-cell count across the short edge (before granularity) — the maze
  // density. Default 7 ≡ old BASE_CELLS. Folded with granularity into u_cells.
  {
    type: 'slider',
    key: 'cells',
    label: 'Pipe Density',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  // Angular frequency of the flowing specular streak along the pipe length.
  // Default 6.0 ≡ old FLOW_FREQ. Controls how tight the specular banding is.
  {
    type: 'slider',
    key: 'flowFreq',
    label: 'Highlight Frequency',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 sweeps flowPhase one full highlight period per 4s loop;
 * integer rate + one-period depth keeps the seam invisible.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FLOW_PERIOD],
  },
};

// ── Exact mirror of the GLSL lib hash (hash.glsl) ───────────────────────────
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
function floatBitsToUint(x: number): number {
  f32[0] = x;
  return u32[0];
}
function iqint1(n: number): number {
  n = n >>> 0;
  n = ((n << 13) ^ n) >>> 0;
  const inner = (Math.imul(Math.imul(n, n), 15731) + 789221) >>> 0;
  n = (Math.imul(n, inner) + 1376312589) >>> 0;
  return n >>> 0;
}
function uintToUnitFloat(n: number): number {
  return (n >>> 0) / 4294967296.0;
}
function hash21(x: number, y: number): number {
  const a = iqint1(floatBitsToUint(x));
  const b = iqint1((floatBitsToUint(y) + a) >>> 0);
  return uintToUnitFloat(b);
}

/**
 * Resolve pipe color/shade for cell-local coords (cx, cy) in [0,1]^2. Pipe type
 * (0=horizontal, 1=vertical, 2..5=elbows) is chosen per cell by hash. Returns
 * the distance to the centerline and the along-length parameter for the flow.
 */
function pipeShade(
  cx: number,
  cy: number,
  cellX: number,
  cellY: number,
  radius: number,
  flowPhase: number,
  flowFreq: number,
  colors: [number, number, number][],
  bg: [number, number, number],
): [number, number, number] {
  const h = hash21(cellX, cellY);
  const ptype = Math.floor(h * 6); // 0..5

  let d: number;
  let along: number;
  if (ptype === 0) {
    // Horizontal run through cell center.
    d = Math.abs(cy - 0.5);
    along = cx;
  } else if (ptype === 1) {
    // Vertical run.
    d = Math.abs(cx - 0.5);
    along = cy;
  } else {
    // Elbow: quarter arc of radius 0.5 from one of the 4 corners.
    let ccx: number, ccy: number;
    if (ptype === 2) {
      ccx = 0; ccy = 0;
    } else if (ptype === 3) {
      ccx = 1; ccy = 0;
    } else if (ptype === 4) {
      ccx = 1; ccy = 1;
    } else {
      ccx = 0; ccy = 1;
    }
    const rr = Math.hypot(cx - ccx, cy - ccy);
    d = Math.abs(rr - 0.5);
    along = Math.atan2(cy - ccy, cx - ccx) / (Math.PI / 2); // ~[0,1] over quarter
  }

  const t = d / radius;
  const shade = t < 1 ? Math.sqrt(1 - t * t) : 0;
  if (shade <= 0) return bg;

  const ci = 1 + ((((cellX * 5 + cellY * 3 + ptype) % 7) + 7) % 7);
  const base = colors[ci];
  // Lit metal: round shade + flowing specular streak + a fixed rim spec.
  const hi = 0.5 + 0.5 * Math.cos(along * flowFreq - flowPhase);
  const spec = Math.pow(shade, 6) * 0.6; // bright rim down the pipe crest
  const lit = shade * (0.5 + 0.3 * hi) + spec;
  return [
    Math.round(Math.min(255, base[0] * lit + spec * 60)),
    Math.round(Math.min(255, base[1] * lit + spec * 60)),
    Math.round(Math.min(255, base[2] * lit + spec * 60)),
  ];
}

// scheme-mode: semantic — bg fills the field, fg pool shades the metal pipes
export const tubePipes: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tube Pipes',
  description:
    '3D-pipes maze of lit metal tubes — straight runs and elbow joints with a flowing specular highlight',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel hash + hypot/atan2 + sqrt + pow specular.
  perfScore: {
    reference: { isolated_p75_ms: 6.5, composite_4_p75_ms: 13.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./tube-pipes.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cells = getParam(options, paramDefs, 'cells');
      const tubeRadius = getParam(options, paramDefs, 'tubeRadius');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const flowFreq = getParam(options, paramDefs, 'flowFreq');
      return {
        u_cells: cells * granularity, // cells + granularity folded here
        u_tubeRadius: TUBE_RADIUS_FRAC * tubeRadius,
        u_flowPhase: flowPhase,
        u_flowFreq: flowFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'cells') * granularity;
    const radius = TUBE_RADIUS_FRAC * getParam(options, paramDefs, 'tubeRadius');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const flowFreq = getParam(options, paramDefs, 'flowFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const shortEdge = Math.min(width, height);
    const cellPx = shortEdge / cells;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = y / cellPx;
      const cellY = Math.floor(gy);
      const cy = gy - cellY;
      for (let x = 0; x < width; x++) {
        const gx = x / cellPx;
        const cellX = Math.floor(gx);
        const cx = gx - cellX;
        const [r, g, b] = pipeShade(
          cx,
          cy,
          cellX,
          cellY,
          radius,
          flowPhase,
          flowFreq,
          colors,
          bg,
        );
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
