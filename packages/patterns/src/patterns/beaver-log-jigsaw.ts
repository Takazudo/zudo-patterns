import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'biteDepth', label: 'Bite Depth', min: 5, max: 19, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'tailWidth', label: 'Tail Width', min: 8, max: 19, step: 1, defaultValue: 13 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const beaverLogJigsaw: PatternGenerator = {
  name: 'beaver-log-jigsaw',
  displayName: 'Beaver Log Jigsaw',
  description: 'Beavers lock into a raft of timber. Each pair of incisors cuts the same stepped joint into two adjoining logs and broad scored tails lie across the grain.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const biteDepth = getParam(options, paramDefs, 'biteDepth');
    const tailWidth = getParam(options, paramDefs, 'tailWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (3.6 * granularity);
    const unit = Math.max(pitch, 0.78 * 54 + 0.22 * pitch) / 100;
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

    // Two consecutive planks trace the very same toothed seam in opposite directions.
    const pitchY = 70;
    const offset = 57 * rand();
    const joint = (x: number, sign: number) => [
      [x, -35], [x, -16], [x + sign * biteDepth, -12], [x + sign * biteDepth, -2], [x, 0],
      [x + sign * biteDepth, 2], [x + sign * biteDepth, 12], [x, 16], [x, 35],
    ];
    for (let j = -Math.ceil(hy / pitchY) - 1; j <= hy / pitchY + 1; j++) {
      const shift = offset + place(j)() * 65 - 58;
      for (let i = -Math.ceil(hx / 149) - 1; i <= hx / 149 + 1; i++) {
        const x = i * 149 + shift;
        const y = j * pitchY;
        if (!visible(x, y, 98)) continue;
        const r = place(i, j);
        const k = Math.floor(r() * tones.length);
        const pelt = ink(k);
        const timber = lerpColor(ink(j), bg, 0.28);
        const bark = ink(i + j);
        const left = joint(-74.5, 1);
        const right = joint(74.5, 1);
        ctx.save();
        ctx.translate(x, y);
        path(timber, 0, [-74.5, -35], ...right, ...left.reverse());
        path(bg, 2.8, [-74.5, -35], ...right);
        for (const s of [-1, 1]) {
          path(bark, 1.1, [-68, 27 * s], [-38, 21 * s, -25, 33 * s, 8, 28 * s], [65, 24 * s]);
          const knot = -64 + biteDepth;
          oval(bark, knot, s * 6, 3.4, 4.4);
          oval(timber, knot, s * 6, 1.5, 2);
          if (detail) path(bark, 0.9, [knot - 5, 18 * s], [knot + 6, 10 * s, knot + 13, 17 * s]);
        }
        // The paddle and curved rump lead the eye to the next joint.
        const ty = (r() - 0.5) * 17;
        ctx.save();
        ctx.translate(-21, ty);
        ctx.rotate(ty * 0.05);
        oval(bg, 0, 0, 29, tailWidth + 2);
        oval(pelt, 0, 0, 27, tailWidth);
        for (const s of [-1, 1]) for (let n = -1; n <= 1; n++) {
          path(timber, 1.3, [n * 11 - 5, -s * tailWidth * 0.7], [n * 11 + 5, s * tailWidth * 0.7]);
        }
        ctx.restore();
        oval(bg, 20, 3, 29, 22);
        oval(pelt, 20, 3, 27, 20);
        oval(pelt, 43, -4, 23, 21);
        oval(pelt, 32, -21, 8, 8);
        oval(timber, 32, -21, 4);
        oval(bg, 49, -10, 3.2);
        if (detail) oval(pelt, 50, -10, 1.6);
        oval(bg, 56, 3, 13, 9);
        for (const s of [-1, 1]) {
          const end = 73 + biteDepth;
          // Muzzle follows the depth of the recess, keeping each incisor short.
          oval(pelt, 58 + biteDepth * 0.62, 4 * s, 11, 7);
          oval(bg, 57 + biteDepth * 0.62, 4 * s, 9, 5.4);
          path(pelt, 10, [64 + biteDepth * 0.67, 5 * s], [end, 6 * s]);
          path(bg, 6, [64 + biteDepth * 0.67, 5 * s], [end, 6 * s]);
        }
        oval(pelt, 61 + biteDepth * 0.5, -4, 5, 3.7);
        for (const s of [-1, 1]) path(pelt, 1.1, [55, 3 * s], [48, s * 6]);
        path(bg, 2, [11, 1], [22, 16, 33, 10]);
        if (r() < 0.6) path(bg, 1.6, [42, 6], [50, 4]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
