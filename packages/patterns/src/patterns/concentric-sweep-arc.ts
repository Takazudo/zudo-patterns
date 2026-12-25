/**
 * concentric-sweep-arc.ts — concentric rings lit by a rotating angular sweep (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * Concentric ring bands about the canvas center, each bucketed into a palette
 * color with a hard floor(). A radar-style angular sweep window rotates about
 * the center driven by a host-resolved phase param (`sweepPhase`, default 0):
 * pixels inside the leading sweep arc are lit with their ring color, the rest
 * fall to the background. NO time math — `sweepPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'concentric-sweep-arc';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Sweep rotation phase in turns. Host pre-resolves it per frame
  // (resolveModulatedParams runs BEFORE buildUniforms/generate). NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of concentric ring bands across the short half-edge. Default 8.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Angular width of the lit sweep arc, as a fraction of a full turn. Default 0.5.
  {
    type: 'slider',
    key: 'sweepWidth',
    label: 'Sweep Width',
    min: 0.05,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 advances sweepPhase by exactly one full turn per 4s
 * loop, so the sweep arc rotates seamlessly. Integer rate guarantees the LFO
 * returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — ring bands cycle through palette[0..7]
export const concentricSweepArc: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Concentric Sweep Arc',
  description: 'Concentric rings revealed by a rotating radar sweep arc — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + atan + a couple of floor/arith ops per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./concentric-sweep-arc.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const sweepWidth = getParam(options, paramDefs, 'sweepWidth');

      // ringScale = ringCount * granularity. Same fold order as generate() so
      // the static (u_modActive==0.0) branch byte-matches.
      return {
        u_ringScale: Math.fround(ringCount * granularity),
        u_sweepPhase: sweepPhase,
        u_sweepWidth: sweepWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const ringScale = Math.fround(ringCount * granularity);
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const sweepWidth = getParam(options, paramDefs, 'sweepWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const halfEdge = shortEdge / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = y - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x - width / 2;

        const r = Math.sqrt(px * px + py * py) / halfEdge;
        const angle = Math.atan2(py, px);

        // Concentric ring band → palette bucket (hard floor — byte-stable).
        const bandRaw = Math.floor(r * ringScale);
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Angular position rotated by the sweep phase, wrapped into [0,1).
        const sweep01Raw = angle / TWO_PI + 0.5 - sweepPhase;
        const sweep01 = sweep01Raw - Math.floor(sweep01Raw);

        // Lit only inside the leading sweep arc window.
        const lit = sweep01 < sweepWidth;

        const [cr, cg, cb] = lit ? colors[bucket] : colors[0];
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
