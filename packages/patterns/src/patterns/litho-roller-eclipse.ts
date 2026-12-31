import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackWidth', label: 'Track width', min: 41, max: 78, step: 1, defaultValue: 63 },
  { type: 'slider', key: 'discOverlap', label: 'Disc overlap', min: 0.2, max: 0.85, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const lithoRollerEclipse: PatternGenerator = {
  name: 'litho-roller-eclipse',
  displayName: 'Litho Roller Eclipse',
  description: 'Striped roller passes leave round paper reserves along the press bed. The pressure bands turn into their own negative inside each disc, with slivers of the last pass showing at one rim.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackWidth = getParam(options, paramDefs, 'trackWidth');
    const discOverlap = getParam(options, paramDefs, 'discOverlap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(44, Math.min(width, height) * 0.34 / granularity);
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

    const rowOffset = layout() * 93;
    const angle = (layout() - 0.5) * 0.53;
    const c = Math.cos(angle), s = Math.sin(angle);
    const boundX = Math.abs(c) * halfW + Math.abs(s) * halfH;
    const boundY = Math.abs(s) * halfW + Math.abs(c) * halfH;
    const visible = pictureTest(options, { unit: unit / 100, angle });
    const tau = Math.PI * 2;
    const dry = Math.max(1.2, 60 / unit);
    ctx.rotate(angle);
    for (let j = Math.floor((-boundY - rowOffset - 63) / 99); j * 99 + rowOffset < boundY + 66; j++) {
      const y = j * 99 + rowOffset;
      const pass = place(j);
      const start = pass() * 126;
      const inked = lerpColor(paint(j), ink, 0.37);
      const pressure = Array.from({ length: 8 }, () => 0.1 + 0.69 * pass());
      // The same ridges run all the way through a pass, including the masked part.
      const tracks = (x: number, span: number, reverse: boolean) => {
        ctx.fillStyle = reverse ? bg : inked;
        ctx.fillRect(x, -trackWidth / 2, span, trackWidth);
        for (let k = 0; k < pressure.length; k++) {
          const h = trackWidth / pressure.length;
          ctx.fillStyle = reverse ? inked : bg;
          ctx.fillRect(x, -trackWidth / 2 + k * h, span, Math.max(dry, h * pressure[k]));
        }
      };
      ctx.save();
      ctx.translate(0, y);
      tracks(-boundX - 1, boundX * 2 + 2, false);
      for (let i = Math.floor((-boundX - start - 88) / 125); i * 125 + start < boundX + 88; i++) {
        const r = place(i, j, 1);
        const x = i * 125 + start + r() * 16 - 8;
        const radius = 27 + r() * 14;
        const lift = (1 - discOverlap) * 38 * (r() < 0.5 ? -1 : 1);
        if (!visible(x, y + lift, 112)) continue;
        const second = paint(i - j + 2);
        ctx.save();
        ctx.beginPath();
        ctx.arc(x + 5 + r() * 9, lift, radius, 0, tau);
        ctx.fillStyle = second;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, lift, radius, 0, tau);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = dry * 1.7;
        ctx.strokeStyle = ink;
        ctx.stroke();
        ctx.clip();
        tracks(x - radius, 2 * radius, true);
        ctx.restore();
        ctx.beginPath();
        ctx.arc(x, lift, radius - 3.5, 0, tau);
        ctx.lineWidth = dry;
        ctx.strokeStyle = bg;
        ctx.stroke();
        // A little roller parked in a dry gap, with its bent wire bail.
        const sign = r() < 0.5 ? -1 : 1;
        ctx.save();
        ctx.translate(x - 55, 0);
        ctx.scale(sign, 1);
        ctx.strokeStyle = ink;
        ctx.lineWidth = dry * 1.45;
        const h = trackWidth / 2;
        ctx.beginPath();
        ctx.moveTo(-2, -h);
        ctx.lineTo(-2, -h - 5);
        ctx.lineTo(11, -h - 5);
        ctx.lineTo(11, 0);
        ctx.lineTo(17, 0);
        ctx.stroke();
        ctx.fillStyle = ink;
        ctx.fillRect(15, -3, 10, 6);
        ctx.fillStyle = second;
        ctx.fillRect(-9, -h, 14, trackWidth);
        ctx.strokeStyle = bg;
        ctx.strokeRect(-9, -h, 14, trackWidth);
        ctx.fillStyle = bg;
        ctx.fillRect(-6, -h + 4, 2, trackWidth - 8);
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
