/**
 * interlace-ribbon-flow.ts — orthogonally interlaced ribbons (over/under basket
 * weave) with a highlight that flows along the ribbons (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * Horizontal and vertical ribbon families interlace in a checkerboard over/under
 * (basket weave). A host-resolved `flowPhase` slides a brightness band along each
 * ribbon's long axis so the highlight appears to flow through the weave. The
 * shader contains NO time math — `flowPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'interlace-ribbon-flow';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Flow offset along ribbons (in cells). Host pre-resolves; NO time math in
  // shader. Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ─
  // Ribbon cells across the short edge.
  {
    type: 'slider',
    key: 'ribbonCount',
    label: 'Ribbon Count',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  // Ribbon half-width as a fraction of the cell.
  {
    type: 'slider',
    key: 'ribbonWidth',
    label: 'Ribbon Width',
    min: 0.1,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.36,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps flowPhase by one full cell per 4s loop, so the
 * highlight flows exactly one ribbon period and wraps seamlessly (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — ribbons + ground cycle through palette[0..7]
export const interlaceRibbonFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Interlace Ribbon Flow',
  description: 'Over/under basket-weave ribbons with a highlight flowing through them',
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
    loadFragSource: () => import('./interlace-ribbon-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const ribbonCount = getParam(options, paramDefs, 'ribbonCount');
      const ribbonWidth = getParam(options, paramDefs, 'ribbonWidth');
      return {
        u_ribbons: ribbonCount * granularity,
        u_flowPhase: flowPhase,
        u_ribbonWidth: ribbonWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ribbonCount = getParam(options, paramDefs, 'ribbonCount');
    const ribbons = ribbonCount * granularity;
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const ribbonWidth = getParam(options, paramDefs, 'ribbonWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * ribbons;
      for (let x = 0; x < width; x++) {
        const u = (x / shortEdge) * ribbons;

        const colF = Math.floor(u);
        const rowF = Math.floor(v);
        const fracU = u - colF;
        const fracV = v - rowF;

        // Basket-weave parity: which family is "over" in this cell.
        const over = ((colF + rowF) % 2 + 2) % 2;

        // Ribbon body tests for each family (centred at 0.5).
        const onVertical = Math.abs(fracU - 0.5) < ribbonWidth;
        const onHorizontal = Math.abs(fracV - 0.5) < ribbonWidth;

        // Flow band travels along each ribbon's long axis.
        const flowH = Math.floor(u + flowPhase); // horizontal ribbon flows in u
        const flowV = Math.floor(v + flowPhase); // vertical ribbon flows in v

        let bucket: number;
        if (over === 0 ? onVertical : onHorizontal) {
          // Over ribbon — flows along its axis.
          const band = over === 0 ? flowV : flowH;
          bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        } else if (over === 0 ? onHorizontal : onVertical) {
          // Under ribbon — offset colour so crossings read.
          const band = (over === 0 ? flowH : flowV) + 3;
          bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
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
