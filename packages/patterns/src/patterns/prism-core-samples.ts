import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crackOffset', label: 'Crack Offset', min: 0.06, max: 0.32, step: 0.01, defaultValue: 0.16 },
  { type: 'slider', key: 'facetCount', label: 'Facet Count', min: 3, max: 8, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const prismCoreSamples: PatternGenerator = {
  name: 'prism-core-samples',
  displayName: 'Prism Core Samples',
  description: 'Splintered mineral cores with matching broken ends, displaced shafts and a diagonal ray that bends as it crosses each polished facet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crackOffset = getParam(options, paramDefs, 'crackOffset');
    const facetCount = getParam(options, paramDefs, 'facetCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(31, Math.min(width, height) / 2.7 / granularity);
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

    const phase = place(81)() * 0.7 - 0.35;
    for (let col = -Math.ceil(hx / 0.78 + 1); col <= hx / 0.78 + 1; col++) {
      const shift = place(col)() - 0.5;
      for (let row = -Math.ceil(hy + 1); row <= hy + 1; row++) {
        const r = place(col, row);
        const x = col * 0.78 + phase;
        const y = row + shift;
        if (Math.abs(x) > hx + 0.6 || Math.abs(y) > hy + 0.6) continue;
        const offset = (r() < 0.5 ? -1 : 1) * crackOffset;
        const split = (r() - 0.5) * 0.22;
        const radius = 0.16 + r() * 0.064;
        const base = lerpColor(color(col + Math.floor(r() * 6)), edge, 0.22);
        const count = Math.round(facetCount);
        const cut = forkRand(r);
        // The same profile and refracted ray are carried by both fragments.
        const bevel = Array.from({ length: count + 1 }, (_, i) => ({
          x: -radius * Math.cos(Math.PI * i / count),
          y: split + (cut() - 0.5) * 0.12,
          ray: split + 0.05 * Math.sin(i * 1.8) - 0.21 + 0.4 * i / count,
        }));
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 0.57);
        for (const side of [1, -1]) {
          ctx.save();
          ctx.translate(side * offset / 2, side * 0.073);
          const tip: Dot = [(r() - 0.5) * radius, side * 0.41];
          const cap = (v: number) => side * (0.31 + 0.041 * (1 - Math.abs(v / radius)));
          for (let i = 0; i < count; i++) {
            const a = bevel[i];
            const b = bevel[i + 1];
            const plane: Dot[] = [[a.x, a.y], [b.x, b.y], [b.x, cap(b.x)], [a.x, cap(a.x)]];
            const glass = i === 0 ? ink : lerpColor(base, i % 2 ? chalk : ink, 0.17 + 0.45 * i / count);
            poly(lerpColor(glass, side === 1 ? ink : chalk, 0.45), [plane[2], plane[3], tip]);
            poly(glass, plane);
            ctx.save();
            ctx.clip();
            poly(lerpColor(chalk, base, 0.2), [[a.x, a.ray], [b.x, b.ray], [b.x, b.ray + 0.059], [a.x, a.ray + 0.059]]);
            ctx.restore();
            poly(i % 2 ? chalk : base, [plane[0], plane[1], [0, split - side * 0.044]]);
          }
          line(edge, 0.014, ...bevel.map((p): Dot => [p.x, p.y]));
          ctx.restore();
        }
        if (unit > 55) {
          const chip = -Math.sign(offset) * 0.29;
          poly(base, [[chip, split], [chip + 0.07, split - 0.04], [chip + 0.035, split + 0.053]]);
          disc(edge, chip, split + 0.09, 0.012);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
