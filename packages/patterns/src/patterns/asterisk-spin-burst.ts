/**
 * asterisk-spin-burst.ts — grid of spinning asterisks (animated GLSL pattern).
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * A centered cell grid; each cell holds an asterisk (N radial spokes drawn via
 * an angular-fold bar metric). The whole glyph rotates by the host-resolved
 * `spinPhase` (default 0, NO time math) so spokes sweep around. Each cell's
 * color bucket comes from the canonical hash22 (stable per cell). Hard angular
 * threshold keeps CPU/GPU static-branch parity.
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

const PATTERN_NAME = 'asterisk-spin-burst';

const PALETTE_SIZE = 8;
const BASE_CELL = 54;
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
  // Number of asterisk spokes.
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  // Spoke angular half-width (radians) — bar thickness.
  {
    type: 'slider',
    key: 'spokeWidth',
    label: 'Spoke Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Spoke radius as fraction of half-cell.
  {
    type: 'slider',
    key: 'spokeRadius',
    label: 'Spoke Radius',
    min: 0.3,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.75,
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

// scheme-mode: indexed — asterisks colored from palette[1..7]
export const asteriskSpinBurst: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Asterisk Spin Burst',
  description: 'Grid of asterisks spinning about their centers — minimal GPU cost',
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
    loadFragSource: () => import('./asterisk-spin-burst.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const spokes = getParam(options, paramDefs, 'spokes');
      const spokeWidth = getParam(options, paramDefs, 'spokeWidth');
      const spokeRadius = getParam(options, paramDefs, 'spokeRadius');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_spinPhase: spinPhase,
        u_spokes: spokes,
        u_spokeWidth: spokeWidth,
        u_spokeRadius: spokeRadius,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const spokes = getParam(options, paramDefs, 'spokes');
    const spokeWidth = getParam(options, paramDefs, 'spokeWidth');
    const spokeRadius = getParam(options, paramDefs, 'spokeRadius');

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

        const rad = Math.sqrt(lx * lx + ly * ly);
        // Rotate by spin phase, then fold angle into spoke sectors.
        const ang = Math.atan2(ly, lx) + spinPhase * TWO_PI;
        const sectorAng = TWO_PI / spokes;
        const folded = ((ang % sectorAng) + sectorAng) % sectorAng - sectorAng / 2;
        const onSpoke = Math.abs(folded) < spokeWidth && rad < spokeRadius * 0.5;

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (onSpoke) {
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
