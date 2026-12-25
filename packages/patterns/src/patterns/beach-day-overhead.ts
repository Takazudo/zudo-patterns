import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'surfLine', label: 'Surf Line', min: 0.2, max: 0.55, step: 0.05, defaultValue: 0.3 },
  { type: 'slider', key: 'towelMix', label: 'Towel Mix', min: 0.2, max: 1, step: 0.1, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Line = readonly (readonly [number, number])[];

/** Length of one of the body's units: a person is about two and a half of them long. */
const BODY = 0.072;

interface Colors {
  sand: string;
  grain: string;
  wet: string;
  shallow: string;
  mid: string;
  deep: string;
  foam: string;
  ink: string;
  shade: string;
  skins: string[];
  /** Skin made of the palette's own tints, which only lightness sets apart from what is around it. */
  tinted: boolean;
  hairs: string[];
  brights: string[];
  canopies: string[];
  /** The brights the towels may use; `towelMix` decides how many. */
  towels: string[];
  designs: number;
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function seaTone(blue: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(blue));
  const hue = h > 165 && h < 260 ? h + (187 - h) * 0.65 : h;
  return rgbToHex(...hslToRgb(hue, s < 8 ? s : Math.max(46, s * 0.75), lightness));
}

function limb(ctx: Ctx, points: Line, width: number, color: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

function slab(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

/** Shoulders to hips from above. The body points along +x with the neck at 0. */
function traceTorso(ctx: Ctx) {
  ctx.beginPath();
  ctx.moveTo(0.02, -0.14);
  ctx.bezierCurveTo(-0.02, -0.42, -0.2, -0.38, -0.34, -0.33);
  ctx.bezierCurveTo(-0.55, -0.24, -0.75, -0.25, -0.98, -0.3);
  ctx.quadraticCurveTo(-1.1, 0, -0.98, 0.3);
  ctx.bezierCurveTo(-0.75, 0.25, -0.55, 0.24, -0.34, 0.33);
  ctx.bezierCurveTo(-0.2, 0.38, -0.02, 0.42, 0.02, 0.14);
  ctx.closePath();
}

const ARMS: Record<'sides' | 'head' | 'folded' | 'paddle', Line[]> = {
  sides: [
    [[-0.14, -0.28], [-0.55, -0.5], [-0.98, -0.44]],
    [[-0.14, 0.28], [-0.5, 0.5], [-0.62, 0.12]],
  ],
  head: [
    [[-0.12, -0.27], [0.2, -0.66], [0.38, -0.16]],
    [[-0.12, 0.27], [0.2, 0.66], [0.38, 0.16]],
  ],
  folded: [
    [[-0.12, -0.27], [0.28, -0.56], [0.52, -0.02]],
    [[-0.12, 0.27], [0.28, 0.56], [0.56, 0.04]],
  ],
  paddle: [
    [[-0.12, -0.27], [0.24, -0.62], [0.02, -0.82]],
    [[-0.12, 0.27], [0.3, 0.6], [0.72, 0.62]],
  ],
};
const LEGS: Line[][] = [
  [
    [[-0.95, -0.15], [-1.45, -0.18], [-1.94, -0.2]],
    [[-0.95, 0.15], [-1.45, 0.18], [-1.94, 0.22]],
  ],
  [
    [[-0.95, -0.15], [-1.45, -0.14], [-1.94, -0.12]],
    [[-0.95, 0.15], [-1.32, 0.5], [-1.62, 0.02]],
  ],
  [
    [[-0.95, -0.15], [-1.44, -0.05], [-1.9, 0.12]],
    [[-0.95, 0.15], [-1.46, 0.12], [-1.94, -0.08]],
  ],
];

interface Person {
  skin: string;
  hair: string;
  suit: string;
  trim: string;
  cut: number;
  hat: string | null;
  long: boolean;
}

function somebody(rand: Rand, colors: Colors): Person {
  const [skin, hair, suit, trim, cut, hat, long] = rolls(rand, 7);
  const suitColor = pick(colors.brights, suit);
  const others = withoutColor([...colors.brights, colors.foam], suitColor);
  return {
    skin: pick(colors.skins, skin),
    hair: pick(colors.hairs, hair),
    suit: suitColor,
    trim: contrastingColor(suitColor, [pick(others, trim), colors.foam, colors.ink], 1.4),
    cut,
    hat: hat < 0.28 ? pick(others, trim) : null,
    long: long < 0.45,
  };
}

/** The same person with tinted skin, hair and swimwear told apart from `ground` and from each other. */
function standOut(who: Person, ground: string, colors: Colors): Person {
  if (!colors.tinted) return who;
  const skin = contrastingColor(ground, [who.skin, ...colors.skins], 1.7);
  const suit = contrastingColor(skin, [who.suit, ...colors.brights, colors.foam, colors.ink], 1.6);
  return {
    ...who,
    skin,
    suit,
    hair: contrastingColor(skin, [who.hair, colors.ink, colors.foam], 1.6),
    trim: contrastingColor(suit, [who.trim, colors.foam, colors.ink], 1.4),
  };
}

/** Somebody lying down, on the back or on the front. */
function drawLying(ctx: Ctx, who: Person, arms: keyof typeof ARMS, legs: number, faceUp: boolean, colors: Colors) {
  const { skin, suit, trim, hair, hat } = who;
  for (const leg of LEGS[legs]) {
    limb(ctx, leg, 0.24, skin);
    const [x, y] = leg[leg.length - 1];
    disc(ctx, x - 0.05, y, 0.15, 0.1, skin);
  }
  if (faceUp && who.long) disc(ctx, 0.3, 0, 0.36, 0.36, hair);
  for (const arm of ARMS[arms]) limb(ctx, arm, 0.19, skin);
  ctx.fillStyle = skin;
  traceTorso(ctx);
  ctx.fill();
  ctx.save();
  traceTorso(ctx);
  ctx.clip();
  ctx.fillStyle = suit;
  ctx.fillRect(-1.3, -0.5, who.cut < 0.4 ? 0.62 : 0.5, 1);
  if (who.cut >= 0.7) ctx.fillRect(-1.3, -0.5, 0.98, 1);
  if (who.cut >= 0.4) ctx.fillRect(-0.42, -0.5, 0.2, 1);
  limb(ctx, [[-0.79, -0.5], [-0.79, 0.5]], 0.06, trim);
  ctx.restore();
  if (hat && !faceUp) {
    disc(ctx, 0.24, 0, 0.42, 0.42, hat);
    disc(ctx, 0.24, 0, 0.25, 0.25, lerpColor(hat, colors.ink, 0.22));
    return;
  }
  if (faceUp) {
    disc(ctx, 0.27, 0, 0.27, 0.25, hair);
    disc(ctx, 0.19, 0, 0.23, 0.22, skin);
    limb(ctx, [[0.2, -0.1], [0.2, 0.1]], 0.05, colors.ink);
    for (const y of [-0.095, 0.095]) disc(ctx, 0.19, y, 0.07, 0.08, colors.ink);
  } else {
    disc(ctx, 0.22, 0, 0.27, 0.25, hair);
    if (who.long) limb(ctx, [[0.1, 0.04], [-0.12, 0.12], [-0.34, 0.06]], 0.17, hair);
  }
}

/** Somebody on their feet: hair and shoulders from above, and the shadow they throw. */
function drawStanding(ctx: Ctx, who: Person, step: number, shadow: readonly [number, number], colors: Colors) {
  const { skin, suit, hair, hat } = who;
  const [sx, sy] = shadow;
  // One path, so the see-through shadow has no darker overlaps.
  const [far, way] = [Math.hypot(sx, sy) * 1.35, Math.atan2(sy, sx)];
  ctx.save();
  ctx.rotate(way);
  ctx.fillStyle = colors.shade;
  ctx.beginPath();
  ctx.moveTo(0, -0.24);
  ctx.lineTo(far * 0.82, -0.3);
  ctx.quadraticCurveTo(far * 0.98, -0.28, far, -0.14);
  ctx.arc(far + 0.18, 0, 0.23, -2.5, 2.5);
  ctx.quadraticCurveTo(far * 0.98, 0.28, far * 0.82, 0.3);
  ctx.lineTo(0, 0.24);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  disc(ctx, 0.2, -0.17 * step, 0.2, 0.1, skin);
  disc(ctx, -0.2, 0.17 * step, 0.2, 0.1, skin);
  limb(ctx, [[0, -0.36], [0.24 * step, -0.52], [0.42 * step, -0.46]], 0.16, skin);
  limb(ctx, [[0, 0.36], [-0.2 * step, 0.54], [-0.36 * step, 0.5]], 0.16, skin);
  disc(ctx, 0, 0, 0.23, 0.45, who.cut < 0.4 ? skin : suit);
  if (who.cut < 0.4) disc(ctx, -0.06, 0, 0.17, 0.26, suit);
  if (hat) {
    disc(ctx, 0.05, 0, 0.37, 0.37, hat);
    disc(ctx, 0.05, 0, 0.21, 0.21, lerpColor(hat, colors.ink, 0.22));
  } else {
    disc(ctx, 0.05, 0, 0.23, 0.22, hair);
    if (who.long) limb(ctx, [[-0.08, 0], [-0.26, 0]], 0.19, hair);
  }
}

/** One of the towel designs, centred, with its long side along x. Returns its main colour. */
function drawTowel(ctx: Ctx, w: number, h: number, rand: Rand, colors: Colors, drop: readonly [number, number]): string {
  const [design, base, mark, density] = rolls(rand, 4);
  const color = pick(colors.towels, base);
  const second = contrastingColor(color, [pick(withoutColor(colors.towels, color), mark), colors.foam, colors.ink], 1.5);
  const fringe = lerpColor(color, colors.foam, 0.45);
  ctx.fillStyle = colors.shade;
  ctx.fillRect(-w / 2 + drop[0], -h / 2 + drop[1], w, h);
  ctx.fillStyle = fringe;
  ctx.fillRect(-w / 2 - 0.09, -h / 2 + 0.03, w + 0.18, h - 0.06);
  ctx.fillStyle = color;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.clip();
  ctx.fillStyle = second;
  const kind = Math.floor(design * colors.designs);
  if (kind === 0) {
    const n = 4 + Math.floor(density * 3);
    for (let i = 0; i < n; i++) ctx.fillRect(-w / 2 + ((i + 0.28) * w) / n, -h / 2, (w / n) * 0.45, h);
  } else if (kind === 1) {
    const n = 3 + Math.floor(density * 2);
    for (let i = 0; i < n; i++) ctx.fillRect(-w / 2, -h / 2 + ((i + 0.28) * h) / n, w, (h / n) * 0.42);
  } else if (kind === 2) {
    ctx.strokeStyle = second;
    ctx.lineWidth = h * 0.09;
    ctx.strokeRect(-w / 2 + h * 0.14, -h / 2 + h * 0.14, w - h * 0.28, h - h * 0.28);
  } else if (kind === 3) {
    const cell = h / 4;
    for (let i = 0; i * cell < w; i++) {
      for (let j = i % 2; j < 4; j += 2) ctx.fillRect(-w / 2 + i * cell, -h / 2 + j * cell, cell, cell);
    }
  } else if (kind === 4) {
    const cell = h / 3;
    for (let i = 0; i * cell < w; i++) {
      for (let j = 0; j < 3; j++) disc(ctx, -w / 2 + (i + 0.5) * cell, -h / 2 + (j + 0.5) * cell, cell * 0.26, cell * 0.26, second);
    }
  } else {
    ctx.beginPath();
    for (let x = -w / 2 - h; x < w / 2; x += h * 0.44) {
      ctx.moveTo(x, h / 2);
      ctx.lineTo(x + h, -h / 2);
      ctx.lineTo(x + h * 1.2, -h / 2);
      ctx.lineTo(x + h * 0.2, h / 2);
    }
    ctx.fill();
  }
  ctx.restore();
  return color;
}

function drawParasol(ctx: Ctx, r: number, rand: Rand, sun: number, colors: Colors) {
  const [first, second, ribRoll, turn] = rolls(rand, 4);
  const ribs = 8 + 2 * Math.floor(ribRoll * 2);
  const a = pick(colors.canopies, first);
  const b = contrastingColor(a, second < 0.6 ? [colors.foam, colors.ink] : [pick(withoutColor(colors.canopies, a), second), colors.foam, colors.ink], 1.5);
  ctx.save();
  ctx.rotate(turn * TAU);
  for (let i = 0; i < ribs; i++) {
    const [from, to] = [(i / ribs) * TAU, ((i + 1) / ribs) * TAU];
    const away = 0.5 - 0.5 * Math.cos((from + to) / 2 + turn * TAU - sun);
    ctx.fillStyle = lerpColor(i % 2 === 0 ? a : b, colors.ink, away * 0.2);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(from) * r, Math.sin(from) * r);
    ctx.quadraticCurveTo(Math.cos((from + to) / 2) * r * 0.95, Math.sin((from + to) / 2) * r * 0.95, Math.cos(to) * r, Math.sin(to) * r);
    ctx.closePath();
    ctx.fill();
  }
  disc(ctx, 0, 0, r * 0.09, r * 0.09, contrastingColor(a, [colors.ink, colors.foam], 1.6));
  ctx.restore();
}

function drawBall(ctx: Ctx, r: number, rand: Rand, drop: readonly [number, number], colors: Colors) {
  const [first, turn] = rolls(rand, 2);
  disc(ctx, drop[0] * 2.4, drop[1] * 2.4, r * 1.05, r, colors.shade);
  disc(ctx, 0, 0, r, r, colors.foam);
  const offset = Math.floor(first * colors.brights.length);
  for (let i = 0; i < 3; i++) {
    const a = turn * TAU + (i / 3) * TAU;
    ctx.fillStyle = colors.brights[(offset + i) % colors.brights.length];
    ctx.beginPath();
    ctx.moveTo(r * 0.14, r * 0.1);
    ctx.arc(0, 0, r, a, a + TAU / 6);
    ctx.closePath();
    ctx.fill();
  }
}

/** Little things left on the sand, in body units and about 0.5 across. */
function drawBelonging(ctx: Ctx, rand: Rand, drop: readonly [number, number], colors: Colors) {
  const [kind, colorRoll, otherRoll] = rolls(rand, 3);
  const color = pick(colors.brights, colorRoll);
  const other = contrastingColor(color, [pick(withoutColor(colors.brights, color), otherRoll), colors.foam, colors.ink], 1.5);
  const [dx, dy] = drop;
  if (kind < 0.26) {
    for (const side of [-1, 1]) {
      disc(ctx, side * 0.09 + dx, side * 0.17 + dy, 0.27, 0.12, colors.shade);
      disc(ctx, side * 0.09, side * 0.17, 0.27, 0.12, color);
      limb(ctx, [[side * 0.09 - 0.05, side * 0.17 - 0.09], [side * 0.09 + 0.13, side * 0.17], [side * 0.09 - 0.05, side * 0.17 + 0.09]], 0.045, other);
    }
  } else if (kind < 0.46) {
    drawBall(ctx, 0.36, rand, drop, colors);
  } else if (kind < 0.66) {
    // Bucket and spade.
    disc(ctx, dx * 2, dy * 2, 0.27, 0.27, colors.shade);
    disc(ctx, 0, 0, 0.27, 0.27, color);
    disc(ctx, 0, 0, 0.19, 0.19, lerpColor(color, colors.ink, 0.35));
    limb(ctx, [[-0.25, -0.1], [-0.36, 0.2], [0.02, 0.27]], 0.05, other);
    limb(ctx, [[0.42, -0.4], [0.42, 0.12]], 0.07, other);
    slab(ctx, 0.31, 0.1, 0.22, 0.28, 0.07, other);
  } else if (kind < 0.84) {
    // Bag with handles.
    slab(ctx, -0.33 + dx, -0.24 + dy, 0.66, 0.48, 0.08, colors.shade);
    slab(ctx, -0.33, -0.24, 0.66, 0.48, 0.08, color);
    slab(ctx, -0.33, -0.05, 0.66, 0.1, 0, other);
    limb(ctx, [[-0.16, -0.22], [-0.1, -0.42], [0.1, -0.42], [0.16, -0.22]], 0.055, other);
  } else {
    // Starfish.
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU;
      ctx.lineTo(Math.cos(a) * 0.36, Math.sin(a) * 0.36);
      ctx.quadraticCurveTo(Math.cos(a + 0.35) * 0.12, Math.sin(a + 0.35) * 0.12, Math.cos(a + TAU / 10) * 0.12, Math.sin(a + TAU / 10) * 0.12);
    }
    ctx.closePath();
    ctx.fill();
    for (let i = 0; i < 5; i++) disc(ctx, Math.cos((i / 5) * TAU) * 0.17, Math.sin((i / 5) * TAU) * 0.17, 0.035, 0.035, other);
  }
}

function drawSandcastle(ctx: Ctx, rand: Rand, drop: readonly [number, number], colors: Colors) {
  const flag = pick(colors.brights, rand());
  const wall = lerpColor(colors.wet, colors.ink, 0.14);
  disc(ctx, 0, 0, 0.86, 0.8, colors.wet);
  slab(ctx, -0.45 + drop[0] * 2, -0.45 + drop[1] * 2, 0.9, 0.9, 0.05, colors.shade);
  slab(ctx, -0.45, -0.45, 0.9, 0.9, 0.05, wall);
  slab(ctx, -0.3, -0.3, 0.6, 0.6, 0.04, colors.sand);
  for (const [x, y] of [[-0.42, -0.42], [0.42, -0.42], [0.42, 0.42], [-0.42, 0.42]]) {
    disc(ctx, x, y, 0.19, 0.19, wall);
    disc(ctx, x, y, 0.13, 0.13, colors.sand);
  }
  disc(ctx, 0, 0, 0.17, 0.17, wall);
  ctx.fillStyle = flag;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0.34, -0.2);
  ctx.lineTo(0.24, 0.1);
  ctx.closePath();
  ctx.fill();
}

/** Surfboard of about 3 by 0.8 body units. */
function drawBoard(ctx: Ctx, rand: Rand, drop: readonly [number, number] | null, colors: Colors) {
  const [first, second] = rolls(rand, 2);
  const color = pick(colors.brights, first);
  const stripe = contrastingColor(color, [pick(withoutColor(colors.brights, color), second), colors.foam, colors.ink], 1.5);
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(1.6, 0);
    ctx.bezierCurveTo(1.1, -0.46, -0.8, -0.5, -1.45, -0.2);
    ctx.quadraticCurveTo(-1.52, 0, -1.45, 0.2);
    ctx.bezierCurveTo(-0.8, 0.5, 1.1, 0.46, 1.6, 0);
    ctx.closePath();
  };
  if (drop) {
    ctx.save();
    ctx.translate(...drop);
    ctx.fillStyle = colors.shade;
    trace();
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = colors.foam;
  trace();
  ctx.fill();
  ctx.save();
  trace();
  ctx.clip();
  ctx.fillStyle = color;
  ctx.fillRect(-1.6, -0.6, 1.5, 1.2);
  ctx.fillStyle = stripe;
  ctx.fillRect(0.02, -0.6, 0.18, 1.2);
  limb(ctx, [[-1.5, 0], [1.6, 0]], 0.045, colors.ink);
  ctx.restore();
}

function drawRing(ctx: Ctx, r: number, color: string, colors: Colors) {
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? color : colors.foam;
    ctx.beginPath();
    ctx.arc(0, 0, r, (i / 8) * TAU, ((i + 1.03) / 8) * TAU);
    ctx.arc(0, 0, r * 0.48, ((i + 1.03) / 8) * TAU, (i / 8) * TAU, true);
    ctx.fill();
  }
}

// scheme-mode: semantic — sand from bg and the warmest colour, sea from the bluest, the rest for parasols and towels
export const beachDayOverhead: PatternGenerator = {
  name: 'beach-day-overhead',
  displayName: 'Beach Day Overhead',
  description:
    'Sunny summer beach from above: striped towels and parasols in small groups on warm sand, sunbathers, balls, sandals and sandcastles, a slanting foamy shoreline, and swimmers and surfers in turquoise sea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const crowd = getParam(options, paramDefs, 'crowd');
    const surf = getParam(options, paramDefs, 'surfLine');
    const towelMix = getParam(options, paramDefs, 'towelMix');
    const unit = Math.min(width, height) / granularity;

    const plan = forkRand(rand);
    const sandRand = forkRand(rand);
    const seaRand = forkRand(rand);
    const grainRand = forkRand(rand);

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const glow = (color: string) => contrastRatio(color, '#000000');
    const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
    const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
    const rich = pool.length > 2;
    const day = glow(bg) > 6;
    const blue = nearestHue(pool, 205);
    const land = withoutColor(pool, blue);
    const warm = rich ? nearestHue(land, 42) : palest;
    const sand = rich ? lerpColor(bg, day ? warm : lerpColor(warm, palest, 0.4), day ? 0.34 : 0.27) : day ? bg : lerpColor(bg, pool[0], 0.2);
    const ink = lerpColor(darkest, '#000000', 0.25);
    const foam = lerpColor(palest, '#ffffff', 0.5);
    const sea = (share: number, lightness: number) => (rich ? seaTone(blue, lightness - (day ? 0 : 12)) : lerpColor(bg, pool[0], share));
    const loud = land.filter((color) => contrastRatio(color, sand) >= 1.35);
    const brights = rich && loud.length > 0 ? loud : day ? [pool[0], lerpColor(bg, pool[0], 0.72)] : [pool[0], lerpColor(bg, pool[0], 0.7)];
    const lively = brights.filter((color) => rgbToHsl(...hexToRgb(color)).s > 20);
    const first = Math.floor(plan() * brights.length);
    const kinds = Math.max(1, Math.round(towelMix * brights.length));
    const tinted = rich && !hasWarmth([bg, ...fgColors]);
    const colors: Colors = {
      sand,
      grain: lerpColor(sand, day ? darkest : palest, 0.16),
      wet: lerpColor(sand, rich ? lerpColor(warm, darkest, 0.45) : pool[0], day ? 0.32 : 0.2),
      shallow: sea(day ? 0.3 : 0.34, 74),
      mid: sea(day ? 0.44 : 0.44, 62),
      deep: sea(day ? 0.58 : 0.56, 50),
      foam,
      ink,
      shade: withAlpha(lerpColor(darkest, '#000000', 0.3), day ? 0.24 : 0.42),
      skins: tinted
        ? [0.06, 0.24, 0.44, 0.64].map((share) => lerpColor(palest, darkest, share))
        : rich
          ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 32]] as const).map(([hue, s, l]) => rgbToHex(...hslToRgb(hue, s, l)))
          : [day ? lerpColor(bg, pool[0], 0.2) : foam],
      tinted,
      hairs: rich ? [ink, lerpColor(ink, warm, 0.3), lerpColor(warm, ink, 0.25)] : [ink],
      brights,
      canopies: lively.length > 1 ? lively : brights,
      towels: Array.from({ length: kinds }, (_, i) => brights[(first + i) % brights.length]),
      designs: Math.max(1, Math.round(towelMix * 6)),
    };

    // The coast crosses the picture on a slant; `surfLine` is the water's share of it.
    const oversample = getOversampleScale(options);
    const [side, tilt, lean] = [Math.floor(plan() * 4), plan(), plan()];
    const seaward = (side * Math.PI) / 2 + (tilt < 0.5 ? -1 : 1) * (0.17 + lean * 0.26);
    const [nx, ny] = [Math.cos(seaward), Math.sin(seaward)];
    const across = (side % 2 === 0 ? width : height) / oversample / unit;
    const shift = (0.5 - surf) * across;
    const phases = rolls(plan, 6).map((roll) => roll * TAU);
    const sunAngle = seaward + Math.PI * (0.6 + plan() * 0.8);
    const drop: readonly [number, number] = [-Math.cos(sunAngle) * 0.16, -Math.sin(sunAngle) * 0.16];
    /** The drop in the frame of something turned by `angle`. */
    const dropAt = (angle: number): readonly [number, number] => [
      drop[0] * Math.cos(angle) + drop[1] * Math.sin(angle),
      -drop[0] * Math.sin(angle) + drop[1] * Math.cos(angle),
    ];

    const reach = Math.hypot(width, height) / 2 / unit;
    const coast = (t: number) =>
      shift + 0.045 * Math.sin(t * 2.3 + phases[0]) + 0.026 * Math.sin(t * 5.1 + phases[1]) + 0.012 * Math.sin(t * 11 + phases[2]);
    const uneven = (t: number, k: number) =>
      0.5 + 0.25 * Math.sin(t * 6.1 + phases[k % 6] + k) + 0.25 * Math.sin(t * 13.7 + phases[(k + 2) % 6] * 2);
    const place = (s: number, t: number) => [nx * s - ny * t, ny * s + nx * t] as const;
    const offshore = (x: number, y: number) => nx * x + ny * y - coast(-ny * x + nx * y);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.fillStyle = colors.sand;
    ctx.fillRect(-reach, -reach, reach * 2, reach * 2);

    const stride = 0.022;
    const count = Math.ceil((reach * 2) / stride);
    const edge = (at: (t: number) => number, back = false) => {
      for (let i = 0; i <= count; i++) {
        const t = (back ? 1 : -1) * (reach - i * stride);
        const [x, y] = place(at(t), t);
        ctx.lineTo(x, y);
      }
    };
    const seaFrom = (at: (t: number) => number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      edge(at);
      ctx.lineTo(...place(reach * 2, reach));
      ctx.lineTo(...place(reach * 2, -reach));
      ctx.closePath();
      ctx.fill();
    };
    const strip = (from: (t: number) => number, to: (t: number) => number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      edge(from);
      edge(to, true);
      ctx.closePath();
      ctx.fill();
    };

    // Grains, dimples and footprints keep the empty sand alive.
    for (const item of tossLayout(grainRand, { width, height, granularity, gap: 0.006, tiers: [{ radius: 0.022, jitter: 0.4, fill: 0.5 }] })) {
      const [x, y] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit];
      if (offshore(x, y) > -0.12) continue;
      const [kind, size] = rolls(item.rand, 2);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(item.rotation);
      if (kind < 0.6) for (let i = 0; i < 3; i++) disc(ctx, (i - 1) * 0.011, (i % 2) * 0.007, 0.0016 + size * 0.0012, 0.0016 + size * 0.0012, colors.grain);
      else for (let i = 0; i < 4; i++) disc(ctx, (i - 1.5) * 0.017, i % 2 === 0 ? 0.004 : -0.004, 0.0052, 0.0026, colors.grain);
      ctx.restore();
    }

    strip((t) => coast(t) - 0.1 - 0.035 * uneven(t, 1), (t) => coast(t) + 0.02, colors.wet);
    seaFrom(coast, colors.shallow);
    seaFrom((t) => coast(t * 0.92 + 0.3) + 0.2 + 0.05 * uneven(t * 0.6, 2), colors.mid);
    seaFrom((t) => coast(t * 0.85 - 0.4) + 0.46 + 0.08 * uneven(t * 0.5, 3), colors.deep);

    // Breakers come and go along the coast; the last one runs up the sand.
    for (const [distance, weight, k] of [[0.36, 0.034, 4], [0.17, 0.042, 5]]) {
      const crest = (t: number) => coast(t * 0.96 + distance) + distance;
      const full = (t: number) => weight * Math.max(0, uneven(t * 0.55, k) * 1.5 - 0.35);
      strip((t) => crest(t) - full(t) * 0.55, (t) => crest(t) + full(t) * 0.45 * (0.6 + uneven(t * 2.2, k)), colors.foam);
      strip((t) => crest(t) + full(t) * 1.15, (t) => crest(t) + full(t) * 1.4 + 0.002, withAlpha(colors.foam, 0.6));
    }
    strip((t) => coast(t) - 0.02 - 0.018 * uneven(t * 1.4, 0), (t) => coast(t) + 0.02 + 0.034 * uneven(t * 1.9, 3), colors.foam);
    strip((t) => coast(t) - 0.062 - 0.02 * uneven(t * 1.1, 2), (t) => coast(t) - 0.057 - 0.02 * uneven(t * 1.1, 2), withAlpha(colors.foam, 0.75));
    for (let i = Math.floor(-reach / 0.034); i * 0.034 < reach; i++) {
      const t = i * 0.034;
      const hole = uneven(t * 4.3, 1);
      disc(ctx, ...place(coast(t) + 0.004 + 0.014 * uneven(t * 3.1, 4), t), 0.0035 + hole * 0.006, 0.0035 + hole * 0.005, colors.shallow);
      disc(ctx, ...place(coast(t) + 0.055 + 0.022 * uneven(t * 2.7, 5), t), 0.002 + hole * 0.005, 0.002 + hole * 0.004, colors.foam);
    }

    const inBody = (item: TossItem, turn: number, draw: () => void) => {
      ctx.save();
      ctx.translate((item.x - width / 2) / unit, (item.y - height / 2) / unit);
      ctx.rotate(turn);
      ctx.scale(BODY, BODY);
      draw();
      ctx.restore();
    };
    const offshoreAt = (x: number, y: number) => offshore((x - width / 2) / unit, (y - height / 2) / unit);

    for (const item of tossLayout(seaRand, {
      width,
      height,
      granularity,
      gap: 0.012,
      accept: (x, y, r) => offshoreAt(x, y) > r / unit + 0.03,
      tiers: [
        { radius: 0.105, jitter: 0.1, fill: 0.25 + crowd * 0.6 },
        { radius: 0.05, jitter: 0.1, fill: 0.1 + crowd * 0.5 },
        { radius: 0.03, jitter: 0.2, fill: 0.7 },
      ],
    })) {
      const own = item.rand;
      const [kind, turn, pose, brave] = rolls(own, 4);
      const who = standOut(somebody(own, colors), item.tier === 1 ? colors.mid : colors.foam, colors);
      // Few people swim far out.
      if (item.tier < 2 && offshoreAt(item.x, item.y) > 0.5 + brave * brave * 2.6) continue;
      const shadow = withAlpha(lerpColor(colors.deep, colors.ink, 0.5), 0.35);
      if (item.tier === 2) {
        inBody(item, seaward + Math.PI / 2 + (turn - 0.5) * 0.5, () => {
          ctx.strokeStyle = withAlpha(colors.foam, 0.6);
          ctx.lineCap = 'round';
          ctx.lineWidth = 0.055;
          for (const [x, y, w] of [[-0.12, -0.08, 0.3], [0.14, 0.1, 0.2]]) {
            ctx.beginPath();
            ctx.moveTo(x - w, y);
            ctx.quadraticCurveTo(x - w / 2, y - 0.13, x, y);
            ctx.quadraticCurveTo(x + w / 2, y + 0.13, x + w, y);
            ctx.stroke();
          }
        });
      } else if (item.tier === 1) {
        // Bathing: head and arms above the water, ripples around.
        inBody(item, turn * TAU, () => {
          ctx.strokeStyle = colors.foam;
          ctx.lineCap = 'round';
          for (const [r, w, open] of [[0.52, 0.07, 0.5], [0.68, 0.045, 1.4]]) {
            ctx.lineWidth = w;
            ctx.beginPath();
            ctx.ellipse(0, 0, r, r * 0.92, 0, open, open + 4.4);
            ctx.stroke();
          }
          if (kind < 0.35) drawRing(ctx, 0.5, who.suit, colors);
          limb(ctx, [[0, -0.3], [0.3, -0.42], [0.42, -0.22]], 0.16, who.skin);
          limb(ctx, [[0, 0.3], [0.3, 0.42], [0.42, 0.22]], 0.16, who.skin);
          disc(ctx, 0, 0, 0.2, 0.38, who.skin);
          disc(ctx, 0.05, 0, 0.23, 0.22, kind > 0.7 ? who.suit : who.hair);
        });
      } else if (kind < 0.5) {
        inBody(item, seaward + Math.PI + (turn - 0.5) * 1.1, () => {
          ctx.translate(drop[0], 0.16);
          ctx.fillStyle = shadow;
          ctx.beginPath();
          ctx.ellipse(0, 0, 1.5, 0.4, 0, 0, TAU);
          ctx.fill();
          ctx.translate(-drop[0], -0.16);
          for (const s of [-1, 1]) limb(ctx, [[-0.6, s * 0.52], [-1.4, s * 0.66], [-1.95, s * 0.6]], 0.06, colors.foam);
          drawBoard(ctx, own, null, colors);
          ctx.translate(0.5, 0);
          drawLying(ctx, who, 'paddle', 2, false, colors);
        });
      } else {
        inBody(item, turn * TAU, () => {
          const onFloat = standOut({ ...who, suit: who.trim, trim: who.suit }, who.suit, colors);
          const striped = contrastingColor(who.suit, [colors.foam, colors.ink], 1.5);
          slab(ctx, -1.5 + drop[0], -0.55 + 0.12, 2.6, 1.1, 0.25, shadow);
          slab(ctx, -1.5, -0.55, 2.6, 1.1, 0.25, who.suit);
          for (let i = 0; i < 5; i++) slab(ctx, -0.95 + i * 0.4, -0.55, 0.16, 1.1, 0, striped);
          slab(ctx, 0.62, -0.46, 0.4, 0.92, 0.18, lerpColor(who.suit, colors.ink, 0.25));
          ctx.save();
          ctx.translate(0.55, 0);
          drawLying(ctx, onFloat, pose < 0.5 ? 'head' : 'sides', Math.floor(pose * 3), true, colors);
          ctx.restore();
        });
      }
    }

    // People settle in small parties that share a direction, with free sand between them.
    const facing = sunAngle + Math.PI + (plan() - 0.5) * 0.5;
    const parasols: (() => void)[] = [];
    const items = tossLayout(sandRand, {
      width,
      height,
      granularity,
      gap: 0.018,
      accept: (x, y, r) => offshoreAt(x, y) < -(r / unit + (r / unit > 0.06 ? 0.05 : 0.075)),
      tiers: [
        { radius: 0.215, jitter: 0.06, fill: 0.3 + crowd * 0.7 },
        { radius: 0.118, jitter: 0.06, fill: 0.15 + crowd * 0.75 },
        { radius: 0.05, jitter: 0.12, fill: 0.25 + crowd * 0.55 },
      ],
    });
    for (const item of items) {
      const own = item.rand;
      const [kind, turnRoll, flip, pose] = rolls(own, 4);
      const turn = facing + (turnRoll - 0.5) * (item.tier === 0 ? 0.7 : 1.3);
      const local = dropAt(turn);
      const spread = item.r / unit / BODY;
      const mirror = flip < 0.5 ? -1 : 1;
      const at = (x: number, y: number, angle: number, draw: (drops: readonly [number, number]) => void) => {
        ctx.save();
        ctx.translate(x, y * mirror);
        ctx.rotate(angle);
        draw(dropAt(turn + angle));
        ctx.restore();
      };
      /** A towel with somebody on it, unless they have gone for a swim. */
      const spot = (x: number, y: number, angle: number, away = 0.22) =>
        at(x, y, angle, (drops) => {
          const [gone, arms, legs, up] = rolls(own, 4);
          const guest = somebody(own, colors);
          const cloth = drawTowel(ctx, 2.9, 1.28, own, colors, [drops[0] * 0.7, drops[1] * 0.7]);
          if (gone < away) return;
          const who = standOut(guest, cloth, colors);
          ctx.translate(0.76, 0);
          const faceUp = up < 0.55;
          drawLying(ctx, who, faceUp ? (arms < 0.5 ? 'head' : 'sides') : 'folded', Math.floor(legs * 3), faceUp, colors);
        });
      const parasol = (x: number, y: number, r: number) => {
        const parasolRand = forkRand(own);
        disc(ctx, x + local[0] * 5, y * mirror + local[1] * 5, r, r, colors.shade);
        parasols.push(() =>
          inBody(item, turn, () => {
            ctx.translate(x, y * mirror);
            drawParasol(ctx, r, parasolRand, sunAngle + Math.PI - turn, colors);
          }),
        );
      };
      inBody(item, turn, () => {
        if (item.tier === 0) {
          if (kind < 0.36) {
            spot(-0.35, -0.95, 0.06);
            spot(-0.25, 0.62, -0.05);
            at(-1.9, 1.95, 0.4, (d) => drawBelonging(ctx, own, d, colors));
            at(1.1, 1.75, 1.2, (d) => drawBelonging(ctx, own, d, colors));
            parasol(1.25, -0.2, 1.35);
          } else if (kind < 0.62) {
            // A family on one big blanket.
            at(-0.2, 0, 0.03, (d) => {
              const cloth = drawTowel(ctx, 3.7, 3, own, colors, d);
              ctx.translate(0.75, -0.85);
              drawLying(ctx, standOut(somebody(own, colors), cloth, colors), 'head', 1, true, colors);
              ctx.translate(0, 1.15);
              drawLying(ctx, standOut(somebody(own, colors), cloth, colors), 'folded', 0, false, colors);
            });
            at(-0.7, 2.15, 0.5, (d) => drawSandcastle(ctx, own, d, colors));
            at(1.05, 2.05, 2.4, (d) => {
              ctx.scale(0.8, 0.8);
              drawStanding(ctx, standOut(somebody(own, colors), colors.sand, colors), 1, d.map((v) => v * 4) as [number, number], colors);
            });
            parasol(1.35, -1.25, 1.25);
          } else if (kind < 0.84) {
            spot(-0.1, -1.55, 0.05);
            spot(-0.3, 0, -0.04);
            spot(0, 1.55, 0.08);
            at(2.05, 0.6, 0.3, (d) => drawBelonging(ctx, own, d, colors));
            parasol(1.5, -0.85, 1.15);
          } else {
            // A game of catch.
            const long = (d: readonly [number, number]) => d.map((v) => v * 5) as [number, number];
            at(-1.75, -0.9, 0.5, (d) => drawStanding(ctx, standOut(somebody(own, colors), colors.sand, colors), 1, long(d), colors));
            at(1.7, 1, Math.PI + 0.45, (d) => drawStanding(ctx, standOut(somebody(own, colors), colors.sand, colors), -1, long(d), colors));
            at(0.1, -0.35, 0, (d) => drawBall(ctx, 0.4, own, d, colors));
            at(-0.9, 1.6, 0.2, (d) => drawBelonging(ctx, own, d, colors));
            at(1.3, -1.4, 0.9, (d) => drawBelonging(ctx, own, d, colors));
          }
        } else if (item.tier === 1) {
          if (kind < 0.6) spot(0, 0, 0, 0.3);
          else if (kind < 0.82) {
            at(-0.1, 0.3, 0.1, (d) => {
              drawTowel(ctx, 2.7, 1.2, own, colors, d);
            });
            parasol(0.25, -0.15, Math.min(1.25, spread * 0.8));
          } else {
            at(0, -0.45, 0.12, (d) => drawBoard(ctx, own, d, colors));
            at(-0.1, 0.55, 0.02, (d) => drawBoard(ctx, own, d, colors));
          }
        } else if (kind < 0.8) {
          ctx.rotate(pose * TAU);
          drawBelonging(ctx, own, dropAt(turn + pose * TAU), colors);
        } else {
          ctx.rotate(pose * TAU);
          drawStanding(ctx, standOut(somebody(own, colors), colors.sand, colors), 1, dropAt(turn + pose * TAU).map((v) => v * 5) as [number, number], colors);
        }
      });
    }
    parasols.forEach((draw) => draw());
    ctx.restore();
  },
};
