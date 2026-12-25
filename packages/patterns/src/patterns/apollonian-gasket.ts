import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'minRadius',
    label: 'Min Radius',
    type: 'slider',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
  {
    // Bounding-circle center x jitter as a fraction of canvas width (±this * width/2).
    // rng-scalar: already consumed once per render by rand() at line 76.
    key: 'centerJitterX',
    label: 'Center Jitter X',
    type: 'slider',
    min: 0,
    max: 0.1,
    step: 0.005,
    defaultValue: 0.02,
    advanced: true,
  },
  {
    // Bounding-circle center y jitter as a fraction of canvas height (±this * height/2).
    // rng-scalar: already consumed once per render by rand() at line 77.
    key: 'centerJitterY',
    label: 'Center Jitter Y',
    type: 'slider',
    min: 0,
    max: 0.1,
    step: 0.005,
    defaultValue: 0.02,
    advanced: true,
  },
  {
    // Stroke color depth offset: stroke color = fill color at depth + this offset.
    // hardcoded-const: was always 3; default keeps today's look.
    key: 'colorDepthOffset',
    label: 'Stroke Depth Offset',
    type: 'slider',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
];

// A circle in the gasket: signed curvature k = ±1/r, complex center (cx, cy).
// Inner circles carry positive curvature; the bounding circle carries negative.
interface Circle {
  k: number;
  cx: number;
  cy: number;
  r: number;
  depth: number;
}

/**
 * Apollonian gasket. Seed three mutually-tangent circles inside a bounding
 * circle, then fill each curvilinear gap with the unique tangent circle given
 * by Descartes' Circle Theorem. The "other" tangent circle to a triple is a
 * pure LINEAR combination of the parent quadruple (no per-level √), which keeps
 * the recursion fast and FP-stable. Recursion is bounded by a min radius AND a
 * circle-count cap proportional to canvas area so it terminates and is
 * non-empty at 64×64.
 */
// scheme-mode: semantic — bg backdrop, gasket circles stroked/filled from fg pool by depth
export const apollonianGasket: PatternGenerator = {
  name: 'apollonian-gasket',
  displayName: 'Apollonian Gasket',
  description: 'Circles nestled snugly inside circles, each new ring filling the gaps between its neighbours so the whole space dissolves into smaller and smaller touching bubbles.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colors = shuffleArray(fgColors, rand);
    const colorFor = (depth: number): string => colors[depth % colors.length];

    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    // Granularity replaces zoom: higher → smaller min radius (more circles) and a
    // larger bounding circle (more clipping). Linear in granularity; at the slider
    // bounds this matches the old clamped `1/max(0.2, 1/zoom)` form exactly.
    const granularity = getParam(options, paramDefs, 'granularity');
    const minRadius = Math.max(0.5, getParam(options, paramDefs, 'minRadius') / granularity);
    const colorDepthOffset = Math.round(getParam(options, paramDefs, 'colorDepthOffset'));

    // Cap total circles to canvas area so the sweep stays fast (contract #9).
    const maxCircles = Math.max(64, Math.floor((width * height) / 20));

    // Bounding circle center jitter. randomizeDefaults() consumed one rand() each to pick the
    // amplitude (centerJitterX/Y); these two draws pick the per-render direction (±1 sign).
    const jitterX = (rand() * 2 - 1) * getParam(options, paramDefs, 'centerJitterX');
    const jitterY = (rand() * 2 - 1) * getParam(options, paramDefs, 'centerJitterY');

    // Bounding circle, scaled linearly by granularity (>1 => larger gasket).
    const R = (Math.min(width, height) / 2) * granularity;
    const ox = width / 2 + jitterX * width;
    const oy = height / 2 + jitterY * height;

    const bounding: Circle = { k: -1 / R, cx: ox, cy: oy, r: R, depth: 0 };
    // Two equal circles tangent at the centre, each internally tangent to the
    // bounding circle. (Descartes √ term is then zero for the next step.)
    const a: Circle = { k: 2 / R, cx: ox + R / 2, cy: oy, r: R / 2, depth: 1 };
    const b: Circle = { k: 2 / R, cx: ox - R / 2, cy: oy, r: R / 2, depth: 1 };

    const drawn: Circle[] = [];
    const drawCircle = (c: Circle): void => {
      drawn.push(c);
      ctx.beginPath();
      ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
      if (lineWidth > 0) {
        ctx.fillStyle = colorFor(c.depth);
        ctx.fill();
        ctx.lineWidth = lineWidth;
        ctx.strokeStyle = colorFor(c.depth + colorDepthOffset);
        ctx.stroke();
      } else {
        ctx.fillStyle = colorFor(c.depth);
        ctx.fill();
      }
    };

    drawCircle(a);
    drawCircle(b);

    // Descartes: the conjugate fourth circle tangent to c1,c2,c3 — linear form.
    // k4 = k1+k2+k3 ± 2√(k1k2 + k2k3 + k3k1); the other solution to a known
    // quadruple is k4' = 2(k1+k2+k3) − k4 (and likewise for k*center).
    const conjugate = (
      c1: Circle,
      c2: Circle,
      c3: Circle,
      prev: Circle,
      depth: number,
    ): Circle => {
      const k4 = 2 * (c1.k + c2.k + c3.k) - prev.k;
      const kz4x = 2 * (c1.k * c1.cx + c2.k * c2.cx + c3.k * c3.cx) - prev.k * prev.cx;
      const kz4y = 2 * (c1.k * c1.cy + c2.k * c2.cy + c3.k * c3.cy) - prev.k * prev.cy;
      const cx = kz4x / k4;
      const cy = kz4y / k4;
      return { k: k4, cx, cy, r: Math.abs(1 / k4), depth };
    };

    const recurse = (c1: Circle, c2: Circle, c3: Circle, child: Circle): void => {
      if (drawn.length >= maxCircles) return;
      if (child.r < minRadius) return;
      // Skip degenerate / outward (negative curvature) children.
      if (!Number.isFinite(child.r) || child.k <= 0) return;
      drawCircle(child);
      // Each new circle creates three new gaps with pairs of the parent triple.
      const next1 = conjugate(c1, c2, child, c3, child.depth + 1);
      const next2 = conjugate(c1, c3, child, c2, child.depth + 1);
      const next3 = conjugate(c2, c3, child, c1, child.depth + 1);
      recurse(c1, c2, child, next1);
      recurse(c1, c3, child, next2);
      recurse(c2, c3, child, next3);
    };

    // First gap-fillers of the symmetric triple (bounding, a, b). Here the
    // Descartes √ term vanishes, so both gap circles are known in closed form:
    // curvature 3/R, centred on the vertical axis at ±2R/3 from O. (Tangency
    // check: dist to a's centre = √((R/2)² + (2R/3)²) = 5R/6 = R/3 + R/2.)
    const c0: Circle = { k: 3 / R, cx: ox, cy: oy - (2 * R) / 3, r: R / 3, depth: 2 };
    const c1: Circle = { k: 3 / R, cx: ox, cy: oy + (2 * R) / 3, r: R / 3, depth: 2 };
    recurse(bounding, a, b, c0);
    recurse(bounding, a, b, c1);
  },
};
