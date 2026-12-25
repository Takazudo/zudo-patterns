/**
 * comet-shower-trails.ts — diagonal comet streaks (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * Long diagonal streaks of light formed by a sheared sine-sum field with a
 * strong directional bias. A modulatable `streakPhase` advects the streaks
 * along their travel axis and cycles the palette so the comets rain across the
 * frame. Hard floor() bucketing keeps the static CPU/GPU outputs identical.
 * The shader contains NO time math — `streakPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'comet-shower-trails';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_FREQ = 6.0;

const paramDefs: ParamDef[] = [
  // Streak elongation — how stretched the comet trails are along the axis.
  {
    type: 'slider',
    key: 'elongation',
    label: 'Elongation',
    min: 1,
    max: 8,
    step: 0.1,
    defaultValue: 4,
  },
  // Streak angle (radians) — travel direction of the shower.
  {
    type: 'slider',
    key: 'angle',
    label: 'Angle',
    min: -3.1416,
    max: 3.1416,
    step: 0.01,
    defaultValue: 0.6,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'streakPhase',
    label: 'Streak Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  streakPhase: {
    paramKey: 'streakPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Sheared sine-sum streak field. Mirrors comet-shower-trails.frag. */
function streakField(
  nx: number,
  ny: number,
  freq: number,
  elong: number,
  ca: number,
  sa: number,
  phase: number,
): number {
  // Rotate into streak space.
  const u = nx * ca - ny * sa;
  const w = nx * sa + ny * ca;
  let v = 0;
  // Along-axis (u) carries the moving bright cores, compressed by elongation.
  v += Math.sin(u * (freq / elong) + phase * 2.0);
  // Cross-axis (w) defines the trail lanes, dense.
  v += Math.sin(w * freq * 1.5);
  v += Math.sin(w * freq * 0.5 + u * 0.3 - phase);
  // v ∈ [-3, 3]; normalize to [0, 1].
  return (v + 3) / 6;
}

// scheme-mode: indexed — the streak field cycles through palette[0..7]
export const cometShowerTrails: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Comet Shower Trails',
  description: 'Long diagonal comet streaks raining across a dark field',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./comet-shower-trails.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const elongation = getParam(options, paramDefs, 'elongation');
      const angle = getParam(options, paramDefs, 'angle');
      const streakPhase = getParam(options, paramDefs, 'streakPhase');
      return {
        u_freq: BASE_FREQ * granularity,
        u_elongation: elongation,
        u_angle: angle,
        u_streakPhase: streakPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const elongation = getParam(options, paramDefs, 'elongation');
    const angle = getParam(options, paramDefs, 'angle');
    const freq = BASE_FREQ * granularity;
    const streakPhase = getParam(options, paramDefs, 'streakPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;
        const field = streakField(nx, ny, freq, elongation, ca, sa, streakPhase);
        const cycled = field + streakPhase / TWO_PI;
        const bucketRaw = Math.floor(cycled * PALETTE_SIZE);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [r, g, b] = colors[bucket];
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
