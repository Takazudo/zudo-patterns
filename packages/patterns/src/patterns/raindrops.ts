import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'dropSize',
    label: 'Drop Size',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.2,
  },
  {
    key: 'elongation',
    label: 'Drop Elongation',
    type: 'slider',
    min: 1.2,
    max: 3.5,
    step: 0.1,
    defaultValue: 2.1,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Fill a teardrop whose round bulb is centred at (cx, cy): a round bottom bulb
 * of radius `r` with a pointed apex `r * elongation` above it. The bottom half
 * is a true semicircle arc through the widest points (cx ± r at cy); two
 * symmetric quadratic curves run from those widest points up to the apex — the
 * canonical raindrop silhouette.
 */
function teardropPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  elongation: number,
): void {
  const apexY = cy - r * elongation;
  ctx.beginPath();
  // start at the apex
  ctx.moveTo(cx, apexY);
  // right side: apex down to the right widest point, bulging outward
  ctx.quadraticCurveTo(cx + r * 1.1, cy - r * 0.9, cx + r, cy);
  // bottom bulb: right widest -> bottom -> left widest (lower semicircle)
  ctx.arc(cx, cy, r, 0, Math.PI, false);
  // left side: left widest point back up to the apex
  ctx.quadraticCurveTo(cx - r * 1.1, cy - r * 0.9, cx, apexY);
  ctx.closePath();
}

// scheme-mode: semantic — bg + raindrop fills from fg pool
export const raindrops: PatternGenerator = {
  name: 'raindrops',
  displayName: 'Raindrops',
  description: 'Grid of teardrop / raindrop motifs in a clean repeat',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dropSizeRatio = getParam(options, paramDefs, 'dropSize');
    const elongation = getParam(options, paramDefs, 'elongation');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.min(width, height) / 6) * granularity;
    const r = cell * dropSizeRatio;
    const reach = r * (elongation + 0.1);

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;

    for (let row = -2; row < rows; row++) {
      const offset = row % 2 === 0 ? 0 : cell / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + offset;
        const cy = row * cell + cell / 2 + r * 0.6;
        if (cx < -reach || cx > width + reach || cy < -reach || cy > height + reach) continue;
        ctx.fillStyle = fgColors[(row + col + colorOffset + fgColors.length * 2) % fgColors.length];
        teardropPath(ctx, cx, cy, r, elongation);
        ctx.fill();
      }
    }
  },
};
