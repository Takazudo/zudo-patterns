/**
 * oscilloscope-trace.ts — a CRT oscilloscope grid with a sweeping sine beam
 * (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Draws a graticule grid plus a bright horizontal sine "beam" trace. The beam's
 * horizontal phase advances with the modulatable `tracePhase` carrier so it
 * sweeps left↔right like a live scope readout. The shader contains NO time
 * math — `tracePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'oscilloscope-trace';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved beam sweep phase. Default 0 = static.
  {
    type: 'slider',
    key: 'tracePhase',
    label: 'Trace Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Graticule divisions across the canvas.
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  // Beam wave frequency (cycles across the width).
  {
    type: 'slider',
    key: 'beamWaves',
    label: 'Beam Waves',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // Grid line thickness (fraction of a cell).
  {
    type: 'slider',
    key: 'gridWidth',
    label: 'Grid Width',
    min: 0.01,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.05,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  tracePhase: {
    paramKey: 'tracePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full beam cycle per loop → seamless sweep
  },
};

// scheme-mode: indexed — grid + beam cycle through palette[0..7]
export const oscilloscopeTrace: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Oscilloscope Trace',
  description: 'CRT scope graticule with a sweeping sine beam',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of fract()/abs() compares + one sin() per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./oscilloscope-trace.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const tracePhase = getParam(options, paramDefs, 'tracePhase');
      const divisions = getParam(options, paramDefs, 'divisions');
      const beamWaves = getParam(options, paramDefs, 'beamWaves');
      const gridWidth = getParam(options, paramDefs, 'gridWidth');
      return {
        u_divisions: Math.fround(divisions * granularity),
        u_tracePhase: tracePhase,
        u_beamWaves: beamWaves,
        u_gridWidth: gridWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const tracePhase = getParam(options, paramDefs, 'tracePhase');
    const beamWaves = getParam(options, paramDefs, 'beamWaves');
    const gridWidth = getParam(options, paramDefs, 'gridWidth');
    const divisions = Math.fround(getParam(options, paramDefs, 'divisions') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const vy = Math.fround(y / height);
      // Grid: distance to nearest horizontal graticule line.
      const gy = Math.fround(vy * divisions);
      const gyf = Math.fround(Math.abs(Math.fround(Math.fround(gy - Math.floor(gy)) - 0.5)));
      for (let x = 0; x < width; x++) {
        const vx = Math.fround(x / width);

        const gx = Math.fround(vx * divisions);
        const gxf = Math.fround(Math.abs(Math.fround(Math.fround(gx - Math.floor(gx)) - 0.5)));

        // On a grid line when either axis is near a cell boundary (frac ~ 0.5).
        const onGrid =
          gxf > Math.fround(0.5 - gridWidth) || gyf > Math.fround(0.5 - gridWidth)
            ? 1
            : 0;

        // Beam: a sine curve centered vertically, swept by tracePhase.
        const phase = Math.fround(
          Math.fround(vx + tracePhase) * Math.fround(beamWaves * TWO_PI),
        );
        const beamY = Math.fround(0.5 + Math.fround(Math.sin(phase) * 0.35));
        const beamDist = Math.fround(Math.abs(Math.fround(vy - beamY)));
        const onBeam = beamDist < 0.03 ? 1 : 0;

        // Beam wins over grid. bucket 0 = background.
        let bucket = 0;
        if (onBeam) {
          bucket = 2;
        } else if (onGrid) {
          bucket = 1;
        }
        const cr = colors[bucket][0];
        const cg = colors[bucket][1];
        const cb = colors[bucket][2];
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
