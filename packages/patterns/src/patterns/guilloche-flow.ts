/**
 * guilloche-flow.ts — interwoven guilloche sine bands flowing sideways
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001.
 *
 * Two phase-shifted sine ribbons (the classic guilloche interlace) run across
 * the canvas. Each pixel's distance to the nearer ribbon, quantized into bands,
 * selects a palette index. A modulatable phase (`flow`) shifts the ribbons'
 * horizontal phase so the interlace appears to flow. The shader contains NO time
 * math — `flow` is host-resolved per frame.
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

const PATTERN_NAME = 'guilloche-flow';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal flow phase added to the ribbon argument. Host runs
  // resolveModulatedParams BEFORE buildUniforms / generate(), so this already
  // holds the per-frame value. NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'flow',
    label: 'Flow',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of sine wavelengths across the canvas width.
  {
    type: 'slider',
    key: 'waves',
    label: 'Wave Count',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 5,
  },
  // Vertical amplitude of the interlacing ribbons (in cell units).
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Ribbon Amplitude',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps `flow` across exactly one full 2π ribbon cycle
 * per 4s loop. Because the ribbon argument is periodic in 2π, the sawtooth wraps
 * exactly at the cycle boundary → seamless flow. Integer rate guarantees the LFO
 * returns to its start value at loop end (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  flow: {
    paramKey: 'flow',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared guilloche math (must match guilloche-flow.frag exactly)
// ─────────────────────────────────────────────────────────────────────────────

/** Distance from a normalized y to the nearer of two interlaced sine ribbons. */
function ribbonDistance(
  nx: number,
  ny: number,
  waves: number,
  amplitude: number,
  flow: number,
): number {
  const arg = nx * waves * TWO_PI + flow * TWO_PI;
  const yA = 0.5 + amplitude * Math.sin(arg);
  const yB = 0.5 + amplitude * Math.sin(arg + Math.PI);
  return Math.min(Math.abs(ny - yA), Math.abs(ny - yB));
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — guilloche bands cycle through palette[0..7]
export const guillocheFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Guilloche Flow',
  description: 'Interwoven guilloche ribbons flowing sideways — minimal GPU cost',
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
    loadFragSource: () => import('./guilloche-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flow = getParam(options, paramDefs, 'flow');
      const waves = getParam(options, paramDefs, 'waves');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      return {
        u_rows: 4 * granularity, // base 4 ribbon rows down, granularity folded
        u_flow: flow,
        u_waves: waves,
        u_amplitude: amplitude,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rows = 4 * granularity;
    const flow = getParam(options, paramDefs, 'flow');
    const waves = getParam(options, paramDefs, 'waves');
    const amplitude = getParam(options, paramDefs, 'amplitude');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const rowF = (y / shortEdge) * rows;
      const ny = rowF - Math.floor(rowF);
      for (let x = 0; x < width; x++) {
        const nx = x / width;

        const dist = ribbonDistance(nx, ny, waves, amplitude, flow);
        // Quantize distance into bands; offset by row index for vertical variety.
        const band = Math.floor(dist * 16.0) + Math.floor(rowF);

        const bucketRaw = band;
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
