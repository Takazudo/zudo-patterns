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
  { type: 'slider', key: 'jawSpan', label: 'Jaw span', min: 18, max: 38, step: 1, defaultValue: 28 },
  { type: 'slider', key: 'ribTilt', label: 'Rib tilt', min: 12, max: 45, step: 1, defaultValue: 28 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const zipPullFishbones: PatternGenerator = {
  name: 'zip-pull-fishbones',
  displayName: 'Zip Pull Fishbones',
  description:
    'A zipper slider unfastens the spine of a fish. Curving chevron ribs turn into two rows of teeth that flare apart into the fork of the tail.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jawSpan = getParam(options, paramDefs, 'jawSpan');
    const ribTilt = getParam(options, paramDefs, 'ribTilt');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.0033) / granularity);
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

    const phase = scene() * 86,
      shoal = scene() < 0.5 ? 1 : -1;
    for (let j = Math.floor((-hy - phase - 59) / 91); j * 91 + phase < hy + 59; j++) {
      const current = at(j),
        shift = current() * 184,
        y = j * 91 + phase;
      const flow = current() < 0.68 ? shoal : -shoal;
      if (y + 59 < -hy) continue;
      ctx.save();
      ctx.translate(0, y);
      ctx.scale(flow, 1);
      for (let i = Math.floor((-hx - shift - 100) / 184); i * 184 + shift < hx + 100; i++) {
        const x = i * 184 + shift;
        if (x + 100 < -hx) continue;
        const fish = at(i, j),
          skin = dye(i + j),
          fin = dye(j + 1);
        ctx.save();
        ctx.translate(x, 0);
        ctx.rotate((fish() - 0.5) * 0.19);
        const pull = 6 + fish() * 12;
        const angle = (ribTilt * Math.PI) / 180;
        // Taper the ribs to meet the closed teeth at the moving slider.
        ctx.beginPath();
        ctx.moveTo(-58, 0);
        ctx.lineTo(pull, 0);
        stroke(ink, 9);
        stroke(fin, 4);
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.scale(1, side);
          ctx.beginPath();
          for (let k = 0; k < 6; k++) {
            const root = -47 + ((pull + 42) * k) / 6,
              h = 25 - k * 1.8;
            ctx.moveTo(root, 0);
            ctx.quadraticCurveTo(root + 1, h * 0.5, root + Math.sin(angle) * h, h * Math.cos(angle * 0.55));
          }
          stroke(ink, 5);
          stroke(skin, 2.2);
          ctx.beginPath();
          ctx.moveTo(pull, 0);
          ctx.quadraticCurveTo(43, 4, 69, jawSpan);
          stroke(ink, 8);
          stroke(fin, 4);
          for (let tooth = 1; tooth <= 6; tooth++) {
            const t = tooth / 7,
              u = 1 - t;
            const tx = u * u * pull + 86 * u * t + 69 * t * t,
              ty = 8 * t * u + jawSpan * t * t;
            ctx.save();
            ctx.translate(tx, ty);
            ctx.rotate(Math.atan2(8 * (u - t) + 2 * t * jawSpan, 2 * u * (43 - pull) + 52 * t));
            ctx.fillStyle = ink;
            ctx.fillRect(-2, -8, 4, 8);
            ctx.restore();
          }
          ctx.beginPath();
          ctx.moveTo(54, jawSpan * 0.68);
          ctx.lineTo(81, jawSpan + 2);
          ctx.lineTo(68, 3);
          ctx.quadraticCurveTo(61, 4, 54, jawSpan * 0.68);
          ctx.fillStyle = skin;
          ctx.fill();
          stroke(ink, 2);
          if (fine) {
            ctx.beginPath();
            ctx.moveTo(63, jawSpan * 0.62);
            ctx.lineTo(75, jawSpan * 0.87);
            stroke(bg, 1.6);
          }
          ctx.restore();
        }
        // Domed gill plate and a small open mouth.
        ctx.beginPath();
        ctx.moveTo(-82, 0);
        ctx.quadraticCurveTo(-73, -25, -48, -24);
        ctx.quadraticCurveTo(-58, 0, -47, 24);
        ctx.quadraticCurveTo(-68, 23, -81, 8);
        ctx.lineTo(-70, 4);
        ctx.closePath();
        ctx.fillStyle = skin;
        ctx.fill();
        stroke(ink, 3);
        disc(-65, -6, 6, bg);
        disc(-67, -6, 3, ink);
        if (fine) {
          ctx.beginPath();
          ctx.moveTo(-56, -16);
          ctx.quadraticCurveTo(-64, 0, -55, 15);
          stroke(bg, 1.8);
        }
        ctx.translate(pull, 0);
        ctx.beginPath();
        ctx.moveTo(-10, -6);
        ctx.lineTo(9, -11);
        ctx.lineTo(9, 11);
        ctx.lineTo(-10, 6);
        ctx.closePath();
        ctx.fillStyle = bg;
        ctx.fill();
        stroke(ink, 3);
        ctx.rotate((fish() > 0.5 ? 1 : -1) * (0.95 + fish() * 0.52));
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(25, 0);
        stroke(bg, 14);
        stroke(ink, 10);
        ctx.beginPath();
        ctx.moveTo(16, 0);
        ctx.lineTo(24, 0);
        stroke(bg, 4);
        if (fine) {
          disc(-6, 31, 2, fin);
          disc(-13, 33, 3, skin);
        }
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
