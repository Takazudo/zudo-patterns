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
  { type: 'slider', key: 'trackBend', label: 'Track Bend', min: 16, max: 34, step: 1, defaultValue: 26 },
  { type: 'slider', key: 'cabinSpan', label: 'Cabin Span', min: 12, max: 22, step: 1, defaultValue: 18 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const limpetFunicular: PatternGenerator = {
  name: 'limpet-funicular',
  displayName: 'Limpet Funicular',
  description:
    'Paired limpet cable cars pass on bowed sidings cut into a sloping rock fissure, with ribbed shells over glazed cabins.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackBend = getParam(options, paramDefs, 'trackBend');
    const cabinSpan = getParam(options, paramDefs, 'cabinSpan');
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

    ctx.rotate(0.51);
    const extentX = 0.874 * w + 0.49 * h,
      extentY = 0.49 * w + 0.874 * h;
    for (let i = Math.floor(-extentX / 122); i <= Math.ceil(extentX / 122); i++) {
      const shift = place(i)() * 156;
      for (let row = Math.floor((-extentY - shift) / 156); row <= Math.ceil((extentY - shift) / 156); row++) {
        const r = place(i, row),
          progress = 0.26 + r() * 0.48;
        ctx.save();
        ctx.translate(i * 122, row * 156 + shift);
        path(wash, '', 0, -32, -79, [30, -79], [46, -21], [37, 42], [30, 79], [-32, 79], [-45, 9]);
        for (const side of [-1, 1]) {
          const x = side * trackBend;
          path(
            '',
            color(i),
            3,
            32 * side,
            -78,
            [43 * side, -48],
            [38 * side, -35],
            [53 * side, 6],
            [39 * side, 22],
            [42 * side, 52],
            [32 * side, 78],
          );
          for (let k = 0; k < 4; k++) oval((48 + r() * 9) * side, r() * 143 - 71, 2, 3 + r() * 4, ink);
          for (const rail of [-3, 3])
            path(
              '',
              ink,
              1.8,
              rail,
              -78,
              [rail, -35],
              [rail + (x * 4) / 3, -30, rail + (x * 4) / 3, 30, rail, 35],
              [rail, 78],
            );
        }
        oval(0, -58, 7, 7, bg, ink, 2);
        oval(0, -58, 2, 2, ink);
        for (const side of [-1, 1]) {
          const t = side === 1 ? progress : 1 - progress;
          const a = cabinSpan,
            tint = color(Math.floor(r() * 9));
          ctx.save();
          ctx.translate(side * trackBend * 4 * t * (1 - t), 70 * (t - 0.5));
          ctx.rotate(-0.51);
          path(ink, bg, 1.4, -a, 0, [a, 0], [a - 3, 19], [3 - a, 19]);
          for (const n of [-1, 0, 1]) oval(n * a * 0.54, 10, a * 0.18, 5, bg);
          path(
            tint,
            ink,
            2,
            -a - 3,
            1,
            [-a * 0.65, -6, -a * 0.55, -22, -3, -21],
            [a * 0.45, -20, a * 0.53, -7, a + 3, 1],
            [0, 6, -a - 3, 1],
          );
          for (let k = -2; k <= 2; k++) path('', ink, 1.4, -3, -18, [k * a * 0.32, -11, k * a * 0.4, 1]);
          oval(-3, -18, 3, 2, bg, ink);
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
