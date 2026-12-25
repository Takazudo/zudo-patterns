import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, lighten, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'craneSize', label: 'Crane Size', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foldContrast', label: 'Fold Contrast', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'scatter', label: 'Scatter', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.8 }),
];

/** One flat facet: how light it is (-1 to 1), then x, y pairs inside a circle of radius 1. */
type Facet = readonly [shade: number, ...points: number[]];

/** The familiar standing view: beak on the right, tail on the left, wings raised. */
const SIDE: readonly Facet[] = [
  [-0.75, -0.1, 0.12, 0.32, 0.12, 0.5, -0.74],
  [0.35, -1.08, -0.3, -0.3, 0.04, -0.22, 0.24],
  [-0.5, -1.08, -0.3, -0.22, 0.24, -0.1, 0.46],
  [0.35, 0.8, -0.64, 0.88, -0.56, 0.24, 0.24, 0.26, 0],
  [-0.5, 0.88, -0.56, 0.96, -0.48, 0.12, 0.46, 0.24, 0.24],
  [-0.1, 0.8, -0.64, 1.2, -0.3, 0.92, -0.45],
  [-0.2, -0.36, 0.08, 0, 0.1, 0, 0.58, -0.16, 0.44],
  [-0.65, 0.36, 0.08, 0, 0.1, 0, 0.58, 0.16, 0.44],
  [0.7, -0.38, 0.1, -0.02, 0.36, -0.44, -0.94],
  [0.1, 0.36, 0.1, -0.02, 0.36, -0.44, -0.94],
];

/** Seen from above in flight: neck up, wings out to both sides. */
const ABOVE: readonly Facet[] = [
  [0.3, 0, 1.05, -0.12, 0.2, 0, 0.25],
  [-0.5, 0, 1.05, 0.12, 0.2, 0, 0.25],
  [0.7, -1.1, -0.3, -0.05, -0.34, -0.12, 0.02],
  [-0.1, -1.1, -0.3, -0.12, 0.02, -0.05, 0.5],
  [0.2, 1.1, -0.3, 0.05, -0.34, 0.12, 0.02],
  [-0.65, 1.1, -0.3, 0.12, 0.02, 0.05, 0.5],
  [0.3, -0.06, -0.98, 0, -0.98, 0, -0.2, -0.12, -0.24],
  [-0.5, 0.06, -0.98, 0, -0.98, 0, -0.2, 0.12, -0.24],
  [0.05, -0.07, -1, 0.34, -0.8, 0.05, -0.84],
  [0.55, 0, -0.42, -0.16, 0.04, 0, 0.52],
  [-0.35, 0, -0.42, 0.16, 0.04, 0, 0.52],
];

/** Coming towards us: wings in a wide V, neck in front. */
const FRONT: readonly Facet[] = [
  [-0.7, -0.5, -0.62, -0.2, 0.1, 0.06, 0.1],
  [0.7, -1.08, -0.36, 0, -0.06, -0.3, 0.14],
  [-0.05, -1.08, -0.36, -0.3, 0.14, 0, 0.5],
  [0.25, 1.06, -0.46, 0, -0.06, 0.3, 0.14],
  [-0.6, 1.06, -0.46, 0.3, 0.14, 0, 0.5],
  [0.45, -0.22, 0.16, 0, -0.04, 0, 0.74],
  [-0.4, 0.22, 0.16, 0, -0.04, 0, 0.74],
  [0.6, 0.18, -0.92, 0.27, -0.9, 0.03, 0.3, -0.1, 0.18],
  [-0.25, 0.27, -0.9, 0.35, -0.87, 0.15, 0.18, 0.03, 0.3],
  [0.1, 0.17, -0.94, 0.66, -0.66, 0.33, -0.76],
];

/** A sheet of paper with its fold lines, one corner turned over. */
const SHEET: readonly Facet[] = [
  [0.45, -0.72, -0.72, 0.36, -0.72, 0, 0],
  [-0.15, -0.72, -0.72, 0, 0, -0.72, 0.72],
  [0.15, -0.72, 0.72, 0, 0, 0.72, 0.72],
  [-0.35, 0.72, 0.72, 0, 0, 0.72, -0.36],
  [0.1, 0.36, -0.72, 0.72, -0.36, 0, 0],
  [0.85, 0.36, -0.72, 0.72, -0.36, 0.36, -0.36],
];

/** A blank half-folded triangle. */
const TRIANGLE: readonly Facet[] = [
  [0.5, -0.9, 0.4, 0, -0.5, 0, 0.4],
  [-0.35, 0.9, 0.4, 0, -0.5, 0, 0.4],
];

const CRANES = [SIDE, SIDE, ABOVE, FRONT];

function drawFolded(ctx: CanvasRenderingContext2D, facets: readonly Facet[], color: string, contrast: number, crease: string) {
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.02;
  ctx.strokeStyle = crease;
  for (const [shade, ...points] of facets) {
    const depth = shade * contrast;
    ctx.fillStyle = depth > 0 ? lighten(color, depth * 0.6) : darken(color, 1 + depth * 0.65);
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) {
      if (i) ctx.lineTo(points[i], points[i + 1]);
      else ctx.moveTo(points[i], points[i + 1]);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

// scheme-mode: semantic — each crane is one foreground colour in light and dark facets, creases in bg
export const origamiCraneToss: PatternGenerator = {
  name: 'origami-crane-toss',
  displayName: 'Origami Crane Toss',
  description:
    'Folded paper cranes (orizuru) seen from the side, from above and head-on, with flat shaded facets and crease lines, tossed with creased origami sheets',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const craneSize = getParam(options, paramDefs, 'craneSize');
    const foldContrast = getParam(options, paramDefs, 'foldContrast');
    const scatter = getParam(options, paramDefs, 'scatter');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.008,
      tiers: [
        { radius: 0.2 * craneSize, jitter: 0.14 },
        { radius: 0.105 * craneSize, jitter: 0.18, fill: 0.9 },
        { radius: 0.04 * craneSize, jitter: 0.25, fill: 0.5 },
      ],
    });

    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const color = fgColors[Math.floor(random() * fgColors.length)];
      const view = random();
      const mirror = random() < 0.5 ? -1 : 1;
      const turn = rotation - Math.PI;
      ctx.save();
      ctx.translate(x, y);
      if (tier === 2) {
        ctx.rotate(rotation);
        ctx.scale(r, r);
        drawFolded(ctx, view < 0.5 ? SHEET : TRIANGLE, color, foldContrast, bg);
      } else {
        const crane = CRANES[Math.floor(view * CRANES.length)];
        // At full scatter a crane may point anywhere, at zero they all sit level.
        ctx.rotate(turn * scatter * (crane === ABOVE ? 0.9 : 0.42));
        ctx.scale(r * mirror * 1.04, r * 1.04);
        ctx.translate(0, crane === ABOVE ? 0 : 0.2);
        drawFolded(ctx, crane, color, foldContrast, bg);
      }
      ctx.restore();
    }
  },
};
