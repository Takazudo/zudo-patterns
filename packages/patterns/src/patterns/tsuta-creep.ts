/**
 * tsuta-creep.ts — Japanese ivy (蔦 tsuta) — heart-shaped creeping leaves that
 * crawl across the canvas (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029).
 *
 * Tsuta (蔦) is creeping ivy: rows of distinct heart-shaped (cordate) leaves
 * strung along crawling stems. A host-resolved `creep` phase advances every leaf
 * along its stem direction so the ivy slowly creeps. Distinct from
 * karakusa-vine-creep (abstract arabesque scroll-work): tsuta renders explicit
 * heart-shaped LEAVES on stems, not a continuous scrolling vine ribbon. The
 * shader contains NO time math — `creep` is host-resolved per frame; default 0
 * = static.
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

const PATTERN_NAME = 'tsuta-creep';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'creep',
    label: 'Creep',
    min: -2,
    max: 2,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Leaf Spacing',
    min: 40,
    max: 180,
    step: 1,
    defaultValue: 84,
  },
  {
    type: 'slider',
    key: 'leafSize',
    label: 'Leaf Size',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.42,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 slowly ramps `creep` along the stem direction by one
 * cell per 4s loop, crawling the ivy. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  creep: {
    paramKey: 'creep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// Heart-shaped (cordate ivy) leaf test in local leaf space normalized to ~[-1,1].
// Returns true if inside. Mirrors the GLSL tsuta_heart(). The classic implicit
// heart curve: (x^2 + y^2 - 1)^3 - x^2 y^3 < 0, with y flipped so the lobes
// point up (leaf tip down) like an ivy leaf.
function tsutaHeart(lx: number, ly: number): boolean {
  const x = lx;
  const y = -ly; // flip so the notch is at top
  const a = x * x + y * y - 1;
  return a * a * a - x * x * y * y * y < 0;
}

// scheme-mode: indexed — leaves colored from palette[1..7], bg = palette[0]
export const tsutaCreep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tsuta Creep',
  description: 'Heart-shaped ivy leaves on creeping stems crawling across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': per-pixel cell lookup + heart polynomial, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.3, composite_4_p75_ms: 2.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tsuta-creep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const creep = getParam(options, paramDefs, 'creep');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const leafSize = getParam(options, paramDefs, 'leafSize');
      return {
        u_creep: creep,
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
    const creep = getParam(options, paramDefs, 'creep');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cell = Math.max(cellSize, 6);
    const half = leafSize * cell * 0.5;

    // Creep advances leaves diagonally (stem direction) by one cell per loop.
    const creepX = creep * cell;
    const creepY = creep * cell * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const px = x + creepX;
        const py = y + creepY;
        const cx = Math.floor(px / cell);
        const cy = Math.floor(py / cell);
        const h = hash21(cx, cy);
        // Leaf center: cell center jittered, with alternating-row offset so the
        // ivy reads as staggered creeping rows rather than a rigid grid.
        // Use GLSL mod() semantics (always non-negative) so CPU↔GPU byte-match.
        const rowParity = ((cy % 2) + 2) % 2;
        const stagger = (rowParity < 0.5 ? 0 : 0.5) * cell;
        const lxRaw = px - ((cx + 0.5) * cell + stagger);
        const lyRaw = py - (cy + 0.5) * cell;
        // Slight per-leaf rotation by hash for a natural look (static — no time).
        const rot = (h - 0.5) * 1.2;
        const cs = Math.cos(rot);
        const sn = Math.sin(rot);
        const rx = (lxRaw * cs - lyRaw * sn) / half;
        const ry = (lxRaw * sn + lyRaw * cs) / half;

        const idx = (y * width + x) * 4;
        if (tsutaHeart(rx, ry)) {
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
