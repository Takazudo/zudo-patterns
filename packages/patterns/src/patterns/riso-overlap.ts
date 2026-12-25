import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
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
  // Pattern Granularity Refactor (pgen#2095, B-type): scales shape size.
  granularityParam(),
  {
    key: 'alpha',
    label: 'Ink Opacity',
    type: 'slider',
    min: 0.2,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.5,
    advanced: true,
  },
  // [hardcoded-const] Blob lobe count was fixed at 5. Controls how organic vs round blobs look.
  {
    key: 'lobes',
    label: 'Blob Lobes',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors fill the shapes.
  colorOffsetParam(),
];

/**
 * riso-overlap — risograph-style overlapping translucent shapes. Circles and
 * blobs are layered with partial alpha so where they overlap the colors blend,
 * mimicking the multiply-ink look of risograph printing.
 */
// scheme-mode: semantic — bg + translucent overlapping shapes from fg pool
export const risoOverlap: PatternGenerator = {
  name: 'riso-overlap',
  displayName: 'Riso Overlap',
  description:
    'Translucent shapes overlapping like a risograph print, their colors blending into rich layered tints where they cross',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const alpha = getParam(options, paramDefs, 'alpha');
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const baseR = Math.min(width, height) * 0.18 * granularity;
    // Bound shape count by canvas area.
    const count = Math.min(
      Math.floor(((width * height) / (baseR * baseR * 4)) * density),
      Math.floor((width * height) / 64),
    );

    for (let i = 0; i < Math.max(count, 4); i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const r = baseR * (0.5 + rand());
      const colorIdx = Math.floor(rand() * fgColors.length);
      const kind = Math.floor(rand() * 2);

      const color = withAlpha(fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)], alpha);
      ctx.fillStyle = color;

      if (kind === 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // soft blob via several merged arcs
        ctx.beginPath();
        for (let l = 0; l <= lobes; l++) {
          const a = (l / lobes) * Math.PI * 2;
          const rr = r * (0.7 + 0.3 * Math.sin(a * 3 + i));
          const px = cx + Math.cos(a) * rr;
          const py = cy + Math.sin(a) * rr;
          if (l === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
