import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, traceClosedPath } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point, Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dabLength', label: 'Dab Length', min: 0.5, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spread', label: 'Leaf Spread', min: 0.2, max: 1.4, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'layering', label: 'Layering', min: 1, max: 3, step: 1, defaultValue: 2 },
  granularityParam({ min: 0.8 }),
];

/**
 * One press of a round brush: a thin start where the tip touches, a full belly
 * where it is pushed down. `inset` shrinks it for the paint inside the edge.
 */
function dabPoints(x: number, y: number, length: number, fat: number, angle: number, bend: number, wobble: readonly number[], inset: number): Point[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const profile = [
    [0, 0.05],
    [0.22, 0.42],
    [0.5, 0.92],
    [0.76, 1],
    [0.94, 0.62],
  ];
  const at = (along: number, aside: number) => {
    const side = aside + bend * length * along * along;
    const run = inset * 0.7 + along * (length - inset * 1.7);
    return { x: x + cos * run - sin * side, y: y + sin * run + cos * side };
  };
  const side = (way: number, shift: number) =>
    profile.map(([along, half], i) => at(along, way * Math.max(0.2, half * fat * (0.82 + wobble[i + shift] * 0.36) - inset)));
  return [...side(-1, 0), at(1, 0), ...side(1, 5).reverse()];
}

interface Dab {
  x: number;
  y: number;
  length: number;
  angle: number;
  color: string;
}

function paintDab(ctx: CanvasRenderingContext2D, rand: Rand, dab: Dab, bg: string): void {
  const { x, y, length, angle, color } = dab;
  const wobble = Array.from({ length: 10 }, () => rand());
  const fat = length * (0.19 + rand() * 0.05);
  const bend = (rand() - 0.5) * 0.24;
  const rim = Math.max(0.6, length * 0.032);
  // Pigment is carried to the edge as the dab dries; the pooled rim dries pale and chalky.
  ctx.fillStyle = lerpColor(color, bg, 0.5);
  ctx.beginPath();
  traceClosedPath(ctx, dabPoints(x, y, length, fat, angle, bend, wobble, 0));
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, dabPoints(x, y, length, fat, angle, bend, wobble, rim));
  ctx.fill();
  // A thinner patch in the belly, where the brush lifted paint away.
  ctx.fillStyle = lerpColor(color, bg, 0.17);
  ctx.beginPath();
  const inner = length * 0.52;
  traceClosedPath(
    ctx,
    dabPoints(x + Math.cos(angle) * length * 0.36, y + Math.sin(angle) * length * 0.36, inner, fat * 0.5, angle + bend * 0.7, bend, wobble, 0),
  );
  ctx.fill();
  // Hairs of the brush left their mark where it touched down.
  ctx.strokeStyle = lerpColor(color, bg, 0.5);
  ctx.lineWidth = rim * 0.55;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const way of [-0.3, 0.1, 0.45]) {
    const from = 0.24 + rand() * 0.1;
    const to = from + 0.12 + rand() * 0.22;
    for (const t of [from, to]) {
      const aside = way * fat * t * 1.3 + bend * length * t * t;
      const px = x + Math.cos(angle) * length * t - Math.sin(angle) * aside;
      const py = y + Math.sin(angle) * length * t + Math.cos(angle) * aside;
      if (t === from) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
  }
  ctx.stroke();
}

function paintSpray(
  ctx: CanvasRenderingContext2D,
  rand: Rand,
  spray: { x: number; y: number; r: number; angle: number; leaf: string; under: string; stem: string },
  controls: { dabLength: number; spread: number; layering: number; bg: string },
): void {
  const { x, y, r, angle, leaf, under, stem } = spray;
  const { dabLength, spread, layering, bg } = controls;
  const arch = (rand() < 0.5 ? -1 : 1) * (0.15 + rand() * 0.3);
  const pairs = 5 + Math.floor(rand() * 2);
  const at = (t: number) => {
    const along = (t * 1.75 - 1) * r;
    const aside = arch * r * (4 * t * (1 - t) - 0.5);
    return { x: x + Math.cos(angle) * along - Math.sin(angle) * aside, y: y + Math.sin(angle) * along + Math.cos(angle) * aside };
  };
  const heading = (t: number) => {
    const a = at(t - 0.02);
    const b = at(t + 0.02);
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  for (let layer = 2; layer >= 0; layer--) {
    const own = forkRand(rand);
    if (layer >= layering) continue;
    const color = layer === 0 ? leaf : layer === 1 ? under : lerpColor(under, bg, 0.45);
    if (layer === 0) {
      ctx.strokeStyle = stem;
      ctx.lineCap = 'round';
      ctx.lineWidth = r * 0.035;
      ctx.beginPath();
      for (let i = 0; i <= 16; i++) {
        const p = at(i / 16);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    for (let i = 0; i < pairs; i++) {
      const t = 0.16 + (i / pairs) * 0.8 + (layer === 1 ? 0.06 : layer === 2 ? -0.05 : 0);
      const size = r * 0.62 * dabLength * (1 - 0.4 * t) * (layer === 0 ? 1 : 1.12);
      for (const way of [-1, 1]) {
        const p = at(Math.min(1, t + (way > 0 ? 0.05 : 0)));
        const open = spread * (1.05 - 0.4 * t) * (0.85 + own() * 0.3) * (layer === 0 ? 1 : 1.35);
        paintDab(ctx, own, { ...p, length: size * (0.85 + own() * 0.3), angle: heading(t) + way * open, color }, bg);
      }
    }
    const tip = at(0.97);
    paintDab(ctx, own, { ...tip, length: r * 0.42 * dabLength, angle: heading(0.97) + (own() - 0.5) * 0.3, color }, bg);
  }
}

// scheme-mode: semantic — bg + all fgColors from palette, with tints towards bg
export const gouacheDabFoliage: PatternGenerator = {
  name: 'gouache-dab-foliage',
  displayName: 'Gouache Dab Foliage',
  description:
    'Painted leaf sprays built from single presses of a round brush: overlapping opaque gouache dabs with a pale edge where the paint pooled, on thin arching stems.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const dabLength = getParam(options, paramDefs, 'dabLength');
    const spread = getParam(options, paramDefs, 'spread');
    const layering = getParam(options, paramDefs, 'layering');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const visible = fgColors.filter((color) => contrastRatio(bg, color) >= 1.6);
    const colors = visible.length > 0 ? visible : [contrastingColor(bg, fgColors)];
    const controls = { dabLength, spread, layering, bg };

    // One big spray always covers the middle, so no zoom level shows bare paper.
    const unit = Math.min(width, height) / granularity;
    const first = forkRand(rand);
    const firstR = unit * 0.38;
    const lean = first() * TAU;
    const firstX = width / 2 + (first() - 0.5) * firstR * 0.2;
    const firstY = height / 2 + (first() - 0.5) * firstR * 0.2;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0,
      accept: (x, y, r) => Math.hypot(x - firstX, y - firstY) > r + firstR * 0.95,
      tiers: [
        { radius: 0.33, jitter: 0.12, fill: 1 },
        { radius: 0.16, jitter: 0.2, fill: 1 },
        { radius: 0.055, jitter: 0.35, fill: 0.35 },
      ],
    });
    items.unshift({ x: firstX, y: firstY, r: firstR, rotation: lean, tier: 0, rand: first });
    for (const { x, y, r, tier, rotation, rand: own } of items) {
      const pick = Math.floor(own() * colors.length);
      const leaf = colors[pick];
      const other = colors[(pick + 1 + Math.floor(own() * Math.max(1, colors.length - 1))) % colors.length];
      if (tier === 2) {
        // A stray leaf or two that never joined a spray.
        const count = own() < 0.5 ? 1 : 2;
        for (let i = 0; i < count; i++) {
          paintDab(ctx, own, { x, y, length: r * (1.2 + own() * 0.5), angle: rotation + i * (0.9 + own() * 0.6), color: leaf }, bg);
        }
        continue;
      }
      const under = colors.length > 1 ? other : lerpColor(leaf, bg, 0.4);
      paintSpray(ctx, own, { x, y, r: r * 1.04, angle: rotation, leaf, under, stem: contrastingColor(bg, [other, leaf]) }, controls);
    }
  },
};
