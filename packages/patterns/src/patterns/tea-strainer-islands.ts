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
  { type: 'slider', key: 'meshPitch', label: 'Mesh Pitch', min: 0.05, max: 0.1, step: 0.005, defaultValue: 0.07 },
  {
    type: 'slider',
    key: 'spillLength',
    label: 'Spill Length',
    min: 0.1,
    max: 0.36,
    step: 0.01,
    defaultValue: 0.24,
  },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const teaStrainerIslands: PatternGenerator = {
  name: 'tea-strainer-islands',
  displayName: 'Tea Strainer Islands',
  description:
    'Round tea strainers hold islands in a lattice of holes. Loose dots break through the rims into scalloped coasts and little chains of offshore rocks.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const meshPitch = getParam(options, paramDefs, 'meshPitch');
    const spillLength = getParam(options, paramDefs, 'spillLength');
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

    const unit = Math.max(46, (Math.min(width, height) * 0.38) / granularity);
    const visible = pictureTest(options, { unit });
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    const step = 0.88;
    const rows = Math.ceil(height / (2 * unit * step)) + 1;
    const cols = Math.ceil(width / (2 * unit)) + 1;
    const current = rand() * Math.PI * 2;
    for (let j = -rows; j <= rows; j++) {
      const shift = 0.5 * Math.sin(j * 1.73 + current);
      for (let i = -cols; i <= cols; i++) {
        const r = place(i, j);
        const x = i + shift + 0.12 * (r() - 0.5),
          y = j * step + 0.1 * (r() - 0.5);
        if (!visible(x, y, 0.8)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(current + 0.87 * j + 1.5 * (r() - 0.5));
        const sea = pick(i + j),
          land = pick(1 - i + j);
        const circle = (a: number, b: number, radius: number) => {
          ctx.beginPath();
          ctx.arc(a, b, radius, 0, Math.PI * 2);
        };
        const stroke = (color: string, w: number) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(0.8 / unit, w);
          ctx.stroke();
        };
        ctx.beginPath();
        ctx.moveTo(-0.3, 0);
        ctx.lineTo(-0.52, 0);
        stroke(ink, 0.085);
        stroke(sea, 0.052);
        circle(-0.52, 0, 0.014);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0.304, 0, 0.071, -1.7, 1.7);
        stroke(ink, 0.021);
        circle(0, 0, 0.34);
        ctx.fillStyle = lerpColor(bg, sea, 0.19);
        ctx.fill();
        stroke(ink, 0.035);
        circle(0, 0, 0.305);
        stroke(bg, 0.025);
        const phase = r() * 6.28;
        const bays = 3 + Math.floor(4 * r());
        const pitch = Math.max(meshPitch, 2.65 / unit);
        const coast = (a: number) =>
          0.205 +
          0.048 * Math.cos(bays * a + phase) +
          0.022 * Math.sin(9 * a - phase) +
          spillLength * Math.pow(Math.max(0, Math.cos(a)), 3);
        // Continue the very same perforations past the rim, breaking the
        // coastline into smaller islets as their distance from land grows.
        const n = Math.ceil(0.65 / pitch);
        for (let v = -n; v <= n; v++) {
          for (let u = -n; u <= n; u++) {
            const b = v * pitch * 0.89,
              a = (u + 0.5 * (v % 2)) * pitch;
            const d = Math.hypot(a, b),
              edge = coast(Math.atan2(b, a)) - d;
            const rock = r();
            if (d > 0.32 && edge < -0.035 && !(edge > -0.11 && rock < 0.21)) continue;
            const size = pitch * (edge > 0 ? 0.46 : edge > -0.04 ? 0.31 : 0.16);
            circle(a, b, Math.max(0.52 / unit, size));
            ctx.fillStyle = edge > 0.04 ? land : edge > 0 || d > 0.32 ? ink : lerpColor(bg, ink, 0.52);
            ctx.fill();
            if (unit * pitch > 7 && rock < 0.32 && edge > 0) {
              circle(a - 0.01, b - 0.01, pitch * 0.13);
              ctx.fillStyle = bg;
              ctx.fill();
            }
          }
        }
        ctx.beginPath();
        ctx.arc(0, 0, 0.35, 0.87, 3.9);
        stroke(sea, 0.027);
        for (let k = 0; k < 3; k++) {
          const p = r() * 6.28;
          ctx.beginPath();
          ctx.arc(0, 0, 0.397 + k * 0.037, p, p + 0.38 + r() * 0.84);
          stroke(k === 1 ? ink : sea, 0.012);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
