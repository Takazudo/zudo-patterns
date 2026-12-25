import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Moulding Rows',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'eggs',
    label: 'Eggs Per Row',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * egg-and-dart-throb — rows of the classical egg-and-dart ovolo moulding (an
 * ovoid alternating with an arrow-headed dart) where the eggs swell and shrink
 * with a heartbeat throb while the darts hold steady. The scale is driven by a
 * sine of loopPhase (seamless); the still frame is offset to a non-rest phase so
 * t=0 shows mid-throb.
 */
// scheme-mode: indexed — each moulding row inks with its own fgColor
export const eggAndDartThrob: PatternGenerator = {
  name: 'egg-and-dart-throb',
  displayName: 'Egg and Dart Throb',
  description:
    'Rows of classical egg-and-dart ovolo moulding where the carved ovoids swell and contract with a steady heartbeat while the arrow darts between them stay fixed.',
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
    const eggs = Math.round(getParam(options, paramDefs, 'eggs'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    const rowH = height / rows;
    const pitch = (width / eggs) * (1 / granularity);
    const half = pitch / 2;

    for (let r = 0; r < rows; r++) {
      const cy = r * rowH + rowH / 2;
      const color = palette[r % palette.length];
      // Per-row phase stagger plus a base offset → t=0 already mid-throb.
      const throb = 0.78 + 0.22 * Math.sin(phase + r * 0.9 + Math.PI * 0.3);
      const cols = Math.ceil(width / pitch) + 4;
      for (let c = -2; c < cols; c++) {
        const x = c * pitch + half;
        // The egg: an ovoid that throbs in size, hugged by a shell rim.
        const erx = pitch * 0.3 * throb;
        const ery = rowH * 0.34 * throb;
        ctx.fillStyle = withAlpha(color, 0.5);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, rowH * 0.05);
        ctx.beginPath();
        ctx.ellipse(x, cy, erx, ery, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // The dart: a downward arrow wedged between consecutive eggs (static).
        const dx = x + half;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(dx, cy - rowH * 0.34);
        ctx.lineTo(dx + pitch * 0.08, cy);
        ctx.lineTo(dx, cy + rowH * 0.34);
        ctx.lineTo(dx - pitch * 0.08, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
