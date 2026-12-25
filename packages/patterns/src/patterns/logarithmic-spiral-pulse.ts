/**
 * logarithmic-spiral-pulse.ts — logarithmic-spiral arm banding, pulsing (animated twin).
 *
 * Curves & Spirographs family, batch basic-164 (epic pgen#2957, sub pgen#2975).
 *
 * Each pixel maps to polar coords. A logarithmic spiral coordinate
 * (log(r)*tightness - arms*angle) is banded into palette buckets via floor(),
 * giving equiangular spiral arms. The motion param `pulsePhase` scrolls the
 * spiral coordinate so the arms pulse outward across the loop. The .frag
 * contains NO time math — `pulsePhase` is host-resolved.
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

const PATTERN_NAME = 'logarithmic-spiral-pulse';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
// Small radius floor so log(r) at r→0 stays finite. Technical epsilon.
const RADIUS_FLOOR = 0.0025;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'arms',
    label: 'Spiral Arms',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'tightness',
    label: 'Tightness',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — spiral arms cycle through palette[0..7]
export const logarithmicSpiralPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Logarithmic Spiral Pulse',
  description: 'Equiangular logarithmic-spiral arms that pulse outward from the center over the loop',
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
    loadFragSource: () => import('./logarithmic-spiral-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const arms = getParam(options, paramDefs, 'arms');
      const tightness = getParam(options, paramDefs, 'tightness');
      return {
        u_pulsePhase: pulsePhase,
        u_arms: arms,
        u_tightness: Math.fround(tightness * granularity),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const arms = getParam(options, paramDefs, 'arms');
    const tightness = Math.fround(getParam(options, paramDefs, 'tightness') * granularity);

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

        const rm = Math.max(Math.sqrt(px * px + py * py), RADIUS_FLOOR);
        const angle = Math.atan2(py, px);

        // Logarithmic-spiral coordinate; pulsePhase scrolls it outward.
        const spiral = Math.fround(
          Math.fround(Math.log(rm) * tightness) -
            Math.fround(arms * (angle / TWO_PI)) +
            pulsePhase,
        );
        const bucketRaw = Math.floor(spiral);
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
