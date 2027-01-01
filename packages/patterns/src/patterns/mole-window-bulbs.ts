import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'burrowDepth', label: 'Burrow Depth', min: 5, max: 22, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'bulbSpan', label: 'Bulb Span', min: 19, max: 37, step: 1, defaultValue: 28 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const moleWindowBulbs: PatternGenerator = {
  name: 'mole-window-bulbs',
  displayName: 'Mole Window Bulbs',
  description: 'Moles peer through the sliced walls of bulb-shaped tunnels. Roots hang like curtains over their paws, with fresh shoots above and loose earth below.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const burrowDepth = getParam(options, paramDefs, 'burrowDepth');
    const bulbSpan = getParam(options, paramDefs, 'bulbSpan');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (3.05 * granularity);
    const unit = Math.max(pitch, 0.78 * 60 + 0.22 * pitch) / 100;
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

    const drift = rand() * 6.28;
    for (let j = -Math.ceil(hy / 108) - 1; j <= hy / 108 + 1; j++) {
      const shift = 31 * Math.sin(j * 2 + drift);
      for (let i = -Math.ceil(hx / 107) - 1; i <= hx / 107 + 1; i++) {
        const r = place(i, j);
        const x = i * 107 + shift;
        const y = j * 108 + 9 * Math.cos(i + drift);
        if (!visible(x, y, 65)) continue;
        const k = Math.floor(r() * tones.length);
        const soil = ink(k);
        const skin = lerpColor(bg, ink(k + 1), 0.54);
        const d = burrowDepth;
        const b = bulbSpan;
        const snoot = r() * 11 - 5;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 0.24);
        // Young shoots, outer skin and concentric cut face.
        for (const side of [-1, 1]) {
          path(ink(k + 2), 0, [0, -25], [side * 2, -48, side * (12 + 16 * r()), -54],
            [side * 10, -41, 0, -25]);
          if (detail) path(soil, 1.2, [side * 35, 30], [side * 41, 27], [side * 45, 28]);
        }
        path(soil, 0, [-4, -35], [-b * 0.4, -18, -b - 15, -19, -b - 9, 14],
          [-b - 2, 52, b + 2, 52, b + 9, 14], [b + 15, -19, b * 0.4, -18, 4, -35]);
        path(skin, 0, [0, -30], [-b, -4, -b - 6, -8, -b - 4, 15],
          [-b, 44, b, 44, b + 4, 15], [b + 6, -8, b, -4, 0, -30]);
        oval(bg, 0, 11, b, 22);
        oval(soil, 0, 10 + d * 0.25, b - 2, 20 - d * 0.26);
        // A small wedge nose, whiskers and two hands hooked over the sill.
        ctx.save();
        ctx.translate(0, d * 0.52);
        ctx.scale(Math.min(1, b / 26), 1);
        oval(bg, 0, 12, 18, 15);
        oval(skin, snoot, 13, 9, 6);
        oval(soil, snoot, 11, 5, 3.6);
        for (const side of [-1, 1]) {
          oval(soil, side * 10, 6, 1.9);
          path(soil, 1, [side * 8, 14], [side * 21, 11]);
          path(soil, 1, [side * 8, 16], [side * 20, 18]);
        }
        ctx.restore();
        for (const side of [-1, 1]) {
          for (let f = 0; f < 3; f++) {
            const tip = side * (8 + f * 5);
            oval(soil, tip, 27 - f, 3.8, 6);
            oval(bg, tip, 27 - f, 1.9, 4.6);
          }
          for (let n = 0; n < 3; n++) {
            const root = side * (b - 3 - 5 * n);
            path(skin, 2.1, [root, -9], [root - side * 4, 2, root + 1, 9 - n * 5 + 5 * r()]);
            path(soil, 1.5, [root, 35], [root - 4, 39, root + 6, 43, root, 45 + r() * 5]);
          }
          oval(soil, side * 45, -18, 2 + r() * 2, 1.8);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
