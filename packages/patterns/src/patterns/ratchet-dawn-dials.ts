import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'toothCount', label: 'Tooth Count', min: 9, max: 19, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'leverTilt', label: 'Lever Tilt', min: 12, max: 56, step: 1, defaultValue: 31 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const ratchetDawnDials: PatternGenerator = {
  name: 'ratchet-dawn-dials',
  displayName: 'Ratchet Dawn Dials',
  description: 'A pawl catches the flank of a sawtooth star. Two fans of dawn light escape through its missing tooth above a striped horizon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const toothCount = getParam(options, paramDefs, 'toothCount');
    const leverTilt = getParam(options, paramDefs, 'leverTilt');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.62, Math.min(width, height) / 332 / granularity);
    const halfW = width / (2 * unit);
    const halfH = height / (2 * unit);
    const place = forkPlaces(rand);
    const layout = forkRand(rand);
    const dark = darken(bg, 0);
    const fallBack = contrastRatio(bg, dark) >= 4.5 ? dark : lighten(bg, 1);
    const ink = fgColors.reduce((best, c) => contrastRatio(bg, c) > contrastRatio(bg, best) ? c : best, bg);
    const edge = contrastRatio(bg, ink) >= 3 ? ink : fallBack;
    const paints = fgColors.map(c => contrastRatio(bg, c) < 1.65 ? lerpColor(c, edge, 0.54) : c);
    const paint = (index: number) => paints[wrapIndex(index, paints.length)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const line = (color: string, weight: number, ...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      stroke(color, weight);
    };
    const poly = (color: string, ...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    const disc = (color: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const stroke = (color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9 / unit, weight);
      ctx.stroke();
    };

    const phase = (layout() - 0.5) * 68;
    const rows = Math.ceil(halfH / 105) + 1;
    const cols = Math.ceil(halfW / 132) + 1;
    const step = Math.PI * 2 / Math.round(toothCount);
    for (let j = -rows; j <= rows; j++) {
      const stagger = phase + wrapIndex(j, 2) * 63;
      for (let i = -cols; i <= cols; i++) {
        const r = place(i, j);
        const x = i * 132 + stagger + (r() - 0.5) * 9;
        const y = j * 105 + 8 + (r() - 0.5) * 8;
        if (Math.abs(x) > halfW + 66 || Math.abs(y) > halfH + 62) continue;
        const sun = paint(i + 3 * j);
        const rays = paint(i + j + 1);
        const gap = -Math.PI / 2 + (r() - 0.5) * 0.94;
        const radius = 34 + r() * 6;
        ctx.save();
        ctx.translate(x, y);
        if (place(j)() > 0.5) ctx.scale(-1, 1);
        ctx.rotate(gap);
        for (const side of [-1, 1]) {
          poly(rays, 19, 0, 52, side * 3, 49, side * 16);
          if (unit > 0.8) line(edge, 1.6, 36, side * 14, 45, side * 21);
        }
        ctx.beginPath();
        ctx.moveTo(22, 0);
        for (let k = 1; k < Math.round(toothCount); k++) {
          const a = k * step;
          ctx.lineTo(Math.cos(a - step * 0.23) * (radius - 12), Math.sin(a - step * 0.23) * (radius - 12));
          ctx.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
        }
        ctx.closePath();
        ctx.fillStyle = sun;
        ctx.fill();
        ctx.rotate(-gap);
        disc(bg, 0, 0, 21);
        ctx.beginPath();
        ctx.arc(0, 3, 14, Math.PI, 2 * Math.PI);
        ctx.fillStyle = rays;
        ctx.fill();
        for (let h = 0; h < 3; h++) {
          const reach = 16 - h * 3;
          line(edge, 2.5, -reach, 6 + h * 4, reach, 6 + h * 4);
        }
        // Set the point in a real tooth valley, then pivot the tail about it.
        const seat = gap + (Math.round(-gap / step) - 0.23) * step;
        ctx.translate((radius - 12) * Math.cos(seat), (radius - 12) * Math.sin(seat));
        ctx.rotate(leverTilt * Math.PI / 180);
        line(bg, 13, 3, 0, 16, -4, 34, 0);
        poly(edge, 0, 0, 13, -11, 34, -5, 34, 5, 15, 1, 7, 5);
        disc(edge, 34, 0, 8);
        disc(bg, 34, 0, 4.5);
        disc(rays, 34, 0, 2.4);
        if (unit > 0.85) line(bg, 2, 14, -6, 23, -4);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
