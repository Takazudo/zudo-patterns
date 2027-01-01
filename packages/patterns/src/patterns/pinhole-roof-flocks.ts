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
  { type: 'slider', key: 'pinHeight', label: 'Pin Height', min: -9, max: 9, step: 1, defaultValue: -3 },
  { type: 'slider', key: 'wingSpread', label: 'Wing Spread', min: 0.7, max: 1.15, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const pinholeRoofFlocks: PatternGenerator = {
  name: 'pinhole-roof-flocks',
  displayName: 'Pinhole Roof Flocks',
  description:
    'A flock and its upside-down image face each other across holes in a tiled roof. Stippled wings shrink along paired lines of light inside the attic.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pinHeight = getParam(options, paramDefs, 'pinHeight');
    const wingSpread = getParam(options, paramDefs, 'wingSpread');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 284 / granularity);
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

    const start = rand() * 90;
    for (let row = -Math.ceil(halfY / 111) - 1; row <= halfY / 111 + 1; row++) {
      const y = row * 111;
      if (Math.abs(y) > halfY + 61) continue;
      const roof = y + pinHeight;
      ctx.fillStyle = lerpColor(bg, color(row), 0.21);
      ctx.fillRect(-halfX, roof, halfX * 2, y + 54 - roof);
      for (let col = -Math.ceil(halfX / 110) - 2; col <= halfX / 110 + 1; col++) {
        const x = col * 110 + start - 45 + (place(row, 3, 5)() - 0.5) * 56 + (row % 2) * 42;
        if (Math.abs(x) > halfX + 70) continue;
        const rng = place(col, row);
        const plumage = color(col + row),
          tiles = color(row - col + 2);
        const dx = rng() * 18 - 9;
        const flap = 6 + rng() * 10;
        const bank = (rng() - 0.5) * 12;
        const gap = 32 + pinHeight * 0.7;
        const ratio = (20 - pinHeight * 0.21) / gap;
        const span = (27 + rng() * 9) * wingSpread;
        ctx.save();
        ctx.translate(x, roof);
        for (const s of [-1, 1]) {
          const tip = dx + s * span;
          const reach = flap + s * bank;
          path(tip, -gap - reach, -tip * ratio, (gap + reach) * ratio);
          stroke(lerpColor(bg, plumage, 0.7), 1.5);
          path(3 * s, 0, 55 * s, 10, 55 * s, 18, 3 * s, 4);
          fill(tiles);
          if (unit > 0.68)
            for (let t = 10; t < 55; t += 10) {
              path(s * t, t * 0.19, s * t, t * 0.19 + 5);
              stroke(bg, 1);
            }
        }
        oval(ink, 0, 0, 3.5);
        oval(bg, 0, 0, 1.8);
        // Opposite points are collinear with the opening, including the tips of each feather.
        for (const scale of [1, -ratio]) {
          ctx.save();
          ctx.scale(scale, scale);
          ctx.translate(dx, -gap);
          for (const side of [-1, 1]) {
            const reach = flap + side * bank;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(side * span * 0.5, -reach * 1.2, side * span, -reach);
            ctx.quadraticCurveTo(side * span * 0.67, -reach * 0.62, side * span * 0.46, 1);
            ctx.lineTo(0, 6);
            fill(plumage);
            const count = unit > 0.55 ? 7 : 4;
            for (let j = 0; j < count; j++) {
              const t = j / count;
              oval(ink, side * span * (0.13 + t * 0.87), 3 - reach * t, (span / count) * 0.55);
              if (unit > 0.65) oval(bg, side * span * (0.14 + t * 0.8), -1 - reach * t, 1.25);
            }
          }
          path(0, 2, -8, 14, 0, 11, 8, 14);
          fill(ink);
          oval(ink, 0, 1, 5, 9);
          oval(ink, 1, -6, 4);
          path(3, -8, 10, -5, 3, -4);
          fill(ink);
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
