import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  nearestHue,
  type Point,
  type Rand,
  traceClosedPath,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fieldSize', label: 'Field Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'progress', label: 'Painted So Far', min: 0.5, max: 0.9, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'detail', label: 'Detail (small fields)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Place = (...place: number[]) => Rand;
type Edge = (x: number) => number;

/** One outlined field of the kit, in pixels. Later fields lie in front of earlier ones. */
interface Field {
  path: Point[];
  /** The shape this field is cut into, such as a tree crown. */
  clip?: Point[];
  paint: number;
  /** Direction of the brush in this field. */
  stroke: number;
  /** A piece of sky, land or water, behind the things that stand on it. */
  backdrop: boolean;
}

/** What can be seen of a field once everything in front of it is drawn. */
interface Seen {
  x: number;
  y: number;
  /** Distance from that point to the nearest edge, in pixels. */
  room: number;
  /** Whether the point lies in the visible frame. */
  framed: boolean;
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// ── The kit's paints ────────────────────────────────────────────────────────

const ROLES = ['sky', 'glow', 'sun', 'water', 'near', 'field', 'far', 'leaf', 'wall', 'roof', 'peak', 'trunk', 'cloud'] as const;
type Role = (typeof ROLES)[number];

class Paints {
  readonly colors: string[] = [];
  /** The sign printed in a field for each paint. */
  readonly signs: number[] = [];
  private readonly known = new Map<string, number>();

  constructor(private readonly mix: (role: Role, tone: number) => string) {}

  /** Paint number of a role at a tone from 0 (pale) to 1 (deep), in five steps. */
  get(role: Role, tone: number): number {
    const step = Math.round(clamp(tone, 0, 1) * 4) / 4;
    const key = `${role}${step}`;
    const found = this.known.get(key);
    if (found !== undefined) return found;
    this.colors.push(this.mix(role, step));
    this.signs.push(ROLES.indexOf(role) * 5 + step * 4);
    this.known.set(key, this.colors.length - 1);
    return this.colors.length - 1;
  }
}

// ── Cutting shapes into fields ──────────────────────────────────────────────

interface CellOptions {
  /** Turns a place (along, across) into pixels. */
  map: (along: number, across: number) => Point;
  rows: number;
  band: number;
  from: number;
  to: number;
  /** Width of a cell in units of `along`, by row. */
  wide: (row: number) => number;
  wobble: number;
  visible: (points: readonly Point[]) => boolean;
  rand: (row: number, col: number) => Rand;
}

interface Cell {
  path: Point[];
  row: number;
  center: Point;
  angle: number;
  rand: Rand;
}

/** Cut a band-shaped area into curved cells that share their edges. */
function cutCells({ map, rows, band, from, to, wide, wobble, visible, rand }: CellOptions): Cell[] {
  const cells: Cell[] = [];
  const border = Array.from({ length: rows + 1 }, (_, row) => {
    const random = rand(row, -99999);
    const [phase, other, rate] = [random() * TAU, random() * TAU, 0.7 + random() * 0.6];
    const size = row === 0 ? 0 : band * wobble;
    return (along: number, scale: number) =>
      row * band + size * (Math.sin((along / scale) * 2.3 * rate + phase) * 0.65 + Math.sin((along / scale) * 4.9 * rate + other) * 0.35);
  });
  for (let row = 0; row < rows; row++) {
    const width = wide(row);
    const first = Math.floor(from / width) - 1;
    const last = Math.ceil(to / width) + 1;
    const cut = (col: number) => {
      const random = rand(row, col);
      const at = (col + (row % 2) * 0.5 + (random() - 0.5) * 0.55) * width;
      const lean = (random() - 0.5) * width * 0.55;
      const bow = (random() - 0.5) * width * 0.3;
      return (t: number) => at + lean * t + bow * 4 * t * (1 - t);
    };
    const [above, below] = [border[row], border[row + 1]];
    for (let col = first; col <= last; col++) {
      const [left, right] = [cut(col), cut(col + 1)];
      const path: Point[] = [];
      const steps = 9;
      for (let i = 0; i <= steps; i++) {
        const x = left(0) + ((right(0) - left(0)) * i) / steps;
        path.push(map(x, above(x, width)));
      }
      for (const t of [0.25, 0.5, 0.75]) {
        const x = right(t);
        path.push(map(x, above(x, width) * (1 - t) + below(x, width) * t));
      }
      for (let i = steps; i >= 0; i--) {
        const x = left(1) + ((right(1) - left(1)) * i) / steps;
        path.push(map(x, below(x, width)));
      }
      for (const t of [0.75, 0.5, 0.25]) {
        const x = left(t);
        path.push(map(x, above(x, width) * (1 - t) + below(x, width) * t));
      }
      if (!visible(path)) continue;
      const middle = (left(0.5) + right(0.5)) / 2;
      const center = map(middle, (above(middle, width) + below(middle, width)) / 2);
      const [a, b] = [map(left(0.5), (row + 0.5) * band), map(right(0.5), (row + 0.5) * band)];
      cells.push({ path, row, center, angle: Math.atan2(b.y - a.y, b.x - a.x), rand: rand(row, col + 100000) });
    }
  }
  return cells;
}

/** A closed shape with soft lobes, like a tree crown or a cloud. */
function lobed(x: number, y: number, rx: number, ry: number, lobes: number, depth: number, phase: number): Point[] {
  const count = lobes * 7;
  return Array.from({ length: count }, (_, i) => {
    const a = (i / count) * TAU;
    const r = 1 - depth + depth * Math.sqrt(Math.abs(Math.sin((a * lobes) / 2 + phase)));
    return { x: x + Math.cos(a) * rx * r, y: y + Math.sin(a) * ry * r };
  });
}

const placed = (x: number, y: number, size: number, flip: number, points: readonly (readonly [number, number])[]): Point[] =>
  points.map(([px, py]) => ({ x: x + px * size * flip, y: y + py * size }));

function curved(points: readonly (readonly [number, number, number?])[], x: number, y: number, size: number, flip = 1): Point[] {
  // Every side bows out by its third number.
  const out: Point[] = [];
  points.forEach(([ax, ay, bow = 0], i) => {
    const [bx, by] = points[(i + 1) % points.length];
    const steps = bow === 0 ? 1 : 7;
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const out1 = 4 * t * (1 - t) * bow;
      out.push({ x: x + (ax + (bx - ax) * t + (by - ay) * out1) * size * flip, y: y + (ay + (by - ay) * t - (bx - ax) * out1) * size });
    }
  });
  return out;
}

class Kit {
  readonly fields: Field[] = [];

  constructor(
    readonly paints: Paints,
    readonly unit: number,
    readonly bounds: Bounds,
    readonly detail: number,
    readonly fieldSize: number,
  ) {}

  add(path: Point[], paint: number, stroke: number, clip?: Point[], backdrop = false) {
    this.fields.push({ path, paint, stroke, clip, backdrop });
  }

  seen = (points: readonly Point[]) => {
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const { x, y } of points) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    const b = this.bounds;
    return right > b.left && left < b.right && bottom > b.top && top < b.bottom;
  };

  sky(place: Place, sun: Point, horizon: number) {
    const { unit, bounds, fieldSize } = this;
    const band = 0.105 * unit * fieldSize;
    const start = 0.115 * unit;
    const far = Math.max(
      Math.hypot(sun.x - bounds.left, sun.y - bounds.top),
      Math.hypot(sun.x - bounds.right, sun.y - bounds.top),
      Math.hypot(sun.x - bounds.left, horizon - sun.y),
      Math.hypot(sun.x - bounds.right, horizon - sun.y),
    );
    const rows = Math.ceil((far - start) / band) + 1;
    for (let row = 0; row < rows; row++) {
      const count = Math.max(5, Math.round((TAU * (start + (row + 0.5) * band)) / (0.34 * unit * fieldSize)));
      const ring = (index: number) => {
        const random = place(1, index);
        const [p, q] = [random() * TAU, random() * TAU];
        const rate = 3 + Math.floor(random() * 3) + Math.floor(index / 2);
        return (a: number) => start + index * band + (index === 0 ? 0.012 * unit : band * 0.24) * (Math.sin(a * rate + p) * 0.6 + Math.sin(a * (rate * 2 + 1) + q) * 0.4);
      };
      const [inner, outer] = [ring(row), ring(row + 1)];
      const cut = (index: number) => {
        const random = place(2, row, ((index % count) + count) % count);
        const at = ((index + (row % 2) * 0.5 + (random() - 0.5) * 0.5) / count) * TAU;
        const lean = ((random() - 0.5) * 0.6 * TAU) / count;
        return (t: number) => at + lean * t;
      };
      const middleRadius = start + (row + 0.5) * band;
      const spread = 0.4 * unit * fieldSize;
      for (let i = 0; i < count; i++) {
        // Most of a wide ring lies outside the picture, so test roughly before drawing any numbers.
        const about = ((i + (row % 2) * 0.5 + 0.5) / count) * TAU;
        const [px, py] = [sun.x + Math.cos(about) * middleRadius, sun.y + Math.sin(about) * middleRadius * 0.94];
        if (px < bounds.left - spread || px > bounds.right + spread || py < bounds.top - spread || py > horizon + spread) continue;
        const [left, right] = [cut(i), cut(i + 1)];
        const at = (a: number, r: number): Point => ({ x: sun.x + Math.cos(a) * r, y: sun.y + Math.sin(a) * r * 0.94 });
        const path: Point[] = [];
        const steps = 9;
        for (let k = 0; k <= steps; k++) {
          const a = left(0) + ((right(0) - left(0)) * k) / steps;
          path.push(at(a, inner(a)));
        }
        path.push(at(right(0.5), (inner(right(0.5)) + outer(right(0.5))) / 2));
        for (let k = steps; k >= 0; k--) {
          const a = left(1) + ((right(1) - left(1)) * k) / steps;
          path.push(at(a, outer(a)));
        }
        path.push(at(left(0.5), (inner(left(0.5)) + outer(left(0.5))) / 2));
        const random = place(3, row, i);
        const tone = 0.62 * (1 - Math.exp(-row * fieldSize * 0.32)) + (random() - 0.5) * 0.44;
        const glow = random() < 0.8 - row * 0.3;
        if (!this.seen(path) || path.every((p) => p.y > horizon + 0.12 * unit)) continue;
        const middle = (left(0.5) + right(0.5)) / 2;
        this.add(path, this.paints.get(glow ? 'glow' : 'sky', tone), middle + Math.PI / 2, undefined, true);
      }
    }
    const disc = lobed(sun.x, sun.y, 0.125 * unit, 0.12 * unit, 5, 0.04, 0.4);
    this.add(disc, this.paints.get('sun', 0.75), 0.4);
    this.add(lobed(sun.x - 0.02 * unit, sun.y - 0.02 * unit, 0.068 * unit, 0.064 * unit, 4, 0.08, 1), this.paints.get('sun', 0.25), 0.4, disc);
  }

  cloud(x: number, y: number, size: number, rand: Rand) {
    const phase = rand() * 3;
    const lobes = 6 + Math.floor(rand() * 3);
    const outline = lobed(x, y, size, size * 0.42, lobes, 0.26, phase).map((p) => ({ x: p.x, y: Math.min(p.y, y + size * 0.2) }));
    this.add(outline, this.paints.get('cloud', 0), 0);
    this.add(lobed(x + size * 0.18, y + size * 0.24, size * 0.85, size * 0.27, lobes - 1, 0.24, phase + 1), this.paints.get('cloud', 0.5), 0, outline);
    if (rand() < this.detail) this.add(lobed(x - size * 0.4, y - size * 0.02, size * 0.24, size * 0.14, 4, 0.16, phase), this.paints.get('cloud', 0.25), 0, outline);
  }

  ground(place: Place, top: Edge, depth: number, role: Role, scale: number, tone: number) {
    const { unit, bounds, fieldSize } = this;
    const band = 0.095 * unit * fieldSize * scale;
    const cells = cutCells({
      map: (x, d) => ({ x, y: top(x) * 1 + d }),
      rows: Math.ceil(depth / band) + 1,
      band,
      from: bounds.left,
      to: bounds.right,
      wide: () => 0.32 * unit * fieldSize * scale,
      wobble: 0.26,
      visible: this.seen,
      rand: (row, col) => place(row, col),
    });
    for (const { path, row, center, angle, rand } of cells) {
      const shade = tone + ((row + Math.floor(rand() * 3)) % 3) * 0.25 - 0.25 + (rand() - 0.5) * 0.3;
      this.add(path, this.paints.get(role, shade), angle, undefined, true);
      const [island, size, off] = [rand(), 0.55 + rand() * 0.3, (rand() - 0.5) * 0.12 * unit * scale];
      if (island < this.detail * 0.55) {
        this.add(
          lobed(center.x + off, center.y + Math.sin(angle) * off, band * size * 1.15, band * size * 0.36, 4, 0.14, off),
          this.paints.get(role, shade > 0.5 ? shade - 0.5 : shade + 0.5),
          angle,
          path,
          true,
        );
      }
    }
  }

  water(place: Place, top: Edge, depth: number, scale: number) {
    const { unit, bounds, fieldSize } = this;
    const band = 0.062 * unit * fieldSize * scale;
    const cells = cutCells({
      map: (x, d) => ({ x, y: top(x) + d }),
      rows: Math.ceil(depth / band) + 1,
      band,
      from: bounds.left,
      to: bounds.right,
      wide: () => 0.44 * unit * fieldSize * scale,
      wobble: 0.3,
      visible: this.seen,
      rand: (row, col) => place(row, col),
    });
    for (const { path, row, center, rand } of cells) {
      const shade = 0.25 + ((row + Math.floor(rand() * 2)) % 3) * 0.25 + (rand() - 0.5) * 0.3;
      this.add(path, this.paints.get('water', shade), 0, undefined, true);
      for (let i = 0; i < 2; i++) {
        const [on, dx, dy, long] = [rand(), rand() - 0.5, rand() - 0.5, 0.05 + rand() * 0.07];
        if (on > this.detail * 0.75) continue;
        const [x, y, l] = [center.x + dx * 0.24 * unit * scale, center.y + dy * band * 0.5, long * unit * scale];
        this.add(curved([[-1, 0, 0.09], [1, 0, 0.09]], x, y, l), this.paints.get('water', shade > 0.5 ? 0 : 1), 0, undefined, true);
      }
    }
  }

  peaks(place: Place, base: number, bounds: Bounds) {
    const { unit, paints } = this;
    const step = 0.44 * unit;
    for (let i = Math.floor(bounds.left / step) - 1; i <= Math.ceil(bounds.right / step) + 1; i++) {
      const rand = place(i);
      const x = (i + 0.5 + (rand() - 0.5) * 0.5) * step;
      const high = (0.2 + rand() * 0.17) * unit;
      const half = high * (0.95 + rand() * 0.35);
      const tip = { x, y: base - high };
      const foot = base + 0.1 * unit;
      const slope = 0.1 * unit;
      const outline = [tip, { x: x + half * 0.45, y: base - high * 0.52 }, { x: x + half + slope, y: foot }, { x: x - half - slope, y: foot }, { x: x - half * 0.5, y: base - high * 0.45 }];
      this.add(outline, paints.get('peak', 0.25), 1.1);
      const ridge = [tip, { x: x + half * 0.06, y: base - high * 0.76 }, { x: x - half * 0.1, y: base - high * 0.55 }, { x: x + half * 0.12, y: base - high * 0.3 }, { x: x - half * 0.02, y: foot }];
      this.add([...ridge, { x: x + half * 2, y: foot }, { x: x + half, y: base - high }], paints.get('peak', 0.75), 0.9, outline);
      const cut = (y0: number, y1: number) => [
        { x: x - half * 1.6, y: base - high * y0 },
        { x: x - half * 0.3, y: base - high * (y0 + 0.02) },
        { x: x - half * 0.12, y: base - high * (y1 - 0.08) },
        { x, y: base - high * y0 },
        { x: x + half * 0.13, y: base - high * (y1 - 0.12) },
        { x: x + half * 0.3, y: base - high * y0 },
        { x: x + half * 1.6, y: base - high * y1 },
      ];
      this.add([...cut(0.34, 0.24).slice(0, 4), ...[...ridge].reverse().slice(0, 1), { x: x - half * 2, y: foot }], paints.get('peak', 0.5), 1.2, outline);
      const snow = cut(0.68, 0.6);
      this.add([...snow, { x: x + half, y: base - high * 1.2 }, { x: x - half, y: base - high * 1.2 }], paints.get('cloud', 0), 0.3, outline);
      this.add([tip, ridge[1], snow[3], snow[4], snow[5], { x: x + half, y: base - high * 0.62 }, { x: x + half, y: base - high }], paints.get('cloud', 0.75), 0.9, outline);
    }
  }

  tree(kind: number, x: number, y: number, size: number, role: Role, rand: Rand) {
    const { paints, detail } = this;
    const phase = rand() * 3;
    const flip = rand() < 0.5 ? -1 : 1;
    const extra = [rand(), rand(), rand(), rand()];
    if (kind === 0) {
      this.add(curved([[-0.05, 0.02], [-0.035, -0.5, 0], [0.035, -0.5], [0.055, 0.02]], x, y, size), paints.get('trunk', 0.75), Math.PI / 2);
      const crown = lobed(x, y - size * 0.66, size * 0.33, size * 0.35, 8, 0.17, phase);
      this.add(crown, paints.get(role, 0.5), -0.5);
      this.add(lobed(x + size * 0.13 * flip, y - size * 0.5, size * 0.3, size * 0.24, 7, 0.16, phase + 0.8), paints.get(role, 0.9), 0.3, crown);
      this.add(lobed(x - size * 0.11 * flip, y - size * 0.77, size * 0.16, size * 0.13, 6, 0.18, phase), paints.get(role, 0.1), -0.4, crown);
      if (extra[0] < detail) this.add(lobed(x + size * 0.14 * flip, y - size * 0.72, size * 0.075, size * 0.06, 5, 0.18, phase), paints.get(role, 0.2), -0.4, crown);
      if (extra[1] < detail) this.add(lobed(x + size * 0.06 * flip, y - size * 0.47, size * 0.1, size * 0.055, 5, 0.18, phase), paints.get(role, 0.5), 0.2, crown);
      if (extra[2] < detail) this.add(lobed(x - size * 0.2 * flip, y - size * 0.58, size * 0.06, size * 0.05, 4, 0.18, phase), paints.get(role, 0.75), 0.2, crown);
      return;
    }
    if (kind === 1) {
      this.add(placed(x, y, size, 1, [[-0.03, 0.02], [-0.025, -0.16], [0.025, -0.16], [0.03, 0.02]]), paints.get('trunk', 0.75), Math.PI / 2);
      const body = curved([[0, -1.04, 0.09], [0.13, -0.4, 0.2], [0, -0.1, 0.2], [-0.13, -0.4, 0.09]], x, y, size);
      this.add(body, paints.get(role, 0.35), Math.PI / 2);
      this.add(curved([[0.01, -1.1, -0.08], [0.01, -0.62, 0.12], [0.02, 0, 0], [0.3, 0], [0.3, -1.1]], x, y, size, flip), paints.get(role, 0.85), Math.PI / 2, body);
      if (extra[0] < detail) this.add(curved([[-0.05, -0.7, 0.12], [-0.06, -0.3, 0.12]], x, y, size, flip), paints.get(role, 0.05), Math.PI / 2, body);
      if (extra[1] < detail) this.add(curved([[0.065, -0.62, 0.12], [0.06, -0.34, 0.12]], x, y, size, flip), paints.get(role, 0.55), Math.PI / 2, body);
      return;
    }
    this.add(placed(x, y, size, 1, [[-0.035, 0.02], [-0.03, -0.18], [0.03, -0.18], [0.035, 0.02]]), paints.get('trunk', 0.75), Math.PI / 2);
    for (const [i, [low, high, half]] of ([[-0.12, -0.52, 0.3], [-0.34, -0.74, 0.235], [-0.58, -1.02, 0.165]] as const).entries()) {
      const tier = curved([[0, high, -0.06], [half, low, 0.12], [half * 0.34, low + 0.03, 0.14], [-half * 0.34, low + 0.03, 0.12], [-half, low, -0.06]], x, y, size);
      this.add(tier, paints.get(role, 0.25 + (i % 2) * 0.25), 0.7);
      this.add(curved([[0, high - 0.02, 0.05], [-0.01, low + 0.1], [half * 1.4, low + 0.1], [half * 1.2, high]], x, y, size, flip), paints.get(role, 0.8 + (i % 2) * 0.2), 0.9, tier);
      if (extra[i] < detail * 0.8) this.add(curved([[-half * 0.5, low - 0.03, 0.2], [-half * 0.12, low - 0.2, 0.2]], x, y, size, flip), paints.get(role, 0), 0.7, tier);
    }
  }

  cottage(x: number, y: number, size: number, rand: Rand) {
    const { paints } = this;
    const flip = rand() < 0.5 ? -1 : 1;
    const at = (points: readonly (readonly [number, number])[]) => placed(x, y, size, flip, points);
    this.add(at([[0.42, -0.62], [0.42, -0.92], [0.54, -0.92], [0.54, -0.6]]), paints.get('roof', 0.75), Math.PI / 2);
    this.add(at([[-0.15, 0.06], [-0.15, -0.44], [0.78, -0.44], [0.78, 0.06]]), paints.get('wall', 0.25), 0);
    const gable = at([[-0.7, 0.08], [-0.7, -0.42], [-0.42, -0.82], [-0.14, -0.42], [-0.14, 0.08]]);
    this.add(gable, paints.get('wall', 0.65), Math.PI / 2);
    this.add(at([[-0.42, -0.86], [0.56, -0.8], [0.86, -0.38], [-0.12, -0.4]]), paints.get('roof', 0.5), 0.05);
    this.add(at([[-0.42, -0.86], [-0.46, -0.76], [-0.74, -0.34], [-0.82, -0.4]]), paints.get('roof', 1), 1);
    this.add(at([[-0.52, 0.08], [-0.52, -0.25], [-0.33, -0.25], [-0.33, 0.08]]), paints.get('roof', 0.75), Math.PI / 2);
    for (const wx of [0.06, 0.44]) this.add(at([[wx, -0.1], [wx, -0.32], [wx + 0.2, -0.32], [wx + 0.2, -0.1]]), paints.get('water', 0.5), 0);
    this.add(at([[-0.49, -0.42], [-0.49, -0.56], [-0.35, -0.56], [-0.35, -0.42]]), paints.get('water', 0.5), 0);
  }

  boat(x: number, y: number, size: number, rand: Rand) {
    const { paints } = this;
    const flip = rand() < 0.5 ? -1 : 1;
    this.add(curved([[-0.5, 0.06, 0.06], [0.5, 0.06, 0.06]], x, y, size * 1.15, flip), paints.get('water', 1), 0);
    this.add(curved([[0.03, -1.12, 0], [0.03, -0.14, 0], [0.5, -0.14, -0.1]], x, y, size, flip), paints.get('cloud', 0), 1.2);
    this.add(curved([[-0.02, -1, -0.12], [-0.42, -0.14, 0], [-0.02, -0.14]], x, y, size, flip), paints.get('sun', 0.75), 1.9);
    const hull = curved([[-0.52, -0.1, 0], [0.62, -0.1, 0.12], [0.36, 0.12, 0], [-0.4, 0.12, 0.12]], x, y, size, flip);
    this.add(hull, paints.get('roof', 0.75), 0);
    this.add(placed(x, y, size, flip, [[-0.7, -0.12], [0.8, -0.12], [0.8, -0.03], [-0.7, -0.03]]), paints.get('roof', 0.25), 0, hull);
  }

  bush(x: number, y: number, size: number, role: Role, rand: Rand) {
    const phase = rand() * 3;
    const outline = lobed(x, y, size, size * 0.62, 6, 0.2, phase);
    this.add(outline, this.paints.get(role, 0.5), 0.2);
    this.add(lobed(x + size * 0.2, y + size * 0.26, size * 0.85, size * 0.5, 6, 0.2, phase + 1), this.paints.get(role, 0.9), 0.2, outline);
    if (rand() < this.detail) this.add(lobed(x - size * 0.34, y - size * 0.2, size * 0.26, size * 0.17, 4, 0.16, phase), this.paints.get(role, 0.1), 0.2, outline);
  }
}

// ── Finding what stays visible ──────────────────────────────────────────────

function trace(ctx: Ctx, path: readonly Point[]) {
  ctx.beginPath();
  path.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

/**
 * Draw every field in a colour that is its number, read it back, and find the roomiest
 * point of each. The border of the visible frame counts as an edge, so a sign is never cut off.
 */
function surveyFields(ctx: Ctx, fields: readonly Field[], unit: number, frame: { width: number; height: number; dx: number; dy: number }): (Seen | undefined)[] {
  fields.forEach(({ path, clip }, i) => {
    const id = i + 1;
    ctx.fillStyle = `rgb(${(id >> 10) << 3}, ${((id >> 5) & 31) << 3}, ${(id & 31) << 3})`;
    if (clip) {
      ctx.save();
      trace(ctx, clip);
      ctx.clip();
    }
    trace(ctx, path);
    ctx.fill();
    if (clip) ctx.restore();
  });
  const { dx, dy } = frame;
  const [width, height] = [Math.round(frame.width + dx * 2), Math.round(frame.height + dy * 2)];
  const { data } = ctx.getImageData(0, 0, width, height);
  const step = Math.max(1, Math.round(unit * 0.008));
  // Samples lie at whole steps from the frame's corner, with an empty row and column all round.
  const [firstCol, firstRow] = [-Math.floor(dx / step) - 1, -Math.floor(dy / step) - 1];
  const cols = Math.floor((width - 2 - dx) / step) - firstCol + 2;
  const rows = Math.floor((height - 2 - dy) / step) - firstRow + 2;
  const ids = new Int32Array(cols * rows);
  const read = (offset: number) => {
    const [r, g, b] = [data[offset], data[offset + 1], data[offset + 2]];
    return (r | g | b) & 7 ? 0 : ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
  };
  const beyond = fields.length + 1;
  for (let row = 1; row < rows - 1; row++) {
    const y = (row + firstRow) * step;
    for (let col = 1; col < cols - 1; col++) {
      const x = (col + firstCol) * step;
      const offset = (Math.round(y + dy) * width + Math.round(x + dx)) * 4;
      const id = read(offset);
      // A blended edge pixel can look like some other number; its neighbours then disagree.
      if (id === 0 || id > fields.length || id !== read(offset + 4) || id !== read(offset + width * 4)) continue;
      const framed = x >= 0 && y >= 0 && x <= frame.width - 2 && y <= frame.height - 2;
      ids[row * cols + col] = framed ? id : id + beyond;
    }
  }
  const room = new Float32Array(cols * rows);
  const near = (index: number, other: number, cost: number) => (ids[other] === ids[index] ? room[other] + cost : cost * 0.5);
  for (let row = 1; row < rows - 1; row++) {
    for (let col = 1; col < cols - 1; col++) {
      const i = row * cols + col;
      room[i] = Math.min(near(i, i - 1, 1), near(i, i - cols, 1), near(i, i - cols - 1, 1.41), near(i, i - cols + 1, 1.41));
    }
  }
  const seen: (Seen | undefined)[] = new Array(fields.length);
  for (let row = rows - 2; row > 0; row--) {
    for (let col = cols - 2; col > 0; col--) {
      const i = row * cols + col;
      room[i] = Math.min(room[i], near(i, i + 1, 1), near(i, i + cols, 1), near(i, i + cols + 1, 1.41), near(i, i + cols - 1, 1.41));
      if (ids[i] === 0) continue;
      const framed = ids[i] < beyond;
      const index = (framed ? ids[i] : ids[i] - beyond) - 1;
      const best = seen[index];
      const size = room[i] * step;
      if (!best || (framed && !best.framed) || (framed === best.framed && size > best.room)) {
        seen[index] = { x: (col + firstCol) * step, y: (row + firstRow) * step, room: size, framed };
      }
    }
  }
  return seen;
}

// ── Printing and painting ───────────────────────────────────────────────────

/** Small invented signs that stand for paint numbers. */
function drawSign(ctx: Ctx, sign: number, x: number, y: number, r: number) {
  ctx.beginPath();
  const line = (...points: number[]) => {
    for (let i = 0; i < points.length; i += 2) {
      if (i === 0) ctx.moveTo(x + points[0] * r, y + points[1] * r);
      else ctx.lineTo(x + points[i] * r, y + points[i + 1] * r);
    }
  };
  switch (sign % 12) {
    case 0:
      ctx.arc(x, y, r * 0.72, 0, TAU);
      break;
    case 1:
      line(0, -0.85, 0.8, 0.65, -0.8, 0.65, 0, -0.85);
      break;
    case 2:
      line(-0.7, -0.7, 0.7, 0.7);
      line(0.7, -0.7, -0.7, 0.7);
      break;
    case 3:
      line(-0.7, -0.35, 0.7, -0.35);
      line(-0.7, 0.35, 0.7, 0.35);
      break;
    case 4:
      line(-0.65, -0.65, 0.65, -0.65, 0.65, 0.65, -0.65, 0.65, -0.65, -0.65);
      break;
    case 5:
      line(0, -0.85, 0, 0.85);
      line(-0.85, 0, 0.85, 0);
      break;
    case 6:
      line(-0.9, 0.4, -0.45, -0.4, 0, 0.4, 0.45, -0.4, 0.9, 0.4);
      break;
    case 7:
      line(0, -0.9, 0.7, 0, 0, 0.9, -0.7, 0, 0, -0.9);
      break;
    case 8:
      ctx.arc(x, y, r * 0.75, 0.15 * Math.PI, 1.35 * Math.PI);
      break;
    case 9:
      ctx.arc(x, y, r * 0.75, 0, TAU);
      ctx.moveTo(x + r * 0.16, y);
      ctx.arc(x, y, r * 0.16, 0, TAU);
      break;
    case 10:
      line(-0.75, -0.5, 0, 0.5, 0.75, -0.5);
      break;
    default:
      ctx.arc(x, y + r * 0.35, r * 0.75, Math.PI, TAU);
      ctx.lineTo(x - r * 0.75, y + r * 0.35);
  }
  ctx.stroke();
}

interface StrokeOptions {
  color: string;
  tint: (color: string, amount: number) => string;
  unit: number;
  rand: Rand;
  /** With this, the paint only reaches this far along the stroke, measured from the field's middle. */
  until?: { x: number; y: number; from: number };
}

/** Lay visible brush strokes over the whole field. */
function brushField(ctx: Ctx, path: readonly Point[], angle: number, { color, tint, unit, rand, until }: StrokeOptions) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y } of path) {
    const [u, v] = [x * cos + y * sin, y * cos - x * sin];
    u0 = Math.min(u0, u);
    u1 = Math.max(u1, u);
    v0 = Math.min(v0, v);
    v1 = Math.max(v1, v);
  }
  const wide = Math.max(5, unit * 0.021);
  const count = Math.min(90, Math.ceil((v1 - v0) / (wide * 0.8)));
  ctx.lineCap = 'round';
  for (let i = 0; i <= count; i++) {
    const v = v0 + ((i + (rand() - 0.5) * 0.5) / Math.max(1, count)) * (v1 - v0);
    const [tone, bend, start, stop, weight] = [rand() - 0.5, (rand() - 0.5) * wide * 1.6, rand(), rand(), 0.75 + rand() * 0.5];
    let [a, b] = [u0 + (u1 - u0) * start * 0.3, u1 - (u1 - u0) * stop * 0.3];
    if (until) {
      const edge = until.x * cos + until.y * sin + (rand() - 0.4) * wide * 3.4 * until.from;
      [a, b] = until.from > 0 ? [u0 - wide, edge] : [edge, u1 + wide];
    }
    const at = (u: number, w: number): [number, number] => [u * cos - w * sin, u * sin + w * cos];
    const draw = (offset: number, thick: number, paint: string) => {
      ctx.strokeStyle = paint;
      ctx.lineWidth = thick;
      ctx.beginPath();
      ctx.moveTo(...at(a, v + offset));
      ctx.quadraticCurveTo(...at((a + b) / 2, v + offset + bend), ...at(b, v + offset));
      ctx.stroke();
    };
    draw(0, wide * weight * (until ? 1.5 : 1), until ? color : tint(color, tone * 0.24));
    if (wide > 6) draw((rand() - 0.5) * wide * 0.8, Math.max(0.8, wide * 0.13), tint(color, (rand() - 0.5) * 0.5));
  }
}

function drawBrush(ctx: Ctx, tip: Point, angle: number, length: number, wet: string, handle: string, metal: string, shade: string, rim: string) {
  const outline = (points: readonly (readonly [number, number])[]) => {
    const both = [...points.map(([x, y]) => ({ x: x * length, y: y * length })), ...[...points].reverse().map(([x, y]) => ({ x: x * length, y: -y * length }))];
    ctx.beginPath();
    traceClosedPath(ctx, both);
  };
  const bristles = [[-0.012, 0.002], [0.02, 0.018], [0.07, 0.034], [0.12, 0.034], [0.15, 0.028]] as const;
  const grip = [[0.26, 0.024], [0.32, 0.033], [0.44, 0.031], [0.7, 0.018], [0.96, 0.013], [1, 0.006]] as const;
  ctx.save();
  ctx.translate(tip.x, tip.y);
  ctx.save();
  ctx.translate(length * 0.018, length * 0.03);
  ctx.rotate(angle);
  ctx.fillStyle = shade;
  outline([[0.03, 0.012], [0.09, 0.034], [0.15, 0.028], [0.26, 0.024], [0.36, 0.034], [0.7, 0.018], [1, 0.008]]);
  ctx.fill();
  ctx.restore();
  ctx.rotate(angle);
  ctx.strokeStyle = rim;
  ctx.lineWidth = length * 0.014;
  ctx.lineJoin = 'round';
  outline([...bristles.slice(1), [0.26, 0.026], ...grip.slice(1)]);
  ctx.stroke();
  ctx.fillStyle = handle;
  outline(grip);
  ctx.fill();
  ctx.strokeStyle = lerpColor(handle, '#ffffff', 0.4);
  ctx.lineWidth = length * 0.008;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(length * 0.33, -length * 0.014);
  ctx.quadraticCurveTo(length * 0.5, -length * 0.018, length * 0.76, -length * 0.007);
  ctx.stroke();
  ctx.fillStyle = lerpColor(wet, '#000000', 0.12);
  outline(bristles);
  ctx.fill();
  ctx.strokeStyle = lerpColor(wet, '#ffffff', 0.3);
  ctx.lineWidth = length * 0.004;
  ctx.beginPath();
  for (const v of [-0.6, -0.15, 0.3]) {
    ctx.moveTo(length * 0.13, v * 0.04 * length);
    ctx.quadraticCurveTo(length * 0.07, v * 0.045 * length, length * 0.02, v * 0.018 * length);
  }
  ctx.stroke();
  ctx.fillStyle = metal;
  ctx.beginPath();
  ctx.moveTo(length * 0.125, -length * 0.033);
  ctx.lineTo(length * 0.27, -length * 0.025);
  ctx.lineTo(length * 0.27, length * 0.025);
  ctx.lineTo(length * 0.125, length * 0.033);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = lerpColor(metal, '#000000', 0.35);
  ctx.lineWidth = length * 0.005;
  ctx.beginPath();
  for (const u of [0.165, 0.18, 0.245]) {
    ctx.moveTo(length * u, -length * 0.03);
    ctx.lineTo(length * u, length * 0.03);
  }
  ctx.stroke();
  ctx.restore();
}

// scheme-mode: semantic — bg is the bare board, colours and their tints are the paints of the kit
export const paintByNumberPartial: PatternGenerator = {
  name: 'paint-by-number-partial',
  displayName: 'Paint by Number, Half Finished',
  description:
    'A half-finished paint-by-number landscape: hills, trees, sun and water cut into outlined fields, some filled with visible brush strokes, the rest blank with small signs, and a brush at work. Craft kit, colouring, hobby.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fieldSize = getParam(options, paramDefs, 'fieldSize');
    const progress = getParam(options, paramDefs, 'progress');
    const detail = getParam(options, paramDefs, 'detail');
    const granularity = getParam(options, paramDefs, 'granularity');

    const night = contrastRatio(bg, '#000000') < 4;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = [...new Set(visible.length > 0 ? visible : fgColors)];
    const few = pool.length < 3;
    const place = forkPlaces(rand);
    const plan = place(0);
    const pick = () => pool[Math.floor(plan() * pool.length)];
    const [sunset, wallPick, roofPick, otherLeaf, trunkPick, fieldPick] = [pick(), pick(), pick(), pick(), pick(), pick()];
    const warmSky = plan() < 0.4;
    const autumn = plan();
    const sun = nearestHue(pool, 42);
    const water = nearestHue(pool, 205);
    const green = nearestHue(pool, 135);
    const skyBase = warmSky ? sunset : water;
    const [paleEnd, deepEnd] = night ? ['#ffffff', '#000000'] : ['#ffffff', '#000000'];

    // Pale to deep around a palette colour, never so pale that it reads as bare board.
    const ramp = (base: string, tone: number, low = 0.42, high = 0.26) => {
      const pale = lerpColor(base, night ? lerpColor(base, paleEnd, 0.6) : bg, low);
      const color = tone < 0.5 ? lerpColor(pale, base, tone * 2) : lerpColor(base, deepEnd, (tone - 0.5) * 2 * high);
      return contrastRatio(color, bg) >= 1.22 ? color : lerpColor(color, contrastingColor(bg, [base, night ? '#ffffff' : '#000000']), 0.24);
    };
    const step: Partial<Record<Role, number>> = few
      ? { sky: 0.3, glow: 0.16, sun: 0.9, water: 0.6, far: 0.42, near: 0.68, field: 0.34, leaf: 0.76, wall: 0.28, roof: 0.86, peak: 0.55, trunk: 0.95, cloud: 0.18 }
      : {};
    const base: Record<Role, string> = {
      sky: skyBase,
      glow: lerpColor(sun, skyBase, 0.25),
      sun,
      water,
      far: lerpColor(green, water, 0.45),
      near: green,
      field: fieldPick,
      leaf: autumn < 0.35 ? otherLeaf : lerpColor(green, sun, 0.22),
      wall: wallPick,
      roof: roofPick,
      peak: lerpColor(water, sunset, 0.45),
      trunk: trunkPick,
      cloud: lerpColor(skyBase, night ? '#ffffff' : bg, 0.55),
    };
    const paints = new Paints((role, tone) => {
      const strength = step[role];
      if (strength !== undefined) return ramp(lerpColor(bg, pool[role.length % pool.length], clamp(strength + (tone - 0.5) * 0.6, 0.16, 1)), 0.5);
      return role === 'sky' || role === 'glow' ? ramp(base[role], tone * 0.8, 0.6) : ramp(base[role], tone);
    });

    const { width, height } = enterVisibleFrame(ctx, options);
    const [dx, dy] = [(options.width - width) / 2, (options.height - height) / 2];
    const bounds: Bounds = { left: -dx, top: -dy, right: width + dx, bottom: height + dy };
    // Past twice the detail a true scale would leave a mesh of lines, so the scene
    // shrinks more slowly from there and is cut into fewer, larger fields.
    const busy = clamp((granularity - 2) / 3, 0, 1);
    const reduction = granularity - busy * 1.95;
    const unit = Math.min(width, height) / reduction;
    const kit = new Kit(paints, unit, bounds, detail * (1 - 0.7 * busy), fieldSize * (1 + 0.45 * busy));

    // The composition: sky with the sun, a far range, then planes that come nearer.
    const horizon = height * (0.36 + plan() * 0.08);
    const side = plan() < 0.5 ? 0 : 1;
    const sunAt = { x: width * (side === 0 ? 0.24 + plan() * 0.14 : 0.62 + plan() * 0.14), y: Math.max(0.16 * unit, horizon - (0.16 + plan() * 0.1) * unit) };
    kit.sky((...at) => place(1, ...at), sunAt, horizon);
    const clouds = 0.62 * unit;
    for (let row = Math.floor((bounds.top - horizon) / clouds); row < 0; row++) {
      for (let col = Math.floor(bounds.left / clouds) - 1; col <= Math.ceil(bounds.right / clouds) + 1; col++) {
        const random = place(2, row, col);
        const [on, x, y, size] = [random(), (col + 0.5 + (random() - 0.5) * 0.6) * clouds, horizon + (row + 0.35 + random() * 0.3) * clouds, (0.1 + random() * 0.09) * unit];
        if (on > 0.62 || Math.hypot(x - sunAt.x, (y - sunAt.y) * 1.6) < size + 0.13 * unit) continue;
        kit.cloud(x, y, size, random);
      }
    }
    const mountains = plan() < 0.6;
    if (mountains) kit.peaks((...at) => place(3, ...at), horizon, bounds);

    const waves = (random: Rand, y: number, size: number, scale: number): Edge => {
      const [p, q, f] = [random() * TAU, random() * TAU, 0.8 + random() * 0.5];
      const period = unit * scale;
      return (x) => y + size * (Math.sin((x / period) * 3.1 * f + p) * 0.65 + Math.sin((x / period) * 5.3 * f + q) * 0.35);
    };
    const waterAt = 1 + Math.floor(plan() * 2);
    const fieldAt = waterAt + 1;
    let y = horizon;
    for (let index = 0; y < bounds.bottom + 0.35 * unit; index++) {
      const random = place(4, index);
      const near = clamp((y - horizon) / (height - horizon), 0, 1);
      const scale = 0.62 + near * 0.62;
      const wet = index % 4 === waterAt;
      const gap = (wet ? 0.15 : index === 0 ? 0.12 : 0.17) * unit * scale * (0.9 + random() * 0.3);
      const swell = 0.05 * unit * scale;
      const inside: Place = (...at) => place(5, index, ...at);
      if (wet) {
        kit.water(inside, waves(random, y, 0.006 * unit, 1), gap + swell * 2.4, scale);
      } else {
        kit.ground(inside, waves(random, y, swell, scale * 1.15), gap + swell * 2.4, index === 0 ? 'far' : index % 4 === fieldAt ? 'field' : 'near', scale, 0.3 + (index % 3) * 0.17);
      }
      const edge = wet ? waves(place(6, index), y + gap * 0.42, 0, 1) : waves(place(4, index), y, swell, scale * 1.15);
      // The wave above used the first numbers after the gap; take the same ones here.
      const again = place(4, index);
      again();
      const line = wet ? edge : waves(again, y, swell, scale * 1.15);
      const slot = (wet ? 0.95 : 0.34) * unit * scale;
      for (let col = Math.floor(bounds.left / slot) - 1; col <= Math.ceil(bounds.right / slot) + 1; col++) {
        const own = place(7, index, col);
        const x = (col + 0.5 + (own() - 0.5) * 0.7) * slot;
        const [what, kind, grow] = [own(), Math.floor(own() * 3), 0.8 + own() * 0.45];
        if (wet) {
          if (what < 0.72) kit.boat(x, line(x), 0.17 * unit * scale * grow, own);
          continue;
        }
        const role: Role = kind === 0 ? 'leaf' : 'near';
        const foot = line(x) + 0.015 * unit * scale;
        const hero = index >= 2 && (index - 2) % 3 === 0;
        if (index === 0) {
          if (what < 0.5) kit.tree(kind, x, foot, 0.13 * unit * grow, role, own);
        } else if (what < 0.16) {
          kit.cottage(x, foot, 0.16 * unit * scale * grow, own);
        } else if (what < (hero ? 0.56 : 0.5)) {
          kit.tree(kind, x, foot, (hero ? 0.46 : 0.27) * unit * scale * grow, role, own);
        } else if (what < 0.74) {
          kit.bush(x, foot, 0.06 * unit * scale * grow, 'leaf', own);
        }
      }
      y += gap;
    }

    const { fields } = kit;
    const seen = surveyFields(ctx, fields, unit, { width, height, dx, dy });
    // The same field gets the same numbers however much of the plane is drawn.
    const own = fields.map(({ path: [start, next], paint }) => [Math.round(start.x * 16), Math.round(start.y * 16), Math.round(next.x * 16), paints.signs[paint]]);
    ctx.fillStyle = bg;
    ctx.fillRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);

    // Painting started at one side and works across.
    const from = plan() < 0.5 ? 1 : -1;
    const slant = (plan() - 0.5) * 0.9;
    const across = (px: number, py: number) => {
      const full = width + Math.abs(slant) * height;
      const along = from > 0 ? px : width - px;
      return (along + (slant > 0 ? slant * py : -slant * (height - py))) / full;
    };
    const order = fields.map((_, i) => {
      const at = seen[i];
      const luck = place(8, ...own[i])() - 0.5;
      return at ? across(at.x, at.y) + luck * 0.16 : 2;
    });

    let active = -1;
    let bestScore = 0;
    const goal = { x: width * (from > 0 ? progress : 1 - progress), y: height * (0.34 + plan() * 0.36) };
    seen.forEach((at, i) => {
      if (!at?.framed) return;
      const score = (Math.min(at.room, 0.05 * unit) + 0.004 * unit) / (0.12 + Math.hypot((at.x - goal.x) / width, (at.y - goal.y) / height));
      if (score > bestScore) [active, bestScore] = [i, score];
    });

    const ink = contrastingColor(bg, pool, 99);
    const line = lerpColor(bg, ink, 0.56 + 0.24 * busy);
    const faint = lerpColor(bg, ink, 0.56 - 0.2 * busy);
    const thin = Math.max(0.8, unit * 0.0036);
    const outline = thin * (1 + 0.8 * busy);
    const tint = (color: string, amount: number) => lerpColor(color, amount < 0 ? '#000000' : '#ffffff', Math.abs(amount));
    ctx.lineJoin = 'round';
    /** Shapes with a blank field at their edge, which need their outline back once they are complete. */
    const open = new Set<Point[]>();
    const paintField = ({ path, clip, paint, stroke, backdrop }: Field, i: number) => {
      const random = place(9, ...own[i]);
      const at = seen[i];
      if (!at) return;
      const color = paints.colors[paint];
      const painted = order[i] < progress && i !== active;
      if (clip) {
        ctx.save();
        trace(ctx, clip);
        ctx.clip();
      }
      if (painted) {
        ctx.save();
        ctx.translate((random() - 0.5) * 0.007 * unit, (random() - 0.5) * 0.007 * unit);
        ctx.fillStyle = ctx.strokeStyle = color;
        ctx.lineWidth = thin * 1.6;
        trace(ctx, path);
        ctx.fill();
        ctx.stroke();
        if (at.room > 2) {
          ctx.save();
          ctx.clip();
          brushField(ctx, path, stroke + (random() - 0.5) * 0.3, { color, tint, unit, rand: random });
          ctx.restore();
          // Where the paint stopped short of the line, a sliver of board shows.
          ctx.lineCap = 'round';
          ctx.strokeStyle = bg;
          ctx.lineWidth = thin * 0.9;
          ctx.setLineDash([(0.04 + random() * 0.09) * unit, (0.25 + random() * 0.5) * unit]);
          ctx.lineDashOffset = random() * unit;
          trace(ctx, path);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      } else {
        ctx.fillStyle = bg;
        ctx.strokeStyle = backdrop ? faint : line;
        ctx.lineWidth = backdrop ? thin : outline;
        trace(ctx, path);
        ctx.fill();
        if (i === active) {
          ctx.save();
          ctx.clip();
          brushField(ctx, path, stroke, { color, tint, unit, rand: random, until: { x: at.x, y: at.y, from: Math.cos(stroke) * from >= 0 ? 1 : -1 } });
          ctx.restore();
          ctx.strokeStyle = line;
          ctx.lineWidth = outline;
          trace(ctx, path);
        }
        ctx.stroke();
      }
      if (clip) ctx.restore();
      if (!painted) open.add(clip ?? path);
    };
    fields.forEach((field, i) => {
      paintField(field, i);
      const { clip, backdrop } = field;
      if (!clip || fields[i + 1]?.clip === clip || !open.has(clip)) return;
      ctx.strokeStyle = backdrop ? faint : line;
      ctx.lineWidth = backdrop ? thin : outline;
      trace(ctx, clip);
      ctx.stroke();
    });

    ctx.strokeStyle = lerpColor(line, ink, 0.35);
    ctx.lineWidth = Math.max(0.8, unit * 0.0032);
    ctx.lineCap = 'round';
    const largest = (Math.min(width, height) * 0.0125) / Math.min(granularity, 2);
    const smallest = Math.max(2, largest * 0.95 * Math.min(1, busy * 4));
    fields.forEach(({ paint }, i) => {
      const at = seen[i];
      if (!at || order[i] < progress || i === active) return;
      const size = Math.min(largest, at.room * 0.5);
      if (size >= smallest) drawSign(ctx, paints.signs[paint], at.x, at.y, size);
    });

    const tip = active >= 0 ? seen[active] : undefined;
    if (tip && active >= 0) {
      const wet = paints.colors[fields[active].paint];
      const up = tip.y > height * 0.52 ? -1 : 1;
      const lean = up * (0.55 + plan() * 0.35);
      const angle = from > 0 ? lean : Math.PI - lean;
      const length = (0.66 * Math.min(width, height)) / reduction ** 0.65;
      const handle = contrastingColor(bg, [...pool.filter((color) => contrastRatio(color, wet) >= 1.5), sunset, ink], 2.2);
      const metal = lerpColor(night ? '#ffffff' : bg, '#000000', 0.22);
      drawBrush(ctx, tip, angle, length, wet, handle, metal, withAlpha('#000000', night ? 0.4 : 0.2), bg);
    }
    ctx.restore();
  },
};
