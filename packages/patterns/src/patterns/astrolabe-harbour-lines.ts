import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sightAngle', label: 'Sight Angle', min: -32, max: 32, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'ringGap', label: 'Ring Gap', min: 5, max: 14, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const astrolabeHarbourLines: PatternGenerator = {
  name: 'astrolabe-harbour-lines',
  displayName: 'Astrolabe Harbour Lines',
  description:
    'Off-centre sight rings hang over a continuous wharf. Each star sends a straight ray through an open brass sight to a socket between moored skiffs and pilings.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sightAngle = getParam(options, paramDefs, 'sightAngle');
    const ringGap = getParam(options, paramDefs, 'ringGap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 298 / granularity);
    const halfX = width / (2 * unit),
      halfY = height / (2 * unit);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const thin = Math.max(0.68 / unit, 0.7);
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(thin, w);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };
    const oval = (c: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      fill(c);
    };
    const path = (...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    };

    const slope = Math.tan((sightAngle * Math.PI) / 180);
    const shift = rand() * 100;
    for (let row = -Math.ceil(halfY / 110) - 1; row <= halfY / 110 + 1; row++) {
      const band = row * 110 + place(row, 37)() * 12 - 6;
      const tide = (place(row, 32)() - 0.5) * 44;
      if (Math.abs(band) > halfY + 66) continue;
      const quay = band + 32;
      ctx.fillStyle = lerpColor(bg, ink, 0.15);
      ctx.fillRect(-halfX, quay, 2 * halfX, 18);
      ctx.fillStyle = ink;
      ctx.fillRect(-halfX, quay, 2 * halfX, 3);
      for (let col = -Math.ceil(halfX / 108) - 2; col <= halfX / 108 + 2; col++) {
        const x = col * 108 + shift - 50 + tide + (row % 2) * 40;
        if (Math.abs(x) > halfX + 90) continue;
        const rng = place(row, col, 1);
        const y = band - 9 - rng() * 6;
        const r = 25 + rng() * 10;
        const brass = color(col + row),
          ray = color(row - col + 1);
        const offset = (rng() < 0.5 ? -1 : 1) * ringGap * (0.48 + rng() * 0.28);
        const aim = x + offset;
        oval(bg, x, y, r);
        stroke(ink, 4.2);
        oval(lerpColor(bg, brass, 0.33), aim, y + 2, r - ringGap);
        stroke(brass, 3);
        for (let i = 0; i < 6; i++) {
          const a = rng() * 6.28;
          oval(ink, aim + Math.cos(a) * 11, y + Math.sin(a) * 11, 1.25);
        }
        if (unit > 0.6)
          for (let j = 0; j < 24; j++) {
            const a = (j * Math.PI) / 12;
            path(x + (r - 4) * Math.cos(a), y + (r - 4) * Math.sin(a), x + r * Math.cos(a), y + r * Math.sin(a));
            stroke(ink, 0.85);
          }
        // Project through the eccentric eye, retaining the same bearing below it.
        const sx = aim - 31 * slope,
          sy = y - 31,
          px = aim + (quay - y) * slope;
        path(sx, sy, px, quay);
        stroke(bg, 6);
        stroke(ray, 4);
        oval(bg, aim, y, 6);
        stroke(ink, 2.8);
        oval(ray, aim, y, 2.4);
        path(
          sx,
          sy - 9,
          sx + 2,
          sy - 2,
          sx + 8,
          sy,
          sx + 2,
          sy + 2,
          sx,
          sy + 9,
          sx - 2,
          sy + 2,
          sx - 8,
          sy,
          sx - 2,
          sy - 2,
        );
        ctx.closePath();
        fill(ink);
        stroke(bg, 1);
        ctx.fillStyle = ink;
        ctx.fillRect(px - 4, quay, 8, 16);
        oval(ink, px, quay, 5);
        oval(bg, px, quay, 2);
        const berth = x + 49;
        ctx.fillStyle = brass;
        ctx.fillRect(berth - 2, quay - 9, 4, 22);
        ctx.beginPath();
        ctx.moveTo(berth - 15, quay + 7);
        ctx.quadraticCurveTo(berth, quay + 19, berth + 16, quay + 7);
        ctx.lineTo(berth - 15, quay + 7);
        fill(ray);
        if (rng() < 0.7) {
          path(berth + 3, quay + 4, berth + 3, quay - 22, berth + 19, quay + 4);
          fill(ink);
        }
      }
    }
    ctx.restore();
  },
};
