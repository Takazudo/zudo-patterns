import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lobes',
    label: 'Leaf Lobes',
    type: 'slider',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'fenestration',
    label: 'Fenestration',
    type: 'slider',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'jitter',
    label: 'Placement Jitter',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  colorOffsetParam(),
];

/**
 * Monstera Leaf Holes — the deeply-lobed, fenestrated leaves of Monstera
 * deliciosa ("Swiss cheese plant"). Each leaf is a heart-shaped blade cut by
 * radial lobe-slits from the rim and oval fenestration holes (rendered in the
 * background color) flanking the midrib. Scattered and rotated across the canvas.
 */
// scheme-mode: semantic — bg leaves and holes + blades from fg pool
export const monsteraLeafHoles: PatternGenerator = {
  name: 'monstera-leaf-holes',
  displayName: 'Monstera Leaf Holes',
  description: 'Lobed fenestrated monstera leaves with cut-out holes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const fenestration = Math.round(getParam(options, paramDefs, 'fenestration'));
    const jitter = getParam(options, paramDefs, 'jitter');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 2.6) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const leafR = cell * 0.5;

    type Leaf = { x: number; y: number; rot: number; color: string };
    const leaves: Leaf[] = [];
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        const rot = rand() * Math.PI * 2;
        const cIdx = Math.floor(rand() * fgColors.length);
        const x = c * cell + cell / 2 + jx;
        const y = r * cell + cell / 2 + jy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        leaves.push({ x, y, rot, color: fgColors[(cIdx + colorOffset) % fgColors.length] });
      }
    }
    leaves.sort((a, b) => a.y - b.y);

    for (const lf of leaves) {
      ctx.save();
      ctx.translate(lf.x, lf.y);
      ctx.rotate(lf.rot);

      // Lobed blade outline: a circle whose rim dips inward between lobes.
      ctx.fillStyle = lf.color;
      ctx.beginPath();
      const segs = 120;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const dip = 0.18 * Math.abs(Math.cos(a * lobes * 0.5));
        const rr = leafR * (1 - dip);
        const px = Math.cos(a) * rr;
        const py = Math.sin(a) * rr * 1.1;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Midrib.
      ctx.strokeStyle = darken(lf.color, 0.5);
      ctx.lineWidth = Math.max(0.6, leafR * 0.04);
      ctx.beginPath();
      ctx.moveTo(0, -leafR);
      ctx.lineTo(0, leafR);
      ctx.stroke();

      // Fenestration holes flanking the midrib (cut in bg color).
      ctx.fillStyle = bg;
      for (let k = 0; k < fenestration; k++) {
        const ty = -leafR * 0.5 + (k / Math.max(1, fenestration)) * leafR;
        for (const dir of [-1, 1]) {
          ctx.beginPath();
          ctx.ellipse(dir * leafR * 0.32, ty, leafR * 0.07, leafR * 0.22, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Lobe slits from the rim toward the midrib.
      ctx.strokeStyle = bg;
      ctx.lineWidth = Math.max(0.8, leafR * 0.05);
      for (let s = 0; s < lobes; s++) {
        const a = (s / lobes) * Math.PI * 2;
        const ix = Math.cos(a) * leafR * 0.35;
        const iy = Math.sin(a) * leafR * 0.35 * 1.1;
        const ex = Math.cos(a) * leafR * 0.95;
        const ey = Math.sin(a) * leafR * 0.95 * 1.1;
        // Highlight vein along the slit edge.
        ctx.strokeStyle = lighten(lf.color, 0.25);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.strokeStyle = bg;
        ctx.beginPath();
        ctx.moveTo(ix, iy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      ctx.restore();
    }
  },
};
