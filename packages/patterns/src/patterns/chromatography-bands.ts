import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of separation lanes (sample tracks) drawn side by side.
    key: 'laneCount',
    label: 'Lane Count',
    type: 'slider',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    // Migrated solute bands per lane.
    key: 'bandsPerLane',
    label: 'Bands Per Lane',
    type: 'slider',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    // Vertical thickness of each band relative to its slot height.
    key: 'bandThickness',
    label: 'Band Thickness',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.4,
  },
];

/**
 * Chromatography Bands — a thin-layer chromatography / gel-electrophoresis plate.
 *
 * Vertical lanes hold solute bands that have migrated to different retention
 * heights; each band is a soft, edge-feathered horizontal stripe whose color
 * marks a separated compound. Lane gutters are drawn as faint tracks.
 */
// scheme-mode: semantic — bg plate + fgColors for migrated solute bands
export const chromatographyBands: PatternGenerator = {
  name: 'chromatography-bands',
  displayName: 'Chromatography Bands',
  description:
    'Lab separation plate: vertical lanes of migrated solute bands at varied retention heights, like thin-layer chromatography or gel electrophoresis',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const laneCount = Math.max(3, Math.round(getParam(options, paramDefs, 'laneCount')));
    const bandsPerLane = Math.max(2, Math.round(getParam(options, paramDefs, 'bandsPerLane')));
    const bandThickness = getParam(options, paramDefs, 'bandThickness');

    // Granularity drives lane density: higher granularity => more, narrower lanes.
    const effectiveLanes = Math.max(2, Math.round(laneCount * granularity));
    const laneW = width / effectiveLanes;
    const gutter = laneW * 0.12;
    const trackW = laneW - gutter * 2;

    const slotH = height / bandsPerLane;
    const maxBandH = slotH * bandThickness * 2;

    // Pre-draw the faint lane tracks so bands sit on top.
    const trackColor = fgColors[0];
    ctx.fillStyle = withAlpha(trackColor, 0.06);
    for (let lane = 0; lane < effectiveLanes; lane++) {
      const x = lane * laneW + gutter;
      ctx.fillRect(x, 0, trackW, height);
    }

    for (let lane = 0; lane < effectiveLanes; lane++) {
      const x = lane * laneW + gutter;
      // Consume rand() unconditionally to keep PRNG sequence stable.
      const lanePhase = rand();
      const laneColorRot = Math.floor(rand() * fgColors.length);

      for (let b = 0; b < bandsPerLane; b++) {
        // Each band migrates to a jittered retention height within its slot.
        const jitter = rand();
        const intensity = 0.45 + rand() * 0.55;
        const bandH = maxBandH * (0.5 + intensity * 0.5);

        const slotCenter = (b + 0.5) * slotH;
        const cy = slotCenter + (jitter - 0.5) * slotH * 0.5 + lanePhase * 0;
        const top = cy - bandH / 2;

        const color = fgColors[(b + laneColorRot) % fgColors.length];

        // Feathered band: a soft vertical gradient gives the diffuse edges
        // characteristic of a developed chromatography spot.
        const grad = ctx.createLinearGradient(0, top, 0, top + bandH);
        grad.addColorStop(0, withAlpha(color, 0));
        grad.addColorStop(0.5, withAlpha(color, intensity));
        grad.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(x, top, trackW, bandH);
      }
    }
  },
};
