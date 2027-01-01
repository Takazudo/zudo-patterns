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
  { type: 'slider', key: 'loopSize', label: 'Loop size', min: 27, max: 42, step: 1, defaultValue: 35 },
  { type: 'slider', key: 'knotSpacing', label: 'Knot spacing', min: 5, max: 11, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const shuttleLaceJunction: PatternGenerator = {
  name: 'shuttle-lace-junction',
  displayName: 'Shuttle Lace Junction',
  description:
    'Boat shuttles part twin ears of tatted lace. A thread dives below one pointed prow and passes above the next, with picot knots strung along the loops.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loopSize = getParam(options, paramDefs, 'loopSize');
    const knotSpacing = getParam(options, paramDefs, 'knotSpacing');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.0032) / granularity);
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

    const phase = scene() * 109,
      sway = scene() * 22;
    for (let j = Math.floor((-hy - phase - 68) / 109); j * 109 + phase < hy + 68; j++) {
      const y = j * 109 + phase,
        shift = at(j)() * 121;
      for (let i = Math.floor((-hx - shift - 70) / 121); i * 121 + shift < hx + 70; i++) {
        const x = i * 121 + shift,
          r = at(i, j);
        if (x + 70 < -hx || y + 68 < -hy) continue;
        const cord = dye(j),
          boat = dye(i + j + 1),
          sign = i % 2 === 0 ? 1 : -1;
        ctx.save();
        ctx.translate(x, y);
        // A continuous thread changes sides at every prow.
        ctx.beginPath();
        ctx.moveTo(-60.5, 0);
        ctx.bezierCurveTo(-38, -sign * sway, 38, sign * sway, 60.5, 0);
        stroke(ink, 7);
        stroke(bg, 3);
        ctx.rotate((r() - 0.5) * 0.42 + sign * 0.18);
        const reach = loopSize * (0.9 + 0.23 * r());
        for (let side = 0; side < 2; side++) {
          ctx.rotate(Math.PI);
          for (const hand of [-1, 1]) {
            ctx.save();
            ctx.scale(hand, 1);
            ctx.beginPath();
            ctx.moveTo(0, -4);
            ctx.bezierCurveTo(3, -reach, 19, -reach - 15, 30, -reach);
            ctx.bezierCurveTo(44, 4 - reach, 33, -5, 0, -4);
            ctx.closePath();
            stroke(ink, 7);
            stroke(bg, 3.8);
            if (fine) stroke(cord, 1.6);
            const count = Math.floor(36 / knotSpacing);
            for (let k = 0; k < count; k++) {
              const t = (k + 0.5) / count,
                u = 1 - t;
              const px = 3 * u * u * t * 3 + 3 * u * t * t * 19 + t * t * t * 30;
              const py = -4 * u * u * u - 3 * u * u * t * reach - 3 * u * t * t * (reach + 15) - t * t * t * reach;
              disc(px, py, 3.6, cord);
              if (fine) disc(px, py, 1.5, bg);
            }
            ctx.restore();
          }
        }
        // A split hull exposes a wrapped spindle.
        ctx.beginPath();
        ctx.moveTo(-51, 0);
        ctx.bezierCurveTo(-14, -24, 16, -24, 51, 0);
        ctx.bezierCurveTo(12, 24, -16, 24, -51, 0);
        ctx.closePath();
        ctx.fillStyle = boat;
        ctx.fill();
        stroke(bg, 7);
        stroke(ink, 3);
        ctx.beginPath();
        ctx.ellipse(0, 0, 26, 9, 0, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        const reel = r() < 0.5 ? 12 : 19;
        ctx.fillStyle = ink;
        ctx.fillRect(-reel, -7, 2 * reel, 14);
        if (fine) {
          ctx.beginPath();
          for (let k = -reel + 2; k < reel; k += 4) {
            ctx.moveTo(k, -7);
            ctx.lineTo(k + 2, 7);
          }
          stroke(bg, 1.6);
        }
        ctx.scale(sign, 1);
        ctx.beginPath();
        ctx.moveTo(7, 0);
        ctx.quadraticCurveTo(19, 15, 36, 11);
        ctx.quadraticCurveTo(41, 8, 47, -1);
        stroke(bg, 6);
        stroke(cord, 3);
        disc(-34, 0, 3, bg);
        if (r() < 0.45) {
          ctx.beginPath();
          ctx.moveTo(-34, 0);
          ctx.bezierCurveTo(-60, 7, -38, 32, -24, 20);
          ctx.quadraticCurveTo(-19, 16, -18, 14);
          stroke(bg, 6);
          stroke(cord, 3);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
