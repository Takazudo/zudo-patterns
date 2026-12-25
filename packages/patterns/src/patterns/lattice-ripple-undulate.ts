/**
 * lattice-ripple-undulate.ts — animated GLSL pattern: a rippling dot lattice
 *
 * Grids & Lattices family, animated. A square lattice of dots displaced by a
 * traveling sine wave so the grid undulates. Motion comes from a host-resolved
 * `wavePhase` (the wave's travel offset); NO time math in the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'lattice-ripple-undulate';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Number of lattice cells across the short edge at granularity 1.
  {
    type: 'slider',
    key: 'gridCells',
    label: 'Grid Cells',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  // Dot radius in cell units (distance from a lattice node).
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Wave displacement amplitude in cell units.
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amount',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Spatial frequency of the traveling sine wave across the lattice.
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Frequency',
    min: 0.2,
    max: 4,
    step: 0.1,
    defaultValue: 1,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Wave travel offset; multiplied by 2π so a 0..1 phase = one full cycle. Host
  // pre-resolves modulation; NO time math. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 sweeps wavePhase 0→1 once per 4s loop, traveling the
 * wave through one full cycle. Since sin is 2π-periodic and we map phase*2π, the
 * loop is seamless. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg field, fg lattice dots displaced by a traveling wave
export const latticeRippleUndulate: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Ripple Undulate',
  description: 'A square lattice of dots rippling under a traveling sine wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': lattice distance + one sin per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lattice-ripple-undulate.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_dotRadius: dotRadius,
        u_waveAmp: waveAmp,
        u_waveFreq: waveFreq,
        u_wavePhase: wavePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [dotR, dotG, dotB] = colors[5]; // lattice dot colour

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / shortEdge) * gridCells;
      for (let x = 0; x < width; x++) {
        const gx = (x / shortEdge) * gridCells;
        // Traveling sine wave shifts gy along gx.
        const gyW = gy + waveAmp * Math.sin(gx * waveFreq + wavePhase * TWO_PI);
        const fx = gx - Math.floor(gx);
        const fyc = gyW - Math.floor(gyW);
        const dcx = Math.min(fx, 1 - fx);
        const dcy = Math.min(fyc, 1 - fyc);
        const distNode = Math.sqrt(dcx * dcx + dcy * dcy);
        const onDot = distNode < dotRadius ? 1 : 0;

        const r = bgR + (dotR - bgR) * onDot;
        const g = bgG + (dotG - bgG) * onDot;
        const b = bgB + (dotB - bgB) * onDot;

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
