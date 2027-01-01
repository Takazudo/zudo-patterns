import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'screenTilt',
    label: 'Screen Tilt',
    min: -0.35,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'streakLength',
    label: 'Streak Length',
    min: 0.14,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.33,
  },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const colanderRainScreen: PatternGenerator = {
  name: 'colander-rain-screen',
  displayName: 'Colander Rain Screen',
  description:
    'A colander throws a tilted halftone shadow. Rows of pinholes pull free of the curved metal and stretch into staggered rain streaks with heavy tips.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const screenTilt = getParam(options, paramDefs, 'screenTilt');
    const streakLength = getParam(options, paramDefs, 'streakLength');
    const granularity = getParam(options, paramDefs, 'granularity');
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(bg, strongest) >= 3
        ? strongest
        : contrastRatio(bg, darken(bg, 0)) > 4
          ? darken(bg, 0.16)
          : lighten(bg, 0.9);
    const colors = fgColors.map((c) => (contrastRatio(bg, c) > 1.65 ? c : lerpColor(c, ink, 0.68)));
    const pick = (n: number) => colors[wrapIndex(n, colors.length)];
    const place = forkPlaces(forkRand(rand));
    ctx.save();
    ctx.translate(width / 2, height / 2);

    const unit = Math.max(48, (Math.min(width, height) * 0.39) / granularity);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    const n = Math.ceil(width / (2 * unit)) + 1,
      m = Math.ceil(height / (2 * unit)) + 1;
    const wind = rand() * Math.PI * 2;
    const visible = pictureTest(options, { unit });
    const dot = (x: number, y: number, a: number, b: number, c: string) => {
      ctx.beginPath();
      ctx.ellipse(x, y, a, b, -screenTilt, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    };
    for (let j = -m; j <= m; j++) {
      for (let i = -n; i <= n; i++) {
        const r = place(i, j);
        const x = i + 0.39 * Math.sin(j * 2 + wind),
          y = j + 0.115 * Math.sin(i * 2 + wind) - 0.17;
        if (!visible(x, y, 0.84)) continue;
        ctx.save();
        ctx.translate(x, y);
        const enamel = pick(i - j),
          rain = pick(j + 2);
        const rim = 0.39 + 0.034 * r();
        const depth = 0.27 + 0.085 * r();
        const stroke = (c: string, w: number) => {
          ctx.strokeStyle = c;
          ctx.lineWidth = Math.max(0.7 / unit, w);
          ctx.stroke();
        };
        ctx.save();
        const tilt = 0.46 * screenTilt + (r() - 0.5) * 0.21;
        ctx.rotate(tilt);
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.ellipse(side * rim, -0.088, 0.078, 0.043, 0, 0, Math.PI * 2);
          stroke(ink, 0.028);
        }
        ctx.beginPath();
        ctx.moveTo(-rim, -0.106);
        ctx.bezierCurveTo(-rim * 0.89, depth, 0.89 * rim, depth, rim, -0.106);
        ctx.fillStyle = enamel;
        ctx.fill();
        stroke(ink, 0.018);
        ctx.beginPath();
        ctx.ellipse(0, -0.106, rim, 0.068, 0, 0, Math.PI * 2);
        ctx.fillStyle = lerpColor(bg, ink, 0.24);
        ctx.fill();
        stroke(ink, 0.04);
        stroke(bg, 0.015);
        // Project each perforation down a column. At the curved boundary
        // the screen changes sign, then stretches into falling drops.
        const columns = unit < 76 ? 4 : 6;
        for (let k = -columns; k <= columns; k++) {
          const a = k / (columns + 1);
          const lip = (0.75 * depth - 0.027) * (1 - 0.96 * a * a);
          const shade = 0.58 + 0.42 * Math.cos(k * 1.72 + wind);
          const end = lip + streakLength * (0.63 + r() * 0.51);
          const px = (v: number) => a * rim + screenTilt * (v - lip);
          const size = 0.116 / columns;
          const count = Math.max(1, Math.floor((lip + 0.046) / (size * 2.64)));
          for (let l = 0; l < count; l++) {
            const v = lip - (l + 0.73) * size * 2.59;
            dot(px(v), v, size * shade, size * shade, bg);
          }
          ctx.save();
          ctx.translate(a * rim, lip);
          ctx.rotate(-tilt);
          ctx.translate(-a * rim, -lip);
          dot(px(lip + 0.037), lip + 0.037, size * 0.82, size * 1.19, ink);
          const dist = end - lip;
          const lead = lip + 0.047 + dist * 0.29;
          ctx.beginPath();
          ctx.moveTo(px(lead), lead);
          ctx.lineTo(px(end), end);
          stroke(k % 3 ? rain : ink, size * 1.02);
          dot(px(end), end, size * 1.16, size * 1.85, k % 3 ? rain : ink);
          if (r() < 0.38) dot(px(end + 0.079), end + 0.079, size * 0.62, size * 0.78, ink);
          ctx.restore();
        }
        ctx.restore();
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
