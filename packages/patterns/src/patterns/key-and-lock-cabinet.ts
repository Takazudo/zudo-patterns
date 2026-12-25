import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'keySize', label: 'Key Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'mechanisms', label: 'Open Mechanisms', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const spoke = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws shapes in local units and knows how large a pixel is there, so no line gets thinner than that. */
class Pen {
  readonly ctx: Ctx;
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.7);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  tube(points: readonly Pt[], color: string, wide: number, edge = this.edge) {
    this.line(points, edge, wide + this.rim * 2);
    this.line(points, color, wide);
  }
  oval(x: number, y: number, rx: number, ry: number, turn: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(rx, this.fine * 0.5), Math.max(ry, this.fine * 0.5), turn, 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.oval(x, y, r, r, 0, color, edge);
  }
  ring(x: number, y: number, r: number, color: string, wide: number, from = 0, to = TAU) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

const starOf = (n: number, inner: number, r: number, turn = -Math.PI / 2): Pt[] =>
  Array.from({ length: n * 2 }, (_, i): Pt => [...spoke(turn + (i / (n * 2)) * TAU, i % 2 ? r * inner : r), 1]);

interface Tones {
  night: boolean;
  pale: string;
  ink: string;
  /** Colours with a hue of their own, or tints when the palette has a single one. */
  strong: string[];
  /** The palette colour nearest to a hue. `tint` is used instead when there is only one colour. */
  hue: (degrees: number, tint: number, without?: readonly string[]) => string;
}

function readTones(bg: string, fgColors: readonly string[]): Tones {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
  let [pale, ink] = [tones[0], tones[tones.length - 1]];
  if (contrastRatio(pale, ink) < 4) {
    if (night) pale = lerpColor(pale, '#ffffff', 0.8);
    else ink = lerpColor(ink, '#000000', 0.8);
  }
  const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
  const single = middle.length < 2;
  const base = lerpColor(middle[0] ?? ink, ink, 0.3);
  return {
    night,
    pale,
    ink,
    strong: single ? [0, 0.42, 0.66, 0.2, 0.54].map((t) => lerpColor(base, pale, t)) : middle,
    hue: (degrees, tint, without = []) => {
      if (single) return lerpColor(base, pale, tint);
      return nearestHue(without.reduce<string[]>((list, color) => withoutColor(list, color), middle), degrees);
    },
  };
}

/** One metal: its shade, its body, its shine and the line that is cut into it. */
interface Metal {
  dark: string;
  base: string;
  light: string;
  cut: string;
}
interface Look {
  ink: string;
  white: string;
  shade: string;
  iron: Metal;
  brass: Metal;
  copper: Metal;
  steel: Metal;
  enamel: Metal[];
  wood: string;
  ornament: number;
  /** The lock is unlocked: its shackle has sprung up. */
  open?: boolean;
}

const mirrored = (points: readonly Pt[]): Pt[] => [...points, ...[...points].reverse().filter(([x]) => Math.abs(x) > 1e-6).map(([x, y, s]): Pt => [-x, y, s])];

/** A pen for metal: every shape gets a dark rim, a lit edge at the upper left and a shaded one at the lower right. */
class Smith {
  readonly p: Pen;
  readonly m: Metal;
  /** Only the outline, for the shadow on the cloth. */
  readonly flat?: string;
  constructor(p: Pen, m: Metal, flat?: string) {
    this.p = p;
    this.m = m;
    this.flat = flat;
  }
  plate(points: readonly Pt[], metal = this.m) {
    if (this.flat) return this.p.fill(points, this.flat);
    this.p.form(points, metal.base);
    const d = 0.022;
    this.p.clip(points, () => {
      const shifted = (k: number) => points.map(([x, y, s]): Pt => [x + k, y + k, s]);
      this.p.line(shifted(-d * 0.6), metal.dark, d * 2.2, true);
      this.p.line(shifted(d * 0.8), metal.light, d * 1.5, true);
    });
  }
  /** A bent bar of round metal. */
  bar(points: readonly Pt[], wide: number, metal = this.m) {
    if (this.flat) return this.p.line(points, this.flat, wide);
    this.p.tube(points, metal.dark, wide);
    this.p.line(points.map(([x, y, s]): Pt => [x - wide * 0.07, y - wide * 0.07, s]), metal.base, wide * 0.74);
    this.p.line(points.map(([x, y, s]): Pt => [x - wide * 0.17, y - wide * 0.17, s]), metal.light, wide * 0.2);
  }
  ring(x: number, y: number, r: number, wide: number, metal = this.m) {
    if (this.flat) return this.p.ring(x, y, r, this.flat, wide);
    this.p.ring(x, y, r, this.p.edge, wide + this.p.rim * 2);
    this.p.ring(x, y, r, metal.base, wide);
    this.p.ring(x, y, r + wide * 0.18, metal.light, wide * 0.26, Math.PI * 0.95, Math.PI * 1.6);
    this.p.ring(x, y, r + wide * 0.2, metal.dark, wide * 0.3, -0.1, Math.PI * 0.62);
  }
  ball(x: number, y: number, r: number, metal = this.m) {
    if (this.flat) return this.p.disc(x, y, r, this.flat);
    this.p.disc(x, y, r, metal.dark, this.p.edge);
    this.p.disc(x - r * 0.1, y - r * 0.1, r * 0.8, metal.base);
    this.p.disc(x - r * 0.32, y - r * 0.34, r * 0.28, metal.light);
  }
  /** Lines cut into the metal. */
  cut(points: readonly Pt[], wide = 0.02, closed = false) {
    if (!this.flat) this.p.line(points, this.m.cut, wide, closed);
  }
  hole(points: readonly Pt[], ground: string) {
    if (!this.flat) this.p.form(points, ground);
  }
  /** The same metal in a moved frame. */
  moved(x: number, y: number, draw: (s: Smith) => void) {
    this.p.in(x, y, 1, 1, 0, (q) => draw(new Smith(q, this.m, this.flat)));
  }
}

const circle = (x: number, y: number, rx: number, ry = rx, n = 14): Pt[] => Array.from({ length: n }, (_, i): Pt => [x + Math.cos((i / n) * TAU) * rx, y + Math.sin((i / n) * TAU) * ry]);
const drop = (x: number, y: number, a: number, long: number, wide: number): Pt[] => {
  const put = (d: number, side: number, sharp?: 1): Pt => [x + Math.cos(a) * d - Math.sin(a) * side, y + Math.sin(a) * d + Math.cos(a) * side, sharp];
  return [put(0, 0, 1), put(long * 0.55, wide / 2), put(long * 0.92, wide * 0.34), put(long, 0), put(long * 0.92, -wide * 0.34), put(long * 0.55, -wide / 2)];
};

// ── Key heads: they stand on 0,0 and reach up to about -0.9 ──

type Head = (s: Smith, look: Look, gem: string) => void;
const HEADS: Head[] = [
  // Trefoil
  (s) => {
    s.ring(0, -0.6, 0.17, 0.09);
    s.ring(-0.24, -0.27, 0.17, 0.09);
    s.ring(0.24, -0.27, 0.17, 0.09);
    s.ball(0, -0.36, 0.07);
  },
  // Quatrefoil in a ring
  (s) => {
    s.ring(0, -0.44, 0.36, 0.08);
    for (let i = 0; i < 4; i++) s.ring(...at(0, -0.44, (i / 4) * TAU, 0.16), 0.11, 0.055);
    s.ball(0, -0.44, 0.055);
  },
  // Heart
  (s) => {
    s.bar([[0, -0.03, 1], [0.32, -0.34], [0.35, -0.62], [0.18, -0.76], [0, -0.56, 1], [-0.18, -0.76], [-0.35, -0.62], [-0.32, -0.34], [0, -0.03, 1]], 0.1);
    s.bar([[-0.12, -0.44], [-0.04, -0.36], [0, -0.2], [0.04, -0.36], [0.12, -0.44]], 0.05);
  },
  // Crown
  (s, _l, gem) => {
    s.plate([[-0.3, -0.16, 1], [-0.42, -0.62, 1], [-0.2, -0.42, 1], [0, -0.8, 1], [0.2, -0.42, 1], [0.42, -0.62, 1], [0.3, -0.16, 1]]);
    for (const [x, y] of [[-0.42, -0.65], [0, -0.83], [0.42, -0.65]]) s.ball(x, y, 0.065);
    s.bar([[-0.33, -0.13], [0.33, -0.13]], 0.09);
    if (!s.flat) for (const x of [-0.17, 0, 0.17]) s.p.disc(x, -0.31, 0.045, gem, s.p.edge);
  },
  // Lily
  (s) => {
    s.plate(mirrored([[0, -0.9, 1], [0.13, -0.62], [0.07, -0.28], [0, -0.24]]));
    for (const k of [-1, 1]) s.bar([[k * 0.05, -0.28], [k * 0.14, -0.56], [k * 0.34, -0.62], [k * 0.42, -0.44], [k * 0.3, -0.34]], 0.085);
    s.bar([[-0.17, -0.26], [0.17, -0.26]], 0.075);
    for (const k of [-1, 1]) s.bar([[k * 0.04, -0.2], [k * 0.16, -0.08]], 0.06);
  },
  // Butterfly
  (s, _l, gem) => {
    for (const k of [-1, 1]) {
      s.plate([[k * 0.03, -0.38, 1], [k * 0.22, -0.78], [k * 0.48, -0.76], [k * 0.44, -0.44], [k * 0.14, -0.36]]);
      s.plate([[k * 0.03, -0.36, 1], [k * 0.3, -0.36], [k * 0.36, -0.14], [k * 0.18, -0.06], [k * 0.05, -0.2]]);
      if (!s.flat) {
        s.p.oval(k * 0.32, -0.62, 0.075, 0.1, k * 0.5, gem, s.p.edge);
        s.p.disc(k * 0.22, -0.2, 0.05, gem, s.p.edge);
      }
      s.bar([[k * 0.02, -0.6], [k * 0.1, -0.86]], 0.025);
    }
    s.bar([[0, -0.1], [0, -0.62]], 0.075);
  },
  // Fish pair
  (s) => {
    for (const k of [-1, 1]) {
      s.bar([[k * 0.04, -0.06], [k * 0.3, -0.2], [k * 0.36, -0.48], [k * 0.14, -0.72]], 0.115);
      s.plate([[k * 0.17, -0.67, 1], [k * 0.16, -0.9, 1], [k * 0.03, -0.8], [k * -0.02, -0.72, 1]]);
      if (!s.flat) s.p.disc(k * 0.18, -0.135, 0.022, s.m.cut);
    }
    s.ball(0, -0.42, 0.09);
  },
  // Sun
  (s, _l, gem) => {
    for (let i = 0; i < 12; i++) s.plate(drop(...at(0, -0.46, (i / 12) * TAU, 0.18), (i / 12) * TAU, i % 2 ? 0.2 : 0.28, 0.1));
    s.ring(0, -0.46, 0.17, 0.075);
    if (!s.flat) s.p.disc(0, -0.46, 0.12, gem);
  },
  // Moon and star
  (s) => {
    s.plate([[0.18, -0.84, 1], [-0.2, -0.78], [-0.4, -0.46], [-0.24, -0.14], [0.02, -0.04], [0.3, -0.16, 1], [0.0, -0.24], [-0.14, -0.46], [-0.04, -0.7]]);
    s.plate(starOf(5, 0.45, 0.19).map(([x, y, c]): Pt => [x + 0.16, y - 0.5, c]));
  },
  // Star in a ring
  (s) => {
    s.ring(0, -0.45, 0.34, 0.075);
    s.plate(starOf(5, 0.42, 0.31).map(([x, y, c]): Pt => [x, y - 0.45, c]));
  },
  // Church window
  (s, _l, gem) => {
    if (!s.flat) for (let i = 0; i < 6; i++) s.p.fill(drop(0, -0.46, ((i + 0.5) / 6) * TAU, 0.32, 0.2), i % 2 ? gem : lerpColor(gem, s.m.light, 0.4));
    for (let i = 0; i < 6; i++) s.bar([[0, -0.46], at(0, -0.46, (i / 6) * TAU, 0.34)], 0.04);
    s.ring(0, -0.46, 0.34, 0.085);
    s.ball(0, -0.46, 0.075);
  },
  // Snake that bites its tail
  (s) => {
    s.bar(Array.from({ length: 12 }, (_, i): Pt => at(0, -0.44, -1.1 + (i / 11) * 5.6, 0.33)), 0.095);
    s.plate([[0.09, -0.8], [0.26, -0.86], [0.36, -0.72], [0.24, -0.63], [0.1, -0.68]]);
    if (!s.flat) for (let i = 1; i < 11; i++) s.p.disc(...at(0, -0.44, -1.1 + (i / 11) * 5.6, 0.33), 0.022, s.m.cut);
    if (!s.flat) s.p.disc(0.24, -0.77, 0.024, s.m.cut);
  },
  // Knot
  (s) => {
    s.bar([[0, -0.04], [0.34, -0.3], [0.1, -0.62], [-0.22, -0.5], [-0.1, -0.22], [0.14, -0.34], [0.32, -0.62], [0, -0.84], [-0.32, -0.62], [-0.14, -0.34], [0.1, -0.22], [0.22, -0.5], [-0.1, -0.62], [-0.34, -0.3], [0, -0.04]], 0.065);
  },
  // Clover
  (s) => {
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + Math.PI / 4;
      s.plate(heartAt(0, -0.45, a, 0.36));
      s.cut([at(0, -0.45, a, 0.08), at(0, -0.45, a, 0.24)], 0.018);
    }
    s.ball(0, -0.45, 0.06);
  },
  // Shell
  (s) => {
    s.plate([[-0.1, -0.08, 1], [-0.4, -0.42], [-0.32, -0.72], [0, -0.86], [0.32, -0.72], [0.4, -0.42], [0.1, -0.08, 1]]);
    for (const k of [-0.7, -0.35, 0, 0.35, 0.7]) s.cut([[k * 0.1, -0.12], [k * 0.36, -0.44], [k * 0.42, -0.74 + Math.abs(k) * 0.1]], 0.026);
  },
  // Two birds at a drink
  (s, _l, gem) => {
    for (const k of [-1, 1]) {
      s.plate([[k * 0.48, -0.1, 1], [k * 0.34, -0.36], [k * 0.3, -0.58], [k * 0.22, -0.7], [k * 0.1, -0.66, 1], [k * 0.16, -0.54], [k * 0.1, -0.3], [k * 0.2, -0.14]]);
      if (!s.flat) s.p.disc(k * 0.215, -0.62, 0.022, s.m.cut);
      s.cut([[k * 0.38, -0.22], [k * 0.26, -0.26], [k * 0.24, -0.42]], 0.022);
    }
    s.ball(0, -0.76, 0.075);
    if (!s.flat) s.p.disc(0, -0.76, 0.045, gem);
    s.bar([[-0.34, -0.09], [0.34, -0.09]], 0.07);
  },
  // Leaf
  (s) => {
    s.plate([[0, -0.03, 1], [0.32, -0.26], [0.34, -0.56], [0, -0.92, 1], [-0.34, -0.56], [-0.32, -0.26]]);
    s.cut([[0, -0.1], [0, -0.78]], 0.026);
    for (const k of [-1, 1]) for (const y of [-0.24, -0.4, -0.56]) s.cut([[0, y], [k * 0.21, y - 0.13]], 0.02);
  },
  // Spirals
  (s) => {
    for (const k of [-1, 1]) s.bar([[0, -0.04], [k * 0.12, -0.34], [k * 0.38, -0.3], [k * 0.42, -0.56], [k * 0.22, -0.66], [k * 0.16, -0.5], [k * 0.27, -0.47]], 0.07);
    s.plate(drop(0, -0.36, -Math.PI / 2, 0.5, 0.2));
  },
  // Spider web
  (s) => {
    for (let i = 0; i < 8; i++) s.bar([at(0, -0.46, (i / 8) * TAU, 0.05), at(0, -0.46, (i / 8) * TAU, 0.36)], 0.03);
    for (const r of [0.15, 0.25]) if (!s.flat) s.p.line(Array.from({ length: 16 }, (_, i): Pt => at(0, -0.46, (i / 16) * TAU, i % 2 ? r * 0.84 : r)), s.m.light, 0.022, true);
    s.ring(0, -0.46, 0.37, 0.065);
  },
  // Cat
  (s, _l, gem) => {
    s.plate([[-0.36, -0.84, 1], [-0.14, -0.66], [0.14, -0.66], [0.36, -0.84, 1], [0.38, -0.36], [0.2, -0.1], [-0.2, -0.1], [-0.38, -0.36]]);
    if (!s.flat) for (const k of [-1, 1]) s.p.oval(k * 0.16, -0.42, 0.065, 0.08, 0, gem, s.p.edge);
    s.cut([[-0.08, -0.24], [0, -0.2], [0.08, -0.24]], 0.026);
    for (const k of [-1, 1]) s.cut([[k * 0.16, -0.25], [k * 0.36, -0.28]], 0.016);
  },
  // Flower
  (s, _l, gem) => {
    for (let i = 0; i < 8; i++) s.plate(drop(0, -0.46, (i / 8) * TAU + 0.2, 0.4, 0.24));
    s.ball(0, -0.46, 0.12);
    if (!s.flat) s.p.disc(0, -0.46, 0.075, gem, s.p.edge);
  },
  // Lattice in an oval
  (s) => {
    for (const k of [-0.16, 0, 0.16]) {
      s.bar([[k - 0.14, -0.22], [k + 0.14, -0.7]], 0.03);
      s.bar([[k + 0.14, -0.22], [k - 0.14, -0.7]], 0.03);
    }
    if (s.flat) s.p.line(circle(0, -0.46, 0.27, 0.4), s.flat, 0.09, true);
    else {
      s.p.line(circle(0, -0.46, 0.27, 0.4), s.p.edge, 0.09 + s.p.rim * 2, true);
      s.p.line(circle(0, -0.46, 0.27, 0.4), s.m.base, 0.09, true);
      s.p.line(circle(-0.012, -0.472, 0.28, 0.41), s.m.light, 0.022, true);
    }
  },
  // Owl
  (s, _l, gem) => {
    s.plate([[-0.28, -0.84, 1], [0, -0.74], [0.28, -0.84, 1], [0.33, -0.42], [0.2, -0.06], [-0.2, -0.06], [-0.33, -0.42]]);
    if (!s.flat) for (const k of [-1, 1]) {
      s.p.disc(k * 0.13, -0.56, 0.115, s.m.light, s.p.edge);
      s.p.disc(k * 0.13, -0.56, 0.065, gem);
    }
    s.cut([[0, -0.5], [0, -0.4]], 0.05);
    for (const [x, y] of [[-0.1, -0.26], [0.1, -0.26], [0, -0.16]]) s.cut([[x - 0.06, y - 0.03], [x, y + 0.02], [x + 0.06, y - 0.03]], 0.022);
  },
  // Plain old ring
  (s) => {
    s.ring(0, -0.36, 0.25, 0.115);
    s.ball(0, -0.04, 0.09);
  },
];
function at(x: number, y: number, a: number, r: number): [number, number] {
  return [x + Math.cos(a) * r, y + Math.sin(a) * r];
}
function heartAt(x: number, y: number, a: number, size: number): Pt[] {
  const put = (d: number, side: number, sharp?: 1): Pt => [x + (Math.cos(a) * d - Math.sin(a) * side) * size, y + (Math.sin(a) * d + Math.cos(a) * side) * size, sharp];
  return [put(0, 0, 1), put(0.5, 0.42), put(0.95, 0.36), put(1, 0.12), put(0.86, 0, 1), put(1, -0.12), put(0.95, -0.36), put(0.5, -0.42)];
}

/** Bits: combs, steps and crosses, cut to fit one lock only. They stand to the right of the shaft, from 0 up. */
function drawBit(s: Smith, r: readonly number[], ground: string) {
  const kind = Math.floor(r[0] * 5);
  const slot = (x0: number, y0: number, x1: number, y1: number) => s.hole(box(x0, y0, x1, y1), ground);
  const cross = (x: number, y: number) => {
    slot(x - 0.018, y - 0.07, x + 0.018, y + 0.07);
    slot(x - 0.06, y - 0.018, x + 0.06, y + 0.018);
  };
  if (kind === 0) {
    // A comb with four teeth
    s.plate(box(0, -0.42, 0.2, 0));
    for (const [y, long] of [[-0.42, 0.16], [-0.31, 0.09], [-0.2, 0.18], [-0.09, 0.12]]) s.plate(box(0.17, y, 0.2 + long, y + 0.075));
  } else if (kind === 1) {
    s.plate(box(0, -0.46, 0.36, 0));
    cross(0.19, -0.33);
    cross(0.19, -0.13);
  } else if (kind === 2) {
    // Stairs
    s.plate([[0, 0.02, 1], [0.12, 0.02, 1], [0.12, -0.08, 1], [0.22, -0.08, 1], [0.22, -0.18, 1], [0.32, -0.18, 1], [0.32, -0.28, 1], [0.42, -0.28, 1], [0.42, -0.42, 1], [0, -0.42, 1]]);
    s.plate(circle(0.31, -0.35, 0.03));
  } else if (kind === 3) {
    // Two flags of unlike size with rounded ends
    s.plate([[0, -0.44, 1], [0.3, -0.44], [0.4, -0.35], [0.3, -0.26], [0, -0.26, 1]]);
    s.plate([[0, -0.17, 1], [0.18, -0.17], [0.27, -0.09], [0.18, -0.01], [0, -0.01, 1]]);
    for (const y of [-0.35, -0.09]) s.hole(circle(0.15, y, 0.04), ground);
  } else {
    // Bits on both sides
    s.plate([[-0.24, -0.34, 1], [0.3, -0.34, 1], [0.3, -0.22, 1], [0.2, -0.22, 1], [0.2, -0.12, 1], [0.34, -0.12, 1], [0.34, 0, 1], [-0.16, 0, 1], [-0.16, -0.16, 1], [-0.24, -0.16, 1]]);
    cross(0.02, -0.17);
  }
}

/** A key that hangs head up from 0,0; `long` is its length below the head. */
function drawKeyShape(s: Smith, look: Look, head: number, long: number, r: readonly number[], gem: string, ground: string) {
  s.bar([[0, 0], [0, long]], 0.115);
  s.moved(0.02, long - 0.05, (q) => drawBit(q, r, ground));
  s.ball(0, long, 0.075);
  // Turned collars below the head
  for (const [y, wide, thick] of [[0.05, 0.3, 0.075], [0.15, 0.22, 0.05], ...(look.ornament > 0.45 ? [[0.23, 0.17, 0.035]] : []), ...(look.ornament > 0.65 ? [[long * 0.56, 0.19, 0.04]] : [])]) s.bar([[-wide / 2, y], [wide / 2, y]], thick);
  HEADS[head](s, look, gem);
}

// ── Locks: they stand around 0,0 with a radius of about 1 ──

const KEYHOLE: Pt[] = [[-0.06, 0.02], [-0.13, -0.09], [-0.08, -0.22], [0.08, -0.22], [0.13, -0.09], [0.06, 0.02], [0.12, 0.26, 1], [-0.12, 0.26, 1]];
type LockShape = (s: Smith, look: Look, gem: string, other: Metal) => void;

function drawKeyhole(s: Smith, x: number, y: number, size: number, look: Look, plate?: Metal) {
  if (s.flat) return;
  s.p.in(x, y, size, size, 0, (q) => {
    if (plate) {
      new Smith(q, plate).plate(circle(0, 0, 0.3, 0.42));
      for (const v of [-0.34, 0.34]) q.disc(0, v, 0.035, plate.dark);
    }
    q.fill(KEYHOLE, look.ink);
    q.line([[0.08, -0.2], [0.125, -0.09], [0.07, 0.02], [0.115, 0.24]], withAlpha(look.white, 0.4), 0.025);
  });
}
function shackle(s: Smith, look: Look, wide: number, top: number, foot: number, metal?: Metal) {
  const up = look.open ? 0.24 : 0;
  s.bar([[-wide, foot, 1], [-wide, top + wide - up], [-wide * 0.68, top + wide * 0.28 - up], [0, top - up], [wide * 0.68, top + wide * 0.28 - up], [wide, top + wide - up], [wide, Math.min(foot, -0.38) - up * 1.1, 1]], 0.15, metal);
}

const LOCKS: LockShape[] = [
  // Heart
  (s, look, gem, other) => {
    shackle(s, look, 0.42, -1.05, -0.3, look.steel);
    s.plate([[0, 0.95, 1], [-0.62, 0.42], [-0.86, -0.08], [-0.66, -0.46], [-0.28, -0.48], [0, -0.28, 1], [0.28, -0.48], [0.66, -0.46], [0.86, -0.08], [0.62, 0.42]]);
    if (look.ornament > 0.4) {
      s.cut([[0, 0.76], [-0.5, 0.34], [-0.7, -0.06], [-0.56, -0.32], [-0.28, -0.34], [0, -0.14], [0.28, -0.34], [0.56, -0.32], [0.7, -0.06], [0.5, 0.34], [0, 0.76]], 0.025);
      for (const k of [-1, 1]) s.cut([[k * 0.22, 0.34], [k * 0.44, 0.2], [k * 0.52, -0.04], [k * 0.36, -0.12], [k * 0.34, 0.02]], 0.03);
      if (!s.flat) for (const k of [-1, 1]) s.p.disc(k * 0.44, -0.2, 0.05, gem, s.p.edge);
    }
    drawKeyhole(s, 0, 0.14, 0.72, look, other);
  },
  // Fish
  (s, look, gem) => {
    s.bar([[-0.42, 0.0], [-0.44, -0.5], [-0.1, -0.86], [0.34, -0.7], [0.5, -0.24]], 0.13, look.steel);
    s.plate([[-0.5, 0.12, 1], [-0.98, -0.34, 1], [-0.9, 0.14], [-1.0, 0.62, 1], [-0.5, 0.26, 1]]);
    s.plate([[-0.62, 0.18], [-0.24, -0.22], [0.3, -0.34], [0.78, -0.12], [1.02, 0.18, 1], [0.78, 0.5], [0.3, 0.7], [-0.24, 0.56]]);
    s.plate([[-0.06, 0.62, 1], [0.12, 0.94], [0.34, 0.86, 1], [0.34, 0.66, 1]]);
    if (look.ornament > 0.35) for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) s.cut([[-0.46 + i * 0.17 + (j & 1) * 0.08, -0.04 + j * 0.2], [-0.34 + i * 0.17 + (j & 1) * 0.08, 0.06 + j * 0.2], [-0.46 + i * 0.17 + (j & 1) * 0.08, 0.16 + j * 0.2]], 0.024);
    s.cut([[0.52, -0.2], [0.44, 0.16], [0.52, 0.54]], 0.035);
    if (!s.flat) {
      s.p.disc(0.72, 0.06, 0.09, look.white, s.p.edge);
      s.p.disc(0.735, 0.065, 0.045, gem);
    }
    s.cut([[0.98, 0.24], [0.84, 0.3]], 0.03);
    drawKeyhole(s, 0.2, 0.17, 0.56, look);
  },
  // Round with rays
  (s, look, _gem, other) => {
    shackle(s, look, 0.44, -1.06, -0.2);
    s.plate(circle(0, 0.2, 0.76));
    if (!s.flat) {
      s.ring(0, 0.2, 0.63, 0.06, other);
      const n = look.ornament > 0.5 ? 16 : 8;
      for (let i = 0; i < n; i++) s.cut([at(0, 0.2, (i / n) * TAU, 0.36), at(0, 0.2, (i / n) * TAU, 0.55)], 0.032);
    }
    drawKeyhole(s, 0, 0.2, 0.72, look, look.steel);
  },
  // Shield
  (s, look, gem, other) => {
    shackle(s, look, 0.4, -1.08, -0.4);
    s.plate([[-0.7, -0.46, 1], [0, -0.56, 1], [0.7, -0.46, 1], [0.66, 0.24], [0.4, 0.7], [0, 0.98, 1], [-0.4, 0.7], [-0.66, 0.24]]);
    if (!s.flat) {
      s.plate([[-0.56, -0.34, 1], [0, -0.42, 1], [0, 0.8, 1], [-0.34, 0.6], [-0.53, 0.2]], other);
      if (look.ornament > 0.4) for (const [x, y] of [[0.3, -0.12], [-0.28, 0.42]]) s.p.fill(starOf(5, 0.45, 0.15).map(([a, b, c]): Pt => [x + a, y + b, c]), x > 0 ? gem : look.white);
      for (const [x, y] of [[-0.6, -0.38], [0.6, -0.38], [0, 0.86]]) s.ball(x, y, 0.045);
    }
    drawKeyhole(s, 0, 0.1, 0.66, look, look.brass);
  },
  // Lion
  (s, look, gem) => {
    s.ring(0, 0.46, 0.44, 0.13, look.steel);
    for (let i = 0; i < 14; i++) s.plate(drop(...at(0, -0.08, (i / 14) * TAU, 0.42), (i / 14) * TAU, i % 2 ? 0.36 : 0.44, 0.25));
    s.plate([[-0.42, -0.46], [0, -0.56], [0.42, -0.46], [0.5, -0.02], [0.3, 0.38], [0, 0.48], [-0.3, 0.38], [-0.5, -0.02]]);
    if (!s.flat) for (const k of [-1, 1]) {
      s.p.oval(k * 0.2, -0.18, 0.085, 0.065, k * 0.2, look.white, s.p.edge);
      s.p.disc(k * 0.19, -0.18, 0.04, gem);
    }
    for (const k of [-1, 1]) s.cut([[k * 0.36, -0.32], [k * 0.2, -0.33], [k * 0.08, -0.24], [k * 0.08, 0.02]], 0.035);
    if (!s.flat) s.p.fill([[-0.12, 0.02, 1], [0.12, 0.02, 1], [0, 0.15, 1]], s.m.cut);
    s.cut([[-0.24, 0.2], [-0.1, 0.27], [0, 0.17], [0.1, 0.27], [0.24, 0.2]], 0.035);
  },
  // Barrel with rings
  (s, look, _gem, other) => {
    s.bar([[-0.66, -0.1, 1], [-0.66, -0.66], [0, -0.8], [0.66, -0.66], [0.66, -0.1, 1]], 0.14, look.steel);
    s.plate([[-0.86, -0.12, 1], [0.86, -0.12, 1], [0.94, 0.2], [0.86, 0.52, 1], [-0.86, 0.52, 1], [-0.94, 0.2]]);
    for (const x of [-0.72, -0.44, 0.44, 0.72]) s.bar([[x, -0.15, 1], [x, 0.55, 1]], 0.1, other);
    if (!s.flat) s.p.fill(box(-0.36, -0.05, 0.36, 0.03), withAlpha(s.m.light, 0.6));
    drawKeyhole(s, 0, 0.22, 0.66, look);
  },
  // Star
  (s, look, gem) => {
    shackle(s, look, 0.34, -1.02, -0.36, look.steel);
    s.plate(starOf(8, 0.72, 0.84, 0).map(([x, y, c]): Pt => [x, y + 0.2, c]));
    if (!s.flat) for (let i = 0; i < 8; i++) s.p.disc(...at(0, 0.2, ((i + 0.5) / 8) * TAU, 0.46), look.ornament > 0.4 ? 0.055 : 0.03, i % 2 ? gem : s.m.light, s.p.edge);
    drawKeyhole(s, 0, 0.2, 0.66, look);
  },
  // Book
  (s, look, _gem, other) => {
    s.bar([[-0.3, -0.5], [-0.3, -0.86], [0.3, -0.86], [0.3, -0.5]], 0.13, look.steel);
    s.plate([[-0.62, -0.56, 1], [0.62, -0.56, 1], [0.62, 0.84, 1], [-0.62, 0.84, 1]], other);
    if (!s.flat) {
      s.p.fill(box(0.5, -0.5, 0.6, 0.78), look.white);
      for (const x of [0.53, 0.565]) s.p.line([[x, -0.48], [x, 0.76]], lerpColor(look.white, look.ink, 0.4), 0.01);
    }
    for (const y of [-0.3, 0.58]) s.plate(box(-0.64, y - 0.08, 0.64, y + 0.08));
    for (const [x, y] of [[-0.48, -0.3], [0.38, -0.3], [-0.48, 0.58], [0.38, 0.58]]) s.ball(x, y, 0.04);
    s.plate(circle(-0.04, 0.14, 0.27, 0.27));
    drawKeyhole(s, -0.04, 0.14, 0.62, look);
  },
  // Owl
  (s, look, gem, other) => {
    shackle(s, look, 0.36, -1.12, -0.5, look.steel);
    s.plate([[-0.58, -0.74, 1], [0, -0.52], [0.58, -0.74, 1], [0.72, 0.1], [0.5, 0.74], [0, 0.94], [-0.5, 0.74], [-0.72, 0.1]]);
    if (!s.flat) for (const k of [-1, 1]) {
      s.ring(k * 0.27, -0.22, 0.19, 0.09, other);
      s.p.disc(k * 0.27, -0.22, 0.14, look.white);
      s.p.disc(k * 0.25, -0.21, 0.075, gem);
    }
    if (look.ornament > 0.4) for (const k of [-1, 1]) for (const y of [0.16, 0.36, 0.56]) s.cut([[k * 0.62, y - 0.12], [k * 0.44, y], [k * 0.3, y - 0.08]], 0.03);
    drawKeyhole(s, 0, 0.36, 0.66, look);
  },
  // Turtle
  (s, look, gem) => {
    shackle(s, look, 0.38, -0.98, -0.2, look.steel);
    for (const k of [-1, 1]) for (const [x, y, a] of [[0.56, -0.12, -0.6], [0.56, 0.52, 0.6]]) s.plate(drop(k * x, y, k > 0 ? a : Math.PI - a, 0.36, 0.26));
    s.plate([[-0.18, 0.7, 1], [-0.22, 0.98], [0, 1.1], [0.22, 0.98], [0.18, 0.7, 1]]);
    s.plate(circle(0, 0.2, 0.72, 0.62));
    if (!s.flat) for (const k of [-1, 1]) s.p.disc(k * 0.1, 0.96, 0.032, s.m.cut);
    for (let i = 0; i < 6; i++) s.cut([at(0, 0.2, (i / 6) * TAU, 0.34), at(0, 0.2, (i / 6) * TAU, 0.62)], 0.03);
    s.cut(Array.from({ length: 6 }, (_, i): Pt => [...at(0, 0.2, (i / 6) * TAU, 0.34), 1]), 0.03, true);
    if (look.ornament > 0.5 && !s.flat) for (let i = 0; i < 6; i++) s.p.disc(...at(0, 0.2, ((i + 0.5) / 6) * TAU, 0.47), 0.05, gem, s.p.edge);
    drawKeyhole(s, 0, 0.19, 0.6, look);
  },
  // Acorn
  (s, look, _gem, other) => {
    shackle(s, look, 0.36, -1.0, -0.3, look.steel);
    s.plate([[-0.56, -0.02, 1], [0.56, -0.02, 1], [0.5, 0.5], [0.2, 0.84], [0, 0.98, 1], [-0.2, 0.84], [-0.5, 0.5]]);
    s.plate([[-0.7, 0.06], [-0.62, -0.3], [-0.2, -0.46], [0.2, -0.46], [0.62, -0.3], [0.7, 0.06], [0, 0.12]], other);
    if (!s.flat && look.ornament > 0.3) for (let i = -3; i <= 3; i++) for (const d of [-1, 1]) s.p.line([[i * 0.19, 0.06], [i * 0.17 + d * 0.14, -0.4]], other.cut, 0.02);
    drawKeyhole(s, 0, 0.44, 0.62, look);
  },
];

/** The great lock without its cover: bolt, levers, springs and the key that turns them. */
function drawOpenLock(p: Pen, look: Look, r: readonly number[], metal: Metal, key: Metal, gem: string) {
  const outline: Pt[] = [[-0.98, -0.7, 1], [-0.86, -0.82, 1], [0.86, -0.82, 1], [0.98, -0.7, 1], [0.98, 0.7, 1], [0.86, 0.82, 1], [-0.86, 0.82, 1], [-0.98, 0.7, 1]];
  p.fill(outline.map(([x, y]): Pt => [x + 0.07, y + 0.1]), look.shade);
  const s = new Smith(p, metal);
  s.plate(outline);
  const inside: Pt[] = [[-0.82, -0.62, 1], [0.82, -0.62, 1], [0.82, 0.62, 1], [-0.82, 0.62, 1]];
  p.form(inside, lerpColor(look.ink, metal.base, 0.24));
  p.clip(inside, () => {
    for (let i = -8; i < 9; i++) p.line([[i * 0.13 - 0.3, 0.66], [i * 0.13 + 0.3, -0.66]], withAlpha(metal.light, 0.09), 0.025);
    p.fill(box(-0.82, -0.62, 0.82, -0.54), withAlpha(look.ink, 0.4));
  });
  const brass = new Smith(p, look.brass);
  const steel = new Smith(p, look.steel);
  const copper = new Smith(p, look.copper);
  // The bolt slides out of the case on the right
  steel.plate(box(-0.5, -0.5, 1.22, -0.22));
  for (const x of [0.96, 1.06, 1.16]) p.line([[x, -0.48], [x, -0.24]], look.steel.cut, 0.018);
  for (const x of [-0.34, -0.12, 0.1]) p.form([[x, -0.25, 1], [x + 0.035, -0.34], [x + 0.12, -0.34], [x + 0.155, -0.25, 1], [x + 0.155, -0.2, 1], [x, -0.2, 1]], lerpColor(look.ink, metal.base, 0.24));
  // Levers that lie on each other
  for (let i = 0; i < 4; i++) {
    const m = [look.copper, look.brass, look.steel, look.brass][i];
    const lift = i * 0.055 + 0.03 * r[i];
    new Smith(p, m).plate([[-0.66, -0.02 + lift], [-0.56, -0.12 + lift], [0.0, -0.13 + lift], [0.34, -0.06 + lift], [0.36, 0.05 + lift], [0.0, 0.03 + lift], [-0.54, 0.08 + lift]]);
  }
  brass.ball(-0.58, 0.06, 0.075);
  // A leaf spring and a coil spring
  steel.bar([[-0.66, -0.5], [-0.72, -0.3], [-0.6, -0.16], [-0.2, -0.15]], 0.035);
  const coil: Pt[] = Array.from({ length: 11 }, (_, i): Pt => [0.42 + i * 0.032, 0.02 + (i % 2 ? 0.1 : -0.1), 1]);
  p.line(coil, look.ink, 0.028 + p.rim * 2);
  p.line(coil, look.steel.light, 0.022);
  brass.bar([[0.4, -0.1, 1], [0.4, 0.14, 1]], 0.05);
  brass.bar([[0.76, -0.1, 1], [0.76, 0.14, 1]], 0.05);
  // Small gears
  for (const [x, y, size, turn] of [[-0.6, 0.38, 0.17, r[4]], [-0.33, 0.44, 0.115, r[5]]]) {
    const n = size > 0.15 ? 11 : 8;
    copper.plate(Array.from({ length: n * 4 }, (_, i): Pt => [...at(x, y, turn + (i / (n * 4)) * TAU, i % 4 < 2 ? size : size * 0.78), 1]));
    p.disc(x, y, size * 0.3, look.ink);
    p.disc(x, y, size * 0.2, look.steel.light);
  }
  for (const [x, y] of [[-0.9, -0.72], [0.9, -0.72], [-0.9, 0.72], [0.9, 0.72]]) {
    steel.ball(x, y, 0.055);
    p.line([[x - 0.03, y + 0.03], [x + 0.03, y - 0.03]], look.steel.cut, 0.018);
  }
  // The key in the works, turned a little
  p.disc(0.12, 0.36, 0.17, look.ink, look.brass.dark);
  p.ring(0.12, 0.36, 0.17, look.brass.base, 0.045);
  p.in(0.12, 0.36, 0.62, 0.62, mix(-0.5, 0.35, r[6]), (q) => {
    const k = new Smith(q, key);
    k.moved(-0.02, -0.02, (b) => drawBit(b, [0.1], look.ink));
    k.bar([[0, -0.3], [0, 0.42]], 0.13);
    q.in(0, 0.42, 1, 1, Math.PI, (h) => {
      const hs = new Smith(h, key);
      for (const [y, wide, thick] of [[0.05, 0.3, 0.075], [0.15, 0.22, 0.05]]) hs.bar([[-wide / 2, y], [wide / 2, y]], thick);
      HEADS[Math.floor(r[7] * HEADS.length)](hs, look, gem);
    });
  });
}

/** An iron-bound chest, shut, with its key in the lock or a hoard that shows below the lid. */
function drawChest(p: Pen, look: Look, r: readonly number[], metal: Metal, gem: string, open: boolean) {
  const wood = look.wood;
  const plank = lerpColor(wood, look.ink, 0.35);
  p.fill([[-0.92, 0.74, 1], [1.02, 0.74, 1], [1.14, 0.86, 1], [-0.84, 0.86, 1]], look.shade);
  const s = new Smith(p, metal);
  const lift = open ? -0.2 : 0;
  if (open) {
    p.form(box(-0.88, -0.22, 0.88, 0.1), look.ink);
    for (let i = 0; i < 15; i++) {
      const x = -0.8 + (i / 14) * 1.6;
      const coin = [look.brass, look.copper, look.brass][i % 3];
      new Smith(p, coin).ball(x, 0.02 - 0.07 * r[i % r.length], 0.085);
    }
    for (const [x, c] of [[-0.42, gem], [0.3, look.enamel[0].base], [0.62, gem]] as const) p.form([[x - 0.09, -0.02, 1], [x - 0.05, -0.1, 1], [x + 0.05, -0.1, 1], [x + 0.09, -0.02, 1], [x, 0.09, 1]], c);
  }
  p.form(box(-0.92, 0.02, 0.92, 0.76), wood);
  for (const y of [0.26, 0.5]) p.line([[-0.92, y], [0.92, y]], plank, 0.022);
  p.form([[-0.94, 0.02 + lift, 1], [-0.94, -0.3 + lift], [-0.8, -0.6 + lift], [-0.5, -0.72 + lift], [0.5, -0.72 + lift], [0.8, -0.6 + lift], [0.94, -0.3 + lift], [0.94, 0.02 + lift, 1]], lerpColor(wood, look.white, 0.1));
  for (const y of [-0.22, -0.46]) p.line([[-0.92, y + lift], [0.92, y + lift]], plank, 0.022);
  for (const x of [-0.7, 0.7]) {
    s.plate(box(x - 0.09, 0.02, x + 0.09, 0.76));
    s.plate([[x - 0.09, 0.02 + lift, 1], [x - 0.09, -0.62 + lift - 0.04 * Math.sign(x), 1], [x + 0.09, -0.62 + lift + 0.04 * Math.sign(x), 1], [x + 0.09, 0.02 + lift, 1]]);
    for (const y of [-0.42, -0.14, 0.18, 0.4, 0.62]) s.ball(x, y + (y < 0 ? lift : 0), 0.035);
  }
  s.plate(box(-0.94, -0.06 + lift, 0.94, 0.05 + lift));
  if (look.ornament > 0.4) for (const k of [-1, 1]) s.bar([[k * 0.08, 0.66], [k * 0.34, 0.66], [k * 0.52, 0.44], [k * 0.44, 0.2], [k * 0.3, 0.26], [k * 0.36, 0.4]], 0.045);
  s.plate([[-0.22, -0.1, 1], [0.22, -0.1, 1], [0.24, 0.24], [0, 0.5, 1], [-0.24, 0.24]], look.brass);
  drawKeyhole(s, 0, 0.14, 0.56, look);
}

// ── Cabinet ──

/** Velvet in a brass frame, with buttons where the ornament is rich. */
function drawVelvet(p: Pen, x0: number, y0: number, x1: number, y1: number, color: string, look: Look, wood: string, arch: boolean) {
  const { ctx } = p;
  const w = x1 - x0;
  const lip = 0.011;
  const shape = (d: number): Pt[] => {
    const [a, b, c, e] = [x0 + d, x1 - d, y0 + d, y1 - d];
    const cut = 0.055;
    return arch ? [[a, c + cut, 1], [a + cut, c + cut * 0.92], [a + cut, c, 1], [b - cut, c, 1], [b - cut, c + cut * 0.92], [b, c + cut, 1], [b, e, 1], [a, e, 1]] : [[a, c, 1], [b, c, 1], [b, e, 1], [a, e, 1]];
  };
  p.form(shape(0.012), look.brass.base);
  p.line(shape(0.014), look.brass.light, 0.0035, true);
  p.form(shape(0.012 + lip), color);
  p.clip(shape(0.012 + lip), () => {
    const sheen = ctx.createLinearGradient(x0, y0, x0 + w * 0.7, y1);
    sheen.addColorStop(0, withAlpha(look.white, 0.17));
    sheen.addColorStop(0.45, withAlpha(look.white, 0));
    sheen.addColorStop(1, withAlpha(look.ink, 0.26));
    ctx.fillStyle = sheen;
    ctx.fillRect(x0, y0, w, y1 - y0);
    if (look.ornament > 0.35) {
      // Quilted lozenges
      const cell = 0.092;
      const line = lerpColor(color, look.ink, 0.22);
      const lit = lerpColor(color, look.white, 0.14);
      for (let k = Math.floor((x0 - y1) / cell); k * cell < x1 - y0; k++) {
        p.line([[y0 + k * cell, y0], [y1 + k * cell, y1]], line, 0.0026);
        p.line([[y0 + k * cell + 0.003, y0], [y1 + k * cell + 0.003, y1]], lit, 0.0015);
      }
      for (let k = Math.floor((x0 + y0) / cell); k * cell < x1 + y1; k++) p.line([[k * cell - y0, y0], [k * cell - y1, y1]], line, 0.0026);
    }
    // The frame throws its shadow on the cloth
    p.fill(box(x0, y0, x1, y0 + 0.042), withAlpha(look.ink, 0.28));
    p.fill(box(x0, y0, x0 + 0.036, y1), withAlpha(look.ink, 0.22));
  });
  p.line(shape(0.012 + lip), lerpColor(wood, look.ink, 0.6), 0.002, true);
}

/** Where the keyhole of each lock is; the ones left out never get a key. */
const KEYHOLES: Record<number, [number, number]> = { 0: [0, 0.14], 2: [0, 0.2], 3: [0, 0.1], 6: [0, 0.2], 7: [-0.04, 0.14], 8: [0, 0.36], 9: [0, 0.19] };
type Cell = readonly [x: number, y: number, w: number, h: number, use: 'keys' | 'lock' | 'great' | 'chest' | 'locks'];
/** Four ways to divide one cupboard of 1.56 by 1.12. */
const PLANS: Cell[][] = [
  [[0, 0, 0.72, 0.5, 'keys'], [0.72, 0, 0.84, 0.62, 'great'], [0, 0.5, 0.36, 0.62, 'lock'], [0.36, 0.5, 0.36, 0.62, 'keys'], [0.72, 0.62, 0.84, 0.5, 'locks']],
  [[0, 0, 0.42, 0.58, 'lock'], [0.42, 0, 0.72, 0.58, 'chest'], [1.14, 0, 0.42, 0.58, 'keys'], [0, 0.58, 0.94, 0.54, 'keys'], [0.94, 0.58, 0.62, 0.54, 'lock']],
  [[0, 0, 0.9, 0.5, 'locks'], [0.9, 0, 0.66, 0.5, 'keys'], [0, 0.5, 0.42, 0.62, 'keys'], [0.42, 0.5, 0.72, 0.62, 'great'], [1.14, 0.5, 0.42, 0.62, 'lock']],
  [[0, 0, 0.62, 0.54, 'keys'], [0.62, 0, 0.42, 0.54, 'lock'], [1.04, 0, 0.52, 1.12, 'keys'], [0, 0.54, 0.66, 0.58, 'chest'], [0.66, 0.54, 0.38, 0.58, 'lock']],
];
const [PLAN_W, PLAN_H] = [1.56, 1.12];

// scheme-mode: semantic — cupboard and velvet from the palette, iron from the darkest colour, brass and copper from the warm ones
export const keyAndLockCabinet: PatternGenerator = {
  name: 'key-and-lock-cabinet',
  displayName: 'Key and Lock Cabinet',
  description:
    'A cabinet of old keys and locks on quilted velvet: iron and brass keys with ornate heads on hooks, padlocks shaped like fish, hearts, owls and lions, treasure chests and a cut-open lock with bolt, levers and springs. Antique, steampunk, secrets.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const keySize = getParam(options, paramDefs, 'keySize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const mechanisms = getParam(options, paramDefs, 'mechanisms');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = (Math.min(width, height) / granularity) * 0.8;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.35);
    const metal = (color: string, shine = 0.62, shade = 0.42): Metal => ({ dark: lerpColor(color, ink, shade), base: color, light: lerpColor(color, white, shine), cut: lerpColor(color, ink, 0.74) });
    const gold = hue(43, 0.6);
    const red = hue(10, 0.3, [gold]);
    const cool = hue(215, 0.1, [gold, red]);
    const look: Look = {
      ink,
      white,
      shade: withAlpha(ink, 0.42),
      iron: metal(lerpColor(lerpColor(ink, cool, 0.2), pale, 0.28), 0.5, 0.5),
      brass: metal(gold),
      copper: metal(lerpColor(lerpColor(red, gold, 0.3), ink, 0.1), 0.55),
      steel: metal(lerpColor(lerpColor(pale, ink, 0.3), cool, 0.1), 0.8, 0.4),
      enamel: strong.map((color) => metal(color, 0.5, 0.36)),
      wood: lerpColor(lerpColor(red, gold, 0.42), ink, 0.42),
      ornament,
    };
    const wood = night ? lerpColor(bg, look.wood, 0.3) : lerpColor(bg, look.wood, 0.3);

    ctx.save();
    ctx.fillStyle = wood;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, bg, night ? 0 : 0.06), 0.0014);
    const [shiftX, shiftY, planRoll, headRoll, lockRoll, clothRoll] = rolls(place(0), 6);
    const lay = { x: (shiftX - 0.5) * 0.7 - PLAN_W / 2, y: (shiftY - 0.5) * 0.5 - PLAN_H / 2 };

    // ── Grain of the cupboard ──
    const grain = lerpColor(wood, ink, 0.1);
    for (let j = Math.floor(-halfY / 0.02) - 1; j * 0.02 < halfY; j++) {
      if (pen.fine > 0.006) break;
      const r = rolls(place(1, j), 3);
      pen.line(Array.from({ length: Math.ceil(halfX * 4) + 3 }, (_, i): Pt => [(i - 1) * 0.5 - Math.ceil(halfX * 2) * 0.5, j * 0.02 + 0.006 * Math.sin((i - 1 - Math.ceil(halfX * 2)) * 0.9 + r[0] * 6)]), grain, 0.0012 + 0.0022 * r[1]);
    }

    const cloths = strong.map((color) => {
      let cloth = lerpColor(color, ink, 0.14);
      for (let i = 0; i < 6 && contrastRatio(cloth, white) < 5; i++) cloth = lerpColor(cloth, ink, 0.16);
      return cloth;
    });
    const shadowed = (x: number, y: number, size: number, turn: number, m: Metal, draw: (s: Smith) => void) => {
      pen.in(x + 0.016, y + 0.02, size, size, turn, (p) => draw(new Smith(p, m, withAlpha(ink, 0.36))));
      pen.in(x, y, size, size, turn, (p) => draw(new Smith(p, m)));
    };
    const hook = (x: number, y: number) => {
      pen.disc(x + 0.004, y - 0.022, 0.014, withAlpha(ink, 0.35));
      pen.disc(x, y - 0.026, 0.013, look.brass.base, ink);
      pen.disc(x - 0.004, y - 0.03, 0.004, look.brass.light);
      pen.line([[x, y - 0.024], [x + 0.001, y + 0.003], [x + 0.013, y + 0.004]], ink, 0.0125);
      pen.line([[x, y - 0.024], [x + 0.001, y + 0.003], [x + 0.013, y + 0.004]], look.brass.light, 0.007);
    };

    /** A lock on its velvet. The unlocked ones hold a key that has turned. */
    const drawLock = (x: number, y: number, size: number, kind: number, m: Metal, gem: string, r: readonly number[]) => {
      const open = r[0] < mechanisms;
      const own = { ...look, open };
      const lean = (r[1] - 0.5) * 0.12;
      shadowed(x, y, size, lean, m, (s) => LOCKS[kind](s, own, gem, pick(look.enamel, r[2])));
      const hole = KEYHOLES[kind];
      if (!open || !hole) return;
      const other = [look.steel, look.brass, look.iron].find((candidate) => candidate !== m && contrastRatio(candidate.base, m.base) > 1.3) ?? look.iron;
      const turn = mix(-0.9, 0.9, r[3]);
      const draw = (s: Smith) => {
        s.bar([[0, 0], [0, 0.72]], 0.13);
        s.p.in(0, 0.72, 1, 1, Math.PI, (q) => {
          const head = new Smith(q, s.m, s.flat);
          head.bar([[-0.15, 0.05], [0.15, 0.05]], 0.075);
          HEADS[Math.floor(r[4] * HEADS.length)](head, look, gem);
        });
      };
      const [kx, ky] = [x + hole[0] * size, y + (hole[1] - 0.06) * size];
      const long = size * 0.62;
      pen.in(kx + 0.02, ky + 0.024, long, long, turn, (p) => draw(new Smith(p, other, withAlpha(ink, 0.34))));
      pen.in(kx, ky, long, long, turn, (p) => draw(new Smith(p, other)));
    };

    for (let row = Math.floor((-halfY - lay.y) / PLAN_H) - 1; lay.y + row * PLAN_H < halfY + 0.1; row++) {
      for (let col = Math.floor((-halfX - lay.x) / PLAN_W) - 1; lay.x + ((row & 1) * 0.5 + col) * PLAN_W < halfX + 0.1; col++) {
        const n = col + row * 2;
        const plan = PLANS[wrapIndex(n + Math.floor(planRoll * 4), 4)];
        const flip = place(2, col, row)() < 0.5;
        const [px, py] = [lay.x + ((row & 1) * 0.5 + col) * PLAN_W, lay.y + row * PLAN_H];
        plan.forEach(([cx, cy, w, h, use], index) => {
          const x0 = px + (flip ? PLAN_W - cx - w : cx);
          const y0 = py + cy;
          if (x0 > halfX || x0 + w < -halfX || y0 > halfY || y0 + h < -halfY) return;
          const stream = place(3, col, row, index);
          const r = rolls(stream, 20);
          const cloth = cloths[wrapIndex(n * 2 + index + Math.floor(clothRoll * 7), cloths.length)];
          const rail = 0.018;
          drawVelvet(pen, x0 + rail, y0 + rail, x0 + w - rail, y0 + h - rail, cloth, look, wood, use !== 'locks');
          const bright = strong.filter((color) => contrastRatio(color, cloth) > 1.5);
          const gem = pick(bright.length > 0 ? bright : [white], r[0]);
          const metals = [look.brass, look.steel, look.iron, look.copper, look.brass, look.steel].filter((m) => contrastRatio(m.base, cloth) >= 1.9);
          const metalAt = (roll: number) => (metals.length > 0 ? pick(metals, roll) : metal(lerpColor(cloth, white, 0.7)));
          const [mx, my] = [x0 + w / 2, y0 + h / 2];
          if (use === 'keys') {
            // Hooks in a row; long and short keys take turns
            const count = Math.max(1, Math.round((w - 0.1) / (0.15 * keySize)));
            const rows = h > 0.9 ? 2 : 1;
            const deep = h / rows;
            for (let j = 0; j < rows; j++) {
              for (let i = 0; i < count; i++) {
                const kr = rolls(place(4, col, row, index * 40 + j * 20 + i), 8);
                const x = x0 + 0.05 + ((i + 0.5) / count) * (w - 0.1);
                const wide = Math.min(((w - 0.1) / count) * 1.02, 0.17 * keySize);
                const size = wide * mix(0.88, 1.12, kr[0]);
                const room = deep - 0.15;
                const long = clamp(room / size - 0.95, 1.0, 2.5) * mix(0.72, 1, kr[1]);
                const top = y0 + j * deep + 0.07 + (rows > 1 ? 0.01 : 0);
                const head = wrapIndex(n * 7 + index * 5 + j * 3 + i * (2 * Math.floor(headRoll * 5) + 1) + Math.floor(headRoll * HEADS.length), HEADS.length);
                shadowed(x, top + size * 0.86, size, (kr[2] - 0.5) * 0.12, metalAt(kr[3]), (s) => drawKeyShape(s, look, head, long, kr.slice(4), pick(bright.length > 0 ? bright : [white], kr[7]), cloth));
                hook(x, top);
                // A paper tag on a thread
                if (kr[5] < 0.3 && rows === 1 && size > 0.1) {
                  pen.line([[x + 0.004, top], [x + 0.03, top + 0.03], [x + 0.042, top + size * 1.25]], white, 0.0028);
                  pen.in(x + 0.042, top + size * 1.24, 0.05, 0.05, 0.2 - kr[6] * 0.5, (p) => {
                    p.fill([[0.12, 0.08, 1], [0.52, 0.5, 1], [0.52, 1.5, 1], [-0.28, 1.5, 1], [-0.28, 0.5, 1]], withAlpha(ink, 0.35));
                    p.form([[0, 0, 1], [0.4, 0.4, 1], [0.4, 1.4, 1], [-0.4, 1.4, 1], [-0.4, 0.4, 1]], lerpColor(white, gold, 0.16));
                    p.disc(0, 0.34, 0.1, ink);
                    p.oval(0, 0.92, 0.2, 0.2, 0, red);
                  });
                }
              }
            }
          } else if (use === 'great' && r[1] < mechanisms + 0.2) {
            const size = Math.min((w - 0.16) / 2.2, (h - 0.13) / 1.75);
            pen.in(mx - size * 0.08, my - size * 0.06, size, size, 0, (p) => drawOpenLock(p, look, r.slice(2), r[10] < 0.5 ? look.brass : look.copper, look.steel, gem));
          } else if (use === 'chest') {
            const size = Math.min((w - 0.12) / 2.0, (h - 0.14) / 1.6);
            pen.in(mx, my + size * 0.04, size, size, 0, (p) => drawChest(p, look, r.slice(2), r[11] < 0.5 ? look.iron : look.brass, gem, r[12] < mechanisms));
          } else if (use === 'locks') {
            const count = w > 0.86 ? 3 : 2;
            for (let i = 0; i < count; i++) {
              const kr = rolls(place(5, col, row, index * 20 + i), 6);
              const size = Math.min((w - 0.1) / count / 2.15, (h - 0.12) / 2.35);
              const kind = wrapIndex(n * 3 + index + i * 4 + Math.floor(lockRoll * LOCKS.length), LOCKS.length);
              drawLock(x0 + 0.05 + ((i + 0.5) / count) * (w - 0.1), my + 0.018, size, kind, metalAt(kr[1]), gem, kr);
            }
          } else {
            const kind = wrapIndex(n * 3 + index * 2 + Math.floor(lockRoll * LOCKS.length), LOCKS.length);
            drawLock(mx, my + 0.018, Math.min((w - 0.1) / 2.1, (h - 0.12) / 2.35), kind, metalAt(r[3]), gem, r.slice(4));
          }
        });
      }
    }
    ctx.restore();
  },
};
