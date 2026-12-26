import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'eelSize', label: 'Eel Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wiring', label: 'Wiring (tidy to tangled)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'village', label: 'Village (few to many houses)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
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
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 110 ? 7 : 4), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

/** Pixels per short side. Things shrink more slowly than the slider grows, so faces stay readable. */
const unitOf = (short: number, granularity: number, smallest: number) => Math.max(short / (granularity > 1 ? granularity ** 0.64 : granularity), Math.min(short, smallest));
interface Eel {
  main: string;
  belly: string;
  spot: string;
  fin: string;
  design: number;
}

function drawEel(pen: Pen, path: readonly Dot[], half: number, eel: Eel, mood: 'happy' | 'sneeze' | 'calm', glow: string) {
  const { look, ctx } = pen;
  const spots = sampleLimb(path, path.map((_, i) => half * [0.5, 0.72, 0.9, 1][Math.min(3, i)]), pen.pixel > 160 ? 7 : 5);
  const last = spots.length - 1;
  const normals = spots.map((_, i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / far, -(b[0] - a[0]) / far];
  });
  // Whatever side is up is the back
  const flip = path[path.length - 1][0] < path[0][0] ? -1 : 1;
  const on = (i: number, v: number, extra = 0): Dot => {
    const [x, y, r] = spots[i];
    const off = (v * r + Math.sign(v) * extra) * flip;
    return [x + normals[i][0] * off, y + normals[i][1] * off];
  };
  const strip = (from: number, to: number, a: (i: number) => Dot, b: (i: number) => Dot) => polyOf([...range(from, to).map(a), ...range(from, to).reverse().map(b)]);
  const rim = Math.max(pen.rim, 1.2 / pen.pixel);
  const chunk = 3;
  let run = 0;
  const [hx, hy] = path[path.length - 1];
  for (let from = 0; from < last; from += chunk) {
    const to = Math.min(last, from + chunk);
    // Each part starts a little earlier, so that no seam shows, and its ornament comes one part later
    const back = Math.max(0, from - 1);
    const deepBack = Math.max(0, from - 2);
    const finned = (i: number) => (i > last * 0.12 && i < last * 0.86 ? half * (0.62 + 0.16 * Math.sin(i * 2.1)) : 0);
    pen.form(deep(look, eel.fin, 0.6), strip(back, to, (i) => on(i, -1), (i) => on(i, -1, finned(i) + rim)), 0);
    pen.form(eel.fin, strip(deepBack, to, (i) => on(i, -1, rim * 0.5), (i) => on(i, -1, finned(i))), 0);
    pen.form(deep(look, eel.main, 0.72), strip(back, to, (i) => on(i, 1, rim), (i) => on(i, -1, rim)), 0);
    pen.form(eel.main, strip(deepBack, to, (i) => on(i, 1), (i) => on(i, -1)), 0);
    pen.form(eel.belly, strip(deepBack, to, (i) => on(i, -0.42), (i) => on(i, -1)), 0);
    for (let i = Math.max(2, from - 4); i < (to === last ? last : to - 4); i++) {
      run++;
      const [x, y] = on(i, 0.3);
      if (eel.design === 0 && run % 2) {
        pen.disc(eel.spot, x, y, half * 0.42);
        pen.disc(eel.main, x, y, half * 0.18);
      } else if (eel.design === 1) pen.facet(eel.spot, on(i, 0.95), on(Math.min(last, i + 1), 0.3), on(i, -0.3), on(Math.max(0, i - 1), 0.3));
      else if (eel.design === 2 && run % 2) pen.line(eel.spot, half * 0.42, on(i, 0.75), on(i, -0.75));
      else if (eel.design === 3) {
        pen.disc(eel.spot, ...on(i, 0.62), half * 0.2);
        if (run % 2) pen.disc(eel.spot, ...on(i, 0.02), half * 0.26);
      } else if (eel.design === 4) pen.facet(eel.spot, on(i, 1), on(Math.min(last, i + 1), 1), on(i, run % 2 ? -0.1 : 0.4));
    }
    if (pen.pixel > 130) pen.line(withAlpha(look.pale, 0.35), half * 0.14, ...range(deepBack, to).map((i) => on(i, 0.78)));
  }
  const [px, py] = spots[Math.max(0, last - 2)];
  const turn = Math.atan2(hy - py, (hx - px) * flip) * 0.6;
  pen.at(hx, hy, half, (p) => {
    const head = blobOf([[-0.9, -0.5], [-0.3, -1.25], [0.75, -1.2], [1.7, -0.5], [1.8, 0.3], [1.1, 1], [-0.1, 1.15], [-0.9, 0.7]]);
    p.form(eel.main, head);
    p.clip(head, () => {
      p.disc(eel.belly, 0.9, 1.1, 1.5, 0.8);
      p.disc(eel.spot, -0.45, -0.75, 0.24);
      p.disc(eel.spot, 0.2, -1.05, 0.2);
    });
    for (const [x, y] of [[0.42, -0.36], [1.24, -0.32]]) {
      if (mood === 'sneeze') p.line(look.ink, 0.16, [x - 0.22, y - 0.2], [x + 0.14, y], [x - 0.22, y + 0.2]);
      else {
        p.ball(look.pale, x, y, 0.36, 0.38, 0, 0.07);
        p.disc(look.ink, x + 0.07, y + 0.03, 0.2, 0.23);
        p.disc(look.pale, x + 0.14, y - 0.06, 0.07);
      }
    }
    if (mood === 'sneeze') {
      p.ball(deep(look, eel.belly, 0.75), 1.3, 0.42, 0.25, 0.22, 0, 0.06);
      const puff = light(look, glow, 0.45);
      for (const [x, y, r] of [[2.4, 0.5, 0.42], [3.1, 0.1, 0.6], [3.2, 1.0, 0.55], [4.1, 0.55, 0.75], [5.0, 0.0, 0.42], [5.1, 1.05, 0.5]]) p.ball(puff, x, y, r, r * 0.86, 0, 0.09);
    } else p.stroke(look.ink, 0.12, (c) => c.arc(0.95, 0.22, mood === 'happy' ? 0.42 : 0.3, 0.12 * Math.PI, 0.88 * Math.PI));
    for (const x of [-0.12, 1.62]) p.disc(withAlpha(glow, 0.75), x, 0.2, 0.24, 0.18);
  }, turn * flip, flip < 0, 0.13);
  // The tail holds a plug
  const [tx, ty] = path[0];
  pen.at(tx, ty, half, (p) => {
    p.disc(withAlpha(glow, 0.22), 0, 0, 2.4);
    p.disc(withAlpha(glow, 0.24), 0, 0, 1.6);
    for (const s of [-0.35, 0.35]) p.line(look.pale, 0.26, [s, -0.4], [s, -1.5]);
    p.box(look.pale, -0.72, -0.62, 1.44, 1.2, 0.35, 0.14);
    p.line(eel.spot, 0.24, [-0.5, 0.02], [0.5, 0.02]);
  });
  ctx.lineCap = 'round';
}

// ── Cables ─────────

function drawCable(pen: Pen, color: string, width: number, points: readonly Dot[], round: number) {
  const trace: Trace = (c) => {
    c.moveTo(...points[0]);
    for (let i = 1; i < points.length - 1; i++) c.arcTo(...points[i], ...points[i + 1], round);
    c.lineTo(...points[points.length - 1]);
  };
  pen.stroke(deep(pen.look, color, 0.75), width + Math.max(0.012, 2 / pen.pixel), trace);
  pen.stroke(color, width, trace);
}

/** A cable in smooth bows, with a loop where `loops` says so */
function hangCable(pen: Pen, color: string, width: number, from: Dot, to: Dot, sag: number, loops: number) {
  const points: Dot[] = [];
  const steps = 14 + loops * 10;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const [x, y] = between(from, to, t);
    const a = t * TAU * loops;
    const r = 0.045 * Math.min(1, loops) * Math.sin(t * Math.PI);
    points.push([x + Math.sin(a) * r, y + sag * 4 * t * (1 - t) + (1 - Math.cos(a)) * r]);
  }
  const trace: Trace = (c) => traceSmooth(c, points, false);
  pen.stroke(deep(pen.look, color, 0.75), width + Math.max(0.012, 2 / pen.pixel), trace);
  pen.stroke(color, width, trace);
}

function drawGlow(pen: Pen, glow: string, x: number, y: number, r: number) {
  for (const [k, alpha] of [[1, 0.13], [0.72, 0.16], [0.46, 0.2]]) pen.disc(withAlpha(glow, alpha), x, y, r * k);
}

function drawBulb(pen: Pen, x: number, y: number, r: number, glow: string, state: 'on' | 'off') {
  const { look } = pen;
  if (state === 'on') drawGlow(pen, glow, x, y, r * 3.4);
  const glass = blobOf([[x, y - r * 0.9], [x + r * 0.5, y - r * 0.55], [x + r, y + r * 0.35], [x + r * 0.6, y + r * 1.05], [x, y + r * 1.25], [x - r * 0.6, y + r * 1.05], [x - r, y + r * 0.35], [x - r * 0.5, y - r * 0.55]]);
  pen.form(state === 'on' ? light(look, glow, 0.35) : lerpColor(look.ink, look.pale, 0.42), glass);
  if (state === 'on') pen.disc(look.pale, x - r * 0.2, y + r * 0.3, r * 0.42, r * 0.5);
  else for (const s of [-1, 1]) pen.line(glow, r * 0.22, [x + s * r * 1.5, y - r * 0.2], [x + s * r * 2.1, y - r * 0.6]);
  pen.box(lerpColor(look.ink, look.pale, 0.3), x - r * 0.45, y - r * 1.3, r * 0.9, r * 0.6, r * 0.15);
}

// ── The people of the village: otters, 0.4 high, feet on y = 0, they look to the right ─────────

interface Otter {
  coat: string;
  mark: string;
  dark: boolean;
  sits?: boolean;
  hand?: Dot;
  hat?: boolean;
  shut?: boolean;
}

function drawOtter(pen: Pen, x: number, y: number, { coat, mark, dark, sits = false, hand = [0.13, -0.15], hat = false, shut = false }: Otter, mirror = false) {
  const { look } = pen;
  const fur = toned(look, near(look, 25, 0.4), dark ? 0.32 : 0.44);
  const muzzle = lerpColor(fur, look.pale, 0.62);
  const up = sits ? 0.045 : 0;
  pen.at(x, y, 1, (p) => {
    p.limb(fur, [[-0.05, -0.05], [-0.13, -0.02], [-0.19, -0.05]], [0.026, 0.02, 0.008]);
    if (sits) p.limb(fur, [[0, -0.04], [0.09, -0.05], [0.12, 0.0]], [0.034, 0.028, 0.022]);
    else for (const s of [-0.035, 0.04]) p.limb(fur, [[s, -0.05], [s + 0.004, -0.01], [s + 0.03, -0.006]], [0.026, 0.018, 0.015]);
    p.form(coat, blobOf([[-0.05, -0.23 + up], [0.05, -0.23 + up], [0.085, -0.12 + up], [0.08, -0.035], [0, -0.02], [-0.085, -0.035], [-0.08, -0.12 + up]]));
    for (const k of [0, 1]) p.line(mark, 0.016, [-0.07, -0.13 + k * 0.045 + up], [0.075, -0.13 + k * 0.045 + up]);
    p.limb(coat, [[0.0, -0.19 + up], [hand[0] * 0.55, hand[1] * 0.6 - 0.05 + up], [hand[0], hand[1] + up]], [0.027, 0.023, 0.02]);
    p.ball(fur, hand[0], hand[1] + up, 0.021);
    for (const s of [-1, 1]) p.ball(fur, 0.015 + s * 0.092, -0.305 + up, 0.016, 0.018);
    p.ball(fur, 0.015, -0.285 + up, 0.1, 0.073);
    p.form(muzzle, blobOf([[-0.065, -0.262 + up], [-0.01, -0.285 + up], [0.045, -0.302 + up], [0.09, -0.285 + up], [0.108, -0.262 + up], [0.08, -0.222 + up], [-0.02, -0.22 + up]]), 0);
    p.form(look.ink, blobOf([[0.027, -0.298 + up], [0.068, -0.298 + up], [0.048, -0.274 + up]]), 0);
    if (p.pixel > 90) for (const k of [-1, 0, 1]) {
      p.line(look.pale, 0.005, [0.085, -0.262 + up + k * 0.006], [0.15, -0.262 + up + k * 0.022]);
      p.line(look.pale, 0.005, [-0.03, -0.258 + up + k * 0.006], [-0.095, -0.255 + up + k * 0.022]);
    }
    for (const ex of [0.002, 0.075]) {
      if (shut) p.arc(look.ink, 0.008, ex, -0.314 + up, 0.011, 0.1 * Math.PI, 0.9 * Math.PI);
      else p.disc(look.ink, ex, -0.312 + up, 0.01, 0.012);
    }
    p.arc(look.ink, 0.007, 0.046, -0.262 + up, 0.018, 0.15 * Math.PI, 0.85 * Math.PI);
    if (hat) {
      p.form(mark, blobOf([[-0.075, -0.345 + up], [-0.05, -0.41 + up], [0.04, -0.415 + up], [0.08, -0.35 + up]]));
      p.line(coat, 0.018, [-0.085, -0.345 + up], [0.13, -0.345 + up]);
    }
  }, 0, mirror);
}

type Act = 'lamps' | 'kettle' | 'fan' | 'cinema' | 'meter' | 'bench' | 'salon' | 'blink';

interface Paints {
  glow: string;
  wood: string;
  metal: string;
  glass: string;
}

/** What the current does, on a boardwalk at y = 0, from x = -0.12 to 0.5, up to 0.55 high */
function drawAct(pen: Pen, act: Act, a: Otter, b: Otter, { glow, wood, metal, glass }: Paints, own: number) {
  const { look } = pen;
  const post = (x: number, top: number) => {
    pen.box(wood, x - 0.014, -top, 0.028, top, 0.008);
    pen.box(wood, x - 0.03, -0.03, 0.06, 0.03, 0.008);
  };
  if (act === 'lamps' || act === 'blink') {
    post(-0.1, 0.56);
    post(0.46, 0.54);
    const wire = range(0, 10).map((i): Dot => [mix(-0.1, 0.46, i / 10), mix(-0.54, -0.52, i / 10) + 0.2 * (i / 10) * (1 - i / 10)]);
    pen.curve(look.ink, 0.014, wire);
    for (let k = 0; k < 5; k++) {
      const [x, y] = wire[1 + k * 2];
      drawBulb(pen, x, y + 0.045, 0.034, glow, act === 'blink' && k % 2 ? 'off' : 'on');
    }
    drawOtter(pen, 0.08, 0, { ...a, hand: act === 'blink' ? [0.1, -0.26] : [0.13, -0.14] });
    if (act === 'blink') drawOtter(pen, 0.32, 0, { ...b, hand: [0.1, -0.27] }, true);
  } else if (act === 'kettle') {
    pen.box(wood, 0.1, -0.13, 0.32, 0.028, 0.01);
    for (const x of [0.14, 0.38]) pen.line(wood, 0.024, [x, -0.11], [x, -0.005]);
    drawGlow(pen, glow, 0.29, -0.2, 0.24);
    pen.box(metal, 0.21, -0.155, 0.16, 0.026, 0.008);
    pen.stroke(deep(look, metal, 0.5), 0.02, (c) => c.arc(0.29, -0.27, 0.07, Math.PI, TAU));
    pen.limb(a.coat, [[0.35, -0.2], [0.4, -0.23], [0.42, -0.28]], [0.024, 0.016, 0.012]);
    pen.blob(a.coat, [[0.21, -0.17], [0.215, -0.25], [0.29, -0.29], [0.365, -0.25], [0.37, -0.17], [0.29, -0.155]]);
    pen.line(a.mark, 0.018, [0.22, -0.205], [0.36, -0.205]);
    pen.ball(a.mark, 0.29, -0.297, 0.016);
    for (const [x, s] of [[0.44, 1], [0.4, 0.7]]) pen.curve(withAlpha(look.pale, 0.8), 0.018, [[x, -0.31], [x + 0.03 * s, -0.36], [x - 0.01, -0.41], [x + 0.04 * s, -0.47]]);
    pen.box(look.pale, 0.115, -0.175, 0.05, 0.045, 0.012);
    drawOtter(pen, -0.02, 0, { ...b, hand: [0.13, -0.18] });
  } else if (act === 'fan') {
    pen.line(metal, 0.026, [0.38, -0.2], [0.38, -0.02]);
    pen.box(metal, 0.3, -0.03, 0.16, 0.03, 0.012);
    drawGlow(pen, glow, 0.36, -0.3, 0.2);
    pen.ball(light(look, a.coat, 0.6), 0.36, -0.3, 0.115, 0.125, 0, 0.016);
    for (let k = 0; k < 4; k++) {
      const t = k * (Math.PI / 2) + own * 1.5;
      pen.form(a.mark, blobOf([[0.36, -0.3], polar(0.06, t - 0.5, 0.36, -0.3), polar(0.1, t, 0.36, -0.3), polar(0.07, t + 0.55, 0.36, -0.3)]), 0.007);
    }
    pen.ball(look.pale, 0.36, -0.3, 0.022);
    for (const [y, x, long] of [[-0.38, 0.2, 0.15], [-0.31, 0.22, 0.09], [-0.23, 0.2, 0.14]]) pen.curve(look.pale, 0.012, [[x, y], [x - long * 0.5, y + 0.014], [x - long, y - 0.006]]);
    drawOtter(pen, 0.03, 0, { ...b, shut: true, hand: [0.12, -0.24] });
    pen.blob(b.mark, [[0.0, -0.225], [-0.09, -0.26], [-0.19, -0.23], [-0.27, -0.27], [-0.26, -0.215], [-0.17, -0.18], [-0.08, -0.205]]);
  } else if (act === 'cinema') {
    for (const x of [-0.04, 0.4]) post(x, 0.5);
    drawGlow(pen, glow, 0.18, -0.34, 0.36);
    pen.box(wood, -0.07, -0.53, 0.5, 0.33, 0.02);
    const screen: Trace = boxOf(-0.045, -0.505, 0.45, 0.28, 0.012);
    pen.form(light(look, glass, 0.45), screen, 0);
    pen.clip(screen, () => {
      pen.disc(light(look, glow, 0.3), 0.3, -0.43, 0.05);
      pen.form(glass, blobOf([[-0.1, -0.3], [0.05, -0.32], [0.2, -0.295], [0.35, -0.32], [0.5, -0.3], [0.5, -0.1], [-0.1, -0.1]]), 0);
      pen.facet(a.coat, [0.04, -0.32], [0.24, -0.32], [0.2, -0.27], [0.08, -0.27]);
      pen.facet(b.coat, [0.13, -0.47], [0.13, -0.335], [0.22, -0.335]);
      pen.facet(look.pale, [0.12, -0.44], [0.12, -0.335], [0.055, -0.335]);
    });
    // Three heads seen from behind
    for (const [x, k] of [[0.02, 0], [0.19, 1], [0.35, 0]]) {
      const fur = toned(look, near(look, 25, 0.4), k ? 0.44 : 0.32);
      for (const s of [-1, 1]) pen.ball(fur, x + s * 0.058, -0.165, 0.02);
      pen.blob(k ? a.coat : b.coat, [[x - 0.045, -0.09], [x + 0.045, -0.09], [x + 0.085, 0], [x - 0.085, 0]]);
      pen.ball(fur, x, -0.125, 0.072, 0.066);
    }
  } else if (act === 'meter') {
    post(0.34, 0.3);
    pen.box(metal, 0.23, -0.42, 0.22, 0.25, 0.03);
    drawGlow(pen, glow, 0.34, -0.31, 0.2);
    pen.ball(look.pale, 0.34, -0.315, 0.078, 0.078, 0, 0.012);
    for (let k = 0; k < 7; k++) pen.line(look.ink, 0.008, polar(0.054, Math.PI + (k * Math.PI) / 6, 0.34, -0.3), polar(0.066, Math.PI + (k * Math.PI) / 6, 0.34, -0.3));
    pen.line(near(look, 5, 0.48), 0.014, [0.34, -0.3], polar(0.055, Math.PI * (1.2 + own * 0.6), 0.34, -0.3));
    for (const [x, k] of [[0.28, 0], [0.34, 1], [0.4, 0]]) pen.disc(k ? glow : a.coat, x, -0.205, 0.015);
    // The catfish stands on its tail and writes nothing down
    const skin = toned(look, near(look, 210, 0.45), 0.42);
    pen.poly(deep(look, skin, 0.15), [[-0.02, -0.06], [-0.1, 0.0], [-0.02, -0.015], [0.08, 0.0], [0.03, -0.06]]);
    pen.limb(skin, [[0.0, -0.04], [-0.02, -0.14], [0.01, -0.26]], [0.03, 0.072, 0.082]);
    pen.limb(light(look, skin, 0.5), [[0.02, -0.07], [0.02, -0.14], [0.05, -0.21]], [0.012, 0.036, 0.034], 0);
    pen.blob(skin, [[-0.075, -0.32], [0.02, -0.385], [0.12, -0.35], [0.155, -0.29], [0.1, -0.24], [-0.05, -0.24]]);
    pen.arc(look.ink, 0.009, 0.075, -0.31, 0.05, 0.12 * Math.PI, 0.8 * Math.PI);
    for (const x of [0.02, 0.1]) {
      pen.disc(look.pale, x, -0.33, 0.017);
      pen.disc(look.ink, x + 0.005, -0.329, 0.009);
    }
    for (const [ex, ey] of [[0.24, -0.27], [0.2, -0.21], [-0.12, -0.25]]) pen.curve(deep(look, skin, 0.35), 0.01, [[ex > 0 ? 0.13 : -0.04, -0.285], [(ex + 0.06) / 1.4, ey - 0.03], [ex, ey]]);
    pen.blob(a.coat, [[-0.06, -0.36], [-0.035, -0.42], [0.06, -0.43], [0.1, -0.375]]);
    pen.line(a.mark, 0.02, [-0.05, -0.362], [0.15, -0.368]);
    pen.box(wood, 0.06, -0.2, 0.1, 0.12, 0.01);
    pen.box(look.pale, 0.07, -0.185, 0.08, 0.095, 0.006, 0);
    pen.disc(a.coat, 0.11, -0.15, 0.02, 0.014);
    pen.facet(a.coat, [0.125, -0.15], [0.145, -0.165], [0.145, -0.135]);
    pen.limb(skin, [[-0.04, -0.2], [0.0, -0.13], [0.07, -0.13]], [0.022, 0.02, 0.022]);
  } else if (act === 'bench') {
    post(0.4, 0.44);
    drawGlow(pen, glow, 0.4, -0.5, 0.26);
    pen.ball(light(look, glow, 0.4), 0.4, -0.5, 0.062);
    pen.disc(look.pale, 0.385, -0.515, 0.022);
    pen.box(metal, 0.365, -0.45, 0.07, 0.022, 0.008);
    pen.box(wood, -0.1, -0.24, 0.42, 0.03, 0.01);
    pen.box(wood, -0.1, -0.18, 0.42, 0.03, 0.01);
    for (const x of [-0.06, 0.28]) pen.line(wood, 0.022, [x, -0.25], [x, -0.005]);
    drawOtter(pen, 0.0, -0.075, { ...a, sits: true, hand: [0.12, -0.15] });
    drawOtter(pen, 0.22, -0.075, { ...b, sits: true, shut: true, hand: [0.1, -0.14] }, true);
    pen.box(wood, -0.12, -0.1, 0.46, 0.03, 0.01);
  } else {
    // A hairdresser needs much current
    pen.box(a.mark, -0.04, -0.2, 0.045, 0.2, 0.02);
    pen.box(a.mark, -0.04, -0.09, 0.2, 0.05, 0.02);
    pen.line(metal, 0.026, [0.05, -0.05], [0.05, -0.005]);
    drawOtter(pen, 0.07, -0.075, { ...a, sits: true, shut: true, hand: [0.12, -0.13] });
    drawGlow(pen, glow, 0.085, -0.4, 0.22);
    pen.curve(metal, 0.024, [[-0.06, 0], [-0.09, -0.25], [-0.06, -0.47], [0.06, -0.52]]);
    pen.form(b.coat, (c) => {
      c.moveTo(-0.045, -0.35);
      c.bezierCurveTo(-0.05, -0.53, 0.22, -0.53, 0.215, -0.35);
      c.closePath();
    });
    pen.line(b.mark, 0.022, [-0.045, -0.355], [0.215, -0.355]);
    for (const x of [0.03, 0.085, 0.14]) pen.disc(b.mark, x, -0.425, 0.013);
    drawOtter(pen, 0.36, 0, { ...b, hand: [0.13, -0.2] }, true);
    pen.line(metal, 0.012, [0.23, -0.21], [0.19, -0.27]);
  }
}

/** A house on the boardwalk, 0.4 wide, feet on y = 0 */
function drawHouse(pen: Pen, wall: string, roof: string, mark: string, glow: string, wood: string, own: readonly number[]) {
  const { look } = pen;
  const [wide, high] = [0.15 + own[0] * 0.035, 0.24 + own[1] * 0.1];
  pen.box(deep(look, roof, 0.3), wide * 0.35, -high - 0.2, 0.045, 0.14, 0.006);
  pen.box(wall, -wide, -high, wide * 2, high, 0.008);
  for (let k = 1; k < 5; k++) pen.line(deep(look, wall, 0.2), 0.008, [-wide + 0.01, -high * (k / 5)], [wide - 0.01, -high * (k / 5)]);
  const top: Trace = own[2] < 0.5 ? polyOf([[-wide - 0.05, -high], [-wide * 0.6, -high - 0.15], [wide * 0.6, -high - 0.15], [wide + 0.05, -high]]) : blobOf([[-wide - 0.06, -high + 0.012], [-wide * 0.55, -high - 0.09], [0, -high - 0.19], [wide * 0.55, -high - 0.09], [wide + 0.06, -high + 0.012], [0, -high + 0.02]]);
  pen.form(roof, top);
  pen.clip(top, () => {
    for (let r = 0; r < 4; r++) for (let k = -4; k < 5; k++) pen.arc(mark, 0.011, (k + (r % 2) * 0.5) * 0.06, -high - r * 0.045 - 0.008, 0.03, 0, Math.PI);
  });
  const lit = light(look, glow, 0.25);
  // Round window, square window, door
  pen.box(wood, -wide * 0.72, -0.17, 0.085, 0.17, [0.04, 0.04, 0, 0]);
  pen.disc(glow, -wide * 0.72 + 0.066, -0.08, 0.008);
  drawGlow(pen, glow, wide * 0.38, -high * 0.56, 0.13);
  pen.box(lit, wide * 0.38 - 0.05, -high * 0.56 - 0.05, 0.1, 0.1, own[2] < 0.5 ? 0.05 : 0.01, 0.014);
  pen.line(wood, 0.01, [wide * 0.38, -high * 0.56 - 0.045], [wide * 0.38, -high * 0.56 + 0.045]);
  pen.line(wood, 0.01, [wide * 0.38 - 0.045, -high * 0.56], [wide * 0.38 + 0.045, -high * 0.56]);
  if (own[3] < 0.5) {
    // Somebody looks out
    const head: Dot = [wide * 0.38 + 0.004, -high * 0.56 + 0.022];
    const fur = toned(look, near(look, 25, 0.4), 0.36);
    for (const s of [-1, 1]) pen.disc(fur, head[0] + s * 0.024, head[1] - 0.016, 0.008);
    pen.disc(fur, ...head, 0.029, 0.024);
    pen.disc(lerpColor(fur, look.pale, 0.62), head[0], head[1] + 0.008, 0.018, 0.011);
  }
}

/** Swimming lines inside a cell, from the plug to the head */
const SWIMS: readonly (readonly Dot[])[] = [
  [[-0.4, 0.15], [-0.4, 0.23], [-0.3, 0.33], [-0.15, 0.28], [-0.02, 0.18], [0.12, 0.2], [0.21, 0.31], [0.34, 0.28]],
  [[-0.4, 0.15], [-0.4, 0.25], [-0.26, 0.36], [-0.04, 0.34], [0.07, 0.23], [-0.03, 0.15], [-0.13, 0.23], [-0.03, 0.35], [0.16, 0.36], [0.32, 0.24]],
  [[-0.4, 0.15], [-0.38, 0.24], [-0.25, 0.25], [-0.16, 0.16], [-0.05, 0.17], [0.0, 0.29], [0.1, 0.36], [0.22, 0.28], [0.26, 0.17], [0.4, 0.19]],
  [[-0.4, 0.15], [-0.41, 0.26], [-0.32, 0.36], [-0.19, 0.33], [-0.14, 0.21], [-0.02, 0.17], [0.05, 0.27], [0.15, 0.35], [0.31, 0.33]],
];

// scheme-mode: semantic — eels and coats in all colours of the palette, the river in its nearest hue
export const electricEelLamps: PatternGenerator = {
  name: 'electric-eel-lamps',
  displayName: 'Electric Eel Lamps',
  description:
    'Electric eels light the river village. Every eel is plugged into a row of lamps, a kettle, a fan, a hair dryer or a small cinema, while a catfish reads the meter and cables run over the roots. When one eel sneezes, the whole street blinks.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const eelSize = getParam(options, paramDefs, 'eelSize');
    const wiring = getParam(options, paramDefs, 'wiring');
    const village = getParam(options, paramDefs, 'village');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const size = 0.5;
    const stepY = size * 0.98;
    const river = lerpColor(lerpColor(near(look, 225, level(0.36, 0.2)), near(look, 190, level(0.4, 0.2)), 0.4), bg, look.single ? 0.42 : 0.1);
    const wood = toned(look, near(look, 28, 0.45), level(0.36, 0.42));
    const glow = near(look, 47, 0.82);
    const paints: Paints = { glow, wood, metal: lerpColor(lerpColor(ink, pale, 0.66), near(look, 210, 0.6), 0.3), glass: near(look, 205, 0.58) };
    const shift = Math.floor(scene[2] * 8);
    const eels = range(0, 7).map((i): Eel => {
      const main = toned(look, nth(brights, i + shift), (look.single ? [0.72, 0.86, 0.6, 0.8] : [0.62, 0.7, 0.54, 0.76])[i % 4]);
      const others = range(1, brights.length - 1).map((k) => nth(brights, i + shift + k));
      return { main, belly: light(look, main, 0.6), spot: distinct(main, [...others.map((color) => toned(look, color, i % 2 ? 0.3 : 0.4)), ink, pale], 130), fin: distinct(main, [...others.map((color) => toned(look, color, 0.66)), light(look, main, 0.6), ink], 80), design: i % 5 };
    });
    const coatOf = (i: number): Otter => {
      const coat = toned(look, nth(brights, i + shift), [0.6, 0.78, 0.5][wrapIndex(i, 3)]);
      return { coat, mark: distinct(coat, [pale, glow, ink], 110), dark: wrapIndex(i, 2) === 0, hat: wrapIndex(i, 5) === 2 };
    };
    const cables = [near(look, 5, 0.6), light(look, near(look, 160, 0.7), 0.2), near(look, 47, 0.76), light(look, near(look, 300, 0.7), 0.1)];

    pen.flat(river, -w, -h, w * 2, h * 2);
    const rowY = (row: number) => (row + scene[0]) * stepY;
    // Quiet ripples
    const wave = 0.05;
    for (let j = Math.floor(-h / wave) - 1; j <= h / wave + 1; j++) for (let i = Math.floor(-w / 0.34) - 1; i <= w / 0.34 + 1; i++) {
      const own = rolls(place(1, i, j), 4);
      if (own[0] > 0.72) continue;
      const [x, y, long] = [(i + own[1]) * 0.34, (j + own[2]) * wave, 0.05 + own[3] * 0.13];
      pen.curve(own[3] < 0.5 ? light(look, river, level(0.12, 0.1)) : deep(look, river, 0.24), 0.0075, [[x - long, y], [x - long / 3, y - 0.007], [x + long / 3, y + 0.007], [x + long, y]]);
    }

    const ACTS: readonly Act[] = ['lamps', 'kettle', 'cinema', 'bench', 'fan', 'blink', 'meter', 'lamps', 'salon', 'bench', 'cinema'];
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const reach = Math.ceil(w / size) + 1;
    for (let row = r0; row <= r1; row++) {
      const xOf = (q: number) => (q + scene[1] + wrapIndex(row, 2) * 0.42) * size;
      const deck = (x: number) => rowY(row) + Math.sin(x * 1.9 + row * 2.6 + scene[3] * 6) * 0.018;
      const cells = range(-reach, reach);
      if (rowY(row) - size * 0.65 > h || rowY(row) + size * 0.6 < -h) continue;
      const seen = (q: number) => Math.abs(xOf(q)) < w + size * 0.75;
      // Roots that carry the village
      for (const q of cells) {
        const own = rolls(place(2, q, row), 6);
        pen.at(xOf(q), deck(xOf(q)), size, (p) => {
          const bark = lerpColor(wood, river, 0.45);
          for (const [k, x] of [[0, -0.46], [1, -0.02], [2, 0.3]]) for (const s of [-1, 1]) {
            const out = s * (0.09 + own[k] * 0.09);
            p.limb(bark, [[x, 0.0], [x + out * 0.8, 0.1], [x + out * 1.3, 0.26], [x + out * 1.35, 0.4 + own[k + 3] * 0.08]], [0.034, 0.024, 0.016, 0.008], 0.008);
          }
        });
      }
      for (const q of cells) {
        const own = rolls(place(3, q, row), 12);
        const act = nth(ACTS, q * 3 + row * 4 + Math.floor(scene[4] * ACTS.length));
        const x = xOf(q);
        if (!seen(q)) continue;
        const home = coatOf(q * 2 + row * 3);
        pen.at(x, deck(x), size, (p) => {
          if (own[0] < 0.12 + village * 0.88) p.at(-0.32, 0, 1, (s) => drawHouse(s, light(look, nth(brights, q + row * 2 + shift), 0.5), toned(look, nth(brights, q * 2 + row + shift + 1), 0.42), toned(look, nth(brights, q * 2 + row + shift + 1), 0.62), glow, wood, own.slice(1, 5)));
          drawAct(p, act, home, coatOf(q * 2 + row * 3 + 1), paints, own[5]);
        }, 0, false, 0.009);
      }
      // The boardwalk, its cables and the light on the water
      const xs = range(Math.floor(-w / 0.1) - 1, Math.ceil(w / 0.1) + 1).map((i) => i * 0.1);
      const beam = (from: number, to: number): Trace => (c) => {
        xs.forEach((x, i) => (i ? c.lineTo(x, deck(x) + from) : c.moveTo(x, deck(x) + from)));
        for (const x of [...xs].reverse()) c.lineTo(x, deck(x) + to);
        c.closePath();
      };
      pen.form(light(look, wood, 0.18), beam(-0.006, 0.014), 0.005);
      pen.form(wood, beam(0.014, 0.04), 0);
      for (let i = Math.floor(-w / 0.055) - 1; i <= w / 0.055 + 1; i++) pen.line(deep(look, wood, 0.4), 0.004, [i * 0.055, deck(i * 0.055) - 0.004], [i * 0.055 - 0.008, deck(i * 0.055) + 0.034]);
      for (const q of cells) {
        const own = rolls(place(4, q, row), 12);
        const x = xOf(q);
        const act = nth(ACTS, q * 3 + row * 4 + Math.floor(scene[4] * ACTS.length));
        const color = nth(cables, q + row);
        const flip = own[0] < 0.4;
        pen.at(x, deck(x), size, (p) => {
          if (seen(q)) for (let k = 0; k < 5; k++) p.curve(withAlpha(glow, 0.34 - k * 0.05), 0.014, [[0.12 - 0.05 * (5 - k), 0.13 + k * 0.045], [0.17, 0.123 + k * 0.045], [0.22 + 0.05 * (5 - k), 0.13 + k * 0.045]]);
          const side = flip ? -1 : 1;
          const plug: Dot = [-0.4 * side, 0.1];
          const joint: Dot = [0.18, 0.035];
          // Tangled extra lines to the next junction
          const extra = Math.round(wiring * 3);
          for (let k = 0; k < extra; k++) hangCable(p, nth(cables, q + row + 1 + k), 0.013, [joint[0], joint[1] + 0.02], [joint[0] + 1, joint[1] + 0.02], 0.05 + own[1 + k] * 0.13, own[4 + k] < wiring * 0.75 ? 1 + Math.floor(own[7 + k] * 2) : 0);
          if (!seen(q)) return;
          // From the eel to the junction box and up to what it feeds
          drawCable(p, color, 0.02, [plug, [plug[0], 0.035], [joint[0], 0.035]], 0.03);
          const target: Record<Act, Dot> = { lamps: [0.46, -0.5], blink: [0.46, -0.5], kettle: [0.29, -0.14], fan: [0.38, -0.1], cinema: [0.4, -0.26], meter: [0.34, -0.17], bench: [0.4, -0.4], salon: [-0.07, -0.16] };
          const [tx, ty] = target[act];
          drawCable(p, color, 0.016, [joint, [tx, 0.035], [tx, ty]], 0.03);
          p.box(paints.metal, joint[0] - 0.05, joint[1] - 0.036, 0.1, 0.075, 0.016, 0.01);
          p.disc(color, joint[0] - 0.02, joint[1], 0.012);
          p.disc(glow, joint[0] + 0.02, joint[1], 0.012);
          p.box(pale, plug[0] - 0.045, 0.045, 0.09, 0.07, 0.016, 0.01);
          for (const s of [-0.014, 0.014]) p.line(ink, 0.009, [plug[0] + s, 0.085], [plug[0] + s, 0.1]);
          const swim = SWIMS[Math.floor(own[10] * SWIMS.length)].map(([sx, sy], i): Dot => [(-0.4 + (sx + 0.4) * mix(1, eelSize, 0.5)) * side, i ? 0.15 + (sy - 0.15) * mix(1, eelSize, 0.35) : 0.15]);
          drawEel(p, swim, 0.046 * eelSize, nth(eels, q * 3 + row * 5), act === 'blink' ? 'sneeze' : own[11] < 0.6 ? 'happy' : 'calm', glow);
        }, 0, false, 0.009);
      }
    }
    ctx.restore();
  },
};
