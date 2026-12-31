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
  { type: 'slider', key: 'pocketTilt', label: 'Pocket tilt', min: -18, max: 18, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'orbitTilt', label: 'Orbit tilt', min: -36, max: 36, step: 1, defaultValue: -20 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const patchPocketOrbits: PatternGenerator = {
  name: 'patch-pocket-orbits',
  displayName: 'Patch Pocket Orbits',
  description:
    'Ringed planets peek halfway out of patch pockets. The back arc disappears inside the opening while the front arc sweeps over the double topstitching.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pocketTilt = getParam(options, paramDefs, 'pocketTilt');
    const orbitTilt = getParam(options, paramDefs, 'orbitTilt');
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

    const phase = (scene() - 0.5) * 85;
    for (let row = Math.floor((-hy - phase - 80) / 112); row * 112 + phase < hy + 80; row++) {
      const shift = at(row)() * 132;
      for (let col = Math.floor((-hx - shift - 80) / 132); col * 132 + shift < hx + 80; col++) {
        const r = at(col, row);
        const x = col * 132 + shift + (r() - 0.5) * 9,
          y = row * 112 + phase + (r() - 0.5) * 10;
        if (Math.abs(x) > hx + 74 || Math.abs(y) > hy + 74) continue;
        const cloth = dye(col + row),
          world = dye(col - row + 1),
          radius = 26 + r() * 8;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(((pocketTilt + (r() - 0.5) * 10) * Math.PI) / 180);
        ctx.translate(0, -6);
        const tilt = ((orbitTilt + (r() - 0.5) * 14) * Math.PI) / 180;
        function ring(start: number) {
          ctx.beginPath();
          ctx.ellipse(0, 0, 53, 15, tilt, start, start + Math.PI);
          stroke(bg, 9);
          stroke(ink, 5);
        }
        ring(Math.PI);
        disc(0, 0, radius, world);
        stroke(ink, 2.4);
        ctx.save();
        ctx.clip();
        ctx.rotate(tilt);
        if (r() < 0.5) {
          ctx.beginPath();
          for (let n = -24; n < 20; n += 13) {
            ctx.moveTo(-36, n);
            ctx.quadraticCurveTo(-8, n + 9, 36, n - 4);
          }
          stroke(bg, 5);
        } else {
          disc(-10, -14, 8, lerpColor(world, bg, 0.62));
          disc(8, -20, 4, bg);
          disc(13, -6, 6, lerpColor(world, bg, 0.35));
        }
        ctx.restore();
        const pointed = r() < 0.55;
        function pocket(inset: number) {
          const edge = 40 - inset;
          ctx.beginPath();
          ctx.moveTo(-edge, inset);
          ctx.lineTo(edge, inset);
          ctx.lineTo(edge - 3, 38 - inset);
          if (pointed) ctx.lineTo(0, 55 - inset);
          else ctx.quadraticCurveTo(0, 65 - inset, 3 - edge, 38 - inset);
          ctx.lineTo(3 - edge, 38 - inset);
          ctx.closePath();
        }
        pocket(0);
        ctx.fillStyle = cloth;
        ctx.fill();
        stroke(bg, 6);
        stroke(ink, 2.8);
        pocket(5);
        ctx.setLineDash([4, 3]);
        stroke(bg, 2);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(-38, 10);
        ctx.lineTo(38, 10);
        stroke(ink, 3);
        for (const side of [-1, 1]) disc(side * 32, 6, 2.6, bg);
        ring(0);
        const moon = r() < 0.5 ? -1 : 1;
        disc(moon * 48, -30, 5 + r() * 3, dye(row + 2));
        stroke(ink, 1.4);
        if (fine) {
          disc(-moon * 51, -22, 2, ink);
          disc(moon * 39, -41, 1.5, ink);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
