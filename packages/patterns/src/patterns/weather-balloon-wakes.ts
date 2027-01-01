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
  { type: 'slider', key: 'windShear', label: 'Wind Shear', min: -24, max: 24, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'wakeWidth', label: 'Wake Width', min: 7, max: 18, step: 1, defaultValue: 12 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const weatherBalloonWakes: PatternGenerator = {
  name: 'weather-balloon-wakes',
  displayName: 'Weather Balloon Wakes',
  description:
    'Round sounding balloons trail tiny radiosondes through sheared cloud strata. A pair of counter-rotating curls peels from the clear channel left by each ascent.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windShear = getParam(options, paramDefs, 'windShear');
    const wakeWidth = getParam(options, paramDefs, 'wakeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 279 / granularity);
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

    const phase = rand() * 102;
    for (let row = -Math.ceil(halfY / 120) - 1; row <= halfY / 120 + 1; row++) {
      const y = 120 * row + (place(row, 55)() - 0.5) * 9;
      if (Math.abs(y) > halfY + 74) continue;
      const wind = windShear * (row % 2 === 0 ? 1 : -1);
      for (let col = -Math.ceil(halfX / 119) - 2; col <= halfX / 119 + 2; col++) {
        const x = 119 * col + phase - 51 + (place(row, 65)() - 0.5) * 66 + (row % 2) * 58;
        if (Math.abs(x) > halfX + 88) continue;
        const rng = place(row, col);
        const mist = color(row + 1),
          skin = color(row + col);
        const r = 15 + rng() * 10;
        const drift = wind + (rng() - 0.5) * 16;
        ctx.save();
        ctx.translate(x, y);
        // Shear advances the opening farther down each successive ribbon.
        for (let j = 0; j < 4; j++) {
          const level = 1 + j * 13;
          const centre = (drift * (j + 1)) / 4;
          for (const sign of [-1, 1]) {
            const a = centre + sign * (wakeWidth + 2 + rng() * 6);
            ctx.beginPath();
            ctx.moveTo(sign * 60, level + 6);
            ctx.bezierCurveTo(sign * 52, level - 10, sign * 31, level + 10, a, level);
            ctx.quadraticCurveTo(a - sign * 9, level + 9, sign * 60, level + 12);
            fill(lerpColor(bg, mist, 0.18 + 0.08 * j));
          }
        }
        for (const sign of [-1, 1]) {
          const curl = 7 + rng() * 4;
          const cx = drift + sign * (wakeWidth + curl);
          const cy = 40 + rng() * 9;
          ctx.beginPath();
          ctx.moveTo(0, -22);
          ctx.bezierCurveTo(sign * 30, -6, drift * 0.35 + sign * wakeWidth, 14, cx - sign * curl, cy);
          for (let k = 1; k <= 36; k++) {
            const a = k * 0.23,
              rad = curl * (1 - k / 40);
            ctx.lineTo(cx - sign * rad * Math.cos(a), cy + rad * Math.sin(a));
          }
          stroke(bg, 7);
          stroke(mist, 3.5);
        }
        const bx = -drift * 0.45,
          by = -29 + rng() * 12;
        path(bx, by + r, 0, 6, drift * 0.3, 20);
        stroke(ink, 1.3);
        ctx.fillStyle = ink;
        ctx.fillRect(drift * 0.3 - 4, 18, 8, 7);
        if (unit > 0.55) {
          ctx.fillStyle = bg;
          ctx.fillRect(drift * 0.3 - 2, 19, 4, 2);
          path(drift * 0.3, 24, drift * 0.3 + 2, 30);
          stroke(ink, 1);
        }
        path(bx, by + r - 6, bx - 4, by + r + 4, bx + 4, by + r + 4);
        fill(ink);
        oval(skin, bx, by, r, r * 1.08);
        stroke(ink, 1.3);
        ctx.beginPath();
        ctx.ellipse(bx, by, r * 0.74, r * 0.82, 0, 3.5, 4.65);
        stroke(bg, 3);
        if (unit > 0.65) {
          oval(bg, bx - r * 0.72, by, 1.7);
          ctx.beginPath();
          ctx.ellipse(bx, by, r * 0.91, r * 0.98, 0, 0.1, 1.43);
          stroke(lerpColor(skin, bg, 0.58), 2.5);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
