/**
 * eightfold-knot-drift.ts — eight-fold interlace knot bands drifting (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * An eight-fold rotational field about the canvas center: angle is folded into
 * `knotFolds` wedges and combined with radius to form interlaced strap bands
 * (the classic eight-point knot). The band index drifts via the host-resolved
 * `knotDrift` param so the interlace appears to weave continuously. The shader
 * contains NO time math — the drift is resolved host-side per frame.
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

const PATTERN_NAME = 'eightfold-knot-drift';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Tiny radius floor so the center stays finite. Technical epsilon — kept hardcoded.
const RADIUS_FLOOR = 0.0025;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Host runs resolveModulatedParams BEFORE buildUniforms / generate(); default
  // MUST be 0 (neutral = static, Convention 2). NO time math in the shader.
  {
    type: 'slider',
    key: 'knotDrift',
    label: 'Knot Drift',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Eight-fold knot → 8 rotational folds. Drives the angular wedge count.
  {
    type: 'slider',
    key: 'knotFolds',
    label: 'Knot Folds',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // Radial strap density. Default 7 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'strapDensity',
    label: 'Strap Density',
    min: 2,
    max: 24,
    step: 0.5,
    defaultValue: 7,
  },
  // How strongly the angular fold twists the strap as radius grows (the weave).
  {
    type: 'slider',
    key: 'weaveTwist',
    label: 'Weave Twist',
    min: -4,
    max: 4,
    step: 0.05,
    defaultValue: 1.5,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps knotDrift across one full strap period per 4s
 * loop → continuous weave. Integer rate + depth=1 ⇒ seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  knotDrift: {
    paramKey: 'knotDrift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// Fold an angle into a triangle wave over `folds` wedges, in [0,1].
function foldAngle(angle: number, folds: number): number {
  const w = (angle / TWO_PI + 0.5) * folds;
  const f = w - Math.floor(w);
  return Math.abs(f - 0.5) * 2;
}

// scheme-mode: indexed — interlace straps cycle through palette[0..7]
export const eightfoldKnotDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Eightfold Knot Drift',
  description: 'Eight-fold interlace knot straps weaving and drifting',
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
    loadFragSource: () => import('./eightfold-knot-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const knotDrift = getParam(options, paramDefs, 'knotDrift');
      const knotFolds = getParam(options, paramDefs, 'knotFolds');
      const strapDensity = getParam(options, paramDefs, 'strapDensity');
      const weaveTwist = getParam(options, paramDefs, 'weaveTwist');
      return {
        u_strapK: strapDensity * granularity,
        u_knotDrift: knotDrift,
        u_knotFolds: knotFolds,
        u_weaveTwist: weaveTwist,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const strapDensity = getParam(options, paramDefs, 'strapDensity');
    const strapK = strapDensity * granularity;
    const knotDrift = getParam(options, paramDefs, 'knotDrift');
    const knotFolds = getParam(options, paramDefs, 'knotFolds');
    const weaveTwist = getParam(options, paramDefs, 'weaveTwist');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const r = Math.max(Math.sqrt(px * px + py * py), RADIUS_FLOOR);
        const angle = Math.atan2(py, px);

        // Angular fold + radial twist → interlaced strap coordinate.
        const fold = foldAngle(angle, knotFolds);
        const band = r * strapK + fold * weaveTwist + knotDrift;
        const bucketRaw = Math.floor(band);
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
