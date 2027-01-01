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
  { type: 'slider', key: 'wingSweep', label: 'Wing Sweep', min: 3, max: 34, step: 1, defaultValue: 17 },
  { type: 'slider', key: 'seamCount', label: 'Seam Count', min: 2, max: 7, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const mantaSailLoft: PatternGenerator = {
  name: 'manta-sail-loft',
  displayName: 'Manta Sail Loft',
  description:
    'Broad mantas stitch curved canvas gores in a sail loft, passing one wing over a thread and the other beneath its loop.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wingSweep = getParam(options, paramDefs, 'wingSweep');
    const seamCount = getParam(options, paramDefs, 'seamCount');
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

    const pitch = 115;
    for (let col = Math.floor(-w / pitch); col <= Math.ceil(w / pitch); col++) {
      const mast = col * pitch,
        drop = place(col)() * 65;
      path('', ink, 2, mast - 55, -h, [mast - 55, h]);
      for (let j = Math.floor((-h - drop) / 109); j <= Math.ceil((h - drop) / 109); j++) {
        const r = place(col, j),
          cloth = color(Math.floor(r() * 10)),
          hem = color(j + col);
        ctx.save();
        ctx.translate(mast, drop + j * 109);
        if (r() < 0.5) ctx.scale(-1, 1);
        path('', ink, 1.6, -55, -51, [0, -44, 55, -51]);
        path(wash, ink, 1.6, -46, -49, [4, -32, 47, 39], [-5, 51, -46, 29], [-34, 5, -46, -49]);
        path(cloth, '', 0, -42, -43, [-1, -26, 42, 36], [5, 27, -42, -43]);
        for (let k = 1; k <= seamCount; k++) {
          const u = k / (seamCount + 1);
          path('', hem, 1.9, -44, -46 + 74 * u, [6, -29 + 78 * u, 45, 39]);
        }
        for (const x of [-46, 0, 46]) oval(x, x === 0 ? -47 : -49, 3.4, 3.4, bg, ink);
        ctx.translate(0, r() * 14 - 9);
        ctx.rotate(r() * 0.56 - 0.28);
        // Tail, thread behind the port wing, then the needle at the opposite tip.
        path('', ink, 2, 0, 9, [-3, 44, 32, 21, 27, 45]);
        const tip = wingSweep - 22;
        // Both ends of the slack loop travel with the wing tips.
        const span = 47;
        path('', ink, 2.2, -span, tip, [-57, tip - 33, 20, -41, span, tip]);
        path(
          ink,
          bg,
          1.6,
          -span,
          tip,
          [-30, tip - 1, -18, -15, -10, -15],
          [-11, -26, -6, -29, -5, -17],
          [5, -17],
          [6, -29, 11, -26, 10, -15],
          [18, -15, 30, tip - 1, span, tip],
          [22, tip + 7, 19, 20, 0, 20],
          [-19, 20, -22, tip + 7, -span, tip],
        );
        for (const sign of [-1, 1]) {
          oval(sign * 8, -10, 1.8, 1.8, bg);
          path(cloth, '', 0, sign * 11, -5, [sign * 20, -10, sign * 34, tip], [sign * 18, tip + 5, sign * 11, 11]);
          for (let k = 0; k < 3; k++) oval(sign * (4 + k * 2), k * 4, 1.25, 1.25, bg);
        }
        // Bring the thread to the front through the starboard eye.
        const stitch: Segment[] = [
          [38, 30, span, tip],
          [span - 6, tip - 14],
        ];
        path('', bg, 4.5, 11, 24, ...stitch);
        path('', ink, 2, 11, 24, ...stitch);
        for (const x of [-span, span]) oval(x, tip, 2.7, 2.7, bg, ink, 1.7);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
