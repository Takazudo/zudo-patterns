import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'aperture', label: 'Aperture', min: 9, max: 23, step: 1, defaultValue: 15 },
  { type: 'slider', key: 'neckBend', label: 'Neck Bend', min: 3, max: 18, step: 1, defaultValue: 10 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const irisShutterHerons: PatternGenerator = {
  name: 'iris-shutter-herons',
  displayName: 'Iris Shutter Herons',
  description: 'Long-necked herons close into rotating shutters. Each bill slips into a notch in the next flight feathers, leaving a polygon of sky between the necks.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const aperture = getParam(options, paramDefs, 'aperture');
    const neckBend = getParam(options, paramDefs, 'neckBend');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (1.92 * granularity);
    const unit = Math.max(pitch, 0.78 * 88 + 0.22 * pitch) / 100;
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

    // Four birds share a shutter. In the next quadrant (x,y) becomes (y,-x).
    const offset = rand() * 55;
    for (let row = -Math.ceil(hy / 90) - 1; row <= hy / 90 + 1; row++) {
      for (let col = -Math.ceil(hx / 103) - 1; col <= hx / 103 + 1; col++) {
        const x = 103 * col + wrapIndex(row, 2) * 51.5 - offset;
        const y = 90 * row;
        if (!visible(x, y, 52)) continue;
        const r = place(col, row);
        const a = aperture + r() * 2;
        const phase = Math.floor(r() * tones.length);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(r() * Math.PI);
        if (r() < 0.5) ctx.scale(-1, 1);
        for (let i = 0; i < 4; i++) {
          ctx.rotate(Math.PI / 2);
          const feather = ink(phase + i);
          const back = lerpColor(feather, bg, 0.32);
          const bend = neckBend + r() * 3;
          // The V in the wing leaves room for the preceding bill.
          path(feather, 0, [-34, -34], [-20, -51, 4, -54, 21, -43],
            [12, -44, 4, -40], [11, -40, 15, -37], [-a + 5, -30],
            [-a - 1, -37], [-a - 5, -25], [-34, -23]);
          path(back, 0, [-27, -37], [-14, -48, 0, -46], [-9, -42, -a, -39]);
          path(bg, 1.2, [-23, -41], [-14, -47, 3, -47]);
          // S neck rolls in from the shoulder to form one side of the aperture.
          for (const [color, w] of [[bg, 11], [feather, 8]] as const) {
            path(color, w, [-30, -32], [-39, -13, -8 + bend, -a - 21, -10, -a - 7],
              [-16, -a + 2, -6, -a + 3, 2, -a]);
          }
        }
        // Finish all four bills together so none is buried by the next shoulder.
        for (let i = 0; i < 4; i++) {
          ctx.rotate(Math.PI / 2);
          const feather = ink(phase + i);
          path(bg, 0, [3, -a - 5], [37, -a - 1], [3, -a + 4]);
          path(ink(phase + i + 1), 0, [4, -a - 3.5], [35, -a - 1], [4, -a + 2.5]);
          oval(feather, 0, -a, 7.5, 5.2, -0.15);
          path(feather, 0, [1, -a - 5], [-5, -a - 7, -14, -a - 3], [-4, -a - 2]);
          oval(bg, 2, -a - 1, 2.15);
          if (detail) {
            oval(feather, 2.5, -a - 1, 0.95);
            path(bg, 0.8, [8, -a], [22, -a - 1]);
          }
        }
        if (r() > 0.4) {
          oval(ink(phase), 0, 0, 3.5, 1.7, 0.6);
          path(ink(phase), 0, [-2, -1], [-5, -1], [-3, -4]);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
