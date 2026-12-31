import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hingeAngle', label: 'Hinge angle', min: 36, max: 132, step: 1, defaultValue: 87 },
  { type: 'slider', key: 'wipeWidth', label: 'Wipe width', min: 4, max: 19, step: 1, defaultValue: 11 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const rubbingBrassHinges: PatternGenerator = {
  name: 'rubbing-brass-hinges',
  displayName: 'Rubbing Brass Hinges',
  description: 'A rubbing of a brass hinge remembers its swing. Pierced vine scrolls fan out from a jointed barrel in lighter impressions under streaks of dry graphite.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hingeAngle = getParam(options, paramDefs, 'hingeAngle');
    const wipeWidth = getParam(options, paramDefs, 'wipeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(53, Math.min(width, height) * 0.32 / granularity);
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

    const turn = layout() * Math.PI;
    const phase = layout() * 97;
    const tau = 2 * Math.PI;
    const fine = Math.max(1.1, 63 / unit);
    const dot = (x: number, y: number, size: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, size, 0, tau);
      ctx.fillStyle = color;
      ctx.fill();
    };
    for (let j = Math.floor((-halfH - phase - 63) / 98); j * 98 + phase < halfH + 61; j++) {
      const shift = (j % 2) * 53 + place(j)() * 25;
      for (let i = Math.floor((-halfW - shift - 63) / 106); i * 106 + shift < halfW + 65; i++) {
        const r = place(i, j), scratch = forkRand(r);
        const metal = paint(Math.floor(r() * fgColors.length));
        const angle = hingeAngle * (0.65 + r() * 0.45) * Math.PI / 180;
        const curl = 0.78 + r() * 0.36;
        ctx.save();
        ctx.translate(i * 106 + shift, j * 98 + phase);
        ctx.rotate(turn + (i + j) * 1.45 + r() * 0.8);
        const leaf = (rotation: number, color: string, ghost: boolean) => {
          ctx.save();
          ctx.rotate(rotation);
          ctx.scale(1, curl);
          ctx.beginPath();
          ctx.moveTo(2, -16);
          ctx.bezierCurveTo(13, -14, 21, -24, 27, -15);
          ctx.bezierCurveTo(31, -6, 35, -7, 44, 0);
          ctx.bezierCurveTo(35, 7, 31, 6, 27, 15);
          ctx.bezierCurveTo(21, 24, 13, 14, 2, 16);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = ghost ? color : ink;
          ctx.lineWidth = fine;
          ctx.stroke();
          ctx.strokeStyle = bg;
          ctx.lineWidth = fine * 1.35;
          for (const s of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(5, s * 4);
            ctx.bezierCurveTo(20, s * 6, 12, s * 17, 21, s * 15);
            ctx.bezierCurveTo(28, s * 13, 22, s * 6, 20, s * 10);
            ctx.stroke();
          }
          dot(32, 0, 3.5, bg);
          dot(11, 0, 2, bg);
          ctx.restore();
        };
        for (let n = 1; n < 4; n++) leaf(-angle * n / 4, lerpColor(bg, metal, n * 0.18), true);
        leaf(Math.PI, ink, false);
        leaf(-angle, lerpColor(metal, ink, 0.22), false);
        for (let b = -2; b <= 2; b++) {
          ctx.fillStyle = ink;
          ctx.fillRect(-4.5, b * 8 - 4, 9, 8);
          ctx.fillStyle = bg;
          ctx.fillRect(-3, b * 8 - 4, 6, 1.35);
          ctx.fillRect(-2, b * 8 - 2.5, 1.4, 4.5);
        }
        for (const y of [-22, 22]) dot(0, y, 3.5, ink);
        // Parallel traces of a stick rubbed across the paper.
        ctx.rotate(-0.52);
        for (let n = 0; n < 3; n++) {
          const y = n * 23 - 26;
          ctx.globalAlpha = 0.17;
          ctx.strokeStyle = metal;
          ctx.lineCap = 'butt';
          ctx.lineWidth = wipeWidth;
          ctx.beginPath();
          ctx.moveTo(-35 - scratch() * 9, y);
          ctx.lineTo(28 + scratch() * 14, y + 3);
          ctx.stroke();
          if (unit < 70) continue;
          ctx.strokeStyle = bg;
          ctx.globalAlpha = 0.42;
          ctx.lineWidth = fine * 0.68;
          ctx.beginPath();
          for (let k = 0; k < 8; k++) {
            const x = -45 + scratch() * 64, h = y + (scratch() - 0.5) * wipeWidth;
            ctx.moveTo(x, h);
            ctx.lineTo(x + 6 + scratch() * 24, h + 1);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
