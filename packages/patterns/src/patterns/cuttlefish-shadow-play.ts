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
  { type: 'slider', key: 'coneAngle', label: 'Cone Angle', min: 23, max: 44, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'armCurl', label: 'Arm Curl', min: 4, max: 16, step: 1, defaultValue: 11 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const cuttlefishShadowPlay: PatternGenerator = {
  name: 'cuttlefish-shadow-play',
  displayName: 'Cuttlefish Shadow Play',
  description:
    'Cuttlefish in triangular footlights cast much larger animal profiles on a seawall, with a second offset rim of light.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coneAngle = getParam(options, paramDefs, 'coneAngle');
    const armCurl = getParam(options, paramDefs, 'armCurl');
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

    function shadow(coat: string, rabbit: boolean) {
      // Exaggerated ears grow out of the silhouette of the lifted arms.
      path(coat, '', 0, -16, 19, [-26, -4, -14, -15, 0, -14], [14, -18, 21, -6, 16, 3], [25, 8], [18, 12], [16, 22]);
      if (rabbit) {
        oval(1, -19, 5, 16, coat, '', 0, 0.22);
        oval(-10, -17, 5, 17, coat, '', 0, -0.45);
      } else {
        path(coat, '', 0, -15, 0, [-20, -23], [-4, -13], [11, -26], [14, 0]);
      }
    }
    for (let j = Math.floor(-h / 98); j <= Math.ceil(h / 98); j++) {
      const slide = place(j)() * 142;
      for (let i = Math.floor((-w - slide) / 142); i <= Math.ceil((w - slide) / 142); i++) {
        const r = place(i, j),
          rabbit = r() < 0.5,
          light = color(Math.floor(r() * 11));
        ctx.save();
        ctx.translate(i * 142 + slide, j * 98);
        if (r() < 0.5) ctx.scale(-1, 1);
        path(wash, '', 0, 7, -42, [60, -45], [64, 41], [7, 42]);
        path('', ink, 1.4, 6, -44, [61, -46], [64, 42], [10, 43]);
        path(light, '', 0, -65, 13, [60, -coneAngle], [60, coneAngle]);
        ctx.save();
        ctx.translate(32, r() * 7 - 1);
        ctx.scale(coneAngle / 38, coneAngle / 38);
        ctx.translate(5, -2);
        shadow(bg, rabbit);
        ctx.translate(-5, 2);
        shadow(ink, rabbit);
        oval(9, -2, 2, 2, light);
        ctx.restore();
        // Scalloped fins, striped mantle and a W-shaped pupil.
        ctx.translate(-25, r() * 11 - 5);
        ctx.rotate(r() * 0.5 - 0.25);
        path(
          ink,
          bg,
          1.4,
          -21,
          5,
          [-35, -4, -24, -10, -26, -16],
          [-27, -26, -12, -24, -8, -32],
          [0, -40, 5, -25, 11, -23],
          [26, -22, 14, -5, 16, 3],
        );
        oval(-5, -9, 16, 22, light, ink);
        for (let k = 0; k < 4; k++) path('', bg, 2, -15, -20 + k * 5, [-7, -14 + k * 5, 4, -20 + k * 5]);
        for (let k = 0; k < 4; k++) {
          const x = -15 + k * 7;
          const leg: Segment[] = [[x - 4, 22, x + armCurl, 36, x + armCurl + 4, 28 - k * 3]];
          path('', ink, 5, x, 5, ...leg);
          path('', bg, 1.7, x, 6, ...leg);
        }
        oval(2, 4, 15, 11, light, ink);
        oval(8, 3, 8, 7, bg, ink);
        path('', ink, 1.9, 3, 1, [5, 5], [8, 2], [10, 5], [13, 1]);
        for (let k = 0; k < 3; k++) oval(-27 + k * 5, 23 + k * 4, 1.8, 1.8, '', ink);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
