import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Rand, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bloomSize', label: 'Bloom Size', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leafRatio', label: 'Leaf Ratio', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'petalMix', label: 'Petal Mix', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;

/** The palette's leafiest colour: closest to green, dull colours last. */
function leafiest(colors: readonly string[]): string {
  const score = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    return Math.abs(h - 125) + (s < 15 ? 120 : 0);
  };
  return colors.reduce((best, color) => (score(color) < score(best) ? color : best));
}

/** One petal pointing along +x, from the flower's middle out to `length`. */
function petal(ctx: CanvasRenderingContext2D, shape: number, length: number, width: number) {
  ctx.moveTo(0, 0);
  if (shape === 0) {
    // Round
    ctx.bezierCurveTo(length * 0.3, -width * 1.15, length * 1.02, -width * 1.2, length, 0);
    ctx.bezierCurveTo(length * 1.02, width * 1.2, length * 0.3, width * 1.15, 0, 0);
  } else if (shape === 1) {
    // Notched
    ctx.bezierCurveTo(length * 0.35, -width * 1.2, length * 0.95, -width * 1.25, length * 1.02, -width * 0.38);
    ctx.lineTo(length * 0.84, 0);
    ctx.lineTo(length * 1.02, width * 0.38);
    ctx.bezierCurveTo(length * 0.95, width * 1.25, length * 0.35, width * 1.2, 0, 0);
  } else {
    // Pointed
    ctx.bezierCurveTo(length * 0.3, -width * 1.1, length * 0.7, -width * 0.9, length, 0);
    ctx.bezierCurveTo(length * 0.7, width * 0.9, length * 0.3, width * 1.1, 0, 0);
  }
  ctx.closePath();
}

const FLOWERS = [
  { petals: 5, shape: 0, width: 0.6, center: 0.24, inner: false },
  { petals: 5, shape: 1, width: 0.62, center: 0.17, inner: false },
  { petals: 6, shape: 2, width: 0.44, center: 0.22, inner: false },
  { petals: 11, shape: 0, width: 0.21, center: 0.3, inner: false },
  { petals: 8, shape: 0, width: 0.36, center: 0.18, inner: true },
  { petals: 4, shape: 1, width: 0.72, center: 0.2, inner: false },
] as const;

interface Colors {
  bg: string;
  bloom: string;
  heart: string;
  accent: string;
  leaf: string;
}

function ring(ctx: CanvasRenderingContext2D, random: Rand, count: number, shape: number, length: number, width: number, color: string, line: string, turn: number) {
  ctx.fillStyle = color;
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.045;
  ctx.lineJoin = 'round';
  for (let i = 0; i < count; i++) {
    ctx.save();
    ctx.rotate(turn + (i / count) * TAU + (random() - 0.5) * 0.12);
    ctx.beginPath();
    petal(ctx, shape, length * (0.92 + random() * 0.1), width);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

function drawFlower(ctx: CanvasRenderingContext2D, random: Rand, kind: number, colors: Colors) {
  const { petals, shape, width, center, inner } = FLOWERS[kind];
  ring(ctx, random, petals, shape, 1, width, colors.bloom, colors.bg, 0);
  if (inner) ring(ctx, random, 6, 0, 0.56, 0.24, colors.accent, colors.bg, 0.3);
  ctx.fillStyle = colors.heart;
  ctx.beginPath();
  ctx.arc(0, 0, center, 0, TAU);
  ctx.fill();
  if (kind === 1 || kind === 5) {
    // Stamens
    ctx.beginPath();
    for (let i = 0; i < 7; i++) {
      const angle = (i / 7) * TAU + 0.3;
      const x = Math.cos(angle) * 0.38;
      const y = Math.sin(angle) * 0.38;
      ctx.moveTo(x + 0.05, y);
      ctx.arc(x, y, 0.05, 0, TAU);
    }
    ctx.fill();
  } else {
    ctx.fillStyle = colors.bloom;
    ctx.beginPath();
    ctx.arc(0, 0, center * 0.42, 0, TAU);
    ctx.fill();
  }
}

function drawLeaf(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, length: number, width: number, color: string, vein: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  petal(ctx, 2, length, width);
  ctx.fill();
  ctx.strokeStyle = vein;
  ctx.lineWidth = length * 0.045;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(length * 0.16, 0);
  ctx.lineTo(length * 0.74, 0);
  ctx.stroke();
  ctx.restore();
}

/** A bent stem from (0, 1) to its tip near (0, -0.4), with leaves on both sides. */
function drawSprig(ctx: CanvasRenderingContext2D, random: Rand, bud: boolean, colors: Colors) {
  const bend = (random() < 0.5 ? -1 : 1) * (0.25 + random() * 0.25);
  const at = (t: number) => ({ x: Math.sin(t * Math.PI) * bend * 0.6, y: 0.95 - t * (bud ? 1.35 : 1.45) });
  ctx.strokeStyle = colors.leaf;
  ctx.lineWidth = 0.075;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(at(0).x, at(0).y);
  for (let i = 1; i <= 10; i++) ctx.lineTo(at(i / 10).x, at(i / 10).y);
  ctx.stroke();
  const pairs = bud ? 2 : 4;
  for (let i = 0; i < pairs; i++) {
    const t = bud ? 0.25 + i * 0.27 : 0.2 + i * 0.22;
    const size = (bud ? 0.62 : 0.68) * (1 - t * 0.3);
    for (const side of [-1, 1]) {
      const spot = at(t + (side > 0 ? 0.06 : 0));
      drawLeaf(ctx, spot.x, spot.y, -Math.PI / 2 + side * (0.8 + random() * 0.25), size, size * 0.38, colors.leaf, colors.bg);
    }
  }
  const tip = at(1);
  ctx.save();
  ctx.translate(tip.x, tip.y + 0.06);
  ctx.rotate(-Math.PI / 2 - bend * 0.7);
  if (bud) {
    ctx.fillStyle = colors.bloom;
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = 0.05;
    for (const angle of [-0.42, 0.42, 0]) {
      ctx.save();
      ctx.rotate(angle);
      ctx.beginPath();
      petal(ctx, 0, 0.62, 0.27);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.fillStyle = colors.leaf;
    for (const angle of [-0.75, 0.75, 0]) {
      ctx.save();
      ctx.rotate(angle);
      ctx.beginPath();
      petal(ctx, 2, 0.32, 0.13);
      ctx.fill();
      ctx.restore();
    }
  } else {
    drawLeaf(ctx, 0, 0, 0, 0.55, 0.2, colors.leaf, colors.bg);
  }
  ctx.restore();
}

// scheme-mode: semantic — flowers in all foregrounds, leaves in the greenest one, petal lines in bg
export const ditsyFloralToss: PatternGenerator = {
  name: 'ditsy-floral-toss',
  displayName: 'Ditsy Floral Toss',
  description:
    'A small-scale fabric print of tossed flowers with round, notched, pointed and daisy petals, mixed with rosebuds, leafy sprigs and tiny filler blossoms',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const bloomSize = getParam(options, paramDefs, 'bloomSize');
    const leafRatio = getParam(options, paramDefs, 'leafRatio');
    const petalMix = getParam(options, paramDefs, 'petalMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const leaf = leafiest(fgColors);
    const blooms = withoutColor(fgColors, leaf);
    const house = Math.floor(rand() * FLOWERS.length);
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.006,
      tiers: [
        { radius: 0.125 * bloomSize, jitter: 0.14 },
        { radius: 0.075, jitter: 0.2 },
        { radius: 0.022, jitter: 0.35, fill: 0.7 },
      ],
    });

    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const start = Math.floor(random() * blooms.length);
      const bloom = blooms[start];
      const others = [1, 2, 3].map((step) => blooms[(start + step) % blooms.length]);
      const colors: Colors = {
        bg,
        bloom,
        heart: contrastingColor(bloom, [...others, bg], 1.8),
        accent: contrastingColor(bloom, [others[1], others[0], bg], 1.4),
        leaf,
      };
      const mixed = random() < petalMix;
      const other = Math.floor(random() * FLOWERS.length);
      const kind = mixed ? other : house;
      const leafy = random() < leafRatio;
      const form = random();
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      if (tier === 0) {
        // Leaves tucked behind the flower, on one side.
        const leaves = 1 + Math.floor(form * 3);
        for (let i = 0; i < leaves; i++) {
          drawLeaf(ctx, 0, 0, (i - (leaves - 1) / 2) * 0.75 + (random() - 0.5) * 0.2, 1.18, 0.3, leaf, bg);
        }
        ctx.scale(0.8, 0.8);
        ctx.rotate(random() * TAU);
        drawFlower(ctx, random, kind, colors);
      } else if (tier === 1) {
        if (leafy) drawSprig(ctx, random, false, colors);
        else if (form < 0.55) drawSprig(ctx, random, true, colors);
        else {
          ctx.scale(0.78, 0.78);
          drawFlower(ctx, random, kind, colors);
        }
      } else if (leafy) {
        drawLeaf(ctx, -0.9, 0, 0, 1.9, 0.6, leaf, bg);
      } else if (form < 0.45) {
        ring(ctx, random, 5, 0, 1, 0.6, bloom, bg, 0);
      } else {
        ctx.fillStyle = bloom;
        ctx.beginPath();
        ctx.arc(0, 0, 0.5, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  },
};
