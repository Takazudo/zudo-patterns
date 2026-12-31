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
  { type: 'slider', key: 'jackSpacing', label: 'Jack Spacing', min: 14, max: 27, step: 1, defaultValue: 21 },
  { type: 'slider', key: 'stemLean', label: 'Stem Lean', min: -17, max: 17, step: 1, defaultValue: 6 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const eelgrassSwitchboards: PatternGenerator = {
  name: 'eelgrass-switchboards',
  displayName: 'Eelgrass Switchboards',
  description:
    'Eelgrass blades branch into suction cups wired through their veins, trading calls across strings of bubble jacks.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jackSpacing = getParam(options, paramDefs, 'jackSpacing');
    const stemLean = getParam(options, paramDefs, 'stemLean');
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

    const widthOfBank = 116;
    for (let j = Math.floor(-h / 102) - 1; j <= Math.ceil(h / 102); j++) {
      const shift = place(j)() * 100;
      const socket = (i: number) => -27 + place(i, j, 5)() * 17;
      for (let i = Math.floor((-w - shift) / widthOfBank) - 1; i <= Math.ceil((w - shift) / widthOfBank); i++) {
        const r = place(i, j),
          tint = color(Math.floor(r() * 9)),
          root = 39;
        ctx.save();
        ctx.translate(i * widthOfBank + shift, j * 102);
        // Endpoints depend only on each plant address, even for the neighbour outside the viewport.
        const left = stemLean + jackSpacing,
          right = widthOfBank + stemLean - jackSpacing;
        const from = socket(i),
          to = socket(i + 1);
        const bend = (from + to) / 2 - 14;
        path(
          '',
          ink,
          2,
          left,
          from,
          [left + 11, from],
          [left + 19, bend],
          [right - 19, bend],
          [right - 11, to],
          [right, to],
        );
        for (let n = 0; n < 3; n++) oval((left + right) / 2 + (n - 1) * 10, bend, 4, 4, bg, ink);
        for (const k of [-1, 1, 0]) {
          const x = stemLean + k * jackSpacing,
            y = from - (k === 0 ? 18 : 0);
          const hue = k === 0 ? tint : color(i + j + k);
          const bendX = x + (r() - 0.5) * 24;
          path(
            hue,
            ink,
            1.6,
            -3,
            root,
            [-22 + k * 16, 19, bendX - 8, 4, x - 3, y],
            [x + 3, y],
            [bendX + 11, 8, 17 + k * 13, 26, 4, root],
          );
          path('', bg, 2, 0, root, [k * 14, 23, bendX, 7, x, y]);
          path(ink, '', 0, x - 4, y + 5, [x - 6, y - 3], [x + 6, y - 3], [x + 4, y + 5]);
          oval(x, y - 3, 8, 5, hue, ink);
          oval(x, y - 3, 4, 2, bg);
          if (!k) {
            oval(x, y - 11, 5, 5, bg, ink);
            oval(x + 1, y - 12, 1.8, 1.8, tint);
          }
        }
        oval(0, root, 13, 6, ink);
        oval(0, root, 6, 3, bg);
        for (const side of [-1, 1]) {
          path('', tint, 2, 0, root, [24 * side, root], [33 * side, root - 10], [43 * side, root - 10]);
          oval(43 * side, root - 10, 4, 4, bg, ink);
          for (let n = 0; n < 3; n++) oval(side * (32 + r() * 22), r() * 20, 1.5, 1.5, tint);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
