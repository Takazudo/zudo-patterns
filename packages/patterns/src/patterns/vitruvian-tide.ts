import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Wave Rows',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'scrollsPerRow',
    label: 'Scrolls Per Row',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'tideCycles',
    label: 'Tide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * vitruvian-tide — rows of the Vitruvian scroll (the running "wave" or curl band
 * of repeated comma-shaped volutes from Roman entablatures) that scroll across
 * the canvas like an incoming tide, adjacent rows running counter to each other.
 * Each row travels an integer number of scroll-pitches per loop (seamless); a
 * quarter-pitch base offset puts the still frame mid-tide.
 */
// scheme-mode: indexed — each wave row inks with its own fgColor
export const vitruvianTide: PatternGenerator = {
  name: 'vitruvian-tide',
  displayName: 'Vitruvian Tide',
  description:
    'Rows of the Roman running-wave Vitruvian scroll, its comma-shaped volutes rolling across the frieze like an incoming tide with neighbouring rows running counter.',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const scrollsPerRow = Math.round(getParam(options, paramDefs, 'scrollsPerRow'));
    const tideCycles = Math.round(getParam(options, paramDefs, 'tideCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, tideCycles);

    const rowH = height / rows;
    const pitch = (width / scrollsPerRow) * (1 / granularity);
    // Quarter-pitch base offset so the still frame already shows the tide moving.
    const baseShift = (phase / (Math.PI * 2)) * pitch + pitch * 0.25;
    const amp = rowH * 0.34;

    ctx.lineCap = 'round';
    for (let r = 0; r < rows; r++) {
      const cy = r * rowH + rowH / 2;
      const dir = r % 2 === 0 ? 1 : -1;
      const shift = baseShift * dir;
      ctx.strokeStyle = palette[r % palette.length];
      ctx.lineWidth = Math.max(1.5, rowH * 0.08);

      const cols = Math.ceil(width / pitch) + 4;
      for (let c = -2; c < cols; c++) {
        const x = c * pitch - shift;
        // One Vitruvian scroll volute: a wave crest curling into a spiral eye.
        ctx.beginPath();
        ctx.moveTo(x, cy + amp * 0.6 * dir);
        for (let k = 0; k <= 28; k++) {
          const tt = k / 28;
          // Crest rises across the first half, then coils into the volute eye.
          const ang = tt * Math.PI * 2.2;
          const rad = amp * (1 - tt * 0.78);
          const sx = x + tt * pitch + Math.cos(ang) * rad * 0.32;
          const sy = cy + Math.sin(ang) * rad * dir;
          ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      }
    }
  },
};
