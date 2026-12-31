import {
  contrastRatio,
  darken,
  lighten,
  lerpColor,
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'poleLean', label: 'Pole Lean', min: -0.36, max: 0.36, step: 0.03, defaultValue: 0.12 },
  { type: 'slider', key: 'beakReach', label: 'Beak Reach', min: 18, max: 37, step: 1, defaultValue: 28 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const puffinSurveyPoles: PatternGenerator = {
  name: 'puffin-survey-poles',
  displayName: 'Puffin Survey Poles',
  description:
    'Puffins catch slanting tide gauges between striped bills, hiding a run of measuring ticks behind each cheek.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const poleLean = getParam(options, paramDefs, 'poleLean');
    const beakReach = getParam(options, paramDefs, 'beakReach');
    const granularity = getParam(options, paramDefs, 'granularity');
    // The centre stays fixed. Enlarge both sides and granularity equally (mul).
    const unit = Math.hypot(
      0.38,
      Math.min(Math.sqrt((width * height) / 18), Math.min(width, height) / 3) / 100 / granularity,
    );
    const w = width / (2 * unit),
      h = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(strongest, bg) >= 3
        ? strongest
        : contrastRatio(bg, darken(bg, 0.15)) > 3
          ? darken(bg, 0.15)
          : lighten(bg, 0.92);
    const wash = lerpColor(bg, ink, 0.19);
    const color = (n: number) => {
      const c = fgColors[wrapIndex(n, fgColors.length)];
      return c === ink || contrastRatio(c, bg) < 1.55 ? lerpColor(bg, ink, 0.55) : c;
    };
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const paint = (fill: string, edge: string, t: number) => {
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (edge) {
        ctx.strokeStyle = edge;
        ctx.lineWidth = Math.max(0.75 / unit, t);
        ctx.stroke();
      }
    };
    const oval = (x: number, y: number, rx: number, ry: number, fill: string, edge = '', t = 1.4, angle = 0) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
      paint(fill, edge, t);
    };
    type Segment =
      [number, number] | [number, number, number, number] | [number, number, number, number, number, number];
    const path = (fill: string, edge: string, t: number, x: number, y: number, ...parts: Segment[]) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (const p of parts) {
        if (p.length === 2) ctx.lineTo(...p);
        else if (p.length === 4) ctx.quadraticCurveTo(...p);
        else ctx.bezierCurveTo(...p);
      }
      if (fill) ctx.closePath();
      paint(fill, edge, t);
    };

    const span = 108,
      facing = place(19, 31)() < 0.5 ? 1 : -1;
    for (
      let i = Math.floor((-w - h * Math.abs(poleLean)) / span) - 1;
      i <= Math.ceil((w + h * Math.abs(poleLean)) / span) + 1;
      i++
    ) {
      const offset = (place(i)() - 0.5) * 85,
        wood = color(i);
      ctx.save();
      ctx.translate(i * span + facing * 29, 0);
      ctx.transform(1, 0, poleLean, 1, 0, 0);
      path('', ink, 11, 0, -h, [0, h]);
      for (let tick = Math.floor(-h / 9); tick <= Math.ceil(h / 9); tick++) {
        path('', tick % 4 ? bg : wood, 3, -4, tick * 9, [tick % 4 ? 0 : 4, tick * 9]);
      }
      ctx.restore();
      for (let j = Math.floor((-h - offset) / 115); j <= Math.ceil((h - offset) / 115); j++) {
        const r = place(i, j),
          y = j * 115 + offset + r() * 13,
          sign = facing;
        const bill = color(Math.floor(r() * 9)),
          plume = color(i + j);
        ctx.save();
        ctx.translate(i * span + facing * 29 + y * poleLean, y);
        ctx.scale(sign, 1);
        // The cheek covers the scale. The upper mandible hooks around it.
        ctx.translate(7 - beakReach, 0);
        path(ink, '', 0, -28, 3, [-48, 22, -38, 32, -52, 43], [-30, 45, 2, 53, 3, 22], [0, 3]);
        oval(-10, 26, 12, 19, bg, ink, 1.5, -0.27);
        path(plume, ink, 2, -25, 9, [-51, 19, -36, 31, -50, 38], [-18, 39, -16, 22, -25, 9]);
        for (let k = 0; k < 3; k++) path('', bg, 1.4, -26 - k * 4, 21, [-27 - k * 4, 27, -32 - k * 4, 30]);
        oval(-13, -3, 24, 24, ink, bg);
        path(bg, '', 0, 2, 10, [-3, 24, -29, 11, -29, -5], [-29, -19, -13, -21, -6, -11], [1, -18, 9, -9, 2, 10]);
        oval(-9, -5, 5, 6, ink);
        oval(-8, -7, 1.6, 1.6, bg);
        const tip = beakReach;
        path(bill, ink, 2, 0, -12, [tip * 0.64, -15, tip, -4, tip, 5], [tip - 6, 2], [0, 1]);
        path(bill, ink, 1.6, 0, 2, [tip - 6, 6], [tip * 0.36, 17, 0, 10]);
        for (const f of [0.24, 0.44]) path('', bg, 2, f * tip, -10, [f * tip + 3, -4, f * tip, 0]);
        oval(0, 2, 4, 5, plume, ink);
        for (const x of [-20, -9]) path(bill, ink, 1.4, x, 41, [x + 8, 47], [x - 4, 47]);
        path('', plume, 2, -43, 49, [-14, 52, 11, 49]);
        if (r() < 0.55) for (let k = 0; k < 3; k++) oval(20 + k * 6, -22 - k * 4, 2, 4, plume, '', 0, 0.5);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
