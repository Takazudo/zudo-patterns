import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arrowSize',
    label: 'Arrowhead Size',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 11,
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
 * arrowhead-march — discrete filled arrowhead glyphs (›››) arranged in lanes,
 * each lane sliding the arrowheads forward so they appear to march along, like
 * directional-flow signage.
 *
 * Motion: every arrowhead advances by an integer number of slot pitches over
 * the loop, with alternate lanes pointing/marching the opposite way for a woven
 * traffic feel. Discrete glyphs, not continuous strokes — distinct from the
 * line-based chevron members.
 */
// scheme-mode: indexed — alternating lanes take consecutive palette colors
export const arrowheadMarch: PatternGenerator = {
  name: 'arrowhead-march',
  displayName: 'Arrowhead March',
  description: 'Lanes of filled arrowhead glyphs that slide forward in single file, alternate lanes marching the opposite way like woven traffic',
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
    const arrowSize = getParam(options, paramDefs, 'arrowSize');
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the slot pitch: higher = tighter packing of arrowheads.
    const slot = Math.max(arrowSize + 4, Math.round((arrowSize * 2.4) / granularity));
    const lanePitch = Math.max(arrowSize + 6, Math.round(arrowSize * 1.6));

    const phase = loopPhase(options.timeSec, 4, marchCycles);
    const advance = (phase / (2 * Math.PI)) * slot;

    const lanes = Math.ceil(height / lanePitch) + 4;
    const perLane = Math.ceil(width / slot) + 4;
    for (let l = -2; l < lanes; l++) {
      const cy = l * lanePitch;
      const dir = l % 2 === 0 ? 1 : -1;
      ctx.fillStyle = palette[((l % palette.length) + palette.length) % palette.length];
      for (let a = -2; a < perLane; a++) {
        const cx = a * slot + dir * advance;
        const tip = cx + (dir * arrowSize) / 2;
        const back = cx - (dir * arrowSize) / 2;
        ctx.beginPath();
        ctx.moveTo(tip, cy);
        ctx.lineTo(back, cy - arrowSize / 2);
        ctx.lineTo(back + (dir * arrowSize) / 3, cy);
        ctx.lineTo(back, cy + arrowSize / 2);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
