import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  createRandom,
  getLogicalParam,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stemCount', label: 'Stem Count', min: 6, max: 30, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'heightSpread', label: 'Height Spread', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'bloomSize', label: 'Bloom Size', min: 0.8, max: 1.8, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
const GOLDEN = 0.6180339887;

interface Inks {
  bloom: string;
  accent: string;
  stem: string;
  line: string;
}
type Head = (ctx: CanvasRenderingContext2D, random: Rand, inks: Inks) => void;

function placeRandom(seed: number, a: number, b: number): Rand {
  const random = createRandom((seed ^ Math.imul(a + 4099, 0x9e3779b1) ^ Math.imul(b + 8209, 0x85ebca6b)) | 0);
  random();
  return random;
}

function leafiest(colors: readonly string[]): string {
  const score = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    return Math.abs(h - 125) + (s < 15 ? 120 : 0);
  };
  return colors.reduce((best, color) => (score(color) < score(best) ? color : best));
}

/** A leaf or petal from the origin along `angle` (0 is up). */
function blade(ctx: CanvasRenderingContext2D, angle: number, length: number, width: number, tip = 0.75) {
  ctx.save();
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-width, -length * 0.3, -width * tip * 1.3, -length, 0, -length);
  ctx.bezierCurveTo(width * tip * 1.3, -length, width, -length * 0.3, 0, 0);
  ctx.closePath();
  ctx.restore();
}

function paint(ctx: CanvasRenderingContext2D, fill: string, line: string, lineWidth = 0.05) {
  ctx.fillStyle = fill;
  ctx.strokeStyle = line;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.fill();
  ctx.stroke();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, ry = r) {
  ctx.moveTo(x + r, y);
  ctx.ellipse(x, y, r, ry, 0, 0, TAU);
}

/** Flower heads. The stem ends at (0, 0), up is negative y, and a head is about 2 units wide. */
const daisy: Head = (ctx, random, { bloom, accent, line }) => {
  const count = 13;
  for (let i = 0; i < count; i++) {
    blade(ctx, (i / count) * TAU, 0.95 + random() * 0.12, 0.22, 1);
    paint(ctx, bloom, line, 0.04);
  }
  ctx.beginPath();
  dot(ctx, 0, 0, 0.32);
  paint(ctx, accent, line, 0.05);
};

const cup: Head = (ctx, random, { bloom, accent, line }) => {
  const open = 0.42 + random() * 0.2;
  for (const angle of [-open * 0.55, open * 0.55]) {
    blade(ctx, angle, 1.65, 0.62, 0.7);
    paint(ctx, accent, line);
  }
  for (const angle of [-open * 1.35, open * 1.35, 0]) {
    blade(ctx, angle, angle ? 1.6 : 1.42, 0.78, 0.8);
    paint(ctx, bloom, line, 0.06);
  }
};

const lavender: Head = (ctx, random, { bloom, stem, line }) => {
  ctx.strokeStyle = stem;
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -2.5);
  ctx.stroke();
  const rows = 8;
  for (let i = 0; i < rows; i++) {
    const t = i / (rows - 1);
    const size = 0.5 - t * 0.2;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(0, -0.1 - t * 2.2);
      blade(ctx, side * (0.85 - t * 0.3 + random() * 0.15), size * 1.15, size * 0.5, 1);
      paint(ctx, bloom, line, 0.05);
      ctx.restore();
    }
  }
  ctx.save();
  ctx.translate(0, -2.3);
  blade(ctx, 0, 0.45, 0.18, 1);
  paint(ctx, bloom, line, 0.05);
  ctx.restore();
};

const umbel: Head = (ctx, random, { bloom, stem }) => {
  const rays = 9;
  ctx.strokeStyle = stem;
  ctx.lineWidth = 0.055;
  ctx.lineCap = 'round';
  const tips: [number, number][] = [];
  ctx.beginPath();
  for (let i = 0; i < rays; i++) {
    const angle = ((i / (rays - 1)) * 2 - 1) * 1.12;
    const reach = 1.25 + random() * 0.12;
    const x = Math.sin(angle) * reach;
    const y = -Math.cos(angle) * reach * 0.86;
    tips.push([x, y]);
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(x * 0.35, y * 0.75, x, y);
  }
  ctx.stroke();
  ctx.fillStyle = bloom;
  ctx.beginPath();
  for (const [x, y] of tips) {
    for (let i = 0; i < 6; i++) {
      const angle = (i / 5) * TAU + random();
      const out = i === 5 ? 0 : 0.17;
      dot(ctx, x + Math.cos(angle) * out, y + Math.sin(angle) * out, 0.095);
    }
  }
  ctx.fill();
};

const cornflower: Head = (ctx, random, { bloom, accent, stem, line }) => {
  const count = 9;
  for (let i = 0; i < count; i++) {
    const angle = ((i / (count - 1)) * 2 - 1) * 1.45;
    const reach = 1.25 + random() * 0.2;
    ctx.save();
    ctx.translate(0, -0.42);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-0.05, 0);
    ctx.lineTo(-0.25, -reach * 0.92);
    ctx.lineTo(-0.11, -reach * 0.78);
    ctx.lineTo(0, -reach);
    ctx.lineTo(0.11, -reach * 0.78);
    ctx.lineTo(0.25, -reach * 0.92);
    ctx.lineTo(0.05, 0);
    ctx.closePath();
    ctx.restore();
    paint(ctx, i % 2 ? accent : bloom, line, 0.045);
  }
  ctx.beginPath();
  dot(ctx, 0, -0.3, 0.3, 0.4);
  paint(ctx, stem, line, 0.06);
};

const allium: Head = (ctx, random, { bloom, accent }) => {
  const count = 22;
  const turn = random() * TAU;
  ctx.save();
  ctx.translate(0, -0.85);
  ctx.strokeStyle = bloom;
  ctx.lineWidth = 0.045;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / count) * TAU;
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(angle) * 0.85, Math.sin(angle) * 0.85);
  }
  ctx.stroke();
  ctx.fillStyle = bloom;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / count) * TAU;
    const reach = i % 2 ? 0.62 : 0.9;
    dot(ctx, Math.cos(angle) * reach, Math.sin(angle) * reach, 0.115);
  }
  ctx.fill();
  ctx.fillStyle = accent;
  ctx.beginPath();
  dot(ctx, 0, 0, 0.2);
  ctx.fill();
  ctx.restore();
};

const bells: Head = (ctx, random, { bloom, stem, line }) => {
  const side = random() < 0.5 ? -1 : 1;
  ctx.strokeStyle = stem;
  ctx.lineWidth = 0.09;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(0, -1, side * 0.1, -1.9, side * 0.95, -1.75);
  ctx.stroke();
  for (const [x, y, size, way] of [[0.98, -1.75, 0.55, 1], [0.35, -1.55, 0.68, 1], [-0.45, -0.95, 0.72, -1], [0.5, -0.55, 0.78, 1]]) {
    ctx.save();
    ctx.translate(side * x, y);
    ctx.rotate(side * way * -0.18);
    ctx.beginPath();
    ctx.moveTo(0, -0.12 * size);
    ctx.bezierCurveTo(0.42 * size, -0.1 * size, 0.36 * size, 0.6 * size, 0.62 * size, 0.95 * size);
    ctx.lineTo(0.3 * size, 0.82 * size);
    ctx.lineTo(0, 1.05 * size);
    ctx.lineTo(-0.3 * size, 0.82 * size);
    ctx.lineTo(-0.62 * size, 0.95 * size);
    ctx.bezierCurveTo(-0.36 * size, 0.6 * size, -0.42 * size, -0.1 * size, 0, -0.12 * size);
    ctx.closePath();
    paint(ctx, bloom, line, 0.06);
    ctx.restore();
  }
};

const coneflower: Head = (ctx, random, { bloom, accent, line }) => {
  for (const angle of [-2.05, 2.05, -1.6, 1.6, -2.45, 2.45, -2.85, 2.85, Math.PI]) {
    ctx.save();
    ctx.translate(0, -0.42);
    blade(ctx, angle, 1.15 + random() * 0.12, 0.27, 1);
    paint(ctx, bloom, line, 0.05);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.moveTo(-0.52, -0.36);
  ctx.bezierCurveTo(-0.5, -1.15, 0.5, -1.15, 0.52, -0.36);
  ctx.quadraticCurveTo(0, -0.12, -0.52, -0.36);
  ctx.closePath();
  paint(ctx, accent, line, 0.06);
};

const HEADS: readonly { draw: Head; scale: number }[] = [
  { draw: daisy, scale: 1 },
  { draw: cup, scale: 0.85 },
  { draw: lavender, scale: 0.85 },
  { draw: umbel, scale: 1.05 },
  { draw: cornflower, scale: 0.85 },
  { draw: allium, scale: 0.95 },
  { draw: bells, scale: 0.8 },
  { draw: coneflower, scale: 0.9 },
];

// scheme-mode: semantic — flower heads in all foregrounds, stems in the greenest one, distance tints towards bg
export const wildflowerMeadow: PatternGenerator = {
  name: 'wildflower-meadow',
  displayName: 'Wildflower Meadow',
  description:
    'A meadow border of daisies, tulips, lavender, cow parsley, cornflowers, alliums, bellflowers and coneflowers on slender stems rising from the bottom edge at mixed heights',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const stemCount = getParam(options, paramDefs, 'stemCount');
    const heightSpread = getParam(options, paramDefs, 'heightSpread');
    const bloomSize = getParam(options, paramDefs, 'bloomSize');
    // The meadow stands on the frame's bottom edge, so an expanded render draws
    // the same frame in its middle and grows the scene outwards.
    const granularity = getLogicalParam(options, paramDefs, 'granularity');
    const oversample = getOversampleScale(options);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seed = Math.floor(rand() * 4294967296);

    const frameWidth = width / oversample;
    const frameHeight = height / oversample;
    // Stems keep their length, so blooms shrink more slowly than the zoom or they turn into dots.
    const unit = Math.min(frameWidth, frameHeight) / Math.pow(granularity, 0.75);
    const ground = (height + frameHeight) / 2;
    const deep = height - ground;
    const spacing = unit / stemCount;
    const count = Math.ceil(width / 2 / spacing) + 4;
    const green = leafiest(fgColors);
    // A finer meadow gets more rows behind each other, each on its own rise, instead of longer stems.
    const rows = 1 + Math.max(0, Math.round((frameHeight / unit - 1) / 0.5));
    const rowHeight = frameHeight / (1 + (rows - 1) * 0.5);
    const rise = rowHeight * 0.5;
    const bloomScale = rows > 1 ? 1.15 * Math.pow(bloomSize, 0.7) : bloomSize;
    // Level flower heads line up into stripes once rows repeat, so several rows always keep some spread.
    const spread = rows > 1 ? 0.55 + heightSpread * 0.45 : heightSpread;
    const blooms = withoutColor(fgColors, green);
    const start = placeRandom(seed, -5, -5)();
    const kindShift = Math.floor(placeRandom(seed, -6, -6)() * HEADS.length);

    // Back to front: tall pale stems, the main flowers, then short ones and grass.
    const layers = [
      { every: 2, haze: 0.62, low: 0.6, high: 0.88, size: 0.044, salt: 100 },
      { every: 1.35, haze: 0, low: 0.4, high: 0.82, size: 0.078, salt: 200 },
      { every: 2, haze: 0, low: 0.12, high: 0.4, size: 0.056, salt: 300 },
    ];
    for (let row = rows - 1; row >= 0; row--) {
      const base = ground - row * rise;
      if (row < rows - 1) {
        // The rise this row grows on, with a grassy edge that hides the feet of the row behind.
        const edge = base - rise;
        const field = lerpColor(bg, green, 0.1 + 0.14 * (1 - row / rows));
        ctx.fillStyle = field;
        ctx.fillRect(0, edge, width, height - edge);
        const blades = Math.ceil(width / 2 / (unit * 0.016)) + 2;
        for (let i = -blades; i <= blades; i++) {
          const random = placeRandom(seed, i, 500 + row * 1000);
          ctx.save();
          ctx.translate(width / 2 + (i + random()) * unit * 0.016, edge + unit * 0.012);
          blade(ctx, (random() - 0.5) * 0.7, unit * (0.05 + random() * random() * 0.12), unit * 0.011, 0.3);
          ctx.fill();
          ctx.restore();
        }
      }
      for (const [depth, layer] of layers.entries()) {
        const haze = 1 - (1 - layer.haze) * (1 - (row / rows) * 0.4);
        const tint = (color: string) => (haze ? lerpColor(color, bg, haze) : color);
        const stem = tint(green);
        const step = spacing * layer.every;
        const reach = Math.ceil((count * spacing) / step);
        const middle = (layer.low + layer.high) / 2;
        // Heads wait until every stem of the layer is down, so no stem crosses a flower beside it.
        const heads: (() => void)[] = [];
        for (let i = -reach; i <= reach; i++) {
          const random = placeRandom(seed, i, layer.salt + row * 1000);
          const x = width / 2 + (i + 0.5 * (depth % 2) + (random() - 0.5) * 0.7) * step;
          const place = (((i * GOLDEN + start + row * 0.37 + random() * 0.18) % 1) + 1) % 1;
          const level = middle + (place - 0.5) * (layer.high - layer.low) * 2 * spread * (depth === 1 ? 0.75 : 0.65);
          const head = { x: x + (random() - 0.5) * unit * 0.12, y: base - level * rowHeight };
          const kindIndex = Math.floor(random() * 3) + i * 3 + kindShift + depth + row * 5;
          const { draw, scale } = HEADS[((kindIndex % HEADS.length) + HEADS.length) % HEADS.length];
          const colorIndex = Math.floor(random() * blooms.length);
          const bloom = blooms[colorIndex];
          const accent = contrastingColor(bloom, [blooms[(colorIndex + 1) % blooms.length], blooms[(colorIndex + 2) % blooms.length], bg], 1.6);
          const size = unit * layer.size * bloomScale * scale * (0.85 + random() * 0.35);
          const bend = (random() - 0.5) * unit * 0.1;
          const tall = base - head.y;

          ctx.strokeStyle = stem;
          ctx.lineCap = 'round';
          ctx.lineWidth = Math.max(0.6, unit * 0.0062 * (layer.haze ? 0.75 : 1));
          ctx.beginPath();
          ctx.moveTo(x, base + (row ? 0 : deep));
          ctx.lineTo(x, base);
          ctx.bezierCurveTo(x, base - tall * 0.4, head.x - bend, base - tall * 0.65, head.x, head.y);
          ctx.stroke();

          // Two or three leaves low on the stem.
          const leaves = 2 + Math.floor(random() * 2);
          for (let leaf = 0; leaf < 3; leaf++) {
            const t = 0.12 + leaf * 0.17 + random() * 0.08;
            const length = unit * (0.075 + random() * 0.05) * (layer.haze ? 0.7 : 1);
            const side = (leaf + i) % 2 ? -1 : 1;
            if (leaf >= leaves) continue;
            const u = 1 - t;
            const bx = x * u * u * u + 3 * x * t * u * u + 3 * (head.x - bend) * t * t * u + head.x * t * t * t;
            const by = base - tall * (1.2 * t * u * u + 1.95 * t * t * u + t * t * t);
            ctx.save();
            ctx.translate(bx, by);
            blade(ctx, side * (0.55 + (leaf % 2) * 0.2), length, length * 0.2, 0.5);
            ctx.fillStyle = stem;
            ctx.fill();
            ctx.restore();
          }

          heads.push(() => {
            ctx.save();
            ctx.translate(head.x, head.y);
            ctx.rotate(Math.atan2(bend, tall * 0.35) * 0.8);
            ctx.scale(size, size);
            draw(ctx, random, { bloom: tint(bloom), accent: tint(accent), stem, line: bg });
            ctx.restore();
          });
        }
        for (const drawHead of heads) drawHead();
      }
    }

    // Grass along the bottom edge.
    const grass = lerpColor(green, bg, 0.22);
    const tufts = Math.ceil(width / 2 / (unit * 0.021)) + 2;
    for (let i = -tufts; i <= tufts; i++) {
      const random = placeRandom(seed, i, 400);
      const length = unit * (0.05 + random() * random() * 0.17);
      ctx.save();
      ctx.translate(width / 2 + (i + random()) * unit * 0.021, ground + unit * 0.01);
      blade(ctx, (random() - 0.5) * 0.7, length, unit * 0.008, 0.2);
      ctx.fillStyle = random() < 0.5 ? grass : green;
      ctx.fill();
      ctx.restore();
    }
    if (deep > 0) {
      ctx.fillStyle = green;
      ctx.fillRect(0, ground, width, deep);
    }
  },
};
