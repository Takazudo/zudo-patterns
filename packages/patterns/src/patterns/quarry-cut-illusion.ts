import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'notchRatio', label: 'Notch Ratio', min: 0.22, max: 0.72, step: 0.01, defaultValue: 0.48 },
  { type: 'slider', key: 'stepDepth', label: 'Step Depth', min: 0.09, max: 0.32, step: 0.01, defaultValue: 0.2 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const quarryCutIllusion: PatternGenerator = {
  name: 'quarry-cut-illusion',
  displayName: 'Quarry Cut Illusion',
  description: 'A quarry of reversible stone steps. Each deep cut belongs to two blocks, flipping from a protruding ledge to an inset as the faces trade places.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const notchRatio = getParam(options, paramDefs, 'notchRatio');
    const stepDepth = getParam(options, paramDefs, 'stepDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(28, Math.min(width, height) / 2.55 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const color = (index: number) => fgColors[wrapIndex(index, fgColors.length)];
    const ink = darken(color(0), 0.27);
    const chalk = lighten(bg, 0.86);
    const edge = contrastRatio(ink, bg) > contrastRatio(chalk, bg) ? ink : chalk;
    const hair = 0.75 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function poly(fill: string, points: Dot[], rim?: string, weight = 0.013) {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (rim) {
        ctx.lineWidth = Math.max(hair, weight);
        ctx.strokeStyle = rim;
        ctx.stroke();
      }
    }

    function line(stroke: string, weight: number, ...points: Dot[]) {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(hair, weight);
      ctx.stroke();
    }

    const phase = place(0)() - 0.5;
    const tilt = (place(1)() < 0.5 ? 1 : -1) * 0.24;
    const pitch = 0.72;
    // The top of one course is literally the bottom of the preceding
    // course. Each notch has a horizontal sill and two return faces.
    function cut(i: number, j: number): Dot[] {
      const r = place(i, j);
      const x = i + phase;
      const left = (1 - notchRatio) * (0.16 + 0.68 * r());
      const right = left + notchRatio;
      const depth = stepDepth * (0.72 + 0.28 * r());
      const y = j * pitch;
      const face = (u: number, d: number): Dot => [x + u, y + u * tilt + d];
      return [face(0, 0), face(left, 0), face(left, depth), face(right, depth), face(right, 0), face(1, 0)];
    }
    const lift: Dot = [stepDepth * 0.46, -stepDepth * 0.59];
    const raise = ([x, y]: Dot): Dot => [x + lift[0], y + lift[1]];
    const rows = Math.ceil((hy + 0.64) / pitch);
    for (let i = Math.floor(-hx - phase - 0.16); i <= hx - phase; i++) {
      ctx.save();
      // Mirror the next stack so its edges meet this one.
      if (i % 2 !== 0) {
        ctx.translate(2 * (i + phase) + 1, 0);
        ctx.scale(-1, 1);
      }
      for (let j = -rows; j <= rows; j++) {
        const reverse = (i + j) % 2 === 0;
        const pigment = color(i + j);
        const stone = lerpColor(pigment, reverse ? chalk : ink, reverse ? 0.55 : 0.64);
        const top = cut(i, j);
        const bottom = cut(i, j + 1);
        const wall = [...top, ...bottom.reverse()];
        poly(stone, wall, ink, 0.012);
        if (unit > 43) {
          const r = place(i, j, 4);
          const y = j * pitch + 0.43;
          for (let n = 0; n < 4; n++) {
            const x = r() * 0.59;
            const v = y + r() * 0.12;
            line(lerpColor(stone, reverse ? ink : chalk, 0.31), 0.009,
              [i + phase + x, v + x * tilt], [i + phase + x + 0.23, v + (x + 0.23) * tilt]);
          }
        }
        for (let n = 0; n < top.length - 1; n++) {
          const a = top[n];
          const b = top[n + 1];
          const light = n % 2 === 0 ? reverse : n === 1;
          const face = light ? chalk : ink;
          poly(face, [a, b, raise(b), raise(a)], lerpColor(face, pigment, 0.26), 0.008);
        }
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
