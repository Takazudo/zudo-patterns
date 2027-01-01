import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coilPitch', label: 'Coil Pitch', min: 1.35, max: 2.7, step: 0.05, defaultValue: 2 },
  { type: 'slider', key: 'outletSpan', label: 'Outlet Span', min: 11, max: 26, step: 1, defaultValue: 19 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const snailWatershedCompass: PatternGenerator = {
  name: 'snail-watershed-compass',
  displayName: 'Snail Watershed Compass',
  description: 'Contour lines curl into the shell of a travelling snail. Streams collect along the winding ridge and leave the watershed on either side of the feelers.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coilPitch = getParam(options, paramDefs, 'coilPitch');
    const outletSpan = getParam(options, paramDefs, 'outletSpan');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (2.95 * granularity);
    const unit = Math.max(pitch, 0.78 * 65 + 0.22 * pitch) / 100;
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

    const phase = rand() * 5;
    for (let j = -Math.ceil(hy / 91) - 1; j <= hy / 91 + 1; j++) {
      const offset = 45 * Math.sin(j * 2 + phase);
      for (let i = -Math.ceil(hx / 126) - 1; i <= hx / 126 + 1; i++) {
        const x = i * 126 + offset;
        const y = j * 91;
        if (!visible(x, y, 72)) continue;
        const r = place(i, j);
        const k = Math.floor(r() * tones.length);
        const ridge = ink(k);
        const river = ink(k + 1);
        const land = lerpColor(ridge, bg, 0.23);
        ctx.save();
        ctx.translate(x, y);
        if (r() < 0.5) ctx.scale(-1, 1);
        ctx.rotate((r() - 0.5) * 0.32);
        // The shell is a relief map with a single continuous ridge.
        const tilt = r() * 1.4;
        const spiral = (t: number, extra = 0) => {
          const angle = tilt + t * 2 * Math.PI * coilPitch;
          const radius = 3 + 30 * t + extra + t * Math.sin(angle * 4);
          return [-12 + radius * Math.cos(angle), -4 + radius * Math.sin(angle)];
        };
        oval(ridge, -12, -4, 35, 35);
        oval(land, -12, -4, 32, 32);
        for (const extra of detail ? [3, 0] : [0]) {
          const points = Array.from({ length: 97 }, (_, n) => spiral(n / 96, extra));
          path(extra ? bg : ridge, extra ? 1.35 : 3, [points[0][0], points[0][1]], ...points.slice(1));
        }
        path(ridge, 0, [-58, 32], [-23, 18, 15, 31, 25, 6], [32, -14, 50, -5, 44, 11],
          [42, 22, 54, 20, 51, 29], [30, 39, -36, 37, -58, 32]);
        for (const s of [-1, 1]) {
          const fx = 36 + 8 * s;
          const fy = -17 - r() * 7;
          path(ridge, 3.4, [35 + s * 3, 5], [fx, fy]);
          oval(ridge, fx, fy, 4.3);
          oval(bg, fx + 1, fy, 1.7);
        }
        path(bg, 1.6, [36, 8], [40, 12, 43, 8]);
        // Two catchments feed separate channels, bracketing the feelers.
        for (const s of [-1, 1]) {
          const [sx, sy] = spiral(s === 1 ? 0.43 : 0.67);
          // Tributaries follow two different slopes from the contour to the stream.
          for (const t of [0.58, 0.79]) {
            const [tx, ty] = spiral(t + s * 0.07);
            path(bg, 2.1, [tx, ty], [tx * 0.7, sy, sx, sy]);
          }
          const mouth = 36 + s * outletSpan;
          const ox = s === 1 ? 58 : mouth;
          const oy = s === 1 ? -12 : -40;
          const elbow = s === 1 ? 17 : -13;
          const mid = s === 1 ? 38 : 9;
          for (const [color, w] of [[bg, 5.3], [river, 2.65]] as const) {
            path(color, w, [sx, sy], [1, sy - 8, 5, elbow], [mid, elbow + 6],
              [mouth, elbow - 2], [ox, oy]);
          }
          path(river, 1.5, [5, elbow], [-2, elbow + s * 5], [-14, elbow + 4]);
          oval(river, ox, oy, 2.8);
          if (detail) {
            oval(bg, ox, oy, 1.2);
            path(river, 1.2, [ox - 4, oy], [ox, oy - 7, ox + 4, oy]);
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
