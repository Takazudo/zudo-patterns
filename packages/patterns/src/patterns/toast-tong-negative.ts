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
  { type: 'slider', key: 'gripAngle', label: 'Grip Angle', min: 0.05, max: 0.33, step: 0.01, defaultValue: 0.18 },
  {
    type: 'slider',
    key: 'crustRadius',
    label: 'Crust Radius',
    min: 0.08,
    max: 0.19,
    step: 0.01,
    defaultValue: 0.14,
  },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const toastTongNegative: PatternGenerator = {
  name: 'toast-tong-negative',
  displayName: 'Toast Tong Negative',
  description:
    'Flat pairs of kitchen tongs close around slices of empty space. Straight jaws and semicircular cuts leave the bread and its rising crown in the paper.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gripAngle = getParam(options, paramDefs, 'gripAngle');
    const crustRadius = getParam(options, paramDefs, 'crustRadius');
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

    const unit = Math.max(42, (Math.min(width, height) * 0.35) / granularity);
    ctx.scale(unit, unit);
    const visible = pictureTest(options, { unit });
    const shift = rand() * Math.PI;
    const m = Math.ceil(height / (2 * unit * 1.24)) + 1;
    const n = Math.ceil(width / (2 * unit * 0.97)) + 1;
    for (let i = -n; i <= n; i++) {
      const dy = 0.31 * Math.sin(shift + i * 1.89);
      for (let j = -m; j <= m; j++) {
        const r = place(i, j),
          x = 0.97 * i,
          y = j * 1.24 + dy;
        if (!visible(x, y, 0.78)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(0.26 * (r() - 0.5) + Math.PI * ((i + j) % 2));
        const grip = pick(i + j);
        const spread = 0.24 + gripAngle * 0.36;
        const h = 0.18 + r() * 0.038;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        // A single folded strip closes around a bread-shaped counter.
        // Leave the cutout unpainted so it is the exact paper colour.
        ctx.beginPath();
        ctx.moveTo(-spread - 0.074, -0.15);
        ctx.arc(0, -0.15, spread + 0.074, Math.PI, 2 * Math.PI);
        ctx.lineTo(spread + 0.074, 0.13);
        ctx.lineTo(0.083, 0.48);
        ctx.arc(0, 0.48, 0.083, 0, Math.PI);
        ctx.lineTo(-spread - 0.074, 0.13);
        ctx.closePath();
        ctx.moveTo(-h, -0.14 + crustRadius * 0.76);
        ctx.arc(-h + crustRadius * 0.57, -0.14, crustRadius, Math.PI * 0.77, Math.PI * 1.5);
        ctx.lineTo(h - crustRadius * 0.57, -0.14 - crustRadius);
        ctx.arc(h - crustRadius * 0.57, -0.14, crustRadius, -Math.PI * 0.5, Math.PI * 0.23);
        ctx.lineTo(h, -0.14 + crustRadius * 0.76);
        ctx.lineTo(h, 0.14);
        ctx.arcTo(h, 0.21, h - 0.07, 0.21, 0.045);
        ctx.lineTo(-h + 0.05, 0.21);
        ctx.arcTo(-h, 0.21, -h, 0.16, 0.045);
        ctx.closePath();
        ctx.fillStyle = grip;
        ctx.fill('evenodd');
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(0.017, 0.72 / unit);
        ctx.stroke();
        ctx.strokeStyle = bg;
        ctx.lineWidth = 0.027;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(side * 0.043, 0.413);
          ctx.lineTo(side * (spread + 0.01), 0.092);
          ctx.lineTo(side * (spread + 0.01), -0.223);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(0, 0.47, 0.036, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        // The slots separate the two tips above the crown and the two
        // spring arms below the slice.
        ctx.fillRect(-0.032, -0.61, 0.064, 0.49 - crustRadius);
        ctx.beginPath();
        ctx.moveTo(-0.145, 0.235);
        ctx.lineTo(0.145, 0.235);
        ctx.lineTo(0, 0.39);
        ctx.fill();

        for (let k = 0; k < 3; k++) {
          const side = r() < 0.5 ? -1 : 1;
          ctx.beginPath();
          ctx.arc(side * (0.31 + 0.05 * r()), 0.238 + 0.149 * r(), 0.016 + 0.02 * r(), 0, Math.PI * 2);
          ctx.fillStyle = pick(k - j);
          ctx.fill();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
