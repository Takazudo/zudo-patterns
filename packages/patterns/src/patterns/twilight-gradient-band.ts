import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // How many discrete color bands the vertical twilight ramp is split into.
  { type: 'slider', key: 'bands', label: 'Bands', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Softness of the transition between adjacent bands (0 = hard edges, 1 = full blend).
  { type: 'slider', key: 'blend', label: 'Band Blend', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  // Granularity divides each band into finer sub-steps for a smoother ramp.
  granularityParam({ label: 'Ramp Resolution' }),
];

/**
 * Twilight Gradient Band — a vertical sky-like ramp built from a sequence of
 * palette colors stacked top to bottom, each band softly bleeding into the next.
 * Recalls dusk gradients layered as horizontal color stripes.
 */
// scheme-mode: indexed — bands walk the fg palette in shuffled slot order
export const twilightGradientBand: PatternGenerator = {
  name: 'twilight-gradient-band',
  displayName: 'Twilight Gradient Band',
  description: 'Vertical sequence of palette color bands softly bleeding into each other like a dusk sky',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const bandCount = getParam(options, paramDefs, 'bands');
    const blend = getParam(options, paramDefs, 'blend');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Pick a starting offset into the palette (consume rand() unconditionally).
    const startIdx = Math.floor(rand() * fgColors.length);

    // Granularity raises the number of gradient stops sampled within each band,
    // producing a smoother ramp at higher values.
    const subSteps = Math.max(1, Math.round(granularity));
    const stops = bandCount * subSteps;

    const grad = ctx.createLinearGradient(0, 0, 0, height);
    const colors = [bg, ...fgColors];
    // Collect stops then add in ascending order (addColorStop throws otherwise).
    const stopList: Array<{ pos: number; color: string }> = [];
    for (let s = 0; s <= stops; s++) {
      const t = s / stops;
      const bandFloat = t * bandCount;
      const bandIdx = Math.min(bandCount - 1, Math.floor(bandFloat));
      const color = colors[(startIdx + bandIdx) % colors.length];
      // Blend controls how far the stop is nudged toward the band boundary,
      // softening (blend high) or sharpening (blend low) the transition.
      const frac = bandFloat - bandIdx;
      const edge = frac < 0.5 ? frac : 1 - frac;
      const pos = Math.max(0, Math.min(1, t - ((0.5 - edge) * (1 - blend)) / bandCount));
      stopList.push({ pos, color });
    }
    stopList.sort((a, b) => a.pos - b.pos);
    for (const s of stopList) grad.addColorStop(s.pos, s.color);

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  },
};
