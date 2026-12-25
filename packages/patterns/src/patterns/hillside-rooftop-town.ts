import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 10, max: 32, step: 1, defaultValue: 19 },
  { type: 'slider', key: 'roofMix', label: 'Roof Variety', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'greenery', label: 'Trees', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;

function placeRandom(seed: number, a: number, b: number): Rand {
  let hash = seed ^ Math.imul(a + 1009, 0x9e3779b1) ^ Math.imul(b + 2003, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return createRandom((hash ^ (hash >>> 13)) >>> 0);
}

interface Colors {
  bg: string;
  ink: string;
  walls: string[];
  roofs: string[];
}

function greenest(colors: readonly string[]): string {
  const green = (color: string) => {
    const [r, g, b] = hexToRgb(color);
    return (g - Math.max(r, b)) / Math.max(r, g, b, 1);
  };
  return colors.reduce((best, color) => (green(color) > green(best) ? color : best));
}

function polygon(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

/** Fill the current path and leave a background-coloured gap around it, so neighbours never merge. */
function cutOut(ctx: CanvasRenderingContext2D, fill: string, gap: string, width: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawWindow(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, frame: string, arched: boolean) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (arched) {
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + w / 2);
    ctx.arc(x + w / 2, y + w / 2, w / 2, Math.PI, 0);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.fill();
  ctx.fillStyle = frame;
  ctx.fillRect(x + w * 0.44, y, w * 0.12, h);
  ctx.fillRect(x, y + h * 0.48, w, w * 0.12);
}

/** One house standing on (0, 0). `s` is the size of a normal storey. */
function drawHouse(ctx: CanvasRenderingContext2D, s: number, w: number, storeys: number, roofMix: number, colors: Colors, rand: Rand) {
  const [wallRoll, roofRoll, kindRoll, varietyRoll, chimneyRoll, doorRoll, archRoll, shutterRoll, leanRoll] =
    Array.from({ length: 9 }, rand);
  const { bg, ink } = colors;
  const wall = colors.walls[Math.floor(wallRoll * colors.walls.length)];
  const roofs = colors.roofs.filter((color) => color !== wall && contrastRatio(color, wall) >= 1.45);
  const roof = roofs.length > 0 ? roofs[Math.floor(roofRoll * roofs.length)] : contrastingColor(wall, [ink, bg]);
  const glass = contrastingColor(wall, [ink, bg], 2.4);
  const gap = s * 0.075;
  const h = storeys * s * 0.62;
  const left = -w / 2;
  const eave = s * 0.09;
  const rise = s * (0.42 + leanRoll * 0.2);
  // 0 gable, 1 long roof seen from the side, 2 flat with a parapet, 3 lean-to, 4 dome
  const kind = varietyRoll >= roofMix ? 0 : 1 + Math.floor(kindRoll * 4);

  const chimney = (x: number, top: number) => {
    ctx.beginPath();
    ctx.rect(x, top, s * 0.13, s * 0.4);
    cutOut(ctx, wall === bg ? ink : wall, bg, gap);
    ctx.beginPath();
    ctx.rect(x - s * 0.03, top - s * 0.02, s * 0.19, s * 0.07);
    ctx.fillStyle = roof;
    ctx.fill();
  };
  if (chimneyRoll < 0.6 && kind < 2) chimney(left + w * (chimneyRoll < 0.3 ? 0.2 : 0.68), -h - rise * (kind === 0 ? 0.95 : 1.15));

  // Walls
  if (kind === 0) polygon(ctx, [[left, 0], [left, -h], [0, -h - rise], [-left, -h], [-left, 0]]);
  else if (kind === 3) polygon(ctx, [[left, 0], [left, -h], [-left, -h - rise * 0.75], [-left, 0]]);
  else polygon(ctx, [[left, 0], [left, -h], [-left, -h], [-left, 0]]);
  cutOut(ctx, wall, bg, gap);
  if (contrastRatio(wall, bg) < 1.35) {
    ctx.strokeStyle = ink;
    ctx.lineWidth = s * 0.03;
    ctx.stroke();
  }

  // Roof
  const thick = s * 0.15;
  if (kind === 0) {
    const slope = rise / (w / 2);
    polygon(ctx, [
      [left - eave, -h + eave * slope],
      [0, -h - rise],
      [-left + eave, -h + eave * slope],
      [-left + eave, -h + eave * slope - thick],
      [0, -h - rise - thick * 1.25],
      [left - eave, -h + eave * slope - thick],
    ]);
    cutOut(ctx, roof, bg, gap * 0.8);
  } else if (kind === 1) {
    polygon(ctx, [[left - eave, -h + s * 0.02], [left + w * 0.13, -h - rise], [-left - w * 0.13, -h - rise], [-left + eave, -h + s * 0.02]]);
    cutOut(ctx, roof, bg, gap * 0.8);
    // Tiles
    ctx.strokeStyle = contrastingColor(roof, [wall, bg, ink], 1.4);
    ctx.lineWidth = s * 0.028;
    ctx.lineCap = 'round';
    for (let row = 0; row < 3; row++) {
      const y = -h - rise * (0.24 + row * 0.26);
      const half = w * (0.42 - row * 0.05);
      const tiles = Math.max(2, Math.round((half * 2) / (s * 0.26)));
      ctx.beginPath();
      for (let i = 0; i < tiles; i++) {
        const x = -half + ((i + 0.25 + (row % 2) * 0.25) / tiles) * half * 2;
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + s * 0.05, y + s * 0.06, x + s * 0.1, y);
      }
      ctx.stroke();
    }
  } else if (kind === 2) {
    ctx.beginPath();
    // A stepped gable on narrow fronts, a roof terrace with a hatch on wide ones.
    if (w < s) {
      for (let step = 0; step < 3; step++) {
        const stepWidth = (w + s * 0.1) * (1 - step * 0.32);
        ctx.rect(-stepWidth / 2, -h - s * (0.1 + step * 0.13), stepWidth, s * 0.15);
      }
    } else {
      ctx.rect(left - s * 0.06, -h - s * 0.1, w + s * 0.12, s * 0.15);
      ctx.rect(left + w * 0.58, -h - s * 0.36, w * 0.26, s * 0.3);
    }
    cutOut(ctx, roof, bg, gap * 0.8);
  } else if (kind === 3) {
    polygon(ctx, [
      [left - eave, -h + s * 0.03],
      [-left + eave, -h - rise * 0.75 - s * 0.03],
      [-left + eave, -h - rise * 0.75 - s * 0.03 - thick],
      [left - eave, -h + s * 0.03 - thick],
    ]);
    cutOut(ctx, roof, bg, gap * 0.8);
  } else {
    const radius = Math.min(w * 0.42, s * 0.5);
    ctx.beginPath();
    ctx.moveTo(-radius, -h);
    ctx.bezierCurveTo(-radius * 1.05, -h - radius * 0.9, -radius * 0.3, -h - radius * 1.05, 0, -h - radius * 1.45);
    ctx.bezierCurveTo(radius * 0.3, -h - radius * 1.05, radius * 1.05, -h - radius * 0.9, radius, -h);
    ctx.closePath();
    cutOut(ctx, roof, bg, gap * 0.8);
    ctx.fillStyle = roof;
    ctx.fillRect(left - s * 0.04, -h - s * 0.05, w + s * 0.08, s * 0.1);
  }

  // Windows and door
  const cols = Math.max(1, Math.round(w / (s * 0.42)));
  const pitch = w / cols;
  const doorAt = Math.floor(doorRoll * cols);
  const accent = contrastingColor(wall, [roof, ink, bg], 1.45);
  for (let floor = 0; floor < storeys; floor++) {
    const y = -(floor + 1) * s * 0.62 + s * 0.14;
    for (let col = 0; col < cols; col++) {
      const x = left + (col + 0.5) * pitch;
      if (floor === 0 && col === doorAt) {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.moveTo(x - s * 0.11, 0);
        ctx.lineTo(x - s * 0.11, -s * 0.28);
        ctx.arc(x, -s * 0.28, s * 0.11, Math.PI, 0);
        ctx.lineTo(x + s * 0.11, 0);
        ctx.closePath();
        ctx.fill();
        continue;
      }
      if (shutterRoll < 0.35 && accent !== glass) {
        ctx.fillStyle = accent;
        ctx.fillRect(x - s * 0.17, y, s * 0.07, s * 0.27);
        ctx.fillRect(x + s * 0.1, y, s * 0.07, s * 0.27);
      }
      drawWindow(ctx, x - s * 0.085, y, s * 0.17, s * 0.27, glass, wall, archRoll < 0.35);
    }
  }
  if (kind === 0) {
    ctx.fillStyle = glass;
    ctx.beginPath();
    ctx.arc(0, -h - rise * 0.3, s * 0.075, 0, TAU);
    ctx.fill();
  }
}

function drawTree(ctx: CanvasRenderingContext2D, s: number, color: string, trunk: string, bg: string, rand: Rand) {
  const [kind, tall, turn] = [rand(), 0.8 + rand() * 0.5, rand()];
  const gap = s * 0.075;
  ctx.beginPath();
  ctx.rect(-s * 0.035, -s * 0.4, s * 0.07, s * 0.42);
  cutOut(ctx, trunk, bg, gap * 0.6);
  const vein = contrastingColor(color, [bg, trunk], 1.4);
  ctx.beginPath();
  if (kind < 0.4) {
    // Cypress
    ctx.moveTo(0, -s * 1.25 * tall);
    ctx.bezierCurveTo(s * 0.24, -s * 0.75 * tall, s * 0.26, -s * 0.2, 0, -s * 0.16);
    ctx.bezierCurveTo(-s * 0.26, -s * 0.2, -s * 0.24, -s * 0.75 * tall, 0, -s * 1.25 * tall);
    cutOut(ctx, color, bg, gap);
  } else {
    const r = s * 0.27 * tall;
    const y = -s * 0.3 - r;
    for (let i = 0; i < 6; i++) {
      const angle = ((i + turn) / 6) * TAU;
      const x = Math.cos(angle) * r * 0.62;
      const dy = Math.sin(angle) * r * 0.55;
      ctx.moveTo(x + r * 0.58, y + dy);
      ctx.arc(x, y + dy, r * 0.58, 0, TAU);
    }
    cutOut(ctx, color, bg, gap);
    ctx.beginPath();
    ctx.arc(0, y, r * 0.6, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = vein;
  ctx.lineWidth = s * 0.028;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.24);
  ctx.lineTo(0, -s * 0.66 * tall);
  ctx.moveTo(0, -s * 0.38);
  ctx.lineTo(s * 0.08, -s * 0.48);
  ctx.moveTo(0, -s * 0.46);
  ctx.lineTo(-s * 0.08, -s * 0.56);
  ctx.stroke();
}

// scheme-mode: semantic — bg sky and gaps, foreground colours for walls, roofs and trees
export const hillsideRooftopTown: PatternGenerator = {
  name: 'hillside-rooftop-town',
  displayName: 'Hillside Rooftop Town',
  description:
    'Little houses stacked up a hillside: gable, tiled, flat and domed roofs, shuttered windows, chimneys, cypresses and round trees under an open sky. A hand-drawn village illustration.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize') / 100;
    const roofMix = getParam(options, paramDefs, 'roofMix');
    const greenery = getParam(options, paramDefs, 'greenery');
    const granularity = getParam(options, paramDefs, 'granularity');
    const oversample = getOversampleScale(options);
    const setting = forkRand(rand);
    const seed = Math.floor(rand() * 4294967296);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    // The tree colour stays off the houses when the palette is rich enough.
    const leaf = pool.length > 3 ? greenest(withoutColor(pool, ink)) : pool[0];
    const houses = pool.length > 3 ? withoutColor(pool, leaf) : pool;
    const colors: Colors = {
      bg,
      ink,
      walls: [...houses.filter((color) => color !== ink || pool.length === 2), bg],
      roofs: houses,
    };

    // The skyline belongs to the picture; only the houses on it follow granularity.
    const frameWidth = width / oversample;
    const frameHeight = height / oversample;
    const mirror = setting() < 0.5 ? -1 : 1;
    const tilt = 0.1 + setting() * 0.12;
    const peak = (setting() - 0.5) * 0.5;
    const crest = 0.44 + setting() * 0.06;
    const hill = (x: number) => {
      const u = ((x - width / 2) / frameWidth) * mirror;
      return frameHeight * (tilt * u + 0.09 * Math.cos((u - peak) * 5) * -1);
    };
    const skyline = (x: number) => height / 2 + (crest - 0.5) * frameHeight + hill(x);

    // A big low sun or moon and two flat clouds in the open sky.
    const sun = contrastingColor(bg, [...houses.filter((color) => color !== ink), ink], 1.3);
    const sunX = width / 2 + mirror * frameWidth * -(0.2 + setting() * 0.16);
    const sunR = frameHeight * 0.105;
    const sunY = Math.min(skyline(sunX) - sunR * 0.1, height / 2 - frameHeight * 0.33);
    ctx.fillStyle = lerpColor(bg, sun, pool.length > 1 ? 1 : 0.35);
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, TAU);
    ctx.fill();

    const s = (houseSize * Math.min(width, height)) / granularity;
    const rowGap = s * 0.92;
    const half = Math.ceil(height / 2 / rowGap) + 5;
    // Far rows first. A row's houses stand on one line that follows the hill.
    for (let row = -half; row <= half; row++) {
      const rowRand = placeRandom(seed, row, 0);
      const base = height / 2 + row * rowGap;
      const drawAlong = (direction: 1 | -1) => {
        let x = width / 2 + (rowRand() - 0.5) * s;
        const limit = width / 2 + s * 3;
        for (let i = 0; Math.abs(x - width / 2) < limit; i++) {
          const spot = placeRandom(seed, row, (i + 1) * direction);
          const [sizeRoll, storeyRoll, shiftRoll, treeRoll, treeShift] = Array.from({ length: 5 }, spot);
          // Hero houses, ordinary ones, and huts.
          const w = s * (sizeRoll < 0.18 ? 1.5 : sizeRoll < 0.75 ? 0.95 : 0.62);
          const storeys = sizeRoll < 0.18 ? 2 : storeyRoll < 0.45 ? 2 : 1;
          const at = x + direction * (w / 2);
          const y = base + hill(at) + (shiftRoll - 0.5) * s * 0.24;
          const treeX = x + direction * (w + s * 0.16);
          const treeY = base + hill(treeX) + s * 0.12;
          if (y > skyline(at) && y < height + s * 2.4) {
            ctx.save();
            ctx.translate(at, y);
            drawHouse(ctx, s, w, storeys, roofMix, colors, spot);
            ctx.restore();
          }
          if (treeRoll < greenery && treeY > skyline(treeX) && treeY < height + s * 2) {
            ctx.save();
            ctx.translate(treeX, treeY);
            drawTree(ctx, s * (0.75 + treeShift * 0.4), leaf, ink === leaf ? leaf : ink, bg, spot);
            ctx.restore();
          }
          x += direction * (w + s * (treeRoll < greenery ? 0.3 : 0.06));
        }
      };
      drawAlong(1);
      drawAlong(-1);
    }
  },
};
