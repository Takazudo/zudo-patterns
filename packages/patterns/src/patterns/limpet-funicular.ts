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

    const angle = 0.51;
    ctx.rotate(angle);
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    const extentX = 0.874 * w + 0.49 * h,
      extentY = 0.49 * w + 0.874 * h;
    // A circle around the roof and car body also contains the counter-rotated windows.
    // Keep the two cars on the parallel portion throughout their travel.
    const radius = Math.hypot(cabinSpan + 3, 22);
    const siding = radius + 3 + (trackBend - 16);
    const pitch = 186,
      rowHeight = 172;
    // The rock flecks reach 90 units sideways, and the track reaches 86 vertically.
    // Project a padded half-cell onto both screen axes, including round caps.
    const screenX = w + 94 * cos + 90 * sin;
    const screenY = h + 94 * sin + 90 * cos;
    for (let i = Math.floor(-extentX / pitch); i <= Math.ceil(extentX / pitch); i++) {
      const columnX = i * pitch;
      const shift = place(i)() * rowHeight;
      // Intersect this column's centre line (x cos - y sin, x sin + y cos)
      // with the padded viewport before generating any rock or cabin details.
      const bottom = Math.min((columnX * cos + screenX) / sin, (screenY - columnX * sin) / cos);
      const top = Math.max((columnX * cos - screenX) / sin, (-screenY - columnX * sin) / cos);
      const first = Math.max(Math.floor((-extentY - shift) / rowHeight), Math.ceil((top - shift) / rowHeight));
      const last = Math.min(Math.ceil((extentY - shift) / rowHeight), Math.floor((bottom - shift) / rowHeight));
      for (let row = first; row <= last; row++) {
        const r = place(i, row),
          travel = (r() - 0.5) * 44;
        ctx.save();
        ctx.translate(columnX, row * rowHeight + shift);
        path(wash, '', 0, -38, -86, [38, -86], [68, -36], [64, 38], [38, 86], [-38, 86], [-61, 43], [-70, -29]);
        for (const side of [-1, 1]) {
          const x = side * siding;
          path(
            '',
            color(i),
            3,
            38 * side,
            -86,
            [59 * side, -51],
            [55 * side, -44],
            [76 * side, -28],
            [69 * side, 6],
            [78 * side, 28],
            [55 * side, 53],
            [38 * side, 86],
          );
          for (let k = 0; k < 6; k++) oval((70 + r() * 18) * side, r() * 159 - 79, 2, 3 + r() * 4, ink);
          for (const rail of [-3, 3])
            path(
              '',
              ink,
              1.8,
              rail,
              -86,
              [rail, -68],
              [rail, -45, rail + x, -51, rail + x, -24],
              [rail + x, 24],
              [rail + x, 51, rail, 45, rail, 68],
              [rail, 86],
            );
        }
        oval(0, -74, 7, 7, bg, ink, 2);
        oval(0, -74, 2, 2, ink);
        for (const side of [-1, 1]) {
          const a = cabinSpan,
            tint = color(Math.floor(r() * 9));
          ctx.save();
          ctx.translate(side * siding, side * travel);
          ctx.rotate(-angle);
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
