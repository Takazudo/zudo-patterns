import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'traySize', label: 'Tray Size', min: 0.8, max: 1.2, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'engraving', label: 'Engraving', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'hospitality', label: 'Hospitality', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[mod(i, n)] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  /** The rim of a colour. See-through colours get a see-through rim. */
  dark(color: string) {
    return color.startsWith('#') ? lerpColor(color, this.ink, 0.76) : withAlpha(this.ink, 0.5);
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = this.dark(color);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(this.dark(color), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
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

type Stop = readonly [x: number, y: number, halfWidth: number];
interface Rib {
  x: number;
  y: number;
  tx: number;
  ty: number;
  w: number;
}

/** A body along a smooth spine */
function sweep(stops: readonly Stop[], perSpan = 7): Rib[] {
  const ribs: Rib[] = [];
  const at = (i: number) => stops[clamp(i, 0, stops.length - 1)];
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = i === 0 ? 0 : 1; k <= perSpan; k++) {
      const t = k / perSpan;
      const curve = (j: 0 | 1 | 2) =>
        0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      ribs.push({ x: curve(0), y: curve(1), tx: 1, ty: 0, w: Math.max(0.003, curve(2)) });
    }
  }
  ribs.forEach((rib, i) => {
    const [p, q] = [ribs[Math.max(0, i - 1)], ribs[Math.min(ribs.length - 1, i + 1)]];
    const long = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    rib.tx = (q.x - p.x) / long;
    rib.ty = (q.y - p.y) / long;
  });
  return ribs;
}

/** The point at `t` along the body and `v` across it, from edge -1 to edge 1 */
function onBody(ribs: readonly Rib[], t: number, v: number): Dot {
  const f = clamp(t) * (ribs.length - 1);
  const i = Math.min(ribs.length - 2, Math.floor(f));
  const [a, b] = [ribs[i], ribs[i + 1]];
  const k = f - i;
  const w = mix(a.w, b.w, k) * v;
  return [mix(a.x, b.x, k) - mix(a.ty, b.ty, k) * w, mix(a.y, b.y, k) + mix(a.tx, b.tx, k) * w];
}

function traceHull(ctx: Ctx, ribs: readonly Rib[], v = 1) {
  ribs.forEach(({ x, y, tx, ty, w }, i) => (i ? ctx.lineTo(x - ty * w * v, y + tx * w * v) : ctx.moveTo(x - ty * w * v, y + tx * w * v)));
  [...ribs].reverse().forEach(({ x, y, tx, ty, w }) => ctx.lineTo(x + ty * w * v, y - tx * w * v));
  ctx.closePath();
}

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Lightest and darkest colour, the strong ones between them, and skin that belongs to the palette */
function readPalette(bg: string, fgColors: readonly string[]) {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const single = new Set([ink, pale, ...strong]).size < 3;
  const brights = single ? (night ? [0.8, 0.42, 0.62] : [0.16, 0.5, 0.32]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
  const warm = hasWarmth(fgColors) && !single;
  const skins = warm ? ['#8a573a', '#d39a70', '#6b4027', '#efc19a'] : [0.86, 0.56, 0.72].map((by) => lerpColor(ink, pale, by));
  const hairs = warm ? ['#2b1c18', '#4a2a1c', lerpColor(ink, '#5a3a28', 0.4)] : [ink, lerpColor(ink, pale, 0.2)];
  return { pale, ink, night, single, brights, warm, skins, hairs, paint: paintBox(brights, bg) };
}
type PaletteReading = ReturnType<typeof readPalette>;

interface Look extends PaletteReading {
  /** Brass, copper and silver */
  metals: [string, string, string];
  gold: string;
  red: string;
  green: string;
  blue: string;
  coffee: string;
  date: string;
  sugar: string;
  steam: string;
}

// ── Engraving. A tray has radius 1. ─────────────────────────────────────────

interface Plate {
  pen: Pen;
  metal: string;
  /** Second metal, for inlaid bands */
  inlay: string;
  third: string;
  cut: string;
  shine: string;
  /** Line width of the burin */
  w: number;
  /** 0 to 1 */
  detail: number;
}
const polar = (r: number, a: number): Dot => [Math.sin(a) * r, -Math.cos(a) * r];

/** Repeat a drawing around the centre. It gets the angle from one repeat to the next. */
function around(plate: Plate, count: number, draw: (step: number, i: number) => void, offset = 0) {
  const { ctx } = plate.pen;
  for (let i = 0; i < count; i++) {
    ctx.save();
    ctx.rotate(((i + offset) / count) * TAU);
    draw(TAU / count, i);
    ctx.restore();
  }
}

function circle({ pen, cut, w }: Plate, r: number, width = w) {
  const { ctx } = pen;
  ctx.strokeStyle = cut;
  ctx.lineWidth = Math.max(width, 0.8 / pen.pixel);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.stroke();
}

function band({ pen }: Plate, r0: number, r1: number, color: string) {
  const { ctx } = pen;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, r1, 0, TAU);
  ctx.arc(0, 0, r0, TAU, 0, true);
  ctx.fill();
}

/** A star polygon of flat straps that really go over and under each other */
function strapStar({ pen, cut, w }: Plate, points: number, skip: number, r: number, strap: number, color: string, turn = 0) {
  const { ctx } = pen;
  const at = (i: number) => polar(r, turn + (i / points) * TAU);
  const edges = Array.from({ length: points }, (_, i) => [at(i), at(i + skip)] as const);
  const stroke = (a: Dot, b: Dot, from: number, to: number, width: number, style: string, cap: CanvasLineCap) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.lineCap = cap;
    ctx.beginPath();
    ctx.moveTo(mix(a[0], b[0], from), mix(a[1], b[1], from));
    ctx.lineTo(mix(a[0], b[0], to), mix(a[1], b[1], to));
    ctx.stroke();
  };
  const line = Math.max(w, 0.8 / pen.pixel);
  for (const [a, b] of edges) stroke(a, b, 0, 1, strap + line * 2, cut, 'round');
  for (const [a, b] of edges) stroke(a, b, 0, 1, strap, color, 'round');
  const long = Math.hypot(edges[0][1][0] - edges[0][0][0], edges[0][1][1] - edges[0][0][1]);
  edges.forEach(([a, b], i) => {
    const crossings: number[] = [];
    edges.forEach(([c, d], j) => {
      if (i === j) return;
      const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
      const det = ux * vy - uy * vx;
      if (Math.abs(det) < 1e-9) return;
      const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / det;
      const s = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / det;
      if (t > 0.02 && t < 0.98 && s > 0.02 && s < 0.98) crossings.push(t);
    });
    crossings.sort((p, q) => p - q);
    crossings.forEach((t, k) => {
      if (k % 2) return;
      const reach = (strap * 0.95 + line) / long;
      stroke(a, b, t - reach, t + reach, strap + line * 2, cut, 'butt');
      stroke(a, b, t - reach * 1.15, t + reach * 1.15, strap, color, 'butt');
    });
  });
}

type Ring = (plate: Plate, r0: number, r1: number, count: number) => void;

const petals: Ring = (plate, r0, r1, count) => {
  const { pen, cut, w, inlay, metal, detail } = plate;
  around(plate, count, (step, i) => {
    const wide = Math.tan(step / 2) * r1 * 0.94;
    const leaf = (k: number) => (c: Ctx) => {
      c.moveTo(0, -r0);
      c.bezierCurveTo(-wide * 1.15 * k, -mix(r0, r1, 0.34), -wide * 0.7 * k, -mix(r0, r1, 0.8), 0, -mix(r0, r1, 0.5 + k * 0.5));
      c.bezierCurveTo(wide * 0.7 * k, -mix(r0, r1, 0.8), wide * 1.15 * k, -mix(r0, r1, 0.34), 0, -r0);
    };
    pen.form(i % 2 ? inlay : lerpColor(metal, plate.shine, 0.3), leaf(1), w * 0.6);
    pen.form(lerpColor(i % 2 ? inlay : metal, cut, 0.2), leaf(0.55), w * 0.5);
    if (detail > 0.5) pen.line(cut, w, [0, -mix(r0, r1, 0.1)], [0, -mix(r0, r1, 0.62)]);
  });
};

const vines: Ring = (plate, r0, r1, count) => {
  const { pen, cut, w, metal, inlay, detail } = plate;
  band(plate, r0, r1, lerpColor(metal, cut, 0.62));
  const light = lerpColor(metal, plate.shine, 0.35);
  const m = (r0 + r1) / 2;
  const h = (r1 - r0) / 2;
  const pairs = Math.max(4, Math.round(count / 2));
  around(plate, pairs, (step) => {
    const wave = (t: number): Dot => polar(m + Math.sin(t * TAU) * h * 0.52, t * step);
    pen.line(light, Math.max(w * 1.7, h * 0.12), ...Array.from({ length: 13 }, (_, k) => wave(k / 12)));
    for (const [t, side] of [[0.25, -1], [0.75, 1]]) {
      const [cx, cy] = polar(m + side * h * 0.16, t * step);
      const a = t * step;
      // A tendril that rolls up around a bud
      const curl: Dot[] = [];
      for (let k = 0; k <= 12; k++) {
        const u = k / 12;
        const angle = a + side * (Math.PI / 2 + u * 5);
        const r = h * 0.58 * (1 - u * 0.72);
        curl.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
      }
      pen.line(light, Math.max(w * 1.3, h * 0.09), ...curl);
      pen.disc(inlay, cx, cy, h * 0.17);
      if (detail > 0.4) for (const d of [-0.13, 0.13]) {
        const [lx, ly] = polar(m - side * h * 0.56, (t + d) * step);
        pen.disc(light, lx, ly, h * 0.26, h * 0.12, (t + d) * step + side * d * 6);
      }
    }
  });
  circle(plate, r0);
  circle(plate, r1);
};

const braid: Ring = (plate, r0, r1, count) => {
  const { pen, cut, metal, inlay, w } = plate;
  band(plate, r0, r1, lerpColor(metal, cut, 0.5));
  const m = (r0 + r1) / 2;
  const h = (r1 - r0) * 0.34;
  const width = (r1 - r0) * 0.2;
  const strand = (side: number, from: number, to: number, step: number): Dot[] => Array.from({ length: 7 }, (_, k) => {
    const t = mix(from, to, k / 6);
    return polar(m + side * h * Math.sin(t * Math.PI), t * step);
  });
  const rope = (color: string, points: Dot[]) => {
    pen.line(cut, width + w * 2, ...points);
    pen.line(color, width, ...points);
  };
  const bows = count * 2;
  around(plate, bows, (step, i) => {
    const side = i % 2 ? 1 : -1;
    rope(lerpColor(metal, plate.shine, 0.45), strand(side, 0, 1, step));
    rope(inlay, strand(-side, 0, 1, step));
  });
  // The strand that comes second wins at every other crossing.
  around(plate, bows, (step, i) => rope(i % 2 ? inlay : lerpColor(metal, plate.shine, 0.45), strand(-1, -0.16, 0.16, step)));
  circle(plate, r0);
  circle(plate, r1);
};

const arches: Ring = (plate, r0, r1, count) => {
  const { pen, cut, metal, inlay, w, detail } = plate;
  around(plate, count, (step, i) => {
    const half = Math.tan(step / 2) * ((r0 + r1) / 2) * 0.86;
    const arch = (k: number) => (c: Ctx) => {
      c.moveTo(-half * k, -r0 - (r1 - r0) * 0.06);
      c.lineTo(-half * k, -mix(r0, r1, 0.42));
      c.bezierCurveTo(-half * k, -mix(r0, r1, 0.72), -half * 0.2 * k, -mix(r0, r1, 0.7 + k * 0.05), 0, -mix(r0, r1, 0.66 + 0.28 * k));
      c.bezierCurveTo(half * 0.2 * k, -mix(r0, r1, 0.7 + k * 0.05), half * k, -mix(r0, r1, 0.72), half * k, -mix(r0, r1, 0.42));
      c.lineTo(half * k, -r0 - (r1 - r0) * 0.06);
      c.closePath();
    };
    pen.form(i % 2 ? lerpColor(metal, cut, 0.32) : inlay, arch(1), w * 0.7);
    if (detail > 0.45) {
      pen.line(plate.shine, w * 1.3, [0, -mix(r0, r1, 0.14)], [0, -mix(r0, r1, 0.62)]);
      for (const y of [0.26, 0.42]) for (const s of [-1, 1]) pen.disc(plate.shine, s * half * 0.36, -mix(r0, r1, y + 0.05), half * 0.26, half * 0.11, s * -0.7);
    }
  });
  circle(plate, r0);
  circle(plate, r1);
};

const birds: Ring = (plate, r0, r1, count) => {
  const { pen, cut, metal, w } = plate;
  band(plate, r0, r1, lerpColor(metal, cut, 0.56));
  const light = lerpColor(metal, plate.shine, 0.4);
  const h = r1 - r0;
  around(plate, Math.max(6, Math.round(count * 0.66)), (step) => {
    pen.at(0, -r0 - h * 0.1, h * 0.86, (p) => {
      p.blob(light, [[-0.62, -0.42], [-0.3, -0.36], [0, -0.52], [0.22, -0.78], [0.4, -0.86], [0.62, -0.7], [0.42, -0.62], [0.34, -0.3], [0.06, -0.1], [-0.3, -0.2]], 0);
      p.line(cut, w / h * 1.6, [-0.22, -0.34], [0.02, -0.26], [0.14, -0.42]);
      p.disc(cut, 0.41, -0.72, 0.05);
      for (const x of [0, 0.12]) p.line(light, 0.05, [x, -0.14], [x + 0.03, 0.02]);
    });
    const [x, y] = polar(mix(r0, r1, 0.5), step / 2);
    pen.line(light, w * 1.6, polar(r0 + h * 0.12, step / 2), polar(r0 + h * 0.8, step / 2));
    for (const s of [-1, 1]) for (const k of [0.42, 0.62, 0.8]) {
      const [lx, ly] = polar(mix(r0, r1, k), step / 2 + (s * h * 0.17) / ((r0 + r1) / 2));
      pen.disc(light, lx, ly, h * 0.13, h * 0.06, step / 2 - s * 0.7);
    }
    pen.disc(plate.inlay, x, y - h * 0.44, h * 0.07);
  });
  circle(plate, r0);
  circle(plate, r1);
};

const lozenges: Ring = (plate, r0, r1, count) => {
  const { pen, cut, inlay, metal, w, third } = plate;
  const m = (r0 + r1) / 2;
  around(plate, count, (step, i) => {
    const half = Math.sin(step / 2) * m * 0.92;
    pen.poly(i % 2 ? inlay : third, [[0, -r1 * 0.985], [half, -m], [0, -r0 * 1.015], [-half, -m]], w * 0.7);
    pen.disc(lerpColor(metal, plate.shine, 0.5), 0, -m, (r1 - r0) * 0.13);
  });
  around(plate, count, () => {
    for (const r of [mix(r0, r1, 0.16), mix(r0, r1, 0.84)]) pen.disc(cut, 0, -r, (r1 - r0) * 0.08);
  }, 0.5);
  circle(plate, r0);
  circle(plate, r1);
};

const rays: Ring = (plate, r0, r1, count) => {
  const { pen, cut, w } = plate;
  around(plate, count * 4, (_, i) => pen.line(cut, w, [0, -r0], [0, -mix(r0, r1, i % 4 === 0 ? 1 : i % 2 ? 0.45 : 0.72)]));
  circle(plate, r0);
};

const beads: Ring = (plate, r0, r1, count) => {
  const m = (r0 + r1) / 2;
  const many = Math.min(Math.round((TAU * m) / ((r1 - r0) * 1.15) / count) * count, 160);
  around(plate, Math.max(count, many), () => {
    plate.pen.disc(plate.cut, 0, -m, (r1 - r0) * 0.44);
    plate.pen.disc(plate.shine, -(r1 - r0) * 0.07, -m - (r1 - r0) * 0.07, (r1 - r0) * 0.3);
  });
};

const hammered: Ring = ({ pen, metal, cut, shine }, r0, r1, count) => {
  const size = Math.max(0.052, 5 / pen.pixel);
  const rows = Math.max(1, Math.round((r1 - r0) / size));
  for (let row = 0; row < rows; row++) {
    const r = mix(r0, r1, (row + 0.5) / rows);
    const many = Math.max(count, Math.round((TAU * r) / size));
    for (let i = 0; i < many; i++) {
      const [x, y] = polar(r, ((i + (row % 2) / 2) / many) * TAU);
      pen.disc(lerpColor(metal, cut, 0.22), x, y, size * 0.44);
      pen.disc(lerpColor(metal, shine, 0.34), x + size * 0.07, y + size * 0.08, size * 0.34);
    }
  }
};

interface Design {
  edge: 'round' | 'scallop' | 'facet' | 'flute';
  points: number;
  skip: number;
  /** From the outside in, with the share of the width between star and edge */
  rings: readonly (readonly [Ring, number])[];
  star: number;
  heart: 'rose' | 'star' | 'sun';
}
const DESIGNS: readonly Design[] = [
  { edge: 'scallop', points: 12, skip: 5, star: 0.5, heart: 'rose', rings: [[beads, 0.12], [vines, 0.52], [petals, 0.36]] },
  { edge: 'round', points: 8, skip: 3, star: 0.44, heart: 'star', rings: [[hammered, 0.36], [braid, 0.24], [arches, 0.4]] },
  { edge: 'facet', points: 16, skip: 6, star: 0.52, heart: 'sun', rings: [[lozenges, 0.24], [beads, 0.1], [birds, 0.44], [rays, 0.22]] },
  { edge: 'flute', points: 10, skip: 4, star: 0.46, heart: 'rose', rings: [[arches, 0.44], [beads, 0.1], [vines, 0.46]] },
  { edge: 'round', points: 12, skip: 4, star: 0.4, heart: 'star', rings: [[beads, 0.08], [birds, 0.36], [braid, 0.2], [petals, 0.36]] },
  { edge: 'scallop', points: 16, skip: 7, star: 0.56, heart: 'sun', rings: [[petals, 0.46], [hammered, 0.3], [lozenges, 0.24]] },
  { edge: 'facet', points: 8, skip: 2, star: 0.4, heart: 'rose', rings: [[braid, 0.2], [vines, 0.42], [rays, 0.12], [arches, 0.26]] },
  { edge: 'flute', points: 14, skip: 5, star: 0.48, heart: 'star', rings: [[vines, 0.4], [lozenges, 0.24], [beads, 0.1], [petals, 0.26]] },
  { edge: 'round', points: 18, skip: 7, star: 0.6, heart: 'sun', rings: [[hammered, 0.24], [vines, 0.56], [beads, 0.2]] },
];

const edgeOf = (edge: Design['edge'], points: number) => (angle: number) => {
  if (edge === 'scallop') return 0.93 + 0.07 * Math.abs(Math.sin((angle * points) / 2));
  if (edge === 'flute') return 0.965 + 0.035 * Math.cos(angle * points * 2);
  if (edge === 'facet') {
    const step = TAU / points;
    return (Math.cos(step / 2) / Math.cos(mod(angle, step) - step / 2)) * 1;
  }
  return 1;
};

function drawTray(pen: Pen, look: Look, design: Design, metalAt: number, engraving: number, shineAt: number) {
  const metal = look.metals[metalAt];
  const inlay = look.metals[(metalAt + 1) % 3];
  const third = look.metals[(metalAt + 2) % 3];
  const cut = lerpColor(metal, look.ink, 0.72);
  const shine = lerpColor(metal, look.pale, 0.72);
  const { ctx } = pen;
  const radius = edgeOf(design.edge, design.points);
  const outline = (k: number) => (c: Ctx) => {
    for (let i = 0; i < 180; i++) c.lineTo(...polar(radius((i / 180) * TAU) * k, (i / 180) * TAU));
    c.closePath();
  };
  ctx.save();
  ctx.translate(0.035, 0.05);
  pen.form(withAlpha(look.ink, look.night ? 0.5 : 0.22), outline(1.02), 0);
  ctx.restore();
  pen.form(lerpColor(metal, look.ink, 0.18), outline(1));
  pen.form(shine, outline(0.982), 0);
  pen.form(lerpColor(metal, look.pale, 0.16), outline(0.962), 0);
  pen.form(lerpColor(metal, look.ink, 0.42), outline(0.925), 0);
  // The shine turns with the light, in wedges
  pen.clip(outline(0.912), () => {
    const wedges = 60;
    for (let i = 0; i < wedges; i++) {
      const a = (i / wedges) * TAU;
      const beam = Math.max(0, Math.cos(2 * (a - shineAt))) ** 5;
      const dark = Math.max(0, -Math.cos(2 * (a - shineAt))) ** 3;
      ctx.fillStyle = lerpColor(lerpColor(metal, look.pale, beam * 0.62), look.ink, dark * 0.13);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(...polar(1.1, a - 0.004));
      ctx.lineTo(...polar(1.1, a + TAU / wedges + 0.012));
      ctx.fill();
    }
  });
  const small = pen.pixel < 62;
  const plate: Plate = { pen, metal, inlay, third, cut, shine, w: 0.0075, detail: small ? 0 : engraving };
  // Fewer rings when there is little engraving, or no room for it
  const rings = small ? design.rings.filter(([ring]) => ring === petals || ring === arches || ring === lozenges || ring === braid).slice(0, 1) : design.rings.slice(0, Math.max(1, Math.round(design.rings.length * mix(0.35, 1, engraving))));
  const total = rings.reduce((sum, [, share]) => sum + share, 0);
  const inner = design.edge === 'facet' ? Math.cos(Math.PI / design.points) : design.edge === 'round' ? 1 : 0.93;
  const outer = 0.9 * inner - (inner < 1 ? 0 : 0.012);
  const star = design.star * (small ? 1.15 : 1) * Math.min(1, outer / 0.86);
  let r = outer;
  for (const [ring, share] of rings) {
    const next = r - (share / total) * (outer - star - 0.012);
    ring(plate, next + 0.01, r - 0.004, design.points);
    r = next;
  }
  if (engraving < 0.6 && !small) for (let k = 1; k < 5; k++) circle(plate, mix(star, outer, k / 5), 0.004);
  // Star field
  band(plate, 0, star, lerpColor(metal, cut, 0.5));
  circle(plate, star, 0.014);
  const strap = star * mix(0.1, 0.066, clamp(design.points / 16));
  if (engraving > 0.5 && !small) around(plate, design.points, (step) => pen.poly(inlay, [polar(star * 0.95, 0), polar(star * 0.86, step * 0.2), polar(star * 0.74, 0), polar(star * 0.86, -step * 0.2)], 0.004), 0.5);
  strapStar(plate, design.points, design.skip, star * 0.95, strap, lerpColor(metal, look.pale, 0.42));
  const heart = star * Math.cos((design.skip / design.points) * Math.PI) * 0.86;
  if (heart > 0.05) {
    band(plate, 0, heart, design.heart === 'sun' ? inlay : lerpColor(metal, look.pale, 0.25));
    circle(plate, heart, 0.01);
    if (design.heart === 'star') strapStar({ ...plate, w: 0.005 }, 8, 3, heart * 0.88, heart * 0.13, third);
    else if (design.heart === 'rose') petals(plate, heart * 0.2, heart * 0.9, 8);
    else {
      around(plate, 16, (_, i) => pen.poly(i % 2 ? third : plate.shine, [[0, -heart * 0.92], [heart * 0.13, -heart * 0.4], [-heart * 0.13, -heart * 0.4]], 0.004));
      pen.ball(third, 0, 0, heart * 0.4, heart * 0.4, 0, 0.005);
    }
    pen.ball(plate.shine, 0, 0, heart * 0.16, heart * 0.16, 0, 0.005);
  }
  // Light that lies over all of it
  pen.clip(outline(0.912), () => {
    for (let i = 0; i < 24; i++) for (const half of [0, Math.PI]) {
      const a = shineAt + half + (i - 12) * 0.03;
      ctx.fillStyle = withAlpha(look.pale, 0.34 * Math.cos(((i - 11.5) / 24) * Math.PI) ** 2);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(...polar(1.1, a));
      ctx.lineTo(...polar(1.1, a + 0.03));
      ctx.fill();
    }
  });
}

// ── What stands on the trays ────────────────────────────────────────────────

/** Coffee pots, one unit high, foot at (0, 0), beak to the right */
function drawPot(pen: Pen, look: Look, kind: number, metal: string, trim: string) {
  const shine = lerpColor(metal, look.pale, 0.6);
  const line = lerpColor(metal, look.ink, 0.6);
  const slim = kind > 0.66;
  // Handle
  const grip: Dot[] = slim ? [[-0.1, -0.66], [-0.32, -0.72], [-0.38, -0.46], [-0.2, -0.24]] : [[-0.12, -0.62], [-0.32, -0.7], [-0.4, -0.46], [-0.28, -0.2], [-0.2, -0.18]];
  pen.limb(trim, 0.045, ...grip);
  // Beak
  if (slim) {
    const spout = sweep([[0.12, -0.24, 0.045], [0.3, -0.34, 0.034], [0.34, -0.56, 0.026], [0.46, -0.68, 0.02]]);
    pen.form(metal, (c) => traceHull(c, spout));
  } else pen.blob(metal, [[0.1, -0.5], [0.2, -0.6], [0.32, -0.7], [0.56, -0.72], [0.45, -0.62], [0.34, -0.5], [0.2, -0.36], [0.12, -0.36]]);
  const profile: Dot[] = slim
    ? [[0.13, 0], [0.09, -0.05], [0.21, -0.18], [0.2, -0.32], [0.08, -0.46], [0.065, -0.62], [0.105, -0.7]]
    : kind > 0.33
      ? [[0.2, 0], [0.24, -0.1], [0.21, -0.22], [0.1, -0.38], [0.115, -0.52], [0.16, -0.62]]
      : [[0.15, 0], [0.12, -0.04], [0.23, -0.16], [0.22, -0.28], [0.11, -0.42], [0.12, -0.54], [0.17, -0.63]];
  const body = (c: Ctx) => {
    const left = profile.map(([x, y]): Dot => [-x, y]);
    through(c, left);
    c.lineTo(profile[profile.length - 1][0], profile[profile.length - 1][1]);
    const back = [...profile].reverse();
    for (let i = 0; i < back.length - 1; i++) {
      const [a, b, d, e] = [back[Math.max(0, i - 1)], back[i], back[i + 1], back[Math.min(back.length - 1, i + 2)]];
      c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
    }
    c.closePath();
  };
  pen.form(metal, body);
  pen.clip(body, () => {
    pen.blob(lerpColor(metal, look.ink, 0.24), [[0.1, 0.05], [0.12, -0.2], [0.05, -0.4], [0.08, -0.7], [0.3, -0.7], [0.3, 0.05]], 0);
    pen.blob(shine, [[-0.15, -0.08], [-0.17, -0.2], [-0.09, -0.36], [-0.06, -0.36], [-0.11, -0.2], [-0.1, -0.08]], 0);
    const belt = slim ? -0.25 : -0.2;
    pen.box(trim, -0.3, belt - 0.045, 0.6, 0.09, 0, 0.008);
    for (let i = -4; i <= 4; i++) pen.poly(i % 2 ? look.pale : look.red, [[i * 0.055, belt - 0.034], [i * 0.055 + 0.024, belt], [i * 0.055, belt + 0.034], [i * 0.055 - 0.024, belt]], 0);
    for (let i = -5; i <= 5; i++) pen.line(line, 0.008, [i * 0.045, belt - 0.05], [i * 0.036, belt - 0.12]);
    for (const y of [-0.42, -0.45]) pen.line(line, 0.009, [-0.2, y], [0.2, y]);
  });
  // Lid with a tall tip
  const rim = profile[profile.length - 1];
  pen.box(trim, -rim[0] - 0.02, rim[1] - 0.03, rim[0] * 2 + 0.04, 0.045, 0.015);
  pen.blob(metal, [[-rim[0], rim[1] - 0.03], [-rim[0] * 0.8, rim[1] - 0.11], [-0.03, rim[1] - 0.18], [0.03, rim[1] - 0.18], [rim[0] * 0.8, rim[1] - 0.11], [rim[0], rim[1] - 0.03]]);
  pen.limb(metal, 0.026, [0, rim[1] - 0.18], [0, rim[1] - 0.26]);
  pen.ball(trim, 0, rim[1] - 0.22, 0.034, 0.024);
  pen.ball(trim, 0, rim[1] - 0.285, 0.024, 0.034);
}

function drawSteam(pen: Pen, look: Look, x: number, y: number, size: number, roll: number) {
  for (const [i, dx] of [-0.24, 0.2].entries()) {
    const tall = size * (i ? 1.15 : 1.45);
    const wave = Array.from({ length: 14 }, (_, k): Dot => {
      const t = k / 13;
      return [x + (dx + Math.sin(t * 7.4 + roll * 6 + i * 2.2) * (0.06 + t * 0.12)) * size, y - t * tall];
    });
    pen.line(withAlpha(look.steam, 0.5), size * 0.15, ...wave.slice(0, 11));
    pen.line(withAlpha(look.steam, 0.9), size * 0.07, ...wave);
  }
}

/** Small cup without a handle, 0.3 high, foot at (0, 0) */
function drawCup(pen: Pen, look: Look, color: string, roll: number) {
  pen.ball(withAlpha(look.ink, 0.22), 0.03, 0.01, 0.2, 0.06, 0, 0);
  const bowl = (c: Ctx) => {
    c.moveTo(-0.19, -0.3);
    c.bezierCurveTo(-0.18, -0.12, -0.12, -0.05, -0.08, 0);
    c.lineTo(0.08, 0);
    c.bezierCurveTo(0.12, -0.05, 0.18, -0.12, 0.19, -0.3);
    c.closePath();
  };
  pen.form(look.pale, bowl);
  pen.clip(bowl, () => {
    pen.box(color, -0.3, -0.2, 0.6, 0.1, 0, 0);
    if (roll < 0.5) for (let i = -3; i <= 3; i++) pen.disc(look.pale, i * 0.06, -0.15, 0.02);
    else for (let i = -3; i <= 3; i++) pen.poly(look.pale, [[i * 0.06 - 0.03, -0.105], [i * 0.06, -0.19], [i * 0.06 + 0.03, -0.105]], 0);
    pen.box(color, -0.3, -0.03, 0.6, 0.05, 0, 0);
  });
  pen.ball(look.pale, 0, -0.3, 0.19, 0.055);
  pen.ball(look.coffee, 0, -0.293, 0.152, 0.038, 0, 0.006);
  drawSteam(pen, look, 0, -0.36, 0.34, roll);
}

function drawDate(pen: Pen, look: Look, x: number, y: number, turn: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.ball(look.date, 0, 0, 0.5, 0.28);
    p.line(lerpColor(look.date, look.pale, 0.42), 0.06, [-0.28, -0.08], [0, -0.14], [0.24, -0.1]);
    p.line(lerpColor(look.date, look.ink, 0.5), 0.05, [-0.3, 0.08], [0.02, 0.12], [0.3, 0.06]);
    p.disc(lerpColor(look.gold, look.date, 0.3), 0.46, 0, 0.09, 0.12);
  }, turn, false, 0.05);
}

function drawCube(pen: Pen, look: Look, x: number, y: number, s: number) {
  pen.poly(look.sugar, [[x - s, y - s * 0.5], [x, y], [x, y + s * 1.05], [x - s, y + s * 0.5]]);
  pen.poly(lerpColor(look.sugar, look.ink, 0.2), [[x + s, y - s * 0.5], [x, y], [x, y + s * 1.05], [x + s, y + s * 0.5]]);
  pen.poly(lerpColor(look.sugar, '#ffffff', look.night ? 0 : 0.4), [[x, y - s], [x + s, y - s * 0.5], [x, y], [x - s, y - s * 0.5]]);
}

/** Footed bowl, 0.4 high and heaped */
function drawBowl(pen: Pen, look: Look, metal: string, kind: number) {
  if (kind < 0.55) for (const [x, y, a] of [[-0.2, -0.32, 0.3], [0.02, -0.34, -0.2], [0.21, -0.31, 0.4], [-0.11, -0.43, -0.4], [0.1, -0.44, 0.2], [0, -0.53, 0]]) drawDate(pen, look, x, y, a, 0.24);
  else for (const [x, y] of [[-0.18, -0.38], [0.02, -0.4], [0.2, -0.38], [-0.08, -0.5], [0.11, -0.51], [0.02, -0.62]]) drawCube(pen, look, x, y, 0.09);
  pen.form(metal, (c) => {
    c.moveTo(-0.34, -0.3);
    c.bezierCurveTo(-0.3, -0.12, -0.1, -0.1, -0.06, -0.07);
    c.lineTo(-0.14, 0);
    c.lineTo(0.14, 0);
    c.lineTo(0.06, -0.07);
    c.bezierCurveTo(0.1, -0.1, 0.3, -0.12, 0.34, -0.3);
    c.quadraticCurveTo(0, -0.24, -0.34, -0.3);
  });
  for (let i = -3; i <= 3; i++) pen.line(lerpColor(metal, look.ink, 0.5), 0.01, [i * 0.08, -0.255], [i * 0.045, -0.13]);
}

/** A hand and sleeve that hold a pot high. The stream falls from (0, 0) to (0, drop). */
function drawPouring(pen: Pen, look: Look, drop: number, metal: string, trim: string, cloth: string, second: string, skin: string, kind: number) {
  const stream = [[0, 0], [-0.02, drop * 0.3], [-0.03, drop * 0.7], [-0.03, drop]] as Dot[];
  pen.line(pen.dark(look.coffee), 0.05, ...stream);
  pen.line(look.coffee, 0.032, ...stream);
  pen.line(lerpColor(look.coffee, look.pale, 0.4), 0.008, ...stream.map(([x, y]): Dot => [x - 0.006, y]));
  // The pot leans on its beak: tip at (0, 0)
  const turn = -0.86;
  const tip: Dot = kind > 0.66 ? [0.46, -0.69] : [0.55, -0.71];
  const s = 0.78;
  // Mirrored, so the beak points left
  const [tx, ty] = [-tip[0] * s, tip[1] * s];
  const [ox, oy] = [-(tx * Math.cos(turn) - ty * Math.sin(turn)), -(tx * Math.sin(turn) + ty * Math.cos(turn))];
  const place = (x: number, y: number): Dot => {
    const [mx, my] = [-x * s, y * s];
    return [ox + mx * Math.cos(turn) - my * Math.sin(turn), oy + mx * Math.sin(turn) + my * Math.cos(turn)];
  };
  const grip = place(-0.37, -0.46);
  // Thumb side of the hand lies behind the handle
  const wrist: Dot = [grip[0] + 0.21, grip[1] - 0.05];
  pen.blob(skin, [[grip[0] - 0.05, grip[1] - 0.06], [grip[0] + 0.05, grip[1] - 0.1], [wrist[0], wrist[1] - 0.06], [wrist[0], wrist[1] + 0.07], [grip[0] + 0.04, grip[1] + 0.09], [grip[0] - 0.05, grip[1] + 0.05]]);
  pen.at(ox, oy, s, (p) => drawPot(p, look, kind, metal, trim), turn, true);
  for (let i = 0; i < 4; i++) {
    const y = grip[1] - 0.07 + i * 0.045;
    pen.limb(skin, 0.038, [grip[0] + 0.06, y + 0.012], [grip[0] - 0.02, y - 0.004], [grip[0] - 0.045, y + 0.02], [grip[0] - 0.012, y + 0.026]);
  }
  pen.limb(skin, 0.042, [grip[0] + 0.07, grip[1] - 0.09], [grip[0] - 0.01, grip[1] - 0.135], [grip[0] - 0.06, grip[1] - 0.11]);
  // Wide sleeve with an embroidered hem
  const arm: Dot[] = [[wrist[0] - 0.02, wrist[1] - 0.085], [wrist[0] + 0.24, wrist[1] - 0.2], [wrist[0] + 0.5, wrist[1] - 0.2], [wrist[0] + 0.53, wrist[1] + 0.1], [wrist[0] + 0.3, wrist[1] + 0.24], [wrist[0] - 0.02, wrist[1] + 0.12]];
  const sleeve = (c: Ctx) => {
    c.moveTo(...arm[0]);
    c.quadraticCurveTo(...arm[1], ...arm[2]);
    for (let i = 0; i < 4; i++) {
      const [y0, y1] = [mix(arm[2][1], arm[3][1], i / 4), mix(arm[2][1], arm[3][1], (i + 1) / 4)];
      c.quadraticCurveTo(arm[2][0] + 0.05, (y0 + y1) / 2, arm[2][0] + 0.03 * ((i + 1) / 4), y1);
    }
    c.quadraticCurveTo(...arm[4], ...arm[5]);
    c.closePath();
  };
  pen.form(cloth, sleeve);
  pen.clip(sleeve, () => {
    pen.poly(second, [[wrist[0] - 0.05, wrist[1] - 0.2], [wrist[0] + 0.05, wrist[1] - 0.2], [wrist[0] + 0.05, wrist[1] + 0.3], [wrist[0] - 0.05, wrist[1] + 0.3]], 0.006);
    for (let i = 0; i < 8; i++) pen.disc(look.pale, wrist[0] + 0.015, wrist[1] - 0.1 + i * 0.034, 0.01);
    for (let row = 0; row < 5; row++) for (let i = 0; i < 6; i++) {
      const [x, y] = [wrist[0] + 0.12 + i * 0.085, wrist[1] - 0.2 + row * 0.09 + (i % 2) * 0.045];
      pen.poly(second, [[x, y - 0.026], [x + 0.018, y], [x, y + 0.026], [x - 0.018, y]], 0);
    }
  });
}

/** Loose things between the trays, about one unit across */
function drawFiller(pen: Pen, look: Look, kind: number, roll: number) {
  if (kind < 0.3) {
    drawDate(pen, look, -0.2, 0.05, 0.3, 0.95);
    drawDate(pen, look, 0.34, -0.12, -0.6, 0.8);
  } else if (kind < 0.55) {
    drawCube(pen, look, -0.2, 0.05, 0.34);
    if (roll < 0.6) drawCube(pen, look, 0.42, -0.2, 0.28);
  } else if (kind < 0.82) {
    // Coffee beans
    for (const [x, y, a] of [[-0.35, 0.1, 0.4], [0.22, -0.3, -0.5], [0.34, 0.36, 1.2]]) pen.at(x, y, 0.34, (p) => {
      p.ball(look.coffee, 0, 0, 0.8, 0.54);
      p.line(lerpColor(look.coffee, look.pale, 0.45), 0.11, [-0.68, 0.04], [-0.2, 0.12], [0.2, -0.12], [0.68, -0.02]);
    }, a, false, 0.1);
  } else {
    // Cardamom
    for (const [x, y, a] of [[-0.25, 0, 0.7], [0.3, 0.05, -0.4]]) pen.at(x, y, 0.56, (p) => {
      p.blob(look.green, [[0, -0.95], [0.36, -0.3], [0.32, 0.4], [0, 0.8], [-0.32, 0.4], [-0.36, -0.3]]);
      for (const k of [-0.14, 0.14]) p.line(lerpColor(look.green, look.ink, 0.4), 0.06, [k * 0.4, -0.7], [k, 0], [k * 0.4, 0.6]);
    }, a, false, 0.07);
  }
}

// scheme-mode: semantic — cloth from the background, brass, copper and silver from the warm colours, strong colours for sleeves and cups
export const engravedCoffeeTrays: PatternGenerator = {
  name: 'engraved-coffee-trays',
  displayName: 'Engraved Coffee Trays',
  description:
    'Round copper, brass and silver trays with engraved stars, vines, birds and braids, tall coffee pots with a beak, small cups, dates, sugar, cardamom, steam and hands that pour from very high. Hospitality, metalwork, arabesque.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const traySize = getParam(options, paramDefs, 'traySize');
    const engraving = getParam(options, paramDefs, 'engraving');
    const hospitality = getParam(options, paramDefs, 'hospitality');
    const short = Math.min(width, height);
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), short / 78);
    const place = forkPlaces(rand);
    const layoutRand = forkRand(rand);

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, warm, paint } = palette;
    const [red, gold, green, blue] = [paint(8, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const away = (color: string) => {
      let result = color;
      for (let i = 0; i < 6 && contrastRatio(result, bg) < 1.55; i++) result = lerpColor(result, night ? pale : ink, 0.14);
      return result;
    };
    const look: Look = {
      ...palette,
      metals: single
        ? night ? [lerpColor(ink, pale, 0.8), lerpColor(ink, pale, 0.46), lerpColor(ink, pale, 0.62)] : [lerpColor(ink, pale, 0.56), lerpColor(ink, pale, 0.24), lerpColor(ink, pale, 0.74)]
        : [away(lerpColor(gold, ink, 0.06)), away(lerpColor(lerpColor(red, gold, 0.4), ink, 0.14)), away(lerpColor(lerpColor(ink, pale, 0.68), blue, 0.12))],
      gold,
      red,
      green,
      blue,
      coffee: single ? lerpColor(ink, pale, 0.1) : lerpColor(ink, red, warm ? 0.3 : 0.12),
      date: single ? lerpColor(ink, pale, 0.22) : lerpColor(lerpColor(red, gold, 0.3), ink, 0.48),
      sugar: contrastingColor(bg, [pale, lerpColor(pale, ink, 0.12)], 1.1),
      steam: night ? pale : lerpColor(pale, ink, 0.02),
    };
    // Pale steam would vanish on a pale cloth.
    const onCloth: Look = { ...look, steam: night ? pale : lerpColor(bg, ink, 0.34) };
    const unit = short / granularity;
    const small = unit < 210;

    // Woven cloth under everything
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [clothTurn, clothRoll] = rolls(place(0), 2);
    ctx.rotate((clothTurn - 0.5) * 0.5);
    const cloth = new Pen(ctx, ink, unit, 0.003);
    const reach = Math.hypot(width, height) / 2 / unit + 0.1;
    const threads = [lerpColor(bg, clothRoll < 0.5 ? red : blue, 0.17), lerpColor(bg, night ? pale : ink, 0.08), lerpColor(bg, gold, 0.24)];
    const pitch = 0.25;
    for (let i = Math.floor(-reach / pitch); i * pitch < reach; i++) {
      const y = i * pitch;
      cloth.box(threads[0], -reach, y, reach * 2, 0.05, 0, 0);
      for (const dy of [-0.012, 0.055]) cloth.box(threads[2], -reach, y + dy, reach * 2, 0.007, 0, 0);
      const gap = 0.07;
      for (let k = Math.floor(-reach / gap); k * gap < reach; k++) {
        const x = k * gap;
        cloth.poly(threads[1], [[x, y + 0.006], [x + 0.026, y + 0.025], [x, y + 0.044], [x - 0.026, y + 0.025]], 0);
        if (!small) cloth.poly(threads[1], [[x + 0.035, y + 0.125], [x + 0.055, y + 0.15], [x + 0.035, y + 0.175], [x + 0.015, y + 0.15]], 0);
      }
    }
    ctx.restore();

    const items = tossLayout(layoutRand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.262 * traySize, jitter: 0.08 },
        { radius: 0.125 * traySize, jitter: 0.14, fill: 0.92 },
        { radius: 0.066, jitter: 0.12, fill: 0.9 },
        { radius: 0.034, jitter: 0.25, fill: 0.8 },
      ],
    });
    const root = new Pen(ctx, ink, 1);
    const trays = items.filter((item) => item.tier < 2);
    const later: (() => void)[] = [];
    for (const item of trays) {
      const [designRoll, metalRoll, shineRoll, scene, potKind, one, two, three, face, extra] = rolls(item.rand, 10);
      const { x, y, r, tier } = item;
      const metalAt = metalRoll < 0.45 ? 0 : metalRoll < 0.75 ? 1 : 2;
      const guest = extra < hospitality;
      // Small places hold a tray, a pot on its own or a bowl.
      const alone = tier === 1 && scene < 0.28 + hospitality * 0.4;
      const cloth1 = pick(palette.brights, one);
      const cloth2 = contrastingColor(cloth1, [pick(withoutColor(palette.brights, cloth1), two), pale, ink], 1.5);
      const potMetal = look.metals[(metalAt + 1 + Math.floor(two * 1.9)) % 3];
      const trim = contrastingColor(potMetal, [look.metals[(metalAt + 2) % 3], look.metals[metalAt], cloth1, ink], 1.35);
      if (!alone) root.at(x, y, r, (p) => drawTray(p, look, pick(DESIGNS, designRoll), metalAt, engraving, shineRoll * TAU), 0, false, 0.009);
      const flip = face < 0.5 ? 1 : -1;
      if (alone) {
        if (one < 0.62) root.at(x - flip * r * 0.1, y + r * 0.92, r * 1.95, (p) => {
          p.ball(withAlpha(ink, night ? 0.4 : 0.18), 0.04, 0, 0.26, 0.05, 0, 0);
          drawPot(p, look, potKind, potMetal, trim);
        }, 0, flip < 0, 0.008);
        else root.at(x, y + r * 0.7, r * 2.1, (p) => drawBowl(p, look, potMetal, two), 0, false, 0.008);
      } else if (tier === 1) {
        if (guest) root.at(x, y + r * 0.42, r * 1.7, (p) => drawCup(p, look, cloth1, two), 0, false, 0.01);
      } else if (guest && scene < 0.42) {
        // Poured from very high
        const skin = pick(look.skins, three);
        const [cx, cy] = [x - flip * r * 0.4, y + r * 0.66];
        later.push(() => {
          root.at(cx, cy, r * 0.92, (p) => drawCup(p, look, cloth1, two), 0, false, 0.011);
          root.at(cx + flip * r * 0.03, cy - r * 1.5, r * 1.0, (p) => drawPouring(p, look, 1.21, potMetal, trim, cloth1, cloth2, contrastingColor(cloth1, [skin, ...look.skins], 1.4), potKind), 0, flip < 0, 0.009);
          root.at(cx + flip * r * 0.52, cy - r * 0.04, r * 0.72, (p) => drawCup(p, look, cloth2 === pale ? cloth1 : cloth2, one), 0, false, 0.012);
        });
      } else if (guest) {
        later.push(() => {
          root.at(x - flip * r * 0.36, y + r * 0.6, r * 1.12, (p) => {
            p.ball(withAlpha(ink, 0.25), 0.05, 0, 0.27, 0.05, 0, 0);
            drawPot(p, look, potKind, potMetal, trim);
          }, 0, flip < 0, 0.009);
          root.at(x + flip * r * 0.18, y + r * 0.72, r * 0.86, (p) => drawCup(p, look, cloth1, two), 0, false, 0.011);
          if (three < 0.35 + hospitality * 0.5) root.at(x + flip * r * 0.58, y + r * 0.5, r * 0.78, (p) => (one < 0.5 ? drawBowl(p, look, trim, two) : drawCup(p, look, cloth2 === pale ? cloth1 : cloth2, one)), 0, false, 0.011);
        });
      }
    }
    for (const item of items) {
      const [kind, roll, color] = rolls(item.rand, 3);
      if (item.tier === 2) {
        // Cups that wait on a saucer
        root.at(item.x, item.y + item.r * 0.1, item.r, (p) => {
          const metal = look.metals[Math.floor(roll * 3)];
          p.ball(metal, 0, 0.32, 0.86, 0.36);
          p.ball(lerpColor(metal, ink, 0.24), 0, 0.3, 0.62, 0.22, 0, 0);
          p.at(0, 0.42, 2.9, (q) => (kind < 0.3 + hospitality * 0.55 ? drawCup(q, onCloth, pick(palette.brights, color), roll) : drawBowl(q, look, metal, color)), 0, false, 0.013);
        }, 0, false, 0.036);
        continue;
      }
      if (item.tier < 2) continue;
      root.at(item.x, item.y, item.r, (p) => drawFiller(p, look, kind, roll), item.rotation, false, 0.06);
    }
    later.forEach((draw) => draw());
  },
};
