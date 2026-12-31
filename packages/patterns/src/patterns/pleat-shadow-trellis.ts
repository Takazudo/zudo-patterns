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
  { type: 'slider', key: 'pleatHeight', label: 'Pleat height', min: 12, max: 33, step: 1, defaultValue: 24 },
  { type: 'slider', key: 'offsetRatio', label: 'Offset ratio', min: 24, max: 65, step: 1, defaultValue: 48 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const pleatShadowTrellis: PatternGenerator = {
  name: 'pleat-shadow-trellis',
  displayName: 'Pleat Shadow Trellis',
  description:
    'A plaid climbs accordion pleats. Half of each check lifts into a bright ridge, throwing a triangular shadow across the sunken trellis and bending the fine woven stripes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pleatHeight = getParam(options, paramDefs, 'pleatHeight');
    const offsetRatio = getParam(options, paramDefs, 'offsetRatio');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.0031) / granularity);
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

    const shift = scene() * 102,
      drop = scene() * 92;
    const offset = offsetRatio / 100;
    const pitch = 100 + scene() * 15;
    const repeat = 85 + scene() * 9;
    // Each fold has a broad lit face and a shorter return. Both ends of a weft
    // thread are computed from the same trough, even across cell boundaries.
    for (let i = Math.floor((-hx - shift) / pitch); i * pitch + shift < hx; i++) {
      const x = i * pitch + shift,
        col = at(i);
      const fold = pitch * offset,
        rise = pleatHeight * (0.8 + col() * 0.23);
      const warp = dye(i),
        ribbon = col() < 0.5;
      for (let j = Math.floor((-hy - drop) / repeat); j * repeat + drop < hy + rise; j++) {
        const y = j * repeat + drop;
        if (y + repeat < -hy) continue;
        const weft = dye(j + 1),
          turn = at(i, j)();
        for (const front of [true, false]) {
          const start = front ? 0 : fold,
            span = front ? fold : pitch - fold;
          ctx.save();
          ctx.translate(x + start, y - (front ? 0 : rise));
          ctx.transform(span / 100, (front ? -rise : rise) / 100, 0, 1, 0, 0);
          const ground = front ? bg : lerpColor(bg, ink, 0.37);
          const tint = (c: string) => lerpColor(c, ink, front ? 0.06 : 0.48);
          ctx.fillStyle = ground;
          ctx.fillRect(0, 0, 100, repeat + 0.2);
          ctx.fillStyle = lerpColor(ground, tint(warp), 0.67);
          ctx.fillRect(0, 0, 40, repeat + 0.2);
          ctx.fillStyle = lerpColor(ground, tint(weft), 0.66);
          ctx.fillRect(0, 0, 100, 0.46 * repeat);
          ctx.fillStyle = tint(lerpColor(warp, weft, 0.45));
          ctx.fillRect(0, 0, 40, 0.46 * repeat);
          ctx.fillStyle = ink;
          ctx.fillRect(0, 0, 100, 3.6);
          ctx.fillRect(39, 0, 5, repeat);
          ctx.fillStyle = ground;
          ctx.fillRect(0, repeat * 0.35, 100, 3);
          if (fine) {
            ctx.fillStyle = ink;
            ctx.fillRect(0, repeat * 0.69, 100, 1.8);
            ctx.fillRect(0, repeat * 0.75, 100, 1.8);
            ctx.fillRect(75, 0, 4, repeat);
            if (ribbon) ctx.fillRect(86, 0, 3, repeat);
          }
          // Loom knots in alternating checks, a cast shadow in each return.
          if (!front) {
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, repeat);
            ctx.lineTo(38, repeat * 0.46);
            ctx.closePath();
            ctx.fillStyle = lerpColor(ink, warp, 0.15);
            ctx.fill();
          } else {
            ctx.fillStyle = bg;
            ctx.fillRect(94, 0, 6, repeat);
            if (turn > 0.35) {
              ctx.beginPath();
              ctx.moveTo(19, 8);
              ctx.lineTo(32, 20);
              ctx.lineTo(19, 32);
              ctx.lineTo(6, 20);
              ctx.closePath();
              ctx.fillStyle = bg;
              ctx.fill();
              if (fine && turn > 0.64) disc(19, 20, 5, ink);
            }
          }
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
