import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'breadSize', label: 'Bread Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knotMix', label: 'Knots (pretzels to all kinds)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'topping', label: 'Topping', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  gold: string;
  leaf: string;
  crusts: string[];
  brights: string[];
}

// ── Flat shapes ─────────────────────────────────────────────────────────────

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.stroke();
}

// ── Dough ropes ─────────────────────────────────────────────────────────────

/** One place on a rope: where it is, how thick it is and how high it lies. */
type Knob = readonly [x: number, y: number, r: number, z: number];

interface Rope {
  knobs: Knob[];
  headings: Dot[];
  closed: boolean;
}

/** Smooth rope through a few places, with round ends. */
function rope(stops: readonly Knob[], per: number): Rope {
  const knobs: Knob[] = [];
  const n = stops.length;
  for (let i = 0; i < n - 1; i++) {
    const [a, b, c, d] = [stops[Math.max(0, i - 1)], stops[i], stops[i + 1], stops[Math.min(n - 1, i + 2)]];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const mix = (j: 0 | 1 | 2 | 3) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
      knobs.push([mix(0), mix(1), mix(2), mix(3)]);
    }
  }
  knobs.push(stops[n - 1]);
  const cap = (end: Knob, before: Knob): Knob[] => {
    const span = Math.hypot(end[0] - before[0], end[1] - before[1]) || 1;
    return [0.4, 0.7, 0.9, 0.995].map((t): Knob => [end[0] + ((end[0] - before[0]) / span) * t * end[2] * 0.9, end[1] + ((end[1] - before[1]) / span) * t * end[2] * 0.9, end[2] * Math.sqrt(1 - t * t), end[3]]);
  };
  const last = knobs.length - 1;
  return finish([...cap(knobs[0], knobs[1]).reverse(), ...knobs, ...cap(knobs[last], knobs[last - 1])], false);
}

function finish(knobs: Knob[], closed: boolean): Rope {
  const n = knobs.length;
  const headings = knobs.map((_, i): Dot => {
    const [a, b] = closed ? [knobs[mod(i - 1, n - 1)], knobs[mod(i + 1, n - 1)]] : [knobs[Math.max(0, i - 1)], knobs[Math.min(n - 1, i + 1)]];
    const span = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
  });
  return { knobs, headings, closed };
}

/** A rope that closes on itself: `at` runs from 0 to 1. */
function ring(steps: number, at: (t: number) => Knob): Rope {
  return finish(Array.from({ length: steps + 1 }, (_, i) => at((i % steps) / steps)), true);
}

const flip = ([x, y, r, z]: Knob): Knob => [-x, y, r, z];

const PRETZEL_ARM: Knob[] = [
  [-0.56, 0.5, 0.09, 1.4],
  [-0.32, 0.33, 0.105, 0.9],
  [-0.03, 0.12, 0.105, 1],
  [0.09, -0.05, 0.1, 0],
  [0.02, -0.22, 0.1, -1],
  [-0.19, -0.45, 0.105, -0.2],
  [-0.52, -0.63, 0.115, 0],
  [-0.84, -0.42, 0.13, 0],
  [-0.9, 0.06, 0.16, 0],
  [-0.62, 0.54, 0.2, -0.5],
  [0, 0.74, 0.235, -0.8],
];
const PRETZEL: Knob[] = [
  ...PRETZEL_ARM,
  ...PRETZEL_ARM.slice(0, -1)
    .reverse()
    // The second arm lies the other way round in the twist.
    .map((knob, i): Knob => flip(i === 5 || i === 7 ? [knob[0], knob[1], knob[2], -knob[3]] : knob)),
];

type Kind = 'pretzel' | 'loaf' | 'twistRing' | 'braidRing' | 'roll' | 'fourKnot' | 'snail' | 'sticks';

/** `fine` is 2 for large breads, 1 for small ones. */
function shape(kind: Kind, fine: number): Rope[] {
  const long = (strands: number, turns: number, wide: number, thick: number, y = 0, reach = 0.86): Rope[] =>
    Array.from({ length: strands }, (_, strand) => {
      const steps = Math.round(turns * 7);
      const stops = Array.from({ length: steps + 1 }, (_, i): Knob => {
        const t = i / steps;
        const swell = Math.sqrt(Math.max(0, Math.sin(Math.PI * (0.05 + t * 0.9))));
        const phase = t * turns * TAU + (strand / strands) * TAU;
        const side = Math.sin(phase) * wide * swell;
        return [(t * 2 - 1) * reach, y + side, thick * (0.32 + 0.68 * swell), strands === 2 ? Math.cos(phase) : Math.sin(phase * 2)];
      });
      return rope(stops, fine + 1);
    });
  switch (kind) {
    case 'pretzel':
      return [rope(PRETZEL, fine * 4)];
    case 'loaf': {
      // Seen from above, a plait is a row of lobes, left and right in turn, each tucked under the next.
      const lobes = 13;
      return Array.from({ length: lobes }, (_, i) => {
        const x = -0.8 + (i / (lobes - 1)) * 1.52;
        const side = i % 2 ? 1 : -1;
        const swell = Math.sqrt(Math.max(0.2, 1 - (x / 0.94) ** 2));
        const spread = swell ** 1.6;
        const z = 0.4 + i * 0.01;
        return rope(
          [
            [x + 0.2, -side * 0.1 * spread, 0.1 * swell, z],
            [x + 0.09, side * 0.07 * spread, 0.165 * swell, z],
            [x - 0.02, side * 0.25 * spread, 0.19 * swell, z],
            [x - 0.14, side * 0.27 * spread, 0.14 * swell, z],
          ],
          1 + fine * 2,
        );
      });
    }
    case 'sticks':
      return [...long(2, 3, 0.1, 0.135, -0.27), ...long(2, 3, 0.1, 0.135, 0.27)];
    case 'twistRing':
      return [0, 1].map((strand) =>
        ring(44 * fine, (t) => {
          const phase = t * TAU * 6 + strand * Math.PI;
          const r = 0.7 + Math.sin(phase) * 0.125;
          return [Math.cos(t * TAU) * r, Math.sin(t * TAU) * r, 0.165, Math.cos(phase)];
        }),
      );
    case 'braidRing':
      return [0, 1, 2].map((strand) =>
        ring(40 * fine, (t) => {
          const phase = t * TAU * 5 + (strand / 3) * TAU;
          const r = 0.68 + Math.sin(phase) * 0.18;
          return [Math.cos(t * TAU) * r, Math.sin(t * TAU) * r, 0.125, Math.sin(phase * 2)];
        }),
      );
    case 'roll':
      return [
        ring(36 * fine, (t) => {
          const a = t * TAU;
          return [(Math.sin(a) + 2 * Math.sin(2 * a)) * 0.245, (Math.cos(a) - 2 * Math.cos(2 * a)) * 0.245, 0.245, -Math.sin(3 * a)];
        }),
      ];
    case 'fourKnot':
      return [
        ring(52 * fine, (t) => {
          const a = t * TAU;
          return [(2 + Math.cos(2 * a)) * Math.cos(3 * a) * 0.27, (2 + Math.cos(2 * a)) * Math.sin(3 * a) * 0.27, 0.165, Math.sin(4 * a)];
        }),
      ];
    case 'snail':
      return [
        rope(
          Array.from({ length: 20 }, (_, i): Knob => {
            const a = 0.6 + i * 0.68;
            const r = 0.1 + i * 0.0335;
            return [Math.cos(a) * r, Math.sin(a) * r, 0.105 + i * 0.0035, 1 - i * 0.05];
          }),
          fine + 1,
        ),
      ];
  }
}

const shapes = new Map<string, Rope[]>();
function shapeOf(kind: Kind, fine: number): Rope[] {
  const key = `${kind}${fine}`;
  let ropes = shapes.get(key);
  if (!ropes) {
    ropes = shape(kind, fine);
    shapes.set(key, ropes);
  }
  return ropes;
}

/** The lamp hangs to the upper left, above the table. */
const LAMP = { x: -0.46, y: -0.6, z: 0.65 };

interface Oven {
  look: Look;
  crust: string;
  /** How much this bread is turned, so the light stays where it is */
  turn: number;
  mirror: boolean;
  /** Pixels per unit of this bread */
  pixel: number;
}

const tone = (look: Look, color: string, mix: number) => (mix < 0 ? lerpColor(color, look.ink, -mix) : lerpColor(color, look.pale, mix));

/** All ropes of one bread, the low parts first. */
function bake(ctx: Ctx, { look, crust, turn, mirror, pixel }: Oven, ropes: readonly Rope[]) {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  // The lamp as the turned bread sees it
  const [lx, ly] = [(LAMP.x * cos + LAMP.y * sin) * (mirror ? -1 : 1), -LAMP.x * sin + LAMP.y * cos];
  const lit = (need: number, relative = false) => (tx: number, ty: number): Dot => {
    const across = -ty * lx + tx * ly;
    const most = Math.hypot(across, LAMP.z);
    const middle = Math.atan2(across, LAMP.z);
    const reach = Math.acos(Math.max(-1, Math.min(1, relative ? need : need / most)));
    return [Math.sin(Math.max(-Math.PI / 2, middle - reach)), Math.sin(Math.min(Math.PI / 2, middle + reach))];
  };
  const step = pixel > 60 ? 3 : 4;
  const pieces: { z: number; rope: Rope; from: number; to: number }[] = [];
  for (const one of ropes) {
    const last = one.knobs.length - 1;
    for (let from = 0; from < last; from += step) {
      const to = Math.min(last, from + step + 1);
      pieces.push({ z: one.knobs[Math.min(last, from + (step >> 1))][3], rope: one, from, to });
    }
  }
  pieces.sort((a, b) => a.z - b.z);
  const paints = [
    { color: tone(look, crust, -0.62), edges: () => [-1.1, 1.1] as Dot },
    { color: tone(look, crust, -0.36), edges: () => [-1, 1] as Dot },
    { color: tone(look, crust, -0.12), edges: lit(0.1) },
    { color: tone(look, crust, 0.1), edges: lit(0.4) },
    ...(pixel > 30 ? [{ color: tone(look, crust, 0.32), edges: lit(0.72) }] : []),
    ...(pixel > 45 ? [{ color: tone(look, crust, 0.78), edges: lit(0.982, true) }] : []),
  ];
  const ribbon = ({ rope: { knobs, headings }, from, to }: (typeof pieces)[number], color: string, edges: (tx: number, ty: number) => Dot, longer = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const one of [0, 1] as const) {
      for (let k = from; k <= to; k++) {
        const i = one === 0 ? k : from + to - k;
        const [x, y, r] = knobs[i];
        const [tx, ty] = headings[i];
        const v = edges(tx, ty)[one] * r;
        // Each coat reaches a little further than the one below, so no seam shows where two pieces meet.
        const u = i === from ? -longer : i === to ? longer : 0;
        ctx.lineTo(x + tx * u - ty * v, y + ty * u + tx * v);
      }
    }
    ctx.fill();
  };
  const shadow = withAlpha(look.ink, 0.2);
  for (const piece of pieces) {
    if (piece.z > 0.3 && pixel > 40) ribbon(piece, shadow, () => [-1.32, 1.32]);
    for (const [i, { color, edges }] of paints.entries()) ribbon(piece, color, edges, (i * 0.45) / pixel);
  }
}

/** Where the crust burst open, the pale crumb shows. */
function burst(ctx: Ctx, look: Look, crust: string, { knobs, headings }: Rope, from: number, to: number, side: number, random: Rand) {
  const [a, b] = [Math.round(from * (knobs.length - 1)), Math.round(to * (knobs.length - 1))];
  const edge = (grow: number) => {
    const [one, two]: [Dot[], Dot[]] = [[], []];
    for (let i = a; i <= b; i++) {
      const t = (i - a) / (b - a);
      const open = Math.sin(t * Math.PI) ** 0.7;
      const [x, y, r] = knobs[i];
      const [tx, ty] = headings[i];
      const [p, q] = [(side - open * 0.27 * grow - (i % 2) * 0.03) * r, (side + open * 0.31 * grow + (i % 2) * 0.04) * r];
      one.push([x - ty * p, y + tx * p]);
      two.push([x - ty * q, y + tx * q]);
    }
    return [...one, ...two.reverse()];
  };
  poly(ctx, tone(look, crust, -0.45), edge(1.22));
  poly(ctx, lerpColor(lerpColor(look.gold, look.pale, 0.62), crust, 0.16), edge(1));
  ctx.lineCap = 'round';
  for (let i = a + 2; i < b - 1; i += 2) {
    const [x, y, r] = knobs[i];
    const [tx, ty] = headings[i];
    const v = (side + (random() - 0.5) * 0.3) * r;
    disc(ctx, tone(look, crust, 0.45), x - ty * v, y + tx * v, 0.014, 0.008, Math.atan2(ty, tx));
  }
}

type Topping = 'salt' | 'sesame' | 'poppy' | 'sugar' | 'none';

function sprinkle(ctx: Ctx, oven: Oven, ropes: readonly Rope[], what: Topping, amount: number, random: Rand) {
  if (what === 'none' || oven.pixel < 14) return;
  const { look, crust, turn, mirror, pixel } = oven;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const [sx, sy] = [(0.5 * cos + 0.8 * sin) * (mirror ? -1 : 1), -0.5 * sin + 0.8 * cos];
  // Not on the four steps that round off each end
  const inner = ropes.map(({ knobs, closed }) => knobs.length - (closed ? 0 : 8));
  const total = inner.reduce((sum, count) => sum + count, 0);
  const size = Math.max(what === 'poppy' ? 0.014 : what === 'sugar' ? 0.026 : 0.024, 1.4 / pixel);
  const count = Math.round(amount * (what === 'poppy' ? 130 : what === 'sugar' ? 70 : 78) * Math.min(1, (0.024 / size) ** 1.5));
  const white = tone(look, look.pale, 0);
  const dark = tone(look, crust, -0.66);
  const seed = lerpColor(look.pale, look.gold, 0.32);
  for (let i = 0; i < count; i++) {
    const [where, across, turnBy, big] = [random(), random(), random(), random()];
    let at = Math.floor(where * total);
    let one = 0;
    while (at >= inner[one]) at -= inner[one++];
    const { knobs, headings, closed } = ropes[one];
    if (!closed) at += 4;
    const [x0, y0, r, z] = knobs[at];
    if (z < -0.35 && what !== 'poppy') continue;
    if (z < -0.6) continue;
    const v = (across - 0.5) * 1.35 * r;
    const [x, y] = [x0 - headings[at][1] * v, y0 + headings[at][0] * v];
    const s = size * (0.75 + big * 0.6);
    if (what === 'salt') {
      const a = turnBy * Math.PI;
      const cube = (dx: number, dy: number, grow: number): Dot[] => [0, 1, 2, 3].map((k) => [x + dx + Math.cos(a + (k * Math.PI) / 2) * s * grow, y + dy + Math.sin(a + (k * Math.PI) / 2) * s * grow * (k % 2 ? 0.8 : 1)]);
      if (pixel > 40) poly(ctx, dark, cube(sx * s * 0.45, sy * s * 0.45, 1.12));
      poly(ctx, white, cube(0, 0, 1));
      if (pixel > 90) poly(ctx, lerpColor(white, crust, 0.32), [cube(0, 0, 1)[0], cube(0, 0, 1)[1], [x, y]]);
    } else if (what === 'sesame') {
      const a = turnBy * TAU;
      if (pixel > 40) disc(ctx, dark, x + sx * s * 0.35, y + sy * s * 0.35, s * 1.15, s * 0.66, a);
      disc(ctx, seed, x, y, s * 1.1, s * 0.6, a);
    } else if (what === 'poppy') {
      disc(ctx, look.ink, x, y, s);
    } else {
      if (pixel > 40) disc(ctx, dark, x + sx * s * 0.4, y + sy * s * 0.4, s * 1.05);
      disc(ctx, white, x, y, s);
    }
  }
}

// ── Things of a bakery ──────────────────────────────────────────────────────

function rollingPin(ctx: Ctx, look: Look, color: string, grip: string) {
  const pale = tone(look, color, 0.25);
  for (const [grow, dx, dy, paint] of [[0.03, 0.05, 0.09, withAlpha(look.ink, 0.22)], [0.018, 0, 0, tone(look, color, -0.7)]] as const) {
    ctx.fillStyle = paint;
    ctx.beginPath();
    ctx.roundRect(-0.66 - grow + dx, -0.2 - grow + dy, 1.32 + grow * 2, 0.4 + grow * 2, 0.07);
    ctx.fill();
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.roundRect(side * 0.83 - 0.18 - grow + dx, -0.075 - grow + dy, 0.36 + grow * 2, 0.15 + grow * 2, 0.08);
      ctx.fill();
    }
  }
  const stripes = (x: number, w: number, h: number, base: string, round: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, -h, w, h * 2, round);
    ctx.clip();
    for (const [from, to, mix] of [[-1, 1, -0.3], [-1, 0.52, 0], [-0.9, 0.05, 0.25], [-0.72, -0.42, 0.62]] as const) {
      ctx.fillStyle = tone(look, base, mix);
      ctx.fillRect(x, from * h, w, (to - from) * h);
    }
    ctx.restore();
  };
  for (const side of [-1, 1]) stripes(side * 0.83 - 0.18, 0.36, 0.075, grip, 0.07);
  stripes(-0.66, 1.32, 0.2, pale, 0.06);
  for (const [x, w, y] of [[-0.5, 0.42, 0.06], [0.06, 0.5, 0.1], [-0.2, 0.36, -0.02], [0.2, 0.3, -0.15]]) line(ctx, tone(look, pale, -0.24), 0.012, [[x, y], [x + w * 0.5, y + 0.012], [x + w, y]]);
}

function paperBag(ctx: Ctx, oven: Oven, stamp: string, random: Rand) {
  const { look } = oven;
  const paper = lerpColor(look.gold, look.pale, 0.55);
  poly(ctx, withAlpha(look.ink, 0.2), [[-0.42, -0.12], [0.62, -0.12], [0.62, 0.98], [-0.4, 0.98]]);
  // What peeks out at the top
  const at = (x: number, y: number, s: number, a: number, draw: (inner: Oven) => void) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.scale(s, s);
    draw({ ...oven, turn: oven.turn + a, pixel: oven.pixel * s });
    ctx.restore();
  };
  at(0.26, -0.42, 0.58, -1.15, (inner) => {
    const loaf = shapeOf('loaf', 1);
    bake(ctx, { ...inner, crust: pick(look.crusts, random()) }, loaf);
    sprinkle(ctx, inner, loaf, 'poppy', 0.6, random);
  });
  at(-0.17, -0.34, 0.47, 0.25, (inner) => {
    const pretzel = shapeOf('pretzel', 1);
    bake(ctx, inner, pretzel);
    sprinkle(ctx, inner, pretzel, 'salt', 0.5, random);
  });
  const zigzag: Dot[] = Array.from({ length: 17 }, (_, i) => [-0.5 + i / 16, -0.16 + (i % 2) * 0.05]);
  poly(ctx, tone(look, paper, -0.5), [...zigzag.map(([x, y]): Dot => [x * 1.035, y - 0.02]), [0.505, 0.95], [-0.505, 0.95]]);
  poly(ctx, paper, [...zigzag, [0.48, 0.93], [-0.48, 0.93]]);
  poly(ctx, tone(look, paper, -0.14), [[0.27, -0.12], [0.5, -0.12], [0.48, 0.93], [0.31, 0.93]]);
  poly(ctx, tone(look, paper, 0.4), [[-0.45, -0.1], [-0.37, -0.1], [-0.37, 0.92], [-0.44, 0.92]]);
  line(ctx, tone(look, paper, -0.2), 0.012, [[-0.48, 0.72], [0.31, 0.72], [0.48, 0.66]]);
  // Stamp: a ring and a wheat ear
  ctx.strokeStyle = stamp;
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.arc(-0.05, 0.3, 0.25, 0, TAU);
  ctx.stroke();
  wheat(ctx, stamp, stamp, -0.05, 0.31, 0.2);
}

function wheat(ctx: Ctx, stalk: string, grain: string, x: number, y: number, s: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  line(ctx, stalk, 0.09, [[0, 1], [0, -0.5]]);
  for (let i = 0; i < 4; i++) {
    const v = 0.3 - i * 0.32;
    for (const side of [-1, 1]) disc(ctx, grain, side * 0.2, v, 0.12, 0.24, side * 0.55);
  }
  disc(ctx, grain, 0, -0.88, 0.12, 0.25);
  ctx.restore();
}

function saltBowl(ctx: Ctx, look: Look, color: string, random: Rand) {
  disc(ctx, withAlpha(look.ink, 0.22), 0.08, 0.12, 0.88);
  disc(ctx, tone(look, color, -0.66), 0, 0, 0.88);
  disc(ctx, color, 0, 0, 0.83);
  ctx.strokeStyle = tone(look, color, 0.6);
  ctx.lineWidth = 0.06;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, 0.74, Math.PI * 1.02, Math.PI * 1.5);
  ctx.stroke();
  disc(ctx, tone(look, color, -0.45), 0, 0, 0.63);
  disc(ctx, lerpColor(look.pale, look.ink, 0.1), 0.02, 0.03, 0.57);
  disc(ctx, look.pale, -0.05, -0.05, 0.46);
  for (let i = 0; i < 16; i++) {
    const [a, r, t] = rolls(random, 3);
    const [x, y] = [Math.cos(a * TAU) * r * 0.5, Math.sin(a * TAU) * r * 0.5];
    poly(ctx, lerpColor(look.pale, look.ink, 0.16 + t * 0.14), [0, 1, 2, 3].map((k): Dot => [x + Math.cos(t * 3 + (k * Math.PI) / 2) * 0.055, y + Math.sin(t * 3 + (k * Math.PI) / 2) * 0.055]));
  }
}

const HEROES: Kind[] = ['loaf', 'twistRing', 'braidRing', 'fourKnot'];
const SMALLER: Kind[] = ['roll', 'snail', 'sticks', 'fourKnot', 'roll', 'twistRing'];
const TOPPINGS: Record<Kind, Topping[]> = {
  pretzel: ['salt', 'salt', 'sesame', 'salt'],
  loaf: ['poppy', 'sesame', 'sugar'],
  twistRing: ['sugar', 'sesame', 'poppy'],
  braidRing: ['sugar', 'poppy', 'sesame'],
  roll: ['sesame', 'salt', 'poppy'],
  fourKnot: ['salt', 'sugar', 'sesame'],
  snail: ['sugar', 'poppy'],
  sticks: ['sesame', 'salt', 'poppy'],
};

// scheme-mode: semantic — the warmest colours bake to crusts, the background is the table cloth
export const pretzelKnotBakery: PatternGenerator = {
  name: 'pretzel-knot-bakery',
  displayName: 'Pretzel Knot Bakery',
  description:
    'Glossy pretzels, plaited loaves, knotted rolls, twisted rings and spiral buns made of dough ropes that go over and under, with coarse salt, sesame and poppy seeds, flour dust, a rolling pin and paper bags. Bakery, bread, Brezel, challah, knots.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const breadSize = getParam(options, paramDefs, 'breadSize');
    const knotMix = getParam(options, paramDefs, 'knotMix');
    const topping = getParam(options, paramDefs, 'topping');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const colours = withoutColor(withoutColor(fgColors, ink), pale);
    const single = colours.length === 1 && fgColors.length === 1;
    const brights = single ? [lerpColor(ink, pale, 0.35), lerpColor(ink, pale, 0.55)] : colours;
    const gold = single ? lerpColor(ink, pale, 0.6) : nearestHue(brights, 42);
    const warm = nearestHue(brights, 24);
    const look: Look = {
      bg,
      ink,
      pale,
      gold,
      leaf: nearestHue(brights, 130),
      brights,
      crusts: hasWarmth(fgColors)
        ? [lerpColor('#a8541f', warm, 0.22), lerpColor('#c4742c', gold, 0.25), lerpColor('#8d4420', warm, 0.12), lerpColor('#b5632a', gold, 0.12)]
        : brights,
    };

    // Table cloth with a wide check
    const place = forkPlaces(rand);
    const [clothRoll, first, angle] = rolls(place(0), 3);
    const check = lerpColor(bg, pick(brights, clothRoll), 0.16);
    const reach = Math.hypot(width, height) / 2 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate((angle - 0.5) * 0.5);
    const band = 0.105;
    ctx.fillStyle = withAlpha(check, 0.55);
    for (let i = -Math.ceil(reach / band / 2); i <= reach / band / 2; i++) {
      ctx.fillRect(i * 2 * band, -reach, band, reach * 2);
      ctx.fillRect(-reach, i * 2 * band, reach * 2, band);
    }
    ctx.restore();

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.205 * breadSize, jitter: 0.1 },
        { radius: 0.125 * breadSize, jitter: 0.12 },
        { radius: 0.066 * breadSize, jitter: 0.14, fill: 0.85 },
        { radius: 0.026, jitter: 0.4, fill: 0.5 },
      ],
    });
    // Flour, under everything
    const flour = contrastRatio(pale, bg) > 1.12 ? pale : lerpColor(bg, gold, 0.3);
    for (const { x, y, r, tier } of items) {
      if (tier === 3 || r < 6) continue;
      const stream = place(1, Math.floor((x - width / 2) / unit / 0.1), Math.floor((y - height / 2) / unit / 0.1), tier);
      if (stream() > 0.5) continue;
      const [a, far] = rolls(stream, 2);
      for (let i = 0; i < 34; i++) {
        const [b, d, s] = rolls(stream, 3);
        const w = (0.012 + s * s * 0.045) * r;
        if (w < 0.5) continue;
        disc(ctx, withAlpha(flour, 0.75), x + (Math.cos(a * TAU) * (0.7 + far * 0.2) + Math.cos(b * TAU) * d * 0.55) * r, y + (Math.sin(a * TAU) * (0.7 + far * 0.2) + Math.sin(b * TAU) * d * 0.55) * r, w);
      }
    }

    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const [kindRoll, tint, topRoll, special, other, flipRoll] = rolls(random, 6);
      const own = forkRand(random);
      const [cx, cy] = [Math.floor((x - width / 2) / unit / 0.4), Math.floor((y - height / 2) / unit / 0.4)];
      // Neighbours are different things wherever the canvas ends.
      const next = (count: number, by: number) => mod(Math.floor(first * 60) + cx * by + cy * (by + 1) + tier, count);
      const mirror = flipRoll < 0.5;
      const turn = (rotation / TAU - 0.5) * (tier === 0 ? 1.3 : TAU);
      const coloured = other < 0.2 && !single;
      const crust = coloured ? pick(brights, tint) : look.crusts[(next(look.crusts.length, 1) + Math.floor(tint * 1.6)) % look.crusts.length];
      const oven: Oven = { look, crust, turn, mirror, pixel: r };
      const bright = contrastingColor(bg, [brights[next(brights.length, 1)], ink], 1.3);
      ctx.save();
      ctx.translate(x, y);
      const lay = (angleBy = turn) => {
        ctx.rotate(angleBy);
        ctx.scale(mirror ? -r : r, r);
      };
      const bread = (kind: Kind) => {
        const ropes = shapeOf(kind, r > 70 ? 2 : 1);
        // One soft shadow for the whole bread
        ctx.save();
        ctx.translate(r * 0.05, r * 0.085);
        lay();
        ctx.strokeStyle = withAlpha(ink, 0.24);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        let thick = 0;
        for (const { knobs } of ropes) {
          knobs.forEach(([px, py, pr], i) => {
            thick = Math.max(thick, pr);
            if (i === 0) ctx.moveTo(px, py);
            else if (i % 2 === 0 || i === knobs.length - 1) ctx.lineTo(px, py);
          });
        }
        ctx.lineWidth = thick * (kind === 'pretzel' ? 1.25 : 1.95);
        if (kind === 'loaf') {
          ctx.beginPath();
          ctx.ellipse(-0.02, 0, 0.96, 0.44, 0, 0, TAU);
          ctx.fill();
        } else ctx.stroke();
        ctx.restore();
        lay();
        bake(ctx, oven, ropes);
        if (kind === 'pretzel' && r > 26) burst(ctx, look, crust, ropes[0], 0.425, 0.575, mirror ? 0.12 : -0.12, own);
        sprinkle(ctx, oven, ropes, pick(TOPPINGS[kind], topRoll), topping * (tier === 0 ? 1 : 0.75), own);
      };
      const slot = next(12, 5);
      if (tier === 0) {
        if (slot === 0) {
          lay();
          rollingPin(ctx, look, gold, bright);
        } else if (slot === 4 || slot === 9) {
          const lean = (rotation / TAU - 0.5) * 0.5;
          ctx.rotate(lean);
          ctx.scale(r * 0.98, r * 0.98);
          paperBag(ctx, { ...oven, turn: lean, mirror: false }, bright, own);
        } else bread(kindRoll < 0.92 - knotMix * 0.72 ? 'pretzel' : HEROES[next(HEROES.length, 1)]);
      } else if (tier === 1) {
        if (special < 0.09) {
          ctx.scale(r * 0.92, r * 0.92);
          saltBowl(ctx, look, bright, own);
        } else bread(kindRoll < 0.92 - knotMix * 0.72 ? 'pretzel' : SMALLER[next(SMALLER.length, 2)]);
      } else if (tier === 2) {
        if (special < 0.42) {
          ctx.rotate(turn * 0.5);
          ctx.scale(r, r);
          const straw = contrastingColor(bg, [gold, bright], 1.35);
          for (const [side, lean] of [[-0.3, -0.35], [0.3, 0.35], [0, 0]]) {
            ctx.save();
            ctx.translate(side * 1.1, Math.abs(side) * 0.3);
            ctx.rotate(lean);
            wheat(ctx, tone(look, straw, -0.35), side === 0 ? tone(look, straw, 0.15) : straw, 0, 0, 0.8);
            ctx.restore();
          }
          line(ctx, bright, 0.13, [[-0.2, 0.52], [0.2, 0.52]]);
        } else bread(kindRoll < 0.7 - knotMix * 0.45 ? 'pretzel' : pick(['roll', 'snail', 'roll', 'pretzel'] as const, topRoll));
      } else if (r > 3) {
        // Spilt salt and seeds
        const grain = special < 0.4 ? contrastingColor(bg, [pale, lerpColor(bg, ink, 0.28)], 1.3) : special < 0.75 ? contrastingColor(bg, [gold, ink], 1.4) : contrastingColor(bg, [ink, pale], 2);
        const size = Math.max(0.17, 1.3 / r);
        for (let i = 0; i < 5; i++) {
          const [a, d, t] = rolls(own, 3);
          const [px, py] = [Math.cos((i / 5 + a * 0.15) * TAU) * (0.35 + d * 0.5) * r, Math.sin((i / 5 + a * 0.15) * TAU) * (0.35 + d * 0.5) * r];
          if (special < 0.4) poly(ctx, grain, [0, 1, 2, 3].map((k): Dot => [px + Math.cos(t * 3 + (k * Math.PI) / 2) * size * r, py + Math.sin(t * 3 + (k * Math.PI) / 2) * size * r]));
          else if (special < 0.75) disc(ctx, grain, px, py, size * r * 1.1, size * r * 0.62, t * TAU);
          else disc(ctx, grain, px, py, size * r * 0.55);
        }
      }
      ctx.restore();
    }
  },
};
