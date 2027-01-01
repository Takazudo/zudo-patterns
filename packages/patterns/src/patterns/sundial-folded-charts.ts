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
  { type: 'slider', key: 'gnomonTilt', label: 'Gnomon Tilt', min: -42, max: 42, step: 1, defaultValue: 24 },
  { type: 'slider', key: 'sectorCount', label: 'Sector Count', min: 6, max: 16, step: 1, defaultValue: 10 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const sundialFoldedCharts: PatternGenerator = {
  name: 'sundial-folded-charts',
  displayName: 'Sundial Folded Charts',
  description:
    'A sundial cut from a paper fan. A hinged triangular blade and its divided shadow straddle radiating hour folds, with glue tabs and loose sun seals between the charts.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gnomonTilt = getParam(options, paramDefs, 'gnomonTilt');
    const sectorCount = getParam(options, paramDefs, 'sectorCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 290 / granularity);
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

    // The straight edge is the hinge between the pleats and the triangular blade.
    const tilt = (gnomonTilt * Math.PI) / 180;
    const phase = rand() * 90;
    for (let row = -Math.ceil(halfY / 95) - 1; row <= halfY / 95 + 1; row++) {
      const y = row * 95;
      for (let col = -Math.ceil(halfX / 111) - 2; col <= halfX / 111 + 1; col++) {
        const x = col * 111 + (row % 2) * 55 + phase - 45;
        if (Math.abs(x) > halfX + 75 || Math.abs(y) > halfY + 70) continue;
        const rng = place(col, row);
        const paper = color(col + row),
          reverse = color(col - row + 2);
        const turn = (rng() - 0.5) * 0.62 + (rng() < 0.35 ? Math.PI : 0);
        const radius = 45 + rng() * 7,
          tip = 26 + rng() * 11;
        ctx.save();
        ctx.translate(x, y - 5 + rng() * 9);
        ctx.rotate(turn);
        const shade = lerpColor(bg, paper, 0.3);
        for (const side of [-1, 1]) {
          path(side * 28, 0, side * 35, -7, side * (radius - 4), -7, side * radius, 0);
          fill(shade);
          stroke(ink, 1);
        }
        for (let k = 0; k < sectorCount; k++) {
          const a = (k * Math.PI) / sectorCount,
            b = ((k + 1) * Math.PI) / sectorCount;
          const ca = Math.cos(a),
            sa = Math.sin(a),
            cb = Math.cos(b),
            sb = Math.sin(b);
          path(0, 0, radius * ca, radius * sa, radius * cb, radius * sb);
          ctx.closePath();
          fill(k % 2 ? shade : lerpColor(bg, paper, 0.1));
          stroke(paper, 0.85);
          path(
            (radius - 8) * ca,
            (radius - 8) * sa,
            radius * ca,
            radius * sa,
            radius * cb,
            radius * sb,
            (radius - 8) * cb,
            (radius - 8) * sb,
          );
          fill(k % 2 ? paper : ink);
          if (unit > 0.6)
            oval(bg, (radius - 4) * Math.cos((a + b) / 2), (radius - 4) * Math.sin((a + b) / 2), 1.25);
        }
        const dx = tip * Math.sin(tilt),
          dy = tip * Math.cos(tilt),
          foot = rng() < 0.5 ? -19 : 19;
        path(foot, 0, 0, 0, -dx * 1.27, dy * 1.12);
        fill(ink);
        path(0, 0, dx, -dy, foot, 0);
        fill(reverse);
        ctx.closePath();
        stroke(ink, 1.5);
        path(dx, -dy, 0, 0, -dx * 1.27, dy * 1.12);
        stroke(bg, 1.8);
        ctx.setLineDash([3, 2]);
        path(-radius, 0, radius, 0);
        stroke(ink, 1.3);
        ctx.setLineDash([]);
        oval(ink, 0, 0, 4);
        oval(bg, 0, 0, 1.8);
        const sx = foot < 0 ? 33 : -33;
        oval(reverse, sx, -26, 7);
        if (unit > 0.58)
          for (let j = 0; j < 10; j++) {
            const a = (j * Math.PI) / 5;
            path(sx + 9 * Math.cos(a), -26 + 9 * Math.sin(a), sx + 12 * Math.cos(a), -26 + 12 * Math.sin(a));
            stroke(reverse, 1.3);
          }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
