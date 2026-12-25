/**
 * pinna-illusion-drift.ts — Pinna peripheral-drift creep (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * Concentric rings of small tilted patches whose tilt sign alternates ring by
 * ring. The luminance asymmetry drives the Pinna-Brelstaff peripheral-drift
 * illusion — the rings seem to creep/rotate when not fixated. A host-resolved
 * `driftPhase` slides the patch phase so the creep becomes literal motion. NO
 * time math — `driftPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'pinna-illusion-drift';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'patches',
    label: 'Patches per Ring',
    min: 8,
    max: 64,
    step: 1,
    defaultValue: 28,
  },
  granularityParam(),
];

/** Sawtooth ramp creeps driftPhase one patch period per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — patch luminance steps cycle through palette[0..7]
export const pinnaIllusionDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pinna Illusion Drift',
  description: 'Concentric rings of tilted patches that creep with the Pinna peripheral-drift illusion',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one atan + a few trig/floor ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pinna-illusion-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const rings = getParam(options, paramDefs, 'rings');
      const patches = getParam(options, paramDefs, 'patches');
      return {
        u_driftPhase: driftPhase,
        u_rings: rings * granularity, // rings + granularity folded
        u_patches: patches,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const ringScale = getParam(options, paramDefs, 'rings') * granularity;
    const patches = getParam(options, paramDefs, 'patches');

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

        const rm = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        const ringF = rm * ringScale;
        const ringIdx = Math.floor(ringF);
        // Alternate rings drift in opposite directions (creep illusion driver).
        // Parity-safe for negative rings (mirrors GLSL mod(ringIdx, 2.0)).
        const dir = ((ringIdx % 2) + 2) % 2 < 1 ? 1 : -1;
        const ang01 = angle / TWO_PI + 0.5 + driftPhase * dir;

        // Tilted micro-patch luminance: combine angular patch index + ring index.
        const patchIdx = Math.floor(ang01 * patches);
        const bucketRaw = patchIdx + ringIdx;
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
