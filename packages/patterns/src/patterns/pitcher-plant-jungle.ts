import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plantSize', label: 'Plant Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'traps', label: 'Traps per Plant', min: 2, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'insects', label: 'Careless Insects', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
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

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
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
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.76);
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
    this.line(lerpColor(color, this.ink, 0.76), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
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

const ROW = 0.55;
const SLOT = 0.41;
/** Plants of the large and the middle places, in turn. Climbing pitchers come most often. */
const LARGE = [0, 1, 0, 2, 0, 4];
const MIDDLE = [3, 2, 5, 1, 4, 3, 1];

interface Look {
  ink: string;
  pale: string;
  mist: string;
  green: string;
  gold: string;
  red: string;
  violet: string;
  /** Dark inside of a trap */
  throat: string;
  pool: string;
  dew: string;
  brights: string[];
}

// ── Insects ─────────────────────────────────────────────────────────────────

/** About one unit long, looks to the right. Kind: 0 and 1 fly, 2 bee, 3 ladybird, 4 mosquito */
function drawInsect(pen: Pen, look: Look, kind: number, color: string, extra: string, wings = true) {
  const { ctx } = pen;
  const leg = lerpColor(look.ink, color, 0.12);
  for (const [x, dx] of [[-0.18, -0.12], [0.02, 0.02], [0.2, 0.14]]) pen.line(leg, 0.045, [x, 0.12], [x + dx * 0.4, 0.3], [x + dx, 0.36], [x + dx + 0.07, 0.4]);
  if (kind === 4) {
    pen.limb(color, 0.1, [-0.5, 0.14], [-0.2, 0.02], [0.14, 0]);
    pen.line(look.ink, 0.035, [0.34, 0.02], [0.72, 0.16]);
  } else pen.ball(color, -0.12, 0.02, 0.34, kind === 3 ? 0.27 : 0.23, 0.08, 0.035);
  if (kind === 2) for (const x of [-0.3, -0.12, 0.06]) pen.line(look.ink, 0.075, [x, -0.16], [x + 0.03, 0.02], [x, 0.2]);
  if (kind === 3) {
    pen.line(look.ink, 0.035, [-0.44, 0], [0.2, -0.03]);
    for (const [x, y] of [[-0.28, -0.12], [-0.04, -0.13], [-0.22, 0.13], [0.04, 0.12]]) pen.disc(look.ink, x, y, 0.055);
  }
  if (wings) {
    for (const [turn, long] of [[-2.35, 0.5], [-1.85, 0.56]]) {
      ctx.beginPath();
      ctx.ellipse(-0.06 + Math.cos(turn) * long * 0.52, -0.14 + Math.sin(turn) * long * 0.52, long * 0.54, 0.155, turn, 0, TAU);
      ctx.fillStyle = withAlpha(look.pale, 0.86);
      ctx.fill();
      ctx.lineWidth = Math.max(0.035, 0.7 / pen.pixel);
      ctx.strokeStyle = lerpColor(look.pale, look.ink, 0.62);
      ctx.stroke();
    }
  }
  pen.ball(kind === 4 ? color : lerpColor(color, look.ink, 0.25), 0.28, 0, kind === 4 ? 0.12 : 0.19, kind === 4 ? 0.12 : 0.18, 0, 0.035);
  // Large eyes that see everything but the trap
  for (const [x, y] of [[0.24, -0.13], [0.42, -0.1]]) {
    pen.ball(kind < 2 ? extra : look.pale, x, y, 0.115, 0.125, 0, 0.03);
    pen.disc(look.ink, x + 0.035, y - 0.01, 0.05);
    pen.disc(look.pale, x + 0.055, y - 0.04, 0.02);
  }
  pen.line(look.ink, 0.032, [0.3, 0.09], [0.38, 0.12], [0.45, 0.07]);
}

// ── Traps ───────────────────────────────────────────────────────────────────

interface Skin {
  body: string;
  vein: string;
  rim: string;
}

/** A pitcher on its foot at the origin, one unit high with its lid. A cut one shows its pool. */
function drawPitcher(pen: Pen, look: Look, skin: Skin, cut: boolean, guest: number, rand: Rand) {
  const { body, vein, rim } = skin;
  const [marks, swim] = rolls(rand, 2);
  const { ctx } = pen;
  const ribs = sweep([[0.13, -0.01, 0.03], [0.03, -0.05, 0.1], [-0.015, -0.2, 0.185], [0, -0.42, 0.165], [0.015, -0.62, 0.16], [0.01, -0.74, 0.185]]);
  const [mx, my, tilt] = [0.01, -0.745, -0.1];
  // Lid, held open at the back
  pen.limb(body, 0.05, [-0.17, my], [-0.2, my - 0.12], [-0.13, my - 0.2]);
  const lid: Dot[] = [[-0.17, my - 0.17], [-0.08, my - 0.27], [0.1, my - 0.29], [0.25, my - 0.21], [0.23, my - 0.13], [0.06, my - 0.14], [-0.1, my - 0.13]];
  pen.blob(body, lid);
  pen.clip((c) => through(c, lid, true), () => {
    pen.blob(lerpColor(body, look.ink, 0.28), [[-0.15, my - 0.15], [0.05, my - 0.19], [0.24, my - 0.16], [0.22, my - 0.1], [0, my - 0.1]], 0);
    for (const x of [-0.06, 0.05, 0.15]) pen.line(vein, 0.016, [-0.13, my - 0.18], [x, my - 0.22], [x + 0.05, my - 0.27]);
  });
  pen.form(body, (c) => traceHull(c, ribs));
  pen.clip((c) => traceHull(c, ribs), () => {
    // Veins and spots on the skin
    if (marks < 0.5) {
      for (let i = 0; i < 20; i++) {
        const [x, y] = onBody(ribs, 0.12 + ((i * 0.618 + marks) % 1) * 0.86, ((i * 0.382 * 2.7) % 1) * 1.8 - 0.9);
        pen.disc(vein, x, y, 0.02 + ((i * 0.27) % 1) * 0.016, 0.028, i);
      }
    } else {
      for (const v of [-0.72, -0.3, 0.12, 0.55]) pen.line(vein, 0.017, onBody(ribs, 0.1, v), onBody(ribs, 0.4, v + 0.1), onBody(ribs, 0.7, v - 0.08), onBody(ribs, 1, v));
      for (let i = 0; i < 9; i++) pen.line(vein, 0.011, onBody(ribs, 0.18 + i * 0.09, -0.72 + ((i * 0.42) % 1.3)), onBody(ribs, 0.24 + i * 0.09, -0.3 + ((i * 0.42) % 1.3)));
    }
    pen.poly(withAlpha(look.ink, 0.2), [onBody(ribs, 0.05, -0.5), onBody(ribs, 0.4, -0.56), onBody(ribs, 1, -0.5), onBody(ribs, 1, -1.2), onBody(ribs, 0.4, -1.2), onBody(ribs, 0.05, -1.2)], 0);
  });
  // Two fringed wings down the front
  if (!cut) {
    for (const v of [0.2, 0.52]) {
      const seam = Array.from({ length: 8 }, (_, i) => onBody(ribs, 0.2 + i * 0.1, v));
      pen.line(lerpColor(body, look.ink, 0.42), 0.018, ...seam);
      for (const [x, y] of seam) pen.line(lerpColor(body, look.ink, 0.42), 0.011, [x, y], [x + 0.045, y - 0.018]);
    }
  } else {
    const window: Dot[] = [onBody(ribs, 0.2, -0.7), onBody(ribs, 0.42, -0.66), onBody(ribs, 0.62, -0.6), [0.02, -0.55], onBody(ribs, 0.62, 0.66), onBody(ribs, 0.42, 0.68), onBody(ribs, 0.2, 0.7), [-0.005, -0.06]];
    pen.blob(look.throat, window, 0.02);
    pen.clip((c) => through(c, window, true), () => {
      pen.box(look.pool, -0.3, -0.29, 0.6, 0.4, 0, 0);
      pen.line(lerpColor(look.pool, look.pale, 0.6), 0.018, [-0.24, -0.29], [-0.08, -0.282], [0.08, -0.297], [0.24, -0.288]);
      for (const [x, y, r] of [[-0.08, -0.17, 0.018], [0.07, -0.12, 0.013], [0.02, -0.21, 0.012], [0.1, -0.22, 0.017]]) pen.ball(lerpColor(look.pool, look.pale, 0.7), x, y, r, r, 0, 0.005);
    });
    // Nobody drowns: the guest came with a swim ring
    pen.at(-0.005, -0.33, 0.2, (p) => {
      drawInsect(p, look, swim < 0.6 ? 0 : 2, swim < 0.6 ? lerpColor(look.violet, look.ink, 0.25) : look.gold, look.red, false);
      for (const [w, color] of [[0.24, lerpColor(look.red, look.ink, 0.7)], [0.16, look.red]] as const) {
        p.ctx.beginPath();
        p.ctx.ellipse(-0.08, 0.17, 0.46, 0.15, 0, 0, Math.PI);
        p.ctx.lineWidth = w;
        p.ctx.strokeStyle = color;
        p.ctx.stroke();
      }
      for (const a of [0.5, 1.3, 2.1, 2.8]) p.line(look.pale, 0.11, [-0.08 + Math.cos(a) * 0.46, 0.13 + Math.sin(a) * 0.15], [-0.08 + Math.cos(a) * 0.46, 0.2 + Math.sin(a) * 0.15]);
    });
  }
  pen.line(withAlpha(look.pale, 0.72), 0.032, onBody(ribs, 0.34, -0.62), onBody(ribs, 0.46, -0.66), onBody(ribs, 0.58, -0.62));
  pen.line(withAlpha(look.pale, 0.72), 0.026, onBody(ribs, 0.68, -0.62), onBody(ribs, 0.74, -0.62));
  // Mouth and glossy rim with its ribs
  pen.ball(rim, mx, my, 0.225, 0.105, tilt);
  pen.disc(look.throat, mx + 0.006, my + 0.004, 0.148, 0.056, tilt);
  ctx.beginPath();
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * TAU;
    ctx.moveTo(mx + Math.cos(a) * 0.155, my + Math.sin(a) * 0.062 - Math.cos(a) * 0.014);
    ctx.lineTo(mx + Math.cos(a) * 0.215, my + Math.sin(a) * 0.098 - Math.cos(a) * 0.02);
  }
  ctx.lineWidth = Math.max(0.009, 0.5 / pen.pixel);
  ctx.strokeStyle = lerpColor(rim, look.ink, 0.42);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(mx, my, 0.19, 0.083, tilt, 1.9, 2.8);
  ctx.lineWidth = 0.026;
  ctx.lineCap = 'round';
  ctx.strokeStyle = withAlpha(look.pale, 0.85);
  ctx.stroke();
  if (guest === 1) {
    // The frog helps itself, right from the pot.
    const frog = contrastingColor(body, [lerpColor(look.green, look.pale, 0.35), look.gold, look.pale], 1.35);
    pen.blob(frog, [[-0.13, my + 0.02], [-0.13, my - 0.08], [0, my - 0.15], [0.14, my - 0.08], [0.14, my + 0.02], [0, my + 0.045]]);
    for (const side of [-1, 1]) {
      pen.ball(frog, 0.005 + side * 0.075, my - 0.14, 0.05, 0.05);
      pen.disc(look.pale, 0.005 + side * 0.075, my - 0.145, 0.036);
      pen.disc(look.ink, 0.015 + side * 0.075, my - 0.145, 0.02);
      for (const dx of [-0.03, 0, 0.03]) pen.limb(frog, 0.024, [side * 0.12, my + 0.04], [side * 0.12 + dx, my + 0.1]);
    }
    pen.line(lerpColor(frog, look.ink, 0.7), 0.013, [-0.09, my - 0.055], [0.005, my - 0.025], [0.1, my - 0.055]);
    pen.limb(look.red, 0.026, [0.06, my - 0.04], [0.2, my - 0.06], [0.3, my - 0.17]);
    pen.at(0.35, my - 0.2, 0.16, (p) => drawInsect(p, look, 0, lerpColor(look.violet, look.ink, 0.25), look.red));
  } else if (guest === 2) pen.at(0.02, my - 0.085, 0.17, (p) => drawInsect(p, look, 3, contrastingColor(rim, [look.red, look.gold, look.pale], 1.4), look.red, false));
}

/** Slender trumpet from the ground, about one unit high, with a frilled hood */
function drawTrumpet(pen: Pen, look: Look, skin: Skin, tall: number, lean: number) {
  const { body, vein, rim } = skin;
  const top: Dot = [lean, -tall];
  const ribs = sweep([[0, 0.02, 0.022], [lean * 0.2, -tall * 0.35, 0.034], [lean * 0.62, -tall * 0.72, 0.062], [lean, -tall, 0.096]]);
  const hood: Dot[] = [[top[0] - 0.085, top[1] + 0.01], [top[0] - 0.1, top[1] - 0.08], [top[0] - 0.15, top[1] - 0.17], [top[0] - 0.06, top[1] - 0.22], [top[0] + 0.03, top[1] - 0.255], [top[0] + 0.1, top[1] - 0.2], [top[0] + 0.17, top[1] - 0.16], [top[0] + 0.09, top[1] - 0.07], [top[0] + 0.06, top[1] + 0.01]];
  const cream = lerpColor(body, look.pale, 0.66);
  pen.blob(cream, hood);
  pen.clip((c) => through(c, hood, true), () => {
    for (const [dx, dy] of [[-0.13, -0.17], [-0.06, -0.22], [0.02, -0.25], [0.09, -0.21], [0.15, -0.16]]) {
      const end: Dot = [top[0] + dx, top[1] + dy];
      pen.line(vein, 0.0125, [top[0] - 0.01, top[1]], [mix(top[0], end[0], 0.4), mix(top[1], end[1], 0.6)], end);
      for (const t of [0.5, 0.75]) pen.line(vein, 0.009, [mix(top[0], end[0], t), mix(top[1], end[1], t)], [mix(top[0], end[0], t) + 0.03, mix(top[1], end[1], t) - 0.022]);
    }
  });
  pen.ball(look.throat, top[0], top[1], 0.097, 0.044, 0, 0.012);
  pen.form(body, (c) => {
    traceHull(c, ribs);
    c.moveTo(top[0] - 0.096, top[1]);
    c.ellipse(top[0], top[1], 0.096, 0.042, 0, Math.PI, 0, true);
  });
  pen.clip((c) => traceHull(c, ribs), () => {
    for (const v of [-0.6, -0.1, 0.45]) pen.line(vein, 0.01, onBody(ribs, 0.3, v), onBody(ribs, 0.65, v), onBody(ribs, 1, v * 1.1));
    pen.poly(withAlpha(look.pale, 0.62), [onBody(ribs, 0.1, -0.4), onBody(ribs, 0.9, -0.44), onBody(ribs, 0.9, -0.74), onBody(ribs, 0.1, -0.74)], 0);
  });
  pen.line(rim, 0.026, [top[0] - 0.097, top[1]], [top[0] - 0.05, top[1] + 0.036], [top[0] + 0.05, top[1] + 0.036], [top[0] + 0.097, top[1]]);
}

/** Snap trap with its hinge at the origin, opening upwards, about one unit wide */
function drawSnap(pen: Pen, look: Look, green: string, shut: boolean, guest: number) {
  const inside = lerpColor(look.red, look.pale, 0.18);
  if (shut) {
    // Closed, with a content smile
    for (const k of [-0.36, -0.2, -0.04, 0.12, 0.28]) pen.limb(green, 0.036, [k, -0.44], [k + 0.05, -0.62]);
    pen.blob(green, [[0, 0.02], [-0.36, -0.12], [-0.48, -0.34], [-0.3, -0.5], [0, -0.53], [0.3, -0.5], [0.48, -0.34], [0.36, -0.12]]);
    for (const k of [-0.28, -0.12, 0.04, 0.2, 0.34]) pen.limb(lerpColor(green, look.pale, 0.3), 0.034, [k, -0.5], [k - 0.02, -0.34]);
    pen.line(lerpColor(green, look.ink, 0.6), 0.03, [-0.4, -0.38], [-0.2, -0.44], [0.2, -0.44], [0.4, -0.38]);
    pen.line(withAlpha(look.pale, 0.6), 0.05, [-0.34, -0.24], [-0.24, -0.16]);
    return;
  }
  const lobe = (side: number, back: boolean): Dot[] => (back ? [[0, 0], [side * 0.2, -0.3], [side * 0.36, -0.52], [side * 0.58, -0.58], [side * 0.62, -0.36], [side * 0.36, -0.1]] : [[0, 0.02], [side * 0.3, -0.06], [side * 0.54, -0.26], [side * 0.64, -0.5], [side * 0.36, -0.42], [side * 0.12, -0.24]]);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      const [x, y] = [side * mix(0.24, 0.62, t), mix(-0.36, -0.36, t) - Math.sin(t * Math.PI) * 0.18];
      pen.limb(green, 0.03, [x, y], [x + side * mix(-0.06, 0.13, t), y - 0.17]);
    }
    pen.blob(green, lobe(side, false).map(([x, y]): Dot => [x * 1.04, y * 0.94 + 0.05]));
    pen.blob(inside, lobe(side, true));
    pen.blob(lerpColor(inside, look.ink, 0.24), [[side * 0.02, -0.03], [side * 0.18, -0.24], [side * 0.3, -0.3], [side * 0.34, -0.16], [side * 0.18, -0.05]], 0);
    for (const [x, y] of [[0.3, -0.36], [0.42, -0.42], [0.42, -0.28]]) pen.line(look.pale, 0.018, [side * x, y], [side * (x - 0.05), y - 0.1]);
  }
  if (guest) pen.at(0.02, -0.4, 0.42, (p) => drawInsect(p, look, 1, lerpColor(look.violet, look.ink, 0.2), look.gold));
}

/** Round sticky leaf from (0, 0) along `way`, with a drop of dew on every red hair */
function drawSticky(pen: Pen, look: Look, green: string, way: number, long: number, curl: boolean) {
  const [cos, sin] = [Math.cos(way), Math.sin(way)];
  const end: Dot = [cos * long, sin * long];
  pen.limb(green, 0.034, [0, 0], [cos * long * 0.5, sin * long * 0.5 + 0.02], end);
  const r = 0.112;
  const c: Dot = [end[0] + cos * r * 0.7, end[1] + sin * r * 0.7];
  const hair = contrastingColor(look.mist, [look.red, look.ink], 1.4);
  const n = 12;
  const tips: Dot[] = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * TAU + way;
    const far = r * (1.62 + 0.2 * Math.sin(i * 2.7));
    return [c[0] + Math.cos(a) * far, c[1] + Math.sin(a) * far];
  });
  for (const tip of tips) pen.line(hair, 0.02, c, tip);
  pen.ball(green, c[0], c[1], r, r * 0.84, way);
  if (curl) {
    pen.ctx.beginPath();
    for (let i = 0; i <= 20; i++) pen.ctx.lineTo(c[0] + Math.cos(way + i * 0.5) * r * 0.86 * (1 - i / 23), c[1] + Math.sin(way + i * 0.5) * r * 0.74 * (1 - i / 23));
    pen.ctx.lineWidth = 0.02;
    pen.ctx.strokeStyle = lerpColor(green, look.ink, 0.5);
    pen.ctx.stroke();
  } else {
    for (let i = 0; i < 7; i++) {
      const [x, y] = [c[0] + Math.cos(i * 2.4) * r * 0.62 * Math.sqrt(i / 6), c[1] + Math.sin(i * 2.4) * r * 0.5 * Math.sqrt(i / 6)];
      pen.line(hair, 0.013, [x, y], [x + 0.012, y - 0.034]);
      pen.disc(look.dew, x + 0.012, y - 0.04, 0.017);
    }
  }
  for (const [x, y] of tips) {
    pen.ball(look.dew, x, y, 0.0185, 0.0205, 0, 0.007);
    pen.disc(look.pale, x - 0.006, y - 0.007, 0.0075);
  }
}

/** Hooded tube with a forked tongue, about one unit high. Tube and hood are one shape that overhangs only at the front. */
function drawCobra(pen: Pen, look: Look, skin: Skin, tall: number, lean: number) {
  const body = lerpColor(skin.body, look.green, 0.6);
  const vein = contrastingColor(body, [look.red, lerpColor(body, look.ink, 0.5)], 1.4);
  const on = (x: number, y: number): Dot => [x + lean * 0.7 * (y / -tall) ** 2, y];
  const top = -tall * 0.95;
  const front: Dot[] = [on(0.215, top + 0.105), on(0.1, top + 0.09), on(0.082, top + 0.19), on(0.056, -tall * 0.4), on(0.03, 0.02)];
  const outline: Dot[] = [on(-0.03, 0.02), on(-0.05, -tall * 0.4), on(-0.096, top + 0.2), on(-0.138, top + 0.02), on(-0.09, top - 0.12), on(0.05, top - 0.175), on(0.19, top - 0.115), on(0.262, top + 0.01), ...front];
  pen.blob(body, outline);
  pen.clip((c) => through(c, outline, true), () => {
    pen.blob(lerpColor(body, look.ink, 0.2), [on(0.03, 0.03), on(0.02, -tall * 0.4), on(0.03, top + 0.2), on(0.06, top + 0.07), on(0.26, top + 0.06), on(0.3, top + 0.2), on(0.12, 0.03)], 0);
    for (const v of [-0.6, 0, 0.55]) pen.line(vein, 0.011, on(v * 0.03, 0), on(v * 0.05, -tall * 0.4), on(v * 0.085, top + 0.2), on(v * 0.1 + 0.01, top + 0.02), on(0.1 + v * 0.06, top - 0.1 + v * 0.05), on(0.25, top + 0.03 + v * 0.03));
    // Thin windows on the back of the hood let light in
    for (const [x, y, size] of [[-0.095, 0.02, 1], [-0.06, -0.07, 1.25], [0.02, -0.125, 1.15], [0.1, -0.12, 1], [0.175, -0.08, 0.9], [-0.02, -0.02, 1.2], [0.055, -0.055, 1.1], [0.13, -0.03, 0.85], [-0.07, 0.1, 0.85], [-0.012, 0.075, 0.8], [-0.055, 0.19, 0.6]]) {
      const [wx, wy] = on(x, top + y);
      pen.disc(lerpColor(body, look.pale, 0.72), wx, wy, 0.021 * size, 0.026 * size);
    }
  });
  // The tongue: two long lobes that hang from the mouth like a moustache
  const mouth = on(0.165, top + 0.09);
  pen.ball(look.throat, mouth[0], mouth[1], 0.058, 0.024, 0.06, 0.008);
  for (const [dx, dy] of [[-0.065, 0.27], [0.135, 0.24]]) {
    pen.blob(look.red, [[mouth[0] - 0.028, mouth[1]], [mouth[0] + dx * 0.34 - 0.036, mouth[1] + dy * 0.5], [mouth[0] + dx, mouth[1] + dy], [mouth[0] + dx * 0.5 + 0.044, mouth[1] + dy * 0.46], [mouth[0] + 0.032, mouth[1]]]);
    pen.line(lerpColor(look.red, look.pale, 0.45), 0.01, mouth, [mouth[0] + dx * 0.42, mouth[1] + dy * 0.5], [mouth[0] + dx * 0.86, mouth[1] + dy * 0.86]);
  }
}

// ── Whole plants, each on y = 0 and about one unit high ─────────────────────

const leafShape = (long: number, wide: number, bend: number): Dot[] => [[0, 0], [long * 0.3, -wide + bend * 0.3], [long * 0.72, -wide * 0.8 + bend * 0.8], [long, bend], [long * 0.72, wide * 0.7 + bend * 0.8], [long * 0.3, wide + bend * 0.3]];

function drawBlade(pen: Pen, look: Look, color: string, x: number, y: number, long: number, wide: number, bend: number, turn: number, mirror: boolean) {
  pen.at(x, y, 1, (p) => {
    p.blob(color, leafShape(long, wide, bend));
    p.line(lerpColor(color, look.pale, 0.45), 0.013, [0, 0], [long * 0.5, bend * 0.5], [long * 0.94, bend * 0.96]);
    for (const t of [0.3, 0.5, 0.7]) for (const side of [-1, 1]) p.line(lerpColor(color, look.ink, 0.28), 0.009, [long * t, bend * t], [long * (t + 0.13), bend * (t + 0.1) + side * wide * 0.72]);
  }, turn, mirror);
}

function drawPlant(pen: Pen, look: Look, kind: number, skin: Skin, traps: number, guests: boolean, rand: Rand) {
  const r = rolls(rand, 14);
  const { green } = look;
  const second = lerpColor(green, look.gold, 0.3);
  if (kind === 0) {
    // Climber: every leaf ends in a tendril, and every tendril in a pitcher
    pen.limb(lerpColor(green, look.ink, 0.25), 0.036, [-0.05, 0.04], [0.02, -0.3], [-0.03, -0.62], [0.02, -1.08]);
    const seats: [number, number, number, number][] = [[-0.52, -0.02, -0.5, 0.7], [0.42, -0.05, -0.62, 0.66], [-0.56, -0.62, -0.92, 0.42], [0.6, -0.68, -1.04, 0.42], [0.04, -0.78, -1.04, 0.36]];
    const count = clamp(Math.round(traps * 0.72), 2, 5);
    seats.slice(0, count).reverse().forEach(([x, foot, from, size], back) => {
      const i = count - 1 - back;
      const side = i === 4 ? 1 : Math.sign(x);
      const tip: Dot = [x * 0.8 + side * 0.16, from + 0.05];
      if (i < 4) {
        pen.line(lerpColor(green, look.ink, 0.6), 0.034, tip, [tip[0] + side * 0.14, mix(from, foot, 0.4)], [x + side * size * 0.24, foot + 0.05], [x + size * 0.13, foot]);
        pen.line(second, 0.02, tip, [tip[0] + side * 0.14, mix(from, foot, 0.4)], [x + side * size * 0.24, foot + 0.05], [x + size * 0.13, foot]);
      }
      drawBlade(pen, look, i % 2 ? green : lerpColor(green, look.ink, 0.12), 0, from, Math.abs(tip[0]) + 0.02, 0.085, 0.05, 0, side < 0);
      const guest = i === 1 ? (r[0] < 0.55 ? 1 : 2) : i === 0 && r[1] < 0.4 ? 2 : 0;
      pen.at(x, foot, size, (p) => drawPitcher(p, look, i % 2 ? skin : { ...skin, body: lerpColor(skin.body, look.gold, 0.18) }, i === 0 ? r[2] < 0.75 : r[2] >= 0.75 && i === 1, guests ? guest : 0, rand), 0, false, 0.02);
    });
  } else if (kind === 1) {
    for (const [x, long] of [[-0.05, -0.34], [0.05, 0.36], [-0.02, -0.22]]) pen.blob(green, [[x, 0.03], [x + long * 0.4, -0.2], [x + long, -0.3], [x + long * 0.55, -0.1]]);
    const all: [number, number, number][] = [[0.3, 0.52, 0.12], [-0.33, 0.58, -0.12], [0.16, 0.72, 0.09], [-0.17, 0.8, -0.05], [0.42, 0.36, 0.1], [0.02, 0.62, 0.04], [-0.44, 0.38, -0.1]];
    const order = all.slice(0, traps).sort((a, b) => b[1] - a[1]);
    for (const [x, tall, lean] of order) pen.at(x * 0.7, 0, 1, (p) => drawTrumpet(p, look, skin, tall, lean * 1.6));
    // Nodding flower
    pen.limb(green, 0.018, [0.02, 0], [0.05, -0.6], [0.12, -0.96], [0.2, -0.94]);
    for (const a of [2.5, 1.95, 1.2, 0.65]) pen.blob(look.red, [[0.2, -0.93], [0.2 + Math.cos(a) * 0.07 - 0.03, -0.93 + Math.sin(a) * 0.07], [0.2 + Math.cos(a) * 0.15, -0.93 + Math.sin(a) * 0.15], [0.2 + Math.cos(a) * 0.07 + 0.03, -0.93 + Math.sin(a) * 0.07]]);
  } else if (kind === 2) {
    // Snap traps on winged stalks
    const seats: [number, number, number][] = [[-0.36, -0.46, 0.46], [0.34, -0.6, 0.5], [-0.05, -0.2, 0.36], [0.02, -0.86, 0.36], [0.52, -0.2, 0.32], [-0.56, -0.12, 0.3], [-0.4, -0.86, 0.28]];
    const shown = seats.slice(0, traps).map((seat, i) => ({ seat, i })).sort((a, b) => a.seat[1] - b.seat[1]);
    for (const { seat: [x, y], i } of shown) {
      const mid: Dot = [x * 0.62, y * 0.46];
      pen.poly(i % 2 ? green : second, [[-0.02, 0.03], [mid[0] - 0.05, mid[1] - 0.02], [mix(mid[0], x, 0.55) - 0.045, mix(mid[1], y, 0.55)], [x, y], [mix(mid[0], x, 0.55) + 0.05, mix(mid[1], y, 0.55) + 0.02], [mid[0] + 0.06, mid[1] + 0.03], [0.03, 0.03]]);
      pen.line(lerpColor(green, look.pale, 0.4), 0.012, [0, 0], mid, [x, y]);
    }
    for (const { seat: [x, y, size], i } of shown) pen.at(x, y, size, (p) => drawSnap(p, look, i % 2 ? second : green, i === 2 || (i > 3 && r[i] < 0.5), guests && i === 1 ? 1 : 0), x * 0.5 + (r[i + 4] - 0.5) * 0.2, false, 0.026);
  } else if (kind === 3) {
    // Sundew
    const count = traps + 3;
    pen.limb(lerpColor(green, look.red, 0.3), 0.02, [0, 0], [-0.03, -0.5], [0.06, -0.92], [0.16, -0.96]);
    for (const [x, y] of [[0.03, -0.82], [0.1, -0.94], [0.18, -0.93]]) {
      for (let k = 0; k < 5; k++) pen.disc(look.violet, x + Math.cos(k * 1.257) * 0.034, y + Math.sin(k * 1.257) * 0.034, 0.028);
      pen.disc(look.gold, x, y, 0.017);
    }
    for (let i = 0; i < count; i++) {
      const u = count === 1 ? 0.5 : ((i * 2) % count + (count % 2 === 0 && i * 2 >= count ? 1 : 0)) / (count - 1);
      const way = -Math.PI * mix(0.03, 0.97, u);
      drawSticky(pen, look, i % 2 ? second : green, way, 0.26 + 0.24 * (i % 2) + 0.06 * r[i % 14] + 0.1 * Math.sin(u * Math.PI), r[(i + 5) % 14] < 0.2);
    }
  } else if (kind === 4) {
    // Cobra lilies
    for (const long of [-0.3, 0.34]) pen.blob(green, [[0, 0.03], [long * 0.4, -0.22], [long, -0.3], [long * 0.55, -0.08]]);
    const all: [number, number, number][] = [[0.2, 0.62, 0.1], [-0.22, 0.84, -0.06], [-0.4, 0.5, -0.12], [0.02, 1, 0.02], [0.4, 0.42, 0.12], [-0.06, 0.4, 0], [0.32, 0.86, 0.1]];
    for (const [x, tall, lean] of all.slice(0, Math.max(2, traps - 1)).sort((a, b) => b[1] - a[1])) pen.at(x * 0.86, 0, 1, (p) => drawCobra(p, look, skin, tall, lean), 0, x < 0);
  } else {
    // Butterwort: a flat star of buttery leaves with violet flowers
    const butter = lerpColor(second, look.pale, 0.3);
    for (const [x, tall] of [[-0.12, 0.62], [0.14, 0.8], [0.02, 0.98]].slice(0, 1 + Math.round(traps / 3))) {
      pen.limb(lerpColor(green, look.ink, 0.15), 0.018, [x * 0.2, -0.08], [x * 0.7, -tall * 0.5], [x, -tall + 0.04]);
      for (const [a, long] of [[-2.7, 0.14], [-0.45, 0.14], [2.3, 0.17], [0.85, 0.17], [1.57, 0.2]]) pen.blob(look.violet, [[x, -tall], [x + Math.cos(a - 0.36) * long * 0.8, -tall + Math.sin(a - 0.36) * long * 0.8], [x + Math.cos(a) * long, -tall + Math.sin(a) * long], [x + Math.cos(a + 0.36) * long * 0.8, -tall + Math.sin(a + 0.36) * long * 0.8]]);
      pen.ball(look.pale, x, -tall, 0.034, 0.034);
    }
    const count = traps + 4;
    for (let i = 0; i < count; i++) {
      const u = i / (count - 1);
      const way = -Math.PI * mix(-0.06, 1.06, i % 2 ? 1 - u / 2 : u / 2);
      const long = 0.3 + 0.13 * Math.abs(Math.cos(way));
      pen.at(0, -0.04, 1, (p) => {
        p.blob(i % 3 ? butter : lerpColor(butter, look.green, 0.3), [[0, -0.02], [long * 0.4, -0.1], [long * 0.86, -0.085], [long, 0], [long * 0.86, 0.085], [long * 0.4, 0.1], [0, 0.02]]);
        p.line(lerpColor(butter, look.ink, 0.3), 0.012, [0.04, 0], [long * 0.8, 0]);
        for (const [t, v] of [[0.36, -0.045], [0.55, 0.05], [0.72, -0.04], [0.82, 0.03]]) {
          p.ball(look.dew, long * t, v, 0.017, 0.017, 0, 0.006);
        }
      }, way);
    }
    if (guests) pen.at(0.27, -0.17, 0.2, (p) => drawInsect(p, look, 3, look.red, look.red, false));
  }
}

/** The snail has seen it all and holds up a sign. One unit long, on y = 0. */
function drawSnail(pen: Pen, look: Look, shell: string) {
  const foot = lerpColor(shell, look.pale, 0.62);
  pen.limb(lerpColor(look.gold, look.ink, 0.45), 0.05, [0.34, -0.14], [0.36, -0.86]);
  const sign: Dot[] = [[0.36, -1.52], [0.72, -0.88], [0, -0.88]];
  pen.poly(look.red, sign);
  pen.poly(look.pale, [[0.36, -1.34], [0.58, -0.96], [0.14, -0.96]], 0);
  // On it: a pitcher, with its lid open
  pen.poly(look.ink, [[0.29, -1.12], [0.43, -1.12], [0.42, -1], [0.3, -1]], 0);
  pen.line(look.ink, 0.045, [0.28, -1.13], [0.3, -1.19], [0.4, -1.21]);
  pen.blob(foot, [[-0.62, 0], [-0.2, -0.13], [0.36, -0.16], [0.5, -0.46], [0.74, -0.42], [0.74, -0.08], [0.4, 0.02]]);
  for (const x of [0.54, 0.7]) {
    pen.limb(foot, 0.04, [x, -0.42], [x + 0.04, -0.66]);
    pen.ball(look.pale, x + 0.04, -0.68, 0.06, 0.06);
    pen.disc(look.ink, x + 0.055, -0.68, 0.03);
  }
  pen.line(lerpColor(foot, look.ink, 0.7), 0.03, [0.58, -0.24], [0.65, -0.27], [0.72, -0.24]);
  pen.ball(shell, -0.08, -0.4, 0.4, 0.37);
  pen.ctx.beginPath();
  for (let i = 0; i <= 30; i++) pen.ctx.lineTo(-0.08 + Math.cos(i * 0.42) * 0.35 * (1 - i / 32), -0.4 + Math.sin(i * 0.42) * 0.32 * (1 - i / 32));
  pen.ctx.lineWidth = 0.055;
  pen.ctx.strokeStyle = contrastingColor(shell, [look.pale, look.ink], 1.5);
  pen.ctx.stroke();
}

function drawFern(pen: Pen, color: string, vein: string) {
  for (const [dx, h] of [[-0.72, 0.5], [-0.34, 0.86], [0.05, 1], [0.42, 0.82], [0.76, 0.46]]) {
    const spine = (t: number): Dot => [dx * t, -h * Math.sin(t * 1.75)];
    pen.form(color, (c) => {
      for (let i = 1; i < 10; i++) {
        const [x, y] = spine(i / 10);
        const long = 0.17 * (1 - i / 12);
        for (const side of [-1, 1]) {
          const turn = side * 0.45 + dx * 0.8;
          c.moveTo(x + side * long * 0.6 + Math.cos(turn) * long, y - long * 0.2 + Math.sin(turn) * long);
          c.ellipse(x + side * long * 0.6, y - long * 0.2, long, long * 0.34, turn, 0, TAU);
        }
      }
    });
    pen.line(vein, 0.018, spine(0), spine(0.5), spine(1));
  }
}

// scheme-mode: semantic — mist and moss from the background, leaves, pitchers, hairs and flowers by hue
export const pitcherPlantJungle: PatternGenerator = {
  name: 'pitcher-plant-jungle',
  displayName: 'Pitcher Plant Jungle',
  description:
    'A jungle of insect-eating plants: pitchers with lids and a pool inside, trumpet pitchers, cobra lilies, snapping flytraps and sundews with sticky drops, with careless flies, a frog that steals and a snail that warns. Carnivorous, nepenthes.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plantSize = getParam(options, paramDefs, 'plantSize');
    const traps = getParam(options, paramDefs, 'traps');
    const insects = getParam(options, paramDefs, 'insects');
    // Plants shrink more slowly than the slider grows, so drops and teeth stay visible. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.72 * getOversampleScale(options);
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.9, 0.52, 0.72] : [0.12, 0.5, 0.3]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const paint = paintBox(brights, bg);
    const [red, gold, plain, blue, violet] = [paint(355, 0.2), paint(46, 0), paint(125, 0.45), paint(212, 0.6), paint(300, 0.3)];
    const mist = single ? lerpColor(bg, ink, night ? 0 : 0.06) : lerpColor(bg, plain, night ? 0.16 : 0.2);
    const green = contrastingColor(mist, [plain, lerpColor(plain, night ? pale : ink, 0.3)], 1.7);
    const look: Look = {
      ink,
      pale,
      mist,
      green,
      gold,
      red,
      violet,
      throat: lerpColor(lerpColor(red, ink, 0.72), ink, 0.2),
      pool: lerpColor(blue, pale, 0.3),
      dew: lerpColor(pale, blue, 0.24),
      brights,
    };
    const skins: Skin[] = [
      [lerpColor(green, gold, 0.55), red, red],
      [lerpColor(red, pale, 0.22), lerpColor(red, ink, 0.45), gold],
      [lerpColor(violet, pale, 0.18), lerpColor(violet, ink, 0.45), lerpColor(red, pale, 0.2)],
      [lerpColor(gold, pale, 0.24), red, lerpColor(red, ink, 0.25)],
      [lerpColor(green, pale, 0.42), lerpColor(red, ink, 0.2), gold],
    ].map(([body, vein, rim]) => ({
      body: contrastingColor(mist, [body, lerpColor(body, night ? pale : ink, 0.32)], 1.35),
      vein: contrastingColor(body, [vein, lerpColor(body, ink, 0.5)], 1.4),
      rim: contrastingColor(body, [rim, lerpColor(body, ink, 0.45), pale], 1.35),
    }));
    const [slideX, slideY, firstKind, firstSkin, snailAt] = rolls(place(0), 5);

    ctx.fillStyle = mist;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0042);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const visible = pictureTest({ width, height }, { unit });
    const rows = Math.ceil(halfY / ROW) + 1;
    const cols = Math.ceil(halfX / SLOT) + 2;

    for (let row = -rows; row <= rows; row++) {
      const floor = (row + 0.86 + (slideY - 0.5) * 0.2) * ROW;
      const [wave, slide] = rolls(place(1, row), 2);
      const crest = (x: number) => floor - 0.018 * Math.sin(x * 4 + wave * TAU) - 0.01 * Math.sin(x * 9 + wave * 7);

      // Giant leaves in the mist behind this row
      for (let i = -cols * 2; i <= cols * 2; i++) {
        const [u, v, size, turn, tone, shape] = rolls(place(2, row, i), 6);
        const x = (i + u) * 0.23;
        const y = floor - 0.12 - v * 0.34;
        if (!visible(x, y, 0.3)) continue;
        const color = lerpColor(mist, plain, (night ? 0.16 : 0.16) + tone * 0.14);
        const vein = lerpColor(color, mist, 0.5);
        pen.at(x, floor + 0.02, 1, (p) => {
          const long = floor - y + 0.12;
          if (shape < 0.5) {
            p.blob(color, [[0, 0], [-0.07 - size * 0.03, -long * 0.42], [-0.045, -long * 0.8], [0, -long], [0.05, -long * 0.78], [0.075 + size * 0.03, -long * 0.4]], 0);
            p.line(vein, 0.006, [0, 0], [0.004, -long * 0.5], [0, -long * 0.94]);
            for (let k = 1; k < 7; k++) for (const side of [-1, 1]) p.line(vein, 0.0036, [0, -long * k * 0.12], [side * 0.06, -long * (k * 0.12 + 0.13)]);
          } else {
            p.line(color, 0.012, [0, 0], [0.01, -long * 0.6], [0, -long]);
            for (let k = 0; k < 9; k++) {
              const a = -Math.PI / 2 + (k - 4) * 0.42;
              p.blob(color, [[0, -long * 0.8], [Math.cos(a - 0.12) * 0.09, -long * 0.8 + Math.sin(a - 0.12) * 0.09], [Math.cos(a) * 0.17, -long * 0.8 + Math.sin(a) * 0.17], [Math.cos(a + 0.12) * 0.09, -long * 0.8 + Math.sin(a + 0.12) * 0.09]], 0);
            }
          }
        }, (turn - 0.5) * 0.9);
      }

      // Moss bank that fades into the mist for the next row
      const moss = lerpColor(lerpColor(plain, gold, 0.16), night ? ink : mist, night ? 0.45 : 0.28);
      for (const [dy, by] of [[0, 0], [0.05, 0.4], [0.1, 0.7], [0.16, 1]]) {
        ctx.beginPath();
        ctx.moveTo(-halfX - 0.1, floor + ROW * 1.4);
        for (let x = -halfX - 0.1; x <= halfX + 0.12; x += 0.02) ctx.lineTo(x, crest(x) + dy + 0.008 * Math.sin(x * 40 + dy * 90));
        ctx.lineTo(halfX + 0.12, floor + ROW * 1.4);
        if (dy === 0) {
          ctx.lineWidth = Math.max(0.008, 1.1 / unit);
          ctx.strokeStyle = lerpColor(moss, ink, 0.7);
          ctx.stroke();
        }
        ctx.fillStyle = lerpColor(moss, mist, by);
        ctx.fill();
      }

      // Large and middle plants take turns; ferns and small rosettes fill the gaps.
      const order: (() => void)[] = [];
      for (let i = -cols; i <= cols; i++) {
        const own = place(3, row, i);
        const [u, tone, flip, sizeRoll, guest, small, extra, extraTone] = rolls(own, 8);
        const x = (i + (slideX - 0.5) + slide * 0.7 + (u - 0.5) * 0.14) * SLOT;
        const large = mod(i + row, 2) === 0;
        const turn = Math.floor(firstKind * 6) + ((i + (large ? 0 : 1)) >> 1) + row * 2;
        const kind = large ? LARGE[mod(turn, LARGE.length)] : MIDDLE[mod(turn, MIDDLE.length)];
        const skin = skins[mod(Math.floor(firstSkin * 5) + i * 2 + row + Math.floor(tone * 2), 5)];
        const size = (large ? 0.445 : 0.34) * (kind === 5 ? 0.86 : 1) * (0.95 + sizeRoll * 0.1) * plantSize;
        const gapX = x + SLOT * 0.5;
        if (visible(gapX, floor - 0.1, 0.3)) {
          order.push(() => {
            const y = crest(gapX) + 0.012;
            const leafy = lerpColor(green, extraTone < 0.5 ? ink : gold, 0.2);
            if (mod(i + Math.floor(snailAt * 7) + row * 3, 7) === 0) pen.at(gapX, y + 0.03, 0.105, (p) => drawSnail(p, look, contrastingColor(moss, [pick(brights, extraTone), gold, pale], 1.35)), 0, flip < 0.5, 0.036);
            else if (extra < 0.42) pen.at(gapX, y, 0.14 + small * 0.05, (p) => drawFern(p, leafy, lerpColor(leafy, ink, 0.45)), 0, false, 0.025);
            else if (extra < 0.72) pen.at(gapX, y + 0.012, 0.17, (p) => drawPlant(p, look, extra < 0.58 ? 5 : 3, skin, 4, false, own), 0, flip < 0.5, 0.022);
            else for (const [dx, s] of [[-0.05, 0.12], [0.045, 0.15]]) pen.at(gapX + dx, y + 0.015, s, (p) => drawPitcher(p, look, skins[mod(i + row + 2, 5)], false, 0, own), 0, dx > 0, 0.024);
          });
        }
        if (!visible(x, floor - 0.24, 0.42)) continue;
        order.push(() => pen.at(x, crest(x) + 0.02, size, (p) => drawPlant(p, look, kind, skin, traps, guest < 0.35 + insects * 0.65, own), 0, flip < 0.5, 0.0105));
      }
      for (const draw of order) draw();

      // Careless flies with their loops
      const cell = 0.21;
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
        const [u, v, keep, kind, tone, turn, way] = rolls(place(4, row, i), 7);
        const [x, y] = [(i + u) * cell, floor - 0.32 - v * 0.17];
        if (keep > insects * 0.62 || !visible(x, y, 0.15)) continue;
        const color = kind < 0.45 ? lerpColor(violet, ink, 0.2) : kind < 0.65 ? gold : kind < 0.82 ? red : lerpColor(ink, pale, 0.25);
        const type = kind < 0.45 ? 0 : kind < 0.65 ? 2 : kind < 0.82 ? 3 : 4;
        pen.at(x, y, 0.066 + tone * 0.016, (p) => {
          for (let k = 0; k < 11; k++) {
            const t = k / 10;
            p.disc(contrastingColor(mist, [ink, pale], 2), -0.75 - t * 1.5, 0.05 + Math.sin(t * 6.5 + turn * 6) * 0.34 * t, 0.034);
          }
          drawInsect(p, look, type, contrastingColor(mist, [color, lerpColor(color, night ? pale : ink, 0.4)], 1.5), red);
        }, (turn - 0.5) * 0.9, way < 0.5, 0.04);
      }
    }
    ctx.restore();
  },
};
