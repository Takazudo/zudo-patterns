import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tabWidth', label: 'Tab width', min: 3, max: 11, step: 0.5, defaultValue: 5 },
  { type: 'slider', key: 'blockSkew', label: 'Block skew', min: -0.34, max: 0.34, step: 0.01, defaultValue: 0.14 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const stencilSprueCity: PatternGenerator = {
  name: 'stencil-sprue-city',
  displayName: 'Stencil Sprue City',
  description: 'A snap-out town still attached to its stencil frame. Narrow runners join gabled houses, stepped towers and sawtooth workshops across the cut lines of a slanted block.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tabWidth = getParam(options, paramDefs, 'tabWidth');
    const blockSkew = getParam(options, paramDefs, 'blockSkew');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(44, Math.min(width, height) * 0.33 / granularity);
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

    const offset = layout() * 92, phase = layout() * 103;
    const rule = Math.max(1.3, 70 / unit);
    const runner = lerpColor(ink, bg, 0.18);
    const rail = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = ink;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = runner;
      ctx.fillRect(x, y, w - rule, h - rule);
    };
    for (let j = Math.floor((-halfH - phase) / 105); j * 105 + phase < halfH + 7; j++) {
      const start = offset + j * 105 * blockSkew;
      for (let i = Math.floor((-halfW - start - 41) / 89); i * 89 + start < halfW + 46; i++) {
        const r = place(i, j);
        const kind = Math.floor(r() * 4);
        const roof = 19 + r() * 11;
        const card = lerpColor(paint(Math.floor(r() * 7)), bg, 0.24);
        ctx.save();
        ctx.translate(i * 89 + start, j * 105 + phase);
        ctx.transform(1, 0, blockSkew, 1, 0, 0);
        // Socket and bridges are cut from the same sheet as the walls.
        rail(-3, -3, 7, 108);
        rail(-3, -3, 93, 7);
        for (const y of [49, 72]) rail(3, y - tabWidth / 2, 85, tabWidth);
        rail(44 - tabWidth / 2, 85, tabWidth, 20);
        ctx.beginPath();
        ctx.moveTo(17, 89);
        ctx.lineTo(17, roof + 15);
        if (kind === 0) {
          ctx.lineTo(44, roof - 8);
          ctx.lineTo(55, roof + 1);
          ctx.lineTo(55, roof - 5);
          ctx.lineTo(64, roof - 5);
          ctx.lineTo(64, roof + 9);
        } else if (kind === 1) {
          for (let n = 0; n < 3; n++) {
            ctx.lineTo(35 + n * 18, roof);
            ctx.lineTo(35 + n * 18, roof + 15);
          }
        } else if (kind === 2) {
          ctx.lineTo(17, roof + 3);
          ctx.lineTo(28, roof + 3);
          ctx.lineTo(28, roof - 8);
          ctx.lineTo(59, roof - 8);
          ctx.lineTo(59, roof + 3);
          ctx.lineTo(71, roof + 3);
        } else {
          ctx.lineTo(17, roof);
          ctx.lineTo(71, roof);
        }
        ctx.lineTo(71, roof + 15);
        ctx.lineTo(71, 89);
        ctx.closePath();
        ctx.lineWidth = rule * 2.6;
        ctx.strokeStyle = ink;
        ctx.stroke();
        ctx.fillStyle = card;
        ctx.fill();
        // The punch left a hard dark edge on the top and left of each opening.
        const punch = (x: number, y: number, w: number, h: number) => {
          ctx.fillStyle = ink;
          ctx.fillRect(x, y, w, h);
          ctx.fillStyle = bg;
          ctx.fillRect(x + rule, y + rule, w - rule, h - rule);
        };
        const panes = kind === 1 ? 2 : 3;
        for (let n = 0; n < panes; n++) {
          const x = 23 + n * 44 / panes;
          punch(x, 48, 44 / panes - 3, 10);
          if (n !== 1) punch(x, 67, 44 / panes - 3, 11);
          else punch(x, 67, 44 / panes - 3, 22);
        }
        if (kind === 2 || kind === 3) punch(32, roof + 7, 24, 7);
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fillStyle = ink;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 0, 2.4, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
