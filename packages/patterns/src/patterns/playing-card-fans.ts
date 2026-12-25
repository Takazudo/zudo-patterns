import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, nearestHue, tossLayout, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cardSize', label: 'Card Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fanSpread', label: 'Fan Spread', min: 40, max: 130, step: 5, defaultValue: 80 },
  { type: 'slider', key: 'backMix', label: 'Backs Showing', min: 0.15, max: 0.85, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Shape = readonly Point[];

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

/** Puts a place on the card (half height 1, half width `HALF`) into the drawing. A falling card is bent here. */
type Bend = (u: number, v: number) => Point;

interface Deck {
  ctx: Ctx;
  /** Half the height of a card in pixels. */
  px: number;
  paper: string;
  edge: string;
  shade: string;
  red: string;
  black: string;
  back: Tone;
  mark: string;
  accent: string;
  design: number;
  bend: Bend;
}

interface Card {
  suit: number;
  /** 1 to 10. */
  rank: number;
  face: boolean;
}

const HALF = 0.69;
const flat: Bend = (x, y) => ({ x, y });

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

// ── Shapes as points, so that a card can bend with everything printed on it ─

function cubic(from: Point, a: Point, b: Point, to: Point, steps = 7): Point[] {
  return Array.from({ length: steps }, (_, i) => {
    const t = (i + 1) / steps;
    const s = 1 - t;
    return {
      x: s ** 3 * from.x + 3 * s * s * t * a.x + 3 * s * t * t * b.x + t ** 3 * to.x,
      y: s ** 3 * from.y + 3 * s * s * t * a.y + 3 * s * t * t * b.y + t ** 3 * to.y,
    };
  });
}

/** A closed outline from cubic curves given as rows of three points. */
function curved(start: [number, number], ...curves: [number, number, number, number, number, number][]): Point[] {
  let from: Point = { x: start[0], y: start[1] };
  return curves.flatMap(([ax, ay, bx, by, x, y]) => {
    const part = cubic(from, { x: ax, y: ay }, { x: bx, y: by }, { x, y });
    from = { x, y };
    return part;
  });
}

const ring = (x: number, y: number, r: number, count = 16): Point[] =>
  Array.from({ length: count }, (_, i) => ({ x: x + Math.cos((i / count) * TAU) * r, y: y + Math.sin((i / count) * TAU) * r }));

const HEART: Shape[] = [
  curved([0, 0.95], [-1.3, 0.12, -1.08, -0.86, -0.48, -0.86], [-0.2, -0.86, -0.04, -0.68, 0, -0.46], [0.04, -0.68, 0.2, -0.86, 0.48, -0.86], [1.08, -0.86, 1.3, 0.12, 0, 0.95]),
];
const DIAMOND: Shape[] = [
  curved([0, -1], [0.2, -0.6, 0.46, -0.26, 0.76, 0], [0.46, 0.26, 0.2, 0.6, 0, 1], [-0.2, 0.6, -0.46, 0.26, -0.76, 0], [-0.46, -0.26, -0.2, -0.6, 0, -1]),
];
const SPADE: Shape[] = [
  curved([0, -0.98], [0.24, -0.5, 1.02, -0.2, 0.92, 0.34], [0.84, 0.72, 0.3, 0.7, 0.1, 0.36], [0.12, 0.66, 0.2, 0.84, 0.4, 0.96], [0.2, 0.96, -0.2, 0.96, -0.4, 0.96], [-0.2, 0.84, -0.12, 0.66, -0.1, 0.36], [-0.3, 0.7, -0.84, 0.72, -0.92, 0.34], [-1.02, -0.2, -0.24, -0.5, 0, -0.98]),
];
const CLUB: Shape[] = [
  ring(0, -0.48, 0.45),
  ring(-0.5, 0.2, 0.45),
  ring(0.5, 0.2, 0.45),
  curved([-0.24, -0.2], [0, -0.24, 0, -0.24, 0.24, -0.2], [0.1, 0.2, 0.14, 0.76, 0.42, 0.96], [0.2, 0.96, -0.2, 0.96, -0.42, 0.96], [-0.14, 0.76, -0.1, 0.2, -0.24, -0.2]),
];
const SUITS = [HEART, SPADE, DIAMOND, CLUB];

function outline(inset: number, corner: number): Point[] {
  const [w, h] = [HALF - inset, 1 - inset];
  return [[1, -1, -0.25], [1, 1, 0], [-1, 1, 0.25], [-1, -1, 0.5]].flatMap(([sx, sy, turn]) => {
    const [cx, cy] = [sx * (w - corner), sy * (h - corner)];
    const arc = Array.from({ length: 5 }, (_, i) => ({ x: cx + Math.cos((turn + i / 16) * TAU) * corner, y: cy + Math.sin((turn + i / 16) * TAU) * corner }));
    // Points along the edge let it bend.
    const last = arc[4];
    const next = sx === sy ? { x: -sx * (w - corner), y: last.y } : { x: last.x, y: -sy * (h - corner) };
    return [...arc, ...Array.from({ length: 6 }, (_, i) => ({ x: last.x + ((next.x - last.x) * (i + 1)) / 7, y: last.y + ((next.y - last.y) * (i + 1)) / 7 }))];
  });
}

const CARD = outline(0, 0.13);
const PANEL = outline(0.085, 0.075);
const FRAME = outline(0.15, 0.045);

function trace({ ctx, bend }: Pick<Deck, 'ctx' | 'bend'>, points: Shape, close = true) {
  points.forEach(({ x, y }, i) => {
    const place = bend(x, y);
    if (i === 0) ctx.moveTo(place.x, place.y);
    else ctx.lineTo(place.x, place.y);
  });
  if (close) ctx.closePath();
}

function fill(deck: Pick<Deck, 'ctx' | 'bend'>, color: string, shapes: readonly Shape[]) {
  deck.ctx.fillStyle = color;
  for (const shape of shapes) {
    deck.ctx.beginPath();
    trace(deck, shape);
    deck.ctx.fill();
  }
}

function line(deck: Pick<Deck, 'ctx' | 'bend'>, color: string, width: number, shapes: readonly Shape[], close = false) {
  const { ctx } = deck;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const shape of shapes) trace(deck, shape, close);
  ctx.stroke();
}

const moved = (shapes: readonly Shape[], x: number, y: number, size: number, turn = 0): Point[][] => {
  const [c, s] = [Math.cos(turn) * size, Math.sin(turn) * size];
  return shapes.map((shape) => shape.map((p) => ({ x: x + p.x * c - p.y * s, y: y + p.x * s + p.y * c })));
};

// ── Faces ───────────────────────────────────────────────────────────────────

const [SIDE, END] = [0.285, 0.64];
const sides = (y: number): [number, number][] => [[-SIDE, y], [SIDE, y]];
const FOUR = [...sides(-END), ...sides(END)];
const SIX = [...FOUR, ...sides(0)];
const EIGHT = [...FOUR, ...sides(-END / 3), ...sides(END / 3)];

/** The usual places of the pips, from ace to ten. */
const PIPS: readonly (readonly [number, number][])[] = [
  [[0, 0]],
  [[0, -END], [0, END]],
  [[0, -END], [0, 0], [0, END]],
  FOUR,
  [...FOUR, [0, 0]],
  SIX,
  [...SIX, [0, -END / 2]],
  [...SIX, [0, -END / 2], [0, END / 2]],
  [...EIGHT, [0, 0]],
  [...EIGHT, [0, (-END * 2) / 3], [0, (END * 2) / 3]],
];

function drawFace(deck: Deck, { suit, rank }: Card) {
  const { px, paper } = deck;
  const color = suit % 2 === 0 ? deck.red : deck.black;
  const shape = SUITS[suit];
  if (rank === 1) {
    fill(deck, color, moved(shape, 0, 0, 0.37));
    if (px > 26) fill(deck, paper, moved(shape, 0, suit % 2 ? 0.03 : -0.01, 0.13));
  } else {
    const size = rank > 8 ? 0.148 : 0.168;
    for (const [x, y] of PIPS[rank - 1]) fill(deck, color, moved(shape, x, y, size, y > 0.01 ? Math.PI : 0));
  }
  if (px < 20) return;
  fill(deck, color, [...moved(shape, -0.55, -0.83, 0.075), ...moved(shape, 0.55, 0.83, 0.075, Math.PI)]);
}

// ── Backs ───────────────────────────────────────────────────────────────────

const strip = (x0: number, y0: number, x1: number, y1: number, steps = 8): Point[] =>
  Array.from({ length: steps + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps }));

const petal = (x: number, y: number, turn: number, long: number, wide: number): Point[] =>
  Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * TAU;
    const [u, v] = [(0.5 + Math.cos(a) * 0.5) * long, Math.sin(a) * wide * (0.6 + 0.4 * Math.cos(a))];
    return { x: x + u * Math.cos(turn) - v * Math.sin(turn), y: y + u * Math.sin(turn) + v * Math.cos(turn) };
  });

const star = (x: number, y: number, r: number, points: number, inner = 0.42): Point[] =>
  Array.from({ length: points * 2 }, (_, i) => {
    const turn = (i / (points * 2)) * TAU - Math.PI / 2;
    const reach = i % 2 ? r * inner : r;
    return { x: x + Math.cos(turn) * reach, y: y + Math.sin(turn) * reach };
  });

const lattice = (deck: Deck) => {
  const lines: Point[][] = [];
  for (let i = -5; i <= 5; i++) {
    const x = i * 0.27;
    lines.push(strip(x - 0.95, -0.95, x + 0.95, 0.95, 14), strip(x + 0.95, -0.95, x - 0.95, 0.95, 14));
  }
  line(deck, deck.mark, 0.032, lines);
  const studs: Point[][] = [];
  for (let row = -6; row <= 6; row++) for (let i = -2; i <= 2; i++) studs.push(star((i + (row & 1 ? 0 : 0.5)) * 0.27, row * 0.135, 0.056, 4, 0.6));
  fill(deck, deck.accent, studs);
};

const scales = (deck: Deck) => {
  const r = 0.18;
  for (let row = -6; row <= 7; row++) {
    for (let i = -2; i <= 2; i++) {
      const [x, y] = [(i + (row & 1 ? 0.5 : 0)) * r * 2, row * r * 0.92];
      const top = (reach: number) => Array.from({ length: 11 }, (_, k) => ({ x: x + Math.cos(Math.PI + (k / 10) * Math.PI) * reach, y: y + Math.sin(Math.PI + (k / 10) * Math.PI) * reach }));
      fill(deck, deck.mark, [top(r)]);
      fill(deck, deck.back.mid, [top(r * 0.8)]);
      fill(deck, deck.accent, [top(r * 0.42)]);
    }
  }
};

const medallion = (deck: Deck) => {
  const flower = (x: number, y: number, r: number) => {
    fill(deck, deck.mark, Array.from({ length: 10 }, (_, i) => petal(x, y, (i / 10) * TAU, r, r * 0.26)));
    fill(deck, deck.back.mid, [ring(x, y, r * 0.42)]);
    fill(deck, deck.accent, [ring(x, y, r * 0.3)]);
  };
  line(deck, deck.mark, 0.026, [ring(0, 0, 0.46, 30)], true);
  flower(0, 0, 0.38);
  for (const y of [-0.85, 0.85]) {
    line(deck, deck.mark, 0.026, [ring(0, y, 0.31, 26)], true);
    flower(0, y, 0.24);
  }
  fill(deck, deck.accent, [-1, 1].flatMap((sx) => [-1, 1].map((sy) => star(sx * 0.42, sy * 0.45, 0.075, 4, 0.4))));
};

const chevrons = (deck: Deck) => {
  const zig = (y: number): Point[] => Array.from({ length: 9 }, (_, i) => ({ x: (i - 4) * 0.15, y: y + (i % 2 ? 0.075 : -0.075) }));
  for (let row = -6; row <= 6; row++) line(deck, row & 1 ? deck.accent : deck.mark, 0.052, [zig(row * 0.145)]);
};

const stars = (deck: Deck) => {
  const [big, small]: [Point[][], Point[][]] = [[], []];
  for (let row = -3; row <= 3; row++) {
    for (let i = -2; i <= 2; i++) {
      big.push(star((i + (row & 1 ? 0.5 : 0)) * 0.36, row * 0.29, 0.105, 5));
      small.push(ring((i + (row & 1 ? 0 : 0.5)) * 0.36, row * 0.29, 0.032, 8));
    }
  }
  fill(deck, deck.mark, big);
  fill(deck, deck.accent, small);
};

const vine = (deck: Deck) => {
  const stem: Point[] = Array.from({ length: 25 }, (_, i) => ({ x: Math.sin((i / 24) * TAU) * 0.17, y: (i / 24) * 1.9 - 0.95 }));
  line(deck, deck.mark, 0.034, [stem]);
  const leaves: Point[][] = [];
  const buds: Point[][] = [];
  for (let i = 0; i < 9; i++) {
    const { x, y } = stem[1 + i * 2.75 - ((1 + i * 2.75) % 1)];
    const side = i % 2 ? 1 : -1;
    leaves.push(petal(x, y, side > 0 ? -0.55 : Math.PI + 0.55, 0.32, 0.085));
    buds.push(ring(x - side * 0.2, y - 0.02, 0.05, 10));
  }
  fill(deck, deck.mark, leaves);
  fill(deck, deck.accent, buds);
};

const BACKS = [lattice, scales, medallion, chevrons, stars, vine];

function drawBack(deck: Deck) {
  const { ctx, px, back, mark, design } = deck;
  fill(deck, back.mid, [PANEL]);
  if (px < 15) {
    fill(deck, mark, [star(0, 0, 0.42, 4, 0.55), star(0, -0.62, 0.17, 4, 0.55), star(0, 0.62, 0.17, 4, 0.55)]);
    return;
  }
  ctx.save();
  ctx.beginPath();
  trace(deck, FRAME);
  ctx.clip();
  BACKS[design](deck);
  ctx.restore();
  line(deck, mark, 0.024, [FRAME], true);
}

// ── Cards ───────────────────────────────────────────────────────────────────

function drawCard(deck: Deck, card: Card) {
  const { px, paper, edge } = deck;
  fill(deck, paper, [CARD]);
  line(deck, edge, Math.max(0.02, 0.9 / px), [CARD], true);
  if (card.face) drawFace(deck, card);
  else drawBack(deck);
}

/** A shadow that falls to the lower right whatever the turn of the card. */
function cardShadow(deck: Deck, turn: number, reach: number, alpha: number) {
  const { ctx } = deck;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(reach * (0.5 * Math.cos(turn) + Math.sin(turn)), reach * (Math.cos(turn) - 0.5 * Math.sin(turn)));
  fill(deck, deck.shade, [CARD]);
  ctx.restore();
}

/** Cards of a hand: a run in one suit, or a mixed hand without doubles. */
function deal(count: number, rolls: readonly number[], face: boolean): Card[] {
  const [run, start, step] = rolls;
  const first = Math.floor(start * 40);
  if (run < 0.42) {
    const low = 1 + Math.floor(start * (11 - count));
    return Array.from({ length: count }, (_, i) => ({ suit: Math.floor(step * 4), rank: low + i, face }));
  }
  const stride = pick([7, 11, 13, 17, 19, 23], step);
  return Array.from({ length: count }, (_, i) => {
    const index = (first + i * stride) % 40;
    return { suit: Math.floor(index / 10), rank: (index % 10) + 1, face };
  });
}

/** A coloured mat under an open hand, so that pale cards stand out on pale paper. */
function drawMat({ ctx, px, back, mark, paper }: Deck, turn: number, style: number) {
  ctx.save();
  ctx.rotate(-turn);
  const disc = (color: string, r: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fill();
  };
  if (style < 0.5) {
    const rays = 18;
    disc(back.mid, 0.98);
    ctx.fillStyle = lerpColor(back.mid, paper, 0.24);
    ctx.beginPath();
    for (let i = 0; i < rays; i++) {
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 0.98, (i / rays) * TAU, ((i + 0.5) / rays) * TAU);
    }
    ctx.fill();
  } else {
    const lobes = 24;
    ctx.fillStyle = back.mid;
    ctx.beginPath();
    for (let i = 0; i < lobes; i++) ctx.arc(Math.cos((i / lobes) * TAU) * 0.9, Math.sin((i / lobes) * TAU) * 0.9, 0.12, 0, TAU);
    ctx.fill();
    disc(back.mid, 0.92);
    if (px > 30) {
      ctx.strokeStyle = mark;
      ctx.lineWidth = Math.max(0.014, 0.9 / px);
      ctx.beginPath();
      ctx.arc(0, 0, 0.86, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawFan(deck: Deck, cards: readonly Card[], spread: number, turn: number) {
  const { ctx } = deck;
  const half = spread / 2;
  // How far the outer corners reach from the hand that holds the fan, in card units.
  const across = HALF * Math.cos(half) + 2.36 * Math.sin(half);
  const below = HALF * Math.sin(half) - 0.36 * Math.cos(half);
  const size = Math.min(0.64, 1.14 / across);
  const arm = 1.36 * size;
  const count = cards.length;
  const drop = (size * (2.36 - below)) / 2;
  cards.forEach((card, i) => {
    const lean = count > 1 ? (i / (count - 1) - 0.5) * spread : 0;
    ctx.save();
    ctx.translate(0, drop);
    ctx.rotate(lean);
    ctx.translate(0, -arm);
    ctx.scale(size, size);
    const here = { ...deck, px: deck.px * size };
    cardShadow(here, turn + lean, i === 0 ? 0.13 : 0.06, i === 0 ? 0.2 : 0.17);
    drawCard(here, card);
    ctx.restore();
  });
}

function drawStack(deck: Deck, cards: readonly Card[], turn: number, neat: boolean, rolls: readonly number[]) {
  const { ctx } = deck;
  const size = 0.74;
  const layers = neat ? 6 : cards.length;
  for (let i = 0; i < layers; i++) {
    const top = i === layers - 1;
    ctx.save();
    if (neat) ctx.translate(((layers - 1) / 2 - i) * 0.026, ((layers - 1) / 2 - i) * 0.04);
    else ctx.translate((rolls[i] - 0.5) * 0.26, (rolls[i + 1] - 0.5) * 0.2);
    const lean = neat ? (top ? 0.1 : 0) : (i - (layers - 1) / 2) * 0.42 + (rolls[i + 2] - 0.5) * 0.2;
    ctx.rotate(lean);
    ctx.scale(size, size);
    const here = { ...deck, px: deck.px * size };
    if (i === 0 || !neat || top) cardShadow(here, turn + lean, i === 0 ? 0.14 : 0.06, 0.18);
    if (neat && !top) {
      fill(here, here.paper, [CARD]);
      line(here, here.edge, Math.max(0.022, 0.9 / here.px), [CARD], true);
    } else drawCard(here, cards[i % cards.length]);
    ctx.restore();
  }
}

/** One card in the air: bent along its length and tipped away. */
function drawFalling(deck: Deck, card: Card, turn: number, rolls: readonly number[]) {
  const { ctx } = deck;
  const curl = 0.42 + rolls[0] * 0.4;
  const side = rolls[1] < 0.5 ? -1 : 1;
  const [tip, narrow] = [0.86 + rolls[2] * 0.1, 0.72 + rolls[3] * 0.24];
  const bend: Bend = (u, v) => {
    const along = Math.sin(v * curl) / curl;
    const lift = (1 - Math.cos(v * curl)) / curl;
    return { x: u * narrow * (1 + v * 0.05) + side * (lift * 0.86 - 0.12), y: along * tip - u * side * 0.12 };
  };
  const size = 0.86;
  ctx.save();
  ctx.scale(size, size);
  const here = { ...deck, px: deck.px * size, bend };
  cardShadow(here, turn, 0.24, 0.1);
  cardShadow(here, turn, 0.19, 0.1);
  drawCard(here, card);
  // The far half turns out of the light.
  ctx.beginPath();
  trace(here, CARD);
  ctx.clip();
  ctx.fillStyle = deck.shade;
  for (const [from, alpha] of [[0.24, 0.07], [0.6, 0.08]]) {
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    trace(here, [...strip(-HALF - 0.1, from, HALF + 0.1, from), { x: HALF + 0.1, y: 1.1 }, { x: -HALF - 0.1, y: 1.1 }]);
    ctx.fill();
  }
  ctx.restore();
}

// scheme-mode: semantic — paper and black suits from the lightest and darkest colours, red suits from the closest hue, backs from fgColors
export const playingCardFans: PatternGenerator = {
  name: 'playing-card-fans',
  displayName: 'Playing Card Fans',
  description:
    'Hands of playing cards spread in fans, bent cards that fall through the air and small stacks, with hearts, spades, clubs and diamonds from ace to ten and six patterned backs. Card game, casino, magic.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cardSize = getParam(options, paramDefs, 'cardSize');
    const spread = (getParam(options, paramDefs, 'fanSpread') / 360) * TAU;
    const backMix = getParam(options, paramDefs, 'backMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = withoutColor(visible.length ? visible : fgColors, bg);
    const onPaper = (color: string, ratio: number) => {
      let result = color;
      for (let i = 0; i < 6 && contrastRatio(result, pale) < ratio; i++) result = lerpColor(result, ink, 0.16);
      return result;
    };
    const strong = pool.filter((color) => rgbToHsl(...hexToRgb(color)).s >= 30 && contrastRatio(color, pale) >= 1.3);
    const vivid = strong.length ? strong : pool;
    const warmest = onPaper(nearestHue(vivid, 2), 2.4);
    const red = contrastRatio(warmest, ink) < 1.8 ? lerpColor(warmest, pale, 0.42) : warmest;
    const backs = pool.filter((color) => contrastRatio(color, pale) >= 1.6);
    const dyes = backs.length ? [...new Set(backs)] : [onPaper(pool[0], 2)];
    const tones = (dyes.length < 3 ? dyes.flatMap((color) => [color, lerpColor(color, pale, 0.34)]) : dyes).map(
      (mid): Tone => ({ mid, light: lerpColor(mid, pale, 0.5), deep: lerpColor(mid, ink, 0.4) }),
    );
    const shade = contrastRatio(ink, bg) < 1.25 ? '#000000' : ink;
    const base = { ctx, paper: pale, edge: lerpColor(pale, ink, bg === pale ? 0.42 : 0.3), shade, red, black: ink, bend: flat };

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.232 * cardSize, jitter: 0.08 },
        { radius: 0.125 * cardSize, jitter: 0.1 },
        { radius: 0.085 * cardSize, jitter: 0.1 },
        { radius: 0.034, jitter: 0.24, fill: 0.7 },
        { radius: 0.014, jitter: 0.25, fill: 0.35 },
      ],
    });
    // Large things last, so that loose suits slip under the cards.
    for (const { x, y, r, rotation, tier, rand: random } of items.reverse()) {
      const rolls = Array.from({ length: 12 }, random);
      if (r < 2.5) continue;
      const [kind, color, second, design, back, size] = rolls;
      const tone = pick(tones, color);
      const mark = contrastingColor(tone.mid, [pale, bg, ink], 1.6);
      const deck: Deck = {
        ...base,
        px: r,
        back: tone,
        mark,
        accent: contrastingColor(tone.mid, [pick(tones, second).mid, tone.light, tone.deep], 1.45),
        design: Math.floor(design * BACKS.length),
      };
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      if (tier === 0) {
        const turn = (rotation / TAU - 0.5) * 2.4;
        ctx.rotate(turn);
        const count = 5 + Math.floor(size * 3);
        const face = back >= backMix;
        if (face) drawMat(deck, turn, kind);
        drawFan(deck, deal(count, rolls.slice(6), face), spread, turn);
      } else if (tier <= 2) {
        const turn = (rotation / TAU - 0.5) * 3.6;
        ctx.rotate(turn);
        const cards = deal(3, rolls.slice(6), back >= backMix);
        if (tier === 2 || kind < 0.42) drawFalling(deck, cards[0], turn, rolls.slice(8));
        else drawStack(deck, cards, turn, kind < 0.72, rolls.slice(6));
      } else {
        ctx.rotate((rotation / TAU - 0.5) * 1.4);
        const suit = Math.floor(kind * 4);
        const dark = contrastRatio(ink, bg) >= 1.5 ? ink : pale;
        fill(deck, suit % 2 ? (contrastRatio(tone.mid, bg) >= 1.5 && contrastRatio(tone.mid, red) >= 1.2 && back < 0.5 ? tone.mid : dark) : contrastRatio(red, bg) >= 1.5 ? red : dark, SUITS[suit]);
      }
      ctx.restore();
    }
  },
};
