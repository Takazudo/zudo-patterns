import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'faultSlip', label: 'Fault Slip', min: 0.12, max: 0.7, step: 0.01, defaultValue: 0.38 },
  { type: 'slider', key: 'toothDepth', label: 'Tooth Depth', min: 0.1, max: 0.39, step: 0.01, defaultValue: 0.28 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const stratigraphicZipper: PatternGenerator = {
  name: 'stratigraphic-zipper',
  displayName: 'Stratigraphic Zipper',
  description: 'Bands of sediment slip up and down on opposite sides of a row of interlocking sawtooth faults, exposing lenses of gravel.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const faultSlip = getParam(options, paramDefs, 'faultSlip');
    const toothDepth = getParam(options, paramDefs, 'toothDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(28, Math.min(width, height) / 2.7 / granularity);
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

    // Adjacent exposures share their sawtooth edge but carry the same
    // beds at opposite vertical offsets.
    const phase = place(23)() - 0.5;
    const drift = place(5)() * 0.22 - 0.11;
    function seam(i: number, j: number): Dot {
      const r = place(i, j);
      const x = i + phase + (j % 2 === 0 ? -1 : 1) * toothDepth * (0.7 + 0.3 * r());
      return [x, j * 0.32 + (r() - 0.5) * 0.09];
    }
    for (let i = Math.floor(-hx - phase - 0.4); i <= hx - phase + 0.4; i++) {
      const slip = faultSlip * (i % 2 === 0 ? 0.5 : -0.5);
      const x = i + phase;
      const rows = Math.ceil((hy + 0.5) / 0.64);
      // Clip in short sections on tall canvases.
      for (let start = -rows; start < rows; start += 24) {
        const end = Math.min(rows, start + 24);
        const side = (col: number) => Array.from({ length: (end - start) * 2 + 1 }, (_, n) => seam(col, start * 2 + n));
        const left = side(i);
        ctx.save();
        ctx.beginPath();
        for (const p of [...left, ...side(i + 1).reverse()]) ctx.lineTo(...p);
        ctx.closePath();
        ctx.clip();
        ctx.translate(x, slip);
        for (let k = start * 2 - 3; k <= end * 2 + 2; k++) {
          const r = place(k, 8, 0);
          const wave = (r() - 0.5) * 0.105;
          const pigment = color(k + Math.floor(r() * 5));
          const bed = k % 2 ? lerpColor(ink, pigment, 0.11) : lerpColor(chalk, pigment, 0.39);
          const path = (dy: number): Dot[] => [
            [-0.45, k * 0.32 + dy - drift], [0.18, k * 0.32 + dy + wave],
            [0.71, k * 0.32 + dy - wave], [1.45, k * 0.32 + dy + drift],
          ];
          poly(bed, [...path(0), ...path(0.56).reverse()]);
          line(k % 2 ? chalk : ink, 0.021, ...path(0.058));
          if (unit > 46) {
            line(lerpColor(bed, edge, 0.4), 0.014, ...path(0.102));
            for (let n = 0; n < 6; n++) {
              const dx = r() * 1.2 - 0.1;
              disc(k % 2 ? chalk : ink, dx, k * 0.32 + 0.19 + (dx - 0.5) * drift, 0.012 + r() * 0.045, 0.012);
            }
          }
        }
        ctx.restore();
        line(edge, 0.056, ...left);
        line(bg, 0.023, ...left);
      }
    }
    ctx.restore();
  },
};
