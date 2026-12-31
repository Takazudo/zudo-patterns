import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vaultRise', label: 'Vault Rise', min: 21, max: 44, step: 1, defaultValue: 34 },
  { type: 'slider', key: 'wingFold', label: 'Wing Fold', min: 11, max: 33, step: 1, defaultValue: 22 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const batRoostVaults: PatternGenerator = {
  name: 'bat-roost-vaults',
  displayName: 'Bat Roost Vaults',
  description: 'Sleeping bats suspend a ribbed ceiling. Folded wings run up into crossing arches and little stone bosses mark the points where the ribs meet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vaultRise = getParam(options, paramDefs, 'vaultRise');
    const wingFold = getParam(options, paramDefs, 'wingFold');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (3.3 * granularity);
    const unit = Math.max(pitch, 0.78 * 56 + 0.22 * pitch) / 100;
    const visible = pictureTest(options, { unit });
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const tones = fgColors.map(c => contrastRatio(c, bg) >= 2.8 ? c :
      contrastRatio(darken(c, 0.28), bg) > contrastRatio(lighten(c, 0.72), bg) ? darken(c, 0.28) : lighten(c, 0.72));
    const ink = (i: number) => tones[wrapIndex(i, tones.length)];
    const detail = unit > 0.85;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    function oval(c: string, x: number, y: number, rx: number, ry = rx, angle = 0) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }

    function path(c: string, weight: number, start: [number, number], ...segments: number[][]) {
      ctx.beginPath();
      ctx.moveTo(...start);
      for (const [x, y, u, v, a, b] of segments) {
        if (a !== undefined) ctx.bezierCurveTo(x, y, u, v, a, b);
        else if (u !== undefined) ctx.quadraticCurveTo(x, y, u, v);
        else ctx.lineTo(x, y);
      }
      if (weight) {
        ctx.strokeStyle = c;
        ctx.lineWidth = Math.max(0.82 / unit, weight);
        ctx.stroke();
      } else {
        ctx.fillStyle = c;
        ctx.fill();
      }
    }

    // The same pair of ribs springs from adjacent piers and closes over a roost.
    const bay = 100 + 10 * rand();
    const step = vaultRise + 61;
    for (let j = -Math.ceil(hy / step) - 1; j <= hy / step + 1; j++) {
      const shift = (place(j)() - 0.5) * 65;
      for (let i = -Math.ceil(hx / bay) - 1; i <= hx / bay + 1; i++) {
        const x = i * bay + shift;
        const y = j * step;
        if (!visible(x, y, 76)) continue;
        const r = place(i, j);
        const k = Math.floor(r() * tones.length);
        const rib = ink(j);
        const fur = ink(k);
        const lining = lerpColor(ink(k + 1), bg, 0.37);
        const high = -vaultRise - 8;
        const fold = wingFold + 4 * r();
        const tilt = (r() - 0.5) * 0.4;
        const asleep = r() < 0.55;
        ctx.save();
        ctx.translate(x, y);
        for (const s of [-1, 1]) {
          ctx.save();
          ctx.scale(s, 1);
          const pier = bay / 2;
          path(lerpColor(rib, bg, 0.78), 0, [0, high], [pier, high], [pier, 15],
            [pier - 5, -11, 24, high + 9, 0, high]);
          path(rib, 3, [0, high], [pier, high + 14, pier, 24], [pier, 48]);
          path(rib, 2, [pier, high], [16, high + 9, -fold, 10]);
          path(rib, 2, [pier - 7, 20], [pier, 28], [pier, 38]);
          if (detail) path(rib, 1, [8, high + 9], [pier - 7, high + 24, pier - 5, 16]);
          path(fur, 2.8, [4, high + 2], [4, high + 10], [9, -11]);
          ctx.restore();
        }
        oval(rib, 0, high, 5.4);
        oval(bg, 0, high, 2);
        ctx.rotate(tilt);
        path(fur, 0, [0, high + 6], [9, high + 17, fold, -12, fold, 1],
          [fold - 6, 5, 16, 22], [0, 30], [-16, 22], [-fold + 6, 5, -fold, 1],
          [-fold, -12, -9, high + 17, 0, high + 6]);
        for (const s of [-1, 1]) {
          ctx.save();
          ctx.scale(s, 1);
          path(lining, 0, [4, high + 15], [fold - 2, -5], [fold - 9, -7, 0, 16]);
          path(bg, 1.6, [5, high + 16], [fold, -2, 0, 19]);
          path(fur, 0, [5, 27], [24, 18], [21, 39, 16, 44], [8, 34]);
          path(lining, 0, [13, 31], [20, 25], [16, 39]);
          ctx.restore();
        }
        oval(fur, 0, 24, 16, 13);
        for (const s of [-1, 1]) {
          if (asleep) path(bg, 1.8, [s * 4, 26], [s * 8, 30, s * 11, 26]);
          else oval(bg, s * 8, 27, 1.9, 2.3);
        }
        path(bg, 0, [-4, 23], [0, 27], [4, 23], [0, 20]);
        if (detail) path(bg, 1, [-3, 17], [0, 20, 3, 17]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
