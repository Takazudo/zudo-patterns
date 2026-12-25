/**
 * enigma-rotation.ts — Enigma phantom-rotation illusion (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * Fine radial spokes overlaid with concentric coloured ring zones — the Enigma
 * figure, in which the ring zones appear to rotate even though nothing moves. A
 * host-resolved `rotPhase` slides the spoke phase within each ring band, turning
 * the phantom rotation into literal counter-rotating motion. NO time math —
 * `rotPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'enigma-rotation';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rotPhase',
    label: 'Rotation Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 16,
    max: 180,
    step: 1,
    defaultValue: 80,
  },
  {
    type: 'slider',
    key: 'zones',
    label: 'Ring Zones',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/** Sawtooth ramp drifts rotPhase one spoke period per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  rotPhase: {
    paramKey: 'rotPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — spoke/zone combination cycles through palette[0..7]
export const enigmaRotation: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Enigma Rotation',
  description: 'Radial spokes under concentric ring zones that fuse into the Enigma phantom-rotation illusion',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one atan + a few floor/mod ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./enigma-rotation.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rotPhase = getParam(options, paramDefs, 'rotPhase');
      const spokes = getParam(options, paramDefs, 'spokes');
      const zones = getParam(options, paramDefs, 'zones');
      return {
        u_rotPhase: rotPhase,
        u_spokes: spokes,
        u_zones: zones * granularity, // zones + granularity folded
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rotPhase = getParam(options, paramDefs, 'rotPhase');
    const spokes = getParam(options, paramDefs, 'spokes');
    const zoneScale = getParam(options, paramDefs, 'zones') * granularity;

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

        const zoneF = rm * zoneScale;
        const zoneIdx = Math.floor(zoneF);
        // Alternate zones counter-rotate (phantom-rotation driver).
        const dir = ((zoneIdx % 2) + 2) % 2 < 1 ? 1 : -1;
        const ang01 = angle / TWO_PI + 0.5 + rotPhase * dir;

        const spokeIdx = Math.floor(ang01 * spokes);
        const bucketRaw = spokeIdx + zoneIdx;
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
