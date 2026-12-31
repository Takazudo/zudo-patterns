import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'liftHeight', label: 'Lift Height', min: 20, max: 36, step: 1, defaultValue: 28 },
  { type: 'slider', key: 'smearSpan', label: 'Smear Span', min: 4, max: 22, step: 1, defaultValue: 14 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const horizonMirageFerries: PatternGenerator = {
  name: 'horizon-mirage-ferries',
  displayName: 'Horizon Mirage Ferries',
  description:
    'Double-deck ferries float beneath detached inverted hulls. Thin wave bands lift, mirror and laterally shear successive slices of the same ship into the sky.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const liftHeight = getParam(options, paramDefs, 'liftHeight');
    const smearSpan = getParam(options, paramDefs, 'smearSpan');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 282 / granularity);
    const halfX = width / (2 * unit),
      halfY = height / (2 * unit);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const thin = Math.max(0.68 / unit, 0.7);
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(thin, w);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };

    const path = (...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    };

    const phase = rand() * 110;
    for (let row = -Math.ceil(halfY / 116) - 1; row <= halfY / 116 + 1; row++) {
      const horizon = 116 * row + 29;
      if (horizon > halfY + 102 || horizon < -halfY - 24) continue;
      const shift = phase - 55 + place(row, 8)() * 96 - 48;
      for (let col = -Math.ceil(halfX / 142) - 2; col <= halfX / 142 + 2; col++) {
        const x = 142 * col + shift;
        if (Math.abs(x) > halfX + 80) continue;
        const rng = place(col, row);
        const hull = color(col + row),
          sea = color(row + 1);
        const raised = liftHeight + rng() * 6;
        const length = 41 + rng() * 9,
          cabin = 19 + rng() * 10;
        const funnels = rng() < 0.5 ? 1 : 2;
        ctx.save();
        ctx.translate(x, horizon);
        for (let j = 0; j < 4; j++) {
          const y = j * 5 - 1;
          ctx.beginPath();
          ctx.moveTo(-71, y);
          for (let k = -71; k < 71; k += 35.5) ctx.quadraticCurveTo(k + 17.75, y - 6, k + 35.5, y);
          ctx.lineTo(71, y + 5);
          ctx.lineTo(-71, y + 5);
          fill(lerpColor(bg, sea, 0.18 + j * 0.19));
        }
        if (rng() < 0.5) ctx.scale(-1, 1);
        const ferry = (shade: string) => {
          path(-length, -13, length, -13, length - 11, 0, -length + 5, 0);
          fill(shade);
          path(-length + 5, -9, length - 8, -9);
          stroke(bg, 1.6);
          ctx.fillStyle = shade;
          ctx.fillRect(-cabin, -23, cabin * 2 + 6, 9);
          ctx.fillStyle = bg;
          for (let t = -cabin + 3; t < cabin; t += 7) ctx.fillRect(t, -21, 4, 4);
          ctx.fillStyle = shade;
          ctx.fillRect(-cabin - 3, -25, cabin * 2 + 12, 2);
          ctx.fillRect(6, -31, 13, 6);
          for (let t = 0; t < funnels; t++) {
            ctx.fillStyle = ink;
            ctx.fillRect(-cabin + 2 + t * 10, -35, 6, 10);
          }
        };
        // Each successive strip samples a shorter piece of the reflected hull.
        for (let j = 0; j < 3; j++) {
          const lift = raised + 27 + j * 13;
          const offset = smearSpan * Math.sin(j * 2 + row + col);
          ctx.save();
          ctx.translate(offset, -lift + (j === 1 ? 4 : -4));
          ctx.scale(1 + j * 0.06, j === 1 ? 0.57 : -0.63);
          ctx.beginPath();
          ctx.rect(-57, -(19 - j * 4), 114, 18 - j * 4);
          ctx.clip();
          ferry(lerpColor(bg, hull, 0.86 - j * 0.17));
          ctx.restore();
        }
        ferry(hull);
        path(-length, 2, length, 2);
        stroke(bg, 2);
        if (unit > 0.58) {
          path(-length + 6, 6, -8, 6);
          stroke(bg, 1.4);
          path(-6, 11, length - 16, 11);
          stroke(bg, 1.3);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
