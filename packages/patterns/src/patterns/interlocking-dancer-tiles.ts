import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  pictureTest,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dancerSize', label: 'Dancer Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'costumes', label: 'Costume Patterns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'outline', label: 'Outline', min: 0.5, max: 1.8, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  /** Natural skin tones fit the palette */
  warm: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = new Set(fgColors).size === 1 || strong.length === 0;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.5, 0.2, 0.68]) : strong,
    single,
    night: contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000'),
    warm,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.9, 0.66, 0.78]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);

/*
 * The outline. A dancer is one unit wide and stands on the joined hands of the
 * two dancers below. Half a head, shoulder and arm is one curve, and the side is
 * another. Every tile is made of moved and mirrored copies of these curves, so
 * each line belongs to two dancers and nothing is left over.
 */

/** Distance between two rows */
const RISE = 0.8;
/** Height at which two hands meet, below the top of the head */
const HAND = 0.35;

/** Smooth line through the points, as short straight pieces */
function sampled(points: readonly Dot[], per: number, closed = false): Dot[] {
  const n = points.length;
  const at = (i: number) => (closed ? points[mod(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const line: Dot[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const spline = (m: 0 | 1) => 0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t * t * t);
      line.push([spline(0), spline(1)]);
    }
  }
  if (!closed) line.push(points[n - 1]);
  return line;
}

const ARM: readonly Dot[] = [[0.058, 0.318], [0.062, 0.348], [0.11, 0.37], [0.18, 0.378], [0.26, 0.402], [0.335, 0.418], [0.41, 0.394], [0.46, 0.366], [0.5, HAND]];
/** Right half of the upper edge, from the top of the head to the hand: hair with a bun, and a hat with a brim */
const CROWNS: readonly (readonly Dot[])[] = [
  sampled([[0, 0], [0.04, 0.008], [0.056, 0.042], [0.048, 0.076], [0.088, 0.1], [0.118, 0.15], [0.125, 0.205], [0.112, 0.262], [0.082, 0.3], ...ARM], 5),
  sampled([[0, 0.012], [0.05, 0.002], [0.082, 0.02], [0.09, 0.07], [0.105, 0.09], [0.165, 0.092], [0.19, 0.112], [0.165, 0.134], [0.118, 0.142], [0.113, 0.2], [0.104, 0.256], [0.08, 0.298], ...ARM], 5),
];
/** Right side of the one with the wide skirt, from the hand down to the next head */
const SIDE: readonly Dot[] = sampled([[0.5, HAND], [0.462, 0.42], [0.435, 0.5], [0.47, 0.575], [0.55, 0.64], [0.575, 0.7], [0.54, 0.762], [0.5, RISE]], 5);

function outlineOf(kind: number, right: number, left: number): Dot[] {
  const mirrored = (points: readonly Dot[]) => points.map(([x, y]): Dot => [-x, y]);
  const side = kind === 0 ? SIDE : SIDE.map(([x, y]): Dot => [1 - x, y]);
  const down = (points: readonly Dot[], x: number) => points.map(([px, py]): Dot => [px + x, py + RISE]);
  return [
    ...CROWNS[kind],
    ...side,
    ...down(mirrored(CROWNS[right]), 0.5),
    ...down(CROWNS[left], -0.5).reverse(),
    ...mirrored(side).reverse(),
    ...mirrored(CROWNS[kind]).reverse(),
  ];
}

/** Draws one dancer. All lines pass through `place`, which sways the whole cloth. */
class Dancer {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    readonly place: (point: Dot) => Dot,
    /** Pixels per dancer width */
    readonly pixel: number,
  ) {}
  trace(points: readonly Dot[], close = true) {
    points.forEach((point, i) => (i === 0 ? this.ctx.moveTo(...this.place(point)) : this.ctx.lineTo(...this.place(point))));
    if (close) this.ctx.closePath();
  }
  fill(color: string, ...shapes: (readonly Dot[])[]) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    for (const points of shapes) this.trace(points);
    this.ctx.fill();
  }
  shape(color: string, points: readonly Dot[], per = 5) {
    this.fill(color, sampled(points, this.pixel < 90 ? 3 : per, true));
  }
  line(color: string, width: number, points: readonly Dot[], per = 5) {
    this.lines(color, width, [points], per);
  }
  lines(color: string, width: number, all: readonly (readonly Dot[])[], per = 5) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width * this.pixel, 0.8);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const points of all) this.trace(points.length > 2 ? sampled(points, this.pixel < 90 ? 2 : per) : points, false);
    ctx.stroke();
  }
  /** Round or wavy disc about (x, y) */
  round(x: number, y: number, rx: number, ry = rx, waves = 0, depth = 0): Dot[] {
    const n = waves > 0 && this.pixel > 90 ? waves * 5 : Math.max(8, Math.min(48, Math.round(Math.sqrt(rx * this.pixel) * 6)));
    return Array.from({ length: n }, (_, i): Dot => {
      const a = (i / n) * TAU;
      const r = waves > 0 && this.pixel > 90 ? 1 - depth + depth * Math.abs(Math.cos((a * waves) / 2)) * 2 : 1;
      return [x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r];
    });
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx) {
    this.fill(color, this.round(x, y, rx, ry));
  }
  dots(color: string, r: number, places: readonly Dot[]) {
    this.fill(color, ...places.map(([x, y]) => this.round(x, y, r)));
  }
  clipTo(points: readonly Dot[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    this.trace(points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

interface Costume {
  main: string;
  second: string;
  third: string;
  lace: string;
  skin: string;
  hair: string;
  shoe: string;
  /** Numbers of this dancer's own */
  roll: number[];
  /** How much of the pattern is there, 0 to 1 */
  rich: number;
  /** Side the face turns to */
  turn: number;
}

function drawFlowers(d: Dancer, spots: readonly Dot[], r: number, petals: string, heart: string) {
  d.fill(petals, ...spots.flatMap(([x, y]) => Array.from({ length: 5 }, (_, k) => d.round(x + Math.cos((k / 5) * TAU - 1.57) * r * 0.62, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.62, r * 0.46))));
  d.dots(heart, r * 0.32, spots);
}

function drawFace(d: Dancer, wear: Costume, y: number) {
  const { look, pixel } = d;
  const { skin, turn, roll } = wear;
  if (pixel < 75) return;
  const f = turn * 0.02;
  const mark = contrastingColor(skin, [look.ink, look.pale], 2);
  const closed = roll[4] < 0.3;
  for (const side of [-1, 1]) {
    const x = f + side * 0.036;
    if (closed) d.line(mark, 0.009, [[x - 0.016, y - 0.002], [x, y + 0.008], [x + 0.016, y - 0.002]]);
    else {
      d.disc(mark, x + turn * 0.003, y, 0.0105, 0.0145);
      if (pixel > 170) d.disc(look.pale === mark ? look.ink : look.pale, x + turn * 0.003 + 0.003, y - 0.005, 0.0035);
    }
    if (pixel > 120) d.line(wear.hair, 0.008, [[x - 0.018, y - 0.026], [x, y - 0.034], [x + 0.018, y - 0.028]]);
  }
  if (pixel > 120) {
    const blush = lerpColor(skin, look.single || !look.warm ? mark : '#d9482b', 0.28);
    for (const side of [-1, 1]) d.disc(blush, f + side * 0.056, y + 0.03, 0.013, 0.01);
    d.line(lerpColor(skin, mark, 0.5), 0.007, [[f + turn * 0.004, y + 0.006], [f + turn * 0.014, y + 0.024], [f + turn * 0.002, y + 0.026]]);
  }
  if (roll[5] < 0.4) d.fill(mark, sampled([[f - 0.026, y + 0.04], [f, y + 0.046], [f + 0.026, y + 0.04], [f + 0.014, y + 0.062], [f - 0.014, y + 0.062]], 3, true));
  else d.line(mark, 0.0095, [[f - 0.024, y + 0.043], [f, y + 0.056], [f + 0.024, y + 0.043]]);
}

/** Bare or sleeved arms from the shoulders to the joined hands */
function drawArms(d: Dancer, wear: Costume, sleeve: string, bare: boolean) {
  for (const side of [-1, 1]) {
    const m = (points: readonly Dot[]) => points.map(([x, y]): Dot => [x * side, y]);
    d.line(bare ? wear.skin : sleeve, 0.082, m([[0.13, 0.425], [0.24, 0.452], [0.335, 0.466], [0.42, 0.436], [0.52, 0.385]]));
    d.line(wear.skin, 0.078, m([[0.445, 0.424], [0.53, 0.38]]));
    if (d.pixel > 90) {
      for (const x of bare ? [0.4, 0.425] : [0.425]) d.line(wear.third, bare ? 0.014 : 0.026, m([[x, 0.385], [x + 0.03, 0.47]]));
      d.line(lerpColor(wear.skin, d.look.ink, 0.35), 0.006, m([[0.47, 0.385], [0.5, 0.4]]));
    }
  }
}

function drawShoes(d: Dancer, wear: Costume, leg: string) {
  for (const side of [-1, 1]) {
    const m = (points: readonly Dot[]) => points.map(([x, y]): Dot => [x * side, y + RISE]);
    d.line(leg, 0.05, m([[0.1, 0.22], [0.105, 0.31]]));
    d.shape(wear.shoe, m([[0.062, 0.315], [0.1, 0.33], [0.15, 0.318], [0.225, 0.352], [0.268, 0.4], [0.2, 0.44], [0.1, 0.42], [0.03, 0.39], [0.03, 0.34]]));
    if (d.pixel > 90) d.line(d.look.pale === wear.shoe ? d.look.ink : d.look.pale, 0.011, m([[0.085, 0.342], [0.12, 0.352], [0.155, 0.338]]));
  }
}

function drawSkirtDancer(d: Dancer, wear: Costume) {
  const { look } = d;
  const { main, second, third, lace, skin, hair, roll, rich, turn } = wear;
  const heart: Dot = [0, 0.55];
  const ring = (color: string, r: number, waves = 0, depth = 0.04) => d.fill(color, d.round(heart[0], heart[1], r, r, waves, depth));
  // Skirt: rings about the waist, from the hem inwards
  const plans = [
    [[0.66, second], [0.585, main], [0.5, third], [0.465, main], [0.27, second], [0.235, main]],
    [[0.62, third], [0.565, second], [0.44, main], [0.3, third], [0.275, main]],
    [[0.6, main], [0.535, second], [0.47, third], [0.41, second], [0.35, main], [0.24, third], [0.215, main]],
  ] as const;
  const plan = plans[Math.floor(roll[0] * 3)];
  const waves = 16 + Math.floor(roll[1] * 3) * 4;
  const hem = (y: number, depth: number): Dot[] =>
    Array.from({ length: 41 }, (_, i): Dot => {
      const x = -0.5 + i / 40;
      return [x, y + RISE - x * x * 0.42 + depth * Math.abs(Math.sin((i / 4) * Math.PI))];
    });
  // Petticoat and shoes
  d.fill(deep(look, lace, 0.2), d.round(heart[0], heart[1], 1.1));
  drawShoes(d, wear, skin);
  d.fill(lace, [...hem(0.262, 0.03), [0.8, 0.95], [0.8, 0.5], [-0.8, 0.5], [-0.8, 0.95]]);
  if (rich > 0.55 && d.pixel > 90) d.dots(deep(look, lace, 0.3), 0.009, Array.from({ length: 10 }, (_, i): Dot => [-0.45 + i * 0.1, RISE + 0.262 - (i * 0.1 - 0.45) ** 2 * 0.42]));
  d.clipTo([...hem(0.2, 0.024), [0.8, 0.9], [0.8, 0], [-0.8, 0], [-0.8, 0.9]], () => {
    ring(second, 1);
    plan.forEach(([r, color], i) => {
      if (i === 0 || rich > 0.25 + i * 0.1 || color === main) ring(color, r, i < 3 ? waves : 0);
    });
    const folds = Array.from({ length: d.pixel < 90 ? 7 : 13 }, (_, i, all = d.pixel < 90 ? 7 : 13): Dot[] => {
      const a = -0.35 + (i / (all - 1)) * (Math.PI + 0.7);
      const wobble = Math.sin(i * 2.1 + roll[2] * 9) * 0.035;
      return [[0.14, 0], [0.36, wobble], [0.6, 0]].map(([r, turned]) => [heart[0] + Math.cos(a + turned) * r, heart[1] + Math.sin(a + turned) * r]);
    });
    if (d.pixel > 22) d.lines(withAlpha(look.ink, look.night ? 0.32 : 0.24), 0.0075, folds);
    if (rich > 0.45) {
      const r = [0.39, 0.37, 0.295][plans.indexOf(plan)];
      const many = 11;
      const spots = Array.from({ length: many }, (_, i): Dot => {
        const a = -0.25 + (i / (many - 1)) * (Math.PI + 0.5);
        return [heart[0] + Math.cos(a) * r, heart[1] + Math.sin(a) * r];
      });
      for (const [odd, petals, eye] of [[0, third, lace], [1, lace, third]] as const) {
        const half = spots.filter((_, i) => i % 2 === odd);
        if (roll[3] < 0.5 && d.pixel > 80) drawFlowers(d, half, 0.042, petals, eye);
        else d.dots(petals, 0.022, half);
      }
    }
    if (rich > 0.65 && d.pixel > 90) {
      d.dots(lace, 0.0125, Array.from({ length: 24 }, (_, i): Dot => {
        const a = -0.4 + (i / 23) * (Math.PI + 0.8);
        return [heart[0] + Math.cos(a) * 0.545, heart[1] + Math.sin(a) * 0.545];
      }));
    }
  });

  // Bodice
  d.shape(second === skin ? main : wear.second, [[-0.075, 0.375], [0, 0.42], [0.075, 0.375], [0.125, 0.4], [0.12, 0.47], [0.082, 0.57], [0, 0.6], [-0.082, 0.57], [-0.12, 0.47], [-0.125, 0.4]]);
  drawArms(d, wear, main, true);
  for (const side of [-1, 1]) d.disc(lace, side * 0.135, 0.418, 0.06, 0.05);
  d.line(third, 0.036, [[-0.086, 0.565], [0, 0.595], [0.086, 0.565]]);
  if (rich > 0.35 && d.pixel > 90) for (const y of [0.45, 0.49, 0.53]) d.line(lace, 0.009, [[-0.03, y], [0.03, y + 0.018]], 1);
  // Neck, hair and face
  d.shape(skin, [[-0.045, 0.28], [0.045, 0.28], [0.055, 0.36], [0.08, 0.385], [0, 0.43], [-0.08, 0.385], [-0.055, 0.36]]);
  d.fill(hair, d.round(0, 0.19, 0.17, 0.125), d.round(0, 0.04, 0.09));
  if (rich > 0.3) for (const x of [-0.034, 0, 0.034]) d.disc(third, x, 0.082 - Math.abs(x) * 0.2, 0.017);
  const f = turn * 0.013;
  d.shape(skin, [[f - 0.086, 0.19], [f - 0.05, 0.142], [f + turn * 0.02, 0.128], [f + 0.05, 0.142], [f + 0.086, 0.19], [f + 0.078, 0.25], [f + 0.03, 0.305], [f - 0.03, 0.305], [f - 0.078, 0.25]]);
  drawFace(d, wear, 0.21);
  if (d.pixel > 90) {
    for (const side of [-1, 1]) d.disc(third, side * 0.1, 0.272, 0.016, 0.02);
    drawFlowers(d, [[-turn * 0.082, 0.128]], 0.042, third, lace);
  }
}

function drawCapeDancer(d: Dancer, wear: Costume) {
  const { look } = d;
  const { main, second, third, lace, skin, hair, roll, rich, turn } = wear;
  // Wide trousers and boots
  const cloth = deep(look, second, 0.12);
  d.fill(cloth, d.round(0, 0.9, 1));
  d.shape(deep(look, cloth, 0.62), [[0, 0.8], [0.02, 0.92], [0.075, 1.06], [0.09, 1.3], [-0.09, 1.3], [-0.075, 1.06], [-0.02, 0.92]]);
  drawShoes(d, wear, deep(look, wear.shoe, 0.15));
  for (const side of [-1, 1]) {
    d.shape(cloth, [[side * 0.03, 0.96], [side * 0.052, 1.06], [side * 0.052, 1.125], [side * 0.18, 1.155], [side * 0.3, 1.14], [side * 0.5, 1.2], [side * 0.5, 0.96], [side * 0.2, 0.9]]);
    d.line(third, 0.026, [[side * 0.05, 1.112], [side * 0.18, 1.145], [side * 0.3, 1.13], [side * 0.46, 1.17]]);
    if (rich > 0.3) {
      d.line(third, 0.05, [[side * 0.36, 0.6], [side * 0.29, 0.86], [side * 0.34, 1.12]]);
      if (d.pixel > 80 && rich > 0.55) for (let i = 0; i < 6; i++) d.disc(contrastingColor(third, [cloth, lace], 1.4), side * (0.298 + 0.0065 * (i - 2.5) ** 2), 0.72 + i * 0.066, 0.012);
    }
    d.line(withAlpha(look.ink, 0.26), 0.008, [[side * 0.17, 0.86], [side * 0.16, 1.0], [side * 0.2, 1.12]]);
  }
  // Cape: stripes that hang from both arms and meet in the middle
  const stripes = [
    [0, main], [0.09, third], [0.125, main], [0.2, second], [0.235, lace], [0.255, second], [0.29, main], [0.4, third], [0.43, main],
  ] as const;
  const drop = (t: number): Dot[] => [[-0.75, 0.585 - t], [-0.4, 0.74 - t], [0, 0.9 - t], [0.4, 0.74 - t], [0.75, 0.585 - t]];
  const above = (points: readonly Dot[]): Dot[] => [...points, [0.75, -0.2], [-0.75, -0.2]];
  // Fringe
  const row = (many: number, step: number, up: number) =>
    Array.from({ length: many * 2 + 1 }, (_, k): Dot => [(k - many) * step, 0.9 - up - Math.abs(k - many) * step * 0.405]);
  const [odd, even] = [1, 0].map((rest) => (points: readonly Dot[]) => points.filter((_, k) => k % 2 === rest));
  if (d.pixel > 60) {
    const threads = row(17, 0.036, 0).map(([x, y]): Dot[] => [[x, y - 0.02], [x, y + 0.042]]);
    for (const [color, rest] of [[third, 0], [lace, 1]] as const) d.lines(color, 0.017, threads.filter((_, k) => k % 2 === rest));
  }
  stripes.forEach(([t, color], i) => {
    if (color === main || rich > 0.2 + i * 0.06) d.fill(color, above(drop(t)));
  });
  if (rich > 0.4) {
    const kind = Math.floor(roll[0] * 3);
    for (const [color, half] of [[lace, odd], [third, even]] as const) {
      const spots = half(row(8, 0.062, 0.345));
      if (kind === 0) d.fill(color, ...spots.map(([x, y]): Dot[] => [[x - 0.028, y], [x, y - 0.034], [x + 0.028, y], [x, y + 0.034]]));
      else if (kind === 1) d.lines(color, 0.016, spots.flatMap(([x, y]): Dot[][] => [[[x - 0.03, y + 0.02], [x, y - 0.02]], [[x, y - 0.02], [x + 0.03, y + 0.02]]]));
      else d.dots(color, 0.02, spots);
    }
  }
  if (rich > 0.6 && d.pixel > 70) {
    for (const [color, half] of [[lace, odd], [second, even]] as const) d.fill(color, ...half(row(9, 0.055, 0.045)).map(([x, y]): Dot[] => [[x - 0.02, y + 0.014], [x, y - 0.022], [x + 0.02, y + 0.014]]));
  }
  drawArms(d, wear, main, false);
  // Neckerchief, neck and face
  d.shape(skin, [[-0.05, 0.28], [0.05, 0.28], [0.06, 0.37], [0, 0.42], [-0.06, 0.37]]);
  d.shape(third, [[-0.085, 0.36], [0, 0.39], [0.085, 0.36], [0.08, 0.405], [0.02, 0.43], [0.05, 0.5], [0, 0.475], [-0.05, 0.5], [-0.02, 0.43], [-0.08, 0.405]], 4);
  d.fill(skin, d.round(0, 0.205, 0.14, 0.108));
  d.fill(hair, [[-0.13, 0.12], [-0.085, 0.12], [-0.088, 0.21], [-0.13, 0.22]], [[0.13, 0.12], [0.085, 0.12], [0.088, 0.21], [0.13, 0.22]]);
  if (roll[6] < 0.36) {
    // Full beard
    d.shape(hair, [[-0.12, 0.2], [-0.07, 0.226], [0, 0.216], [0.07, 0.226], [0.12, 0.2], [0.11, 0.27], [0.05, 0.325], [-0.05, 0.325], [-0.11, 0.27]]);
    drawFace(d, { ...wear, skin: lerpColor(skin, look.pale, 0.25), roll: [...roll.slice(0, 5), 0, ...roll.slice(6)] }, 0.19);
  } else {
    drawFace(d, wear, 0.195);
    if (roll[6] < 0.72 && d.pixel > 75) d.shape(hair, [[turn * 0.02, 0.222], [turn * 0.02 + 0.034, 0.218], [turn * 0.02 + 0.066, 0.238], [turn * 0.02 + 0.03, 0.24], [turn * 0.02, 0.232], [turn * 0.02 - 0.03, 0.24], [turn * 0.02 - 0.066, 0.238], [turn * 0.02 - 0.034, 0.218]], 3);
  }
  // Hat
  const hat = contrastingColor(skin, [second, third, main], 1.4);
  d.fill(hat, [[-0.3, -0.05], [0.3, -0.05], [0.3, 0.134], [0.12, 0.146], [0, 0.156], [-0.12, 0.146], [-0.3, 0.134]]);
  d.line(contrastingColor(hat, [third, lace, main], 1.4), 0.03, [[-0.12, 0.074], [0, 0.09], [0.12, 0.074]]);
  if (rich > 0.5 && d.pixel > 80) for (const x of [-0.15, -0.09, -0.03, 0.03, 0.09, 0.15]) d.disc(contrastingColor(hat, [lace, third], 1.4), x, 0.123 + 0.012 * (1 - Math.abs(x) * 6), 0.0085);
}

// scheme-mode: overlay — costumes take turns through all strong colours, outlines are the darkest colour
export const interlockingDancerTiles: PatternGenerator = {
  name: 'interlocking-dancer-tiles',
  displayName: 'Interlocking Dancer Tiles',
  description:
    'Folk dancers whose outlines fit together without a gap: heads, arms and hats of one row cut the skirts, capes and shoes of the next, hand in hand in swaying rows, with ringed skirts, striped ponchos and faces. Tessellation, costume, festival.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dancerSize = getParam(options, paramDefs, 'dancerSize');
    const costumes = getParam(options, paramDefs, 'costumes');
    const outline = getParam(options, paramDefs, 'outline');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, single } = look;
    // At least four main colours, so that neighbours always differ
    const mains = [...brights];
    for (let i = 0; mains.length < 4; i++) mains.push(lerpColor(mains[i % brights.length], i % 2 ? ink : pale, 0.45));
    const place = forkPlaces(rand);
    const [shiftX, shiftY, first, phaseX, phaseY, flip] = rolls(place(0), 6);

    const size = 0.47 * dancerSize;
    const pixel = size * unit;
    const [halfX, halfY] = [width / 2 / pixel, height / 2 / pixel];
    /** The whole cloth sways: rows lean to and fro, and rise and fall. */
    const sway = ([x, y]: Dot): Dot => [
      width / 2 + (x + 0.125 * Math.sin((y / RISE) * Math.PI + phaseY * TAU)) * pixel,
      height / 2 + (y + 0.07 * Math.sin((x / 3) * Math.PI + phaseX * TAU)) * pixel,
    ];
    const visible = pictureTest({ width, height }, { unit: pixel });

    interface Tile {
      x: number;
      y: number;
      q: number;
      r: number;
      kind: number;
      edge: Dot[];
    }
    const kindOf = (q: number) => mod(q + Math.floor(flip * 2), 2);
    const tiles: Tile[] = [];
    for (let r = Math.floor((-halfY - 1.4) / RISE) - 1; r * RISE < halfY + 0.3; r++) {
      for (let q = Math.floor(-halfX - r / 2) - 2; q + r / 2 < halfX + 2; q++) {
        const [x, y] = [q + r / 2 + shiftX, r * RISE + (shiftY - 0.5) * 0.6 - 0.2];
        if (!visible(x, y + 0.6, 0.95)) continue;
        const edge = outlineOf(kindOf(q), kindOf(q), kindOf(q - 1));
        tiles.push({ x, y, q, r, kind: kindOf(q), edge: pixel < 26 ? edge.filter((_, i) => i % 3 === 0) : edge });
      }
    }

    for (const { x, y, q, r, kind, edge } of tiles) {
      const roll = rolls(place(1, q, r), 10);
      const n = mains.length;
      const at = Math.floor(first * n) + q + 2 * r;
      const main = mains[mod(at, n)];
      const second = contrastingColor(main, [mains[mod(at + 1 + Math.floor(roll[7] * (n - 2)), n)], pale, ink], 1.3);
      const third = contrastingColor(main, [mains[mod(at + 2 + Math.floor(roll[8] * (n - 2)), n)], pale, ink], 1.5);
      const skin = pick(look.skins, roll[9]);
      const wear: Costume = {
        main,
        second,
        third: third === second ? contrastingColor(second, [pale, ink], 1.6) : third,
        lace: contrastingColor(main, [pale, ink], 1.4),
        skin: single ? contrastingColor(main, [skin, ...look.skins], 1.2) : skin,
        hair: contrastingColor(skin, [pick(look.hairs, roll[1]), ink, pale], 1.5),
        shoe: contrastingColor(second, [ink, main, pale], 1.5),
        roll,
        rich: pixel < 22 ? Math.min(costumes, 0.3) : costumes,
        turn: mod(r, 2) ? 1 : -1,
      };
      const d = new Dancer(ctx, look, ([px, py]) => sway([px + x, py + y]), pixel);
      ctx.save();
      ctx.beginPath();
      d.trace(edge);
      ctx.clip();
      (kind === 0 ? drawSkirtDancer : drawCapeDancer)(d, wear);
      ctx.restore();
    }

    // Every line is shared by two dancers.
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(1.3, 0.021 * outline * pixel);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const { x, y, edge } of tiles) {
      edge.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(...sway([px + x, py + y])) : ctx.lineTo(...sway([px + x, py + y]))));
      ctx.closePath();
    }
    ctx.stroke();
  },
};
