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
  { type: 'slider', key: 'leafCurl', label: 'Leaf Curl', min: 6, max: 25, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'broodSize', label: 'Brood Size', min: 2, max: 6, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.8 }),
];
// scheme-mode: semantic
export const seagrassCribs: PatternGenerator = {
  name: 'seagrass-cribs',
  displayName: 'Seagrass Cribs',
  description:
    'Sleeping fry curl up inside deep pockets of seagrass where three plaited leaves separate and fold back into a stem.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafCurl = getParam(options, paramDefs, 'leafCurl');
    const broodSize = getParam(options, paramDefs, 'broodSize');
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

    // Leave a thumbnail-sized gap between tails and the braided foliage.
    ctx.scale(1.33, 1.33);
    // A twisted stem opens out into two broad cradle leaves and a narrow front lip.
    for (let col = Math.floor(-w / (99 * 1.33)); col <= Math.ceil(w / (99 * 1.33)); col++) {
      const phase = place(col)() * 97;
      for (let j = Math.floor((-h / 1.33 - phase) / 97); j <= Math.ceil((h / 1.33 - phase) / 97); j++) {
        const r = place(col, j),
          hue = Math.floor(r() * 9),
          lean = r() * 0.32 - 0.16;
        ctx.save();
        ctx.translate(99 * col, phase + 97 * j);
        for (let strand = 0; strand < 3; strand++) {
          const x = strand * 7 - 7;
          const weave: Segment[] = [
            [-x * 2, 45, x * 2, 36, -x, 32],
            [0, 20],
          ];
          path('', ink, 7, x, 54, ...weave);
          path('', strand === 1 ? bg : color(hue + strand), 4, x, 54, ...weave);
        }
        ctx.rotate(lean);
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.scale(side, 1);
          path(color(hue + side), ink, 1.6, 0, 35, [51, 16, 27, -26, 41, -26 - leafCurl], [17, -21, 44, 12, 0, 17]);
          path('', bg, 1.4, 2, 28, [33, 14, 32, -1, 33, -17]);
          path(wash, ink, 1.3, 3, 27, [14, 18, 57, 18, 44, -8], [33, 8, 18, -2, 3, 27]);
          ctx.restore();
        }
        // Stagger a school in profile. A dark forked tail and an unbroken back
        // keep each fry legible even when the leaf and body share one hue.
        const rows = Math.ceil(broodSize / 2),
          heading = r() < 0.5 ? 1 : -1;
        for (let f = 0; f < broodSize; f++) {
          const row = Math.floor(f / 2),
            alone = f === broodSize - 1 && f % 2 === 0;
          const x = alone ? 0 : f % 2 === 0 ? -16 : 16;
          ctx.save();
          ctx.translate(x, 10 - row * 16 + r() * 1.5);
          ctx.scale(heading * (row % 2 ? -1 : 1), rows === 3 ? 0.89 : 1);
          ctx.rotate((r() - 0.5) * 0.25);
          path(ink, bg, 1.5, -15, -7, [-6, -2], [1, -10, 12, -7, 15, 0], [10, 8, 1, 9, -6, 2], [-15, 7], [-13, 0]);
          path('', bg, 1.8, 6, -1, [8, 2, 11, -1]);
          path(color(hue + f), '', 0, -4, 0, [3, -3], [0, 4]);
          ctx.restore();
        }
        path(color(hue + 2), ink, 1.5, -27, 11, [-13, 26, 15, 17, 27, 10], [14, 35, -9, 39, -27, 11]);
        for (let b = 0; b < 3; b++) oval(r() * 41 - 21, -33 - r() * 8, 2, 2, bg, color(hue));
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
