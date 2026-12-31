import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fanOut', label: 'Fan Out', min: 26, max: 45, step: 1, defaultValue: 35 },
  { type: 'slider', key: 'chamberSize', label: 'Chamber Size', min: 7, max: 12, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const rabbitWarrenUmbels: PatternGenerator = {
  name: 'rabbit-warren-umbels',
  displayName: 'Rabbit Warren Umbels',
  description: 'A rabbit warren forks twice beneath a tangle of roots. Pairs of ears emerge from the round rooms at the tips of an underground umbel.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fanOut = getParam(options, paramDefs, 'fanOut');
    const chamberSize = getParam(options, paramDefs, 'chamberSize');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (1.92 * granularity);
    const unit = Math.max(pitch, 0.78 * 92 + 0.22 * pitch) / 100;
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

    const drift = rand() * 5;
    for (let row = -Math.ceil(hy / 98) - 1; row <= hy / 98 + 1; row++) {
      const offset = 27 * Math.cos(row * 2 + drift);
      for (let col = -Math.ceil(hx / 136) - 1; col <= hx / 136 + 1; col++) {
        const x = col * 136 + offset;
        const y = row * 98;
        if (!visible(x, y, 80)) continue;
        const r = place(col, row);
        const k = Math.floor(r() * tones.length);
        const earth = ink(k);
        const root = lerpColor(ink(k + 1), bg, 0.35);
        const chamber = chamberSize;
        ctx.save();
        ctx.translate(x, y);
        const stalk = 9 * (r() - 0.5);
        path(earth, 9, [stalk, 49], [stalk + 5, 33, 0, 28]);
        path(bg, 3, [stalk, 49], [stalk + 5, 33, 0, 28]);
        // Root hairs branch down while the tunnels fork upward, twice.
        for (const s of [-1, 1]) {
          path(root, 2.6, [s * 60, -33], [s * 48, 1, s * 60, 31, s * 33, 39]);
          path(root, 1.6, [s * 54, 15], [s * 60, 23, s * 62, 33]);
          oval(root, s * 49, 36, 5, 2, -s * 0.54);
          oval(root, s * 25, 39, 3, 1.8, s * 0.32);
          if (detail) path(root, 1, [s * 50, 25], [s * 37, 26, s * 34, 33]);
        }
        function fork(px: number, py: number, depth: number) {
          if (depth === 2) {
            const fur = ink(Math.floor(r() * tones.length));
            const tilt = (r() - 0.5) * 0.44;
            const sleeping = r() < 0.29;
            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(tilt);
            for (const s of [-1, 1]) {
              const ear = 9 + 6 * r();
              oval(fur, s * 4, -chamber - 3, 3.55, ear, s * 0.19);
              oval(bg, s * 4, -chamber - 4, 1.4, ear * 0.68, s * 0.19);
            }
            oval(earth, 0, 0, chamber + 1.7);
            oval(bg, 0, 0, chamber - 0.7);
            for (const s of [-1, 1]) {
              if (sleeping) path(fur, 1, [s * 2, -2], [s * 3.5, 0, s * 5, -2]);
              else oval(fur, s * 3.5, -2, 1.35);
              if (detail) path(fur, 0.8, [s * 3, 2], [s * 7, 3]);
            }
            path(fur, 0, [-2.2, 0], [2.2, 0], [0, 2.5]);
            ctx.restore();
            return;
          }
          for (const s of [-1, 1]) {
            const reach = Math.max(fanOut, chamber * 2.65);
            const tx = px + s * reach * (depth ? 0.4 : 0.84);
            const ty = py - 23 + (r() - 0.5) * 9;
            const cx = px + s * 4;
            const cy = ty + 6 * r();
            path(earth, 9 - 2 * depth, [px, py], [cx, cy, tx, ty]);
            path(bg, 3, [px, py], [cx, cy, tx, ty]);
            if (depth === 0) {
              oval(earth, tx, ty, 7);
              oval(bg, tx, ty, 4);
              oval(root, tx, ty + 15, 3, 1.5);
            }
            fork(tx, ty, depth + 1);
          }
        }
        fork(0, 28, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
