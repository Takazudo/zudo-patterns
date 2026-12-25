import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beltWidth', label: 'Belt Width', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'winding', label: 'Winding (long runs to many turns)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── The belt ─────────

/** Unit of all measures below, as a share of the picture's short side */
const SCALE = 0.84;

/** Measures of the restaurant */
interface Plan {
  /** Width of the belt */
  belt: number;
  /** Counter on the guests' side */
  ledge: number;
  /** Between two runs of the belt with the kitchen, and with guests, between them */
  inner: number;
  outer: number;
}

interface Stop {
  x: number;
  y: number;
  /** Direction of travel */
  angle: number;
}

interface Loop {
  path: Dot[];
  length: number;
  at: (distance: number) => Stop;
  /** Cells left empty, large enough for a table */
  clearings: Dot[];
  /** Middles of the kitchen, and the joints between two of them */
  kitchens: Dot[];
  joints: { x: number; y: number; upright: boolean }[];
}

/**
 * One belt for the whole restaurant: it runs once around a random tree, so it
 * comes back to its start, passes everywhere and never crosses itself.
 */
function layBelt(random: Rand, cols: number, rows: number, { inner, outer }: Plan, winding: number, origin: Dot, wanted: number): Loop {
  const id = (col: number, row: number) => row * cols + col;
  const taken = new Uint8Array(cols * rows);
  const orders = Array.from({ length: cols * rows * 2 }, random);
  const holes = Array.from({ length: 24 }, () => [random(), random()]);
  const find = (roots: number[], i: number): number => {
    while (roots[i] !== i) i = roots[i] = roots[roots[i]];
    return i;
  };
  // Little winding: runs along the counter come first. Much winding: the short ways across do, so the belt turns all the time.
  const [alongX, alongY] = [Math.max(0, winding * 2 - 1) ** 2 * 0.8, Math.max(0, 0.6 - winding) * 2];
  const grow = (use: (a: number, b: number) => void) => {
    const edges: { a: number; b: number; weight: number }[] = [];
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const a = id(col, row);
      if (taken[a]) continue;
      if (col + 1 < cols && !taken[a + 1]) edges.push({ a, b: a + 1, weight: orders[a * 2] + alongX });
      if (row + 1 < rows && !taken[a + cols]) edges.push({ a, b: a + cols, weight: orders[a * 2 + 1] + alongY });
    }
    edges.sort((p, q) => p.weight - q.weight);
    const roots = Array.from(taken, (_, i) => i);
    let joined = 1;
    for (const { a, b } of edges) {
      const [ra, rb] = [find(roots, a), find(roots, b)];
      if (ra === rb) continue;
      roots[ra] = rb;
      joined++;
      use(a, b);
    }
    return joined === taken.reduce((sum, value) => sum + (value ? 0 : 1), 0);
  };

  const clearings: [number, number][] = [];
  for (const [a, b] of holes) {
    if (clearings.length >= wanted) break;
    // Not at the outside, where the picture's edge would cut the table
    const col = cols > 3 ? 1 + Math.floor(a * (cols - 2)) : Math.floor(a * cols);
    const row = rows > 2 ? 1 + Math.floor(b * (rows - 2)) : Math.floor(b * rows);
    if (clearings.some(([c, r]) => Math.abs(c - col) < 2 && Math.abs(r - row) < 2)) continue;
    taken[id(col, row)] = 1;
    if (grow(() => undefined)) clearings.push([col, row]);
    else taken[id(col, row)] = 0;
  }

  const right = new Uint8Array(cols * rows);
  const down = new Uint8Array(cols * rows);
  grow((a, b) => {
    if (b === a + 1) right[a] = 1;
    else down[a] = 1;
  });

  // Four places to a cell. Neighbouring places are linked unless a branch of the tree lies between them.
  const [w, h] = [cols * 2, rows * 2];
  const free = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && !taken[id(x >> 1, y >> 1)];
  const linkRight = (x: number, y: number) => {
    if (!free(x, y) || !free(x + 1, y)) return false;
    const at = id(x >> 1, y >> 1);
    if (x % 2 === 1) return right[at] === 1;
    return y % 2 === 0 ? !(y > 1 && down[at - cols]) : !down[at];
  };
  const linkDown = (x: number, y: number) => {
    if (!free(x, y) || !free(x, y + 1)) return false;
    const at = id(x >> 1, y >> 1);
    if (y % 2 === 1) return down[at] === 1;
    return x % 2 === 0 ? !(x > 1 && right[at - 1]) : !right[at];
  };
  const cell = inner + outer;
  const place = (x: number, y: number): Dot => [
    origin[0] + ((x >> 1) + 0.5) * cell + (x % 2 ? 0.5 : -0.5) * inner,
    origin[1] + ((y >> 1) + 0.5) * cell + (y % 2 ? 0.5 : -0.5) * inner,
  ];
  const first = taken.indexOf(0);
  const start: [number, number] = [(first % cols) * 2, Math.floor(first / cols) * 2];
  const corners: Dot[] = [];
  let [x, y] = start;
  let before: [number, number] | undefined;
  for (let i = 0; i < w * h; i++) {
    corners.push(place(x, y));
    const ways: [boolean, number, number][] = [
      [linkRight(x, y), x + 1, y],
      [linkDown(x, y), x, y + 1],
      [linkRight(x - 1, y), x - 1, y],
      [linkDown(x, y - 1), x, y - 1],
    ];
    const next = ways.find(([open, nx, ny]) => open && !(before && nx === before[0] && ny === before[1]));
    if (!next) break;
    before = [x, y];
    [x, y] = [next[1], next[2]];
    if (x === start[0] && y === start[1]) break;
  }

  // Round the corners
  const bend = Math.min(inner, outer) / 2;
  const path: Dot[] = [];
  const n = corners.length;
  corners.forEach((corner, i) => {
    const [a, b] = [corners[(i + n - 1) % n], corners[(i + 1) % n]];
    const [inX, inY] = [Math.sign(corner[0] - a[0]), Math.sign(corner[1] - a[1])];
    const [outX, outY] = [Math.sign(b[0] - corner[0]), Math.sign(b[1] - corner[1])];
    if (inX === outX && inY === outY) return;
    for (let k = 0; k <= 8; k++) {
      const t = (k / 8) * (Math.PI / 2);
      path.push([corner[0] - inX * bend * (1 - Math.sin(t)) + outX * bend * (1 - Math.cos(t)), corner[1] - inY * bend * (1 - Math.sin(t)) + outY * bend * (1 - Math.cos(t))]);
    }
  });
  const lengths = [0];
  path.forEach((point, i) => {
    const next = path[(i + 1) % path.length];
    lengths.push(lengths[i] + Math.hypot(next[0] - point[0], next[1] - point[1]));
  });
  const length = lengths[path.length];
  const at = (distance: number): Stop => {
    const d = ((distance % length) + length) % length;
    let [low, high] = [0, path.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lengths[middle] <= d) low = middle;
      else high = middle - 1;
    }
    const [from, to] = [path[low], path[(low + 1) % path.length]];
    const [px, py] = between(from, to, (d - lengths[low]) / Math.max(1e-6, lengths[low + 1] - lengths[low]));
    return { x: px, y: py, angle: Math.atan2(to[1] - from[1], to[0] - from[0]) };
  };

  const middle = (col: number, row: number): Dot => [origin[0] + (col + 0.5) * cell, origin[1] + (row + 0.5) * cell];
  const kitchens: Dot[] = [];
  const joints: Loop['joints'] = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    const i = id(col, row);
    if (taken[i]) continue;
    const [mx, my] = middle(col, row);
    kitchens.push([mx, my]);
    if (right[i]) joints.push({ x: mx + cell / 2, y: my, upright: false });
    if (down[i]) joints.push({ x: mx, y: my + cell / 2, upright: true });
  }
  return { path, length, at, clearings: clearings.map(([col, row]) => middle(col, row)), kitchens, joints };
}

// ── Dishes, on a plate of radius 1, lit from the upper left ─────────

interface Food {
  rice: string;
  nori: string;
  salmon: string;
  tuna: string;
  egg: string;
  green: string;
  brown: string;
  pink: string;
}

type Dish = (pen: Pen, food: Food, own: readonly number[]) => void;

function shine(pen: Pen, x: number, y: number, w: number, h: number, turn = 0) {
  pen.disc(withAlpha(pen.look.pale, 0.75), x, y, w, h, turn);
}

function riceBall(pen: Pen, rice: string, x = 0, y = 0) {
  pen.box(rice, x - 0.52, y - 0.12, 1.04, 0.42, 0.2);
  pen.stroke(deep(pen.look, rice, 0.25), 0.035, (c) => {
    for (const [gx, gy] of [[-0.36, 0.16], [-0.2, 0.22], [-0.02, 0.17], [0.16, 0.23], [0.33, 0.15]]) {
      c.moveTo(x + gx - 0.035, y + gy);
      c.lineTo(x + gx + 0.035, y + gy + 0.01);
    }
  });
}

const slab = (c: Ctx) => {
  c.moveTo(-0.66, 0.1);
  c.bezierCurveTo(-0.6, -0.4, 0.42, -0.46, 0.64, -0.06);
  c.quadraticCurveTo(0.74, 0.1, 0.56, 0.13);
  c.bezierCurveTo(0.2, 0.02, -0.3, 0.06, -0.5, 0.2);
  c.quadraticCurveTo(-0.68, 0.22, -0.66, 0.1);
  c.closePath();
};

/** Two pieces of sushi, one behind the other */
const pair = (draw: (pen: Pen, food: Food) => void): Dish => (pen, food) => {
  for (const y of [-0.36, 0.34]) pen.at(0, y, 0.94, (p) => {
    riceBall(p, food.rice);
    draw(p, food);
  }, -0.12);
};

const marbled = (color: (food: Food) => string, fat: number) => pair((pen, food) => {
  const flesh = color(food);
  pen.form(flesh, slab);
  pen.clip(slab, () => {
    pen.stroke(light(pen.look, flesh, fat), 0.055, (c) => {
      for (let i = 0; i < 6; i++) {
        c.moveTo(-0.5 + i * 0.22, -0.5);
        c.quadraticCurveTo(-0.5 + i * 0.22, -0.15, -0.66 + i * 0.22, 0.25);
      }
    });
    shine(pen, -0.12, -0.24, 0.26, 0.035, -0.1);
  });
});

const eggSushi = pair((pen, { egg, nori }) => {
  pen.form(deep(pen.look, egg, 0.18), (c) => c.roundRect(-0.6, -0.26, 1.2, 0.42, 0.07));
  pen.box(egg, -0.6, -0.32, 1.2, 0.32, 0.09);
  pen.stroke(deep(pen.look, egg, 0.22), 0.03, (c) => {
    c.moveTo(-0.5, -0.16);
    c.lineTo(0.5, -0.16);
  });
  pen.box(nori, -0.11, -0.35, 0.22, 0.62, 0.03);
  shine(pen, -0.36, -0.24, 0.12, 0.028);
});

const shrimpSushi = pair((pen, { salmon }) => {
  for (const side of [-1, 1]) pen.blob(deep(pen.look, salmon, 0.12), [[0.56, -0.06], [0.74, side * 0.16 - 0.1], [0.94, side * 0.2 - 0.1], [0.78, side * 0.03 - 0.06]]);
  const flesh = light(pen.look, salmon, 0.28);
  pen.form(flesh, slab);
  pen.clip(slab, () => {
    pen.stroke(deep(pen.look, salmon, 0.05), 0.085, (c) => {
      for (let i = 0; i < 5; i++) {
        c.moveTo(-0.42 + i * 0.25, -0.5);
        c.quadraticCurveTo(-0.3 + i * 0.25, -0.1, -0.42 + i * 0.25, 0.24);
      }
    });
    pen.curve(pen.look.pale, 0.035, [[-0.6, -0.02], [-0.1, -0.16], [0.56, -0.04]]);
  });
});

const octopusSushi = pair((pen, { tuna, rice }) => {
  const skin = lerpColor(tuna, pen.look.ink, 0.2);
  pen.form(rice, slab);
  pen.clip(slab, () => {
    pen.stroke(skin, 0.13, (c) => {
      c.moveTo(-0.7, 0.08);
      c.bezierCurveTo(-0.55, -0.4, 0.42, -0.42, 0.7, -0.02);
    });
    for (let i = 0; i < 6; i++) pen.ball(light(pen.look, skin, 0.65), -0.44 + i * 0.18, 0.0 - Math.sin((i + 0.6) * 0.52) * 0.09, 0.055, 0.045, 0, 0.02);
  });
});

function roll(pen: Pen, food: Food, x: number, y: number, r: number, fill: (pen: Pen) => void) {
  pen.at(x, y, r, (p) => {
    p.form(food.nori, (c) => {
      c.arc(0, 0.32, 1, 0, Math.PI);
      c.arc(0, 0, 1, Math.PI, TAU);
      c.closePath();
    }, 0.07);
    p.stroke(light(p.look, food.nori, 0.3), 0.06, (c) => c.arc(0, 0.2, 0.94, 0.2 * Math.PI, 0.8 * Math.PI));
    p.disc(food.rice, 0, 0, 0.86);
    p.stroke(deep(p.look, food.rice, 0.22), 0.05, (c) => {
      for (let i = 0; i < 9; i++) {
        const [gx, gy] = polar(0.68, i * 0.7);
        c.moveTo(gx - 0.05, gy);
        c.lineTo(gx + 0.05, gy + 0.03);
      }
    });
    fill(p);
  }, 0, false, 0.07);
}

const thinRolls: Dish = (pen, food, own) => {
  const filling = pick([food.green, food.tuna, food.egg, food.salmon], own[0]);
  for (const [x, y] of [[-0.4, -0.42], [0.4, -0.4], [-0.41, 0.36], [0.4, 0.38]]) roll(pen, food, x, y, 0.37, (p) => {
    p.disc(filling, 0, 0, 0.44);
    p.disc(light(p.look, filling, 0.35), -0.1, -0.1, 0.18);
  });
};

const thickRolls: Dish = (pen, food) => {
  for (const [x, y, turn] of [[-0.36, -0.3, 0.3], [0.4, 0.26, 1.6]]) roll(pen, food, x, y, 0.56, (p) => p.at(0, 0, 1, (q) => {
    q.box(food.egg, -0.5, -0.12, 0.4, 0.42, 0.08, 0.05);
    q.box(food.pink, -0.06, -0.46, 0.46, 0.32, 0.12, 0.05);
    q.disc(food.green, 0.24, 0.14, 0.24);
    q.disc(light(q.look, food.green, 0.5), 0.24, 0.14, 0.11);
    q.disc(food.brown, -0.08, 0.42, 0.18, 0.11);
  }, turn));
};

const boatSushi = (top: (pen: Pen, food: Food) => void): Dish => (pen, food) => {
  for (const [x, y] of [[-0.32, -0.32], [0.3, 0.3]]) pen.at(x, y, 1, (p) => {
    p.form(food.nori, (c) => {
      c.ellipse(0, 0.2, 0.52, 0.3, 0, 0, Math.PI);
      c.ellipse(0, -0.06, 0.52, 0.3, 0, Math.PI, TAU);
      c.closePath();
    });
    p.curve(light(p.look, food.nori, 0.32), 0.03, [[-0.4, 0.24], [0, 0.4], [0.4, 0.24]]);
    p.disc(food.rice, 0, -0.06, 0.47, 0.26);
    top(p, food);
  }, -0.12);
};

const roeSushi = boatSushi((pen, { salmon }) => {
  const [egg, dark] = [lerpColor(salmon, pen.look.pale, 0.06), deep(pen.look, salmon, 0.45)];
  for (const [x, y] of [[-0.3, -0.12], [-0.1, -0.22], [0.13, -0.21], [0.31, -0.1], [-0.36, 0.02], [-0.16, -0.05], [0.05, -0.08], [0.24, 0.02], [-0.22, 0.12], [0.01, 0.09], [0.16, 0.14]]) {
    pen.disc(dark, x, y, 0.125);
    pen.disc(egg, x, y, 0.1);
    pen.disc(pen.look.pale, x - 0.035, y - 0.04, 0.032);
  }
});

const urchinSushi = boatSushi((pen, { egg, green }) => {
  for (const [x, y, turn] of [[-0.24, -0.1, 0.3], [0.02, -0.18, 0], [0.26, -0.08, -0.3], [-0.1, 0.06, 0.2], [0.14, 0.08, -0.1]]) pen.ball(deep(pen.look, egg, 0.08), x, y, 0.17, 0.1, turn, 0.03);
  pen.blob(green, [[0.02, -0.06], [0.2, -0.36], [0.42, -0.34], [0.26, -0.12]], 0.03);
});

const handRoll: Dish = (pen, food) => pen.at(0, 0.05, 1, (p) => {
  for (const [x, y, color] of [[-0.3, -0.62, food.salmon], [0.02, -0.76, food.egg], [0.3, -0.6, food.green]] as const) p.limb(color, [[x * 0.5, -0.2], [x, y]], [0.13, 0.11]);
  p.ball(food.rice, 0, -0.34, 0.46, 0.22);
  p.poly(food.nori, [[-0.52, -0.42], [0.1, 0.92], [0.52, -0.34], [0.2, -0.16], [-0.18, -0.14]]);
  p.poly(light(p.look, food.nori, 0.2), [[-0.52, -0.42], [0.1, 0.92], [0.14, 0.0]], 0);
}, 0.35);

const tofuPouches: Dish = (pen, food) => {
  for (const [x, y] of [[-0.34, -0.24], [0.36, 0.22]]) pen.at(x, y, 1, (p) => {
    p.form(food.rice, (c) => c.ellipse(0, 0.26, 0.42, 0.16, 0, 0, TAU));
    p.blob(food.brown, [[-0.5, 0.24], [-0.36, -0.24], [-0.04, -0.44], [0.3, -0.26], [0.5, 0.2], [0.3, 0.28], [0, 0.16], [-0.3, 0.32]]);
    p.curve(deep(p.look, food.brown, 0.35), 0.035, [[-0.2, -0.16], [-0.02, -0.05], [0.18, -0.12]]);
    shine(p, -0.2, -0.22, 0.12, 0.04, -0.7);
  });
};

const sashimi: Dish = (pen, food) => {
  pen.blob(food.green, [[-0.2, -0.86], [0.16, -0.62], [0.62, -0.74], [0.58, -0.3], [0.84, 0.04], [0.4, 0.1], [0, 0.0], [-0.44, 0.06], [-0.8, -0.1], [-0.56, -0.4]]);
  pen.curve(deep(pen.look, food.green, 0.4), 0.03, [[0, 0.1], [0.05, -0.6]]);
  for (let i = 0; i < 4; i++) pen.at(-0.5 + i * 0.32, 0.12 + Math.abs(i - 1.5) * 0.06, 1, (p) => {
    const flesh = i % 2 ? food.tuna : food.salmon;
    p.box(flesh, -0.19, -0.42, 0.38, 0.78, 0.14);
    p.stroke(light(p.look, flesh, 0.5), 0.045, (c) => {
      for (const y of [-0.2, 0, 0.2]) {
        c.moveTo(-0.12, y + 0.06);
        c.lineTo(0.12, y - 0.04);
      }
    });
  }, -0.3 + i * 0.2);
  pen.ball(light(pen.look, food.green, 0.25), 0.56, 0.56, 0.17, 0.14);
};

const soup: Dish = (pen, food) => {
  pen.ball(food.tuna, 0, 0, 0.84);
  pen.disc(deep(pen.look, food.tuna, 0.6), 0, 0, 0.7);
  pen.disc(lerpColor(food.brown, food.egg, 0.35), 0, 0.03, 0.66);
  for (const [x, y, turn] of [[-0.28, -0.16, 0.3], [0.14, -0.3, 0.9], [0.3, 0.16, 0.1], [-0.16, 0.3, 0.6]]) pen.at(x, y, 1, (p) => p.box(p.look.pale, -0.13, -0.13, 0.26, 0.26, 0.03, 0.03), turn);
  for (const [x, y] of [[0.0, 0.02], [0.42, -0.14], [-0.42, 0.16]]) pen.blob(food.green, [[x - 0.12, y], [x, y - 0.1], [x + 0.13, y + 0.02], [x, y + 0.07]], 0.025);
};

const beans: Dish = (pen, food) => {
  for (const [x, y, turn] of [[-0.3, -0.42, 0.4], [0.34, -0.36, -0.5], [-0.42, 0.12, -0.2], [0.3, 0.12, 0.3], [-0.12, 0.5, 0.1], [0.06, -0.12, -0.8]]) pen.at(x, y, 1, (p) => {
    p.limb(food.green, [[-0.36, 0.03], [-0.16, -0.02], [0.06, 0], [0.34, -0.04]], [0.05, 0.13, 0.13, 0.04]);
    for (const bx of [-0.17, 0.03, 0.2]) p.disc(light(p.look, food.green, 0.4), bx, -0.03, 0.065, 0.055);
  }, turn);
};

const pudding: Dish = (pen, food) => {
  pen.ball(deep(pen.look, food.egg, 0.1), 0, 0.16, 0.66, 0.6);
  pen.ball(food.brown, 0, -0.1, 0.5, 0.42);
  pen.stroke(food.brown, 0.13, (c) => {
    for (const [x, y] of [[-0.36, 0.42], [0.06, 0.56], [0.42, 0.34]]) {
      c.moveTo(x * 0.8, 0.12);
      c.lineTo(x, y);
    }
  });
  pen.ball(pen.look.pale, 0, -0.18, 0.24, 0.17);
  pen.ball(food.tuna, 0.02, -0.32, 0.14);
  pen.curve(food.green, 0.045, [[0.05, -0.44], [0.12, -0.62], [0.28, -0.7]]);
  shine(pen, -0.03, -0.37, 0.04, 0.035);
};

const cake: Dish = (pen, food) => {
  pen.poly(light(pen.look, food.egg, 0.35), [[-0.7, 0.06], [0.6, -0.34], [0.6, 0.12], [-0.7, 0.52]]);
  pen.poly(food.tuna, [[-0.7, 0.24], [0.6, -0.16], [0.6, -0.04], [-0.7, 0.36]], 0);
  pen.poly(pen.look.pale, [[-0.74, 0.02], [0.34, -0.72], [0.64, -0.36]]);
  pen.limb(pen.look.pale, [[0.34, -0.72], [0.64, -0.36]], [0.09, 0.09]);
  pen.blob(food.tuna, [[0.06, -0.62], [0.28, -0.62], [0.2, -0.36], [0.06, -0.24], [-0.06, -0.4]]);
  pen.blob(food.green, [[0.02, -0.64], [0.18, -0.78], [0.34, -0.62], [0.18, -0.58]], 0.03);
};

const dumplingSticks: Dish = (pen, food) => {
  for (const [y, turn] of [[-0.32, -0.12], [0.34, -0.06]]) pen.at(0, y, 1, (p) => {
    p.line(deep(p.look, food.brown, 0.1), 0.07, [-0.84, 0.02], [0.9, 0.02]);
    [food.pink, food.rice, food.green].forEach((color, i) => {
      p.ball(color, -0.46 + i * 0.46, 0, 0.25);
      shine(p, -0.53 + i * 0.46, -0.1, 0.07, 0.045, -0.5);
    });
  }, turn);
};

const friedShrimp: Dish = (pen, food) => {
  for (const [y, turn] of [[-0.34, 0.2], [0.3, 0.05]]) pen.at(0, y, 1, (p) => {
    for (const side of [-1, 1]) p.blob(food.salmon, [[0.5, 0], [0.7, side * 0.18], [0.94, side * 0.2], [0.8, side * 0.03]]);
    p.blob(food.egg, [[-0.78, 0.02], [-0.62, -0.2], [-0.4, -0.15], [-0.2, -0.25], [0.02, -0.17], [0.24, -0.23], [0.56, -0.06], [0.52, 0.1], [0.22, 0.2], [0, 0.14], [-0.24, 0.23], [-0.48, 0.15], [-0.7, 0.2]]);
    p.curve(deep(p.look, food.egg, 0.3), 0.04, [[-0.55, 0.02], [-0.3, -0.06], [-0.1, 0.04], [0.14, -0.05], [0.34, 0.03]]);
  }, turn);
};

const fishCake: Dish = (pen, food) => {
  const crust = lerpColor(food.brown, food.egg, 0.45);
  pen.at(-0.02, 0, 1.05, (p) => {
    p.form(crust, (c) => {
      c.moveTo(-0.78, 0.02);
      c.bezierCurveTo(-0.6, -0.56, 0.16, -0.54, 0.42, -0.12);
      c.lineTo(0.84, -0.42);
      c.quadraticCurveTo(0.7, 0.0, 0.84, 0.42);
      c.lineTo(0.42, 0.14);
      c.bezierCurveTo(0.16, 0.54, -0.6, 0.56, -0.78, 0.02);
    });
    const line = deep(p.look, crust, 0.45);
    p.stroke(line, 0.045, (c) => {
      for (const [x, y] of [[-0.12, -0.18], [0.12, -0.14], [-0.02, 0.04], [0.22, 0.06], [-0.12, 0.24], [0.1, 0.24]]) {
        c.moveTo(x, y - 0.11);
        c.quadraticCurveTo(x + 0.15, y, x, y + 0.11);
      }
      c.moveTo(-0.32, -0.36);
      c.quadraticCurveTo(-0.16, 0, -0.32, 0.36);
      for (const y of [-0.18, 0, 0.18]) {
        c.moveTo(0.56, y * 0.7);
        c.lineTo(0.74, y * 1.3);
      }
    });
    p.disc(line, -0.5, -0.1, 0.06);
  }, -0.2);
};

const DISHES: readonly Dish[] = [
  marbled((food) => food.salmon, 0.5),
  thinRolls,
  roeSushi,
  eggSushi,
  shrimpSushi,
  marbled((food) => food.tuna, 0.12),
  thickRolls,
  pudding,
  octopusSushi,
  dumplingSticks,
  urchinSushi,
  sashimi,
  handRoll,
  soup,
  friedShrimp,
  tofuPouches,
  beans,
  fishCake,
  cake,
];

// ── What should not be on the belt ─────────

const napper: Dish = (pen, food, own) => {
  const coat = pick([food.brown, pen.look.pale, light(pen.look, food.nori, 0.4)], own[1]);
  const mark = distinct(coat, [deep(pen.look, coat, 0.35), light(pen.look, coat, 0.4)], 40);
  pen.ball(coat, 0, 0.04, 0.92, 0.84);
  pen.clip((c) => c.ellipse(0, 0.04, 0.9, 0.82, 0, 0, TAU), () => {
    for (const a of [3.5, 4.0, 4.5, 5.0, 5.5]) pen.line(mark, 0.11, polar(0.6, a, 0, 0.04), polar(1, a, 0, 0.04));
  });
  pen.limb(coat, [[0.76, 0.1], [0.66, 0.62], [0.1, 0.78], [-0.36, 0.6]], [0.15, 0.17, 0.15, 0.1]);
  for (const side of [-1, 1]) pen.poly(coat, [[-0.22 + side * 0.4, 0.12], [-0.22 + side * 0.36, -0.42], [-0.22 + side * 0.08, -0.16]]);
  pen.ball(coat, -0.22, 0.16, 0.42, 0.35);
  const line = contrastingColor(coat, [pen.look.ink, pen.look.pale], 3);
  pen.stroke(line, 0.05, (c) => {
    for (const side of [-1, 1]) {
      c.moveTo(-0.22 + side * 0.27, 0.12);
      c.quadraticCurveTo(-0.22 + side * 0.18, 0.21, -0.22 + side * 0.09, 0.12);
    }
    c.moveTo(-0.3, 0.32);
    c.quadraticCurveTo(-0.25, 0.37, -0.22, 0.3);
    c.quadraticCurveTo(-0.19, 0.37, -0.14, 0.32);
  });
  pen.disc(food.pink, -0.22, 0.25, 0.05, 0.035);
};

const shoe: Dish = (pen, food, own) => pen.at(0, 0, 1, (p) => {
  const upper = pick([food.tuna, food.green, food.egg], own[1]);
  p.blob(p.look.pale, [[-0.86, 0.3], [-0.84, -0.12], [-0.2, -0.2], [0.5, -0.02], [0.92, 0.18], [0.86, 0.46], [0, 0.48], [-0.7, 0.48]]);
  p.form(upper, (c) => {
    c.moveTo(-0.78, 0.22);
    c.lineTo(-0.8, -0.52);
    c.quadraticCurveTo(-0.5, -0.4, -0.2, -0.56);
    c.quadraticCurveTo(0.04, -0.14, 0.5, -0.06);
    c.quadraticCurveTo(0.84, 0.02, 0.82, 0.26);
    c.closePath();
  });
  p.disc(p.look.ink, -0.5, -0.48, 0.28, 0.08, -0.04);
  p.form(p.look.pale, (c) => {
    c.moveTo(0.56, 0.24);
    c.quadraticCurveTo(0.5, -0.02, 0.56, -0.04);
    c.quadraticCurveTo(0.86, 0.02, 0.82, 0.26);
    c.closePath();
  }, 0.03);
  p.stroke(p.look.pale, 0.06, (c) => {
    for (const [x, y] of [[-0.16, -0.36], [-0.02, -0.22], [0.16, -0.12]]) {
      c.moveTo(x - 0.1, y + 0.12);
      c.lineTo(x + 0.1, y);
    }
  });
}, -0.3);

const duck: Dish = (pen, food) => {
  pen.blob(food.egg, [[-0.84, -0.22], [-0.5, -0.06], [0.0, -0.1], [0.5, 0.06], [0.52, 0.42], [0.1, 0.66], [-0.44, 0.58], [-0.74, 0.24]]);
  pen.ball(food.egg, 0.3, -0.32, 0.4, 0.37);
  pen.blob(food.salmon, [[0.6, -0.38], [0.94, -0.36], [0.92, -0.16], [0.6, -0.16]]);
  pen.disc(pen.look.ink, 0.38, -0.42, 0.065);
  pen.curve(deep(pen.look, food.egg, 0.35), 0.05, [[-0.4, 0.14], [-0.12, 0.36], [0.16, 0.16]]);
  shine(pen, 0.14, -0.5, 0.1, 0.06, -0.6);
};

const toyCar: Dish = (pen, food, own) => pen.at(0, 0, 1, (p) => {
  const body = pick([food.tuna, food.green, food.pink], own[1]);
  for (const x of [-0.5, 0.46]) for (const y of [-0.46, 0.3]) p.box(p.look.ink, x - 0.17, y, 0.34, 0.16, 0.06);
  p.box(body, -0.84, -0.4, 1.68, 0.8, 0.26);
  p.box(light(p.look, body, 0.3), -0.42, -0.3, 0.78, 0.6, 0.14);
  p.box(lerpColor(p.look.ink, p.look.pale, 0.35), 0.18, -0.26, 0.24, 0.52, 0.08, 0.03);
  p.box(lerpColor(p.look.ink, p.look.pale, 0.35), -0.58, -0.24, 0.16, 0.48, 0.06, 0.03);
  for (const y of [-0.26, 0.26]) p.disc(food.egg, 0.76, y, 0.07, 0.09);
}, -0.5);

const STRAYS: readonly Dish[] = [napper, shoe, duck, toyCar];

// ── People from above: shoulders one unit wide, facing up the picture ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  trim: string;
}
type Head = (pen: Pen, wear: Wear) => void;

const crown = (pen: Pen, hair: string) => {
  pen.ball(hair, 0, 0, 0.27, 0.29);
  pen.curve(light(pen.look, hair, 0.3), 0.025, [[0.06, -0.24], [0.02, -0.02], [0.08, 0.2]]);
};
const nose = (pen: Pen, skin: string) => pen.ball(skin, 0, -0.27, 0.06, 0.07);
const eyes = (pen: Pen, color: string, apart: number, y: number, r = 0.035) => {
  for (const side of [-1, 1]) pen.disc(color, side * apart, y, r);
};
const ears = (pen: Pen, color: string, inside: string, points: readonly Dot[]) => {
  for (const side of [-1, 1]) {
    pen.poly(color, points.map(([x, y]): Dot => [x * side, y]));
    pen.poly(inside, points.map(([x, y]): Dot => [mix(x, 0.23, 0.45) * side, mix(y, 0.06, 0.45)]), 0);
  }
};

const HEADS: readonly Head[] = [
  (pen, { hair, skin }) => {
    nose(pen, skin);
    crown(pen, hair);
  },
  // A bun with a pin
  (pen, { hair, skin, trim }) => {
    nose(pen, skin);
    crown(pen, hair);
    pen.line(trim, 0.05, [-0.24, 0.26], [0.24, 0.12]);
    pen.ball(hair, 0, 0.19, 0.16);
  },
  // Bear
  (pen, { trim }) => {
    const { look } = pen;
    const fur = look.single ? toned(look, trim, 0.4) : toned(look, near(look, 25, 0.4), 0.36);
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.28, 0.06, 0.13);
      pen.disc(light(look, fur, 0.4), side * 0.28, 0.05, 0.065);
    }
    pen.ball(fur, 0, 0, 0.34, 0.32);
    pen.ball(light(look, fur, 0.5), 0, -0.24, 0.17, 0.14);
    pen.disc(look.ink, 0, -0.32, 0.075, 0.05);
    eyes(pen, look.ink, 0.17, -0.16);
  },
  // A cap, peak forward
  (pen, { top, trim }) => {
    pen.form(trim, (c) => {
      c.moveTo(-0.25, -0.12);
      c.bezierCurveTo(-0.22, -0.56, 0.22, -0.56, 0.25, -0.12);
      c.closePath();
    });
    const cap = distinct(top, [trim, pen.look.pale], 60);
    pen.ball(cap, 0, 0, 0.29, 0.29);
    pen.stroke(deep(pen.look, cap, 0.4), 0.022, (c) => {
      for (let i = 0; i < 6; i++) {
        c.moveTo(0, 0);
        c.lineTo(...polar(0.27, i * 1.047));
      }
    });
    pen.disc(pen.look.pale, 0, 0, 0.05);
  },
  // Grey hair around a bald crown
  (pen, { skin }) => {
    nose(pen, skin);
    pen.ball(lerpColor(pen.look.ink, pen.look.pale, 0.72), 0, 0.03, 0.29, 0.28);
    pen.disc(skin, 0, -0.05, 0.2, 0.22);
    pen.disc(withAlpha(pen.look.pale, 0.6), -0.06, -0.12, 0.07, 0.04, -0.6);
  },
  // Two plaits
  (pen, { hair, skin, trim }) => {
    nose(pen, skin);
    for (const side of [-1, 1]) {
      pen.limb(hair, [[side * 0.22, 0.05], [side * 0.36, 0.18], [side * 0.33, 0.42]], [0.08, 0.09, 0.04]);
      pen.ball(trim, side * 0.26, 0.07, 0.06, 0.06, 0, 0.02);
    }
    crown(pen, hair);
  },
  // Fox
  (pen) => {
    const { look } = pen;
    const fur = near(look, 18, 0.56);
    ears(pen, fur, look.ink, [[0.1, -0.02], [0.42, 0.12], [0.3, -0.18]]);
    pen.blob(fur, [[0, -0.5], [0.18, -0.24], [0.3, 0.0], [0.16, 0.24], [-0.16, 0.24], [-0.3, 0.0], [-0.18, -0.24]]);
    pen.blob(look.pale, [[0, -0.47], [0.14, -0.22], [0.2, -0.06], [0, -0.16], [-0.2, -0.06], [-0.14, -0.22]], 0);
    pen.disc(look.ink, 0, -0.45, 0.055, 0.045);
    eyes(pen, look.ink, 0.13, -0.13);
  },
  // A topknot
  (pen, { hair, skin }) => {
    pen.ball(skin, 0, 0, 0.27, 0.29);
    nose(pen, skin);
    pen.ball(hair, 0, 0.09, 0.27, 0.21);
    pen.limb(hair, [[0, 0.2], [0, -0.02], [0, -0.17]], [0.07, 0.06, 0.09]);
    pen.line(pen.look.pale, 0.05, [-0.06, 0.08], [0.06, 0.08]);
  },
  // A wide straw hat
  (pen, { trim }) => {
    const straw = near(pen.look, 45, 0.74);
    pen.ball(straw, 0, 0, 0.48);
    pen.stroke(deep(pen.look, straw, 0.25), 0.02, (c) => {
      for (let i = 0; i < 18; i++) {
        c.moveTo(...polar(0.3, i * 0.349));
        c.lineTo(...polar(0.45, i * 0.349 + 0.12));
      }
    });
    pen.ball(trim, 0, 0, 0.27);
    pen.ball(light(pen.look, straw, 0.25), 0.01, -0.01, 0.22, 0.21, 0, 0.02);
  },
  // Cat
  (pen, { trim }) => {
    const { look } = pen;
    const fur = look.single ? look.pale : lerpColor(look.ink, look.pale, 0.86);
    ears(pen, fur, near(look, 8, 0.7), [[0.08, 0.02], [0.36, 0.16], [0.31, -0.13]]);
    pen.ball(fur, 0, 0, 0.31, 0.29);
    pen.disc(deep(look, trim, 0.1), 0.12, 0.08, 0.16, 0.14, 0.4);
    pen.ball(fur, 0, -0.23, 0.13, 0.09);
    pen.disc(near(look, 8, 0.5), 0, -0.29, 0.045, 0.03);
    eyes(pen, look.ink, 0.15, -0.14);
  },
  // Curls and headphones
  (pen, { hair, skin, trim }) => {
    nose(pen, skin);
    for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.23, i * 0.698), 0.12);
    pen.disc(hair, 0, 0, 0.26);
    pen.arc(trim, 0.07, 0, 0.02, 0.31, Math.PI, TAU);
    for (const side of [-1, 1]) pen.ball(trim, side * 0.32, 0.04, 0.08, 0.13);
  },
  // Frog
  (pen) => {
    const { look } = pen;
    const skin = near(look, 125, 0.5);
    pen.ball(skin, 0, -0.02, 0.35, 0.31);
    for (const side of [-1, 1]) {
      pen.ball(skin, side * 0.19, -0.23, 0.12);
      pen.ball(look.pale, side * 0.19, -0.26, 0.075, 0.075, 0, 0.02);
      pen.disc(look.ink, side * 0.19, -0.29, 0.035);
    }
    pen.disc(light(look, skin, 0.3), -0.1, 0.06, 0.07, 0.05);
    pen.disc(light(look, skin, 0.3), 0.1, 0.12, 0.05, 0.04);
  },
  // A helmet with a plume
  (pen, { trim }) => {
    const steel = lerpColor(pen.look.ink, pen.look.pale, 0.62);
    pen.ball(steel, 0, 0, 0.31, 0.33);
    pen.box(pen.look.ink, -0.2, -0.27, 0.4, 0.07, 0.03, 0);
    pen.line(light(pen.look, steel, 0.5), 0.03, [-0.13, -0.12], [-0.13, 0.18]);
    pen.blob(trim, [[0, -0.12], [0.1, 0.1], [0.08, 0.4], [0, 0.56], [-0.08, 0.4], [-0.1, 0.1]]);
  },
];

interface Guest extends Wear {
  head: Head;
  /** Which hand holds the chopsticks, and how far it reaches */
  side: 1 | -1;
  reach: number;
  morsel: string | null;
}

function drawGuest(pen: Pen, { head, side, reach, morsel, ...wear }: Guest, seated = true) {
  const { look } = pen;
  const { top, skin, trim } = wear;
  // Stool
  pen.disc(withAlpha(look.ink, 0.28), 0.1, 0.26, 0.5, 0.42);
  if (seated) {
    pen.ball(trim, 0, 0.18, 0.44, 0.4);
    pen.arc(light(look, trim, 0.4), 0.05, 0, 0.18, 0.33, 0.4, 2.6);
  } else for (const side of [-1, 1]) pen.ball(look.ink, side * 0.17, 0.24, 0.11, 0.2);
  const hand: Dot = [side * 0.3, -0.62 - reach * 0.5];
  const rest: Dot = [-side * 0.36, -0.6];
  for (const [s, end] of [[-side, rest], [side, hand]] as const) {
    const elbow: Dot = [s * 0.56, -0.3];
    pen.limb(skin, [[s * 0.4, 0.05], elbow, end], [0.12, 0.1, 0.075]);
    pen.limb(top, [[s * 0.38, 0.08], elbow, between(elbow, end, 0.45)], [0.16, 0.13, 0.11]);
    pen.ball(skin, end[0], end[1], 0.09, 0.09);
  }
  if (seated) {
    // Chopsticks
    const tip: Dot = [hand[0] - side * 0.1, hand[1] - 0.42];
    const wood = near(look, 28, look.night ? 0.8 : 0.34);
    pen.line(wood, 0.045, [hand[0] + side * 0.05, hand[1] + 0.16], tip);
    pen.line(wood, 0.045, [hand[0] + side * 0.13, hand[1] + 0.13], [tip[0] + side * 0.1, tip[1]]);
    if (morsel) pen.ball(morsel, tip[0] + side * 0.05, tip[1] - 0.03, 0.12, 0.09, 0.3);
  }
  // Shoulders and collar
  pen.blob(top, [[-0.5, 0.06], [-0.3, -0.18], [0, -0.22], [0.3, -0.18], [0.5, 0.06], [0.34, 0.26], [0, 0.31], [-0.34, 0.26]]);
  pen.arc(trim, 0.05, 0, 0.0, 0.33, 0.5, 2.64);
  pen.at(0, -0.04, 1.05, (p) => head(p, wear));
}

function drawCook(pen: Pen, skin: string, food: Food, band: string, task: number) {
  const { look } = pen;
  const coat = lerpColor(look.pale, look.ink, 0.05);
  // Board with a fish
  pen.box(near(look, 32, 0.62), -0.56, -1.12, 1.12, 0.5, 0.07);
  if (task < 0.5) pen.at(-0.02, -0.88, 0.42, (p) => {
    const skinColor = pick([food.tuna, near(look, 210, 0.45)], task * 2);
    p.blob(skinColor, [[-1, 0], [-0.5, -0.34], [0.2, -0.3], [0.62, 0], [0.2, 0.3], [-0.5, 0.34]], 0.07);
    p.poly(skinColor, [[0.5, 0], [1, -0.36], [0.88, 0], [1, 0.36]], 0.07);
    p.disc(look.pale, -0.68, -0.06, 0.12);
    p.disc(look.ink, -0.68, -0.06, 0.06);
    p.curve(look.pale, 0.06, [[-0.42, -0.22], [-0.32, 0], [-0.42, 0.22]]);
  });
  else for (let i = 0; i < 4; i++) pen.box(i % 2 ? food.salmon : food.egg, -0.42 + i * 0.22, -1.04, 0.16, 0.32, 0.06);
  for (const side of [-1, 1]) {
    pen.limb(skin, [[side * 0.4, 0.05], [side * 0.6, -0.34], [side * 0.36, -0.68]], [0.12, 0.1, 0.075]);
    pen.limb(coat, [[side * 0.38, 0.08], [side * 0.58, -0.26], [side * 0.52, -0.46]], [0.16, 0.14, 0.12]);
    pen.ball(skin, side * 0.35, -0.7, 0.09);
  }
  pen.poly(lerpColor(look.ink, look.pale, 0.7), [[0.32, -0.74], [0.42, -0.74], [0.4, -1.24], [0.26, -1.12]]);
  pen.blob(coat, [[-0.5, 0.06], [-0.3, -0.18], [0, -0.22], [0.3, -0.18], [0.5, 0.06], [0.34, 0.26], [0, 0.31], [-0.34, 0.26]]);
  pen.arc(band, 0.07, 0, 0, 0.33, 0.5, 2.64);
  // Tall white hat
  const puffs = Array.from({ length: 18 }, (_, i): Dot => polar(i % 2 ? 0.44 : 0.36, (i * TAU) / 18, 0, -0.03));
  pen.blob(look.pale, puffs);
  pen.stroke(deep(look, look.pale, 0.28), 0.028, (c) => {
    for (let i = 0; i < 9; i++) {
      c.moveTo(...polar(0.12, (i * TAU) / 9, 0, -0.03));
      c.lineTo(...polar(0.33, (i * TAU) / 9, 0, -0.03));
    }
  });
  pen.arc(band, 0.05, 0, -0.03, 0.29, 3.6, 5.8);
}

// ── Things on the floor, about one unit in radius ─────────

const potted: Dish = (pen, food, own) => {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.25), 0.16, 0.24, 0.85);
  pen.ball(pick(look.brights, own[0]), 0, 0, 0.5);
  for (let i = 0; i < 9; i++) pen.at(0, 0, 1, (p) => {
    p.blob(i % 2 ? food.green : deep(look, food.green, 0.25), [[0.1, 0], [0.5, -0.2], [i % 2 ? 1.05 : 0.85, 0], [0.5, 0.2]]);
    p.line(light(look, food.green, 0.4), 0.05, [0.2, 0], [0.75, 0]);
  }, (i * TAU) / 9);
};
const dog: Dish = (pen, food, own) => {
  const { look } = pen;
  const coat = pick([food.brown, lerpColor(look.ink, look.pale, 0.86), lerpColor(look.ink, look.pale, 0.35)], own[0]);
  pen.disc(withAlpha(look.ink, 0.25), 0.12, 0.2, 0.6, 0.9);
  pen.limb(coat, [[0, 0.6], [0.1, 0.95], [0.34, 1.05]], [0.12, 0.09, 0.05]);
  pen.blob(coat, [[-0.36, 0.5], [-0.32, -0.1], [0, -0.3], [0.32, -0.1], [0.36, 0.5], [0, 0.75]]);
  pen.disc(light(look, coat, 0.35), 0.06, 0.34, 0.18, 0.22);
  pen.line(food.tuna, 0.14, [-0.24, -0.24], [0.24, -0.24]);
  pen.ball(coat, 0, -0.52, 0.33, 0.32);
  for (const side of [-1, 1]) pen.blob(deep(look, coat, 0.35), [[side * 0.22, -0.68], [side * 0.46, -0.6], [side * 0.46, -0.3], [side * 0.3, -0.4]]);
  pen.ball(light(look, coat, 0.3), 0, -0.82, 0.18, 0.18);
  pen.disc(look.ink, 0, -0.94, 0.09, 0.07);
};
const bag: Dish = (pen, food, own) => {
  const color = pick(pen.look.brights, own[0]);
  pen.disc(withAlpha(pen.look.ink, 0.25), 0.12, 0.2, 0.7, 0.5);
  pen.arc(deep(pen.look, color, 0.45), 0.11, 0, -0.3, 0.32, Math.PI, TAU);
  pen.box(color, -0.66, -0.34, 1.32, 0.78, 0.2);
  pen.line(light(pen.look, color, 0.45), 0.07, [-0.5, -0.1], [0.5, -0.1]);
  pen.disc(food.egg, 0, 0.06, 0.1);
};
const LITTER: readonly Dish[] = [potted, bag, potted, dog, potted, bag];

// scheme-mode: semantic — bg tints the floor, the darkest colour makes the belt, hues pick the food
export const sushiBeltLoops: PatternGenerator = {
  name: 'sushi-belt-loops',
  displayName: 'Sushi Belt Loops',
  description:
    'One conveyor belt winds through a whole sushi restaurant like a maze, seen from above. Plates of nigiri, rolls and pudding ride past guests, bears and chefs, and now and then a shoe, a toy duck or a sleeping cat.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beltWidth = getParam(options, paramDefs, 'beltWidth');
    const winding = getParam(options, paramDefs, 'winding');
    const guests = getParam(options, paramDefs, 'guests');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const scene = forkRand(rand);
    const place = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const food: Food = {
      rice: pale,
      nori: lerpColor(ink, near(look, 140, 0.3), 0.3),
      salmon: near(look, 18, 0.62),
      tuna: near(look, 4, 0.44),
      egg: near(look, 46, 0.72),
      green: near(look, 110, 0.5),
      brown: near(look, 28, 0.42),
      pink: near(look, 345, 0.72),
    };

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    // Plates shrink more slowly than the control grows and stop at a few pixels.
    const zoom = granularity > 1 ? granularity ** 0.62 : granularity;
    const unit = Math.max((SCALE * short) / zoom, Math.min(short, 70));
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit, height / unit];
    const pen = new Pen(ctx, look, unit, 0.004);
    const [marginX, marginY] = [options.width / unit / 2, options.height / unit / 2];
    const inFrame = (x: number, y: number, r: number) => Math.abs(x) < w / 2 + r && Math.abs(y) < h / 2 + r;

    const belt = 0.112 * beltWidth;
    const ledge = 0.036;
    const measures: Plan = { belt, ledge, inner: belt + 0.125, outer: belt + 2 * ledge + 0.165 };
    const cell = measures.inner + measures.outer;
    const cols = Math.max(2, Math.ceil(w / cell + 0.2));
    const rows = Math.max(2, Math.ceil(h / cell + 0.2));
    const slack: Dot = [cols * cell - w, rows * cell - h];
    const [slideX, slideY] = [scene(), scene()];
    const origin: Dot = [-w / 2 - slack[0] * mix(0.25, 0.75, slideX), -h / 2 - slack[1] * mix(0.25, 0.75, slideY)];
    const loop = layBelt(plan, cols, rows, measures, winding, origin, Math.max(1, Math.round((cols * rows) / 11)));

    // ── Floor of the dining room, kitchen tiles inside the loop
    const wood = near(look, 32, night ? 0.42 : 0.66);
    const floor = night ? lerpColor(bg, near(look, 30, 0.5), 0.3) : lerpColor(pale, near(look, 32, 0.7), 0.3);
    const board = night ? light(look, floor, 0.12) : deep(look, floor, 0.12);
    const tile = night ? lerpColor(bg, near(look, 205, 0.5), 0.45) : lerpColor(pale, near(look, 200, 0.6), 0.42);
    pen.flat(floor, -marginX, -marginY, marginX * 2, marginY * 2);
    const plank = 0.052;
    pen.stroke(board, 0.0025, (c) => {
      for (let i = Math.floor(-marginY / plank); i * plank < marginY; i++) {
        c.moveTo(-marginX, i * plank);
        c.lineTo(marginX, i * plank);
        const shift = place(0, i)() * 0.5;
        for (let k = Math.floor(-marginX / 0.5) - 1; k * 0.5 < marginX; k++) {
          c.moveTo((k + 1) * 0.5 + shift, i * plank);
          c.lineTo((k + 1) * 0.5 + shift, (i + 1) * plank);
        }
      }
    });
    const track = (c: Ctx) => {
      for (const point of loop.path) c.lineTo(...point);
      c.closePath();
    };
    ctx.save();
    ctx.translate(0.008, 0.014);
    pen.stroke(withAlpha(ink, night ? 0.45 : 0.2), belt + ledge * 2 + 0.012, track);
    ctx.restore();
    pen.stroke(deep(look, wood, 0.7), belt + ledge * 2 + 0.008, track);
    pen.stroke(wood, belt + ledge * 2, track);
    pen.stroke(light(look, wood, 0.28), belt + ledge * 2 - 0.012, track);
    pen.stroke(wood, belt + ledge * 2 - 0.02, track);
    pen.form(tile, track, 0);
    pen.clip(track, () => {
      const step = 0.043;
      pen.stroke(night ? light(look, tile, 0.12) : deep(look, tile, 0.1), 0.0025, (c) => {
        for (let x = Math.floor(-w / 2 / step) - 1; x * step < w / 2 + step; x++) {
          c.moveTo(x * step, -h / 2 - 0.1);
          c.lineTo(x * step, h / 2 + 0.1);
        }
        for (let y = Math.floor(-h / 2 / step) - 1; y * step < h / 2 + step; y++) {
          c.moveTo(-w / 2 - 0.1, y * step);
          c.lineTo(w / 2 + 0.1, y * step);
        }
      });
      ctx.save();
      ctx.translate(0.006, 0.01);
      pen.stroke(withAlpha(ink, night ? 0.4 : 0.22), belt + 0.014, track);
      ctx.restore();
    });
    const steel = lerpColor(ink, pale, night ? 0.72 : 0.8);
    const rubber = night ? lerpColor(ink, pale, 0.17) : lerpColor(ink, pale, 0.12);
    pen.stroke(ink, belt + 0.012, track);
    pen.stroke(steel, belt + 0.006, track);
    pen.stroke(ink, belt - 0.008, track);
    pen.stroke(rubber, belt - 0.012, track);
    // Links of the belt: thin crescents that show the way it runs
    const links = Math.round(loop.length / 0.03);
    const half = belt / 2 - 0.008;
    pen.stroke(lerpColor(rubber, pale, 0.2), 0.0028, (c) => {
      for (let i = 0; i < links; i++) {
        const { x, y, angle } = loop.at((i / links) * loop.length);
        if (!inFrame(x, y, 0.1)) continue;
        const [nx, ny] = [-Math.sin(angle), Math.cos(angle)];
        c.moveTo(x + nx * half, y + ny * half);
        c.quadraticCurveTo(x + Math.cos(angle) * 0.024, y + Math.sin(angle) * 0.024, x - nx * half, y - ny * half);
      }
    });

    // ── The kitchen
    const cloth = (own: readonly number[], at: number) => pick(brights, own[at]);
    const gap = measures.inner - belt;
    for (const [i, { x, y, upright }] of loop.joints.entries()) {
      if (!inFrame(x, y, 0.2)) continue;
      const own = rolls(place(1, i), 8);
      const long = measures.outer - 0.02;
      pen.at(x, y, 1, (p) => {
        const wide = gap * 0.46;
        p.flat(withAlpha(ink, 0.2), -long / 2 + 0.006, -wide / 2 + 0.01, long, wide, 0.01);
        p.box(steel, -long / 2, -wide / 2, long, wide, 0.01);
        p.line(light(look, steel, 0.5), 0.004, [-long / 2 + 0.012, -wide / 2 + 0.008], [long / 2 - 0.012, -wide / 2 + 0.008]);
        for (let k = 0; k < 4; k++) p.at((k - 1.5) * long * 0.24, 0, wide * 0.4, (q) => {
          const kind = (own[k] * 5) | 0;
          if (kind === 0) {
            // Tub of rice
            q.ball(food.brown, 0, 0, 0.95);
            q.disc(pale, 0, 0, 0.72);
            q.line(near(look, 40, 0.6), 0.16, [0.1, 0.1], [0.8, -0.8]);
          } else if (kind === 1) {
            for (const [dx, dy] of [[-0.4, 0.2], [0.35, 0.25], [0, -0.35]]) {
              q.ball(food.green, dx, dy, 0.42, 0.36);
              q.disc(light(look, food.green, 0.5), dx, dy, 0.2, 0.17);
            }
          } else if (kind === 2) {
            // A stack of plates
            for (let s = 0; s < 3; s++) q.ball(pick(brights, own[4] + s * 0.24 - Math.floor(own[4] + s * 0.24)), 0.1 - s * 0.1, 0.12 - s * 0.12, 0.78);
            q.disc(pale, -0.1, -0.12, 0.5);
          } else if (kind === 3) {
            q.ball(lerpColor(ink, pale, 0.3), 0, 0, 0.9);
            q.disc(lerpColor(food.brown, food.egg, 0.4), 0, 0, 0.7);
            q.stroke(withAlpha(pale, 0.8), 0.12, (c) => {
              c.moveTo(-0.3, 0.1);
              c.bezierCurveTo(-0.4, -0.3, 0.3, -0.1, 0.2, -0.5);
            });
          } else {
            for (let s = 0; s < 3; s++) q.box([food.salmon, food.tuna, food.egg][s], -0.8 + s * 0.56, -0.6, 0.46, 1.2, 0.16);
          }
        }, upright ? -Math.PI / 2 : 0, false, 0.09);
      }, upright ? Math.PI / 2 : 0);
    }
    for (const [i, [x, y]] of loop.kitchens.entries()) {
      if (!inFrame(x, y, 0.15)) continue;
      const own = rolls(place(2, i), 6);
      const turn = (Math.floor(own[0] * 4) * Math.PI) / 2;
      pen.at(...polar(0.024, turn + Math.PI / 2, x, y), 0.094, (p) => drawCook(p, pick(look.skins, own[1]), food, cloth(own, 2), own[3]), turn, false, 0.045);
    }

    // ── Plates at even distances
    const spacing = belt * 1.2;
    const count = Math.max(1, Math.round(loop.length / spacing));
    const plate = belt * 0.42;
    const order = scene();
    const start = scene();
    for (let i = 0; i < count; i++) {
      const { x, y } = loop.at(((i + start) / count) * loop.length);
      if (!inFrame(x, y, plate * 1.4)) continue;
      const own = rolls(place(3, i), 7);
      const color = brights[(i * 2 + Math.floor(own[0] * 2) + Math.floor(order * 7)) % brights.length];
      const stray = own[1] < 0.075;
      const dish = stray ? pick(STRAYS, own[2]) : DISHES[(i * 5 + Math.floor(own[2] * 3) + Math.floor(order * 97)) % DISHES.length];
      pen.at(x, y, plate, (p) => {
        p.disc(withAlpha(ink, 0.5), 0.08, 0.14, 1.03);
        p.ball(color, 0, 0, 1);
        const well = lerpColor(color, pale, 0.86);
        p.disc(well, 0, 0, 0.76);
        const dotted = Math.floor(own[3] * 3);
        if (dotted === 0) for (let k = 0; k < 12; k++) p.disc(well, ...polar(0.88, (k * TAU) / 12), 0.045);
        else if (dotted === 1) p.arc(well, 0.045, 0, 0, 0.88, 0, TAU);
        p.arc(deep(look, color, 0.35), 0.03, 0, 0, 0.76, 0, TAU);
        p.at(0, 0, 0.86, (q) => dish(q, food, own.slice(4)), (own[6] - 0.5) * 0.6);
      }, 0, false, 0.055);
    }

    // ── Guests at the counter, back to back but never on top of each other
    const area = loop.path.reduce((sum, [ax, ay], i) => {
      const [bx, by] = loop.path[(i + 1) % loop.path.length];
      return sum + ax * by - bx * ay;
    }, 0);
    const outside = area > 0 ? -1 : 1;
    const seat = belt / 2 + ledge + 0.03;
    const people: Dot[] = [];
    const near2 = (x: number, y: number, r: number) => people.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 < r * r);
    const samples = Array.from({ length: Math.ceil(loop.length / 0.02) }, (_, i) => loop.at(i * 0.02));
    const insideFloor = (x: number, y: number) => {
      let kitchen = false;
      loop.path.forEach(([ax, ay], i) => {
        const [bx, by] = loop.path[(i + 1) % loop.path.length];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) kitchen = !kitchen;
      });
      return !kitchen;
    };
    // Every test below asks about less than one square, so only the squares around a point count
    const SQUARE = 0.7;
    const squares = new Map<string, Dot[]>();
    for (const s of samples) {
      const key = `${Math.floor(s.x / SQUARE)},${Math.floor(s.y / SQUARE)}`;
      const list = squares.get(key);
      if (list) list.push([s.x, s.y]);
      else squares.set(key, [[s.x, s.y]]);
    }
    const offBelt = (x: number, y: number) => {
      let best = Infinity;
      for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) {
        for (const [sx, sy] of squares.get(`${Math.floor(x / SQUARE) + i},${Math.floor(y / SQUARE) + j}`) ?? []) best = Math.min(best, (sx - x) ** 2 + (sy - y) ** 2);
      }
      return best ** 0.5;
    };
    const wearOf = (own: readonly number[]): Guest => {
      const top = distinct(floor, [pick(brights, own[0]), pick(brights, own[1]), ink], 70);
      const trim = distinct(top, [pick(brights, own[2]), pale, ink], 80);
      const skin = distinct(top, [pick(look.skins, own[3]), ...look.skins], 60);
      return { top, trim, skin, hair: distinct(skin, [pick(look.hairs, own[4]), ...look.hairs], 60), head: pick(HEADS, own[5]), side: own[6] < 0.7 ? 1 : -1, reach: own[7], morsel: own[8] < 0.45 ? pick([food.salmon, food.tuna, food.egg, food.green], own[9]) : null };
    };
    const seats = Math.floor(loop.length / 0.112);
    const drawn: (() => void)[] = [];
    for (let i = 0; i < seats; i++) {
      const { x, y, angle } = loop.at((i / seats) * loop.length);
      const out = angle + (outside * Math.PI) / 2;
      const [gx, gy] = polar(seat, out, x, y);
      const own = rolls(place(4, i), 14);
      if (offBelt(gx, gy) < seat - 0.004 || near2(gx, gy, 0.1)) continue;
      people.push([gx, gy]);
      if (!inFrame(gx, gy, 0.12)) continue;
      const face = out - Math.PI / 2;
      if (own[10] > guests) {
        // An empty stool
        drawn.push(() => {
          pen.disc(withAlpha(ink, 0.25), gx + 0.006, gy + 0.01, 0.034);
          pen.ball(cloth(own, 0), gx, gy, 0.033, 0.033, 0, 0.004);
          pen.arc(light(look, cloth(own, 0), 0.45), 0.004, gx, gy, 0.022, 0, TAU);
        });
        continue;
      }
      drawn.push(() => {
        // Tea, soy sauce and empty plates on the counter
        const along = (d: number, more: number): Dot => polar(d, angle, ...polar(belt / 2 + ledge * more, out, x, y));
        if (own[11] < 0.6) {
          const [cx, cy] = along(0.045, 0.45);
          pen.ball(pick(brights, own[12]), cx, cy, 0.013, 0.013, 0, 0.004);
          pen.disc(near(look, 100, 0.62), cx, cy, 0.0085);
        } else for (let k = 0; k < 3; k++) {
          const [cx, cy] = along(0.045, 0.45);
          pen.ball(brights[(k + i) % brights.length], cx - k * 0.0025, cy - k * 0.004, 0.018, 0.018, 0, 0.003);
        }
        pen.at(gx, gy, 0.092, (p) => drawGuest(p, wearOf(own)), face, false, 0.045);
      });
    }

    // ── A party table or a fish tank in each clearing
    for (const [i, [x, y]] of loop.clearings.entries()) {
      const own = rolls(place(5, i), 10);
      if (!inFrame(x, y, 0.3)) continue;
      const room = Math.min(0.15, offBelt(x, y) - belt / 2 - ledge - 0.19);
      if ((own[0] + i * 0.5) % 1 < 0.5) {
        const chairs = 6;
        for (let k = 0; k < chairs; k++) {
          const a = ((k + own[1]) / chairs) * TAU;
          const [gx, gy] = polar(room + 0.036, a, x, y);
          if (near2(gx, gy, 0.085)) continue;
          people.push([gx, gy]);
          const theirs = rolls(place(6, i, k), 14);
          drawn.push(() => pen.at(gx, gy, 0.092, (p) => drawGuest(p, { ...wearOf(theirs), reach: 0.1 }), a - Math.PI / 2, false, 0.045));
        }
        const cover = pick(brights, own[2]);
        pen.disc(withAlpha(ink, 0.25), x + 0.012, y + 0.02, room);
        pen.ball(cover, x, y, room);
        pen.arc(distinct(cover, [pale, ink]), 0.006, x, y, room * 0.92, 0, TAU);
        drawn.push(() => pen.at(x, y, room * 0.8, (p) => {
          // A wooden boat full of sushi
          const hull = near(look, 30, 0.5);
          p.blob(hull, [[-1, 0], [-0.62, -0.42], [0.2, -0.46], [0.74, -0.24], [1.02, 0], [0.74, 0.24], [0.2, 0.46], [-0.62, 0.42]]);
          p.blob(light(look, hull, 0.42), [[-0.82, 0], [-0.54, -0.32], [0.2, -0.36], [0.66, -0.16], [0.78, 0], [0.66, 0.16], [0.2, 0.36], [-0.54, 0.32]], 0.02);
          p.line(deep(look, hull, 0.3), 0.05, [0.78, 0], [1.0, 0]);
          for (const [k, [dx, dy]] of ([[-0.52, -0.02], [-0.2, -0.16], [-0.2, 0.17], [0.13, -0.17], [0.13, 0.17], [0.44, 0]] as Dot[]).entries()) p.at(dx, dy, 0.19, (q) => DISHES[[1, 0, 2, 3, 5, 6][(k + Math.floor(own[3] * 6)) % 6]](q, food, own), 0, false, 0.07);
        }, (own[4] - 0.5) * 0.9, false, 0.03));
      } else {
        const water = near(look, 200, night ? 0.45 : 0.6);
        const [tw, th] = [room * 2.1, room * 1.5];
        pen.at(x, y, 1, (p) => {
          p.flat(withAlpha(ink, 0.25), -tw / 2 + 0.01, -th / 2 + 0.018, tw, th, 0.03);
          p.box(steel, -tw / 2, -th / 2, tw, th, 0.03);
          p.box(water, -tw / 2 + 0.016, -th / 2 + 0.016, tw - 0.032, th - 0.032, 0.022, 0.003);
          p.stroke(light(look, water, 0.4), 0.004, (c) => {
            for (let k = 0; k < 9; k++) {
              const [rx, ry] = [(own[k % 10] - 0.5) * tw * 0.7, ((k + 0.5) / 9 - 0.5) * th * 0.72];
              c.moveTo(rx - 0.02, ry);
              c.quadraticCurveTo(rx, ry - 0.008, rx + 0.02, ry);
            }
          });
          for (let k = 0; k < 5; k++) p.at(((k % 3) - 1) * tw * 0.27 + (own[k] - 0.5) * 0.02, (k < 3 ? -0.2 : 0.2) * th + (own[k + 3] - 0.5) * 0.02, 0.034, (q) => {
            const fish = [food.tuna, food.salmon, pale, food.egg, food.pink][k];
            q.blob(fish, [[-1, 0], [-0.4, -0.42], [0.3, -0.3], [0.7, 0], [0.3, 0.3], [-0.4, 0.42]], 0.1);
            q.poly(fish, [[0.55, 0], [1.15, -0.45], [0.95, 0], [1.15, 0.45]], 0.1);
            q.disc(ink, -0.62, -0.12, 0.1);
            q.curve(deep(look, fish, 0.4), 0.09, [[-0.3, -0.28], [-0.18, 0], [-0.3, 0.28]]);
          }, own[k + 1] * 1.2 - 0.6, own[k + 2] < 0.5);
        });
        for (let k = 0; k < 5; k++) {
          const theirs = rolls(place(6, i, k), 14);
          const a = ((k + 0.2 + own[5] * 0.6) / 5) * TAU;
          const [gx, gy]: Dot = [x + Math.cos(a) * (tw / 2 + 0.05), y + Math.sin(a) * (th / 2 + 0.055)];
          if (near2(gx, gy, 0.09) || offBelt(gx, gy) < seat + 0.03) continue;
          people.push([gx, gy]);
          drawn.push(() => pen.at(gx, gy, 0.088, (p) => drawGuest(p, { ...wearOf(theirs), reach: 0, morsel: null }, false), a - Math.PI / 2, false, 0.045));
        }
      }
    }

    // ── Plants, bags and a dog fill the rest of the floor
    const grid = 0.105;
    const [across, up] = [Math.ceil(w / 2 / grid) + 1, Math.ceil(h / 2 / grid) + 1];
    for (let row = -up; row <= up; row++) for (let col = -across; col <= across; col++) {
      const own = rolls(place(7, row, col), 8);
      const [x, y] = [(col + own[0] * 0.8) * grid, (row + own[1] * 0.8) * grid];
      if (own[2] > 0.62 || offBelt(x, y) < belt / 2 + ledge + 0.055 || near2(x, y, 0.098) || !insideFloor(x, y)) continue;
      if (loop.clearings.some(([cx, cy]) => Math.abs(cx - x) < 0.215 && Math.abs(cy - y) < 0.175)) continue;
      people.push([x, y]);
      drawn.push(() => pen.at(x, y, 0.045, (p) => pick(LITTER, own[3])(p, food, own.slice(4)), own[7] * TAU, false, 0.07));
    }
    for (const draw of drawn) draw();
    ctx.restore();
  },
};
