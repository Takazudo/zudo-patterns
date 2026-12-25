/**
 * runic-stave-scroll.ts — bands of runic stave marks scrolling vertically
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * Horizontal rows carry runic stave marks (vertical staves crossed by angled
 * branch strokes, abstracted to a deterministic per-cell hash of stroke angle).
 * A host-resolved `scrollPhase` shifts the rows vertically so the runic text
 * scrolls. The shader contains NO time math — `scrollPhase` is host-resolved per
 * frame.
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

const PATTERN_NAME = 'runic-stave-scroll';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Vertical scroll offset (in rows). Host pre-resolves; NO time math in shader.
  // Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ─
  // Stave columns across the short edge.
  {
    type: 'slider',
    key: 'staveCount',
    label: 'Stave Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  // Branch-stroke half-width as a fraction of the cell.
  {
    type: 'slider',
    key: 'markWidth',
    label: 'Mark Width',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps scrollPhase by one full row per 4s loop, so the
 * runic rows scroll exactly one period and wrap seamlessly (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

/** Deterministic per-cell hash in [0,1) — picks the rune's stroke style. */
function cellHash(c: number, r: number): number {
  const s = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

// scheme-mode: indexed — staves + marks cycle through palette[0..7]
export const runicStaveScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Runic Stave Scroll',
  description: 'Vertical runic stave marks scrolling like a moving inscription',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./runic-stave-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const staveCount = getParam(options, paramDefs, 'staveCount');
      const markWidth = getParam(options, paramDefs, 'markWidth');
      return {
        u_staves: staveCount * granularity,
        u_scrollPhase: scrollPhase,
        u_markWidth: markWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const staveCount = getParam(options, paramDefs, 'staveCount');
    const staves = staveCount * granularity;
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
    const markWidth = getParam(options, paramDefs, 'markWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * staves + scrollPhase;
      for (let x = 0; x < width; x++) {
        const u = (x / shortEdge) * staves;

        const colF = Math.floor(u);
        const rowF = Math.floor(v);
        const fracU = u - colF;
        const fracV = v - rowF;
        const staveDist = Math.abs(fracU - 0.5);

        // Per-cell stroke style: diagonal branch crossing the stave.
        const h = cellHash(colF, rowF);
        const branchY = h; // where the branch crosses the cell, 0..1
        const branchDist = Math.abs(fracV - branchY);

        let bucket: number;
        if (staveDist < 0.05) {
          bucket = ((colF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        } else if (branchDist < markWidth) {
          bucket =
            (((colF + rowF) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        } else {
          bucket = PALETTE_SIZE - 1; // ground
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
