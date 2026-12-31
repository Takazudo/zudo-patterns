import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tailFork', label: 'Tail Fork', min: 12, max: 40, step: 1, defaultValue: 27 },
  { type: 'slider', key: 'cutWidth', label: 'Cut Width', min: 3, max: 12, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const swallowScissorCuts: PatternGenerator = {
  name: 'swallow-scissor-cuts',
  displayName: 'Swallow Scissor Cuts',
  description: 'Scissor-cut swallows link into diagonal paper chains. A long streamer runs into the wing of the following bird and the cuttings float in the gaps.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tailFork = getParam(options, paramDefs, 'tailFork');
    const cutWidth = getParam(options, paramDefs, 'cutWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (3.1 * granularity);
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

    // Advance by the exact vector from the upper wing to the lower streamer.
    const stride = 87;
    const phase = rand() * 88;
    const rise = 27 + tailFork / 3;
    for (let i = -Math.ceil(hx / stride) - 1; i <= hx / stride + 1; i++) {
      const lift = i * rise + phase;
      for (let j = Math.floor((-hy - lift) / 99) - 1; j <= (hy - lift) / 99 + 1; j++) {
        const x = i * stride;
        const y = j * 99 + lift;
        if (!visible(x, y, 66)) continue;
        const r = place(i, j);
        const paper = ink(i + j);
        const scrap = lerpColor(ink(j + 1), bg, 0.35);
        const wing = 31 + 18 * r();
        const gap = cutWidth;
        const tip = 26 + r() * 17;
        ctx.save();
        ctx.translate(x, y);
        // The tip at (-50,-rise + 4) fits the next wing at (37,4).
        path(paper, 0, [-50, -rise + 4], [-8, -7], [1, -8],
          [4, -wing + 13], [29, -wing], [19, -wing + 15], [17, -11],
          [26, -14, 32, -5], [46, -1], [33, 2], [26, 8],
          [41, 4], [32, 10], [22, 11], [10, tip - 9], [-19, tip],
          [-6, tip - 17], [-7, 10], [-44, 18 + gap], [-49 + tailFork, 2]);
        path(scrap, 0, [-5, -4], [12, -7], [20, -3], [6, 3], [-22, 9]);
        path(bg, 0, [0, 9], [gap + 1, 10], [-12, tip - 5]);
        path(bg, 0, [7, -12], [6 + gap, -14], [23, -wing + 6]);
        path(bg, 0, [15, 1], [27, 0], [20, 5]);
        oval(bg, 26, -6, 2);
        ctx.translate(-28, -36);
        ctx.rotate(r() * 5);
        if (r() < 0.55) {
          path(scrap, 0, [-7, 2], [0, -9], [3, 1], [12, 4], [2, 7]);
        } else {
          path(scrap, 0, [-10, 2], [6, -7], [1, 2], [8, 5]);
        }
        if (detail) path(paper, 0, [-13, -6], [-7, -10], [-10, -3]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
