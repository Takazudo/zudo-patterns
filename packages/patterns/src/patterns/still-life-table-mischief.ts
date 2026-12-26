import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tableSize', label: 'Table Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'abundance', label: 'Abundance', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'thieves', label: 'Thieves', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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

interface Kit {
  look: Look;
  line: string;
  /** The dark behind the table */
  wall: string;
  gold: string;
  red: string;
  rust: string;
  yellow: string;
  leaf: string;
  plum: string;
  rose: string;
  blue: string;
  wood: string;
  brown: string;
  crust: string;
  cheese: string;
  silver: string;
  fur: string;
  dark: string;
}

// ── Light from the left: every solid thing has a dark, a middle and a bright step ─────────

type Trace = (c: Ctx) => void;
function solid(p: Pen, tone: string, cx: number, cy: number, r: number, trace: Trace, [dim, lit]: readonly [number, number] = [0.44, 0.28]) {
  const { ctx, look } = p;
  p.form(deep(look, tone, dim), trace);
  p.clip(trace, () => {
    for (const [shift, size, color] of [[0.13, 0.97, tone], [0.34, 0.68, light(look, tone, lit)]] as const) {
      ctx.save();
      ctx.translate(cx - shift * r, cy - shift * 0.8 * r);
      ctx.scale(size, size);
      ctx.translate(-cx, -cy);
      ctx.fillStyle = color;
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
      ctx.restore();
    }
  });
}
const round = (p: Pen, tone: string, x: number, y: number, r: number, ry = r) => solid(p, tone, x, y, r, (c) => c.ellipse(x, y, r, ry, 0, 0, TAU));
const shine = (p: Pen, x: number, y: number, r: number, turn = -0.7) => p.disc(withAlpha(p.look.pale, 0.85), x, y, r, r * 0.55, turn);

// ── Fruit. (x, y) is the middle, r the radius ─────────

type Fruit = (p: Pen, kit: Kit, x: number, y: number, r: number) => void;
const stem = (p: Pen, kit: Kit, x: number, y: number, r: number, lean = 0.2) => p.limb(deep(kit.look, kit.wood, 0.2), [[x, y], [x + lean * r, y - r * 0.5]], [r * 0.06, r * 0.05]);
const leafOn = (p: Pen, kit: Kit, x: number, y: number, long: number, turn: number, tone = kit.leaf) => {
  const [tx, ty] = polar(long, turn, x, y);
  const [mx, my] = polar(long * 0.5, turn, x, y);
  const [sx, sy] = [-Math.sin(turn) * long * 0.34, Math.cos(turn) * long * 0.34];
  p.form(tone, (c) => {
    c.moveTo(x, y);
    c.quadraticCurveTo(mx + sx, my + sy, tx, ty);
    c.quadraticCurveTo(mx - sx, my - sy, x, y);
  });
  p.facet(light(kit.look, tone, 0.28), [x, y], [mx + sx * 0.5, my + sy * 0.5], [tx, ty]);
  p.line(deep(kit.look, tone, 0.4), long * 0.03, [x, y], [mix(x, tx, 0.85), mix(y, ty, 0.85)]);
};
const apple: Fruit = (p, kit, x, y, r) => {
  solid(p, kit.red, x, y, r, (c) => traceSmooth(c, [[x, y - r * 0.78], [x + r * 0.6, y - r * 0.92], [x + r, y - r * 0.1], [x + r * 0.55, y + r * 0.88], [x, y + r * 0.8], [x - r * 0.55, y + r * 0.88], [x - r, y - r * 0.1], [x - r * 0.6, y - r * 0.92]]));
  for (const [dx, dy] of [[-0.1, 0.1], [0.24, -0.2], [0.1, 0.46], [-0.5, 0.36]]) p.disc(light(kit.look, kit.yellow, 0.2), x + dx * r, y + dy * r, r * 0.04);
  stem(p, kit, x, y - r * 0.72, r);
  leafOn(p, kit, x + r * 0.06, y - r * 0.86, r * 0.8, -0.35);
  shine(p, x - r * 0.45, y - r * 0.42, r * 0.17);
};
const peach: Fruit = (p, kit, x, y, r) => {
  round(p, lerpColor(kit.rose, kit.yellow, 0.4), x, y, r, r * 0.94);
  p.clip((c) => c.ellipse(x, y, r, r * 0.94, 0, 0, TAU), () => p.disc(withAlpha(kit.red, 0.45), x + r * 0.5, y + r * 0.1, r * 0.55, r * 0.75, 0.3));
  p.curve(deep(kit.look, kit.rose, 0.45), r * 0.06, [[x + r * 0.05, y - r * 0.92], [x - r * 0.24, y - r * 0.2], [x - r * 0.02, y + r * 0.6]]);
  leafOn(p, kit, x + r * 0.05, y - r * 0.9, r * 0.8, -2.7);
};
const orange: Fruit = (p, kit, x, y, r) => {
  round(p, kit.rust, x, y, r);
  if (p.pixel * r > 14) for (const [dx, dy] of [[-0.2, 0.1], [0.1, -0.1], [0.3, 0.3], [-0.1, 0.5], [-0.5, 0.2], [0.05, -0.5]]) p.disc(deep(kit.look, kit.rust, 0.25), x + dx * r, y + dy * r, r * 0.045);
  p.ball(kit.leaf, x + r * 0.1, y - r * 0.8, r * 0.14, r * 0.09);
  shine(p, x - r * 0.42, y - r * 0.44, r * 0.13);
};
const pear: Fruit = (p, kit, x, y, r) => {
  const tone = lerpColor(kit.yellow, kit.leaf, 0.36);
  solid(p, tone, x, y, r * 1.1, (c) => traceSmooth(c, [[x + r * 0.1, y - r * 1.5], [x + r * 0.42, y - r * 1.0], [x + r * 0.62, y - r * 0.3], [x + r * 0.96, y + r * 0.3], [x + r * 0.5, y + r * 0.95], [x - r * 0.4, y + r * 0.95], [x - r * 0.92, y + r * 0.32], [x - r * 0.5, y - r * 0.3], [x - r * 0.22, y - r * 1.1]]));
  for (const [dx, dy] of [[0.5, 0.3], [0.3, 0.6], [0.2, 0.2], [0.56, 0.02]]) p.disc(kit.rust, x + dx * r, y + dy * r, r * 0.05);
  stem(p, kit, x + r * 0.1, y - r * 1.44, r, 0.3);
  shine(p, x - r * 0.42, y - r * 0.02, r * 0.14);
};
const cherry: Fruit = (p, kit, x, y, r) => {
  const tone = deep(kit.look, kit.red, 0.1);
  for (const s of [-1, 1]) p.curve(kit.leaf, r * 0.12, [[x + s * r * 0.8, y - r * 0.7], [x + s * r * 0.5, y - r * 1.7], [x + r * 0.2, y - r * 2.4]]);
  for (const s of [-1, 1]) {
    round(p, tone, x + s * r * 0.8, y, r);
    shine(p, x + s * r * 0.8 - r * 0.36, y - r * 0.38, r * 0.2);
  }
};
const fig: Fruit = (p, kit, x, y, r) => {
  // Cut open
  solid(p, kit.plum, x, y, r, (c) => traceSmooth(c, [[x, y - r * 1.2], [x + r * 0.5, y - r * 0.5], [x + r * 0.9, y + r * 0.2], [x, y + r * 0.86], [x - r * 0.9, y + r * 0.2], [x - r * 0.5, y - r * 0.5]]));
  p.blob(light(kit.look, kit.leaf, 0.7), [[x, y - r * 0.9], [x + r * 0.62, y + r * 0.1], [x, y + r * 0.62], [x - r * 0.62, y + r * 0.1]], 0);
  p.blob(kit.rose, [[x, y - r * 0.6], [x + r * 0.46, y + r * 0.1], [x, y + r * 0.46], [x - r * 0.46, y + r * 0.1]], 0);
  for (let i = 0; i < 9; i++) p.disc(kit.yellow, ...polar(r * (0.12 + (i % 3) * 0.1), i * 2.4, x, y + r * 0.08), r * 0.05);
};
/** Grapes, from the stem downwards */
function grapes(p: Pen, kit: Kit, x: number, y: number, r: number, rows: readonly number[], tone: string, lean = 0) {
  leafOn(p, kit, x, y, r * 4, -2.5 + lean, kit.leaf);
  leafOn(p, kit, x, y, r * 3.4, -0.4 + lean, deep(kit.look, kit.leaf, 0.2));
  p.line(kit.wood, r * 0.3, [x, y + r], [x + r * 0.4, y - r * 1.8]);
  rows.forEach((n, j) => {
    for (let i = 0; i < n; i++) {
      const gx = x + (i - (n - 1) / 2) * r * 1.72 + lean * j * r * 1.3 + ((j * 7 + i * 3) % 3) * r * 0.12;
      const gy = y + j * r * 1.45 + (i % 2) * r * 0.24;
      p.ball(deep(kit.look, tone, 0.42), gx, gy, r);
      p.disc((i + j) % 3 ? tone : light(kit.look, tone, 0.14), gx - r * 0.12, gy - r * 0.1, r * 0.8);
      p.disc(light(kit.look, tone, 0.6), gx - r * 0.36, gy - r * 0.36, r * 0.22);
    }
  });
}

// ── Silver, glass, brass, bread and flowers. They stand on (x, y) ─────────

/** Polished metal: hard stripes, a small window and colours from the table */
function metal(p: Pen, kit: Kit, tone: string, [x0, y0, x1, y1]: readonly [number, number, number, number], trace: Trace) {
  const { look } = kit;
  const [w, h] = [x1 - x0, y1 - y0];
  p.form(tone, trace);
  p.clip(trace, () => {
    for (const [a, b, color] of [[0, 0.07, deep(look, tone, 0.3)], [0.16, 0.24, light(look, tone, 0.75)], [0.28, 0.31, light(look, tone, 0.5)], [0.52, 0.62, deep(look, tone, 0.32)], [0.62, 0.9, deep(look, tone, 0.6)], [0.94, 1, light(look, tone, 0.2)]] as const) p.flat(color, x0 + w * a, y0, w * (b - a), h);
    p.disc(withAlpha(kit.red, 0.55), x0 + w * 0.42, y1 - h * 0.12, w * 0.13, h * 0.09);
    p.disc(withAlpha(kit.yellow, 0.55), x0 + w * 0.72, y1 - h * 0.16, w * 0.12, h * 0.08);
  });
  p.stroke(deep(look, tone, 0.72), p.rim, trace);
}
function jug(p: Pen, kit: Kit, x: number, y: number, h: number, tone: string) {
  p.at(x, y, h, (q) => {
    q.stroke(deep(kit.look, tone, 0.7), 0.075, (c) => traceSmooth(c, [[0.14, -0.86], [0.42, -0.84], [0.44, -0.5], [0.24, -0.32]], false));
    q.stroke(light(kit.look, tone, 0.2), 0.045, (c) => traceSmooth(c, [[0.14, -0.86], [0.42, -0.84], [0.44, -0.5], [0.24, -0.32]], false));
    metal(q, kit, tone, [-0.3, -1, 0.3, 0], (c) => {
      c.moveTo(-0.16, 0);
      c.quadraticCurveTo(-0.17, -0.05, -0.1, -0.08);
      c.bezierCurveTo(-0.42, -0.2, -0.32, -0.56, -0.13, -0.68);
      c.lineTo(-0.15, -0.86);
      c.lineTo(-0.28, -0.98);
      c.quadraticCurveTo(0, -0.88, 0.18, -0.94);
      c.lineTo(0.13, -0.68);
      c.bezierCurveTo(0.32, -0.56, 0.42, -0.2, 0.1, -0.08);
      c.quadraticCurveTo(0.17, -0.05, 0.16, 0);
      c.closePath();
    });
    for (const ry of [-0.68, -0.09]) q.line(deep(kit.look, tone, 0.55), 0.024, [-0.13, ry], [0.13, ry]);
    // Lid
    q.blob(tone, [[-0.18, -0.9], [0, -1.02], [0.18, -0.92], [0, -0.88]]);
    q.ball(tone, 0, -1.04, 0.035);
  }, 0, false, 0.016);
}
/** A bowl on a foot. Fruit is put on it before the front edge is drawn. */
function tazza(p: Pen, kit: Kit, x: number, y: number, w: number, h: number, tone: string, fill: () => void) {
  p.ball(deep(kit.look, tone, 0.5), x, y - h, w * 0.5, w * 0.07);
  fill();
  metal(p, kit, tone, [x - w * 0.5, y - h, x + w * 0.5, y], (c) => {
    c.moveTo(x - w * 0.52, y - h);
    c.quadraticCurveTo(x, y - h + w * 0.12, x + w * 0.52, y - h);
    c.quadraticCurveTo(x + w * 0.4, y - h * 0.56, x + w * 0.07, y - h * 0.46);
    c.lineTo(x + w * 0.05, y - h * 0.18);
    c.quadraticCurveTo(x + w * 0.1, y - h * 0.08, x + w * 0.24, y);
    c.lineTo(x - w * 0.24, y);
    c.quadraticCurveTo(x - w * 0.1, y - h * 0.08, x - w * 0.05, y - h * 0.18);
    c.lineTo(x - w * 0.07, y - h * 0.46);
    c.quadraticCurveTo(x - w * 0.4, y - h * 0.56, x - w * 0.52, y - h);
  });
  p.curve(light(kit.look, tone, 0.6), h * 0.04, [[x - w * 0.5, y - h], [x, y - h + w * 0.06], [x + w * 0.5, y - h]]);
}
/** Old wine glass: green, with a round belly, drops on the stem and a window in it */
function glassOf(p: Pen, kit: Kit, x: number, y: number, h: number, wine: string) {
  const { look } = kit;
  const green = lerpColor(kit.leaf, look.pale, 0.5);
  p.at(x, y, h, (q) => {
    const belly: Trace = (c) => {
      c.moveTo(-0.2, -1);
      c.bezierCurveTo(-0.38, -0.7, -0.26, -0.46, -0.1, -0.42);
      c.lineTo(0.1, -0.42);
      c.bezierCurveTo(0.26, -0.46, 0.38, -0.7, 0.2, -1);
      c.closePath();
    };
    q.form(withAlpha(green, 0.32), belly, 0.014, light(look, green, 0.3));
    q.clip(belly, () => {
      q.flat(withAlpha(wine, 0.86), -0.4, -0.78, 0.8, 0.4);
      q.disc(light(look, wine, 0.35), 0, -0.78, 0.29, 0.035);
      q.disc(light(look, wine, 0.45), 0.13, -0.56, 0.08, 0.09, 0.5);
      // Window
      for (const [dx, dy] of [[0, 0], [0.055, 0], [0, 0.085], [0.055, 0.085]]) q.flat(withAlpha(look.pale, 0.88), -0.23 + dx, -0.9 + dy, 0.044, 0.07);
      q.line(withAlpha(look.pale, 0.6), 0.02, [0.24, -0.86], [0.27, -0.66]);
    });
    q.stroke(light(look, green, 0.55), 0.014, (c) => c.ellipse(0, -1, 0.2, 0.03, 0, 0, TAU));
    const foot: Trace = (c) => {
      c.moveTo(-0.1, -0.42);
      c.lineTo(-0.08, -0.12);
      c.quadraticCurveTo(-0.1, -0.03, -0.24, 0);
      c.lineTo(0.24, 0);
      c.quadraticCurveTo(0.1, -0.03, 0.08, -0.12);
      c.lineTo(0.1, -0.42);
      c.closePath();
    };
    q.form(withAlpha(green, 0.6), foot, 0.014, light(look, green, 0.3));
    for (const dy of [-0.34, -0.24]) for (const dx of [-0.05, 0.05]) {
      q.ball(green, dx, dy, 0.035);
      q.disc(look.pale, dx - 0.01, dy - 0.012, 0.012);
    }
  }, 0, false, 0.014);
}
function candle(p: Pen, kit: Kit, x: number, y: number, h: number) {
  const { look, gold } = kit;
  p.at(x, y, h, (q) => {
    for (const [r, a] of [[0.4, 0.12], [0.26, 0.18], [0.14, 0.3]]) q.disc(withAlpha(kit.yellow, a), 0, -1.06, r);
    q.box(look.pale, -0.055, -0.92, 0.11, 0.5, 0.02);
    q.flat(deep(look, look.pale, 0.24), 0.01, -0.9, 0.04, 0.46);
    q.blob(look.pale, [[-0.06, -0.92], [-0.09, -0.78], [-0.075, -0.66], [-0.045, -0.8]]);
    q.line(kit.line, 0.018, [0, -0.92], [0, -0.98]);
    q.blob(kit.yellow, [[0, -1.18], [0.05, -1.02], [0, -0.95], [-0.05, -1.02]], 0);
    q.disc(look.pale, 0, -1.0, 0.018, 0.035);
    q.ball(gold, 0, -0.42, 0.17, 0.035);
    metal(q, kit, gold, [-0.22, -0.42, 0.22, 0], (c) => traceSmooth(c, [[-0.05, -0.41], [0.05, -0.41], [0.04, -0.33], [0.09, -0.27], [0.035, -0.2], [0.05, -0.1], [0.24, -0.02], [0.2, 0], [-0.2, 0], [-0.24, -0.02], [-0.05, -0.1], [-0.035, -0.2], [-0.09, -0.27], [-0.04, -0.33]]));
  }, 0, false, 0.014);
}
function cheeses(p: Pen, kit: Kit, x: number, y: number, r: number) {
  const { look, cheese, rust } = kit;
  const wheel = (cx: number, base: number, w: number, h: number, rind: string, cut: boolean) => {
    const top = base - h;
    solid(p, rind, cx, base - h / 2, w * 0.8, (c) => {
      c.moveTo(cx - w, top);
      c.lineTo(cx - w, base - w * 0.06);
      c.quadraticCurveTo(cx, base + w * 0.2, cx + w, base - w * 0.06);
      c.lineTo(cx + w, top);
      c.closePath();
    });
    p.ball(light(look, rind, 0.3), cx, top, w, w * 0.2);
    if (cut) {
      // A piece is missing
      p.poly(light(look, cheese, 0.2), [[cx - w * 0.1, top - w * 0.02], [cx + w * 0.1, top + w * 0.195], [cx + w * 0.1, base + w * 0.08], [cx - w * 0.1, base - w * 0.14]]);
      p.poly(cheese, [[cx - w * 0.1, top - w * 0.02], [cx + w * 0.72, top + w * 0.14], [cx + w * 0.72, base + w * 0.03], [cx - w * 0.1, base - w * 0.14]]);
      p.poly(kit.wall, [[cx + w * 0.1, top + w * 0.195], [cx + w * 0.72, top + w * 0.14], [cx + w * 0.72, base + w * 0.04], [cx + w * 0.1, base + w * 0.09]], 0);
      p.poly(light(look, cheese, 0.2), [[cx - w * 0.1, top - w * 0.02], [cx + w * 0.1, top + w * 0.195], [cx + w * 0.1, base + w * 0.08], [cx - w * 0.1, base - w * 0.14]]);
      p.poly(deep(look, cheese, 0.2), [[cx - w * 0.1, top - w * 0.02], [cx + w * 0.72, top + w * 0.14], [cx + w * 0.72, base + w * 0.03], [cx - w * 0.1, base - w * 0.14]]);
      for (const [dx, dy, d] of [[0.12, 0.3, 0.07], [0.36, 0.55, 0.09], [0.55, 0.34, 0.05], [0.2, 0.72, 0.05]]) p.disc(deep(look, cheese, 0.42), cx + dx * w, mix(top, base, dy) + w * 0.06, d * w);
    }
  };
  wheel(x, y, r, r * 0.6, rust, false);
  wheel(x - r * 0.06, y - r * 0.62, r * 0.84, r * 0.52, cheese, true);
}
function loaf(p: Pen, kit: Kit, x: number, y: number, w: number, hole: (q: Pen) => void) {
  const { look, crust } = kit;
  p.at(x, y, w, (q) => {
    solid(q, crust, 0, -0.26, 0.4, (c) => traceSmooth(c, [[-0.5, -0.16], [-0.44, -0.4], [-0.14, -0.52], [0.2, -0.5], [0.46, -0.36], [0.5, -0.12], [0.3, 0], [-0.32, 0]]));
    for (const [dx, dy] of [[-0.26, -0.42], [-0.02, -0.47], [0.22, -0.43]]) {
      q.blob(light(look, crust, 0.6), [[dx - 0.05, dy - 0.02], [dx + 0.07, dy + 0.02], [dx + 0.05, dy + 0.13], [dx - 0.06, dy + 0.08]]);
    }
    q.blob(light(look, crust, 0.72), [[0.04, -0.34], [0.24, -0.34], [0.33, -0.17], [0.24, -0.02], [0.02, -0.03], [-0.06, -0.18]]);
    q.blob(deep(look, crust, 0.66), [[0.06, -0.29], [0.2, -0.3], [0.27, -0.17], [0.2, -0.05], [0.05, -0.06], [0.0, -0.18]], 0);
    hole(q);
    for (const [dx, dy] of [[0.4, 0.0], [0.46, -0.02], [0.34, 0.015], [-0.4, 0.01]]) q.disc(light(look, crust, 0.4), dx, dy, 0.018);
  }, 0, false, 0.018);
}
function plate(p: Pen, kit: Kit, x: number, y: number, r: number, squash = 0.2) {
  const { look, silver } = kit;
  p.ball(silver, x, y, r, r * squash);
  p.disc(deep(look, silver, 0.4), x + r * 0.03, y + r * 0.02, r * 0.76, r * squash * 0.72);
  p.disc(light(look, silver, 0.2), x - r * 0.02, y + r * 0.03, r * 0.7, r * squash * 0.6);
  p.stroke(light(look, silver, 0.8), r * 0.02, (c) => c.ellipse(x, y, r * 0.93, r * squash * 0.9, 0, 2.6, 4.4));
}
function pie(p: Pen, kit: Kit, x: number, y: number, w: number, lid: (q: Pen) => void) {
  const { look, crust, rust } = kit;
  p.at(x, y, w, (q) => {
    q.ball(deep(look, crust, 0.5), 0, -0.42, 0.44, 0.09);
    lid(q);
    solid(q, crust, 0, -0.2, 0.4, (c) => {
      c.moveTo(-0.46, -0.42);
      c.quadraticCurveTo(0, -0.28, 0.46, -0.42);
      c.lineTo(0.4, -0.03);
      c.quadraticCurveTo(0, 0.07, -0.4, -0.03);
      c.closePath();
    });
    // Pastry leaves and a plaited edge
    for (let i = 0; i < 5; i++) {
      const a = -0.3 + i * 0.15;
      q.blob(light(look, crust, 0.35), [[a, -0.24 + Math.cos(a * 4) * 0.03], [a + 0.05, -0.15 + Math.cos(a * 4) * 0.03], [a, -0.06 + Math.cos(a * 4) * 0.03], [a - 0.05, -0.15 + Math.cos(a * 4) * 0.03]]);
      q.line(rust, 0.012, [a, -0.2 + Math.cos(a * 4) * 0.03], [a, -0.09 + Math.cos(a * 4) * 0.03]);
    }
    for (let i = 0; i <= 11; i++) {
      const u = i / 11 - 0.5;
      q.ball(i % 2 ? light(look, crust, 0.25) : crust, u * 0.96, -0.42 + 0.075 * (1 - 4 * u * u), 0.058, 0.044, u);
    }
  }, 0, false, 0.018);
}

type Bloom = 'rose' | 'tulip' | 'poppy' | 'daisy' | 'bell';
function flower(p: Pen, kit: Kit, kind: Bloom, x: number, y: number, r: number, turn: number, tone: string) {
  const { look, yellow, dark } = kit;
  p.at(x, y, r, (q) => {
    const [dim, lit] = [deep(look, tone, 0.34), light(look, tone, 0.36)];
    if (kind === 'rose') {
      for (let i = 0; i < 7; i++) q.ball(i % 2 ? dim : tone, ...polar(0.6, (i / 7) * TAU, 0, 0), 0.46);
      q.ball(tone, 0, 0, 0.72);
      for (const [d, a, color] of [[0.56, 0.5, lit], [0.42, 2.4, dim], [0.3, 4.2, lit], [0.16, 0.6, dim]] as const) {
        q.disc(color, ...polar(0.06, a), d);
        q.arc(deep(look, tone, 0.5), 0.045, ...polar(0.06, a), d, a - 1.4, a + 1.4);
      }
    } else if (kind === 'tulip') {
      q.blob(dim, [[-0.1, 0.9], [-0.66, 0.4], [-0.62, -0.7], [-0.1, -0.2]]);
      q.blob(dim, [[0.1, 0.9], [0.66, 0.4], [0.62, -0.7], [0.1, -0.2]]);
      const front: Trace = (c) => traceSmooth(c, [[0, 0.92], [-0.46, 0.4], [-0.3, -0.5], [0, -0.92], [0.3, -0.5], [0.46, 0.4]]);
      q.form(tone, front);
      // Flames, as on the most expensive ones
      q.clip(front, () => {
        for (const [dx, h] of [[-0.2, -0.3], [0, -0.7], [0.2, -0.3]]) q.poly(lit, [[dx - 0.05, 0.7], [dx - 0.1, 0.1], [dx, h], [dx + 0.08, 0.2], [dx + 0.03, 0.7]], 0);
      });
    } else if (kind === 'poppy') {
      for (const [a, color] of [[-1.57, dim], [0, tone], [3.14, tone], [1.57, lit]] as const) q.ball(color, ...polar(0.42, a), 0.58, 0.5, a);
      q.disc(dark, 0, 0, 0.26);
      q.disc(kit.leaf, 0, 0, 0.12);
      for (let i = 0; i < 9; i++) q.disc(yellow, ...polar(0.32, i * 0.7), 0.045);
    } else if (kind === 'daisy') {
      for (let i = 0; i < 11; i++) q.ball(i % 3 ? look.pale : deep(look, look.pale, 0.2), ...polar(0.6, (i / 11) * TAU), 0.36, 0.17, (i / 11) * TAU);
      q.ball(yellow, 0, 0, 0.32);
      q.disc(light(look, yellow, 0.4), -0.08, -0.08, 0.14);
    } else {
      q.form(tone, (c) => {
        c.moveTo(-0.2, -0.8);
        c.quadraticCurveTo(-0.5, 0.2, -0.86, 0.7);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.64 + i * 0.43, 1.0, -0.43 + i * 0.43, 0.7);
        c.quadraticCurveTo(0.5, 0.2, 0.2, -0.8);
        c.closePath();
      });
      q.facet(lit, [-0.12, -0.7], [-0.6, 0.6], [-0.2, 0.62]);
    }
  }, turn, false, 0.07);
}
function vase(p: Pen, kit: Kit, x: number, y: number, h: number) {
  const { look, blue } = kit;
  p.at(x, y, h, (q) => {
    const body: Trace = (c) => traceSmooth(c, [[-0.24, -1], [0, -0.95], [0.24, -1], [0.17, -0.8], [0.42, -0.42], [0.26, -0.02], [-0.26, -0.02], [-0.42, -0.42], [-0.17, -0.8]]);
    const glass = lerpColor(kit.wall, light(look, blue, 0.4), 0.5);
    q.form(glass, body, 0.016, light(look, blue, 0.5));
    q.clip(body, () => {
      q.flat(lerpColor(glass, look.pale, 0.2), -0.5, -0.62, 1, 0.7);
      for (const [a, b] of [[-0.1, 0.22], [0.04, -0.2], [0.12, 0.05], [-0.04, -0.06], [-0.14, -0.28]]) q.line(deep(look, kit.leaf, 0.1), 0.035, [a, -1], [b, -0.08]);
      q.disc(light(look, glass, 0.5), 0, -0.62, 0.4, 0.04);
      for (const [dx, dy] of [[0, 0], [0.085, 0], [0, 0.12], [0.085, 0.12]]) q.flat(withAlpha(look.pale, 0.9), -0.29 + dx, -0.54 + dy, 0.07, 0.1);
      q.disc(withAlpha(look.pale, 0.4), 0.26, -0.24, 0.05, 0.16, 0.4);
    });
  }, 0, false, 0.016);
}

// ── Thieves ─────────

const closed = (p: Pen, color: string, x: number, y: number, r: number, width = 0.05) => p.arc(color, width, x, y, r, 0.1 * Math.PI, 0.9 * Math.PI);

/** Head of a mouse, one unit is its radius */
function mouseHead(p: Pen, kit: Kit, x: number, y: number, r: number, turn = 0, mood: 'glad' | 'chew' | 'sly' = 'glad', napkin = '') {
  const { fur, rose, look } = kit;
  const line = deep(look, fur, 0.8);
  p.at(x, y, r, (q) => {
    for (const s of [-1, 1]) {
      q.ball(fur, s * 0.82, -0.72, 0.52);
      q.disc(rose, s * 0.82, -0.7, 0.3);
    }
    if (napkin) {
      for (const s of [-1, 1]) q.ball(rose, s * 0.36, 1.66, 0.3, 0.12);
      q.blob(fur, [[-0.6, 0.6], [0.6, 0.6], [0.66, 1.5], [-0.66, 1.5]]);
      q.poly(napkin, [[-0.8, 0.7], [0.8, 0.7], [0.4, 1.46], [-0.4, 1.46]]);
      q.line(napkin, 0.2, [-0.8, 0.66], [0.8, 0.66]);
    }
    q.blob(fur, [[0, 0.92], [-0.7, 0.56], [-0.92, -0.1], [-0.5, -0.76], [0.5, -0.76], [0.92, -0.1], [0.7, 0.56]]);
    q.disc(light(look, fur, 0.45), 0, 0.5, 0.42, 0.32);
    q.disc(rose, 0, 0.32, 0.15, 0.12);
    if (mood === 'sly') for (const s of [-1, 1]) {
      q.disc(line, s * 0.4, -0.04, 0.15);
      q.line(line, 0.09, [s * 0.18, -0.22], [s * 0.62, -0.3]);
    } else for (const s of [-1, 1]) q.arc(line, 0.1, s * 0.42, 0.06, 0.19, Math.PI * 1.1, Math.PI * 1.9);
    if (mood === 'chew') {
      q.ball(kit.crust, 0, 0.66, 0.26, 0.18);
      for (const s of [-1, 1]) q.disc(withAlpha(rose, 0.7), s * 0.62, 0.36, 0.2, 0.15);
    } else {
      q.arc(line, 0.07, 0, 0.42, 0.22, 0.2, Math.PI - 0.2);
      q.flat(look.pale, -0.08, 0.6, 0.16, 0.16, 0.03);
    }
    for (const s of [-1, 1]) for (const k of [0.28, 0.48]) q.line(line, 0.04, [s * 0.5, k], [s * 1.2, k * 1.4 - 0.16]);
  }, turn, false, 0.07);
}
/** The whole mouse, seen from the side, on its feet at (x, y). It pulls something. */
function mouse(p: Pen, kit: Kit, x: number, y: number, size: number, mirror: boolean, scarf: string, load?: (q: Pen) => void) {
  const { fur, rose, look } = kit;
  p.at(x, y, size, (q) => {
    q.curve(rose, 0.05, [[-0.4, -0.2], [-0.7, -0.1], [-0.86, -0.34], [-1.1, -0.26]]);
    for (const s of [0, 1]) q.ball(rose, -0.16 + s * 0.26, -0.03, 0.12, 0.045);
    q.blob(fur, [[0.18, -0.74], [-0.24, -0.62], [-0.46, -0.26], [-0.22, -0.02], [0.2, -0.04], [0.3, -0.36]]);
    load?.(q);
    q.limb(fur, [[0.16, -0.5], [0.34, -0.4], [0.5, -0.5]], [0.06, 0.05, 0.05]);
    q.disc(rose, 0.52, -0.52, 0.055);
    mouseHead(q, kit, 0.22, -0.86, 0.3, 0.12, 'glad');
    q.limb(scarf, [[-0.02, -0.6], [0.16, -0.54], [0.36, -0.62]], [0.05, 0.06, 0.05]);
  }, 0, mirror, 0.028);
}
/** On its silver trail */
function snail(p: Pen, kit: Kit, x: number, y: number, size: number, shell: string, turn = 0, mirror = false) {
  const { look } = kit;
  const skin = lerpColor(kit.crust, look.pale, 0.35);
  p.at(x, y, size, (q) => {
    q.limb(skin, [[-0.62, -0.05], [-0.1, -0.1], [0.36, -0.12], [0.6, -0.42], [0.62, -0.62]], [0.03, 0.1, 0.12, 0.12, 0.13]);
    for (const [dx, dy] of [[0.5, -0.98], [0.78, -0.94]]) {
      q.line(skin, 0.05, [0.62, -0.66], [dx, dy]);
      q.disc(deep(look, skin, 0.8), dx, dy, 0.055);
    }
    q.arc(deep(look, skin, 0.7), 0.035, 0.68, -0.6, 0.07, 0.2, 2.4);
    round(q, shell, -0.06, -0.46, 0.42);
    q.stroke(deep(look, shell, 0.62), 0.05, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(0.03 + i * 0.012, i * 0.46, -0.06, -0.46));
    });
    q.disc(withAlpha(look.pale, 0.7), -0.24, -0.66, 0.06, 0.035, -0.7);
  }, turn, mirror, 0.035);
}
/** The fly has heard that a painter comes. It waits in its best pose. */
function fly(p: Pen, kit: Kit, x: number, y: number, size: number, mirror = false) {
  const { look, dark, gold } = kit;
  const body = lerpColor(dark, kit.blue, 0.35);
  p.at(x, y, size, (q) => {
    for (const s of [-1, 1]) q.form(withAlpha(light(look, kit.blue, 0.6), 0.75), (c) => c.ellipse(s * 0.4, -0.62, 0.2, 0.44, s * 0.62, 0, TAU), 0.02, look.pale);
    const limb = (...points: Dot[]) => q.line(light(look, body, 0.3), 0.055, ...points);
    limb([-0.06, -0.34], [-0.16, -0.16], [-0.12, 0]);
    limb([0.06, -0.34], [0.24, -0.2], [0.16, -0.02]);
    round(q, body, 0, -0.46, 0.2, 0.27);
    for (const dy of [-0.52, -0.4, -0.3]) q.line(gold, 0.03, [-0.15, dy], [0.13, dy + 0.02]);
    limb([-0.14, -0.58], [-0.36, -0.46], [-0.18, -0.36]);
    limb([0.14, -0.6], [0.42, -0.76], [0.26, -0.96]);
    q.ball(body, 0.02, -0.86, 0.2, 0.17);
    for (const s of [-1, 1]) {
      q.ball(kit.red, 0.02 + s * 0.13, -0.9, 0.11, 0.13, s * 0.3);
      q.disc(light(look, kit.red, 0.5), 0.02 + s * 0.13 - 0.03, -0.95, 0.03);
    }
    for (const s of [-1, 1]) q.poly(gold, [[0.02, -0.7], [0.02 + s * 0.14, -0.76], [0.02 + s * 0.14, -0.62]]);
  }, 0, mirror, 0.03);
}
function parrot(p: Pen, kit: Kit, x: number, y: number, size: number, [coat, wing, tip]: readonly [string, string, string]) {
  const { look, dark } = kit;
  p.at(x, y, size, (q) => {
    // Tail, legs and body
    for (const [k, tone] of [tip, wing, coat].entries()) q.limb(tone, [[-0.16, -0.2], [-0.3 - k * 0.06, 0.24], [-0.36 - k * 0.12, 0.66 - k * 0.1]], [0.1, 0.07, 0.03]);
    for (const dx of [-0.02, 0.12]) q.limb(kit.silver, [[dx, -0.12], [dx + 0.03, 0.02]], [0.04, 0.05]);
    solid(q, coat, 0, -0.5, 0.4, (c) => traceSmooth(c, [[0.1, -1.1], [-0.16, -0.94], [-0.3, -0.5], [-0.2, -0.12], [0.08, -0.06], [0.3, -0.3], [0.3, -0.76]]));
    const fold: Trace = (c) => traceSmooth(c, [[-0.06, -0.78], [-0.34, -0.56], [-0.38, -0.1], [-0.24, 0.1], [0.0, -0.16], [0.08, -0.5]]);
    q.form(wing, fold);
    q.clip(fold, () => {
      for (const [k, tone] of [light(look, wing, 0.35), tip, wing].entries()) for (let i = 0; i < 4; i++) q.ball(tone, 0.02 - i * 0.12, -0.52 + k * 0.17 + i * 0.05, 0.09, 0.12, 0.4);
    });
    // Head
    q.ball(coat, 0.1, -0.98, 0.24, 0.23);
    q.disc(look.pale, 0.2, -0.96, 0.12, 0.13);
    closed(q, dark, 0.19, -1.0, 0.055, 0.03);
    // Beak with a pair of cherries
    q.curve(kit.leaf, 0.028, [[0.38, -0.92], [0.44, -0.7], [0.36, -0.52]]);
    q.curve(kit.leaf, 0.028, [[0.38, -0.92], [0.54, -0.74], [0.56, -0.56]]);
    for (const [cx, cy] of [[0.36, -0.44], [0.57, -0.48]]) {
      round(q, kit.red, cx, cy, 0.1);
      shine(q, cx - 0.04, cy - 0.04, 0.02);
    }
    q.form(dark, (c) => {
      c.moveTo(0.28, -1.08);
      c.quadraticCurveTo(0.54, -1.06, 0.46, -0.8);
      c.quadraticCurveTo(0.38, -0.9, 0.28, -0.86);
      c.closePath();
    });
    for (const [k, dx] of [-0.02, 0.08, 0.17].entries()) q.limb(k % 2 ? tip : coat, [[0.04 + dx * 0.4, -1.16], [dx - 0.12, -1.36]], [0.045, 0.02]);
  }, 0, false, 0.026);
}
/** Under the cloth. One long arm knows where the fruit is. */
function monkey(p: Pen, kit: Kit, x: number, y: number, size: number, up: number) {
  const { look, brown, rose, gold } = kit;
  const skin = lerpColor(kit.crust, look.pale, 0.4);
  const line = deep(look, brown, 0.75);
  p.at(x, y, size, (q) => {
    q.limb(brown, [[-0.5, 0.9], [-0.86, 0.3], [-0.76, -up / size]], [0.17, 0.13, 0.11]);
    for (const s of [-1, 1]) {
      q.ball(brown, s * 0.62, -0.02, 0.22);
      q.disc(skin, s * 0.62, -0.02, 0.12);
    }
    q.blob(brown, [[-0.4, 0.4], [0.4, 0.4], [0.66, 0.96], [-0.66, 0.96]]);
    q.ball(brown, 0, -0.06, 0.58, 0.56);
    q.blob(skin, [[0, -0.24], [-0.28, -0.36], [-0.44, -0.12], [-0.34, 0.22], [0, 0.42], [0.34, 0.22], [0.44, -0.12], [0.28, -0.36]], 0);
    for (const s of [-1, 1]) {
      q.disc(line, s * 0.2 - 0.04, -0.06, 0.07, 0.08);
      q.arc(line, 0.045, s * 0.21, -0.16, 0.12, Math.PI * 1.15, Math.PI * 1.85);
      q.disc(line, s * 0.05, 0.12, 0.022);
    }
    q.arc(line, 0.045, 0, 0.08, 0.2, 0.3, Math.PI - 0.3);
    for (const s of [-1, 1]) q.disc(withAlpha(rose, 0.6), s * 0.32, 0.12, 0.08, 0.06);
    q.limb(kit.red, [[-0.34, 0.46], [0, 0.56], [0.34, 0.46]], [0.07, 0.08, 0.07]);
    q.ball(gold, 0, 0.66, 0.09);
  }, 0, false, 0.03);
}
function magpie(p: Pen, kit: Kit, x: number, y: number, size: number, mirror = false) {
  const { look, dark, silver, blue } = kit;
  const black = lerpColor(dark, blue, 0.2);
  p.at(x, y, size, (q) => {
    q.limb(black, [[-0.3, -0.3], [-0.76, -0.16], [-1.12, -0.12]], [0.12, 0.09, 0.05]);
    for (const dx of [-0.04, 0.1]) q.line(kit.rust, 0.05, [dx, -0.16], [dx + 0.03, 0.02]);
    q.blob(look.pale, [[0.3, -0.62], [-0.1, -0.6], [-0.42, -0.34], [-0.1, -0.1], [0.28, -0.24]]);
    q.blob(black, [[0.2, -0.62], [-0.2, -0.6], [-0.62, -0.24], [-0.2, -0.26]]);
    q.blob(blue, [[-0.1, -0.44], [-0.6, -0.22], [-0.2, -0.28]], 0);
    q.blob(black, [[0.44, -0.86], [0.24, -0.98], [0.06, -0.8], [0.12, -0.54], [0.38, -0.5], [0.5, -0.68]]);
    // The spoon
    q.line(silver, 0.055, [0.5, -0.74], [1.02, -0.62]);
    q.ball(silver, 1.12, -0.59, 0.15, 0.1, 0.2);
    q.disc(light(look, silver, 0.7), 1.09, -0.61, 0.07, 0.04, 0.2);
    q.poly(kit.gold, [[0.46, -0.82], [0.7, -0.71], [0.45, -0.64]]);
    q.disc(kit.yellow, 0.34, -0.78, 0.055);
    q.disc(black, 0.35, -0.78, 0.028);
  }, 0, mirror, 0.03);
}
function hedgehog(p: Pen, kit: Kit, x: number, y: number, size: number, mirror = false) {
  const { look, brown, crust } = kit;
  p.at(x, y, size, (q) => {
    for (const dx of [-0.24, 0.0, 0.26]) q.ball(crust, dx, -0.03, 0.07, 0.04);
    q.blob(light(look, crust, 0.45), [[0.1, -0.44], [0.36, -0.42], [0.72, -0.16], [0.6, -0.06], [0.1, -0.04]]);
    q.form(brown, (c) => {
      for (let i = 0; i <= 20; i++) c.lineTo(...polar(i % 2 ? 0.42 : 0.54, Math.PI * 0.98 + (i / 20) * Math.PI * 0.86, -0.06, -0.08));
      c.lineTo(0.2, -0.05);
      c.lineTo(-0.5, -0.05);
      c.closePath();
    });
    for (const [a, b] of [[-0.3, -0.24], [-0.1, -0.34], [0.1, -0.26], [-0.14, -0.16]]) q.line(light(look, brown, 0.4), 0.03, [a, b], [a - 0.04, b - 0.1]);
    q.disc(deep(look, brown, 0.7), 0.72, -0.17, 0.06);
    closed(q, deep(look, brown, 0.7), 0.46, -0.24, 0.06, 0.035);
    apple(q, kit, -0.12, -0.66, 0.2);
    cherry(q, kit, -0.42, -0.46, 0.07);
  }, 0, mirror, 0.03);
}
/** Nobody has told the lobster what the plate is for */
function lobster(p: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look, red, gold } = kit;
  const tone = lerpColor(red, kit.rust, 0.25);
  const line = deep(look, tone, 0.75);
  p.at(x, y, size, (q) => {
    for (const [s, far] of [[-1, 1.3], [1, 1.2]]) q.curve(tone, 0.024, [[s * 0.06, -0.62], [s * 0.4, -1.1], [s * far, -0.98]]);
    // Tail towards the front, legs, body
    for (const s of [-1, 1]) for (const [k, dy] of [-0.3, -0.18, -0.06].entries()) q.line(tone, 0.04, [s * 0.18, dy], [s * (0.44 - k * 0.02), dy - 0.05], [s * (0.56 - k * 0.04), dy + 0.13]);
    for (let i = 4; i >= 0; i--) round(q, i % 2 ? tone : deep(look, tone, 0.14), 0.02 * i, 0.04 + i * 0.075, 0.22 - i * 0.025, 0.09);
    for (const a of [-0.5, 0, 0.5]) q.ball(tone, 0.1 + a * 0.22, 0.44 - Math.abs(a) * 0.05, 0.075, 0.11, -a);
    solid(q, tone, 0, -0.3, 0.3, (c) => traceSmooth(c, [[0, -0.68], [-0.16, -0.56], [-0.25, -0.24], [-0.2, 0.06], [0.2, 0.06], [0.25, -0.24], [0.16, -0.56]]));
    // Claws: one of them holds a grape
    for (const s of [-1, 1]) {
      q.limb(tone, [[s * 0.18, -0.42], [s * 0.48, -0.44], [s * 0.6, -0.64]], [0.05, 0.045, 0.05]);
      const [cx, cy] = [s * 0.66, -0.84];
      q.at(cx, cy, 1, (r) => {
        solid(r, tone, 0, 0, 0.2, (c) => traceSmooth(c, [[-0.02, 0.24], [-0.19, 0.06], [-0.18, -0.2], [-0.06, -0.36], [-0.02, -0.1], [0.05, -0.08], [0.12, -0.28], [0.19, -0.04], [0.14, 0.18]]));
      }, s * 0.24, s < 0);
    }
    round(q, kit.plum, -0.7, -1.16, 0.1);
    shine(q, -0.74, -1.2, 0.025);
    for (const s of [-1, 1]) {
      q.line(tone, 0.04, [s * 0.08, -0.6], [s * 0.13, -0.72]);
      q.disc(line, s * 0.13, -0.74, 0.045);
    }
    q.arc(line, 0.03, 0, -0.5, 0.08, 0.2, Math.PI - 0.2);
    for (const s of [-1, 1]) q.poly(gold, [[0, -0.32], [s * 0.15, -0.4], [s * 0.15, -0.24]]);
    q.ball(gold, 0, -0.32, 0.04);
  }, 0, false, 0.028);
}
function squirrelHead(q: Pen, kit: Kit, x: number, y: number, r: number) {
  const { look, rust, rose } = kit;
  const line = deep(look, rust, 0.8);
  q.at(x, y, r, (p) => {
    for (const s of [-1, 1]) {
      p.poly(rust, [[s * 0.78, -0.3], [s * 0.86, -1.34], [s * 0.2, -0.72]]);
      p.line(rust, 0.1, [s * 0.86, -1.3], [s * 0.94, -1.56]);
    }
    for (const s of [-1, 1]) p.ball(rust, s * 0.62, 0.3, 0.56, 0.48);
    p.ball(rust, 0, -0.1, 0.84, 0.76);
    for (const s of [-1, 1]) p.disc(light(look, rust, 0.5), s * 0.42, 0.36, 0.46, 0.34);
    for (const s of [-1, 1]) p.arc(line, 0.1, s * 0.4, -0.08, 0.18, Math.PI * 1.1, Math.PI * 1.9);
    p.disc(line, 0, 0.12, 0.12, 0.09);
    p.flat(look.pale, -0.09, 0.3, 0.18, 0.2, 0.03);
    for (const s of [-1, 1]) p.disc(withAlpha(rose, 0.7), s * 0.72, 0.2, 0.16, 0.12);
  }, 0, false, 0.07);
}
/** A cat waits below and plays with the peel */
function catBelow(p: Pen, kit: Kit, x: number, y: number, size: number, to: Dot) {
  const { look, dark, yellow, rose } = kit;
  const coat = lerpColor(dark, look.pale, 0.22);
  p.at(x, y, size, (q) => {
    q.limb(coat, [[-0.3, 0.5], [(to[0] - x) / size - 0.1, (to[1] - y) / size + 0.4], [(to[0] - x) / size, (to[1] - y) / size]], [0.18, 0.13, 0.13]);
    q.form(coat, (c) => {
      c.moveTo(-0.46, 0.2);
      c.quadraticCurveTo(-0.8, 0.6, -0.72, 0.98);
      c.lineTo(0.84, 0.98);
      c.quadraticCurveTo(0.86, 0.6, 0.46, 0.2);
      c.closePath();
    });
    for (const dx of [0.1, 0.44]) q.ball(coat, dx, 0.94, 0.17, 0.09);
    q.limb(coat, [[0.7, 0.86], [1.16, 0.9], [1.3, 0.6]], [0.1, 0.09, 0.08]);
    for (const s of [-1, 1]) {
      q.poly(coat, [[s * 0.6, -0.1], [s * 0.6, -0.8], [s * 0.12, -0.46]]);
      q.facet(rose, [s * 0.52, -0.36], [s * 0.53, -0.62], [s * 0.3, -0.48]);
    }
    q.ball(coat, 0, 0, 0.66, 0.54);
    for (const s of [-1, 1]) {
      q.disc(yellow, s * 0.28 - 0.02, -0.06, 0.15, 0.1);
      q.disc(dark, s * 0.28 - 0.08, -0.06, 0.045, 0.095);
      for (const k of [0.16, 0.28]) q.line(look.pale, 0.02, [s * 0.3, k], [s * 0.86, k * 1.3 - 0.08]);
    }
    q.facet(rose, [-0.07, 0.1], [0.07, 0.1], [0, 0.18]);
    for (const s of [-1, 1]) q.arc(light(look, coat, 0.6), 0.035, s * 0.08, 0.2, 0.08, 0.2, Math.PI - 0.2);
  }, 0, false, 0.03);
}
/** They work together: one cherry, many legs */
function ants(p: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look, dark, rust } = kit;
  const body = lerpColor(dark, rust, 0.4);
  for (let i = 0; i < 4; i++) p.at(x + (i - 1.5) * size * 0.9, y, size, (q) => {
    if (i === 1) {
      round(q, kit.yellow, 0.45, -0.86, 0.4);
      shine(q, 0.28, -1.02, 0.08);
    }
    for (const dx of [-0.18, 0.0, 0.18]) q.line(body, 0.05, [dx, -0.24], [dx * 1.8, 0]);
    for (const [dx, r] of [[-0.3, 0.16], [0, 0.1], [0.28, 0.14]]) q.ball(body, dx, -0.28, r, r * 0.86);
    if (i === 1 || i === 2) q.line(body, 0.05, [0, -0.32], [i === 1 ? 0.26 : -0.26, -0.52]);
    q.line(body, 0.035, [0.34, -0.38], [0.48, -0.54]);
    q.disc(look.pale, 0.32, -0.3, 0.035);
  }, 0, false, 0.03);
}
function bee(p: Pen, kit: Kit, x: number, y: number, size: number, turn = 0) {
  const { look, yellow, dark } = kit;
  p.at(x, y, size, (q) => {
    for (const s of [-1, 1]) q.form(withAlpha(look.pale, 0.8), (c) => c.ellipse(s * 0.2 - 0.06, -0.42, 0.18, 0.32, s * 0.5, 0, TAU), 0.03, dark);
    const body: Trace = (c) => c.ellipse(0, 0, 0.46, 0.32, 0, 0, TAU);
    q.form(yellow, body);
    q.clip(body, () => {
      for (const dx of [-0.26, 0.0]) q.flat(dark, dx - 0.06, -0.4, 0.13, 0.8);
    });
    closed(q, dark, 0.26, -0.04, 0.07, 0.04);
  }, turn, false, 0.05);
}
function worm(p: Pen, kit: Kit, x: number, y: number, size: number) {
  const tone = lerpColor(kit.leaf, kit.yellow, 0.5);
  p.at(x, y, size, (q) => {
    q.disc(deep(kit.look, kit.red, 0.7), 0, 0, 0.2, 0.16);
    q.limb(tone, [[0, 0.02], [0.24, -0.16], [0.4, -0.5]], [0.13, 0.13, 0.15]);
    closed(q, kit.line, 0.44, -0.54, 0.06, 0.035);
    q.ball(kit.red, 0.38, -0.68, 0.14, 0.06, -0.2);
    q.box(kit.red, 0.3, -0.84, 0.16, 0.16, 0.02);
  }, 0, false, 0.035);
}

// ── Five feasts. The table is at y = 0, each feast is about 1.3 wide ─────────

interface Feast {
  kit: Kit;
  /** Whether the n-th extra has been served */
  more: (n: number) => boolean;
  /** Whether the n-th thief has come */
  thief: (n: number) => boolean;
  tones: readonly string[];
}
const FEASTS: readonly { back: (p: Pen, f: Feast) => void; below: (p: Pen, f: Feast) => void }[] = [
  { // Flowers in glass
    back: (p, { kit, more, thief, tones }) => {
      const { leaf, look } = kit;
      const [cx, cy] = [-0.14, -0.61];
      for (let i = 0; i < 9; i++) leafOn(p, kit, cx, cy + 0.12, 0.42 + (i % 3) * 0.05, -3.3 + i * 0.42, i % 2 ? deep(look, leaf, 0.25) : leaf);
      for (const [dx, dy] of [[-0.2, 0.1], [-0.1, 0.16], [0, 0.1], [0.1, 0.14], [0.19, 0.12], [-0.16, 0.2], [0.23, 0.2]]) p.limb(dx > 0 ? leaf : deep(look, leaf, 0.25), [[cx + dx * 0.24, -0.38], [cx + dx * 0.5, -0.45], [cx + dx, cy + dy]], [0.011, 0.01, 0.008]);
      vase(p, kit, cx, 0, 0.41);
      const heads: readonly (readonly [number, number, number, Bloom, number])[] = [
        [-0.3, -0.12, 0.085, 'tulip', 0], [0.02, -0.33, 0.085, 'tulip', 1], [0.31, -0.14, 0.085, 'tulip', 2], [-0.19, -0.27, 0.08, 'daisy', 0], [0.2, -0.27, 0.08, 'poppy', 3], [-0.31, 0.08, 0.085, 'poppy', 1], [0.33, 0.07, 0.075, 'daisy', 0],
        [-0.16, 0.21, 0.07, 'bell', 2], [0.24, 0.21, 0.07, 'bell', 4], [-0.12, -0.12, 0.115, 'rose', 4], [0.13, -0.09, 0.11, 'rose', 0], [0.02, 0.09, 0.12, 'rose', 3], [-0.17, 0.06, 0.07, 'daisy', 0], [0.2, 0.08, 0.07, 'poppy', 2],
      ];
      heads.forEach(([dx, dy, r, kind, tone], i) => {
        if (more(i % 6) || i % 3 === 0) flower(p, kit, kind, cx + dx, cy + dy, r, kind === 'tulip' ? dx * 2.4 : kind === 'bell' ? -dx * 1.2 : i, tones[tone]);
      });
      if (thief(0)) bee(p, kit, cx + 0.4, cy - 0.36, 0.075, -0.3);
      if (more(1)) peach(p, kit, 0.3, -0.12, 0.12);
      peach(p, kit, 0.16, -0.08, 0.1);
      if (thief(1)) fly(p, kit, 0.31, -0.23, 0.2);
      if (more(2)) grapes(p, kit, 0.5, -0.16, 0.036, [2, 4, 5, 5, 4, 3, 2, 1], kit.plum, 0.12);
      if (thief(2)) snail(p, kit, 0.52, -0.09, 0.17, kit.rust, 0.16);
      if (thief(3)) hedgehog(p, kit, -0.52, 0.01, 0.22, true);
    },
    below: (p, { kit, thief, tones }) => {
      if (thief(4)) {
        // Down on a thread, with a grape in both arms
        p.line(kit.look.pale, 0.006, [-0.16, 0.0], [-0.13, 0.17]);
        mouse(p, kit, -0.14, 0.34, 0.15, false, tones[1], (q) => q.ball(kit.plum, 0.5, -0.34, 0.2));
      }
    },
  },
  { // Bread and cheese
    back: (p, { kit, more, thief, tones }) => {
      const { look, silver, crust } = kit;
      jug(p, kit, 0.06, 0, 0.74, silver);
      if (thief(0)) magpie(p, kit, 0.03, -0.79, 0.24);
      cheeses(p, kit, -0.36, -0.01, 0.27);
      if (thief(1)) {
        mouse(p, kit, -0.38, -0.35, 0.2, true, tones[0]);
        p.poly(kit.cheese, [[-0.6, -0.42], [-0.48, -0.5], [-0.48, -0.41]]);
      }
      if (more(0)) pear(p, kit, -0.02, -0.11, 0.1);
      if (more(1)) apple(p, kit, 0.6, -0.11, 0.115);
      loaf(p, kit, 0.32, 0.0, 0.56, (q) => {
        if (thief(2)) {
          mouseHead(q, kit, 0.13, -0.17, 0.12, 0.05, 'chew');
          for (const dx of [0.03, 0.22]) q.ball(kit.fur, dx, -0.05, 0.035, 0.028);
        }
      });
      if (more(2)) for (const [x, y] of [[-0.06, -0.02], [0.02, -0.025], [-0.13, -0.022]]) {
        round(p, deep(look, crust, 0.12), x, y - 0.012, 0.04, 0.034);
        p.curve(deep(look, crust, 0.6), 0.006, [[x - 0.03, y - 0.02], [x, y - 0.006], [x + 0.035, y - 0.018]]);
      }
      if (thief(3)) mouseHead(p, kit, 0.6, -0.085, 0.052, 0, 'sly', look.pale);
    },
    below: (p, { kit, thief, more }) => {
      if (more(3)) { // Knife over the edge
        p.at(0.0, 0.0, 1, (q) => {
          q.poly(kit.silver, [[-0.02, 0.0], [0.22, 0.02], [0.2, 0.05], [-0.02, 0.04]]);
          q.line(kit.look.pale, 0.006, [0.0, 0.012], [0.19, 0.028]);
          q.limb(kit.wood, [[-0.02, 0.02], [-0.17, 0.0]], [0.018, 0.022]);
        }, 0.24);
      }
      if (thief(4)) ants(p, kit, 0.36, 0.08, 0.065);
    },
  },
  { // The bowl of fruit
    back: (p, { kit, more, thief, tones }) => {
      const { gold, leaf, look } = kit;
      if (thief(0)) parrot(p, kit, 0.24, -0.6, 0.34, [tones[0], tones[1], kit.yellow]);
      tazza(p, kit, 0, 0, 0.92, 0.3, gold, () => {
        for (const [i, a] of [-2.8, -2.2, -0.9, -0.3].entries()) leafOn(p, kit, 0, -0.42, 0.4, a, i % 2 ? leaf : deep(look, leaf, 0.25));
        if (more(0)) pear(p, kit, -0.12, -0.72, 0.11);
        orange(p, kit, 0.12, -0.63, 0.12);
        if (more(1)) apple(p, kit, -0.29, -0.5, 0.13);
        if (more(2)) orange(p, kit, 0.33, -0.45, 0.12);
        apple(p, kit, -0.04, -0.52, 0.13);
        peach(p, kit, 0.17, -0.44, 0.12);
        pear(p, kit, -0.16, -0.38, 0.1);
      });
      if (thief(1)) worm(p, kit, -0.01, -0.53, 0.13);
      if (more(3)) grapes(p, kit, -0.38, -0.32, 0.036, [2, 4, 5, 5, 4, 3, 2, 1], kit.plum, -0.1);
      grapes(p, kit, 0.36, -0.29, 0.034, [2, 3, 4, 4, 3, 2, 1], lerpColor(leaf, kit.yellow, 0.45), 0.1);
      if (thief(2)) snail(p, kit, -0.4, -0.26, 0.17, tones[2], -0.12, true);
      fig(p, kit, 0.14, -0.075, 0.08);
      if (more(4)) fig(p, kit, 0.29, -0.07, 0.075);
      if (more(5)) cherry(p, kit, -0.14, -0.04, 0.042);
      if (thief(3)) mouse(p, kit, 0.54, 0.0, 0.17, true, tones[3], (q) => round(q, kit.red, 0.56, -0.5, 0.16));
    },
    below: (p, { kit, thief }) => {
      if (thief(4)) {
        monkey(p, kit, 0.1, 0.235, 0.15, 0.245);
        // The hand closes over the edge
        orange(p, kit, -0.03, -0.06, 0.075);
        p.ball(kit.brown, -0.01, -0.02, 0.034, 0.045);
        for (const k of [0, 1, 2]) p.limb(kit.brown, [[-0.02 + k * 0.016, -0.03], [-0.045 + k * 0.022, -0.075 - (k % 2) * 0.012]], [0.012, 0.011]);
      }
    },
  },
  { // Lobster, lemon and wine
    back: (p, { kit, more, thief, tones }) => {
      const { yellow, look, silver, rust } = kit;
      // A silver dish leans at the back
      p.ball(silver, 0.02, -0.4, 0.4);
      p.disc(deep(look, silver, 0.45), 0.02, -0.4, 0.31);
      p.disc(lerpColor(silver, kit.wall, 0.4), 0.01, -0.41, 0.29);
      for (const [a, b, tone] of [[2.7, 3.9, light(look, silver, 0.8)], [-0.2, 0.7, deep(look, silver, 0.4)]] as const) p.arc(tone, 0.034, 0.02, -0.4, 0.355, a, b);
      candle(p, kit, -0.46, 0, 0.72);
      if (more(0)) glassOf(p, kit, 0.46, 0, 0.62, lerpColor(yellow, kit.rust, 0.2));
      if (thief(0)) bee(p, kit, 0.47, -0.51, 0.075, 0.7);
      if (thief(1)) lobster(p, kit, 0.0, -0.22, 0.4);
      else {
        // Without a guest the dish is full
        pear(p, kit, 0.03, -0.42, 0.13);
        apple(p, kit, -0.15, -0.32, 0.13);
        orange(p, kit, 0.2, -0.3, 0.13);
        orange(p, kit, -0.2, -0.13, 0.12);
        peach(p, kit, 0.02, -0.17, 0.13);
      }
      plate(p, kit, 0.02, -0.03, 0.3, 0.14);
      // The lemon on the plate
      const lemon = light(look, yellow, 0.5);
      solid(p, yellow, 0.2, -0.1, 0.1, (c) => traceSmooth(c, [[0.08, -0.1], [0.13, -0.18], [0.24, -0.19], [0.32, -0.12], [0.36, -0.1], [0.31, -0.05], [0.2, -0.01], [0.11, -0.04]]));
      p.ball(lemon, 0.16, -0.1, 0.07, 0.082);
      for (let i = 0; i < 8; i++) p.line(yellow, 0.007, polar(0.015, i * 0.785, 0.16, -0.1), polar(0.058, i * 0.785, 0.16, -0.1));
      if (more(1)) for (const [x, y] of [[-0.28, -0.05], [-0.2, -0.03]]) cherry(p, kit, x, y, 0.032);
      if (more(2)) {
        // Shells
        for (const x of [-0.42, -0.3]) {
          p.blob(deep(look, silver, 0.35), [[x - 0.07, -0.04], [x, -0.08], [x + 0.07, -0.03], [x, 0.0]]);
          p.disc(light(look, silver, 0.5), x, -0.043, 0.045, 0.022);
          p.disc(look.pale, x + 0.01, -0.045, 0.014);
        }
      }
      if (thief(2)) snail(p, kit, 0.56, 0.0, 0.16, tones[1], 0, false);
      if (thief(3)) fly(p, kit, 0.24, -0.18, 0.16, true);
      if (more(3)) round(p, rust, 0.38, -0.05, 0.05);
    },
    below: (p, { kit, thief }) => {
      const { yellow, look } = kit;
      // The peel turns down to the floor
      const white = light(look, yellow, 0.72);
      const spiral: Dot[] = [];
      for (let i = 0; i <= 44; i++) {
        const t = i / 44;
        spiral.push([0.15 + Math.sin(t * 15) * (0.05 + t * 0.022), 0.0 + t * 0.36 + Math.cos(t * 15) * 0.018]);
      }
      for (let i = 0; i < 44; i++) {
        const front = Math.cos((i / 44) * 15) < 0;
        p.line(front ? deep(look, yellow, 0.45) : deep(look, yellow, 0.5), 0.04, spiral[i], spiral[i + 1]);
      }
      for (const near of [true, false]) for (let i = 0; i < 44; i++) {
        const front = Math.cos((i / 44) * 15) > 0;
        if (front !== near) p.line(front ? yellow : white, 0.029, spiral[i], spiral[i + 1]);
      }
      if (thief(4)) catBelow(p, kit, 0.36, 0.27, 0.15, [0.215, 0.3]);
    },
  },
  { // The pie
    back: (p, { kit, more, thief, tones }) => {
      const { leaf, rust, look, silver, yellow } = kit;
      jug(p, kit, -0.42, 0, 0.62, rust);
      if (more(0)) glassOf(p, kit, 0.5, 0, 0.5, deep(look, kit.red, 0.15));
      // Melon with a slice cut out
      if (more(1)) {
        const melon = lerpColor(leaf, yellow, 0.25);
        round(p, melon, 0.34, -0.17, 0.18, 0.17);
        for (const dx of [-0.1, 0.02, 0.12]) p.curve(deep(look, melon, 0.4), 0.01, [[0.35 + dx * 0.3, -0.34], [0.34 + dx * 1.2, -0.17], [0.35 + dx * 0.3, 0.0]]);
        p.poly(kit.rust, [[0.3, -0.31], [0.21, -0.14], [0.36, -0.04]]);
        p.disc(light(look, yellow, 0.4), 0.29, -0.15, 0.03, 0.05, 0.5);
      }
      pie(p, kit, -0.04, 0, 0.66, (q) => {
        if (thief(0)) squirrelHead(q, kit, 0.02, -0.52, 0.13);
        else q.blob(kit.crust, [[-0.4, -0.42], [0, -0.62], [0.4, -0.42], [0, -0.34]]);
        // The lid has been lifted a little
        if (thief(0)) q.at(-0.03, -0.68, 1, (r) => {
          r.blob(kit.crust, [[-0.36, 0.06], [-0.2, -0.12], [0.2, -0.12], [0.36, 0.06], [0, 0.1]]);
          r.ball(light(look, kit.crust, 0.3), 0, -0.13, 0.06, 0.045);
          for (const dx of [-0.18, 0.18]) r.blob(light(look, kit.crust, 0.35), [[dx, -0.09], [dx + 0.06, -0.03], [dx, 0.03], [dx - 0.06, -0.03]]);
        }, -0.16);
      });
      if (thief(1)) magpie(p, kit, -0.4, -0.67, 0.22, true);
      // Artichoke
      p.at(0.3, -0.0, 0.17, (q) => {
        q.limb(leaf, [[0.0, -0.3], [0.7, -0.1]], [0.12, 0.1]);
        for (const [y, n, w] of [[-0.92, 1, 0.1], [-0.72, 3, 0.34], [-0.5, 4, 0.48], [-0.28, 5, 0.5]] as const) for (let i = 0; i < n; i++) {
          const x = n === 1 ? 0 : mix(-w, w, i / (n - 1));
          q.blob(i % 2 ? leaf : light(look, leaf, 0.2), [[x, y - 0.26], [x + 0.18, y], [x, y + 0.22], [x - 0.18, y]]);
        }
      }, -0.1, false, 0.04);
      if (thief(2)) snail(p, kit, 0.28, -0.16, 0.14, tones[3], 0.1, true);
      if (more(2)) pear(p, kit, 0.5, -0.09, 0.09);
      if (thief(3)) {
        // A guest with manners
        mouseHead(p, kit, -0.45, -0.115, 0.07, -0.06, 'sly', look.pale);
        for (const [x, tool] of [[-0.55, 0], [-0.345, 1]]) {
          p.line(silver, 0.012, [x, 0.0], [x, -0.12]);
          if (tool) p.ball(silver, x, -0.14, 0.018, 0.028);
          else for (const d of [-0.012, 0, 0.012]) p.line(silver, 0.006, [x + d, -0.11], [x + d, -0.16]);
          p.ball(kit.fur, x, -0.03, 0.02, 0.018);
        }
      }
    },
    below: (p, { kit, thief, tones }) => {
      if (thief(4)) {
        // One shoulder on the other
        mouse(p, kit, 0.3, 0.4, 0.15, false, tones[0]);
        mouse(p, kit, 0.31, 0.24, 0.14, false, tones[2]);
      }
    },
  },
];

// scheme-mode: semantic — the dark end of the palette is the ground, foregrounds make fruit and cloth
export const stillLifeTableMischief: PatternGenerator = {
  name: 'still-life-table-mischief',
  displayName: 'Still Life Table Mischief',
  description:
    'Grand old still lifes in light from one side: flowers in glass, silver, cheese and a bowl of fruit, and everybody steals, a snail on the grapes, a mouse in the bread, a parrot with cherries, a monkey under the cloth and a fly who poses.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tableSize = getParam(options, paramDefs, 'tableSize');
    const abundance = getParam(options, paramDefs, 'abundance');
    const thieves = getParam(options, paramDefs, 'thieves');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.7, 170) * tableSize;
    const [slideX, slideY, firstFeast, firstHue, order, folds] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.007);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const own = (i: number, level: number) => toned(look, brights[wrap(i + Math.floor(firstHue * 7), brights.length)], level);

    const [across, down] = [1.32, 1.44];
    const [offX, offY] = [(slideX - 0.5) * 0.6, 0.3 + (slideY - 0.5) * 0.06];
    const run = pick([1, 2, 3, 4], order);
    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down < halfY; row++) {
      const table = offY + row * down;
      const [top, floor] = [table - 0.96, table + 0.42];
      if (floor + 0.1 < -halfY || top > halfY) continue;
      const wall = lerpColor(ink, own(row * 2, 0.4), single ? 0.2 : 0.34);
      const kit: Kit = {
        look, wall,
        line: ink,
        gold: hued(42, 0.62),
        red: hued(4, 0.46),
        rust: hued(24, 0.55),
        yellow: hued(48, 0.76),
        leaf: hued(130, 0.44),
        plum: single ? toned(look, base, 0.36) : near(look, 300, 0.36),
        rose: hued(350, 0.64),
        blue: hued(215, 0.5),
        wood: hued(26, 0.36),
        brown: hued(22, 0.38),
        crust: single ? toned(look, base, 0.6) : lerpColor(near(look, 34, 0.6), near(look, 22, 0.44), 0.4),
        cheese: hued(46, 0.72),
        silver: lerpColor(lerpColor(ink, pale, 0.66), hued(210, 0.6), 0.12),
        fur: lerpColor(ink, pale, 0.52),
        dark: lerpColor(ink, pale, 0.08),
      };
      const shift = offX + wrap(row, 2) * across * 0.5;
      const first = Math.floor((-halfX - 0.8 - shift) / across);
      const last = Math.ceil((halfX + 0.8 - shift) / across);
      const spots = Array.from({ length: last - first + 1 }, (_, k) => ({ i: first + k, x: shift + (first + k) * across }));

      // Dark wall with a pool of light behind each feast, and heavy curtains between them
      pen.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, down + 0.1);
      for (const [r, by] of [[1, 0.07], [0.76, 0.09], [0.5, 0.1]]) {
        ctx.fillStyle = withAlpha(lerpColor(wall, own(row * 2, 0.6), 0.7), by * 2.2);
        ctx.beginPath();
        for (const { x } of spots) {
          ctx.moveTo(x - 0.1 + r * 0.66, table - 0.42);
          ctx.ellipse(x - 0.1, table - 0.42, r * 0.66, r * 0.52, 0, 0, TAU);
        }
        ctx.fill();
      }
      const velvet = own(row * 2 + 3, single ? 0.3 : 0.26);
      for (const { i, x } of spots) {
        const cx = x + across / 2;
        if (Math.abs(cx) > halfX + 0.4) continue;
        const swing = wrap(i, 2) ? 1 : -1;
        const curtain: Trace = (c) => {
          c.moveTo(cx - 0.42, top - 0.02);
          c.bezierCurveTo(cx - 0.3, top + 0.2, cx - 0.12 * swing, top + 0.36, cx + 0.04 * swing, top + 0.44);
          c.bezierCurveTo(cx - 0.04, top + 0.6, cx - 0.1, table - 0.2, cx - 0.12, table + 0.05);
          c.lineTo(cx + 0.12, table + 0.05);
          c.bezierCurveTo(cx + 0.12, table - 0.2, cx + 0.1, top + 0.6, cx + 0.08 * swing, top + 0.44);
          c.bezierCurveTo(cx + 0.16 * swing, top + 0.34, cx + 0.3, top + 0.2, cx + 0.42, top - 0.02);
          c.closePath();
        };
        pen.form(velvet, curtain);
        pen.clip(curtain, () => {
          for (const [k, dx] of [-0.36, -0.22, -0.08, 0.06, 0.2, 0.34].entries()) {
            pen.limb(k % 2 ? light(look, velvet, 0.16) : deep(look, velvet, 0.42), [[cx + dx, top - 0.03], [cx + dx * 0.55, top + 0.26], [cx + 0.05 * swing + dx * 0.1, top + 0.44]], [0.03, 0.024, 0.012], 0);
            pen.limb(k % 2 ? light(look, velvet, 0.16) : deep(look, velvet, 0.42), [[cx + 0.05 * swing + dx * 0.1, top + 0.45], [cx + dx * 0.24, table - 0.2], [cx + dx * 0.3, table + 0.06]], [0.008, 0.013, 0.015], 0);
          }
        });
        pen.limb(kit.gold, [[cx - 0.02, top + 0.43], [cx + 0.05 * swing, top + 0.46], [cx + 0.11, top + 0.43]], [0.013, 0.016, 0.013]);
        pen.limb(kit.gold, [[cx + 0.08 * swing, top + 0.47], [cx + 0.1 * swing, top + 0.58]], [0.01, 0.022]);
      }

      // Floor in the shade, table legs
      const dim = lerpColor(ink, own(row * 2 + 1, 0.4), 0.3);
      pen.flat(dim, -halfX - 0.1, floor - 0.1, halfX * 2 + 0.2, 0.17);
      ctx.fillStyle = lerpColor(dim, pale, 0.14);
      ctx.beginPath();
      for (let i = Math.floor((-halfX - shift) / 0.24) - 1; i * 0.24 + shift < halfX + 0.1; i++) for (const j of [0, 1]) {
        const x = shift + (i + j / 2) * 0.24;
        const y = floor - 0.1 + j * 0.075;
        ctx.moveTo(x, y);
        ctx.lineTo(x + 0.12, y);
        ctx.lineTo(x + 0.1, y + 0.075);
        ctx.lineTo(x - 0.02, y + 0.075);
        ctx.closePath();
      }
      ctx.fill();

      // The cloth: a flat top and folds that fall
      const linen = single ? lerpColor(pale, base, 0.12) : lerpColor(pale, own(row * 2 + 1, 0.6), 0.1);
      const band = own(row * 2 + 1, 0.46);
      const step = 0.142;
      const hem = (n: number) => table + 0.3 + Math.sin(n * 1.7 + folds * 6) * 0.018 + (wrap(n, 2) ? 0.016 : 0);
      const from = Math.floor((-halfX - shift) / step) - 1;
      const count = Math.ceil((halfX * 2) / step) + 4;
      const cloth: Trace = (c) => {
        c.moveTo(shift + from * step, table - 0.035);
        c.lineTo(shift + (from + count) * step, table - 0.035);
        for (let k = count; k > 0; k--) {
          const n = from + k;
          const x = shift + n * step;
          c.lineTo(x, hem(n));
          c.quadraticCurveTo(x - step * 0.5, hem(n) + 0.04, x - step, hem(n - 1));
        }
        c.closePath();
      };
      const legs = spots.map(({ x }) => x + across / 2);
      for (const x of legs) if (Math.abs(x) < halfX + 0.1) pen.limb(kit.wood, [[x, table + 0.2], [x + 0.012, table + 0.34], [x, floor - 0.02]], [0.04, 0.028, 0.036]);
      pen.form(linen, cloth);
      pen.clip(cloth, () => {
        // Folds: a wide shade and a narrow deep one, always to the right of the light
        for (let k = 0; k <= count; k++) {
          const n = from + k;
          const x = shift + n * step;
          const lean = Math.sin(n * 2.3 + folds * 9) * 0.02;
          pen.facet(lerpColor(linen, wall, 0.24), [x - 0.006, table + 0.02], [x + lean + 0.052, table + 0.42], [x + lean - 0.03, table + 0.42]);
          pen.facet(lerpColor(linen, wall, 0.48), [x + 0.002, table + 0.05], [x + lean + 0.052, table + 0.42], [x + lean + 0.022, table + 0.42]);
        }
        for (const [dy, w] of [[-0.05, 0.026], [-0.014, 0.008]]) pen.stroke(withAlpha(band, 0.92), w, (c) => {
          for (let k = 0; k <= count; k++) {
            const n = from + k;
            const x = shift + n * step;
            if (k === 0) c.moveTo(x, hem(n) + dy);
            else c.quadraticCurveTo(x - step * 0.5, hem(n) + dy + 0.04, x, hem(n) + dy);
          }
        });
        pen.flat(light(look, linen, 0.5), -halfX - 0.1, table - 0.035, halfX * 2 + 0.2, 0.04);
      });

      for (const { i, x } of spots) {
        if (Math.abs(x) > halfX + 0.85) continue;
        const { back, below } = FEASTS[wrap(i * run + row * 2 + Math.floor(firstFeast * FEASTS.length), FEASTS.length)];
        const served = rolls(placeAt(1, row, i), 6);
        const come = rolls(placeAt(2, row, i), 5);
        const feast: Feast = { kit, more: (n) => served[n % 6] < abundance, thief: (n) => come[n] < thieves, tones: [0, 1, 2, 3, 4].map((k) => own(i + k + 1, [0.5, 0.62, 0.46, 0.66, 0.56][k])) };
        // Shadow of the feast on the cloth
        pen.disc(lerpColor(linen, wall, 0.4), x + 0.06, table - 0.012, 0.62, 0.022);
        pen.at(x, table, 1, (p) => {
          back(p, feast);
          below(p, feast);
        });
      }
    }
    ctx.restore();
  },
};
