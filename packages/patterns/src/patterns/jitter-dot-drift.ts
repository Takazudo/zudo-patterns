import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 10,
    max: 44,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.1,
    max: 0.35,
    step: 0.02,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'wobbleCycles',
    label: 'Wobble Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * jitter-dot-drift — a dot lattice where every dot wanders in a tiny closed
 * Lissajous loop around its home cell, each on its own structural phase and
 * axis ratio. The whole field reads as a nervously vibrating grid: ordered at a
 * distance, restless up close, never breaking its lattice.
 *
 * Motion: offset = (cos(wobbleCycles·loopPhase + φx), sin(2·wobbleCycles·loopPhase
 * + φy))·amp — a 2D Lissajous figure that closes exactly over the 4s loop
 * (seamless). Distinct from orbiting clusters (one shared circular orbit) — here
 * each dot traces its OWN small wobble path with no central anchor.
 */
// scheme-mode: indexed — each dot keeps a fixed fgColor while it jitters
export const jitterDotDrift: PatternGenerator = {
  name: 'jitter-dot-drift',
  displayName: 'Jitter Dot Drift',
  description: 'A dot lattice where every dot wanders a tiny closed Lissajous wobble around its home cell, reading as a nervously vibrating but never-breaking grid',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rand = options.rand;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(6, getParam(options, paramDefs, 'cellSize') / granularity);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const wobbleCycles = Math.round(getParam(options, paramDefs, 'wobbleCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const phase = loopPhase(options.timeSec, 4, wobbleCycles);
    const r = cell * dotSize;
    const amp = cell * 0.28;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // rand is STRUCTURAL only — fixed-count loop seeds per-dot phases, color,
    // and per-dot amplitude scale. Count never depends on timeSec.
    const total = (rows + 2) * (cols + 2);
    const phaseX: number[] = new Array(total);
    const phaseY: number[] = new Array(total);
    const ampScale: number[] = new Array(total);
    const colorIdx: number[] = new Array(total);
    for (let i = 0; i < total; i++) {
      phaseX[i] = rand() * Math.PI * 2;
      phaseY[i] = rand() * Math.PI * 2;
      ampScale[i] = 0.5 + rand() * 0.5;
      colorIdx[i] = Math.floor(rand() * palette.length);
    }

    let i = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const homeX = col * cell + ox + cell / 2;
        const homeY = row * cell + oy + cell / 2;
        const a = amp * ampScale[i];
        const dx = Math.cos(phase + phaseX[i]) * a;
        const dy = Math.sin(2 * phase + phaseY[i]) * a;
        ctx.fillStyle = palette[colorIdx[i]];
        ctx.beginPath();
        ctx.arc(homeX + dx, homeY + dy, r, 0, Math.PI * 2);
        ctx.fill();
        i++;
      }
    }
  },
};
