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
  { type: 'slider', key: 'wireCount', label: 'Wire Count', min: 5, max: 12, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'orbitRatio', label: 'Orbit Ratio', min: 0.3, max: 0.92, step: 0.02, defaultValue: 0.64 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const whiskGearWaltz: PatternGenerator = {
  name: 'whisk-gear-waltz',
  displayName: 'Whisk Gear Waltz',
  description:
    'Balloon whisks spin off centre, folding their wire loops into double flowers that gather at a single metal collar. Flecks of foam follow each turn.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wireCount = getParam(options, paramDefs, 'wireCount');
    const orbitRatio = getParam(options, paramDefs, 'orbitRatio');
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

    const unit = Math.max(43, (Math.min(width, height) * 0.37) / granularity);
    const visible = pictureTest(options, { unit });
    ctx.scale(unit, unit);
    const sweep = rand() * Math.PI;
    const rows = Math.ceil(height / (2 * unit * 0.91)) + 1,
      cols = Math.ceil(width / (2 * unit)) + 1;
    ctx.lineCap = 'round';
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const rng = place(j, i);
        const x = i + 0.5 * (j % 2) + 0.13 * (rng() - 0.5),
          y = 0.91 * j + 0.15 * (rng() - 0.5);
        if (!visible(x, y, 0.72)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(sweep + 0.8 * Math.sin(i + j * 0.72) + 0.6 * rng() + Math.PI * (j % 2));
        const enamel = pick(i + j),
          foam = pick(2 - j);
        const stroke = (color: string, width: number) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(0.85 / unit, width);
          ctx.stroke();
        };
        const collar = 0.14;
        const phase = rng() * Math.PI * 2;
        const eccentric = 0.08 + 0.11 * rng();
        // Each orbit makes a loop whose foot stays welded to the collar.
        // The off-centre hub draws one shorter set inside the long wires.
        for (let layer = 0; layer < 2; layer++) {
          for (let k = 0; k < wireCount; k++) {
            const a = phase + (2 * Math.PI * (k + 0.48 * layer)) / wireCount;
            const l = (layer ? 0.22 : 0.36) * (1 + eccentric * Math.sin(a * 3 + phase));
            const span = orbitRatio * l;
            ctx.save();
            ctx.translate(0, collar);
            ctx.rotate(a);
            const dx = -eccentric * Math.sin(a),
              dy = -eccentric * Math.cos(a);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.bezierCurveTo(dx - span * 0.65, dy - 0.09, dx - span, dy - l * 1.1, dx, dy - l);
            ctx.bezierCurveTo(dx + span, dy - l * 0.9, dx + span * 0.47, dy - 0.06, 0, 0);
            ctx.closePath();
            ctx.fillStyle = lerpColor(bg, layer ? enamel : foam, layer ? 0.34 : 0.17);
            ctx.fill();
            stroke(layer ? enamel : ink, layer ? 0.012 : 0.017);
            ctx.restore();
          }
        }
        ctx.beginPath();
        ctx.moveTo(0, collar);
        ctx.lineTo(0, 0.53);
        stroke(bg, 0.129);
        stroke(ink, 0.097);
        stroke(enamel, 0.066);
        ctx.beginPath();
        ctx.moveTo(-0.013, 0.28);
        ctx.lineTo(-0.013, 0.47);
        stroke(bg, 0.015);
        ctx.fillStyle = ink;
        ctx.fillRect(-0.062, 0.11, 0.124, 0.108);
        ctx.fillStyle = bg;
        ctx.fillRect(-0.05, 0.15, 0.1, 0.017);
        ctx.beginPath();
        ctx.arc(0, 0.526, 0.017, 0, Math.PI * 2);
        ctx.fill();
        for (let k = 0; k < 6; k++) {
          const a = phase + k * 0.83,
            dist = 0.39 + 0.065 * rng();
          ctx.beginPath();
          ctx.arc(dist * Math.cos(a), dist * Math.sin(a) - 0.035, 0.012 + 0.026 * rng(), 0, Math.PI * 2);
          if (k % 2) stroke(foam, 0.011);
          else {
            ctx.fillStyle = enamel;
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
