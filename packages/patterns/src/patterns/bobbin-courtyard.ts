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
  { type: 'slider', key: 'courtSize', label: 'Court size', min: 32, max: 54, step: 1, defaultValue: 44 },
  { type: 'slider', key: 'threadSlack', label: 'Thread slack', min: 4, max: 26, step: 1, defaultValue: 15 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const bobbinCourtyard: PatternGenerator = {
  name: 'bobbin-courtyard',
  displayName: 'Bobbin Courtyard',
  description:
    'Hollow reels guard the corners of little square gardens. Loose lengths of thread bow diagonally from their hubs to a stepped, tiled court.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const courtSize = getParam(options, paramDefs, 'courtSize');
    const threadSlack = getParam(options, paramDefs, 'threadSlack');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.00285) / granularity);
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

    const ox = scene() * 124,
      oy = scene() * 124;
    const a = courtSize / 2;
    for (let j = Math.floor((-hy - oy - 62) / 124); j * 124 + oy < hy + 62; j++) {
      for (let i = Math.floor((-hx - ox - 62) / 124); i * 124 + ox < hx + 62; i++) {
        const x = i * 124 + ox,
          y = j * 124 + oy;
        if (x + 62 < -hx || y + 62 < -hy) continue;
        const roll = at(i, j),
          lean = roll() < 0.5 ? 1 : -1;
        const tile = dye(i - j),
          cord = dye(i + j + 1);
        ctx.save();
        ctx.translate(x, y);
        // Recessed paving with an asymmetric flight of steps.
        ctx.fillStyle = lerpColor(bg, cord, 0.2);
        ctx.fillRect(-62, -62, 124, 124);
        ctx.fillStyle = bg;
        ctx.fillRect(-a - 7, -a - 7, 2 * a + 14, 2 * a + 14);
        ctx.fillStyle = ink;
        ctx.fillRect(-a - 3, -a - 3, 2 * a + 6, 2 * a + 6);
        ctx.fillStyle = tile;
        ctx.fillRect(-a, -a, 2 * a, 2 * a);
        ctx.fillStyle = bg;
        ctx.fillRect(4 - a, 4 - a, 2 * a - 8, 2 * a - 8);
        ctx.save();
        ctx.rotate((Math.floor(roll() * 4) * Math.PI) / 2);
        for (let step = 0; step < 3; step++) {
          ctx.fillStyle = step % 2 ? bg : ink;
          ctx.fillRect(-a * 0.5, a + step * 4, a, 4);
        }
        if (roll() < 0.5) {
          disc(0, 0, a * 0.53, cord);
          disc(0, 0, a * 0.32, bg);
          disc(0, 0, a * 0.17, ink);
        } else {
          for (const dx of [-1, 1]) for (const dy of [-1, 1]) disc(dx * a * 0.29, dy * a * 0.29, a * 0.23, cord);
        }
        ctx.restore();
        for (let side = 0; side < 4; side++) {
          ctx.rotate(Math.PI / 2);
          const slack = lean * threadSlack * (0.75 + roll() * 0.45);
          ctx.beginPath();
          ctx.moveTo(a, a);
          ctx.quadraticCurveTo(35 + slack, 35 - slack, 62, 62);
          stroke(ink, 3.4);
          if (fine) {
            ctx.beginPath();
            ctx.moveTo(a, a);
            ctx.quadraticCurveTo(35 - slack * 0.55, 35 + slack * 0.55, 62, 62);
            stroke(cord, 1.8);
          }
          disc(a, a, 3.2, ink);
          ctx.beginPath();
          ctx.moveTo(-34, 62);
          ctx.lineTo(34, 62);
          stroke(bg, 10);
          stroke(tile, 4);
          if (fine) {
            for (let p = -20; p <= 20; p += 10) disc(p, 62, 2, ink);
          }
        }
        ctx.restore();
      }
    }
    // A reel belongs to four courts. Draw it once, above all four loose strands.
    for (let j = Math.floor((-hy - oy) / 124); j * 124 + oy < hy; j++) {
      for (let i = Math.floor((-hx - ox) / 124); i * 124 + ox < hx; i++) {
        const x = i * 124 + ox + 62,
          y = j * 124 + oy + 62;
        if (Math.abs(x) > hx + 29 || Math.abs(y) > hy + 29) continue;
        const reel = at(i, j, 2);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((reel() - 0.5) * 1.85);
        const yarn = dye(i + 2 * j);
        ctx.beginPath();
        ctx.ellipse(0, 12, 21, 12, 0, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        stroke(ink, 3);
        ctx.beginPath();
        ctx.moveTo(-17, -10);
        ctx.lineTo(-17, 12);
        ctx.quadraticCurveTo(0, 24, 17, 12);
        ctx.lineTo(17, -10);
        ctx.closePath();
        ctx.fillStyle = yarn;
        ctx.fill();
        stroke(ink, 2);

        if (fine) {
          ctx.beginPath();
          for (let k = 1; k <= 3; k++) {
            ctx.moveTo(-16, k * 4);
            ctx.quadraticCurveTo(0, 10 + k * 4, 16, k * 4);
          }
          stroke(bg, 2);
        }
        for (const [r, c] of [
          [21, ink],
          [18, bg],
          [14, yarn],
          [9, ink],
          [5, bg],
        ] as const) {
          ctx.beginPath();
          ctx.ellipse(0, -11, r, r * 0.59, 0, 0, Math.PI * 2);
          ctx.fillStyle = c;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.moveTo(0, -11);
        ctx.quadraticCurveTo(18, -12, 22, 7);
        ctx.quadraticCurveTo(24, 14, 28, 17);
        stroke(bg, 4);
        stroke(ink, 1.8);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
