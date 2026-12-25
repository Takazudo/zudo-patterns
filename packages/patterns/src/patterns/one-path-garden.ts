import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pathWidth', label: 'Path Width', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'winding', label: 'Winding', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'garden', label: 'Garden (tidy to lush)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Distance between two turns of the path, as a share of the short side. */
const PITCH = 0.122;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const mid = (a: Dot, b: Dot): Dot => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  ink: string;
  pale: string;
  lawn: string;
  path: string;
  kerb: string;
  soil: string;
  leaf: string;
  leafDark: string;
  leafLight: string;
  water: string;
  stone: string;
  brights: string[];
  skins: string[];
  hairs: string[];
  grey: string;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const single = new Set(fgColors).size === 1;
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const brights = single ? [0, 0.35, 0.62].map((by) => lerpColor(night ? pale : ink, night ? ink : pale, by)) : strong;
  const green = single ? brights[0] : nearestHue(strong, 135);
  const blue = single ? brights[1] : nearestHue(strong, 205);
  const warm = hasWarmth(fgColors) && !single;
  const lawn = night ? lerpColor(lerpColor(bg, green, 0.3), ink, 0.1) : lerpColor(green, pale, single ? 0.62 : contrastRatio(green, pale) < 1.8 ? 0 : 0.4);
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    ink,
    pale,
    lawn,
    path: night ? lerpColor(pale, green, 0.12) : lerpColor(pale, warm ? nearestHue(strong, 40) : pale, 0.12),
    kerb: lerpColor(lawn, ink, night ? 0.45 : 0.3),
    soil: lerpColor(lawn, ink, night ? 0.35 : 0.22),
    leaf: night ? lerpColor(green, ink, 0.35) : lerpColor(green, ink, 0.12),
    leafDark: lerpColor(green, ink, night ? 0.66 : 0.5),
    leafLight: lerpColor(green, pale, night ? 0.05 : 0.22),
    water: lerpColor(blue, pale, night ? 0.05 : 0.45),
    stone: lerpColor(ink, pale, 0.72),
    brights,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.86, 0.7, 0.78]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#a8622f'] : tones([0.1, 0.28, 0.04]),
    grey: lerpColor(ink, pale, 0.84),
    night,
  };
}

// ── The path ────────────────────────────────────────────────────────────────

interface Block {
  col: number;
  row: number;
  cols: number;
  rows: number;
}

interface Bed {
  from: Dot;
  to: Dot;
  /** Beds on one side of the path carry hedges, on the other side flowers. */
  hedge: boolean;
}

interface Plan {
  /** From the gate where one comes in to the gate where one leaves */
  walk: Dot[];
  beds: Bed[];
  blocks: Block[];
}

/**
 * Walk once around a random tree. The line around a tree never crosses itself and
 * passes every place, so the whole garden has exactly one path.
 */
function planPath(random: Rand, cols: number, rows: number, winding: number, wanted: number): Plan {
  const id = (col: number, row: number) => row * cols + col;
  const taken = new Uint8Array(cols * rows);
  const orders = Array.from({ length: cols * rows * 2 }, random);
  const blockRolls = Array.from({ length: 40 }, () => [random(), random(), random()]);

  const connected = () => {
    const start = taken.indexOf(0);
    const seen = new Uint8Array(cols * rows);
    const queue = [start];
    seen[start] = 1;
    for (let i = 0; i < queue.length; i++) {
      const [col, row] = [queue[i] % cols, Math.floor(queue[i] / cols)];
      for (const [c, r] of [[col - 1, row], [col + 1, row], [col, row - 1], [col, row + 1]]) {
        if (c < 0 || r < 0 || c >= cols || r >= rows || taken[id(c, r)] || seen[id(c, r)]) continue;
        seen[id(c, r)] = 1;
        queue.push(id(c, r));
      }
    }
    return queue.length === taken.reduce((sum, value) => sum + (value ? 0 : 1), 0);
  };
  const blocks: Block[] = [];
  for (const [a, b, c] of blockRolls) {
    if (blocks.length >= wanted) break;
    const [w, h] = c < 0.45 && cols > 5 ? [2, 1] : [1, 1];
    const col = Math.floor(a * (cols - w + 1));
    const row = Math.floor(b * (rows - h + 1));
    // Keep a turn of path between two clearings, and the lower edge free for the gates.
    if (row + h >= rows && rows > 2) continue;
    if (blocks.some((o) => col <= o.col + o.cols && o.col <= col + w && row <= o.row + o.rows && o.row <= row + h)) continue;
    for (let dc = 0; dc < w; dc++) taken[id(col + dc, row)] = 1;
    if (connected()) blocks.push({ col, row, cols: w, rows: h });
    else for (let dc = 0; dc < w; dc++) taken[id(col + dc, row)] = 0;
  }

  // A spanning tree. Little winding prefers long level runs.
  const edges: { a: number; b: number; weight: number }[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const at = id(col, row);
      if (taken[at]) continue;
      if (col + 1 < cols && !taken[at + 1]) edges.push({ a: at, b: at + 1, weight: orders[at * 2] * winding });
      if (row + 1 < rows && !taken[at + cols]) edges.push({ a: at, b: at + cols, weight: orders[at * 2 + 1] * (0.25 + 0.75 * winding) + (1 - winding) * 0.8 });
    }
  }
  edges.sort((p, q) => p.weight - q.weight);
  const root = Array.from({ length: cols * rows }, (_, i) => i);
  const find = (i: number): number => {
    while (root[i] !== i) {
      root[i] = root[root[i]];
      i = root[i];
    }
    return i;
  };
  const right = new Uint8Array(cols * rows);
  const down = new Uint8Array(cols * rows);
  for (const { a, b } of edges) {
    const [ra, rb] = [find(a), find(b)];
    if (ra === rb) continue;
    root[ra] = rb;
    if (b === a + 1) right[a] = 1;
    else down[a] = 1;
  }

  // Each cell of the tree has four places. Two neighbouring places are linked unless a branch lies between them.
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
  // Cut the ring open at the lower edge: one end comes in, the other goes out.
  const doors = Array.from({ length: cols }, (_, col) => col * 2).filter((x) => linkRight(x, h - 1));
  const door = doors[Math.floor(blockRolls[0][2] * doors.length)] ?? 0;
  const walk: Dot[] = [[door, h - 1]];
  let [x, y] = [door, h - 1];
  let [px, py] = [door + 1, h - 1];
  for (let i = 0; i < w * h; i++) {
    const options: [boolean, number, number][] = [
      [linkRight(x, y), x + 1, y],
      [linkRight(x - 1, y), x - 1, y],
      [linkDown(x, y), x, y + 1],
      [linkDown(x, y - 1), x, y - 1],
    ];
    const next = options.find(([open, nx, ny]) => open && !(nx === px && ny === py));
    if (!next) break;
    [px, py] = [x, y];
    [x, y] = [next[1], next[2]];
    walk.push([x, y]);
    if (x === door + 1 && y === h - 1) break;
  }

  // Beds lie wherever two neighbouring places are not linked.
  const beds: Bed[] = [];
  for (let by = 0; by < h; by++) {
    for (let bx = 0; bx < w; bx++) {
      if (!free(bx, by)) continue;
      if (free(bx + 1, by) && !linkRight(bx, by)) beds.push({ from: [bx + 0.5, by - 0.5], to: [bx + 0.5, by + 0.5], hedge: bx % 2 === 1 });
      if (free(bx, by + 1) && !linkDown(bx, by)) beds.push({ from: [bx - 0.5, by + 0.5], to: [bx + 0.5, by + 0.5], hedge: by % 2 === 1 });
    }
  }
  return { walk, beds, blocks };
}

// ── Drawing tools ───────────────────────────────────────────────────────────

class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit */
    readonly pixel: number,
  ) {}
  /** The same tools about another origin, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false, turn = 0) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = true) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.03, 1.7 / pixel);
      ctx.strokeStyle = lerpColor(color, look.ink, 0.75);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, rim = true, turn = 0) {
    this.form(color, (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  poly(color: string, points: readonly Dot[], rim = true) {
    this.form(color, (c) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    }, rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, r = 0, rim = true) {
    this.form(color, (c) => c.roundRect(x, y, w, h, r), rim);
  }
  line(color: string, width: number, points: readonly Dot[], rim = false) {
    const { ctx, look, pixel } = this;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const outer of rim ? [true, false] : [false]) {
      ctx.strokeStyle = outer ? lerpColor(color, look.ink, 0.75) : color;
      ctx.lineWidth = Math.max(width, 0.9 / pixel) + (outer ? Math.max(0.03, 1.7 / pixel) : 0);
      ctx.beginPath();
      points.forEach((point, i) => {
        if (i === 0) ctx.moveTo(...point);
        else if (points.length === 3 && i === 1) ctx.quadraticCurveTo(...point, ...points[2]);
        else if (points.length !== 3) ctx.lineTo(...point);
      });
      ctx.stroke();
    }
  }
}

// ── People. Feet at (0, 0), grown-ups 1 tall, walking to the right. ─────────

type Hair = 'short' | 'long' | 'bun' | 'curls' | 'bald' | 'cap' | 'hat';

interface Person {
  tall: number;
  top: string;
  bottom: string;
  dress?: boolean;
  skin: string;
  hair: string;
  style: Hair;
  hatColor?: string;
  stride?: number;
  stoop?: number;
  /** Where the front hand is, for example on a handle */
  hand?: Dot;
  /** Legs hidden, for people who sit */
  seated?: boolean;
}

function drawPerson(pen: Pen, x: number, y: number, person: Person, mirror = false) {
  const { tall, top, bottom, dress, skin, hair, style, stride = 1, stoop = 0, hand, seated } = person;
  pen.at(x, y, tall, (p) => {
    const lean = stoop * 0.14;
    const head = 0.125 + 0.06 * (1 - tall);
    const { ink } = p.look;
    if (!seated) {
      const leg = dress ? skin : bottom;
      for (const side of [-1, 1]) {
        const foot = side * 0.12 * stride;
        p.line(leg, 0.085, [[side * 0.035, -0.45], [foot * 0.8 + 0.03, -0.25], [foot, -0.04]], true);
        p.ball(ink, foot + 0.035, -0.025, 0.065, 0.032, false);
      }
    }
    if (style === 'long') p.ball(hair, lean - 0.045, -0.83, head * 0.86, 0.17);
    p.line(lerpColor(top, ink, 0.3), 0.07, [[lean - 0.05, -0.72], [-0.14, -0.6], [-0.13 - 0.05 * stride, -0.46]], true);
    p.form(top, (c) => {
      c.moveTo(lean - 0.12, -0.74);
      c.quadraticCurveTo(lean, -0.83, lean + 0.12, -0.74);
      if (dress) {
        c.quadraticCurveTo(0.1, -0.56, 0.21, seated ? -0.28 : -0.24);
        c.quadraticCurveTo(0, -0.2, -0.21, seated ? -0.28 : -0.24);
        c.quadraticCurveTo(-0.1, -0.56, lean - 0.12, -0.74);
      } else {
        c.lineTo(0.13, -0.42);
        c.lineTo(-0.13, -0.42);
      }
      c.closePath();
    });
    if (seated && !dress) p.line(bottom, 0.12, [[-0.02, -0.4], [0.2, -0.38]], true);
    const palm: Dot = hand ?? [0.13 + 0.08 * stride, -0.47];
    p.line(top, 0.07, [[lean + 0.03, -0.71], [(lean + palm[0]) / 2 + 0.02, -0.55 + (palm[1] + 0.47) * 0.5], palm], true);
    p.ball(skin, palm[0], palm[1], 0.038, 0.038, false);
    const [hx, hy] = [lean + 0.015, -0.9 + stoop * 0.03];
    if (style === 'bun') p.ball(hair, hx - head * 0.95, hy - head * 0.55, head * 0.45);
    p.ball(skin, hx, hy, head);
    if (style !== 'bald') {
      p.form(style === 'cap' ? person.hatColor ?? hair : hair, (c) => {
        c.arc(hx, hy, head * 1.04, Math.PI * 0.86, Math.PI * 1.86);
        c.quadraticCurveTo(hx + head * 0.2, hy - head * 0.5, hx - head * 0.35, hy - head * 0.1);
        c.closePath();
      }, false);
    }
    if (style === 'cap') p.line(person.hatColor ?? hair, 0.04, [[hx + head * 0.4, hy - head * 0.5], [hx + head * 1.5, hy - head * 0.42]]);
    if (style === 'curls') for (const [dx, dy] of [[-0.9, -0.1], [-0.75, -0.7], [-0.15, -1.05], [0.5, -0.9]]) p.ball(hair, hx + dx * head, hy + dy * head, head * 0.42, head * 0.42, false);
    if (style === 'hat') {
      const hat = person.hatColor ?? p.look.brights[0];
      p.ball(hat, hx, hy - head * 0.5, head * 1.75, head * 0.42);
      p.form(hat, (c) => c.arc(hx, hy - head * 0.55, head * 0.95, Math.PI, 0), false);
      p.line(lerpColor(hat, ink, 0.6), 0.028, [[hx - head * 0.92, hy - head * 0.66], [hx + head * 0.92, hy - head * 0.66]]);
    }
    p.ball(ink, hx + head * 0.48, hy + head * 0.05, 0.016, 0.022, false);
  }, mirror);
}

function drawDog(pen: Pen, x: number, y: number, size: number, coat: string, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    for (const lx of [-0.26, -0.16, 0.14, 0.24]) p.line(coat, 0.07, [[lx, -0.2], [lx + 0.02, -0.03]], true);
    p.line(coat, 0.06, [[-0.28, -0.32], [-0.42, -0.4], [-0.4, -0.58]], true);
    p.ball(coat, -0.02, -0.3, 0.3, 0.13);
    p.ball(coat, 0.32, -0.48, 0.14, 0.12);
    p.ball(coat, 0.45, -0.44, 0.09, 0.06, false);
    p.ball(lerpColor(coat, p.look.ink, 0.5), 0.24, -0.47, 0.055, 0.11, false, 0.3);
    p.ball(p.look.ink, 0.53, -0.46, 0.026, 0.026, false);
    p.ball(p.look.ink, 0.36, -0.52, 0.018, 0.022, false);
  }, mirror);
}

/** One age on the way from the first gate to the last. */
type Age = (pen: Pen, dress: Dress) => void;

interface Dress {
  a: string;
  b: string;
  c: string;
  skin: string;
  skin2: string;
  hair: string;
  hair2: string;
  mirror: boolean;
}

const wheel = (pen: Pen, x: number, r: number) => {
  pen.ball(pen.look.pale, x, -r, r, r);
  pen.ball(pen.look.ink, x, -r, r * 0.3, r * 0.3, false);
};

const AGES: readonly Age[] = [
  // In the pram
  (pen, d) => {
    drawPerson(pen, -0.36, 0, { tall: 0.96, top: d.a, bottom: d.b, dress: true, skin: d.skin, hair: d.hair, style: 'long', hand: [0.2, -0.56] });
    pen.line(pen.look.ink, 0.03, [[-0.17, -0.55], [0.02, -0.32]]);
    pen.form(d.c, (c) => {
      c.moveTo(-0.02, -0.4);
      c.lineTo(0.5, -0.4);
      c.quadraticCurveTo(0.46, -0.14, 0.24, -0.14);
      c.quadraticCurveTo(0.02, -0.14, -0.02, -0.4);
    });
    pen.ball(d.skin, 0.17, -0.45, 0.085);
    pen.form(lerpColor(d.c, pen.look.ink, 0.25), (c) => {
      c.moveTo(0.24, -0.4);
      c.arc(0.24, -0.4, 0.26, -Math.PI / 2 - 0.1, 0);
      c.closePath();
    });
    wheel(pen, 0.08, 0.075);
    wheel(pen, 0.4, 0.075);
  },
  // First steps on a hand
  (pen, d) => {
    drawPerson(pen, -0.2, 0, { tall: 0.98, top: d.b, bottom: d.a, skin: d.skin, hair: d.hair, style: 'short', stoop: 0.8, hand: [0.27, -0.34] });
    drawPerson(pen, 0.2, 0, { tall: 0.44, top: d.a, bottom: d.c, skin: d.skin, hair: d.hair2, style: 'curls', hand: [-0.22, -0.74] });
  },
  // Kite
  (pen, d) => {
    drawPerson(pen, 0, 0, { tall: 0.6, top: d.a, bottom: d.b, skin: d.skin, hair: d.hair, style: 'cap', hatColor: d.c, stride: 1.4, hand: [0.18, -0.95] });
    pen.line(pen.look.pale, 0.016, [[0.1, -0.57], [-0.12, -0.86], [-0.4, -1.12]]);
    pen.poly(d.b, [[-0.44, -1.46], [-0.24, -1.26], [-0.4, -1.08], [-0.6, -1.28]]);
    pen.poly(d.c, [[-0.44, -1.46], [-0.4, -1.08], [-0.6, -1.28]], false);
    pen.line(d.a, 0.03, [[-0.4, -1.08], [-0.52, -0.96], [-0.42, -0.84]]);
  },
  // Two friends with a skipping rope and a ball
  (pen, d) => {
    drawPerson(pen, -0.2, -0.05, { tall: 0.66, top: d.b, bottom: d.c, dress: true, skin: d.skin2, hair: d.hair2, style: 'bun', hand: [0.26, -0.52] });
    const { ctx, look } = pen;
    ctx.strokeStyle = look.ink;
    ctx.lineWidth = Math.max(0.018, 1 / pen.pixel);
    ctx.beginPath();
    ctx.ellipse(-0.2, -0.4, 0.27, 0.44, 0, 0, TAU);
    ctx.stroke();
    drawPerson(pen, 0.28, 0, { tall: 0.62, top: d.a, bottom: d.b, skin: d.skin, hair: d.hair, style: 'short', stride: 1.3 });
    pen.ball(d.c, 0.52, -0.08, 0.08);
  },
  // Scooter
  (pen, d) => {
    wheel(pen, -0.24, 0.07);
    wheel(pen, 0.26, 0.07);
    pen.line(d.c, 0.045, [[-0.24, -0.08], [0.22, -0.08]], true);
    pen.line(pen.look.ink, 0.035, [[0.24, -0.08], [0.16, -0.62]]);
    drawPerson(pen, -0.06, -0.09, { tall: 0.76, top: d.a, bottom: d.b, skin: d.skin, hair: d.hair, style: 'cap', hatColor: d.b, stride: 0.7, hand: [0.28, -0.7] });
  },
  // School days
  (pen, d) => {
    pen.box(d.c, -0.27, -0.7, 0.18, 0.28, 0.06);
    drawPerson(pen, 0, 0, { tall: 0.88, top: d.a, bottom: d.b, skin: d.skin, hair: d.hair, style: 'long', hand: [0.16, -0.56] });
    pen.box(d.b, 0.08, -0.56, 0.17, 0.12, 0.01);
  },
  // Young love
  (pen, d) => {
    drawPerson(pen, 0.17, 0, { tall: 0.95, top: d.b, bottom: d.c, dress: true, skin: d.skin2, hair: d.hair2, style: 'long', stride: 0.7 });
    drawPerson(pen, -0.17, 0, { tall: 1.02, top: d.a, bottom: d.c, skin: d.skin, hair: d.hair, style: 'short', stride: 0.7, hand: [0.24, -0.47] });
    const { ctx } = pen;
    ctx.fillStyle = d.a;
    ctx.beginPath();
    ctx.moveTo(0, -1.18);
    ctx.bezierCurveTo(-0.2, -1.34, -0.08, -1.46, 0, -1.34);
    ctx.bezierCurveTo(0.08, -1.46, 0.2, -1.34, 0, -1.18);
    ctx.fill();
  },
  // Wedding day
  (pen, d) => {
    const white = lerpColor(pen.look.pale, d.b, 0.08);
    pen.form(white, (c) => {
      c.moveTo(0.05, -0.98);
      c.quadraticCurveTo(-0.28, -0.6, -0.3, -0.02);
      c.lineTo(0.2, -0.02);
      c.closePath();
    });
    drawPerson(pen, 0.13, 0, { tall: 0.97, top: white, bottom: white, dress: true, skin: d.skin2, hair: d.hair2, style: 'bun', stride: 0.5, hand: [0.2, -0.56] });
    for (const [dx, dy] of [[0, 0], [0.07, -0.04], [0.05, 0.05]]) pen.ball(d.a, 0.33 + dx, -0.58 + dy, 0.05, 0.05, false);
    drawPerson(pen, -0.24, 0, { tall: 1.04, top: lerpColor(pen.look.ink, d.c, 0.35), bottom: pen.look.ink, skin: d.skin, hair: d.hair, style: 'short', stride: 0.5, hand: [0.22, -0.5] });
  },
  // Child on the shoulders
  (pen, d) => {
    drawPerson(pen, 0, 0, { tall: 1.02, top: d.a, bottom: d.b, skin: d.skin, hair: d.hair, style: 'short', hand: [0.16, -0.78] });
    drawPerson(pen, -0.01, -0.58, { tall: 0.5, top: d.c, bottom: d.b, skin: d.skin, hair: d.hair2, style: 'curls', seated: true, hand: [0.24, -0.98] });
  },
  // With the dog
  (pen, d) => {
    drawPerson(pen, -0.2, 0, { tall: 1, top: d.b, bottom: d.c, skin: d.skin, hair: d.hair, style: 'cap', hatColor: d.a, hand: [0.22, -0.5] });
    pen.line(d.a, 0.02, [[0.02, -0.5], [0.16, -0.24], [0.33, -0.34]]);
    drawDog(pen, 0.32, 0, 0.62, lerpColor(d.hair2, pen.look.pale, 0.35), false);
  },
  // Gardener
  (pen, d) => {
    drawPerson(pen, -0.3, 0, { tall: 0.98, top: d.a, bottom: d.b, skin: d.skin, hair: d.hair, style: 'hat', hatColor: lerpColor(d.c, pen.look.pale, 0.4), hand: [0.24, -0.42] });
    pen.line(pen.look.ink, 0.035, [[-0.08, -0.41], [0.12, -0.24]]);
    pen.ball(pen.look.leafLight, 0.24, -0.44, 0.13, 0.12);
    for (const [dx, dy] of [[0.18, -0.52], [0.29, -0.5], [0.24, -0.42]]) pen.ball(d.c, dx, dy, 0.045, 0.045, false);
    pen.poly(d.b, [[0.02, -0.38], [0.48, -0.38], [0.38, -0.17], [0.12, -0.17]]);
    wheel(pen, 0.36, 0.08);
  },
  // Picking flowers
  (pen, d) => {
    drawPerson(pen, 0, 0, { tall: 0.94, top: d.c, bottom: d.a, dress: true, skin: d.skin, hair: pen.look.grey, style: 'hat', hatColor: d.a, stride: 0.6, hand: [0.2, -0.44] });
    pen.box(lerpColor(d.hair, pen.look.pale, 0.35), 0.08, -0.38, 0.24, 0.13, 0.04);
    for (const [dx, dy, tone] of [[0.13, -0.43, d.b], [0.2, -0.46, d.a], [0.27, -0.42, d.b]] as const) pen.ball(tone, dx, dy, 0.045, 0.045, false);
  },
  // With a stick
  (pen, d) => {
    pen.line(pen.look.ink, 0.032, [[0.21, -0.44], [0.24, -0.02]]);
    drawPerson(pen, -0.02, 0, { tall: 0.92, top: d.b, bottom: lerpColor(d.c, pen.look.ink, 0.4), skin: d.skin, hair: pen.look.grey, style: 'cap', hatColor: lerpColor(d.a, pen.look.ink, 0.25), stride: 0.55, stoop: 1.1, hand: [0.25, -0.48] });
  },
  // Still together
  (pen, d) => {
    drawPerson(pen, 0.2, 0, { tall: 0.86, top: d.a, bottom: d.b, dress: true, skin: d.skin2, hair: pen.look.grey, style: 'bun', stride: 0.4, stoop: 0.8 });
    pen.line(pen.look.ink, 0.03, [[-0.02, -0.4], [0.01, -0.02]]);
    drawPerson(pen, -0.18, 0, { tall: 0.92, top: d.c, bottom: lerpColor(d.b, pen.look.ink, 0.35), skin: d.skin, hair: pen.look.grey, style: 'bald', stride: 0.4, stoop: 0.8, hand: [0.16, -0.42] });
  },
];

// ── Plants. Each clump stands at (0, 0) and is about 1 wide. ────────────────

type Plant = (pen: Pen, color: string, other: string, random: Rand) => void;

const stems = (pen: Pen, count: number, tall: number, random: Rand, top: (x: number, y: number, i: number) => void) => {
  const heads: Dot[] = [];
  for (let i = 0; i < count; i++) {
    const x = ((i + 0.5) / count - 0.5) * 0.95;
    const y = -tall * (0.78 + random() * 0.3);
    pen.line(pen.look.leaf, 0.055, [[x * 0.8, 0], [x, y]]);
    heads.push([x, y]);
  }
  heads.forEach(([x, y], i) => top(x, y, i));
};

const PLANTS: readonly Plant[] = [
  // Tulips
  (pen, color, _other, random) => stems(pen, 3, 0.75, random, (x, y) => {
    pen.form(color, (c) => {
      c.moveTo(x - 0.15, y - 0.24);
      c.lineTo(x - 0.06, y - 0.14);
      c.lineTo(x, y - 0.27);
      c.lineTo(x + 0.06, y - 0.14);
      c.lineTo(x + 0.15, y - 0.24);
      c.quadraticCurveTo(x + 0.18, y + 0.06, x, y + 0.06);
      c.quadraticCurveTo(x - 0.18, y + 0.06, x - 0.15, y - 0.24);
    });
  }),
  // Daisies
  (pen, color, other, random) => {
    pen.ball(pen.look.leaf, 0, -0.16, 0.5, 0.24);
    for (const [x, y] of [[-0.28, -0.3], [0.05, -0.42], [0.32, -0.24], [0.0, -0.12]]) {
      const turn = random() * TAU;
      for (let i = 0; i < 6; i++) pen.ball(color, x + Math.cos(turn + (i * TAU) / 6) * 0.1, y + Math.sin(turn + (i * TAU) / 6) * 0.1, 0.075, 0.075, false);
      pen.ball(other, x, y, 0.065, 0.065, false);
    }
  },
  // Lavender
  (pen, color, _other, random) => stems(pen, 5, 0.8, random, (x, y) => {
    pen.line(color, 0.13, [[x, y - 0.12], [x * 0.95, y + 0.2]]);
    pen.line(lerpColor(color, pen.look.pale, 0.4), 0.05, [[x - 0.02, y - 0.1], [x * 0.95 - 0.02, y + 0.12]]);
  }),
  // Sunflowers
  (pen, color, other, random) => stems(pen, 2, 1.35, random, (x, y) => {
    pen.ball(pen.look.leafLight, x + 0.12, y * 0.45, 0.14, 0.07, false, -0.5);
    pen.form(color, (c) => {
      for (let i = 0; i < 20; i++) {
        const r = i % 2 ? 0.2 : 0.31;
        c.lineTo(x + Math.cos((i / 20) * TAU) * r, y + Math.sin((i / 20) * TAU) * r);
      }
      c.closePath();
    });
    pen.ball(lerpColor(other, pen.look.ink, 0.55), x, y, 0.14, 0.14, false);
  }),
  // Rose bush
  (pen, color, _other, random) => {
    pen.ball(pen.look.leafDark, 0, -0.38, 0.52, 0.42);
    pen.ball(pen.look.leaf, -0.06, -0.46, 0.4, 0.3, false);
    for (const [x, y] of [[-0.3, -0.42], [0.02, -0.62], [0.3, -0.46], [-0.04, -0.28]]) {
      const r = 0.12 + random() * 0.03;
      pen.ball(color, x, y, r, r, false);
      pen.ball(lerpColor(color, pen.look.pale, 0.45), x - 0.02, y - 0.03, r * 0.5, r * 0.45, false);
    }
  },
  // Plume grass
  (pen, color, _other, random) => {
    for (let i = 0; i < 6; i++) {
      const lean = (i / 5 - 0.5) * 1.1;
      const tall = 0.75 + random() * 0.35;
      pen.line(pen.look.leafLight, 0.05, [[lean * 0.2, 0], [lean * 0.35, -tall * 0.7], [lean, -tall]]);
      if (i % 2) pen.line(lerpColor(color, pen.look.pale, 0.45), 0.13, [[lean * 0.62, -tall * 0.86], [lean * 0.95, -tall * 1.02]]);
    }
  },
  // Cabbages
  (pen, color) => {
    for (const x of [-0.26, 0.26]) {
      pen.ball(pen.look.leaf, x, -0.15, 0.25, 0.2);
      pen.ball(pen.look.leafLight, x, -0.18, 0.17, 0.14, false);
      pen.ball(lerpColor(color, pen.look.pale, 0.5), x, -0.2, 0.08, 0.07, false);
    }
  },
  // Poppies
  (pen, color, _other, random) => stems(pen, 4, 0.7, random, (x, y) => {
    pen.ball(color, x, y, 0.16, 0.13);
    pen.ball(pen.look.ink, x, y, 0.05, 0.045, false);
  }),
];

/** Trees and topiary at the corners of the hedges. */
const TREES: readonly Plant[] = [
  (pen) => {
    pen.line(pen.look.soil, 0.09, [[0, 0], [0, -0.5]], true);
    for (const [y, r] of [[-0.55, 0.3], [-1.02, 0.21]]) {
      pen.ball(pen.look.leaf, 0, y, r);
      pen.ball(pen.look.leafLight, -r * 0.28, y - r * 0.3, r * 0.5, r * 0.42, false);
    }
  },
  (pen) => {
    pen.form(pen.look.leafDark, (c) => {
      c.moveTo(0, -1.65);
      c.bezierCurveTo(0.34, -0.9, 0.3, -0.1, 0, -0.04);
      c.bezierCurveTo(-0.3, -0.1, -0.34, -0.9, 0, -1.65);
    });
    pen.form(pen.look.leaf, (c) => {
      c.moveTo(-0.02, -1.5);
      c.bezierCurveTo(0.08, -0.9, 0.04, -0.3, -0.06, -0.12);
      c.bezierCurveTo(-0.26, -0.3, -0.22, -0.9, -0.02, -1.5);
    }, false);
  },
  (pen, color, _other, random) => {
    pen.line(pen.look.soil, 0.13, [[0, 0], [0.02, -0.6]], true);
    const tone = lerpColor(color, pen.look.pale, 0.3);
    pen.form(tone, (c) => {
      for (const [x, y, r] of [[-0.3, -0.78, 0.3], [0.3, -0.76, 0.3], [0, -1.08, 0.36], [0, -0.72, 0.3]]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    });
    for (let i = 0; i < 9; i++) pen.ball(i % 3 ? color : pen.look.pale, (random() - 0.5) * 0.9, -0.55 - random() * 0.75, 0.05, 0.05, false);
  },
  (pen) => {
    // Clipped into a bird
    pen.ball(pen.look.leafDark, 0, -0.14, 0.3, 0.2);
    pen.line(pen.look.leafDark, 0.1, [[0, -0.2], [0, -0.55]], true);
    pen.form(pen.look.leaf, (c) => {
      c.moveTo(-0.52, -1.02);
      c.quadraticCurveTo(-0.2, -0.9, 0.06, -0.92);
      c.quadraticCurveTo(0.1, -1.22, 0.28, -1.2);
      c.quadraticCurveTo(0.4, -1.18, 0.54, -1.06);
      c.quadraticCurveTo(0.4, -1.04, 0.38, -0.96);
      c.quadraticCurveTo(0.4, -0.5, 0.0, -0.5);
      c.quadraticCurveTo(-0.32, -0.52, -0.52, -1.02);
    });
    pen.ball(pen.look.pale, 0.3, -1.1, 0.035, 0.035, false);
  },
  (pen, color) => {
    // Fruit tree
    pen.line(pen.look.soil, 0.12, [[0, 0], [0, -0.55]], true);
    pen.ball(pen.look.leaf, 0, -0.88, 0.46, 0.44);
    pen.ball(pen.look.leafLight, -0.12, -1.0, 0.24, 0.2, false);
    for (const [x, y] of [[-0.28, -0.82], [0.02, -0.7], [0.28, -0.9], [0.1, -1.08], [-0.12, -1.14]]) pen.ball(color, x, y, 0.075, 0.075, false);
  },
];

// ── Clearings: what the path winds around. Half sizes in path pitches. ──────

type Upright = { y: number; draw: () => void };
type Clearing = (pen: Pen, w: number, h: number, random: Rand, colors: readonly string[], later: (y: number, draw: (pen: Pen) => void) => void) => void;

const roundBlob = (c: Ctx, w: number, h: number, random: Rand) => {
  const points = Array.from({ length: 10 }, (_, i): Dot => {
    const angle = (i / 10) * TAU;
    const r = 0.93 + random() * 0.12;
    const square = 1 / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle)));
    return [Math.cos(angle) * w * r * mix(1, square, 0.35), Math.sin(angle) * h * r * mix(1, square, 0.35)];
  });
  c.moveTo((points[9][0] + points[0][0]) / 2, (points[9][1] + points[0][1]) / 2);
  points.forEach((point, i) => c.quadraticCurveTo(...point, (point[0] + points[(i + 1) % 10][0]) / 2, (point[1] + points[(i + 1) % 10][1]) / 2));
  c.closePath();
};

const seatedPair = (pen: Pen, x: number, y: number, a: string, b: string) => {
  const { skins, hairs } = pen.look;
  drawPerson(pen, x - 0.34, y + 0.1, { tall: 0.8, top: a, bottom: b, dress: true, skin: skins[1 % skins.length], hair: hairs[0], style: 'long', seated: true, hand: [0.3, -0.42] });
  drawPerson(pen, x + 0.36, y + 0.1, { tall: 0.86, top: b, bottom: a, skin: skins[0], hair: hairs[1 % hairs.length], style: 'short', seated: true, hand: [0.26, -0.5] }, true);
};

const CLEARINGS: readonly Clearing[] = [
  // Pond
  (pen, w, h, random, [a, b], later) => {
    const { look } = pen;
    const shape = Array.from({ length: 10 }, random);
    const replay = () => {
      let i = 0;
      return () => shape[i++ % shape.length];
    };
    pen.form(look.stone, (c) => roundBlob(c, w * 0.92, h * 0.86, replay()));
    pen.form(lerpColor(look.water, look.ink, 0.18), (c) => roundBlob(c, w * 0.82, h * 0.74, replay()), false);
    pen.ctx.save();
    pen.ctx.translate(0, h * 0.07);
    pen.form(look.water, (c) => roundBlob(c, w * 0.8, h * 0.68, replay()), false);
    pen.ctx.restore();
    for (const [x, y, long] of [[-0.4, -0.25, 0.3], [0.3, 0.42, 0.34], [0.05, 0.05, 0.22]]) pen.line(lerpColor(look.water, look.pale, 0.6), 0.035, [[x * w - long, y * h], [x * w + long, y * h]]);
    for (const [x, y, r] of [[-0.5, 0.3, 0.17], [-0.3, 0.46, 0.12], [0.52, -0.22, 0.16], [0.4, -0.4, 0.11]]) {
      pen.form(look.leaf, (c) => {
        c.moveTo(x * w, y * h);
        c.ellipse(x * w, y * h, r, r * 0.62, 0, 0.4, TAU - 0.15);
        c.closePath();
      }, false);
    }
    pen.ball(lerpColor(a, look.pale, 0.35), -0.5 * w, 0.24 * h, 0.09, 0.07, false);
    const duck = (x: number, y: number, size: number, mirror: boolean, tone: string) => later(y, (p) => p.at(x, y, size, (q) => {
      q.form(tone, (c) => {
        c.moveTo(-0.42, -0.26);
        c.quadraticCurveTo(-0.1, -0.2, 0.1, -0.26);
        c.quadraticCurveTo(0.06, -0.62, 0.28, -0.6);
        c.quadraticCurveTo(0.44, -0.56, 0.36, -0.36);
        c.quadraticCurveTo(0.46, 0, 0.06, 0.02);
        c.quadraticCurveTo(-0.34, 0.02, -0.42, -0.26);
      });
      q.poly(b, [[0.38, -0.52], [0.58, -0.45], [0.39, -0.42]], false);
      q.ball(look.ink, 0.3, -0.5, 0.03, 0.03, false);
    }, mirror));
    duck(0.0, 0.32 * h, 0.56, false, look.pale);
    duck(-0.42, 0.44 * h, 0.3, false, lerpColor(b, look.pale, 0.55));
    duck(-0.66, 0.4 * h, 0.27, false, lerpColor(b, look.pale, 0.55));
    if (w > 1.2) duck(w * 0.5, 0.08 * h, 0.5, true, look.pale);
    later(-h * 0.5, (p) => {
      for (let i = 0; i < 5; i++) {
        const x = w * 0.32 + i * 0.09;
        p.line(look.leafDark, 0.035, [[x, -h * 0.5], [x + (i - 2) * 0.02, -h * 0.5 - 0.5 - (i % 2) * 0.16]]);
        p.line(lerpColor(a, look.ink, 0.45), 0.07, [[x + (i - 2) * 0.02, -h * 0.5 - 0.42 - (i % 2) * 0.16], [x + (i - 2) * 0.025, -h * 0.5 - 0.56 - (i % 2) * 0.16]]);
      }
    });
  },
  // Picnic
  (pen, w, h, random, [a, b, c1], later) => {
    const { look } = pen;
    pen.form(lerpColor(look.lawn, look.pale, look.night ? 0.12 : 0.28), (c) => roundBlob(c, w * 0.92, h * 0.88, random));
    const [bw, bh] = [Math.min(w * 0.7, 0.92), h * 0.42];
    const corners: Dot[] = [[-bw, -bh * 0.7], [bw * 0.92, -bh], [bw, bh * 0.75], [-bw * 0.9, bh]];
    pen.poly(look.pale, corners);
    pen.ctx.save();
    pen.ctx.beginPath();
    for (const corner of corners) pen.ctx.lineTo(...corner);
    pen.ctx.clip();
    pen.ctx.fillStyle = withAlpha(a, 0.6);
    for (let i = -4; i <= 4; i++) {
      pen.ctx.fillRect(i * 0.24 - 0.06, -bh * 1.2, 0.12, bh * 2.4);
      pen.ctx.fillRect(-bw * 1.2, i * 0.24 - 0.06, bw * 2.4, 0.12);
    }
    pen.ctx.restore();
    later(h * 0.2, (p) => {
      p.ball(look.pale, 0, h * 0.12, 0.15, 0.09);
      p.ball(a, 0, h * 0.08, 0.09, 0.07, false);
      seatedPair(p, 0, h * 0.06, b, c1);
      p.box(lerpColor(b, look.ink, 0.35), -0.16, h * 0.28, 0.32, 0.18, 0.04);
      p.ctx.strokeStyle = look.ink;
      p.ctx.lineWidth = Math.max(0.03, 1 / p.pixel);
      p.ctx.beginPath();
      p.ctx.arc(0, h * 0.28, 0.13, Math.PI, 0);
      p.ctx.stroke();
    });
    if (w > 1.2) {
      later(-h * 0.3, (p) => p.at(-w * 0.68, -h * 0.25, 1.1, (q) => TREES[4](q, a, b, random)));
      later(h * 0.4, (p) => drawPerson(p, w * 0.62, h * 0.45, { tall: 0.62, top: a, bottom: c1, skin: look.skins[0], hair: look.hairs[0], style: 'cap', hatColor: b, stride: 1.4 }, true));
      later(h * 0.41, (p) => p.ball(b, w * 0.42, h * 0.4, 0.08));
    }
  },
  // Statue in a round of flowers
  (pen, w, h, random, [a, b], later) => {
    const { look } = pen;
    const r = Math.min(w, h) * 0.86;
    pen.ball(look.soil, 0, 0, w * 0.92, h * 0.88);
    for (let i = 0; i < 26; i++) {
      const angle = (i / 26) * TAU;
      pen.ball(i % 2 ? a : b, Math.cos(angle) * w * 0.8, Math.sin(angle) * h * 0.76, 0.085, 0.075, false);
    }
    pen.ball(lerpColor(look.lawn, look.leafLight, 0.4), 0, 0, w - 0.33, h - 0.33, true);
    const marble = lerpColor(look.pale, look.ink, 0.12);
    later(r * 0.32, (p) => p.at(0, r * 0.32, 1, (q) => {
      q.ball(withAlpha(look.ink, 0.25), 0.18, 0.02, 0.42, 0.12, false);
      q.box(marble, -0.24, -0.36, 0.48, 0.36, 0.02);
      q.box(marble, -0.29, -0.44, 0.58, 0.1, 0.02);
      const robe = lerpColor(marble, look.ink, 0.22);
      q.form(robe, (c) => {
        c.moveTo(-0.17, -1.12);
        c.quadraticCurveTo(0, -1.2, 0.17, -1.12);
        c.quadraticCurveTo(0.14, -0.8, 0.24, -0.44);
        c.lineTo(-0.24, -0.44);
        c.quadraticCurveTo(-0.14, -0.8, -0.17, -1.12);
      });
      for (const x of [-0.1, 0, 0.1]) q.line(lerpColor(robe, look.ink, 0.35), 0.022, [[x * 0.7, -1.0], [x * 0.5, -0.75], [x * 1.4, -0.48]]);
      q.line(marble, 0.085, [[0.13, -1.08], [0.34, -1.2], [0.26, -1.48]], true);
      q.form(marble, (c) => c.ellipse(0.22, -1.62, 0.13, 0.17, 0.3, 0, TAU));
      q.line(marble, 0.085, [[-0.14, -1.08], [-0.27, -0.92], [-0.12, -0.8]], true);
      q.ball(marble, 0, -1.3, 0.13, 0.145);
      q.form(lerpColor(marble, look.ink, 0.25), (c) => c.arc(0, -1.33, 0.14, Math.PI, 0), false);
    }));
    void random;
  },
  // Fountain
  (pen, w, h, random, _colors, later) => {
    const { look } = pen;
    pen.form(lerpColor(look.path, look.ink, 0.08), (c) => roundBlob(c, w * 0.92, h * 0.88, random));
    const r = Math.min(w, h) * 0.72;
    pen.ball(look.stone, 0, h * 0.08, r * 1.1, r * 0.72);
    pen.ball(look.water, 0, h * 0.05, r * 0.94, r * 0.56);
    for (const k of [0.75, 0.5]) {
      pen.ctx.strokeStyle = lerpColor(look.water, look.pale, 0.6);
      pen.ctx.lineWidth = Math.max(0.025, 1 / pen.pixel);
      pen.ctx.beginPath();
      pen.ctx.ellipse(0, h * 0.07, r * k, r * k * 0.58, 0, 0, TAU);
      pen.ctx.stroke();
    }
    later(h * 0.12, (p) => {
      const base = h * 0.12;
      p.box(look.stone, -0.09, base - 0.56, 0.18, 0.56, 0.03);
      p.form(look.stone, (c) => {
        c.moveTo(-0.42, base - 0.66);
        c.lineTo(0.42, base - 0.66);
        c.quadraticCurveTo(0.3, base - 0.46, 0, base - 0.46);
        c.quadraticCurveTo(-0.3, base - 0.46, -0.42, base - 0.66);
      });
      p.ball(look.water, 0, base - 0.66, 0.4, 0.09, false);
      p.box(look.stone, -0.05, base - 0.98, 0.1, 0.34, 0.02);
      const jet = lerpColor(look.water, look.pale, 0.55);
      for (const side of [-1, 1]) {
        p.line(jet, 0.045, [[side * 0.02, base - 1.0], [side * 0.2, base - 1.4], [side * 0.3, base - 0.7]]);
        p.line(jet, 0.045, [[side * 0.4, base - 0.64], [side * 0.6, base - 0.7], [side * 0.62, base - 0.02]]);
        p.line(jet, 0.03, [[side * 0.01, base - 1.0], [side * 0.08, base - 1.5], [side * 0.14, base - 0.7]]);
      }
    });
  },
  // The old tree with a swing
  (pen, w, h, random, [a, b, c1], later) => {
    const { look } = pen;
    pen.form(lerpColor(look.lawn, look.pale, look.night ? 0.1 : 0.22), (c) => roundBlob(c, w * 0.92, h * 0.88, random));
    pen.ball(withAlpha(look.ink, 0.2), 0.1, h * 0.36, Math.min(w, 1.1) * 0.8, h * 0.36, false);
    const spots = Array.from({ length: 16 }, () => [random(), random()]);
    later(h * 0.45, (p) => {
      const foot = h * 0.45;
      p.form(lerpColor(look.soil, look.ink, 0.3), (c) => {
        c.moveTo(-0.24, foot);
        c.quadraticCurveTo(-0.1, foot - 0.2, -0.12, foot - 0.8);
        c.lineTo(0.12, foot - 0.8);
        c.quadraticCurveTo(0.1, foot - 0.2, 0.26, foot);
        c.closePath();
      });
      p.form(look.leaf, (c) => {
        for (const [x, y, r] of [[-0.62, -0.98, 0.4], [0.62, -1.0, 0.42], [-0.3, -1.4, 0.44], [0.34, -1.42, 0.42], [0, -1.02, 0.5]]) {
          c.moveTo(x + r, foot + y);
          c.arc(x, foot + y, r, 0, TAU);
        }
      });
      for (const [x, y, r] of [[-0.36, -1.5, 0.24], [0.3, -1.52, 0.22], [-0.66, -1.08, 0.18], [0.58, -1.1, 0.2]]) p.ball(look.leafLight, x, foot + y, r, r * 0.8, false);
      for (const [x, y] of spots) p.ball(x < 0.5 ? look.leafDark : a, (x - 0.5) * 1.5, foot - 0.75 - y * 0.8, 0.045, 0.045, false);
      for (const x of [0.46, 0.7]) p.line(look.pale, 0.025, [[x - 0.03, foot - 0.76], [x, foot - 0.2]]);
      p.box(b, 0.4, foot - 0.22, 0.36, 0.06, 0.01);
      drawPerson(p, 0.56, foot + 0.06, { tall: 0.56, top: c1, bottom: a, dress: true, skin: look.skins[0], hair: look.hairs[0], style: 'bun', seated: true, hand: [0.24, -0.72] });
    });
  },
  // Kitchen garden with a scarecrow
  (pen, w, h, random, [a, b, c1], later) => {
    const { look } = pen;
    pen.form(look.soil, (c) => c.roundRect(-w * 0.9, -h * 0.84, w * 1.8, h * 1.68, 0.12));
    const rows = 4;
    for (let row = 0; row < rows; row++) {
      const y = ((row + 0.7) / rows - 0.5) * h * 1.62;
      pen.line(lerpColor(look.soil, look.ink, 0.3), 0.06, [[-w * 0.8, y + 0.05], [w * 0.8, y + 0.05]]);
      const count = Math.max(4, Math.round((w * 1.6) / 0.27));
      const kind = Math.floor(random() * 3);
      later(y, (p) => {
        for (let i = 0; i < count; i++) {
          const x = ((i + 0.5) / count - 0.5) * w * 1.6;
          if (Math.abs(x) < 0.2 && row === 1) continue;
          if (kind === 0) {
            p.ball(look.leafLight, x, y - 0.07, 0.115, 0.095);
          } else if (kind === 1) {
            for (const lean of [-0.07, 0, 0.07]) p.line(look.leaf, 0.035, [[x, y], [x + lean, y - 0.24]]);
            p.ball(a, x, y, 0.06, 0.05, false);
          } else {
            p.ball(b, x, y - 0.06, 0.12, 0.09);
            p.line(look.leaf, 0.03, [[x, y - 0.13], [x + 0.03, y - 0.2]]);
          }
        }
      });
    }
    later(-h * 0.05, (p) => p.at(0, -h * 0.05, 1, (q) => {
      q.line(lerpColor(look.soil, look.ink, 0.45), 0.06, [[0, 0], [0, -0.95]]);
      q.line(c1, 0.13, [[-0.4, -0.72], [0.4, -0.72]], true);
      q.poly(c1, [[-0.16, -0.8], [0.16, -0.8], [0.2, -0.3], [-0.2, -0.3]]);
      q.box(a, -0.1, -0.56, 0.12, 0.12, 0);
      q.ball(lerpColor(look.pale, b, 0.3), 0, -0.94, 0.14);
      for (const x of [-0.05, 0.06]) q.ball(look.ink, x, -0.95, 0.018, 0.018, false);
      q.ball(b, 0, -1.03, 0.25, 0.055);
      q.poly(b, [[-0.13, -1.04], [-0.05, -1.28], [0.06, -1.24], [0.13, -1.04]], false);
    }));
  },
];

/** Small stones along the path, a bit denser at its rims. */
function drawGravel(pen: Pen, walk: readonly Dot[], wide: number, random: Rand) {
  const { ctx, look, pixel } = pen;
  if (pixel < 34) return;
  ctx.fillStyle = lerpColor(look.path, look.ink, 0.2);
  ctx.beginPath();
  for (let i = 1; i < walk.length - 1; i++) {
    const [a, b, c] = [mid(walk[i - 1], walk[i]), walk[i], mid(walk[i], walk[i + 1])];
    for (let k = 0; k < 7; k++) {
      const [t, side, r] = [random(), Math.sqrt(random()) * (random() < 0.5 ? -0.42 : 0.42) * wide, 0.012 + random() * 0.012];
      const [x, y] = [mix(mix(a[0], b[0], t), mix(b[0], c[0], t), t), mix(mix(a[1], b[1], t), mix(b[1], c[1], t), t)];
      const [dx, dy] = [mix(b[0] - a[0], c[0] - b[0], t), mix(b[1] - a[1], c[1] - b[1], t)];
      const size = Math.hypot(dx, dy) || 1;
      const [px, py] = [x - (dy / size) * side, y + (dx / size) * side];
      ctx.moveTo(px + r * 1.5, py);
      ctx.ellipse(px, py, r * 1.5, r, 0, 0, TAU);
    }
  }
  ctx.fill();
}

/** An arch with climbing roses over the path. */
function drawGate(pen: Pen, wide: number, color: string) {
  const { ctx, look } = pen;
  const half = wide / 2 + 0.1;
  for (const [tone, width] of [[lerpColor(look.leafDark, look.ink, 0.5), 0.16], [look.leafDark, 0.11]] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-half, 0);
    ctx.lineTo(-half, -0.75);
    ctx.arc(0, -0.75, half, Math.PI, 0);
    ctx.lineTo(half, 0);
    ctx.stroke();
  }
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const angle = Math.PI * (1 + (t - 0.25) * 2);
    const [x, y] = t < 0.25 ? [-half, -t * 3] : t > 0.75 ? [half, -(1 - t) * 3] : [Math.cos(angle) * half, -0.75 + Math.sin(angle) * half];
    pen.ball(i % 2 ? color : lerpColor(color, look.pale, 0.5), x + (i % 3 - 1) * 0.03, y, 0.065, 0.065, false);
  }
}

// scheme-mode: semantic — green lawn and water from the nearest hues, the palest colour for the path, other foregrounds for flowers and clothes
export const onePathGarden: PatternGenerator = {
  name: 'one-path-garden',
  displayName: 'One Path Garden',
  description:
    'A single path winds through a whole garden and never crosses itself, past ponds, hedges, statues and picnics. Along it people grow up, fall in love and grow old. Labyrinth, meander, park map, walk of life.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pathWidth = getParam(options, paramDefs, 'pathWidth');
    const winding = getParam(options, paramDefs, 'winding');
    const garden = getParam(options, paramDefs, 'garden');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const route = forkRand(rand);
    const place = forkPlaces(rand);
    const look = lookOf(bg, fgColors);

    ctx.fillStyle = look.lawn;
    ctx.fillRect(0, 0, options.width, options.height);
    const { width, height } = enterVisibleFrame(ctx, options);

    // The path keeps a readable width at high granularity.
    const wanted = (Math.min(width, height) * PITCH) / granularity ** 0.72;
    const cols = Math.max(2, Math.round((width / wanted - 0.7) / 2));
    const rows = Math.max(2, Math.round((height / wanted - 0.7) / 2));
    const unit = Math.min(width / (cols * 2 + 0.7), height / (rows * 2 + 0.7));
    const [stepX, stepY] = [width / unit / (cols * 2 + 0.7), height / unit / (rows * 2 + 0.7)];
    const plan = planPath(route, cols, rows, winding, Math.max(1, Math.round((cols * rows) / 9)));

    const sways = Array.from({ length: 6 }, () => whole() * TAU);
    const sway = 0.07 + 0.17 * winding;
    /** From places on the path's grid to pitches on the picture */
    const at = ([i, j]: Dot): Dot => {
      const [x, y] = [(i + 0.85) * stepX, (j + 0.85) * stepY];
      return [
        x + sway * (Math.sin(y * 1.15 + sways[0]) + 0.5 * Math.sin(x * 0.8 + y * 0.6 + sways[1])),
        y + sway * (Math.sin(x * 1.05 + sways[2]) + 0.5 * Math.sin(y * 0.9 - x * 0.7 + sways[3])),
      ];
    };
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit);
    const wide = 0.47 * pathWidth;
    const bedWidth = Math.max(0.26, 0.9 - wide);

    // ── Path
    const [first, last] = [plan.walk[0], plan.walk[plan.walk.length - 1]];
    const walk = [[first[0], first[1] + 2] as Dot, ...plan.walk, [last[0], last[1] + 2] as Dot].map(at);
    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(...walk[0]);
      for (let i = 1; i < walk.length - 1; i++) ctx.quadraticCurveTo(...walk[i], ...mid(walk[i], walk[i + 1]));
      ctx.lineTo(...walk[walk.length - 1]);
    };
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // Mown stripes on the lawn
    ctx.strokeStyle = lerpColor(look.lawn, look.leafLight, 0.16);
    ctx.lineWidth = 0.34;
    ctx.beginPath();
    for (let i = -Math.ceil(height / unit / 0.68); i < width / unit / 0.68 + 1; i++) {
      ctx.moveTo(i * 0.68, height / unit + 0.5);
      ctx.lineTo(i * 0.68 + height / unit + 0.5, -0.5);
    }
    ctx.stroke();

    // ── Beds and hedges between the turns
    const colorsAt = (random: Rand): string[] => {
      const start = Math.floor(random() * look.brights.length);
      return [0, 1, 2].map((i) => look.brights[(start + i) % look.brights.length]);
    };
    const uprights: Upright[] = [];
    const later = (y: number, draw: () => void) => uprights.push({ y, draw });
    const strokeBeds = (hedge: boolean, color: string, size: number, lift: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = size;
      ctx.beginPath();
      for (const bed of plan.beds) {
        if (bed.hedge !== hedge) continue;
        const [a, b] = [at(bed.from), at(bed.to)];
        ctx.moveTo(a[0], a[1] - lift);
        ctx.lineTo(b[0], b[1] - lift);
      }
      if (hedge) {
        const [w, h] = [cols * 2, rows * 2];
        const ring: Dot[] = [];
        for (let i = 0; i <= w; i++) ring.push([i - 0.5, -0.5]);
        for (let j = 1; j <= h; j++) ring.push([w - 0.5, j - 0.5]);
        for (let i = w - 1; i >= Math.max(first[0], last[0]) + 1; i--) ring.push([i - 0.5, h - 0.5]);
        const other: Dot[] = [];
        for (let j = 0; j <= h; j++) other.push([-0.5, j - 0.5]);
        for (let i = 1; i <= Math.min(first[0], last[0]); i++) other.push([i - 0.5, h - 0.5]);
        for (const side of [ring, other]) {
          side.forEach((dot, i) => {
            const [x, y] = at(dot);
            if (i === 0) ctx.moveTo(x, y - lift);
            else ctx.lineTo(x, y - lift);
          });
        }
        // Between the two gates
        const [gx, gy] = at([Math.min(first[0], last[0]) + 0.5, h - 0.5]);
        ctx.moveTo(gx, gy - lift);
        ctx.lineTo(gx, gy + 1 - lift);
      }
      ctx.stroke();
    };

    for (const [color, size] of [[look.kerb, wide + 0.12], [look.path, wide]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = size;
      trace();
      ctx.stroke();
    }
    drawGravel(pen, walk, wide, place(9));

    plan.blocks.forEach((block, i) => {
      const random = place(1, block.col, block.row);
      const [cx, cy] = at([block.col * 2 + block.cols - 0.5, block.row * 2 + block.rows - 0.5]);
      const [w, h] = [block.cols * stepX + 0.5 - wide / 2, block.rows * stepY + 0.5 - wide / 2];
      const kind = (i + Math.floor(sways[4])) % CLEARINGS.length;
      pen.at(cx, cy, 1, (p) => CLEARINGS[kind](p, w - 0.06, h - 0.06, random, colorsAt(random), (y, draw) => {
        later(cy + y, () => pen.at(cx, cy, 1, draw));
      }));
    });

    strokeBeds(false, look.kerb, bedWidth * 0.86, 0);
    strokeBeds(false, look.soil, bedWidth * 0.72, 0);
    strokeBeds(true, withAlpha(look.ink, look.night ? 0.35 : 0.2), bedWidth * 0.8, -0.07);
    for (let lift = 0; lift < 0.16; lift += Math.max(0.04, 1 / unit)) strokeBeds(true, look.leafDark, bedWidth * 0.74, lift);
    strokeBeds(true, look.leaf, bedWidth * 0.7, 0.17);
    strokeBeds(true, lerpColor(look.leaf, look.leafLight, 0.55), bedWidth * 0.32, 0.2);

    // ── Everyone who walks here, in the order of their lives
    const total = walk.length - 3;
    const standing: Dot[] = [];
    const people = Math.max(AGES.length, Math.round(total / 6));
    for (let i = 0; i < people; i++) {
      const random = place(4, i);
      const t = 1.6 + ((i + 0.5 + (random() - 0.5) * 0.3) / people) * (total - 1.2);
      const k = Math.min(walk.length - 2, Math.floor(t));
      const [from, to] = [walk[k], walk[k + 1]];
      const [x, y] = [mix(from[0], to[0], 0.5), mix(from[1], to[1], 0.5)];
      const age = AGES[Math.min(AGES.length - 1, Math.floor(((i + 0.5) / people) * AGES.length))];
      const colors = colorsAt(random);
      const mirror = Math.abs(to[0] - from[0]) > 0.2 ? to[0] < from[0] : random() < 0.5;
      const dress: Dress = {
        a: colors[0],
        b: colors[1],
        c: colors[2],
        skin: pick(look.skins, random()),
        skin2: pick(look.skins, random()),
        hair: pick(look.hairs, random()),
        hair2: pick(look.hairs, random()),
        mirror,
      };
      standing.push([x, y]);
      later(y + 0.12, () => {
        pen.ball(withAlpha(look.ink, 0.22), x + 0.04, y + 0.12, 0.3, 0.07, false);
        pen.at(x, y + 0.12, 0.8, (p) => age(p, dress), mirror);
      });
    }
    // ── Planting
    const shift = Math.floor(whole() * 1000);
    for (const bed of plan.beds) {
      const random = place(2, Math.round(bed.from[0] * 2), Math.round(bed.from[1] * 2), bed.from[0] === bed.to[0] ? 1 : 0);
      const [a, b] = [at(bed.from), at(bed.to)];
      const zone = place(3, Math.floor(bed.from[0] / 3), Math.floor((bed.from[1] + 0.5) / 2));
      const kind = (Math.floor(zone() * PLANTS.length) + shift) % PLANTS.length;
      const [color, other] = colorsAt(zone);
      if (bed.hedge) {
        const [chance, treeRoll] = [random(), random()];
        const own = colorsAt(random);
        // No tree in front of somebody
        const hides = standing.some(([x, y]) => Math.abs(x - b[0]) < 0.62 && b[1] > y - 0.1 && b[1] < y + 1.25);
        if (chance < 0.12 + 0.34 * garden && bed.from[1] > 0 && !hides) {
          const tree = TREES[Math.floor(treeRoll * TREES.length)];
          later(b[1] + 0.06, () => pen.at(b[0], b[1] + 0.02, 0.62 + 0.2 * chance, (p) => tree(p, own[0], own[1], random)));
        }
        continue;
      }
      const spots = Math.round(1 + 1.6 * garden);
      for (let i = 0; i < spots; i++) {
        const t = (i + 0.5) / spots;
        const [x, y] = [mix(a[0], b[0], t) + (random() - 0.5) * 0.08, mix(a[1], b[1], t) + bedWidth * 0.2];
        const own = forkRand(random);
        later(y, () => pen.at(x, y, (0.32 + 0.12 * garden) * (0.7 + bedWidth), (p) => PLANTS[kind](p, color, other, own), own() < 0.5));
      }
    }

    // The gates
    const gate = (dot: Dot, color: string) => {
      const [x, y] = at([dot[0], dot[1] + 0.42]);
      later(y, () => pen.at(x, y, 1, (p) => drawGate(p, wide, color)));
    };
    const gateColors = colorsAt(whole);
    gate(first, gateColors[0]);
    gate(last, gateColors[1]);

    uprights.sort((a, b) => a.y - b.y);
    for (const { draw } of uprights) draw();
    ctx.restore();
  },
};
