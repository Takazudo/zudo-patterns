import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'ribbonWidth',
    label: 'Ribbon Width',
    type: 'slider',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    key: 'arms',
    label: 'Strap Arms',
    type: 'slider',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'twist',
    label: 'Strap Twist',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.2,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Girih Strapwork — interlaced girih ribbon strapwork laid over a polygon grid.
 * Each cell projects rotated decagon-derived strap segments that interlace with
 * over-under crossings, evoking the polygons-in-contact girih tradition.
 */
// scheme-mode: semantic — bg + ribbon colors from fg pool
export const girihStrapwork: PatternGenerator = {
  name: 'girih-strapwork',
  displayName: 'Girih Strapwork',
  description: 'Interlaced ribbons weaving over and under across a tiled star-and-polygon grid, in the style of Islamic girih geometry',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ribbonWidthRatio = getParam(options, paramDefs, 'ribbonWidth');
    const arms = Math.round(getParam(options, paramDefs, 'arms'));
    const twist = getParam(options, paramDefs, 'twist');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.max(width, height) / 8) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const ribbonWidth = Math.max(1.5, cell * ribbonWidthRatio);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    interface Seg { x1: number; y1: number; x2: number; y2: number; color: string; over: number; }
    const segs: Seg[] = [];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const baseRot = rand() * twist * Math.PI;
        const color = fgColors[(colorIdx + colorOffset) % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const r = cell * 0.55;
        for (let a = 0; a < arms * 2; a++) {
          const ang = (Math.PI * a) / arms + baseRot;
          const x1 = cx + Math.cos(ang) * (r * 0.18);
          const y1 = cy + Math.sin(ang) * (r * 0.18);
          const x2 = cx + Math.cos(ang) * r;
          const y2 = cy + Math.sin(ang) * r;
          segs.push({ x1, y1, x2, y2, color, over: a % 2 });
        }
      }
    }

    // Draw under straps first, then over straps with a bg gap cut for interlace.
    const under = segs.filter((s) => s.over === 0);
    const over = segs.filter((s) => s.over === 1);

    const stroke = (s: Seg, w: number, c: string) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
    };

    for (const s of under) {
      stroke(s, ribbonWidth, s.color);
      stroke(s, ribbonWidth * 0.3, withAlpha(lighten(s.color, 0.3), 0.5));
    }
    for (const s of over) {
      stroke(s, ribbonWidth + 3, bg);
      stroke(s, ribbonWidth, s.color);
      stroke(s, ribbonWidth * 0.3, withAlpha(lighten(s.color, 0.3), 0.5));
    }
  },
};
