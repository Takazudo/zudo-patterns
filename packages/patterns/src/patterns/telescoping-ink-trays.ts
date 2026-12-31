import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pullDepth', label: 'Pull depth', min: 12, max: 43, step: 1, defaultValue: 29 },
  { type: 'slider', key: 'lipHeight', label: 'Lip height', min: 6, max: 17, step: 1, defaultValue: 11 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const telescopingInkTrays: PatternGenerator = {
  name: 'telescoping-ink-trays',
  displayName: 'Telescoping Ink Trays',
  description: 'Sliding pairs of printing trays expose triangular gaps between the rails. A bead of glossy ink slips over one raised lip while a scraper rests in the next pan.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pullDepth = getParam(options, paramDefs, 'pullDepth');
    const lipHeight = getParam(options, paramDefs, 'lipHeight');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(46, Math.min(width, height) * 0.37 / granularity);
    const halfW = width * 50 / unit, halfH = height * 50 / unit;
    const pigment = contrastingColor(bg, fgColors, 20);
    const ink = contrastRatio(bg, pigment) < 2.5 ? contrastingColor(bg, ['#000000', '#ffffff'], 20) : pigment;
    const paint = (i: number) => {
      const color = fgColors[wrapIndex(i, fgColors.length)];
      return contrastRatio(bg, color) < 1.45 ? lerpColor(color, ink, 0.52) : color;
    };
    const layout = forkRand(rand), place = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit / 100, unit / 100);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // A rack is seen from above. Both runners stay fixed as the trough slides.
    const skew = layout() < 0.5 ? -1 : 1;
    const phase = layout() * 76;
    const edge = Math.max(1.5, 75 / unit);
    const polygon = (fill: string, ...xy: number[]) => {
      ctx.beginPath();
      for (let k = 0; k < xy.length; k += 2) ctx.lineTo(xy[k], xy[k + 1]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = ink;
      ctx.lineWidth = edge;
      ctx.stroke();
    };
    ctx.scale(skew, 1);
    for (let j = Math.floor((-halfH - phase - 70) / 79); j * 79 + phase < halfH + 48; j++) {
      const offset = (j % 2) * 58 + place(j)() * 32;
      for (let i = Math.floor((-halfW - offset - 71) / 119); i * 119 + offset < halfW + 71; i++) {
        const r = place(i, j);
        const shift = pullDepth * (0.25 + 0.75 * r());
        const color = paint(i - j + Math.floor(r() * 5));
        const pool = lerpColor(color, ink, 0.23);
        const metal = lerpColor(bg, ink, 0.23);
        ctx.save();
        ctx.translate(i * 119 + offset - 42, j * 79 + phase - 34);
        polygon(ink, 1, 5, 72, 5, 76, 13, 7, 13);
        for (const x of [0, 67]) {
          polygon(metal, x, 0, x + 5, 0, x + 47, 59, x + 42, 59);
          polygon(bg, x + 5, 2, x + 5 + shift * 0.7, 2 + shift, x + 5, 2 + shift);
        }
        ctx.translate(shift * 0.65 - 6, shift * 0.83);
        polygon(lerpColor(color, ink, 0.58), 0, 0, 19, 29, 19, 29 + lipHeight, 0, lipHeight);
        polygon(metal, 0, 0, 76, 0, 95, 29, 19, 29);
        polygon(pool, 8, 4, 73, 4, 87, 25, 22, 25);
        polygon(lerpColor(bg, color, 0.47), 19, 29, 95, 29, 95, 29 + lipHeight, 19, 29 + lipHeight);
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.moveTo(17, 8);
        ctx.bezierCurveTo(48, 4, 32, 17, 68, 13);
        ctx.bezierCurveTo(28, 23, 37, 8, 17, 11);
        ctx.fill();
        if (r() < 0.62) {
          ctx.translate(28 + r() * 44, 23);
          ctx.fillStyle = pool;
          ctx.beginPath();
          ctx.moveTo(-9, -2);
          ctx.bezierCurveTo(0, 0, -7, lipHeight + 11, 1, lipHeight + 10);
          ctx.bezierCurveTo(8, lipHeight + 10, 2, 2, 12, -1);
          ctx.fill();
          ctx.fillStyle = bg;
          ctx.fillRect(-1, 5, 1.5, lipHeight * 0.63);
        } else {
          polygon(metal, 45, 17, 61, 3, 73, 8, 62, 22);
          polygon(color, 63, 4, 78, -11, 84, -8, 70, 8);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
