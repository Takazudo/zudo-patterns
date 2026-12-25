import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'furnitureSize', label: 'Furniture Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scrollwork', label: 'Scrollwork', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'crockery', label: 'Crockery', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

type Marks = Array<readonly [string, number[]]>;
const parsed = new Map<string, Marks>();
function parse(text: string): Marks {
  const known = parsed.get(text);
  if (known) return known;
  const marks: Marks = [...text.matchAll(/([A-Z])([^A-Z]*)/g)].map(([, name, rest]) => [name, (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)]);
  if (parsed.size < 4000) parsed.set(text, marks);
  return marks;
}

/** Path text with absolute numbers: M, L, Q, C, Z as in SVG, E x y rx ry [turn] for an ellipse, R x y w h [r] for a box. */
function trace(ctx: Ctx, text: string) {
  for (const [name, n] of parse(text)) {
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    }
  }
}

class Brush {
  constructor(readonly ctx: Ctx, /** Pixels to one unit */ readonly pixels: number) {}
  fill(color: string, path: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = width;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.stroke();
  }
  box(color: string, x: number, y: number, w: number, h: number) {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(x, y, w, h);
  }
  at(x: number, y: number, scale: number, turn: number, flip: number, draw: () => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(scale * flip, scale);
    draw();
    this.ctx.restore();
  }
  /**
   * One pull of a loaded brush along a line: a thick round head, a thin tail and
   * a white line along one side. A scroll is thickest on its way instead.
   */
  pull(color: string, light: string, width: number, points: readonly Dot[], scroll = false) {
    const last = points.length - 1;
    const left: Dot[] = [];
    const right: Dot[] = [];
    const inner: Dot[] = [];
    const rim: Dot[] = [];
    for (let i = 0; i <= last; i++) {
      const t = i / last;
      const [x, y] = points[i];
      const [ax, ay] = points[Math.max(0, i - 1)];
      const [bx, by] = points[Math.min(last, i + 1)];
      const long = Math.hypot(bx - ax, by - ay) || 1;
      const [nx, ny] = [-(by - ay) / long, (bx - ax) / long];
      const half = (width / 2) * (scroll ? Math.sin(Math.PI * Math.pow(t, 0.72)) * 0.86 + 0.14 * (1 - t) : t < 0.16 ? Math.sqrt(1 - ((0.16 - t) / 0.16) ** 2) : Math.pow((1 - t) / 0.84, 0.9));
      left.push([x + nx * half, y + ny * half]);
      right.push([x - nx * half, y - ny * half]);
      if (t > 0.08 && t < 0.86) {
        const thin = Math.sin(((t - 0.08) / 0.78) * Math.PI);
        inner.push([x + nx * half * (0.56 - 0.2 * thin), y + ny * half * (0.56 - 0.2 * thin)]);
        rim.push([x + nx * half * (0.56 + 0.16 * thin), y + ny * half * (0.56 + 0.16 * thin)]);
      }
    }
    this.shape(color, left, right);
    if (width * this.pixels > 2.6) this.shape(light, inner, rim);
  }
  private shape(color: string, there: Dot[], back: Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    there.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    for (let i = back.length - 1; i >= 0; i--) ctx.lineTo(back[i][0], back[i][1]);
    ctx.closePath();
    ctx.fill();
  }
}

const bow = ([x0, y0]: Dot, [cx, cy]: Dot, [x1, y1]: Dot, count = 10): Dot[] =>
  Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const u = 1 - t;
    return [u * u * x0 + 2 * u * t * cx + t * t * x1, u * u * y0 + 2 * u * t * cy + t * t * y1];
  });

// ── Painted flowers, scrolls and birds ──────────────────────────────────────

interface Pots {
  ground: string;
  /** Scrolls, flowers, second flowers and leaves on this ground */
  scroll: string;
  flower: string;
  bud: string;
  leaf: string;
  light: string;
  dark: string;
}

const petals = (count: number, radius: number, long: number, wide: number, from = 0) =>
  Array.from({ length: count }, (_, i) => {
    const angle = ((i + from) / count) * TAU;
    return `E${(Math.cos(angle) * radius).toFixed(2)} ${(Math.sin(angle) * radius).toFixed(2)} ${long} ${wide} ${angle.toFixed(3)}`;
  }).join('');
const ROUND = petals(7, 0.62, 0.38, 0.32);
const INNER = petals(6, 0.34, 0.26, 0.2, 0.5);
const RAYS = petals(9, 0.6, 0.4, 0.17);
const TICKS = Array.from({ length: 7 }, (_, i) => {
  const angle = (i / 7) * TAU;
  return `M${(Math.cos(angle) * 0.6).toFixed(2)} ${(Math.sin(angle) * 0.6).toFixed(2)}L${(Math.cos(angle) * 0.86).toFixed(2)} ${(Math.sin(angle) * 0.86).toFixed(2)}`;
}).join('');

function flower(brush: Brush, pots: Pots, x: number, y: number, r: number, kind: number) {
  const { flower: one, bud: two, light, dark } = pots;
  brush.at(x, y, r, 0, 1, () => {
    if (kind === 0) {
      brush.fill(one, ROUND);
      if (r * brush.pixels > 5) brush.line(light, 0.09, TICKS);
      brush.fill(lerpColor(one, dark, 0.32), 'E0 0 0.52 0.52');
      brush.fill(two, INNER);
      brush.fill(light, 'E0 0 0.2 0.2');
    } else if (kind === 1) {
      brush.fill(two, RAYS);
      brush.fill(one, 'E0 0 0.36 0.36');
      brush.fill(light, 'E-0.08 -0.08 0.14 0.14');
    } else {
      // Tulip, opening upwards
      brush.fill(two, 'M0 0.9C-0.5 0.4 -0.44 -0.5 0 -0.96C0.44 -0.5 0.5 0.4 0 0.9Z');
      brush.fill(one, 'M0 0.92C-0.9 0.8 -1 -0.1 -0.72 -0.84C-0.5 -0.5 -0.16 -0.1 0 0.92ZM0 0.92C0.9 0.8 1 -0.1 0.72 -0.84C0.5 -0.5 0.16 -0.1 0 0.92Z');
      if (r * brush.pixels > 5) brush.line(light, 0.08, 'M-0.66 -0.4Q-0.72 0.2 -0.34 0.6M0.66 -0.4Q0.72 0.2 0.34 0.6M0 -0.6L0 -0.1');
    }
  });
}

/** A scroll that leaves its root, winds around a flower, and throws leaves outwards */
function vine(brush: Brush, pots: Pots, root: Dot, [cx, cy]: Dot, r: number, wind: 1 | -1, rich: number, kind: number) {
  const from = Math.atan2(root[1] - cy, root[0] - cx);
  const open = from + wind * 0.9;
  const at = (angle: number, reach: number): Dot => [cx + Math.cos(angle) * reach, cy + Math.sin(angle) * reach];
  const turns = 1.12 * TAU;
  const spiral = Array.from({ length: 23 }, (_, i) => at(open + wind * (i / 22) * turns, r * mix(1, 0.5, i / 22)));
  const [ox, oy] = spiral[0];
  const tangent: Dot = [ox + Math.sin(open) * r * 0.5 * wind, oy - Math.cos(open) * r * 0.5 * wind];
  const count = Math.round(mix(2, 8, rich));
  const wide = r * 0.46;
  for (let i = 0; i < count; i++) {
    const angle = open + wind * ((i + 0.35) / count) * TAU * 0.86;
    const long = r * (i % 2 ? 0.62 : 0.86) * (1 - (i / count) * 0.25);
    const base = at(angle, r * 1.02);
    const tip = at(angle + wind * 0.62, r * 1.02 + long * 0.72);
    const knee = at(angle + wind * 0.14, r * 1.02 + long * 0.72);
    // The head of the stroke is the free end.
    brush.pull(i % 2 ? pots.leaf : pots.scroll, pots.light, wide * (i % 2 ? 0.7 : 0.86), bow(tip, knee, base, 8));
  }
  brush.pull(pots.scroll, pots.light, wide, [...bow(root, tangent, spiral[0], 7).slice(0, -1), ...spiral], true);
  flower(brush, pots, cx, cy, r * 0.56, kind);
}

function paintedBird(brush: Brush, pots: Pots, x: number, y: number, size: number, flip: number) {
  const { flower: one, bud: two, leaf, scroll, light, dark, ground } = pots;
  brush.at(x, y, size, 0, flip, () => {
    for (const [tx, ty, kx, ky, color] of [[-40, -14, -26, -16, two], [-44, -2, -28, -6, scroll], [-40, 11, -26, 6, two]] as const) brush.pull(color, light, 9, bow([tx, ty], [kx, ky], [-10, 0], 8));
    brush.line(contrastingColor(ground, [two, light, dark], 1.6), 1.8, 'M-2 11L-4 22M5 11L5 22');
    brush.fill(one, 'M34 -21C30 -30 18 -30 14 -20C10 -12 -2 -14 -14 -4C-14 10 4 17 14 10C24 4 26 -8 27 -14Z');
    brush.fill(contrastingColor(ground, [two, light, dark], 1.6), 'M33 -24L43 -19L31 -16Z');
    brush.pull(scroll, light, 11, bow([8, -5], [-4, -2], [-22, 7], 8));
    brush.pull(leaf, light, 7, bow([10, 3], [0, 6], [-14, 10], 8));
    brush.fill(light, 'E23 -21 2.8 2.8');
    brush.fill(dark, 'E23.6 -21 1.4 1.4');
    brush.line(one, 1.8, 'M20 -28Q16 -34 12 -35M23 -28.6Q22 -36 19 -38');
  });
}

type Design = (brush: Brush, pots: Pots, w: number, h: number, rich: number, flip: number) => void;

const bouquet: Design = (brush, pots, w, h, rich) => {
  const r = Math.min(w * 0.215, h * 0.15);
  brush.pull(pots.scroll, pots.light, r * 0.42, bow([0, h * 0.44], [r * 0.1, 0], [0, -h * 0.3], 12), true);
  for (const side of [-1, 1] as const) {
    vine(brush, pots, [0, h * 0.42], [side * w * 0.25, h * 0.17], r, side, rich, 1);
    vine(brush, pots, [0, h * 0.1], [side * w * 0.24, -h * 0.17], r * 0.86, side, rich, 0);
    brush.pull(pots.leaf, pots.light, r * 0.5, bow([side * w * 0.26, h * 0.42], [side * w * 0.08, h * 0.47], [0, h * 0.42], 8));
    if (rich > 0.45) brush.pull(pots.scroll, pots.light, r * 0.46, bow([side * w * 0.24, -h * 0.42], [side * w * 0.04, -h * 0.36], [0, -h * 0.24], 8));
  }
  flower(brush, pots, 0, h * 0.02, r * 0.72, 0);
  flower(brush, pots, 0, -h * 0.35, r * 0.82, 2);
};

const birdOnScroll: Design = (brush, pots, w, h, rich, flip) => {
  const r = Math.min(w * 0.22, h * 0.15);
  brush.at(0, 0, 1, 0, flip, () => {
    vine(brush, pots, [-w * 0.34, h * 0.44], [w * 0.16, h * 0.24], r * 1.1, 1, rich, 0);
    brush.pull(pots.scroll, pots.light, r * 0.4, bow([w * 0.4, h * 0.04], [0, h * 0.1], [-w * 0.42, h * 0.02], 10), true);
    brush.pull(pots.leaf, pots.light, r * 0.44, bow([-w * 0.36, h * 0.16], [-w * 0.24, h * 0.12], [-w * 0.1, h * 0.06], 8));
    vine(brush, pots, [-w * 0.4, -h * 0.12], [-w * 0.14, -h * 0.31], r * 0.8, -1, rich, 1);
    flower(brush, pots, w * 0.28, -h * 0.34, r * 0.62, 2);
    brush.pull(pots.leaf, pots.light, r * 0.3, bow([w * 0.4, -h * 0.2], [w * 0.32, -h * 0.2], [w * 0.28, -h * 0.28], 8));
    paintedBird(brush, pots, w * 0.02, -h * 0.05, Math.min(w / 96, h / 150), 1);
  });
};

const fountain: Design = (brush, pots, w, h, rich) => {
  const root: Dot = [0, h * 0.38];
  const arms = 2 + Math.round(rich * 2);
  for (let i = arms; i >= 1; i--) {
    const t = i / arms;
    for (const side of [-1, 1]) {
      const end: Dot = [side * w * mix(0.16, 0.4, t), mix(-h * 0.3, h * 0.24, t * t)];
      const over: Dot = [side * w * mix(0.06, 0.36, t), mix(-h * 0.26, -h * 0.1, t)];
      brush.pull(i % 2 ? pots.scroll : pots.leaf, pots.light, w * 0.115, bow(end, over, root, 12));
      flower(brush, pots, end[0], end[1], Math.min(w * 0.125, h * 0.085), i % 2);
      if (rich > 0.5) brush.pull(pots.leaf, pots.light, w * 0.085, bow([end[0] * 1.04, end[1] + h * 0.13], [end[0] * 0.8, end[1] + h * 0.08], [end[0] * 0.62, end[1] + h * 0.03], 8));
    }
  }
  brush.pull(pots.scroll, pots.light, w * 0.09, bow([0, -h * 0.26], [0, 0], root, 10));
  flower(brush, pots, 0, -h * 0.35, Math.min(w * 0.2, h * 0.13), 0);
  brush.fill(pots.flower, `M${-w * 0.17} ${h * 0.3}L${w * 0.17} ${h * 0.3}L${w * 0.1} ${h * 0.45}L${-w * 0.1} ${h * 0.45}Z`);
  brush.line(pots.light, Math.min(w, h) * 0.018, `M${-w * 0.14} ${h * 0.345}L${w * 0.14} ${h * 0.345}M${-w * 0.12} ${h * 0.4}L${w * 0.12} ${h * 0.4}`);
};

const garland: Design = (brush, pots, w, h, rich) => {
  const r = Math.min(w * 0.15, h * 0.33);
  for (const side of [-1, 1] as const) {
    vine(brush, pots, [side * r * 0.3, h * 0.2], [side * w * 0.25, 0], r, side, rich, 1);
    brush.pull(pots.leaf, pots.light, r * 0.5, bow([side * w * 0.47, -h * 0.3], [side * w * 0.42, h * 0.02], [side * w * 0.36, h * 0.14], 8));
    brush.pull(pots.scroll, pots.light, r * 0.5, bow([side * w * 0.47, h * 0.34], [side * w * 0.44, h * 0.08], [side * w * 0.38, 0], 8));
    brush.pull(pots.scroll, pots.light, r * 0.5, bow([side * w * 0.13, -h * 0.42], [side * w * 0.05, -h * 0.3], [0, 0], 8));
  }
  flower(brush, pots, 0, 0, Math.min(w * 0.12, h * 0.36), 0);
};

const twoBirds: Design = (brush, pots, w, h, rich) => {
  const size = Math.min(w / 190, h / 78);
  brush.pull(pots.scroll, pots.light, h * 0.08, bow([0, h * 0.42], [0, 0], [0, -h * 0.2], 8), true);
  for (const side of [-1, 1]) {
    brush.pull(pots.scroll, pots.light, h * 0.1, bow([side * w * 0.44, h * 0.32], [side * w * 0.2, h * 0.44], [0, h * 0.34], 10), true);
    if (rich > 0.45) brush.pull(pots.leaf, pots.light, h * 0.1, bow([side * w * 0.42, -h * 0.34], [side * w * 0.36, -h * 0.3], [side * w * 0.3, -h * 0.12], 8));
    brush.pull(pots.leaf, pots.light, h * 0.1, bow([side * w * 0.1, h * 0.1], [side * w * 0.03, h * 0.12], [0, h * 0.26], 8));
    paintedBird(brush, pots, side * w * 0.24, h * 0.04, size, -side);
  }
  flower(brush, pots, 0, -h * 0.2, h * 0.22, 2);
};

const TALL: Design[] = [bouquet, birdOnScroll, fountain];
const WIDE: Design[] = [garland, twoBirds];

// ── Room colours ────────────────────────────────────────────────────────────

interface Room {
  pale: string;
  ink: string;
  colors: string[];
  gold: string;
  leaf: string;
  red: string;
  blue: string;
  wood: string;
}

function mixPots({ pale, ink, colors, gold, leaf, red }: Room, ground: string, turn: number): Pots {
  const seen = colors.filter((color) => contrastRatio(color, ground) >= 1.6);
  const list = seen.length ? seen : [contrastingColor(ground, [pale, ink], 2)];
  const from = (color: string, i: number) => (list.includes(color) ? color : list[(turn + i) % list.length]);
  const scroll = list[turn % list.length];
  const rest = withoutColor(list, scroll);
  const one = from(turn % 2 ? red : gold, 1);
  const flowerColor = one === scroll ? rest[turn % rest.length] : one;
  const others = withoutColor(rest, flowerColor);
  return {
    ground,
    scroll,
    flower: flowerColor,
    bud: contrastRatio(ground, pale) > 2.2 ? lerpColor(pale, gold, 0.18) : others[(turn + 1) % others.length],
    leaf: list.includes(leaf) && leaf !== scroll && leaf !== flowerColor ? leaf : others[turn % others.length],
    light: pale,
    dark: ink,
  };
}

interface Joinery {
  brush: Brush;
  room: Room;
  body: string;
  trim: string;
  /** Grounds of the painted fields */
  fields: string[];
  rich: number;
  turn: number;
}

function field({ brush, room, trim, fields, rich, turn }: Joinery, x: number, y: number, w: number, h: number, design: Design, slot: number, flip = 1, arched = false) {
  const ground = fields[slot % fields.length];
  const path = (inset: number) => {
    const [l, t, r, b] = [x + inset, y + inset, x + w - inset, y + h - inset];
    return arched ? `M${l} ${b}L${l} ${t + h * 0.12}Q${l} ${t} ${(l + r) / 2} ${t}Q${r} ${t} ${r} ${t + h * 0.12}L${r} ${b}Z` : `M${l} ${t}L${r} ${t}L${r} ${b}L${l} ${b}Z`;
  };
  const rim = Math.min(1.7, Math.min(w, h) * 0.09);
  brush.fill(contrastingColor(trim, [room.ink, room.pale], 2), path(-0.45));
  brush.fill(trim, path(0));
  brush.fill(contrastingColor(trim, [room.ink, room.pale], 2), path(rim));
  brush.fill(ground, path(rim + 0.35));
  const [iw, ih] = [w - rim * 2 - 1.4, h - rim * 2 - 1.4];
  brush.at(x + w / 2, y + h / 2 + (arched ? h * 0.012 : 0), 1, 0, 1, () => {
    brush.ctx.beginPath();
    brush.ctx.rect(-iw / 2 - 0.4, -ih / 2 - 0.4, iw + 0.8, ih + 0.8);
    brush.ctx.clip();
    design(brush, mixPots(room, ground, turn + slot), iw, ih, rich, flip);
  });
}

/** A row of short brush strokes and dots, as on mouldings and posts */
function moulding({ brush, room }: Joinery, x: number, y: number, w: number, h: number, ground: string, upright = false) {
  brush.box(ground, x, y, w, h);
  const [long, deep] = upright ? [h, w] : [w, h];
  const count = Math.max(2, Math.round(long / (deep * 1.25)));
  const one = contrastingColor(ground, [room.gold, room.pale, room.ink], 1.7);
  const two = contrastingColor(ground, [room.pale, room.red, room.ink], 1.7);
  brush.at(x, y, 1, 0, 1, () => {
    if (upright) brush.ctx.transform(0, 1, 1, 0, 0, 0);
    for (let i = 0; i < count; i++) {
      const cx = ((i + 0.5) / count) * long;
      const step = long / count;
      if (i % 2) brush.fill(two, `E${cx} ${deep / 2} ${deep * 0.17} ${deep * 0.17}`);
      else brush.fill(one, `M${cx} ${deep * 0.14}Q${cx - step * 0.44} ${deep * 0.4} ${cx - step * 0.5} ${deep * 0.84}Q${cx - step * 0.1} ${deep * 0.72} ${cx} ${deep * 0.14}ZM${cx} ${deep * 0.14}Q${cx + step * 0.44} ${deep * 0.4} ${cx + step * 0.5} ${deep * 0.84}Q${cx + step * 0.1} ${deep * 0.72} ${cx} ${deep * 0.14}Z`);
    }
  });
}

// ── Crockery and small things. They stand on y = 0. ─────────────────────────

function plate(brush: Brush, room: Room, x: number, y: number, r: number, turn: number) {
  const { pale, ink, colors } = room;
  const edge = colors[turn % colors.length];
  brush.fill(withAlpha(ink, 0.2), `E${x + r * 0.1} ${y + r * 0.14} ${r} ${r}`);
  brush.fill(lerpColor(pale, ink, 0.16), `E${x} ${y} ${r} ${r}`);
  brush.fill(pale, `E${x} ${y} ${r * 0.95} ${r * 0.95}`);
  const mark = contrastingColor(pale, [edge, ink], 1.6);
  const other = contrastingColor(pale, [colors[(turn + 1) % colors.length], ink], 1.6);
  brush.at(x, y, r, 0, 1, () => {
    brush.line(mark, 0.07, 'E0 0 0.86 0.86');
    if (r * brush.pixels > 7) for (let i = 0; i < 10; i++) brush.at(0, 0, 1, (i / 10) * TAU, 1, () => brush.fill(i % 2 ? other : mark, 'M0 -0.62Q0.14 -0.7 0 -0.82Q-0.14 -0.7 0 -0.62Z'));
    brush.line(mark, 0.04, 'E0 0 0.56 0.56');
    const pots: Pots = { ground: pale, scroll: mark, flower: other, bud: contrastingColor(other, [mark, pale], 1.4), leaf: mark, light: pale, dark: ink };
    flower(brush, pots, 0, 0, 0.4, turn % 2);
  });
}

function horse(brush: Brush, room: Room, x: number, y: number, size: number, flip: number, color: string) {
  const { pale, ink, gold, leaf, blue } = room;
  const mark = contrastingColor(color, [gold, pale, ink], 1.6);
  const other = contrastingColor(color, [leaf, blue, pale, ink], 1.5);
  brush.at(x, y, size, 0, flip, () => {
    brush.fill(color, 'M-15 0L-16 -13C-19 -22 -8 -23 2 -21C5 -27 8 -33 13 -34L14.6 -37.4L16.6 -33.4C21 -31 24 -27 24.6 -24.4L22 -21.6L15.4 -23.6C14.6 -19 14 -14 14.6 0L7.4 0L6.4 -9L-7 -9L-7.8 0Z');
    brush.fill(contrastingColor(color, [ink, pale], 1.8), 'M12.6 -34C7 -33 3.4 -27 1.4 -21.6C4.6 -21.4 6.4 -23 7 -25.4C8 -26 9 -27.6 9.4 -29.6C10.6 -30.4 12 -32 12.6 -34Z');
    brush.line(mark, 1.5, 'M15.4 -23.4L18.6 -31M3 -20.6Q6 -14 13.6 -14.6');
    brush.fill(other, 'M-12 -21C-10 -12 2 -11 4.4 -20.4C-1 -21.8 -8 -22.2 -12 -21Z');
    brush.fill(mark, 'E-9 -17.6 1.3 1.3E-4 -15.4 1.3 1.3E1.4 -17 1.3 1.3E17.6 -28 0.8 0.8');
    brush.line(mark, 1.1, 'M-13 -3L-9.8 -3M9.6 -3L12.8 -3');
  });
}

function candles(brush: Brush, room: Room, x: number, y: number, size: number) {
  const { pale, ink, gold, red } = room;
  brush.at(x, y, size, 0, 1, () => {
    for (const cx of [-9, 0, 9]) {
      const top = cx ? -17 : -22;
      brush.fill(withAlpha(gold, 0.22), `E${cx} ${top - 13} 7 8`);
      brush.fill(contrastingColor(red, [pale, ink], 1.6), `R${cx - 1.7} ${top - 9} 3.4 9.4 0.6`);
      brush.fill(gold, `M${cx} ${top - 16.6}C${cx + 3} ${top - 12} ${cx + 1.8} ${top - 9.4} ${cx} ${top - 9.4}C${cx - 1.8} ${top - 9.4} ${cx - 3} ${top - 12} ${cx} ${top - 16.6}Z`);
      brush.fill(red, `M${cx - 3} ${top}L${cx + 3} ${top}L${cx + 2} ${top + 2.6}L${cx - 2} ${top + 2.6}Z`);
    }
    brush.line(red, 2, 'M-9 -15Q-9 -8 0 -8Q9 -8 9 -15M0 -20L0 -2');
    brush.fill(red, 'M-6 0Q-5 -4 0 -4Q5 -4 6 0Z');
    brush.fill(gold, 'E0 -8 1.6 1.6');
  });
}

function jug(brush: Brush, room: Room, x: number, y: number, size: number, turn: number, flip: number) {
  const { pale, ink, colors } = room;
  const color = turn % 3 ? pale : colors[turn % colors.length];
  const mark = contrastingColor(color, [colors[(turn + 1) % colors.length], colors[(turn + 2) % colors.length], ink, pale], 1.6);
  brush.at(x, y, size, 0, flip, () => {
    brush.line(lerpColor(color, ink, 0.2), 2, 'M6 -17C15 -18 14 -6 7 -6');
    brush.fill(color, 'M-5 0C-10 -4 -10 -12 -5 -16L-5.4 -22L-8 -23.4L5 -23L4.6 -16C10 -12 10 -4 5 0Z');
    brush.fill(mark, 'E0 -8.6 2.4 2.4E-4 -8.6 1.4 2.2E4 -8.6 1.4 2.2E0 -12.6 2.2 1.4E0 -4.6 2.2 1.4');
    brush.line(mark, 1, 'M-5 -17L4.6 -17');
  });
}

// ── Furniture. It stands on y = 0; the numbers are hundredths of a wall. ────

const feet = (brush: Brush, color: string, x: number, w: number) => brush.fill(color, `E${x + 4} -1.8 3.4 2.6E${x + w - 4} -1.8 3.4 2.6`);

function cupboard(tools: Joinery, designs: number[]) {
  const { brush, room, body, trim } = tools;
  const dark = lerpColor(body, room.ink, 0.34);
  feet(brush, dark, -27, 54);
  brush.box(body, -27, -84, 54, 80.6);
  // Crown
  brush.fill(dark, 'M-30 -84L-30 -87L-26 -89C-22 -96 -12 -94 -8 -90C-4 -99 4 -99 8 -90C12 -94 22 -96 26 -89L30 -87L30 -84Z');
  const crest = mixPots(room, dark, tools.turn);
  flower(brush, crest, 0, -90, 4.2, 0);
  for (const side of [-1, 1]) {
    brush.pull(crest.scroll, room.pale, 2.6, bow([side * 21, -90], [side * 14, -92], [side * 5, -87], 8));
    brush.pull(crest.leaf, room.pale, 2, bow([side * 25, -86.6], [side * 18, -86], [side * 8, -86], 8));
  }
  moulding(tools, -30, -84, 60, 4, trim);
  moulding(tools, -27, -80, 4, 74, dark, true);
  moulding(tools, 23, -80, 4, 74, dark, true);
  // Upper doors, drawer, lower doors
  for (const side of [0, 1]) field(tools, side ? 0.6 : -22, -78.6, 21.4, 41, TALL[designs[0] % 3], 0, side ? -1 : 1, true);
  field(tools, -22, -36, 44, 9.6, garland, 1);
  for (const side of [0, 1]) field(tools, side ? 0.6 : -22, -24.8, 21.4, 18.6, designs[1] % 2 ? garland : fountain, 2, side ? -1 : 1);
  brush.box(dark, -28.4, -6, 56.8, 2.8);
  const knob = contrastingColor(body, [room.gold, room.pale, room.ink], 1.7);
  brush.fill(knob, 'E-1.1 -58 0.9 0.9E1.1 -58 0.9 0.9E-1.1 -15.6 0.8 0.8E1.1 -15.6 0.8 0.8E-12 -31.2 0.8 0.8E12 -31.2 0.8 0.8');
}

function dresser(tools: Joinery, designs: number[], crockery: number, rand: Rand) {
  const { brush, room, body, trim, turn } = tools;
  const dark = lerpColor(body, room.ink, 0.34);
  const inside = lerpColor(body, room.ink, 0.52);
  const own = rolls(rand, 14);
  feet(brush, dark, -22, 44);
  brush.box(body, -22, -82, 44, 78.6);
  brush.fill(dark, 'M-25 -82L-25 -85C-16 -85 -12 -93 0 -93C12 -93 16 -85 25 -85L25 -82Z');
  flower(brush, mixPots(room, dark, turn), 0, -87.4, 3.2, 1);
  moulding(tools, -25, -82, 50, 3.4, trim);
  brush.box(inside, -18.6, -77, 37.2, 38);
  for (const [i, shelf] of [-58.4, -39].entries()) {
    for (let k = 0; k < 3; k++) {
      const x = (k - 1) * 11.8;
      const [there, what] = [own[i * 6 + k], own[i * 6 + k + 3]];
      if (there > crockery + 0.15) continue;
      if (what < 0.62) plate(brush, room, x, shelf - 5.8, 5.4, turn + k + i);
      else jug(brush, room, x, shelf, 0.5, turn + k + i, k === 2 ? 1 : -1);
    }
    brush.box(trim, -18.6, shelf, 37.2, 1.5);
  }
  // Scalloped edge over the shelves
  let edge = 'M-18.6 -77.4';
  for (let i = 0; i < 6; i++) edge += `Q${-18.6 + (i + 0.5) * 6.2} -70 ${-18.6 + (i + 1) * 6.2} -75`;
  brush.fill(trim, `${edge}L18.6 -78.4L-18.6 -78.4Z`);
  field(tools, -19, -36, 38, 9, garland, 1);
  field(tools, -19, -25, 38, 19, WIDE[designs[1] % 2], 0);
  brush.box(dark, -23.4, -6, 46.8, 2.8);
  brush.fill(contrastingColor(body, [room.gold, room.pale], 1.7), 'E0 -31.4 0.9 0.9');
}

function chest(tools: Joinery, designs: number[]) {
  const { brush, room, body, trim } = tools;
  const dark = lerpColor(body, room.ink, 0.36);
  feet(brush, dark, -31, 62);
  brush.box(body, -31, -26, 62, 22.6);
  brush.fill(dark, 'M-33 -25.6L-33 -29C-32 -37 -26 -38.6 -20 -38.6L20 -38.6C26 -38.6 32 -37 33 -29L33 -25.6Z');
  const lid = mixPots(room, dark, tools.turn + 1);
  brush.at(0, -32, 1, 0, 1, () => garland(brush, lid, 56, 11, tools.rich, 1));
  moulding(tools, -33, -27, 66, 2.6, trim);
  field(tools, -29.4, -23, 16, 17.4, fountain, 1);
  field(tools, -11.6, -23, 23.2, 17.4, WIDE[designs[0] % 2], 0);
  field(tools, 13.4, -23, 16, 17.4, fountain, 1, -1);
  // Iron bands, lock and handles
  const iron = lerpColor(room.ink, room.pale, 0.12);
  brush.fill(iron, 'R-27 -38.8 2.4 13 0.6R24.6 -38.8 2.4 13 0.6M-3 -29L3 -29L2.4 -22.6L0 -20.6L-2.4 -22.6Z');
  brush.fill(room.gold, 'E0 -26 0.9 1.2');
  brush.line(iron, 1.2, 'M-31 -20Q-35.4 -18 -31.4 -13M31 -20Q35.4 -18 31.4 -13');
  brush.box(dark, -32, -6, 64, 2.8);
}

function clock(tools: Joinery, designs: number[], time: number) {
  const { brush, room, body, trim } = tools;
  const { pale, ink, gold } = room;
  const dark = lerpColor(body, ink, 0.34);
  feet(brush, dark, -12, 24);
  // A long case with a round head and a belly
  const shell = 'M-12 -3.4L-12 -18Q-12 -21 -9 -23C-17 -32 -16 -48 -8 -58Q-7 -61 -9 -63C-17 -70 -15 -88 0 -90C15 -88 17 -70 9 -63Q7 -61 8 -58C16 -48 17 -32 9 -23Q12 -21 12 -18L12 -3.4Z';
  brush.fill(body, shell);
  brush.line(dark, 1.2, shell);
  brush.fill(dark, 'M-7 -88.6C-5 -94 -2.6 -92 0 -97C2.6 -92 5 -94 7 -88.6Z');
  brush.fill(gold, 'E0 -97 1.3 1.3');
  const edge = contrastingColor(body, [gold, pale, ink], 1.7);
  brush.fill(edge, 'E0 -76.4 10.6 10.6');
  brush.fill(pale, 'E0 -76.4 9.3 9.3');
  const pots = mixPots(room, pale, tools.turn);
  for (let i = 0; i < 12; i++) brush.fill(i % 3 ? contrastingColor(pale, [pots.scroll, ink], 1.8) : ink, `E${Math.sin((i / 12) * TAU) * 7.6} ${-76.4 - Math.cos((i / 12) * TAU) * 7.6} ${i % 3 ? 0.6 : 0.95} ${i % 3 ? 0.6 : 0.95}`);
  flower(brush, pots, 0, -76.4, 3.6, 1);
  for (const [turn, long, wide] of [[time * TAU, 4.6, 1.2], [time * 12 * TAU, 6.6, 0.8]]) brush.line(ink, wide, `M0 -76.4L${Math.sin(turn) * long} ${-76.4 - Math.cos(turn) * long}`);
  brush.fill(gold, 'E0 -76.4 1 1');
  // Belly with its own small window for the pendulum
  const belly = mixPots(room, body, tools.turn);
  brush.at(0, -40.6, 1, 0, 1, () => (designs[0] % 2 ? bouquet : fountain)(brush, belly, 23, 34, tools.rich, 1));
  brush.fill(belly.flower, 'E0 -60.6 2 2');
  moulding(tools, -10.6, -23.4, 21.2, 3, trim);
  field(tools, -10, -18.6, 20, 12.6, garland, 0);
  brush.box(dark, -13.4, -6, 26.8, 2.8);
}

// scheme-mode: semantic — strong colours for the furniture, lightest colour for the white brush lines, a pale tint for the wall
export const paintedFolkCupboards: PatternGenerator = {
  name: 'painted-folk-cupboards',
  displayName: 'Painted Folk Cupboards',
  description:
    'Old farmhouse cupboards, chests and longcase clocks covered in swirling brush-painted scrolls, tulips, roses and birds stand along a wall with painted plates, jugs, wooden horses and candlesticks.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const furnitureSize = getParam(options, paramDefs, 'furnitureSize');
    const scrollwork = getParam(options, paramDefs, 'scrollwork');
    const crockery = getParam(options, paramDefs, 'crockery');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const [toneStart, kindStart, wallRoll] = rolls(rand, 3);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.2);
    const poor = found.length < 2;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const colors = poor ? [tint(0.2), tint(0.78), tint(0.42)] : found;
    const gold = poor ? tint(0.8) : nearestHue(found, 45);
    const rest = withoutColor(colors, gold);
    const room: Room = {
      pale,
      ink,
      colors,
      gold,
      leaf: poor ? tint(0.4) : nearestHue(rest, 140),
      red: poor ? tint(0.2) : nearestHue(rest, 6),
      blue: poor ? tint(0.3) : nearestHue(rest, 215),
      wood: poor ? tint(0.45) : lerpColor(nearestHue(found, 28), ink, 0.4),
    };
    const bodies = (poor ? [tint(0.16), tint(0.34), tint(0.24)] : rest).map((color) => (contrastRatio(color, pale) < 3 ? lerpColor(color, ink, 0.24) : color));
    const walls = poor ? [tint(0.84)] : [lerpColor(pale, room.blue, 0.24), lerpColor(pale, gold, 0.3), lerpColor(pale, room.leaf, 0.24), lerpColor(pale, room.red, 0.2)];
    const wall = pick(walls, wallRoll);
    const wallDark = lerpColor(wall, ink, 0.14);

    // ── Walls, one above another ──
    const { width, height } = enterVisibleFrame(ctx, options);
    const wanted = (Math.min(width, height) / granularity / 113) * furnitureSize;
    const rows = Math.max(1, Math.round(height / (wanted * 114)));
    const unit = height / rows / 110;
    const size = Math.max(0.78, Math.min(1.08, wanted / unit));
    const brush = new Brush(ctx, unit * size);
    const half = width / unit / 2;
    for (let line = 0; line < rows; line++) {
      const row = line - Math.floor(rows / 2);
      const own = place(row, 5000);
      const [shift, order] = rolls(own, 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, Math.floor((height * line) / rows), width, Math.ceil(height / rows) + 1);
      ctx.clip();
      ctx.translate(width / 2, (height * (line + 1)) / rows);
      ctx.scale(unit, unit);
      brush.box(wall, -half, -111, half * 2, 112);
      // Boards on the wall, a painted beam above and boards on the floor
      ctx.fillStyle = wallDark;
      for (let i = Math.floor(-half / 9) - 1; i * 9 < half; i++) ctx.fillRect(i * 9 + shift * 9, -111, 0.5, 104);
      // Stencilled sprigs between the boards
      let sprigs = '';
      for (let i = Math.floor(-half / 9) - 1; i * 9 < half; i++) for (let k = 0; k < 8; k++) {
        const [sx, sy] = [(i + 0.5 + shift) * 9, -100 + k * 12 + (i % 2 ? 6 : 0)];
        sprigs += `E${sx} ${sy - 1.6} 0.9 1.5E${sx - 1.5} ${sy + 0.4} 1.4 0.8 0.6E${sx + 1.5} ${sy + 0.4} 1.4 0.8 -0.6`;
      }
      brush.fill(wallDark, sprigs);
      const base: Joinery = { brush, room, body: bodies[0], trim: gold, fields: [pale], rich: scrollwork, turn: 0 };
      const beam = lerpColor(room.wood, ink, 0.12);
      brush.box(beam, -half, -111, half * 2, 4.6);
      moulding(base, Math.floor(-half / 40) * 40, -110.4, (Math.ceil(half / 40) - Math.floor(-half / 40)) * 40, 3.4, beam);
      brush.box(room.wood, -half, -8, half * 2, 9);
      ctx.fillStyle = lerpColor(room.wood, ink, 0.3);
      ctx.fillRect(-half, -8.6, half * 2, 1);
      ctx.fillRect(-half, -4, half * 2, 0.5);
      for (let i = Math.floor(-half / 34) - 1; i * 34 < half; i++) {
        ctx.fillRect(i * 34 + shift * 34, -8, 0.6, 4);
        ctx.fillRect(i * 34 + shift * 34 + 17, -4, 0.6, 5);
      }

      const kindAt = (i: number) => {
        const cycle = [0, 2, 3, 1, 2];
        return cycle[(((i + Math.floor(kindStart * 5) + row * 2 + Math.floor(order * 2)) % 5) + 5) % 5];
      };
      const wide = (i: number) => ([60, 50, 68, 32][kindAt(i)] + 9) * size;
      const slots: Array<{ x: number; i: number }> = [];
      const start = (shift - 0.5) * 50;
      for (let i = 0, x = start; x - 40 < half; i++) {
        slots.push({ x: x + wide(i) / 2, i });
        x += wide(i);
      }
      for (let i = -1, x = start; x + 40 > -half; i--) {
        slots.push({ x: x - wide(i) / 2, i });
        x -= wide(i);
      }
      for (const { x, i } of slots) {
        const its = place(row, i);
        const [time, picA, picB, hangRoll, sideRoll, topRoll] = rolls(its, 6);
        const shelf = forkRand(its);
        const there = rolls(its, 8);
        const kind = kindAt(i);
        const tone = Math.floor(toneStart * 60) + i * 2 + row * 3 + 600;
        const body = bodies[tone % bodies.length];
        const contrasting = [pale, ...bodies.filter((color) => color !== body), lerpColor(gold, pale, 0.3)].filter((color) => contrastRatio(color, body) >= 1.3);
        const first = Math.floor(sideRoll * contrasting.length);
        // Middle tones make a poor ground: neither light nor dark paint stands out on them.
        const grounds = contrasting.map((color) => (contrastRatio(color, pale) > 1.5 && contrastRatio(color, pale) < 4 ? lerpColor(color, contrastRatio(color, pale) < 2.2 ? pale : ink, 0.4) : color));
        const tools: Joinery = {
          ...base,
          body,
          trim: contrastingColor(body, [gold, pale, ink], 1.7),
          turn: tone,
          fields: grounds.length ? [0, 1, 2].map((k) => grounds[(first + (k === 1 ? 1 : 0)) % grounds.length]) : [pale],
        };
        const designs = [Math.floor(picA * 6), Math.floor(picB * 6)];
        const flip = hangRoll < 0.5 ? 1 : -1;
        brush.at(x, -4.4, size, 0, 1, () => {
          const w = [60, 50, 68, 32][kind];
          brush.fill(withAlpha(ink, 0.24), `E2 0 ${w / 2 + 3} 2.6`);
          brush.fill(withAlpha(ink, 0.1), `R${-w / 2 + 5} ${kind === 2 ? -36 : -80} ${w} ${kind === 2 ? 34 : 78} 2`);
          if (kind === 0) cupboard(tools, designs);
          else if (kind === 1) dresser(tools, designs, crockery, shelf);
          else if (kind === 3) clock(tools, designs, time);
          else {
            // Plates on a rail, and small things on the lid
            chest(tools, designs);
            const rail = lerpColor(room.wood, ink, 0.05);
            const plates = 3;
            for (let k = 0; k < plates; k++) if (there[k] < crockery + 0.25) plate(brush, room, (k - 1) * 18.4, -86 + (k === 1 ? 0 : 1), 8.4, tone + k);
            brush.box(rail, -29, -77.4, 58, 2);
            brush.fill(rail, 'M-25 -76L-25 -71Q-20 -72 -19 -76ZM25 -76L25 -71Q20 -72 19 -76Z');
            for (let k = 0; k < 4; k++) if (there[k + 3] < crockery + 0.1) {
              brush.line(rail, 0.7, `M${(k - 1.5) * 9.4} -75.4L${(k - 1.5) * 9.4} -73.6`);
              brush.at((k - 1.5) * 9.4, -64.6, 0.36, 0, k % 2 ? 1 : -1, () => jug(brush, room, 0, 0, 1, tone + k, 1));
            }
            const mare = contrastingColor(wall, [[room.red, room.blue, room.leaf][tone % 3], room.red, ink], 1.9);
            const foal = contrastingColor(wall, [[room.blue, room.leaf, room.red][tone % 3], room.blue, ink], 1.9);
            if (topRoll < 0.6) {
              horse(brush, room, flip * 15, -38.4, 0.58, -flip, mare);
              horse(brush, room, flip * -3.4, -38.4, 0.38, -flip, foal);
              if (there[7] < crockery + 0.3) candles(brush, room, flip * -20, -38.4, 0.52);
            } else {
              candles(brush, room, 0, -38.4, 0.62);
              horse(brush, room, 18, -38.4, 0.5, -1, mare);
              horse(brush, room, -18, -38.4, 0.5, 1, foal);
            }
          }
        });
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
