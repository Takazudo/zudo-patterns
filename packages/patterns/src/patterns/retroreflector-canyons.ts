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
  { type: 'slider', key: 'ridgeTilt', label: 'Ridge Tilt', min: -18, max: 18, step: 1, defaultValue: -8 },
  { type: 'slider', key: 'beamOffset', label: 'Beam Offset', min: -12, max: 12, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const retroreflectorCanyons: PatternGenerator = {
  name: 'retroreflector-canyons',
  displayName: 'Retroreflector Canyons',
  description:
    'Three mirror faces meet in each valley of a continuous diamond field. A bright bead traces a folded return path from the rim across all three faces.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ridgeTilt = getParam(options, paramDefs, 'ridgeTilt');
    const beamOffset = getParam(options, paramDefs, 'beamOffset');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 300 / granularity);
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

    const phase = rand() * 94;
    // Adjacent valleys share every rim. Only the meeting point moves.
    for (let row = -Math.ceil(halfY / 56) - 1; row <= halfY / 56 + 1; row++) {
      const y = 56 * row;
      if (Math.abs(y) > halfY + 57) continue;
      const shift = (row % 2) * 64 + phase - 47;
      for (let col = -Math.ceil(halfX / 128) - 2; col <= halfX / 128 + 2; col++) {
        const x = 128 * col + shift;
        if (Math.abs(x) > halfX + 65) continue;
        const rng = place(col, row);
        const join = ridgeTilt + (rng() - 0.5) * 12;
        const depth = rng() * 20 - 10;
        const face = color(col + row),
          edge = color(col - row + 1);
        ctx.save();
        ctx.translate(x, y);
        if (rng() < 0.5) ctx.rotate(Math.PI);
        path(0, -56, 64, 0, 0, 56, -64, 0);
        ctx.closePath();
        fill(lerpColor(bg, face, 0.36));
        stroke(bg, 1.6);
        ctx.clip();
        path(-64, 0, 0, -56, join, depth);
        fill(lerpColor(bg, edge, 0.72));
        path(0, -56, 64, 0, join, depth);
        fill(ink);
        path(join, depth, 64, 0, 0, 56, -64, 0);
        fill(lerpColor(bg, face, 0.47));
        path(-64, 0, join, depth, 64, 0);
        stroke(bg, 1.5);
        path(0, -56, join, depth);
        stroke(bg, 1.3);
        // Bounce on the two side mirrors and the common floor. The two
        // outer rays leave the cell along parallel, opposite bearings.
        const offset = beamOffset + (rng() - 0.5) * 6;
        const bend = depth * 0.52 - 13 + offset * 0.42;
        const left = join * 0.32 - 24 + offset * 0.38,
          right = left + 48;
        const floor = join * 0.6 + offset * 0.34;
        const low = 26 + offset * 0.67;
        const lean = (join * 0.4 + offset) * 0.46;
        path(left - lean, bend - 20, left, bend, floor, low, right, bend, right - lean, bend - 20);
        stroke(ink, 8);
        stroke(bg, 4.6);
        for (const [px, py] of [
          [left, bend],
          [floor, low],
          [right, bend],
        ]) {
          oval(bg, px, py, 5.2);
          stroke(ink, 1.5);
          oval(ink, px, py, 2);
        }
        const glint = rng() < 0.5 ? left : right;
        oval(bg, glint, bend, 7.6);
        stroke(ink, 1.3);
        oval(edge, glint, bend, 3.7);
        oval(bg, glint - 1.4, bend - 1.4, 1.45);
        if (unit > 0.62)
          for (let k = 1; k < 5; k++) {
            const t = k / 6;
            path(64 * (1 - t) - 3, 56 * t, 64 * (1 - t) - 9, 56 * t - 3);
            stroke(bg, 1);
          }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
