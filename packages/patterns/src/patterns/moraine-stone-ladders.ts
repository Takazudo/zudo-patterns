import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, blobPoints } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'meander', label: 'Meander', min: 0.08, max: 0.35, step: 0.01, defaultValue: 0.25 },
  { type: 'slider', key: 'rungSpace', label: 'Rung Space', min: 0.21, max: 0.55, step: 0.01, defaultValue: 0.38 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const moraineStoneLadders: PatternGenerator = {
  name: 'moraine-stone-ladders',
  displayName: 'Moraine Stone Ladders',
  description: 'Twin trails of glacial boulders weave through the ice, with long transverse slabs laid like rungs across the winding paths.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const meander = getParam(options, paramDefs, 'meander');
    const rungSpace = getParam(options, paramDefs, 'rungSpace');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(34, Math.min(width, height) / 2.55 / granularity);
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

    function disc(fill: string, x: number, y: number, rx: number, ry = rx, rotation = 0) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
    }

    // Reuse chipped silhouettes. The placement, size and choice of
    // silhouette still come from each individual stone's stream.
    const shapes = Array.from({ length: 16 }, (_, n) =>
      blobPoints(place(n, 22), { x: 0, y: 0, rx: 1, ry: 0.88, points: 6, irregularity: 0.29 }));
    const shale = fgColors.map(c => lerpColor(c, ink, 0.46));
    const stride = unit < 55 ? 0.2 : 0.153;
    const phase = place(88)() * Math.PI * 2;
    const steps = unit < 55 ? 8 : 16;
    const pitch = place(55)() * 0.65 + 2.6;
    const bend = (v: number) => meander * Math.sin(phase + pitch * v);
    // Parallel glacial streams carry two raised banks. The long slabs
    // reach from one bank into the next, underneath the loose rock.
    for (let i = -Math.ceil(hx + 1); i <= hx + 1; i++) {
      const offset = place(i)() * 0.44;
      const center = (y: number) => i + bend(y) + 0.048 * Math.sin(y * 5 + offset * 9);
      const span = (y: number) => 0.247 + 0.038 * Math.sin(y * 3 - offset * 6);
      const rock = color(i);
      const glint = lerpColor(chalk, rock, 0.33);
      const rail = lerpColor(rock, edge, 0.63);
      const grain = lerpColor(bg, edge, 0.29);
      const ice = lerpColor(rock, bg, 0.76);
      for (let j = Math.floor(-hy); j <= hy; j++) {
        const bank = (side: number, extra: number) =>
          Array.from({ length: steps + 1 }, (_, k): Dot => {
            const y = j + k / steps;
            return [center(y) + side * (span(y) + extra), y];
          });
        poly(ice, [...bank(1, 0), ...bank(-1, 0).reverse()]);
        for (const side of [-1, 1]) {
          line(rail, 0.107, ...bank(side, 0));
          line(grain, 0.018, ...bank(side, 0.151));
          if (unit > 50) line(ice, 0.022, ...bank(side, 0.2));
        }
      }
      for (let n = Math.floor((-hy - offset) / rungSpace); n <= (hy - offset + 0.12) / rungSpace; n++) {
        const r = place(i, n, 3);
        const y = n * rungSpace + offset;
        const tilt = (r() - 0.5) * 0.13;
        const a = center(y) - span(y);
        const b = center(y) + span(y);
        if (a > hx || b < -hx || Math.abs(y) > hy + 0.14) continue;
        const slab = lerpColor(color(n), edge, 0.58);
        poly(slab, [[a, y - 0.045], [b, y + tilt - 0.07], [b, y + tilt + 0.054],
          [a + 0.13, y + 0.07], [a, y + 0.047]], edge);
        line(bg, 0.018, [a + 0.05, y - 0.02], [b - 0.1, y + tilt - 0.035]);
      }
      for (const side of [-1, 1]) {
        for (let k = Math.floor((-hy - 0.12) / stride); k <= (hy + 0.12) / stride; k++) {
          const r = place(i, k, side);
          const y = k * stride + r() * 0.029;
          const x = center(y) + side * (span(y) + (r() - 0.5) * 0.058);
          if (Math.abs(x) > hx + 0.19 || Math.abs(y) > hy + 0.17) continue;
          const size = stride * (0.42 + r() * 0.36);
          const boulder = shapes[Math.floor(r() * shapes.length)];
          const shape = boulder.map((p): Dot => [x + p.x * size, y + p.y * size]);
          poly(shale[wrapIndex(k, shale.length)], shape, unit > 45 ? edge : undefined, 0.017);
          poly(glint, [shape[0], shape[1], shape[2], [x, y]]);
          if (unit > 46) disc(edge, x + side * 0.123, y + 0.047, r() * 0.025 + 0.01);
        }
      }
    }
    ctx.restore();
  },
};
