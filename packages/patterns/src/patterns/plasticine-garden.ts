import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, type Rand, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pressMarks', label: 'Press Marks (fingerprints and dents)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'motifMix', label: 'Motif Mix (mostly flowers to everything)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Light from the upper left. */
const [LX, LY, LZ] = [-0.46, -0.62, 0.635];

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// ── Solids ──────────────────────────────────────────────────────────────────

/** Distance to the edge (negative inside) and the direction in which it grows, for the last point asked. */
const hit = { d: 0, gx: 0, gy: 0 };

interface Solid {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Largest inner radius, in pixels. */
  radius: number;
  cx: number;
  cy: number;
  probe: (x: number, y: number) => void;
  /** Get ready for the points of one row, and say between which columns there is anything within `reach`. */
  row?: (y: number, reach: number) => readonly [number, number];
}

function ellipse(cx: number, cy: number, rx: number, ry: number, angle: number): Solid {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const [ex, ey] = [Math.hypot(rx * c, ry * s), Math.hypot(rx * s, ry * c)];
  return {
    left: cx - ex,
    right: cx + ex,
    top: cy - ey,
    bottom: cy + ey,
    radius: Math.min(rx, ry),
    cx,
    cy,
    probe: (x, y) => {
      const dx = x - cx;
      const dy = y - cy;
      const u = (dx * c + dy * s) / rx;
      const v = (dy * c - dx * s) / ry;
      const uu = u / rx;
      const vv = v / ry;
      const near = Math.sqrt(u * u + v * v);
      const steep = Math.sqrt(uu * uu + vv * vv) || 1e-6;
      hit.d = near < 1e-4 ? -Math.min(rx, ry) : (near * (near - 1)) / steep;
      const nu = uu / steep;
      const nv = vv / steep;
      hit.gx = nu * c - nv * s;
      hit.gy = nu * s + nv * c;
    },
  };
}

/** A hand-rolled sausage through `points`, thicker and thinner along the way. */
function roll(points: readonly (readonly [number, number, number])[]): Solid {
  const count = points.length;
  const [px, py, pr] = [0, 1, 2].map((k) => Float64Array.from(points, (p) => p[k]));
  let [left, top, right, bottom, radius] = [Infinity, Infinity, -Infinity, -Infinity, 0];
  for (const [x, y, r] of points) {
    left = Math.min(left, x - r);
    right = Math.max(right, x + r);
    top = Math.min(top, y - r);
    bottom = Math.max(bottom, y + r);
    radius = Math.max(radius, r);
  }
  const middle = points[count >> 1];
  const pieces = Math.max(1, count - 1);
  const active = new Int32Array(pieces);
  let used = pieces;
  for (let i = 0; i < pieces; i++) active[i] = i;
  return {
    left,
    top,
    right,
    bottom,
    radius,
    cx: middle[0],
    cy: middle[1],
    row: (y, reach) => {
      used = 0;
      let from = Infinity;
      let to = -Infinity;
      for (let i = 0; i < pieces; i++) {
        const j = Math.min(count - 1, i + 1);
        const far = Math.max(pr[i], pr[j]) + reach;
        if (y < Math.min(py[i], py[j]) - far || y > Math.max(py[i], py[j]) + far) continue;
        active[used++] = i;
        from = Math.min(from, px[i] - far, px[j] - far);
        to = Math.max(to, px[i] + far, px[j] + far);
      }
      return [from, to];
    },
    probe: (x, y) => {
      let best = Infinity;
      let bx = 0;
      let by = 0;
      for (let n = 0; n < used; n++) {
        const i = active[n];
        const j = count === 1 ? 0 : i + 1;
        const ex = px[j] - px[i];
        const ey = py[j] - py[i];
        const ax = x - px[i];
        const ay = y - py[i];
        const square = ex * ex + ey * ey;
        let t = square > 0 ? (ax * ex + ay * ey) / square : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = ax - ex * t;
        const dy = ay - ey * t;
        const r = pr[i] + (pr[j] - pr[i]) * t;
        const near = dx * dx + dy * dy;
        const beat = best + r;
        if (beat <= 0 || near >= beat * beat) continue;
        best = Math.sqrt(near) - r;
        bx = dx;
        by = dy;
      }
      const length = Math.sqrt(bx * bx + by * by) || 1;
      hit.d = best;
      hit.gx = bx / length;
      hit.gy = by / length;
    },
  };
}

/** More points along a bent roll, so no kinks show in the light. */
function smoothed(points: readonly (readonly [number, number, number])[]): readonly (readonly [number, number, number])[] {
  if (points.length < 3 || points.length > 9) return points;
  const out: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let k = 0; k < 5; k++) {
      const t = k / 5;
      const at = (n: 0 | 1 | 2) =>
        0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t ** 3);
      out.push([at(0), at(1), Math.max(0.01, at(2))]);
    }
  }
  out.push([...points[points.length - 1]]);
  return out;
}

/** Half a ring that opens downwards at `angle` 0. */
function arch(cx: number, cy: number, ring: number, r: number, angle: number): Solid {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const reach = ring + r;
  return {
    left: cx - reach,
    right: cx + reach,
    top: cy - reach,
    bottom: cy + r + ring * Math.abs(s),
    radius: r,
    cx: cx + s * ring,
    cy: cy - c * ring,
    probe: (x, y) => {
      const dx = x - cx;
      const dy = y - cy;
      const u = dx * c + dy * s;
      const v = dy * c - dx * s;
      let gu = 0;
      let gv = 0;
      let d = 0;
      if (v <= 0) {
        const far = Math.sqrt(u * u + v * v) || 1e-6;
        const side = far < ring ? -1 : 1;
        d = Math.abs(far - ring) - r;
        gu = (u / far) * side;
        gv = (v / far) * side;
      } else {
        const du = Math.abs(u) - ring;
        const far = Math.sqrt(du * du + v * v) || 1e-6;
        d = far - r;
        gu = (du / far) * (u < 0 ? -1 : 1);
        gv = v / far;
      }
      hit.d = d;
      hit.gx = gu * c - gv * s;
      hit.gy = gu * s + gv * c;
    },
  };
}

// ── The board and the hands ─────────────────────────────────────────────────

type Rgb = readonly [number, number, number];

class Clay {
  constructor(
    private readonly image: ImageData,
    private readonly unit: number,
    private readonly marks: number,
    private readonly shade: number,
  ) {}

  /** A slab rolled out flat: slightly wavy, with a thumb print here and there. */
  board(waves: readonly number[], prints: readonly { x: number; y: number; r: number; a: number }[]) {
    const { data, width, height } = this.image;
    const f = TAU / this.unit;
    // The waves are long, so every fourth place is enough and the rest lies between.
    const step = 4;
    const cols = Math.ceil(width / step) + 2;
    const rowAt = (y: number) =>
      Float64Array.from({ length: cols }, (_, i) => {
        const u = (i * step - width / 2) * f;
        const v = (y - height / 2) * f;
        const b = Math.sin(v * 2.3 + waves[1]) * 1.4;
        return (Math.sin(u * 1.7 + b + waves[0]) + 0.6 * Math.sin(u * 4.1 - v * 3.3 + waves[2]) + 0.35 * Math.sin(u * 7.9 + v * 9.2 + waves[3])) * 0.045;
      });
    let above = rowAt(0);
    let below = rowAt(step);
    for (let y = 0; y < height; y++) {
      const down = (y % step) / step;
      if (y > 0 && y % step === 0) {
        above = below;
        below = rowAt(y + step);
      }
      for (let x = 0; x < width; x++) {
        const i = (x / step) | 0;
        const along = x / step - i;
        const high = above[i] + (above[i + 1] - above[i]) * along;
        const low = below[i] + (below[i + 1] - below[i]) * along;
        this.light((y * width + x) * 4, high + (low - high) * down);
      }
    }
    const ridge = Math.max(3.8, this.unit * 0.0115);
    for (const { x: cx, y: cy, r, a } of prints) {
      const [c, s] = [Math.cos(a), Math.sin(a)];
      for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(height, cy + r); y++) {
        for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(width, cx + r); x++) {
          const [dx, dy] = [x - cx, y - cy];
          const [u, w] = [(dx * c + dy * s) / r, (dy * c - dx * s) / (r * 0.78)];
          const inside = 1 - (u * u + w * w);
          if (inside <= 0) continue;
          const loop = Math.sqrt(u * u * 0.55 + (w + 0.35) ** 2) * r + Math.sin(u * 4.1 + a * 3 + w * 2.7) * ridge * 0.45;
          const mask = Math.min(1, inside * 2.4) * this.marks;
          this.light((y * width + x) * 4, mask * (Math.sin((loop / ridge) * TAU) * 0.13 + (u * c - w * s) * 0.1 * inside));
        }
      }
    }
  }

  /** Push a pixel towards light (positive) or shade (negative) within its own colour. */
  private light(i: number, amount: number) {
    const { data } = this.image;
    if (amount >= 0) {
      const t = amount * 0.46;
      data[i] += (255 - data[i]) * t;
      data[i + 1] += (252 - data[i + 1]) * t;
      data[i + 2] += (244 - data[i + 2]) * t;
    } else {
      const t = Math.max(0.2, 1 + amount * 0.66);
      data[i] *= t;
      data[i + 1] *= t;
      data[i + 2] *= t;
    }
  }

  /**
   * Press a piece onto what is there. `edge` is how far the rounded rim reaches in,
   * so a ball has its whole radius and a flattened disc only a part of it. Without a
   * colour the tool goes the other way and leaves a dent in the clay below.
   */
  press(solid: Solid, color: Rgb | undefined, edge: number, rand?: Rand, lift = 1) {
    const { image, unit, marks, shade } = this;
    const { data, width, height } = image;
    const { probe } = solid;
    // Drawn even for a piece outside the picture, or the rest of its figure would change with the canvas size.
    const [p0, p1, p2, turn, shiftX, shiftY, chance] = rand ? Array.from({ length: 7 }, () => rand()) : [0, 0, 0, 0, 0.5, 0.5, 1];
    const blur = color ? Math.min(unit * 0.017, solid.radius * 0.9) * lift : 0;
    const [ox, oy] = [blur * 0.62, blur * 0.95];
    const x0 = Math.max(0, Math.floor(solid.left - blur - 1));
    const x1 = Math.min(width - 1, Math.ceil(solid.right + blur + ox + 1));
    const y0 = Math.max(0, Math.floor(solid.top - blur - 1));
    const y1 = Math.min(height - 1, Math.ceil(solid.bottom + blur + oy + 1));
    if (x0 > x1 || y0 > y1) return;

    const f = TAU / Math.max(solid.radius * 1.7, unit * 0.045);
    const lump = color ? 0.07 + marks * 0.09 : 0;
    const ridge = Math.max(3.6, unit * 0.0105);
    const printed = color !== undefined && rand !== undefined && solid.radius > ridge * 2.4 && chance < 0.35 + marks * 0.65;
    const pr = Math.min(solid.radius * 0.9, unit * 0.06);
    const [pcx, pcy] = [solid.cx + (shiftX - 0.5) * solid.radius * 0.5, solid.cy + (shiftY - 0.5) * solid.radius * 0.5];
    const [pc, ps] = [Math.cos(turn * TAU), Math.sin(turn * TAU)];

    const far = blur * 2.3 + 1;
    for (let y = y0; y <= y1; y++) {
      const span = solid.row?.(y, far);
      const from = span ? Math.max(x0, Math.floor(span[0])) : x0;
      const to = span ? Math.min(x1, Math.ceil(span[1])) : x1;
      for (let x = from; x <= to; x++) {
        probe(x, y);
        const d = hit.d;
        if (d > far) continue;
        const gx = hit.gx;
        const gy = hit.gy;
        const i = (y * width + x) * 4;
        if (d > -0.5 && blur > 0) {
          probe(x - ox, y - oy);
          const t = clamp((blur - hit.d) / (blur * 1.7), 0, 1);
          if (t > 0) {
            const keep = 1 - shade * t * t * (3 - 2 * t);
            data[i] *= keep;
            data[i + 1] *= keep;
            data[i + 2] *= keep;
          }
        }
        if (d >= 0.5) continue;
        const cover = Math.min(1, 0.5 - d);
        const k = clamp(1 + d / edge, 0, 1);
        let nx = gx * k * 0.96;
        let ny = gy * k * 0.96;
        const nz = Math.sqrt(1 - Math.min(0.96, nx * nx + ny * ny));
        let extra = 0;
        if (color) {
          const u = (x - solid.cx) * f;
          const v = (y - solid.cy) * f;
          nx += Math.sin(u + v * 0.6 + p0 * TAU) * lump;
          ny += Math.sin(v * 1.1 - u * 0.7 + p1 * TAU + Math.sin(u * 0.5 + p2 * TAU)) * lump;
          if (printed) {
            const dx = x - pcx;
            const dy = y - pcy;
            const u = (dx * pc + dy * ps) / pr;
            const v = (dy * pc - dx * ps) / (pr * 0.8);
            const inside = 1 - (u * u + v * v);
            if (inside > 0) {
              const loop = Math.sqrt(u * u * 0.6 + (v + 0.4) ** 2) * pr + Math.sin(u * 4.3 + p0 * TAU + v * 2.6) * ridge * 0.45;
              const mask = Math.min(1, inside * 2) * marks;
              extra = Math.sin((loop / ridge) * TAU) * 0.24 * mask;
              nx -= (dx / pr) * 0.3 * mask;
              ny -= (dy / pr) * 0.3 * mask;
            }
          }
          data[i] += (color[0] - data[i]) * cover;
          data[i + 1] += (color[1] - data[i + 1]) * cover;
          data[i + 2] += (color[2] - data[i + 2]) * cover;
        } else {
          nx = -nx;
          ny = -ny;
          extra = -0.34;
        }
        const lit = nx * LX + ny * LY + nz * LZ - LZ;
        const gloss = Math.max(0, nx * -0.254 + ny * -0.343 + nz * 0.904);
        const sheen = color ? (gloss > 0.8 ? gloss ** 26 * 0.3 : 0) - 0.06 : 0;
        this.light(i, ((lit > 0 ? lit * 2.1 : lit * 0.95) + extra + sheen) * cover);
      }
    }
  }
}

// ── Modelling ───────────────────────────────────────────────────────────────

/** One figure: its own axes, one size, a small tilt, and maybe mirrored. */
class Figure {
  private readonly c: number;
  private readonly s: number;

  constructor(
    private readonly clay: Clay,
    private readonly x: number,
    private readonly y: number,
    private readonly size: number,
    private readonly tilt: number,
    private readonly flip: number,
    readonly rand: Rand,
  ) {
    [this.c, this.s] = [Math.cos(tilt), Math.sin(tilt)];
  }

  private at(u: number, v: number): [number, number] {
    const w = u * this.flip;
    return [this.x + (w * this.c - v * this.s) * this.size, this.y + (w * this.s + v * this.c) * this.size];
  }

  private turned(angle: number) {
    return (this.flip > 0 ? angle : Math.PI - angle) + this.tilt;
  }

  ball(u: number, v: number, rx: number, color: Rgb, ry = rx, angle = 0, flat = 1) {
    const { size } = this;
    this.clay.press(ellipse(...this.at(u, v), rx * size, ry * size, this.turned(angle)), color, Math.min(rx, ry) * size * flat, this.rand);
  }

  sausage(points: readonly (readonly [number, number, number])[], color: Rgb) {
    const solid = roll(smoothed(points).map(([u, v, r]) => [...this.at(u, v), r * this.size] as const));
    this.clay.press(solid, color, solid.radius, this.rand);
  }

  arch(u: number, v: number, ring: number, r: number, color: Rgb) {
    this.clay.press(arch(...this.at(u, v), ring * this.size, r * this.size, this.tilt), color, r * this.size, this.rand);
  }

  /** Draw the modelling tool along a line, or poke it in at one point. */
  mark(points: readonly (readonly [number, number, number])[]) {
    if (points[0][2] * this.size < 0.6 && points.every(([, , r]) => r * this.size < 0.6)) return;
    const solid = roll(points.map(([u, v, r]) => [...this.at(u, v), Math.max(0.7, r * this.size)] as const));
    this.clay.press(solid, undefined, solid.radius);
  }
}

interface Clays {
  /** Two or three colours that go together; the first is the main one. */
  main: Rgb;
  second: Rgb;
  third: Rgb;
  leaf: Rgb;
  stalk: Rgb;
  light: Rgb;
  dark: Rgb;
  rain: Rgb;
  sun: Rgb;
  all: readonly Rgb[];
}

const spiral = (cx: number, cy: number, from: number, to: number, turns: number, r0: number, r1: number, start: number) => {
  const steps = Math.ceil(turns * 14);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const [a, r] = [start + t * turns * TAU, from + (to - from) * t];
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r, r0 + (r1 - r0) * t] as const;
  });
};

function leaf(f: Figure, u: number, v: number, angle: number, length: number, color: Rgb) {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const at = (t: number, r: number) => [u + c * length * t, v + s * length * t, r * length] as const;
  f.sausage([at(0, 0.05), at(0.25, 0.17), at(0.5, 0.22), at(0.75, 0.15), at(1, 0.03)], color);
  f.mark([at(0.12, 0.02), at(0.9, 0.012)]);
  for (const t of [0.36, 0.6]) {
    for (const side of [-1, 1]) {
      const [du, dv] = [c * 0.13 - s * side * 0.13, s * 0.13 + c * side * 0.13];
      const [pu, pv] = at(t, 0);
      f.mark([[pu, pv, 0.016 * length], [pu + du * length, pv + dv * length, 0.008 * length]]);
    }
  }
}

function stem(f: Figure, clays: Clays, top: number) {
  const bend = (f.rand() - 0.5) * 0.24;
  f.sausage([[0, top, 0.045], [bend, 0.55, 0.05], [bend * 0.3, 1, 0.058]], clays.stalk);
  leaf(f, bend * 0.8, 0.78, -0.55 - f.rand() * 0.3, 0.44, clays.leaf);
  if (f.rand() < 0.6) leaf(f, bend * 0.6, 0.86, Math.PI + 0.5 + f.rand() * 0.3, 0.38, clays.leaf);
}

function heart(f: Figure, v: number, r: number, color: Rgb) {
  f.ball(0, v, r, color, r, 0, 0.75);
  f.mark([[0, v, r * 0.13]]);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + 0.3;
    f.mark([[Math.cos(a) * r * 0.55, v + Math.sin(a) * r * 0.55, r * 0.12]]);
  }
}

function flower(f: Figure, clays: Clays, stemmed: boolean) {
  const { rand } = f;
  const kind = Math.floor(rand() * 4);
  const v = stemmed ? -0.32 : 0;
  const k = stemmed ? 1 : 1.32;
  if (stemmed) stem(f, clays, v);
  const start = rand() * TAU;
  if (kind === 0) {
    // Long petals, each pinched with the tool
    const count = 8 + Math.floor(rand() * 3);
    for (let i = 0; i < count; i++) {
      const a = start + (i / count) * TAU;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      f.ball(c * 0.4 * k, v + s * 0.4 * k, 0.25 * k, i % 2 === 0 ? clays.main : clays.third, 0.115 * k, a, 0.8);
      f.mark([[c * 0.3 * k, v + s * 0.3 * k, 0.014], [c * 0.52 * k, v + s * 0.52 * k, 0.008]]);
    }
    heart(f, v, 0.19 * k, clays.second);
  } else if (kind === 1) {
    // Five or six round balls
    const count = 5 + Math.floor(rand() * 2);
    for (let i = 0; i < count; i++) {
      const a = start + (i / count) * TAU;
      f.ball(Math.cos(a) * 0.36 * k, v + Math.sin(a) * 0.36 * k, 0.235 * k, clays.main, 0.215 * k, a, 0.72);
      f.ball(Math.cos(a) * 0.36 * k, v + Math.sin(a) * 0.36 * k, 0.085 * k, clays.third, 0.08 * k, a, 0.7);
    }
    heart(f, v, 0.18 * k, clays.second);
  } else if (kind === 2) {
    // A rolled-up snake of clay on a scalloped plate
    const count = 9;
    for (let i = 0; i < count; i++) {
      const a = start + (i / count) * TAU;
      f.ball(Math.cos(a) * 0.47 * k, v + Math.sin(a) * 0.47 * k, 0.165 * k, clays.second, 0.155 * k, a, 0.8);
    }
    f.ball(0, v, 0.46 * k, clays.main, 0.46 * k, 0, 0.3);
    f.sausage(spiral(0, v, 0.385 * k, 0.04 * k, 2.6, 0.072 * k, 0.058 * k, start), clays.third);
  } else {
    // Two rings of petals
    for (const [ring, count, r, color] of [[0.43, 7, 0.19, clays.main], [0.25, 5, 0.15, clays.third]] as const) {
      for (let i = 0; i < count; i++) {
        const a = start + ring * 4 + (i / count) * TAU;
        f.ball(Math.cos(a) * ring * k, v + Math.sin(a) * ring * k, r * 1.12 * k, color, r * k, a, 0.75);
      }
    }
    heart(f, v, 0.14 * k, clays.second);
  }
}

function tulip(f: Figure, clays: Clays) {
  stem(f, clays, 0);
  f.ball(0, -0.42, 0.2, clays.third, 0.42, 0, 0.8);
  for (const side of [-1, 1]) f.sausage([[side * 0.1, 0.02, 0.14], [side * 0.27, -0.24, 0.17], [side * 0.3, -0.52, 0.11], [side * 0.34, -0.76, 0.025]], side < 0 ? clays.main : clays.second);
  f.sausage([[0, 0.05, 0.16], [0, -0.2, 0.2], [0, -0.44, 0.12], [0, -0.62, 0.03]], clays.main);
  f.mark([[0, -0.04, 0.018], [0, -0.46, 0.01]]);
}

function snail(f: Figure, clays: Clays) {
  const body = clays.third;
  f.sausage([[0.6, -0.16, 0.032], [0.55, -0.42, 0.028]], body);
  f.sausage([[0.76, -0.16, 0.032], [0.87, -0.4, 0.028]], body);
  f.sausage([[-1.02, 0.56, 0.02], [-0.7, 0.52, 0.085], [-0.2, 0.47, 0.14], [0.3, 0.45, 0.15], [0.55, 0.32, 0.145], [0.65, 0.08, 0.145], [0.69, -0.1, 0.17]], body);
  f.ball(0.54, -0.45, 0.062, clays.second);
  f.ball(0.89, -0.43, 0.062, clays.second);
  f.ball(0.78, -0.13, 0.036, clays.dark);
  f.mark([[0.68, 0.0, 0.014], [0.76, 0.035, 0.016], [0.84, -0.02, 0.012]]);
  f.ball(-0.12, 0, 0.56, clays.main, 0.53, 0.2, 0.55);
  f.sausage(spiral(-0.12, 0, 0.43, 0.03, 2.4, 0.085, 0.07, 0.5), clays.second);
  for (let i = 0; i < 4; i++) f.mark([[-0.62 + i * 0.24, 0.53, 0.014], [-0.65 + i * 0.24, 0.62, 0.01]]);
}

const PUFFS = [[-0.56, 0.12, 0.27], [0.56, 0.13, 0.25], [-0.26, -0.12, 0.33], [0.24, -0.09, 0.3], [0.02, 0.14, 0.32], [-0.31, 0.2, 0.22], [0.34, 0.2, 0.22]] as const;

function cloud(f: Figure, clays: Clays, rain: boolean) {
  const lift = rain ? -0.24 : 0;
  if (rain) {
    for (const [u, v] of [[-0.42, 0.34], [-0.06, 0.46], [0.3, 0.33]] as const) {
      f.sausage([[u + 0.05, v, 0.012], [u + 0.015, v + 0.16, 0.052], [u, v + 0.25, 0.075]], clays.rain);
    }
  }
  for (const [u, v, r] of PUFFS) f.ball(u, v + lift, r, clays.light, r * 0.94, 0, 0.85);
}

function rainbow(f: Figure, clays: Clays) {
  const { all } = clays;
  const first = Math.floor(f.rand() * all.length);
  for (let i = 0; i < 5; i++) {
    const color = all.length > 1 ? all[(first + i) % all.length] : [clays.main, clays.second, clays.third][i % 3];
    f.arch(0, 0.36, 0.88 - i * 0.132, 0.074, color);
  }
  for (const side of [-1, 1]) {
    for (const [u, v, r] of [[0.42, 0.44, 0.15], [0.86, 0.46, 0.16], [0.64, 0.38, 0.2]] as const) f.ball(side * u, v, r, clays.light, r * 0.92, 0, 0.85);
  }
}

function sun(f: Figure, clays: Clays) {
  const count = 11;
  const start = f.rand();
  const warm = [clays.sun[0], clays.sun[1] * 0.72, clays.sun[2] * 0.72] as const;
  for (let i = 0; i < count; i++) {
    const a = start + (i / count) * TAU;
    const long = i % 2 === 0 ? 0.92 : 0.78;
    f.sausage([[Math.cos(a) * 0.45, Math.sin(a) * 0.45, 0.085], [Math.cos(a) * long, Math.sin(a) * long, 0.03]], i % 2 === 0 ? clays.sun : warm);
  }
  f.ball(0, 0, 0.5, clays.sun, 0.49, 0, 0.6);
  for (const side of [-1, 1]) {
    f.ball(side * 0.17, -0.07, 0.045, clays.dark);
    f.ball(side * 0.28, 0.09, 0.075, warm, 0.06, 0, 0.6);
  }
  f.mark([[-0.13, 0.1, 0.016], [0, 0.175, 0.022], [0.13, 0.1, 0.016]]);
}

function mushroom(f: Figure, clays: Clays) {
  f.sausage([[0, -0.1, 0.17], [0.02, 0.4, 0.17], [0, 0.72, 0.23]], clays.light);
  f.sausage([[-0.55, 0.02, 0.17], [-0.36, -0.24, 0.27], [0, -0.38, 0.33], [0.36, -0.24, 0.27], [0.55, 0.02, 0.17]], clays.main);
  for (const [u, v, r] of [[-0.34, -0.22, 0.1], [0.05, -0.46, 0.115], [0.4, -0.15, 0.085], [0.06, -0.14, 0.07], [-0.55, 0.04, 0.05]] as const) f.ball(u, v, r, clays.second, r * 0.9, 0, 0.6);
  for (let i = -1; i <= 1; i++) f.mark([[i * 0.075, 0.24, 0.013], [i * 0.09, 0.6, 0.01]]);
  leaf(f, 0.12, 0.82, -0.5, 0.42, clays.leaf);
}

function ladybird(f: Figure, clays: Clays) {
  for (const side of [-1, 1]) {
    for (const u of [-0.36, 0, 0.32]) f.sausage([[u, side * 0.36, 0.05], [u - 0.05, side * 0.7, 0.04]], clays.dark);
    f.sausage([[0.6, side * 0.1, 0.03], [0.88, side * 0.34, 0.026]], clays.dark);
    f.ball(0.89, side * 0.35, 0.05, clays.dark);
  }
  f.ball(0.55, 0, 0.27, clays.dark, 0.3);
  f.ball(-0.08, 0, 0.62, clays.main, 0.53, 0, 0.9);
  f.mark([[-0.68, 0, 0.012], [0.5, 0, 0.024]]);
  for (const [u, v, r] of [[0.18, 0.26, 0.1], [-0.2, 0.3, 0.09], [0.14, -0.27, 0.095], [-0.24, -0.27, 0.1], [-0.48, 0.12, 0.065], [-0.46, -0.14, 0.06]] as const) f.ball(u, v, r, clays.dark, r, 0, 0.6);
  for (const side of [-1, 1]) f.ball(0.67, side * 0.13, 0.06, clays.light);
}

function caterpillar(f: Figure, clays: Clays) {
  const parts = [[-0.9, 0.14, 0.17], [-0.62, 0.02, 0.2], [-0.3, 0.1, 0.215], [0.02, 0.22, 0.22], [0.34, 0.12, 0.225]] as const;
  for (const [u, v, r] of parts) f.sausage([[u, v + r * 0.7, 0.045], [u - 0.02, v + r + 0.09, 0.045]], clays.dark);
  parts.forEach(([u, v, r], i) => f.ball(u, v, r, [clays.main, clays.second, clays.third][i % 3], r));
  f.sausage([[0.6, -0.34, 0.03], [0.5, -0.62, 0.025]], clays.dark);
  f.sausage([[0.74, -0.34, 0.03], [0.86, -0.6, 0.025]], clays.dark);
  f.ball(0.5, -0.64, 0.055, clays.second);
  f.ball(0.87, -0.62, 0.055, clays.second);
  f.ball(0.66, -0.12, 0.29, clays.main, 0.28);
  for (const u of [0.63, 0.83]) {
    f.ball(u, -0.18, 0.06, clays.light);
    f.ball(u + 0.015, -0.17, 0.028, clays.dark);
  }
  f.mark([[0.62, 0, 0.014], [0.73, 0.045, 0.018], [0.84, 0, 0.014]]);
}

function filler(f: Figure, clays: Clays) {
  const kind = Math.floor(f.rand() * 5);
  if (kind === 0) {
    f.ball(0, 0, 0.62, clays.main);
  } else if (kind === 1) {
    leaf(f, -0.7, 0.35, -0.45, 1.5, clays.leaf);
  } else if (kind === 2) {
    f.sausage(spiral(0, 0, 0.62, 0.05, 1.9, 0.2, 0.17, 0), clays.main);
  } else if (kind === 3) {
    for (let i = 0; i < 5; i++) f.ball(Math.cos(i * 1.2566) * 0.5, Math.sin(i * 1.2566) * 0.5, 0.36, clays.main);
    f.ball(0, 0, 0.3, clays.second);
  } else {
    f.sausage([[-0.33, -0.3, 0.42], [0, 0.72, 0.1]], clays.main);
    f.sausage([[0.33, -0.3, 0.42], [0, 0.72, 0.1]], clays.main);
  }
}

// scheme-mode: semantic — bg is the rolled-out board, every piece is one foreground colour or a tint of it
export const plasticineGarden: PatternGenerator = {
  name: 'plasticine-garden',
  displayName: 'Plasticine Garden',
  description:
    'Modelling-clay flowers, snails, clouds, rainbows, suns, mushrooms and bugs, rolled and pressed by hand, with fingerprints, tool marks and soft shadows. Plasticine, claymation, playful, for children.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const pressMarks = getParam(options, paramDefs, 'pressMarks');
    const motifMix = getParam(options, paramDefs, 'motifMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const night = contrastRatio(bg, '#000000') < 4;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const whole = [...new Set(visible.length > 0 ? visible : fgColors)];
    // Near-black clay stays for eyes and spots as long as there are brighter colours.
    const bright = whole.filter((color) => contrastRatio(color, '#000000') >= 1.7);
    const pool = bright.length >= 3 ? bright : whole;
    const byLight = [bg, ...whole].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const few = pool.length < 3;
    const green = nearestHue(pool, 125);
    const pale = lerpColor(night ? byLight[0] : bg, '#ffffff', night ? 0.35 : 0.6);
    const deep = lerpColor(byLight[byLight.length - 1], '#000000', 0.15);
    const place = forkPlaces(rand);

    const pick = (random: Rand): Clays => {
      const first = Math.floor(random() * pool.length);
      const main = pool[first];
      const next = [1, 2, 3].map((k) => pool[(first + k + Math.floor(random() * 2)) % pool.length]);
      const second = few ? lerpColor(main, '#ffffff', 0.48) : contrastingColor(main, [next[0], next[1], pale], 1.35);
      const third = few ? lerpColor(main, '#000000', 0.3) : lerpColor(main, random() < 0.5 ? '#ffffff' : next[2], 0.36);
      const leaves = few ? lerpColor(main, random() < 0.5 ? '#ffffff' : '#000000', 0.16) : green;
      return {
        main: hexToRgb(main),
        second: hexToRgb(second),
        third: hexToRgb(third),
        leaf: hexToRgb(leaves),
        stalk: hexToRgb(lerpColor(leaves, '#000000', 0.14)),
        light: hexToRgb(few ? lerpColor(main, '#ffffff', 0.62) : pale),
        dark: hexToRgb(night ? lerpColor(deep, '#ffffff', 0.12) : deep),
        rain: hexToRgb(few ? lerpColor(main, '#ffffff', 0.3) : nearestHue(pool, 212)),
        sun: hexToRgb(few ? main : nearestHue(pool, 42)),
        all: pool.map((color) => hexToRgb(color)),
      };
    };

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.2 * pieceSize, jitter: 0.08 },
        { radius: 0.105 * pieceSize, jitter: 0.16 },
        { radius: 0.03 * pieceSize, jitter: 0.3, fill: 0.85 },
      ],
    });

    const image = ctx.getImageData(0, 0, width, height);
    const clay = new Clay(image, unit, pressMarks, night ? 0.6 : 0.42);
    const slab = place(0);
    const prints: { x: number; y: number; r: number; a: number }[] = [];
    const step = 0.27 * unit;
    for (let row = -Math.ceil(height / 2 / step); row <= Math.ceil(height / 2 / step); row++) {
      for (let col = -Math.ceil(width / 2 / step); col <= Math.ceil(width / 2 / step); col++) {
        const random = place(1, row, col);
        const [x, y, r, a, on] = [random(), random(), random(), random(), random()];
        if (on < 0.55) prints.push({ x: width / 2 + (col + x) * step, y: height / 2 + (row + y) * step, r: (0.045 + r * 0.02) * unit, a: a * TAU });
      }
    }
    clay.board([slab() * TAU, slab() * TAU, slab() * TAU, slab() * TAU], prints);

    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const clays = pick(random);
      const [what, side, tilt, extra] = [random(), random() < 0.5 ? -1 : 1, random() - 0.5, random()];
      if (tier === 2) {
        filler(new Figure(clay, x, y, r, rotation, side, random), clays);
        continue;
      }
      const upright = new Figure(clay, x, y, r, tilt * 0.45, side, random);
      const others = 0.08 + motifMix * 0.72;
      if (what >= others) {
        if (extra < 0.2) tulip(upright, clays);
        else flower(upright, clays, tier === 0 || extra < 0.6);
        continue;
      }
      const kind = Math.floor((what / others) * (tier === 0 ? 8 : 7));
      if (tier === 0) {
        if (kind < 2) snail(upright, clays);
        else if (kind < 4) rainbow(upright, clays);
        else if (kind === 4) cloud(upright, clays, extra < 0.6);
        else if (kind === 5) sun(upright, clays);
        else if (kind === 6) mushroom(upright, clays);
        else caterpillar(upright, clays);
      } else if (kind < 2) {
        cloud(upright, clays, extra < 0.5);
      } else if (kind === 2) {
        ladybird(new Figure(clay, x, y, r, rotation, side, random), clays);
      } else if (kind === 3) {
        mushroom(upright, clays);
      } else if (kind === 4) {
        caterpillar(upright, clays);
      } else if (kind === 5) {
        snail(upright, clays);
      } else {
        sun(upright, clays);
      }
    }
    ctx.putImageData(image, 0, 0);
  },
};
