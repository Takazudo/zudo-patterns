import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'innerRatio',
    label: 'Inner Radius',
    type: 'slider',
    min: 0.25,
    max: 0.55,
    step: 0.01,
    defaultValue: 0.38,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size.
  granularityParam(),
];

function starPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points: number,
  startAngle = -Math.PI / 2,
): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const angle = startAngle + (i * Math.PI) / points;
    const r = i % 2 === 0 ? outerR : innerR;
    if (i === 0) ctx.moveTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
    else ctx.lineTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
  }
  ctx.closePath();
}

// scheme-mode: semantic
export const decagramRosette: PatternGenerator = {
  name: 'decagram-rosette',
  displayName: 'Decagram Rosette Field',
  description: 'Ten-pointed star rosettes radiating from each girih vertex, decagrams linked by elongated hexagon spacers into a continuous Persian polygon-in-contact field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');

    const cell = Math.max(8, (Math.min(width, height) * 0.28) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const outerR = cell * 0.46;
    const innerR = outerR * innerRatio;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        // Draw spacer hexagon background between stars
        ctx.fillStyle = bg;
        const hexR = cell * 0.25;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          if (i === 0) ctx.moveTo(cx + Math.cos(a) * hexR, cy + Math.sin(a) * hexR);
          else ctx.lineTo(cx + Math.cos(a) * hexR, cy + Math.sin(a) * hexR);
        }
        ctx.closePath();
        ctx.fill();

        // Draw 10-pointed star rosette, coloring each ray from fgColors
        for (let ray = 0; ray < 10; ray++) {
          const a0 = -Math.PI / 2 + (ray * Math.PI) / 5;
          const a1 = a0 + Math.PI / 10;
          const a2 = a0 + Math.PI / 5;
          ctx.fillStyle = fgColors[ray % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a0) * outerR, cy + Math.sin(a0) * outerR);
          ctx.lineTo(cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR);
          ctx.lineTo(cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR);
          ctx.closePath();
          ctx.fill();
        }

        // Draw full star outline for crisper look
        starPolygon(ctx, cx, cy, outerR, innerR, 10);
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.5, cell * 0.025);
        ctx.stroke();
      }
    }
  },
};
