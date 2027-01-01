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
  { type: 'slider', key: 'jawAngle', label: 'Jaw Angle', min: 0.22, max: 0.72, step: 0.02, defaultValue: 0.46 },
  { type: 'slider', key: 'pearlSize', label: 'Pearl Size', min: 6, max: 16, step: 1, defaultValue: 10 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const oysterMoonCalipers: PatternGenerator = {
  name: 'oyster-moon-calipers',
  displayName: 'Oyster Moon Calipers',
  description:
    'Hinged moon calipers sweep over a half-open oyster, enclosing the bright pearl between two finely graduated arc tips.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jawAngle = getParam(options, paramDefs, 'jawAngle');
    const pearlSize = getParam(options, paramDefs, 'pearlSize');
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

    for (let j = Math.floor(-h / 111); j <= Math.ceil(h / 111); j++) {
      const offset = place(j)() * 104;
      for (let i = Math.floor((-w - offset) / 104); i <= Math.ceil((w - offset) / 104); i++) {
        const r = place(i, j),
          metal = color(i + j),
          shell = color(Math.floor(r() * 9)),
          radius = pearlSize;
        ctx.save();
        ctx.translate(i * 104 + offset, j * 111);
        ctx.rotate((r() - 0.5) * 0.48);
        // A fluted valve opens behind the pearl.
        ctx.save();
        ctx.translate(-21, 18);
        ctx.rotate(r() * 0.38 - 0.7);
        path(
          shell,
          ink,
          2,
          0,
          1,
          [-12, -33, 6, -40, 13, -32],
          [20, -45, 33, -36, 32, -30],
          [47, -34, 49, -15, 38, -12],
          [42, 1, 21, 1, 0, 1],
        );
        for (let k = 0; k < 5; k++) {
          const angle = -1.58 + 0.34 * k;
          path('', bg, 1.7, 1, -1, [31 * Math.cos(angle), 31 * Math.sin(angle)]);
        }
        ctx.restore();
        oval(0, 22, 35, 14, wash, ink, 2);
        oval(0, 21, 27, 9, ink);
        oval(0, 16 - radius, radius, radius, bg, ink, 2);
        oval(0, 16 - radius, radius * 0.78, radius * 0.78, wash);
        oval(-radius * 0.34, 16 - radius * 1.3, radius * 0.28, radius * 0.28, bg);
        path(
          shell,
          ink,
          2,
          -36,
          21,
          [-25, 31, 15, 33, 36, 21],
          [31, 39, 18, 42, 12, 38],
          [4, 46, -9, 43, -12, 38],
          [-20, 42, -32, 38, -36, 21],
        );
        for (let n = -2; n <= 2; n++) path('', bg, 1.4, n * 10, 31, [n * 9, 36]);
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.scale(side, 1);
          const spread = 25 + 25 * jawAngle;
          const tip = radius + 4 + 10 * (jawAngle - 0.46);
          path(
            metal,
            ink,
            1.8,
            0,
            -40,
            [spread, -43, spread + 5, 15, tip, 16 - radius],
            [spread - 6, 7, spread - 11, -32, 0, -33],
          );
          for (let k = 0; k < 4; k++) path('', ink, 1.3, 8 + k * 4, -22, [8 + k * 4, -22 + (k % 2 === 0 ? 5 : 2)]);
          oval(tip, 16 - radius, 2.4, 2.4, ink);
          ctx.restore();
        }
        oval(0, -37, 8, 8, metal, ink, 2);
        oval(0, -37, 4, 4, bg, ink);
        for (let k = 0; k < 3; k++) oval(33 + r() * 14, -37 + r() * 17, 1.7, 1.7, metal);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
