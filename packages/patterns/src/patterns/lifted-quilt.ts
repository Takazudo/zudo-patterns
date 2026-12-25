import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import {
  setupPatternRender,
  centeredGridOrigin,
  granularityParam,
  reliefShadow,
  reliefEdgeHighlight,
} from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 3, max: 16, step: 1, defaultValue: 6 },
  // Lift jitter: spread of per-patch lift heights. Higher = a more puffed,
  // uneven quilt where some patches float well above their neighbours.
  { type: 'slider', key: 'liftJitter', label: 'Lift Jitter', min: 0, max: 0.4, step: 0.01, defaultValue: 0.22 },
  // Seam gap: stitched channel between quilt patches as a fraction of the cell.
  { type: 'slider', key: 'seamGap', label: 'Seam Gap', min: 0.04, max: 0.3, step: 0.01, defaultValue: 0.12 },
  // Puff: strength of the soft top-light / bottom-shade that rounds each patch.
  { type: 'slider', key: 'puff', label: 'Puff', min: 0, max: 0.5, step: 0.05, defaultValue: 0.22, advanced: true },
  // Shadow softness: base alpha of the soft drop shadow under each patch.
  { type: 'slider', key: 'shadowSoftness', label: 'Shadow Softness', min: 0.05, max: 0.6, step: 0.01, defaultValue: 0.28, advanced: true },
  granularityParam(),
];

/**
 * Lifted Quilt — fabric quilt patches lifted off the surface with a soft drop
 * shadow. Each patch floats at its own height (per-patch depth jitter); the
 * higher it lifts the softer and more spread its shadow. A puff gradient
 * (top-light / bottom-shade) rounds each patch so it reads as a padded square
 * standing proud of the seams. Per cell the soft shadow is drawn first, then
 * the puffed patch on top.
 */
// scheme-mode: semantic — bg + puffed quilt patches from fg pool, shadow via withAlpha
export const liftedQuilt: PatternGenerator = {
  name: 'lifted-quilt',
  displayName: 'Lifted Quilt',
  description: 'Padded fabric quilt patches lifted off the surface, each puffed and floating at its own height above a soft drop shadow',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const liftJitter = getParam(options, paramDefs, 'liftJitter');
    const seamGap = getParam(options, paramDefs, 'seamGap');
    const puff = getParam(options, paramDefs, 'puff');
    const shadowSoftness = getParam(options, paramDefs, 'shadowSoftness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const patchSize = cell * (1 - seamGap);
    const inset = (cell - patchSize) / 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        // Per-patch depth jitter — consumed UNCONDITIONALLY. Drives lift height.
        const lift = rand() * liftJitter;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        const px = x + inset;
        const py = y + inset;

        // Higher lift = larger, softer (fainter) shadow gap.
        const offset = cell * (0.05 + lift);
        const shadowAlpha = shadowSoftness * (1 - lift);

        // Soft drop shadow first (cast down-right onto the surface).
        // reliefShadow keeps a minimum delta from bg so the lift reads on dark schemes.
        ctx.fillStyle = reliefShadow(bg, Math.max(0.04, shadowAlpha));
        ctx.fillRect(px + offset, py + offset, patchSize, patchSize);

        // Patch body, then a top-light / bottom-shade puff to round it.
        ctx.fillStyle = color;
        ctx.fillRect(px, py, patchSize, patchSize);
        ctx.fillStyle = withAlpha(lighten(color, puff), 0.55);
        ctx.fillRect(px, py, patchSize, patchSize * 0.4);
        ctx.fillStyle = withAlpha(darken(color, 1 - puff), 0.45);
        ctx.fillRect(px, py + patchSize * 0.6, patchSize, patchSize * 0.4);

        // Top/left edge highlight rim — the light-side lift cue; brighter on
        // higher-floating patches.
        const rim = Math.max(1, patchSize * 0.06);
        ctx.fillStyle = reliefEdgeHighlight(color, 0.4 + lift, 0.5);
        ctx.fillRect(px, py, patchSize, rim); // top edge
        ctx.fillRect(px, py, rim, patchSize); // left edge
      }
    }
  },
};
