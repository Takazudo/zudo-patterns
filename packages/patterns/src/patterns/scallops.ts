import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales scale radius. default 1 = baseline cell size.
  granularityParam(),
  // [rng-choice] Leading row color offset (was floor(rand()*fgColors.length)).
  colorOffsetParam(),
  {
    // [hardcoded-const] Row step as a fraction of radius (was fixed at 1.0x radius).
    // Controls interleave tightness — smaller = tighter overlap.
    key: 'rowOverlap',
    label: 'Row Overlap',
    type: 'slider',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    defaultValue: 1.0,
    advanced: true,
  },
];

const BASE_RADIUS = 28;

/**
 * Scallops — clean fish-scale rows of solid half-circles. Each row is offset
 * half a scale so the convex caps tile like roof shingles. Flat 2-colour
 * alternation per row — deliberately NOT painterly crests/ripples (cf. nami).
 */
// scheme-mode: semantic — bg from palette[0]; scale fills from fg pool
export const scallops: PatternGenerator = {
  name: 'scallops',
  displayName: 'Scallops',
  description: 'Clean fish-scale rows of solid alternating-colour half-circles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const radius = Math.max(6, BASE_RADIUS * granularity);
    const rowOverlapFactor = getParam(options, paramDefs, 'rowOverlap');
    // Caps sit at rowOverlapFactor * radius vertically so rows can be tighter or looser.
    const rowStep = radius * rowOverlapFactor;
    const colStep = radius * 2;

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // The per-row half-radius alternating shift is unchanged; only the base origin shifts.
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    // Seed picks the leading colour so distinct seeds rotate the palette.
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / colStep) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + oy;
      // Alternate rows shift half a scale to break vertical seams.
      const xShift = (row & 1) ? radius : 0;
      const rowColor = fgColors[wrapIndex(row + colorOffset, fgColors.length)];

      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + ox + xShift;
        if (cx + radius < 0 || cx - radius > width) continue;
        ctx.fillStyle = rowColor;
        ctx.beginPath();
        // Upper half-circle (convex side up) — the fish-scale cap.
        ctx.arc(cx, cy, radius, Math.PI, 2 * Math.PI);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
