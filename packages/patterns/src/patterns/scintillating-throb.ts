/**
 * scintillating-throb.ts — scintillating-grid pulse illusion (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * A dark grid of bars on a mid field with bright dots at the intersections — the
 * scintillating-grid illusion where phantom dark spots flicker at the dots you
 * are not fixating. A host-resolved `pulsePhase` throbs the dot size so the
 * scintillation visibly pulses. NO time math — `pulsePhase` is host-resolved.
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

const PATTERN_NAME = 'scintillating-throb';

const PALETTE_SIZE = 8;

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
    key: 'cells',
    label: 'Grid Cells',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'barWidth',
    label: 'Bar Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/** Sine LFO throbs pulsePhase so the intersection dots swell and shrink. */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — field/bar/dot map to palette[0], palette[6], palette[4]
export const scintillatingThrob: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Scintillating Throb',
  description: 'Bright intersection dots on a dark grid that throb, firing the scintillating-grid illusion',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few fract/step/length ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scintillating-throb.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const cells = getParam(options, paramDefs, 'cells');
      const barWidth = getParam(options, paramDefs, 'barWidth');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      return {
        u_pulsePhase: pulsePhase,
        u_cells: cells * granularity, // cells + granularity folded
        u_barWidth: barWidth,
        u_dotSize: dotSize,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const cells = getParam(options, paramDefs, 'cells') * granularity;
    const barWidth = getParam(options, paramDefs, 'barWidth');
    const dotSize = getParam(options, paramDefs, 'dotSize');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const fieldCol = colors[0];
    const barCol = colors[6];
    const dotCol = colors[4];

    // pulsePhase (default 0) throbs the dot radius; sin keeps it loop-seamless.
    const throb = 1 + 0.5 * Math.sin(pulsePhase * Math.PI * 2);
    const dotR = dotSize * 0.5 * throb;
    const half = barWidth * 0.5;

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const gx = px * cells;
        const gy = py * cells;
        const fx = gx - Math.floor(gx) - 0.5;
        const fy = gy - Math.floor(gy) - 0.5;

        // Bars: near a cell edge in x or y.
        const onBar = Math.abs(fx) > 0.5 - half || Math.abs(fy) > 0.5 - half;
        // Dots: near a cell corner (intersection).
        const cornerDist = Math.hypot(Math.abs(fx) - 0.5, Math.abs(fy) - 0.5);
        const onDot = cornerDist < dotR;

        const col = onDot ? dotCol : onBar ? barCol : fieldCol;

        const idx = (y * width + x) * 4;
        data[idx] = col[0];
        data[idx + 1] = col[1];
        data[idx + 2] = col[2];
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
