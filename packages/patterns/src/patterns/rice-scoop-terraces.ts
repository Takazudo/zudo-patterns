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
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'troughWidth',
    label: 'Trough Width',
    min: 0.15,
    max: 0.36,
    step: 0.01,
    defaultValue: 0.25,
  },
  { type: 'slider', key: 'grainTilt', label: 'Grain Tilt', min: 0.48, max: 1.52, step: 0.04, defaultValue: 1.16 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const riceScoopTerraces: PatternGenerator = {
  name: 'rice-scoop-terraces',
  displayName: 'Rice Scoop Terraces',
  description:
    'Staggered courses of rice grains step up like masonry. A broad rice paddle cuts a winding furrow, rolling only the grains along its banks.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const troughWidth = getParam(options, paramDefs, 'troughWidth');
    const grainTilt = getParam(options, paramDefs, 'grainTilt');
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

    const unit = Math.max(55, (Math.min(width, height) * 0.43) / granularity);
    ctx.scale(unit, unit);
    const X = width / (2 * unit),
      Y = height / (2 * unit);
    const phase = rand() * 6.28;
    const center = (i: number, y: number) => i + 0.18 * Math.sin(3 * y + phase + i * 0.85);
    const tracks = Math.ceil(X) + 1;
    const courses = unit < 80 ? 6 : 9;
    const rows = Math.ceil(Y * courses) + 2;
    const pitch = (0.167 * 9) / courses;
    // The step is constant across each short run of masonry. Only the
    // banks of the furrow disturb the otherwise level brick bond.
    for (let row = -rows; row <= rows; row++) {
      const y = row / courses;
      if (Math.abs(y) > Y + 0.18) continue;
      const count = Math.ceil(X / pitch) + 1;
      for (let col = -count; col <= count; col++) {
        const x = (col + 0.5 * (row % 2)) * pitch;
        if (Math.abs(x) > X + pitch) continue;
        const rng = place(row, col);
        const lane = Math.round(x);
        const offset = x - center(lane, y);
        const roll = Math.max(0, 1 - Math.abs(offset) / troughWidth);
        const step = 0.036 * Math.floor(2.3 * Math.sin(3 * x + phase));
        const turn = roll * grainTilt * Math.sign(offset) * (1.9 + rng());
        const face = pick(Math.floor(row / 3) + Math.floor(x * 0.65));
        const grain = lerpColor(face, bg, rng() * 0.25);
        const a = x + roll * offset * 0.54,
          b = y + step + roll * (rng() - 0.5) * 0.1;
        const size = (0.91 + 0.11 * rng()) * (1 - 0.52 * roll);
        ctx.beginPath();
        ctx.ellipse(a, b, pitch * 0.47 * size, pitch * 0.28 * size, turn, 0, Math.PI * 2);
        ctx.fillStyle = grain;
        ctx.fill();
        if (unit > 90 && roll < 0.45) {
          ctx.beginPath();
          ctx.ellipse(a - 0.02, b - 0.01, 0.025, 0.006, turn, 0, Math.PI * 2);
          ctx.fillStyle = bg;
          ctx.fill();
        }
      }
    }
    const stroke = (c: string, w: number) => {
      ctx.lineWidth = Math.max(w, 0.8 / unit);
      ctx.strokeStyle = c;
      ctx.stroke();
    };
    ctx.lineCap = 'round';
    for (let i = -tracks; i <= tracks; i++) {
      if (Math.abs(i) > X + 0.66) continue;
      const shift = 0.32 * Math.sin(phase + i * 2.7);
      for (let j = -Math.ceil(Y) - 1; j <= Math.ceil(Y) + 1; j++) {
        const rng = place(i, j, 1);
        const y = j + shift + 0.13 * (rng() - 0.5);
        if (Math.abs(y) > Y + 0.68) continue;
        const x = center(i, y);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-0.37 * Math.cos(3 * y + phase + i * 0.85));
        const handle = pick(i - j + 3);
        ctx.beginPath();
        ctx.moveTo(0, 0.12);
        ctx.lineTo(0, 0.51);
        stroke(bg, 0.15);
        stroke(ink, 0.112);
        stroke(handle, 0.077);
        ctx.beginPath();
        ctx.moveTo(-0.056, 0.22);
        ctx.bezierCurveTo(-0.09, 0.09, -0.215, 0.075, -0.21, -0.128);
        ctx.bezierCurveTo(-0.204, -0.438, 0.205, -0.438, 0.21, -0.128);
        ctx.bezierCurveTo(0.215, 0.075, 0.09, 0.09, 0.056, 0.22);
        ctx.closePath();
        ctx.fillStyle = bg;
        ctx.fill();
        stroke(bg, 0.068);
        stroke(ink, 0.038);
        ctx.beginPath();
        ctx.ellipse(0, -0.091, 0.163, 0.205, 0, 2.05, 5.12);
        stroke(handle, 0.022);
        ctx.beginPath();
        ctx.arc(0, 0.496, 0.022, 0, Math.PI * 2);
        ctx.fill();
        for (let n = 0; n < 7; n++) {
          const a = rng() * 0.19 - 0.095,
            b = rng() * 0.21 - 0.21;
          ctx.beginPath();
          ctx.ellipse(a, b, 0.043, 0.022, rng() * Math.PI, 0, Math.PI * 2);
          ctx.fillStyle = n % 2 ? handle : ink;
          ctx.fill();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
