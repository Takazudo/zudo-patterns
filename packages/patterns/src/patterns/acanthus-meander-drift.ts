import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'vines',
    label: 'Vine Rows',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'rosettes',
    label: 'Rosettes Per Vine',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * acanthus-meander-drift — undulating acanthus rinceau vines (the inhabited-
 * scroll vine of Roman pilasters) that drift diagonally while each foliate
 * rosette slowly nods open, the whole vine breathing as it slides. The drift is
 * an integer number of node-pitches per loop (seamless); the rosette nod uses a
 * sine of loopPhase started mid-cycle so t=0 is already in motion.
 */
// scheme-mode: indexed — each vine row inks with its own fgColor
export const acanthusMeanderDrift: PatternGenerator = {
  name: 'acanthus-meander-drift',
  displayName: 'Acanthus Meander Drift',
  description:
    'Undulating acanthus rinceau vines drifting on the diagonal while their foliate rosettes nod open and shut, an inhabited Roman scroll caught breathing mid-crawl.',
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
    const vines = Math.round(getParam(options, paramDefs, 'vines'));
    const rosettes = Math.round(getParam(options, paramDefs, 'rosettes'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, driftCycles);

    const rowH = height / vines;
    const pitch = (width / rosettes) * (1 / granularity);
    // Drift along the vine, quarter-pitch base offset → still frame mid-drift.
    const shift = (phase / (Math.PI * 2)) * pitch + pitch * 0.25;
    // Rosette nod: 0.5 + 0.5*sin, base offset so t=0 nod is non-rest.
    const nod = 0.5 + 0.5 * Math.sin(phase + Math.PI * 0.4);
    const amp = rowH * 0.3;

    for (let v = 0; v < vines; v++) {
      const cy = v * rowH + rowH / 2;
      const color = palette[v % palette.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, rowH * 0.06);

      // The undulating vine stem (a phase-shifted sine running the full width).
      const k = (rosettes * Math.PI * 2) / width;
      ctx.beginPath();
      for (let x = -4; x <= width + 4; x += 4) {
        const y = cy + Math.sin(k * (x + shift) + v) * amp * 0.7;
        if (x === -4) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Rosettes ride the crests of the stem, nodding open.
      const cols = Math.ceil(width / pitch) + 4;
      for (let c = -2; c < cols; c++) {
        const x = c * pitch - shift % pitch;
        const y = cy + Math.sin(k * (x + shift) + v) * amp * 0.7;
        const petals = 5;
        const len = amp * (0.4 + 0.5 * nod);
        ctx.fillStyle = withAlpha(color, 0.4);
        for (let p = 0; p < petals; p++) {
          const a = (p / petals) * Math.PI * 2 + v * 0.5;
          const tipX = x + Math.cos(a) * len;
          const tipY = y + Math.sin(a) * len;
          const wx = x + Math.cos(a + 0.4) * len * 0.5;
          const wy = y + Math.sin(a + 0.4) * len * 0.5;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(wx, wy, tipX, tipY);
          ctx.quadraticCurveTo(
            x + Math.cos(a - 0.4) * len * 0.5,
            y + Math.sin(a - 0.4) * len * 0.5,
            x,
            y,
          );
          ctx.fill();
        }
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, amp * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
