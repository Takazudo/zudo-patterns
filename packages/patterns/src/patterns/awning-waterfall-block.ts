import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dropHeight', label: 'Drop Height', min: 20, max: 40, step: 1, defaultValue: 30 },
  { type: 'slider', key: 'awningSlope', label: 'Awning Slope', min: 12, max: 28, step: 1, defaultValue: 20 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const awningWaterfallBlock: PatternGenerator = {
  name: 'awning-waterfall-block',
  displayName: 'Awning Waterfall Block',
  description:
    'Striped shop canopies step down the block. The last cloth stripes spill off each scalloped hem in narrow waterfalls that splash onto the next roof.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dropHeight = getParam(options, paramDefs, 'dropHeight');
    const awningSlope = getParam(options, paramDefs, 'awningSlope');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand),
      at = forkPlaces(rand);
    const strongest = contrastingColor(bg, fgColors, 22);
    const ink = contrastRatio(bg, strongest) > 2.5 ? strongest : contrastingColor(bg, ['#111111', '#ffffff'], 4.5);
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 1.35);
    const pick = (i: number) => colors[wrapIndex(i, colors.length)] ?? ink;
    const faint = lerpColor(bg, ink, 0.18),
      mid = lerpColor(bg, ink, 0.48);
    // One hundred drawing units span a motif. Keep its silhouette on tiny canvases.
    const scale = Math.max(
      0.57,
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.43) / 100) / granularity,
    );
    const X = width / (2 * scale),
      Y = height / (2 * scale);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const fine = scale > 1;
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(w, 0.72 / scale);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };
    const rect = (x: number, y: number, w: number, h: number, c: string, r = 0) => {
      ctx.fillStyle = c;
      if (!r) {
        ctx.fillRect(x, y, w, h);
        return;
      }
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
    };
    const dot = (x: number, y: number, r: number, c: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      fill(c);
    };
    const line = (c: string, w: number, ...p: number[]) => {
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      stroke(c, w);
    };

    // A staggered stair: the two lowest stripes land on the next shop.
    const fall = dropHeight + awningSlope,
      span = 95,
      step = fall + 23;
    const origin = plan() * span;
    for (let j = Math.ceil((-Y - step) / step); j * step < Y + 6; j++) {
      const offset = origin + j * 69;
      for (let i = Math.ceil((-X - offset - 113) / span); i * span + offset < X + 3; i++) {
        const r = at(i, j),
          a = pick(i - j),
          b = pick(i + j + 1);
        const stripes = r() < 0.5 ? 6 : 8,
          w = 78 / stripes;
        ctx.save();
        ctx.translate(i * span + offset, j * step);
        // Recessed shop window with a lit display.
        rect(3, 3, 78, step - 6, faint);
        rect(10, awningSlope, 48, dropHeight + 18, ink, 3);
        rect(13, awningSlope + 3, 42, dropHeight + 12, bg, 1);
        rect(30, awningSlope + 5, 3, dropHeight + 11, ink);
        for (let k = 0; k < 3; k++) {
          const x = 19 + 13 * k,
            h = 5 + r() * 10;
          if (r() < 0.5) {
            dot(x + 3, step - 13 - h * 0.4, 5, b);
            rect(x, step - 13, 7, 4, ink);
          } else rect(x, step - 10 - h, 7, h, b, 2);
          if (fine) rect(x + 2, step - 13 - h, 3, 4, b);
        }
        line(ink, 3, 5, step - 6, 59, step - 6);
        const lean = 7 + r() * 6;
        // The stream narrows as it falls, then fans out on impact.
        for (let n = stripes - 2; n < stripes; n++) {
          const x = lean + n * w,
            c = n % 2 === 0 ? a : mid;
          ctx.beginPath();
          ctx.moveTo(x, awningSlope);
          ctx.bezierCurveTo(x + 2, fall, x - 4, step - 8, x + 9, step + 3);
          ctx.lineTo(x + w + 9, step + 3);
          ctx.bezierCurveTo(x + w - 3, step - 8, x + w + 4, fall, x + w, awningSlope);
          fill(lerpColor(c, bg, 0.32));
          stroke(c, 1.5);
          line(bg, 1.7, x + 4, awningSlope + 8, x + 5, fall + 6);
          ctx.beginPath();
          ctx.moveTo(x + 7, step - 4);
          ctx.quadraticCurveTo(x - 3, step - 23, x - 7, step - 12);
          stroke(c, 1.8);
          dot(x - 7, step - 9, 1.9, c);
        }
        for (let n = 0; n < stripes; n++) {
          const x = n * w,
            c = n % 2 === 0 ? a : bg;
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x + w, 0);
          ctx.lineTo(x + w + lean, awningSlope + 4);
          ctx.quadraticCurveTo(x + w * 0.5 + lean, awningSlope + 14, x + lean, awningSlope + 4);
          ctx.closePath();
          fill(c);
          stroke(ink, 1.35);
        }
        line(ink, 2.8, 0, 0, 78, 0);
        line(ink, 2, lean, awningSlope, 78 + lean, awningSlope);
        if (fine) for (let k = 0; k < 4; k++) line(mid, 1.4, 80 + k * 3, 1, 77 + k * 3, 7 + r() * 6);
        for (let k = 0; k < 3; k++) dot(6 + k * 6, -2 - r() * 6, 1.8, b);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
