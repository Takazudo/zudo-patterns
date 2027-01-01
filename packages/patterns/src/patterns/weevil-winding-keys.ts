import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crankReach', label: 'Crank Reach', min: 9, max: 28, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'nutLobes', label: 'Nut Lobes', min: 4, max: 10, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const weevilWindingKeys: PatternGenerator = {
  name: 'weevil-winding-keys',
  displayName: 'Weevil Winding Keys',
  description: 'Weevils turn scalloped nuts into clockwork. A bent crank joins each long snout to the recessed socket in a seed, surrounded by little swept arcs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crankReach = getParam(options, paramDefs, 'crankReach');
    const nutLobes = getParam(options, paramDefs, 'nutLobes');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (3.1 * granularity);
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

    // Each nut is a pivot. The beetle and crank rotate together around it.
    const sweep = rand() * 1.5;
    for (let j = -Math.ceil(hy / 96) - 1; j <= hy / 96 + 1; j++) {
      for (let i = -Math.ceil(hx / 110) - 1; i <= hx / 110 + 1; i++) {
        const x = i * 110 + (wrapIndex(j, 2) - 0.5) * 55;
        const y = j * 96;
        if (!visible(x, y, 77)) continue;
        const r = place(i, j);
        const k = Math.floor(r() * tones.length);
        const nut = ink(k);
        const shell = ink(k + 1);
        const side = lerpColor(bg, shell, 0.35);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(sweep + (r() - 0.5) * 1.15 + wrapIndex(i + j, 2) * Math.PI);
        ctx.translate(26, 0);
        const teeth = Math.round(nutLobes);
        for (let n = 0; n < teeth; n++) {
          const t = (2 * Math.PI * n) / teeth;
          oval(nut, 18 * Math.cos(t), 18 * Math.sin(t), 8.5, 7.4, t);
        }
        oval(nut, 0, 0, 20);
        oval(bg, 0, 0, 16);
        oval(nut, 0, 0, 14);
        // A recessed tool socket with unequal stepped ends.
        path(bg, 0, [-10, -3], [-4, -3], [-4, -9], [3, -9], [3, -4], [10, -4],
          [10, 3], [4, 3], [4, 9], [-3, 9], [-3, 4], [-10, 4]);
        path(bg, 7, [-7, 1], [-crankReach, 1], [-crankReach, -15], [-crankReach - 7, -15]);
        path(shell, 3.4, [-7, 1], [-crankReach, 1], [-crankReach, -15], [-crankReach - 7, -15]);
        path(nut, 2, [30, -7], [36, 14, 14, 29]);
        oval(nut, 10, 31, 2);
        ctx.translate(-crankReach - 30, -1);
        const spots = r() > 0.45;
        for (const s of [-1, 1]) {
          ctx.save();
          ctx.scale(1, s);
          for (const joint of [-14, -4, 5]) {
            path(shell, 2.5, [joint, 6], [joint + 4, 16], [joint - 3, 23], [joint, 25]);
          }
          path(shell, 1.6, [14, 1], [22, 6], [25, 12]);
          oval(shell, 25, 12, 2);
          ctx.restore();
        }
        oval(shell, -8, 0, 18, 14);
        oval(side, -10, 0, 13, 10);
        path(shell, 2, [-24, 0], [2, 0]);
        oval(bg, 7, 0, 9, 10);
        oval(shell, 8, 0, 8.5, 9);
        path(shell, 4.4, [13, 0], [24, -2, 23, -14]);
        for (const s of [-1, 1]) {
          oval(bg, 10, 4 * s, 2.2);
          if (spots) {
            oval(shell, -14, s * 5, 2.5);
            oval(shell, -6, s * 6, 1.8);
          } else path(shell, 2, [-18, 5 * s], [-7, 8 * s, -3, 4 * s]);
        }
        if (detail) path(bg, 1, [4, -6], [1, 0, 4, 6]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
