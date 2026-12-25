import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Meander Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'keysPerBand',
    label: 'Keys Per Band',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * meander-procession — stacked bands of the Greek-key (fret) meander whose
 * interlocking square spirals march horizontally, neighbouring bands gliding
 * in opposite directions like a temple frieze in slow procession. Each band
 * travels an integer number of key-pitches per loop so the fret repeats
 * seamlessly; the phase is offset a quarter-pitch so t=0 is already mid-march.
 */
// scheme-mode: indexed — each meander band inks with its own fgColor
export const meanderProcession: PatternGenerator = {
  name: 'meander-procession',
  displayName: 'Meander Procession',
  description:
    'Stacked Greek-key fret bands whose interlocking square spirals march sideways in opposing directions, like a temple frieze processing past in stone.',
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
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const keysPerBand = Math.round(getParam(options, paramDefs, 'keysPerBand'));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, marchCycles);

    const bandH = height / bands;
    const pitch = (width / keysPerBand) * (1 / granularity);
    // Quarter-pitch phase offset so the still frame already sits mid-march.
    const baseShift = (phase / (Math.PI * 2)) * pitch + pitch * 0.25;

    const unit = pitch / 5;
    for (let b = 0; b < bands; b++) {
      const cy = b * bandH + bandH / 2;
      const dir = b % 2 === 0 ? 1 : -1;
      const shift = baseShift * dir;
      const color = palette[b % palette.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, Math.min(bandH * 0.12, unit * 0.9));
      ctx.lineJoin = 'miter';

      const cols = Math.ceil(width / pitch) + 4;
      const top = cy - unit * 2;
      for (let c = -2; c < cols; c++) {
        const x = c * pitch - shift;
        // One Greek-key unit: a hooked square spiral drawn as a polyline.
        ctx.beginPath();
        ctx.moveTo(x, top + unit * 4);
        ctx.lineTo(x, top);
        ctx.lineTo(x + unit * 4, top);
        ctx.lineTo(x + unit * 4, top + unit * 3);
        ctx.lineTo(x + unit, top + unit * 3);
        ctx.lineTo(x + unit, top + unit);
        ctx.lineTo(x + unit * 3, top + unit);
        ctx.lineTo(x + unit * 3, top + unit * 2);
        ctx.stroke();
      }
    }
  },
};
