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
  { type: 'slider', key: 'bowlCurve', label: 'Bowl Curve', min: 0.14, max: 0.34, step: 0.01, defaultValue: 0.25 },
  { type: 'slider', key: 'raySpread', label: 'Ray Spread', min: 0.42, max: 1.12, step: 0.02, defaultValue: 0.82 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const ladleCausticFans: PatternGenerator = {
  name: 'ladle-caustic-fans',
  displayName: 'Ladle Caustic Fans',
  description:
    'Concave ladles catch crossing fans of light. Rays from the curved base fold into bright cusps above the lip, with a few drops falling back into the bowl.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bowlCurve = getParam(options, paramDefs, 'bowlCurve');
    const raySpread = getParam(options, paramDefs, 'raySpread');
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

    const unit = Math.max(40, (Math.min(width, height) * 0.36) / granularity);
    const angle = (rand() - 0.5) * 0.47;
    const visible = pictureTest(options, { unit, angle });
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    const spanX = (width + Math.abs(Math.sin(angle)) * height) / (2 * unit) + 1;
    const spanY = (height + Math.abs(Math.sin(angle)) * width) / (2 * unit) + 1;
    for (let row = -Math.ceil(spanY); row <= spanY; row++) {
      for (let col = -Math.ceil(spanX); col <= spanX; col++) {
        const r = place(row, col);
        const x = col + 0.46 * (row % 2) + 0.17 * (r() - 0.5),
          y = row + 0.12 * (r() - 0.5);
        if (!visible(x, y, 0.75)) continue;
        const metal = pick(row - col),
          light = pick(col + 3),
          drift = (r() - 0.5) * 0.27;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 0.58);
        ctx.scale(r() < 0.5 ? -1 : 1, 1);
        function line(color: string, w: number) {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(0.74 / unit, w);
          ctx.stroke();
        }
        // The hook dips behind the lip and emerges at the far side.
        ctx.beginPath();
        ctx.moveTo(0.22, 0.17);
        ctx.bezierCurveTo(0.39, 0.07, 0.35, -0.47, 0.49, -0.37);
        ctx.quadraticCurveTo(0.53, -0.33, 0.48, -0.28);
        line(ink, 0.07);
        line(metal, 0.046);
        line(bg, 0.011);
        ctx.beginPath();
        ctx.moveTo(-0.34, 0.1);
        ctx.bezierCurveTo(-0.32, 0.16 + bowlCurve * 1.3, 0.32, 0.16 + bowlCurve * 1.3, 0.34, 0.1);
        ctx.fillStyle = metal;
        ctx.fill();
        line(ink, 0.02);
        ctx.beginPath();
        ctx.ellipse(0, 0.095, 0.34, 0.095, 0, 0, Math.PI * 2);
        ctx.fillStyle = lerpColor(bg, light, 0.27);
        ctx.fill();
        line(ink, 0.02);
        ctx.beginPath();
        ctx.ellipse(0, 0.095, 0.31, 0.063, 0, 0, Math.PI * 2);
        line(bg, 0.017);
        // Rays originate on a parabola. A cubic change in slope folds the
        // bundle back through itself instead of converging to a single point.
        const rays = unit < 80 ? 10 : 24;
        for (let side = -1; side <= 1; side += 2) {
          ctx.beginPath();
          for (let k = 0; k <= rays; k++) {
            const t = (2 * k) / rays - 1;
            ctx.moveTo(0.31 * t, 0.155 - bowlCurve * 0.3 * t * t);
            ctx.lineTo(drift + raySpread * (0.54 * t * t * t - 0.87 * t) + side * 0.085, -0.38 + 0.17 * t * t);
          }
          line(lerpColor(bg, side > 0 ? ink : light, 0.8), 0.007);
        }
        ctx.beginPath();
        ctx.ellipse(0, 0.11, 0.34, 0.045, 0, 0, Math.PI);
        line(ink, 0.018);
        ctx.beginPath();
        ctx.ellipse(0.015, 0.11, 0.3, 0.055, 0, 0.28, 2.85);
        line(bg, 0.016);
        ctx.beginPath();
        ctx.ellipse(0, 0.12, 0.27, bowlCurve * 0.86, 0, 1.91, 2.7);
        line(bg, 0.025);
        for (let k = 0; k < 4; k++) {
          const u = -0.41 + r() * 0.53,
            v = -0.49 + 0.18 * r(),
            s = 0.018 + r() * 0.033;
          ctx.beginPath();
          ctx.ellipse(u, v, s * 0.7, s, 0.35, 0, Math.PI * 2);
          ctx.fillStyle = k % 2 ? light : ink;
          ctx.fill();
          if (k === 0 || r() < 0.3) {
            ctx.beginPath();
            ctx.moveTo(u - s * 2, v);
            ctx.lineTo(u + s * 2, v);
            ctx.moveTo(u, v - s * 2);
            ctx.lineTo(u, v + s * 2);
            line(light, 0.01);
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
