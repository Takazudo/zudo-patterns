/**
 * momiji-drift.ts — Japanese maple leaves (紅葉 momiji) drifting and rotating
 * across the canvas (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029).
 *
 * Momiji (紅葉) is the autumn-maple motif — many five-lobed leaves scattered on a
 * grid, each leaf rotated by its cell hash. A host-resolved `drift` phase slides
 * the whole field downward-and-sideways while spinning each leaf, so leaves
 * appear to tumble and drift. The shader contains NO time math — `drift` is
 * host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'momiji-drift';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'drift',
    label: 'Drift',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Leaf Spacing',
    min: 40,
    max: 200,
    step: 1,
    defaultValue: 96,
  },
  {
    type: 'slider',
    key: 'leafSize',
    label: 'Leaf Size',
    min: 0.2,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `drift` across one full cell period per 4s loop,
 * tumbling the leaves downstream. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  drift: {
    paramKey: 'drift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// Hash a cell coord to a pseudo-random [0,1) — mirror of GLSL hash21.
function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// Five-lobed maple silhouette in local leaf space. Returns true if (lx,ly)
// (normalized to [-1,1]) is inside the leaf. Radial petal modulation gives the
// classic momiji star shape. Mirrors the GLSL momijiShape().
function momijiShape(lx: number, ly: number): boolean {
  const r = Math.sqrt(lx * lx + ly * ly);
  if (r < 0.001) return true;
  const a = Math.atan2(ly, lx);
  // 5 lobes; deep sinus between lobes gives the pointed maple look.
  const lobe = 0.55 + 0.45 * Math.abs(Math.cos((a * 5) / 2));
  return r < lobe;
}

// scheme-mode: indexed — leaves colored from palette[1..7], bg = palette[0]
export const momijiDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Momiji Drift',
  description: 'Five-lobed maple leaves drifting and tumbling across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': per-pixel cell lookup + a few trig ops, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./momiji-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const drift = getParam(options, paramDefs, 'drift');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const leafSize = getParam(options, paramDefs, 'leafSize');
      return {
        u_drift: drift,
        u_cellSize: cellSize / granularity,
        u_leafSize: leafSize,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const drift = getParam(options, paramDefs, 'drift');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cell = Math.max(cellSize, 4);
    const half = leafSize * cell * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Drift slides the field diagonally by one cell over a loop.
    const driftX = drift * cell;
    const driftY = drift * cell;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const px = x + driftX;
        const py = y + driftY;
        const cx = Math.floor(px / cell);
        const cy = Math.floor(py / cell);
        // Center of this cell in shifted space.
        const lxRaw = px - (cx + 0.5) * cell;
        const lyRaw = py - (cy + 0.5) * cell;

        const h = hash21(cx, cy);
        // Per-leaf rotation: static base + drift spin.
        const rot = h * TWO_PI + drift * TWO_PI;
        const cs = Math.cos(rot);
        const sn = Math.sin(rot);
        // Rotate into leaf-local space then normalize to [-1,1].
        const rx = (lxRaw * cs - lyRaw * sn) / half;
        const ry = (lxRaw * sn + lyRaw * cs) / half;

        const idx = (y * width + x) * 4;
        if (momijiShape(rx, ry)) {
          // Leaf color: palette[1..7] by cell hash.
          const bucket = 1 + Math.floor(h * (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1);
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
