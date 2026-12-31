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
    // A bypass takes the signal past one plant. The skipped plant instead drops
    // a line to the next bank. Both ends are calculated from absolute addresses.
    const drift = (row: number) => place(row)() * 60;
    const socket = (i: number, j: number) => -21 + place(i, j, 5)() * 12;
    // Within a block reserve the last position so two bypasses cannot share a start and a skipped plant.
    const bypass = (i: number, j: number) => {
      const block = Math.floor(i / 4);
      return i - 4 * block === Math.floor(place(block, j, 91)() * 3);
    };
    const bankHeight = 122;
    for (let j = Math.floor(-h / bankHeight) - 1; j <= Math.ceil(h / bankHeight); j++) {
      const shift = drift(j);
      for (let i = Math.floor((-w - shift) / widthOfBank) - 2; i <= Math.ceil((w - shift) / widthOfBank) + 1; i++) {
        const r = place(i, j),
          tint = color(Math.floor(r() * 9)),
          root = 39;
        ctx.save();
        ctx.translate(i * widthOfBank + shift, j * bankHeight);
        const from = socket(i, j),
          skipped = bypass(i - 1, j),
          long = bypass(i, j);
        const left = stemLean + jackSpacing;
        if (skipped) {
          const target = i + (place(i, j, 81)() < 0.5 ? 1 : 0);
          const direction = target === i ? 1 : -1;
          const peer = (target - i) * widthOfBank + drift(j + 1) - shift + stemLean + direction * jackSpacing;
          const end = bankHeight + socket(target, j + 1) - 3;
          const elbow = Math.max(left + 14, 52);
          path(
            '',
            ink,
            2.4,
            left,
            from - 3,
            [elbow, from - 3],
            [elbow, 45],
            [elbow + 10, 55],
            [peer + direction * 14, 55],
            [peer + direction * 14, end],
            [peer, end],
          );
          for (const y of [5, 19, 33]) oval(elbow, y, 4, 4, bg, ink);
        } else {
          const hop = long ? 2 : 1;
          const right = widthOfBank * hop + stemLean - jackSpacing,
            to = socket(i + hop, j);
          const bend = long ? -53 : (from + to) / 2 - 12;
          path(
            '',
            ink,
            2.2,
            left,
            from - 3,
            [left + 11, from - 3],
            [left + 21, bend],
            [right - 21, bend],
            [right - 11, to - 3],
            [right, to - 3],
          );
          for (let n = -1; n <= 1; n++) oval((left + right) / 2 + n * 10, bend, 4, 4, bg, ink);
        }
        const branches = skipped ? [-1, 1] : long ? [-1, 1, -0.43, 0.43] : [-1, 1, 0];
        for (const k of branches) {
          const inner = Math.abs(k) < 1;
          const x = stemLean + k * jackSpacing,
            y = from - (inner ? 18 : 0);
          const hue = inner ? tint : color(i + j + k);
          const bendX = x + (r() - 0.5) * 12;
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
          oval(x, y - 3, inner ? 5.5 : 8, 5, hue, ink);
          oval(x, y - 3, 4, 2, bg);
          if (inner) {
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
