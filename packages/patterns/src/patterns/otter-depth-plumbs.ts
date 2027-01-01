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
  { type: 'slider', key: 'bedSlope', label: 'Bed Slope', min: 4, max: 24, step: 1, defaultValue: 15 },
  { type: 'slider', key: 'floatGap', label: 'Float Gap', min: 78, max: 126, step: 2, defaultValue: 100 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const otterDepthPlumbs: PatternGenerator = {
  name: 'otter-depth-plumbs',
  displayName: 'Otter Depth Plumbs',
  description:
    'Diving otters tow sounding lines from bright floats to lead weights on a staircase of submerged shelves.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bedSlope = getParam(options, paramDefs, 'bedSlope');
    const floatGap = getParam(options, paramDefs, 'floatGap');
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

    // Soundings share a datum but the bottom changes level between stations.
    for (let row = Math.floor(-h / 100); row <= Math.ceil(h / 100); row++) {
      const y = row * 100;
      const shift = (place(row)() - 0.5) * floatGap;
      const depth = (col: number) => 22 + bedSlope * (place(row, col, 1)() - 0.3);
      for (let col = Math.floor((-w - shift) / floatGap); col <= Math.ceil((w - shift) / floatGap); col++) {
        const r = place(row, col),
          x = col * floatGap + shift;
        const left = -floatGap / 2,
          right = -left,
          d = depth(col),
          turn = r() < 0.5 ? -1 : 1;
        const buoy = turn * (22 + r() * 9),
          accent = color(Math.floor(r() * 9));
        ctx.save();
        ctx.translate(x, y);
        path(wash, '', 0, left, -36, [right + 0.2, -36], [right + 0.2, d], [left, d]);
        path(accent, ink, 1.2, left, d, [right, d], [right, 43], [left, 43]);
        path('', ink, 1.4, left, depth(col - 1), [left, d], [right, d]);
        for (let k = 0; k < 3; k++) path('', bg, 1.3, left + 6 + k * 7, d + 3, [left + 2 + k * 7, d + 6]);
        path('', ink, 1.7, left, -36, [left / 2, -42, 0, -36], [right / 2, -30, right, -36]);
        path('', ink, 1.3, buoy, -46, [buoy, d]);
        oval(buoy, -36, 7, 5, accent, ink);
        path('', bg, 1.8, buoy - 4, -36, [buoy + 4, -36]);
        path(ink, '', 0, buoy, d - 8, [buoy + 4, d], [buoy - 4, d]);
        for (let j = -25; j < d - 7; j += 10) path('', ink, 1, buoy - 3, j, [buoy, j]);
        for (let j = 0; j < 4; j++) oval((r() - 0.5) * floatGap, -29 + r() * 36, 1 + r() * 2, 1.6, '', bg, 1);
        ctx.scale(turn, 1);
        ctx.translate(Math.abs(buoy) - 31, d - 26);
        ctx.rotate(0.24 * (r() - 0.5));
        // A long tapering tail returns above the hind flippers.
        path(
          ink,
          '',
          0,
          17,
          2,
          [8, -22, -11, -3, -30, -24],
          [-34, -28, -36, -24, -31, -18],
          [-17, 3, -1, -6, 0, 10],
          [9, 22, 23, 13],
        );
        oval(-10, -8, 10, 3.8, ink, '', 0, -0.85);
        oval(13, 10, 13, 8, bg);
        oval(23, 15, 8, 3, ink, bg, 1, -0.38);
        oval(5, -3, 4, 4, ink);
        oval(22, -3, 4, 4, ink);
        oval(14, 5, 14, 12, ink);
        oval(15, 10, 10, 6, bg);
        for (const side of [-1, 1]) {
          oval(15 + side * 6, 4, 1.5, 1.8, bg);
          for (let j = 0; j < 2; j++) path('', ink, 1, 15 + side * 6, 10 + j * 2, [15 + side * 16, 8 + j * 5]);
        }
        oval(15, 8, 3, 2, ink);
        path('', ink, 1, 15, 9, [15, 12], [18, 13]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
