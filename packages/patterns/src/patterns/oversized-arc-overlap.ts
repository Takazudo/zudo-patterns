import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'quietArea',
    label: 'Quiet Area',
    type: 'select',
    options: [
      { value: 0, label: 'Left' },
      { value: 1, label: 'Right' },
      { value: 2, label: 'Top' },
      { value: 3, label: 'Bottom' },
    ],
    defaultValue: 0,
  },
  { key: 'arcWidth', label: 'Arc Width', type: 'slider', min: 0.08, max: 0.26, step: 0.01, defaultValue: 0.16 },
  { key: 'arcCount', label: 'Arc Count', type: 'slider', min: 2, max: 4, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.6 }),
];

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

interface Arc {
  x: number;
  y: number;
  r: number;
  w: number;
  color: string;
}

function traceBand(ctx: Ctx, { x, y, r, w }: Arc): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.closePath();
  ctx.moveTo(x + r - w, y);
  ctx.arc(x, y, Math.max(0.1, r - w), 0, TAU, true);
  ctx.closePath();
}

// scheme-mode: semantic — bands use shuffled foregrounds, crossings a third one or the background
export const oversizedArcOverlap: PatternGenerator = {
  name: 'oversized-arc-overlap',
  displayName: 'Oversized Arc Overlap',
  description:
    'A few giant curved bands sweep in from one edge and change colour where they cross, leaving the other side empty as a bold minimal background for a title',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = enterVisibleFrame(ctx, options);
    const quietArea = getParam(options, paramDefs, 'quietArea');
    const arcWidth = getParam(options, paramDefs, 'arcWidth');
    const arcCount = Math.round(getParam(options, paramDefs, 'arcCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const random = forkRand(rand);
    const minSide = Math.min(width, height);
    const sideways = quietArea < 2;
    // `depth` runs from the edge where the arcs enter towards the quiet side, `span` along that edge.
    const depth = sideways ? width : height;
    const span = sideways ? height : width;
    const place = (d: number, s: number) => {
      if (quietArea === 0) return { x: width - d, y: s };
      if (quietArea === 1) return { x: d, y: s };
      if (quietArea === 2) return { x: s, y: height - d };
      return { x: s, y: d };
    };

    const count = Math.max(1, Math.min(20, Math.round(arcCount * granularity)));
    const shrink = Math.pow(granularity, 0.6);
    const mirrored = random() < 0.5;
    const deepest = Math.floor(random() * 3);
    const arcs: Arc[] = [];
    for (let i = 0; i < count; i++) {
      const own = createRandom(Math.floor(random() * 4294967296));
      // Each band gets its own radius and its own place along the edge, so they cross instead of nesting.
      const spread = (i + 0.5) / count + (own() - 0.5) * (0.35 / count);
      const s = (mirrored ? 1 - spread : spread) * span * 1.1 - span * 0.05;
      const reach =
        (Math.min(depth * 0.5, minSide * 0.95) * (i % 3 === deepest ? 0.96 : 0.5 + own() * 0.34)) / Math.sqrt(shrink);
      // The centre stays on or behind the edge, so a band enters and leaves there and never closes into a ring.
      const r = Math.max(reach * 1.02, (minSide * (0.4 + own() * 0.24)) / shrink);
      const w = (minSide * arcWidth * (i % 3 === deepest ? 1.12 : 0.78 + own() * 0.3)) / shrink;
      arcs.push({ ...place(reach - r, s), r, w: Math.min(w, r * 0.7), color: fgColors[i % fgColors.length] });
    }

    // One thin arc runs behind the bands.
    const thinArc: Arc = {
      ...place(-minSide * 0.12, (mirrored ? 0.12 : 0.88) * span),
      r: (minSide * (0.62 + random() * 0.1)) / shrink,
      w: (minSide * 0.016) / Math.sqrt(granularity),
      color: fgColors[count % fgColors.length],
    };
    ctx.fillStyle = thinArc.color;
    traceBand(ctx, thinArc);
    ctx.fill();

    arcs.forEach((arc, i) => {
      ctx.fillStyle = arc.color;
      traceBand(ctx, arc);
      ctx.fill();
      for (let j = 0; j < i; j++) {
        const below = arcs[j];
        const others = fgColors.filter((color) => color !== arc.color && color !== below.color);
        const turn = others.length ? (i + j) % others.length : 0;
        const candidates = [...others.slice(turn), ...others.slice(0, turn), bg];
        const readable = candidates.filter((color) => contrastingColor(below.color, [color, bg], 1.5) === color);
        ctx.save();
        traceBand(ctx, below);
        ctx.clip();
        traceBand(ctx, arc);
        ctx.fillStyle = contrastingColor(arc.color, [...readable, bg], 1.5);
        ctx.fill();
        ctx.restore();
      }
    });

    // A few small discs give the big bands something to be big against.
    const discs = Math.max(3, Math.min(24, Math.round(6 * granularity)));
    for (let i = 0; i < discs; i++) {
      const s = ((i + 0.2 + random() * 0.6) / discs) * span;
      const r = (minSide * [0.045, 0.016, 0.028][i % 3]) / shrink;
      const { x, y } = place(depth * (0.04 + random() * 0.3), s);
      const gapToBands = Math.min(
        ...[...arcs, thinArc].map((a) => Math.abs(Math.hypot(a.x - x, a.y - y) - (a.r - a.w / 2)) - a.w / 2),
      );
      if (gapToBands < r * 1.35) continue;
      ctx.fillStyle = fgColors[(count + i + 1) % fgColors.length];
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  },
};
