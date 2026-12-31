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
  { type: 'slider', key: 'transitTilt', label: 'Transit Tilt', min: -25, max: 25, step: 1, defaultValue: -12 },
  { type: 'slider', key: 'dipWidth', label: 'Dip Width', min: 12, max: 36, step: 1, defaultValue: 24 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const planetTransitLedger: PatternGenerator = {
  name: 'planet-transit-ledger',
  displayName: 'Planet Transit Ledger',
  description:
    'A ledger of stellar transits. Small planetary silhouettes follow slanted chords while the horizontal rulings bow into a flat-bottomed light curve only beneath each star.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const transitTilt = getParam(options, paramDefs, 'transitTilt');
    const dipWidth = getParam(options, paramDefs, 'dipWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 288 / granularity);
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

    const start = rand() * 100;
    const angle = (transitTilt * Math.PI) / 180;
    for (let row = -Math.ceil(halfY / 104) - 1; row <= halfY / 104 + 1; row++) {
      const y = row * 104;
      if (Math.abs(y) > halfY + 55) continue;
      const margin = start + place(row, 7)() * 52 - 76;
      for (let col = -Math.ceil(halfX / 141) - 2; col <= halfX / 141 + 2; col++) {
        const x = col * 141 + margin;
        if (Math.abs(x) > halfX + 71) continue;
        const rng = place(row, col);
        const sun = color(row + col),
          trace = color(col - row + 2);
        const r = 21 + rng() * 8,
          planet = 5 + rng() * 5;
        const centre = (rng() - 0.5) * 44;
        const a = centre - dipWidth / 2,
          b = centre + dipWidth / 2;
        const fall = 9 + planet;
        ctx.save();
        ctx.translate(x, y);
        const hairline = lerpColor(bg, ink, 0.29);
        for (let j = -6; j <= 6; j++) {
          path(10 * j, -52, 10 * j, 52);
          stroke(hairline, 0.6);
        }
        path(-70.5, -52, -70.5, 52);
        stroke(ink, 1.5);
        for (let j = -5; j <= 3; j++) {
          const level = 10 * j;
          if (j < 1) {
            path(-70.5, level, 70.5, level);
            stroke(hairline, 0.7);
          } else {
            path(-70.5, level, a - 8, level);
            ctx.bezierCurveTo(a - 1, level, a - 5, level + fall, a + 2, level + fall);
            ctx.lineTo(b - 2, level + fall);
            ctx.bezierCurveTo(b + 5, level + fall, b + 1, level, b + 8, level);
            ctx.lineTo(70.5, level);
            stroke(j === 2 ? trace : ink, j === 2 ? 3.5 : 1.2);
            if (j === 2) for (const end of [a, b]) oval(trace, end, level + fall, 2.5);
          }
        }
        ctx.translate(centre, -19);
        oval(sun, 0, 0, r);
        stroke(bg, 2);
        if (unit > 0.58)
          for (let j = 0; j < 15; j++) {
            const t = rng() * Math.PI * 2,
              d = rng() * r * 0.88;
            oval(lerpColor(bg, sun, 0.66), d * Math.cos(t), d * Math.sin(t), 0.7 + rng() * 1.6);
          }
        ctx.rotate(angle);
        path(-41, 0, 41, 0);
        stroke(ink, 3.7);
        stroke(bg, 1.8);
        const pos = (rng() - 0.5) * r * 1.3;
        oval(ink, pos, 0, planet);
        stroke(bg, 1.7);
        for (const sign of [-1, 1]) {
          oval(bg, sign * 37, 0, 3);
          stroke(ink, 1.5);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
