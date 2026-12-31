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
  description: 'A pawl catches the flank of a sawtooth star. Dawn light escapes through its missing tooth over sea or mountain horizons. Dials climb in columns or share a pivot rail in facing pairs.',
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
    const assembly = Math.floor((layout() + layout()) * 1.5);
    const stride = [121, 132, 128][assembly];
    const rise = [112, 115, 121][assembly];
    const rows = Math.ceil(halfH / rise) + 2;
    const cols = Math.ceil(halfW / stride) + 2;
    const step = Math.PI * 2 / Math.round(toothCount);
    for (let j = -rows; j <= rows; j++) {
      const offset = phase + (assembly === 1 ? wrapIndex(j, 2) * stride : 0);
      for (let i = -cols; i <= cols; i++) {
        const r = place(i, j);
        const right = wrapIndex(i, 2) === 1;
        const paired = assembly === 1;
        const x = i * stride + offset + (paired ? (right ? 8 : -8) : assembly === 0 ? (r() - 0.5) * 7 : 0);
        const lift = assembly === 0 ? (wrapIndex(i, 4) - 1.5) * 23
          : paired ? 0 : (right ? -32 : 24);
        const y = j * rise + 8 + lift;
        if (Math.abs(x) > halfW + 89 || Math.abs(y) > halfH + 72) continue;
        const small = assembly === 0 ? wrapIndex(i + j, 3) === 1 : assembly === 2 && right;
        const scale = small ? 0.73 : 1 + r() * 0.06;
        const scene = (assembly + (r() < 0.35 ? 1 : 0)) % 3;
        const sun = paint(i + 3 * j);
        const rays = paint(i + j + 1);
        const gap = -Math.PI / 2 + (r() - 0.5) * 0.94;
        const radius = 34 + r() * 6;
        ctx.save();
        ctx.translate(x, y);
        if (paired ? right : assembly === 2 ? !right : place(j)() > 0.5) ctx.scale(-1, 1);
        if (paired) {
          line(edge, 4, 74, 36, 74, 10);
          disc(edge, 74, 10, 6);
          disc(bg, 74, 10, 2.5);
        } else if (assembly === 2) {
          // The dial is suspended on a narrow escapement rail.
          line(rays, 3, 0, 22, 0, rise - 27);
          disc(edge, 0, 53, 5);
          disc(bg, 0, 53, 2.5);
        }
        ctx.scale(scale, scale);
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
        const horizon = scene === 1 ? 0 : 5;
        ctx.arc(scene === 2 ? -4 : 0, horizon, scene === 2 ? 11 : 15, Math.PI, 2 * Math.PI);
        ctx.fillStyle = rays;
        ctx.fill();
        if (scene === 2) {
          poly(edge, -18, 8, -8, -1, -2, 4, 8, -8, 18, 7, 6, 13, -6, 13);
          line(bg, 2, 4, -1, 8, -5, 11, -1);
        } else if (scene === 1) {
          for (let h = 0; h < 3; h++) {
            const reach = 17 - h * 3;
            const level = 4 + h * 5;
            line(edge, 2.7, -reach, level, -4, level - 1, 3, level + 1, reach, level);
          }
        } else {
          line(edge, 3, -16, 9, 16, 9);
          line(edge, 3, -10, 14, 10, 14);
        }
        // Set the point in a real tooth valley, then pivot the tail about it.
        const seat = gap + (Math.round(-gap / step) - 0.23) * step;
        const tipX = (radius - 12) * Math.cos(seat);
        const tipY = (radius - 12) * Math.sin(seat);
        if (paired) {
          const angle = leverTilt * Math.PI / 180;
          line(edge, 4, tipX + 34 * Math.cos(angle), tipY + 34 * Math.sin(angle), 74 / scale, 36 / scale);
        }
        ctx.translate(tipX, tipY);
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
