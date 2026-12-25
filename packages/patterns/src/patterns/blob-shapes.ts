import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales blob size.
  granularityParam(),
  {
    key: 'wobble',
    label: 'Wobble',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
    advanced: true,
  },
  // [hardcoded-const] Blob lobe count was fixed at 7. Controls how organic vs round blobs look.
  {
    key: 'lobes',
    label: 'Lobes',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 7,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors fill the blobs.
  colorOffsetParam(),
];

/**
 * blob-shapes — scattered organic rounded blob shapes. Each blob is a closed
 * smooth curve with a randomly wobbled radius, scattered across the canvas and
 * colored from the foreground pool.
 */
// scheme-mode: semantic — bg + organic blobs from fg pool
export const blobShapes: PatternGenerator = {
  name: 'blob-shapes',
  displayName: 'Blob Shapes',
  description: 'Soft, rounded amoeba-like blobs of varying size scattered freely across the canvas for a playful, organic feel.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const wobble = getParam(options, paramDefs, 'wobble');
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const baseR = Math.min(width, height) * 0.13 * granularity;
    const count = Math.min(
      Math.floor(((width * height) / (baseR * baseR * 5)) * density),
      Math.floor((width * height) / 64),
    );

    for (let i = 0; i < Math.max(count, 4); i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const r = baseR * (0.6 + rand() * 0.8);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const phase = rand() * Math.PI * 2;

      ctx.fillStyle = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];

      const pts: { x: number; y: number }[] = [];
      for (let l = 0; l < lobes; l++) {
        const a = (l / lobes) * Math.PI * 2;
        const rr = r * (1 - wobble + wobble * 2 * (0.5 + 0.5 * Math.sin(a * 2 + phase)));
        pts.push({ x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr });
      }

      // Skip fully offscreen blobs.
      if (cx < -r * 2 || cx > width + r * 2 || cy < -r * 2 || cy > height + r * 2) continue;

      ctx.beginPath();
      ctx.moveTo((pts[0].x + pts[lobes - 1].x) / 2, (pts[0].y + pts[lobes - 1].y) / 2);
      for (let l = 0; l < lobes; l++) {
        const cur = pts[l];
        const next = pts[(l + 1) % lobes];
        const mx = (cur.x + next.x) / 2;
        const my = (cur.y + next.y) / 2;
        ctx.quadraticCurveTo(cur.x, cur.y, mx, my);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
