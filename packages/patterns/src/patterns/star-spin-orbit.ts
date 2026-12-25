/**
 * star-spin-orbit.ts — grid of stars that spin in place (animated GLSL pattern).
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * A centered cell grid; each cell holds an N-point star drawn via a polar
 * radius-threshold metric. The local coordinate is rotated by the host-resolved
 * `spinPhase` (default 0, NO time math) so every star spins about its own
 * center. Each cell's color bucket comes from the canonical hash22 (stable per
 * cell). Hard threshold + integer bucket keep CPU/GPU static-branch parity.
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
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'star-spin-orbit';

const PALETTE_SIZE = 8;
const BASE_CELL = 56;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Number of star points.
  {
    type: 'slider',
    key: 'starPoints',
    label: 'Star Points',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  // Inner/outer radius ratio (notch depth).
  {
    type: 'slider',
    key: 'innerRatio',
    label: 'Inner Ratio',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.45,
  },
  // Outer star radius as fraction of half-cell.
  {
    type: 'slider',
    key: 'starRadius',
    label: 'Star Radius',
    min: 0.3,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.7,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — stars colored from palette[1..7]
export const starSpinOrbit: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Star Spin Orbit',
  description: 'Grid of stars spinning about their centers — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./star-spin-orbit.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const starPoints = getParam(options, paramDefs, 'starPoints');
      const innerRatio = getParam(options, paramDefs, 'innerRatio');
      const starRadius = getParam(options, paramDefs, 'starRadius');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_spinPhase: spinPhase,
        u_starPoints: starPoints,
        u_innerRatio: innerRatio,
        u_starRadius: starRadius,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const starPoints = getParam(options, paramDefs, 'starPoints');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const starRadius = getParam(options, paramDefs, 'starRadius');

    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgr, bgg, bgb] = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const gx = x / cell;
        const gy = y / cell;
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci - 0.5;
        const ly = gy - cj - 0.5;

        // Polar coords, rotated by host-resolved spin phase.
        const ang = Math.atan2(ly, lx) + spinPhase * TWO_PI;
        const rad = Math.sqrt(lx * lx + ly * ly);

        // N-point star radius threshold: outer*lerp between inner and 1.
        const k = Math.cos(ang * starPoints) * 0.5 + 0.5; // [0,1]
        const thresh = (starRadius * 0.5) * (innerRatio + (1 - innerRatio) * k);

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (rad < thresh) {
          // Per-cell color bucket from canonical hash22 (stable).
          const [h0] = hash22(ci, cj);
          const bucketRaw = Math.floor(h0 * 7) + 1; // palette[1..7]
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const safe = bucket === 0 ? 1 : bucket;
          [r, g, b] = colors[safe];
        }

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
