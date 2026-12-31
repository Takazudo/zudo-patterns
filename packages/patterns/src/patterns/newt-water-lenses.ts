import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'magnify', label: 'Magnify', min: 1.2, max: 2.4, step: 0.1, defaultValue: 1.7 },
  { type: 'slider', key: 'lensRadius', label: 'Lens Radius', min: 12, max: 23, step: 1, defaultValue: 18 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const newtWaterLenses: PatternGenerator = {
  name: 'newt-water-lenses',
  displayName: 'Newt Water Lenses',
  description: 'Spotted newts paddle between drops of water. The stripe down each tapering tail jumps sideways and swells as it passes under a circular lens.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const magnify = getParam(options, paramDefs, 'magnify');
    const lensRadius = getParam(options, paramDefs, 'lensRadius');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (3 * granularity);
    const unit = Math.max(pitch, 0.78 * 68 + 0.22 * pitch) / 100;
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

    const tide = rand() * Math.PI;
    for (let j = -Math.ceil(hy / 83) - 1; j <= hy / 83 + 1; j++) {
      for (let i = -Math.ceil(hx / 129) - 1; i <= hx / 129 + 1; i++) {
        const x = i * 129 + Math.sin(j * 4 + tide) * 46;
        const y = j * 83 + Math.cos(i + tide) * 9;
        if (!visible(x, y, 74)) continue;
        const r = place(i, j);
        const k = Math.floor(r() * tones.length);
        const hide = ink(k);
        const water = lerpColor(bg, ink(k + 1), 0.19);
        const bend = r() * 12;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 0.85);
        if (r() < 0.5) ctx.scale(-1, 1);
        function tail() {
          path(hide, 0, [-1, -10], [-24, -22 - bend, -37, 23, -60, 12],
            [-38, 32, -24, -7, -1, 9]);
          path(bg, 1.8, [0, -2], [-25, -15 - bend, -33, 19, -52, 16]);
        }
        tail();
        // Redraw the actual tail through an off-axis circular aperture.
        const lx = -32 + 5 * r();
        const ly = 3 + 6 * r();
        oval(ink(k + 1), lx, ly, lensRadius + 1.6);
        oval(water, lx, ly, lensRadius);
        ctx.save();
        ctx.beginPath();
        ctx.arc(lx, ly, lensRadius, 0, 2 * Math.PI);
        ctx.clip();
        ctx.translate(lx, ly + 4 * (magnify - 1));
        ctx.scale(magnify, magnify);
        ctx.translate(-lx, -ly);
        tail();
        ctx.restore();
        oval(bg, lx - lensRadius * 0.45, ly - lensRadius * 0.62, 5, 2, -0.6);
        oval(water, -4, -30, 4);
        oval(water, -13, -24, 2);
        for (const s of [-1, 1]) {
          ctx.save();
          ctx.scale(1, s);
          for (const joint of [3, 30]) {
            const sign = joint === 3 ? -1 : 1;
            const wrist = joint + sign * 11;
            const h = 20 + r() * 6;
            path(hide, 5, [joint, 5], [joint - sign * 4, 17], [wrist, h]);
            for (const n of [-1, 0, 1]) {
              path(hide, 1.9, [wrist, h], [wrist + sign * (5 + n * 3), h + 4 - n * 4]);
            }
          }
          ctx.restore();
        }
        oval(hide, 14, 0, 24, 12.5);
        oval(hide, 41, 1, 15, 12);
        for (const s of [-1, 1]) {
          oval(bg, 44, 1 + s * 7, 2.5);
          if (detail) oval(hide, 45, 1 + s * 7, 1.3);
        }
        for (let n = 0; n < 5; n++) oval(bg, n * 6.5, 4 * Math.sin(n * 2), 1.6 + 2.4 * r());
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
