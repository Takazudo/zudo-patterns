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
  { type: 'slider', key: 'archSpan', label: 'Arch span', min: 58, max: 88, step: 1, defaultValue: 74 },
  { type: 'slider', key: 'stitchPitch', label: 'Stitch pitch', min: 6, max: 14, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const buttonholeViaduct: PatternGenerator = {
  name: 'buttonhole-viaduct',
  displayName: 'Buttonhole Viaduct',
  description:
    'Buttonholes stand upright as the piers of a fabric viaduct. Bias stitches lace the two banks together and tiny folded boats slip through the arches.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const archSpan = getParam(options, paramDefs, 'archSpan');
    const stitchPitch = getParam(options, paramDefs, 'stitchPitch');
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

    const phase = (scene() - 0.5) * 66;
    for (let j = Math.floor((-hy - phase - 50) / 96); j * 96 + phase < hy + 50; j++) {
      const y = j * 96 + phase,
        row = at(j),
        shift = row() * 120,
        rise = 24 + row() * 11;
      const cloth = dye(j),
        thread = dye(j + 1);
      const half = archSpan / 2;
      for (let i = Math.floor((-hx - shift - 60) / 120); i * 120 + shift < hx + 60; i++) {
        const x = i * 120 + shift;
        if (x + 60 < -hx || y + 49 < -hy) continue;
        const pick = at(i, j);
        ctx.save();
        ctx.translate(x, y);
        // The two half arches meet at the eye of the neighbouring pier.
        ctx.beginPath();
        ctx.moveTo(-60, -47);
        ctx.lineTo(60, -47);
        ctx.lineTo(60, 32 - rise);
        ctx.bezierCurveTo(60 - half * 0.64, 32 - rise, 60 - half, 12, 60 - half, 28);
        ctx.lineTo(60 - half, 36);
        ctx.lineTo(half - 60, 36);
        ctx.lineTo(half - 60, 28);
        ctx.bezierCurveTo(half - 60, 12, half * 0.64 - 60, 32 - rise, -60, 32 - rise);
        ctx.closePath();
        ctx.fillStyle = cloth;
        ctx.fill();
        ctx.fillStyle = ink;
        ctx.fillRect(-60, -35, 120, 5);
        ctx.fillStyle = bg;
        ctx.fillRect(-60, -29, 120, 2);
        ctx.fillStyle = lerpColor(thread, bg, 0.28);
        ctx.fillRect(-60, 33, 120, 15);
        ctx.fillStyle = ink;
        ctx.fillRect(-60, 33, 120, 3);
        // Buttonhole with a barred end and a keyhole eye.
        const end = pick() > 0.5 ? 18 : 14;
        ctx.beginPath();
        ctx.moveTo(0, -17);
        ctx.lineTo(0, end);
        stroke(ink, 21);
        stroke(bg, 15);
        stroke(ink, 6);
        disc(0, end, 6, ink);
        ctx.beginPath();
        ctx.moveTo(-6, -17);
        ctx.lineTo(6, -17);
        stroke(ink, 4);
        ctx.beginPath();
        for (const side of [-1, 1]) {
          const outer = side * (60 - half - 2);
          for (let k = -19; k <= 28; k += stitchPitch) {
            ctx.moveTo(side * 5, k);
            ctx.lineTo(outer, k + 6);
          }
          ctx.moveTo(outer, -22);
          ctx.lineTo(outer, 32);
        }
        stroke(ink, 4);
        stroke(bg, 2);
        if (fine) {
          ctx.beginPath();
          for (let k = -60; k < 60; k += stitchPitch) {
            ctx.moveTo(k, -42);
            ctx.lineTo(k + 3, -38);
            ctx.moveTo(k, 39);
            ctx.lineTo(k + 4, 43);
          }
          stroke(bg, 1.8);
        }
        ctx.restore();
      }
      // A second pass keeps the hulls whole at the joins.
      for (let i = Math.floor((-hx - shift) / 120) - 1; i * 120 + shift < hx; i++) {
        const boat = at(i, j, 1),
          bx = i * 120 + shift + 60 + (boat() - 0.5) * 23;
        if (bx + 18 < -hx || bx - 18 > hx) continue;
        ctx.save();
        ctx.translate(bx, y + 29);
        if (boat() < 0.72) {
          ctx.beginPath();
          ctx.moveTo(-16, -7);
          ctx.lineTo(16, -7);
          ctx.lineTo(9, 0);
          ctx.lineTo(-9, 0);
          ctx.closePath();
          ctx.fillStyle = ink;
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(-9, -9);
          ctx.lineTo(1, -rise + 3);
          ctx.lineTo(9, -9);
          ctx.closePath();
          ctx.fillStyle = thread;
          ctx.fill();
          if (fine) {
            ctx.beginPath();
            ctx.moveTo(1, -rise + 4);
            ctx.lineTo(1, -9);
            stroke(ink, 1.5);
          }
        } else {
          ctx.beginPath();
          ctx.moveTo(-18, -6);
          ctx.quadraticCurveTo(-10, -11, 0, -6);
          ctx.quadraticCurveTo(9, -1, 18, -6);
          stroke(thread, 3);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
