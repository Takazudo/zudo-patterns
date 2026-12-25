import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineSpacing',
    label: 'Line Spacing',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'tiltDegrees',
    label: 'Screen Tilt',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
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
 * moire-screen-drift — two fine line screens are overlaid at a slight relative tilt;
 * one screen slides perpendicular to its rules while the other holds, so the
 * interference (moiré) beat band slowly travels across the canvas.
 *
 * Motion: the second screen's phase offset advances an integer number of cycles
 * over 4s, so the moiré beat returns to its start position seamlessly. The drift
 * starts at half a spacing (phase offset) so t=0 already shows a shifted beat.
 */
// scheme-mode: indexed — the two screens take separate fg inks; bg shows between
export const moireScreenDrift: PatternGenerator = {
  name: 'moire-screen-drift',
  displayName: 'Moiré Screen Drift',
  description: 'Two tilted line screens overlaid so their interference produces a moiré beat that slowly drifts across the field as one screen slides past the other',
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
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(3, getParam(options, paramDefs, 'lineSpacing') / granularity);
    const tilt = (getParam(options, paramDefs, 'tiltDegrees') * Math.PI) / 180;
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const inkA = palette[0];
    const inkB = palette[1 % palette.length];

    // Phase offset of half a spacing places the drift mid-cycle at t=0.
    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const shift = (phase / (Math.PI * 2) + 0.5) * spacing;

    const diag = Math.hypot(width, height);
    const lineW = Math.max(1, spacing * 0.42);

    const drawScreen = (angle: number, offset: number, ink: string): void => {
      ctx.save();
      ctx.translate(width / 2, height / 2);
      ctx.rotate(angle);
      ctx.fillStyle = withAlpha(ink, 0.55);
      const count = Math.ceil((diag * 2) / spacing) + 2;
      for (let i = -count; i < count; i++) {
        const y = i * spacing + (offset % spacing);
        ctx.fillRect(-diag, y - lineW / 2, diag * 2, lineW);
      }
      ctx.restore();
    };

    // Screen A static, screen B tilted relative to A and drifting — overlap beats.
    drawScreen(0, 0, inkA);
    drawScreen(tilt, shift, inkB);
  },
};
