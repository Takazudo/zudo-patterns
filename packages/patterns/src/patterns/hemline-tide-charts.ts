import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hemDepth', label: 'Hem depth', min: 14, max: 30, step: 1, defaultValue: 22 },
  { type: 'slider', key: 'claspSize', label: 'Clasp size', min: 12, max: 22, step: 1, defaultValue: 17 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const hemlineTideCharts: PatternGenerator = {
  name: 'hemline-tide-charts',
  displayName: 'Hemline Tide Charts',
  description:
    'Shell buttons settle in the troughs of a rolling skirt hem. The turned allowance flips at each rise, alternating the printed face and the striped lining.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hemDepth = getParam(options, paramDefs, 'hemDepth');
    const claspSize = getParam(options, paramDefs, 'claspSize');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.003) / granularity);
    const hx = width / (2 * unit),
      hy = height / (2 * unit);
    const scene = forkRand(rand),
      at = forkPlaces(rand);
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(bg, strongest) >= 3 ? strongest : contrastRatio(bg, '#000000') > 4.5 ? '#000000' : '#ffffff';
    const dyes = fgColors.map((c) => (contrastRatio(c, bg) < 1.6 ? lerpColor(c, ink, 0.55) : c));
    const dye = (n: number) => dyes[wrapIndex(n, dyes.length)];
    const fine = unit >= 0.65;
    const stroke = (color: string, w: number) => {
      ctx.lineWidth = Math.max(w, 0.8 / unit);
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    const disc = (x: number, y: number, r: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    };
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const origin = scene() * 87;
    for (let j = Math.floor((-hy - origin - 65) / 113); j * 113 + origin < hy + 65; j++) {
      const row = at(j),
        shift = row() * 134,
        y = j * 113 + origin;
      if (y + 65 < -hy) continue;
      const outer = dye(j),
        inside = dye(j + 2),
        crest = hemDepth * (0.85 + row() * 0.15);
      // Two mirrored half waves. Their common tangent is horizontal at each button.
      for (let i = Math.floor((-hx - shift - 67) / 134); i * 134 + shift < hx + 67; i++) {
        const x = i * 134 + shift;
        if (x + 67 < -hx) continue;
        const seed = at(i, j);
        ctx.save();
        ctx.translate(x, y);
        const wave = (dir: number, offset: number) => {
          ctx.moveTo(dir * 67, offset - crest);
          ctx.bezierCurveTo(dir * 35, offset - crest, dir * 32, offset + crest, 0, offset + crest);
        };
        for (const sign of [-1, 1]) {
          ctx.beginPath();
          wave(sign, -29);
          ctx.lineTo(0, crest + 1);
          ctx.bezierCurveTo(sign * 32, crest + 1, sign * 35, 1 - crest, sign * 67, 1 - crest);
          ctx.closePath();
          ctx.fillStyle = outer;
          ctx.fill();
          ctx.beginPath();
          wave(sign, -18);
          stroke(bg, 2.2);
          // The reverse narrows at the valley, the face at the crest.
          const top = sign < 0 ? 1 : -4,
            bottom = sign < 0 ? 20 : 6;
          ctx.beginPath();
          wave(sign, top);
          ctx.lineTo(0, crest + 10);
          ctx.bezierCurveTo(sign * 32, crest + 10, sign * 35, bottom - crest, sign * 67, bottom - crest);
          ctx.closePath();
          ctx.fillStyle = sign < 0 ? inside : lerpColor(ink, bg, 0.42);
          ctx.fill();
          ctx.beginPath();
          wave(sign, top);
          stroke(ink, 3);
          ctx.beginPath();
          wave(sign, -9);
          ctx.setLineDash([4, 4]);
          stroke(bg, 2);
          ctx.setLineDash([]);
          if (fine) {
            ctx.beginPath();
            wave(sign, 5);
            ctx.setLineDash([1, 4]);
            stroke(bg, 2);
            ctx.setLineDash([]);
          }
        }
        // Pearly shell inset, with either a diagonal or a four-hole tie.
        ctx.translate(0, crest + 3);
        ctx.rotate(seed() * Math.PI);
        const radius = claspSize * (0.88 + 0.2 * seed());
        disc(2, 3, radius + 2, ink);
        disc(0, 0, radius, bg);
        stroke(ink, 2.7);
        disc(0, 0, radius * 0.72, lerpColor(bg, inside, 0.31));
        stroke(ink, 1.6);
        const count = seed() < 0.54 ? 2 : 4;
        for (let k = 0; k < count; k++) {
          ctx.rotate((2 * Math.PI) / count);
          disc(radius * 0.37, 0, radius * 0.14, ink);
          if (k < count / 2) {
            ctx.beginPath();
            ctx.moveTo(-radius * 0.37, 0);
            ctx.lineTo(radius * 0.37, 0);
            stroke(ink, 2.5);
          }
        }
        if (fine) {
          ctx.beginPath();
          ctx.arc(0, 0, radius * 0.84, 0.16, 1.6);
          stroke(outer, 1.6);
        }
        ctx.restore();
      }
      // Small studs mark each high tide.
      for (let i = Math.floor((-hx - shift) / 134) - 1; i * 134 + shift < hx; i++) {
        const x = i * 134 + shift + 67;
        if (Math.abs(x) > hx + 21) continue;
        disc(x, y - crest + 25, 4, ink);
        if (fine) for (const d of [-1, 1]) disc(x + d * 10, y - crest + 25, 2, inside);
      }
    }
    ctx.restore();
  },
};
