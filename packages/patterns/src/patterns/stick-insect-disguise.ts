import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'insectSize', label: 'Insect Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'disguise', label: 'Disguise (bright to bark)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'thicket', label: 'Thicket (leaves and thorns)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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
}

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── Stick insects ─────────
// One unit is about the length of an insect. Scenes stand on the cane at the origin or hang below it.

interface Skin {
  main: string;
  mark: string;
  joint: string;
}

interface Kit {
  look: Look;
  wood: string;
  leaves: string[];
  accents: string[];
  paper: string;
  /** The skin of one insect of a scene. A shy one looks like bark, a bold one is always bright. */
  skin: (index: number, kind?: 'shy' | 'bold') => Skin;
  dark: string;
}

type Face = 'calm' | 'wide' | 'shut' | 'smile';

/** Where a leg starts along the body (0 is the head), where its foot is, and which way the knee bends */
type Leg = readonly [from: number, foot: Dot, bend: number];

const alongLine = (spots: readonly (readonly [number, number, number])[], t: number): Dot => {
  const at = clamp(t, 0, 1) * (spots.length - 1);
  const i = Math.min(spots.length - 2, Math.floor(at));
  return between([spots[i][0], spots[i][1]], [spots[i + 1][0], spots[i + 1][1]], at - i);
};

function drawLeg(pen: Pen, skin: Skin, from: Dot, foot: Dot, bend: number) {
  const far = Math.hypot(foot[0] - from[0], foot[1] - from[1]);
  const knee = elbow(from, foot, far * 0.56, far * 0.58, bend);
  pen.limb(skin.main, [from, knee], [0.019, 0.015]);
  pen.limb(skin.main, [knee, foot], [0.014, 0.009]);
  pen.ball(skin.joint, knee[0], knee[1], 0.021);
  // Two small claws
  const turn = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]);
  for (const k of [-1, 1]) pen.line(skin.joint, 0.014, foot, polar(0.045, turn + k * 0.7, ...foot));
}

/** A long body from the head to the tail, with rings like bark, and six legs */
function insect(pen: Pen, skin: Skin, spine: readonly Dot[], legs: readonly Leg[], face: Face = 'calm', wide = 1) {
  const { look, pixel } = pen;
  const spots = sampleLimb(spine, [1], 6);
  for (const [from, foot, bend] of legs) drawLeg(pen, skin, alongLine(spots, from), foot, bend);
  const widths = spine.map((_, i) => 0.04 * wide * (1 - 0.42 * (i / (spine.length - 1)) ** 2));
  pen.limb(skin.main, spine, widths);
  if (pixel > 60) {
    const heading = (t: number) => {
      const [a, b] = [alongLine(spots, t - 0.02), alongLine(spots, t + 0.02)];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    };
    for (let i = 1; i < 9; i++) {
      const t = i / 9;
      const angle = heading(t);
      const w = 0.036 * wide * (1 - 0.42 * t * t);
      const [x, y] = alongLine(spots, t);
      pen.line(skin.joint, 0.016, polar(w, angle + Math.PI / 2, x, y), polar(w, angle - Math.PI / 2, x, y));
      const [mx, my] = alongLine(spots, t - 0.055);
      const [a, b] = [polar(w * 0.35 * (i % 2 ? 1 : -1), angle + Math.PI / 2, mx, my), polar(0.036, angle, 0, 0)];
      pen.line(skin.mark, 0.014, [a[0] - b[0] * 0.6, a[1] - b[1] * 0.6], [a[0] + b[0] * 0.6, a[1] + b[1] * 0.6]);
    }
  }
  const [head, neck] = [spine[0], spine[1]];
  const turn = Math.atan2(head[1] - neck[1], head[0] - neck[0]);
  const up = Math.cos(turn) < -0.02 ? -1 : 1;
  pen.at(head[0], head[1], 1, (p) => {
    p.ctx.scale(1, up);
    for (const k of [0, 1]) p.curve(skin.joint, 0.013, [[0.08, -0.03], [0.17, -0.1 - k * 0.07], [0.3, -0.1 - k * 0.13]]);
    p.ball(skin.main, 0.045, 0, 0.082, 0.056);
    if (face === 'shut') p.arc(skin.joint, 0.013, 0.05, -0.016, 0.02, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      p.ball(look.pale, 0.052, -0.024, face === 'wide' ? 0.036 : 0.029, undefined, 0, 0.01);
      p.disc(look.ink, 0.06, face === 'wide' ? -0.032 : -0.022, 0.015);
    }
    if (face === 'smile') p.arc(skin.joint, 0.012, 0.07, 0.006, 0.032, 0.1 * Math.PI, 0.75 * Math.PI);
  }, turn);
}

/** A leaf from (0, 0) to (1, 0) with veins, some with bites */
function leaf(pen: Pen, color: string, bite = false, wide = 0.27) {
  const { look, pixel } = pen;
  pen.form(color, (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(0.2, -wide * 1.3, 0.62, -wide * 1.2, 1, 0);
    if (bite) {
      c.quadraticCurveTo(0.82, 0.02, 0.8, wide * 0.5);
      c.quadraticCurveTo(0.68, wide * 0.2, 0.6, wide * 0.82);
      c.quadraticCurveTo(0.46, wide * 0.4, 0.4, wide * 0.96);
      c.quadraticCurveTo(0.15, wide * 0.8, 0, 0);
    } else c.bezierCurveTo(0.62, wide * 1.2, 0.2, wide * 1.3, 0, 0);
  });
  if (pen.rim === 0 || pixel < 26) return;
  const vein = light(look, color, 0.42);
  pen.line(vein, 0.035, [0.02, 0], [0.88, 0]);
  if (pixel > 44) for (const x of [0.22, 0.4, 0.58]) for (const k of bite ? [-1] : [-1, 1]) pen.line(vein, 0.022, [x, 0], [x + 0.14, k * wide * 0.56]);
}

const leafAt = (pen: Pen, color: string, x: number, y: number, size: number, turn: number, bite = false, wide?: number) => pen.at(x, y, size, (p) => leaf(p, color, bite, wide), turn, false, pen.rim / size);

/** A small round beetle that sits, seen from the side. It looks to the right. */
function beetle(pen: Pen, kit: Kit, color: string, spots = true) {
  const { look, dark } = kit;
  for (const [x, foot] of [[-0.06, -0.02], [0.04, 0.1], [0.12, 0.18]]) pen.line(dark, 0.022, [x, -0.03], [foot + 0.03, 0.05], [foot, 0.11]);
  pen.ball(dark, 0.17, -0.12, 0.075, 0.07);
  for (const k of [0, 1]) pen.curve(dark, 0.016, [[0.2, -0.18], [0.24 + k * 0.03, -0.25 + k * 0.03], [0.31 + k * 0.03, -0.25 + k * 0.05]]);
  pen.disc(look.pale, 0.195, -0.135, 0.02);
  pen.form(color, (c) => {
    c.moveTo(-0.2, -0.02);
    c.bezierCurveTo(-0.2, -0.32, 0.12, -0.32, 0.16, -0.02);
    c.closePath();
  });
  const mark = distinct(color, [dark, look.pale], 90);
  if (spots) for (const [x, y] of [[-0.1, -0.1], [0, -0.17], [0.08, -0.08], [-0.02, -0.06]]) pen.disc(mark, x, y, 0.028);
  else for (const x of [-0.11, -0.02, 0.07]) pen.curve(mark, 0.026, [[x - 0.01, -0.03], [x + 0.01, -0.12], [x + 0.035, -0.19]]);
}

function ant(pen: Pen, kit: Kit, load?: string) {
  for (const x of [-0.05, 0, 0.05]) pen.line(kit.dark, 0.012, [x, -0.04], [x * 1.6, 0]);
  for (const [x, r] of [[-0.09, 0.044], [0, 0.03], [0.075, 0.036]]) pen.disc(kit.dark, x, -0.055, r, r * 0.85);
  pen.line(kit.dark, 0.01, [0.09, -0.08], [0.13, -0.12]);
  if (load) leafAt(pen, load, 0.09, -0.1, 0.24, -2.4);
}

type Scene = (pen: Pen, kit: Kit, id: number) => void;

// ── Above a cane ─────────

/** Just a side twig, really */
const twig: Scene = (pen, kit) => {
  const skin = kit.skin(0, 'shy');
  insect(pen, skin, [[0.5, -0.86], [0.38, -0.6], [0.2, -0.32], [0.02, 0.02]], [[0.3, [0.66, -0.72], 1], [0.34, [0.18, -0.8], -1], [0.72, [0.34, 0.02], -1], [0.72, [-0.16, 0.02], 1], [0.5, [0.52, -0.3], -1], [0.5, [0.06, -0.56], 1]], 'shut');
  leafAt(pen, kit.leaves[0], 0.66, -0.72, 0.28, -0.5);
  leafAt(pen, kit.leaves[1], 0.18, -0.8, 0.26, -2.2);
};

/** Two of them are a chair, and a beetle has taken a seat */
const chair: Scene = (pen, kit, id) => {
  const [a, b] = [kit.skin(0), kit.skin(1, 'bold')];
  insect(pen, a, [[-0.34, -0.98], [-0.32, -0.7], [-0.27, -0.36], [-0.25, 0.02]], [[0.26, [-0.16, -0.72], 1], [0.36, [-0.15, -0.6], 1], [0.62, [-0.42, -0.42], -1]], 'smile', 1.1);
  insect(pen, b, [[0.36, -0.44], [0.2, -0.42], [-0.04, -0.42], [-0.28, -0.42]], [[0.1, [0.28, 0.02], -0.2], [0.2, [0.2, 0.02], 0.2], [0.86, [-0.2, 0.02], 0.2], [0.92, [-0.3, 0.02], -0.2]], 'wide', 1.1);
  pen.at(-0.06, -0.5, 1.2, (p) => beetle(p, kit, nth(kit.accents, id), id % 2 === 0));
};

/** Dressed in leaves from top to toe, and proud of it */
const leafCoat: Scene = (pen, kit, id) => {
  const skin = kit.skin(0);
  insect(pen, skin, [[0.06, -0.98], [0, -0.76], [-0.02, -0.4], [0, -0.14]], [[0.95, [-0.12, 0.02], 0.4], [0.95, [0.12, 0.02], -0.4]], 'smile');
  for (const [y, size, spread] of [[-0.22, 0.36, 0.62], [-0.4, 0.33, 0.7], [-0.58, 0.28, 0.8]]) for (const k of [-1, 1, 0]) leafAt(pen, nth(kit.leaves, id + k + Math.round(y * 10)), 0, y, size, Math.PI / 2 + k * spread, false, 0.24);
  drawLeg(pen, skin, [0, -0.7], [0.32, -0.74], 1);
  drawLeg(pen, skin, [0, -0.7], [-0.3, -0.62], -1);
  leafAt(pen, nth(kit.accents, id), -0.12, -1.02, 0.34, -0.12, false, 0.2);
  leafAt(pen, nth(kit.leaves, id), 0.32, -0.74, 0.26, -0.9);
};

/** A beetle reads the news on a twig that is not one */
const seat: Scene = (pen, kit, id) => {
  const skin = kit.skin(0, 'shy');
  insect(pen, skin, [[0.52, -0.42], [0.26, -0.33], [-0.04, -0.28], [-0.4, -0.38]], [[0.12, [0.5, 0.02], -1], [0.2, [0.3, 0.02], -1], [0.45, [0.1, 0.02], 1], [0.52, [-0.08, 0.02], -1], [0.86, [-0.28, 0.02], 1], [0.92, [-0.46, 0.02], 1]], 'wide');
  pen.at(-0.02, -0.38, 1.55, (p) => beetle(p, kit, nth(kit.accents, id + 1), id % 2 === 1), 0.04, false, 0.018);
  pen.at(0.36, -0.68, 1, (p) => {
    p.poly(kit.paper, [[-0.12, -0.12], [0, -0.09], [0.13, -0.14], [0.14, 0.1], [0, 0.14], [-0.11, 0.11]]);
    p.line(deep(kit.look, kit.paper, 0.4), 0.012, [0, -0.09], [0, 0.14]);
    for (const y of [-0.04, 0.01, 0.06]) for (const x of [-0.06, 0.07]) p.line(deep(kit.look, kit.paper, 0.4), 0.012, [x - 0.03, y], [x + 0.03, y - 0.005]);
  }, 0.1);
};

/** Bright, and glad to see you */
const wave: Scene = (pen, kit) => {
  const skin = kit.skin(0, 'bold');
  insect(pen, skin, [[0.1, -1], [0.02, -0.8], [-0.03, -0.46], [-0.01, -0.1]], [[0.9, [-0.22, 0.02], 0.8], [0.9, [0.2, 0.02], -0.8], [0.5, [0.28, -0.3], -1], [0.5, [-0.3, -0.34], 1], [0.26, [-0.34, -1], -1], [0.26, [0.38, -0.92], 1]], 'smile', 1.15);
  for (const [x, y, from] of [[-0.36, -1.02, 3.6], [0.4, -0.95, 5.2]]) for (const r of [0.09, 0.14]) pen.arc(kit.dark, 0.014, x, y, r, from - 0.4, from + 0.4);
};

/** A ladder with a head. The ants have noticed nothing. */
const ladder: Scene = (pen, kit, id) => {
  const skin = kit.skin(0);
  pen.at(0, 0, 1, (p) => {
    insect(p, skin, [[0, -1.08], [0, -0.8], [0, -0.4], [0, 0.02]], [], 'calm');
    for (const y of [-0.8, -0.6, -0.4, -0.2]) {
      p.limb(skin.main, [[-0.2, y + 0.02], [0.2, y - 0.02]], [0.016, 0.016]);
      for (const k of [-1, 1]) p.ball(skin.joint, k * 0.2, y - k * 0.02, 0.022);
    }
    for (const [x, y, turn, lift] of [[-0.12, -0.6, -1.3, 0], [0.13, -0.24, -1.5, 1]]) p.at(x, y, 1.25, (q) => ant(q, kit, lift ? nth(kit.leaves, id) : undefined), turn);
  }, 0.24);
  pen.at(0.42, 0.02, 1.2, (p) => ant(p, kit), 0, true);
};

/** The stick of a leaf umbrella, with a snail below it */
const umbrella: Scene = (pen, kit, id) => {
  const { look } = kit;
  const skin = kit.skin(0, 'bold');
  const color = nth(kit.accents, id + 1);
  // The snail
  const body = lerpColor(kit.paper, kit.wood, 0.3);
  pen.limb(body, [[-0.36, 0], [-0.1, -0.02], [0.1, -0.06], [0.16, -0.24]], [0.02, 0.05, 0.05, 0.045]);
  for (const x of [0.12, 0.21]) {
    pen.line(body, 0.02, [0.16, -0.26], [x, -0.38]);
    pen.disc(look.ink, x, -0.39, 0.02);
  }
  pen.ball(nth(kit.accents, id), -0.12, -0.19, 0.17, 0.16);
  pen.curve(light(look, nth(kit.accents, id), 0.6), 0.026, [[-0.2, -0.08], [-0.25, -0.22], [-0.12, -0.31], [-0.01, -0.2], [-0.1, -0.12], [-0.15, -0.19]]);
  insect(pen, skin, [[0.3, -0.7], [0.32, -0.5], [0.33, -0.2], [0.33, 0.02]], [[0.2, [0.12, -0.8], 1], [0.2, [0.48, -0.78], -1], [0.7, [0.18, 0.02], 0.6], [0.7, [0.48, 0.02], -0.6]], 'calm');
  pen.form(color, (c) => {
    c.moveTo(-0.36, -0.72);
    c.bezierCurveTo(-0.24, -1.16, 0.66, -1.2, 0.82, -0.72);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.6725 - i * 0.295, -0.83, 0.525 - i * 0.295, -0.72);
    c.closePath();
  });
  for (const x of [-0.05, 0.23, 0.51]) pen.curve(light(look, color, 0.45), 0.018, [[0.22, -1.03], [mix(0.22, x, 0.8), -0.9], [x, -0.76]]);
  pen.line(kit.dark, 0.03, [0.22, -1.05], [0.22, -1.12]);
};

/** A bridge for ants */
const bridge: Scene = (pen, kit, id) => {
  const skin = kit.skin(0, 'shy');
  insect(pen, skin, [[0.6, -0.3], [0.36, -0.44], [0, -0.52], [-0.36, -0.4], [-0.58, -0.02]], [[0.06, [0.62, 0.02], -1], [0.16, [0.42, 0.02], -1], [0.4, [0.12, 0.02], 0.5], [0.52, [-0.14, 0.02], -0.5], [0.8, [-0.36, 0.02], 1]], 'calm');
  for (const [x, y, turn, load] of [[0.26, -0.52, 0.28, 0], [0, -0.56, 0.02, 1], [-0.27, -0.5, -0.36, 2]]) pen.at(x, y, 1.3, (p) => ant(p, kit, load === 1 ? nth(kit.accents, id) : load === 2 ? nth(kit.leaves, id) : undefined), turn);
};

/** A flower, as anyone can see. Even the bee believes it. */
const flower: Scene = (pen, kit, id) => {
  const { look } = kit;
  const skin = kit.skin(0, 'shy');
  const color = nth(kit.accents, id + 2);
  insect(pen, skin, [[0.02, -0.72], [0.03, -0.54], [-0.02, -0.26], [0, 0.02]], [[0.96, [-0.16, 0.02], 0.4], [0.96, [0.16, 0.02], -0.4]], 'calm', 1.05);
  for (let i = 0; i < 9; i++) pen.at(0.02, -0.8, 1, (p) => p.ball(color, 0.21, 0, 0.12, 0.075), (i / 9) * TAU + 0.2);
  pen.ball(light(look, near(look, 45, 0.8), 0.2), 0.02, -0.8, 0.13);
  for (const k of [-1, 1]) {
    pen.ball(look.pale, 0.02 + k * 0.05, -0.82, 0.03, undefined, 0, 0.01);
    pen.disc(look.ink, 0.035 + k * 0.05, -0.815, 0.014);
  }
  pen.arc(look.ink, 0.013, 0.02, -0.78, 0.04, 0.15 * Math.PI, 0.85 * Math.PI);
  drawLeg(pen, skin, [0, -0.42], [0.24, -0.5], -1);
  drawLeg(pen, skin, [0, -0.42], [-0.24, -0.44], 1);
  leafAt(pen, kit.leaves[1], 0.22, -0.49, 0.3, -0.35);
  leafAt(pen, kit.leaves[0], -0.22, -0.43, 0.3, 3.5);
  // The bee
  pen.at(0.46, -0.98, 1, (p) => {
    for (const turn of [-0.5, 0.3]) p.ball(light(look, kit.paper, 0.5), 0.02 + turn * 0.05, -0.11, 0.04, 0.075, turn);
    p.ball(near(look, 45, 0.76), 0, 0, 0.1, 0.065);
    for (const x of [-0.03, 0.03]) p.line(look.ink, 0.022, [x, -0.05], [x, 0.05]);
    p.disc(look.ink, -0.09, 0, 0.035);
  }, 0.2);
};

// ── Below a cane ─────────

/** A coat hook with a hat, a scarf and a bag */
const hook: Scene = (pen, kit, id) => {
  const { look } = kit;
  const skin = kit.skin(0);
  const [hat, scarf] = [nth(kit.accents, id), nth(kit.accents, id + 2)];
  for (const [from, foot, bend] of [[-0.02, [-0.12, -0.05], 0.5], [-0.02, [0.12, -0.05], -0.5]] as const) drawLeg(pen, skin, [0, 0.1 + from], foot, bend);
  insect(pen, skin, [[0, 0.78], [0, 0.56], [0, 0.3], [0, 0.04]], [], 'calm', 1.15);
  const pegs: readonly [Dot, Dot, Dot][] = [[[0, 0.36], [-0.28, 0.42], [-0.32, 0.3]], [[0, 0.4], [0.27, 0.46], [0.32, 0.33]], [[0, 0.58], [-0.2, 0.68], [-0.25, 0.6]], [[0, 0.6], [0.2, 0.7], [0.25, 0.62]]];
  for (const [a, b, c] of pegs) {
    pen.limb(skin.main, [a, b, c], [0.018, 0.016, 0.012]);
    pen.ball(skin.joint, c[0], c[1], 0.022);
  }
  // Hat
  pen.at(-0.32, 0.31, 1, (p) => {
    p.form(hat, (c) => {
      c.moveTo(-0.15, 0.02);
      c.bezierCurveTo(-0.14, -0.2, 0.12, -0.2, 0.13, 0.02);
      c.closePath();
    });
    p.ball(hat, -0.01, 0.03, 0.24, 0.05);
    p.line(distinct(hat, [look.pale, look.ink], 90), 0.03, [-0.13, -0.02], [0.12, -0.02]);
  }, -0.12);
  // Scarf
  const stripe = distinct(scarf, [look.pale, look.ink], 90);
  for (const [x, long] of [[0.27, 0.42], [0.37, 0.54]]) {
    pen.box(scarf, x - 0.05, 0.33, 0.1, long, [0.04, 0.04, 0, 0]);
    for (const y of [0.42, 0.52, 0.62]) if (y < 0.28 + long) pen.flat(stripe, x - 0.05, y, 0.1, 0.035);
    for (const dx of [-0.035, 0, 0.035]) pen.line(scarf, 0.016, [x + dx, 0.33 + long], [x + dx, 0.38 + long]);
  }
  // Bag
  pen.arc(kit.dark, 0.018, -0.25, 0.71, 0.09, Math.PI * 1.02, Math.PI * 1.98);
  pen.box(nth(kit.accents, id + 1), -0.36, 0.71, 0.22, 0.17, 0.03);
  pen.disc(look.pale, -0.25, 0.77, 0.022);
};

/** Signs that mean nothing. The third one has feet. */
const note: Scene = (pen, kit, id) => {
  const { look, paper } = kit;
  const line = deep(look, paper, 0.68);
  for (const x of [-0.3, 0.3]) pen.line(kit.dark, 0.014, [x, 0.02], [x * 1.1, 0.24]);
  pen.at(0, 0.24, 1, (p) => {
    p.box(paper, -0.52, 0, 1.04, 0.66, 0.03);
    p.stroke(nth(kit.accents, id), 0.02, (c) => c.rect(-0.46, 0.06, 0.92, 0.54));
    // Invented signs: a drop between two waves, and a seed with dots around it
    for (const y of [0.2, 0.46]) p.curve(line, 0.034, [[-0.42, y], [-0.36, y - 0.035], [-0.29, y + 0.03], [-0.21, y - 0.02]]);
    p.disc(line, -0.315, 0.33, 0.035, 0.05);
    p.disc(line, -0.04, 0.33, 0.055, 0.075, 0.4);
    for (let k = 0; k < 7; k++) p.disc(line, ...polar(0.135, (k / 7) * TAU + 0.3, -0.04, 0.33), 0.022);
    p.at(0.24, 0.34, 0.62, (q) => insect(q, kit.skin(0, 'shy'), [[0.14, -0.34], [0.03, -0.24], [-0.06, 0], [0.04, 0.28]], [[0.3, [-0.22, -0.22], 1], [0.36, [0.22, -0.12], -1], [0.56, [-0.27, 0.06], -1], [0.6, [0.21, 0.06], 1], [0.85, [-0.18, 0.28], 1], [0.9, [0.26, 0.26], -1]], 'wide'), 0, false, 0.022);
  }, id % 2 ? 0.05 : -0.05);
};

/** Two are the ropes of a swing */
const swing: Scene = (pen, kit, id) => {
  const ropes = [kit.skin(0), kit.skin(1, 'bold')];
  pen.at(0, 0, 1, (p) => {
    const board = deep(kit.look, kit.wood, 0.16);
    [-1, 1].forEach((side, i) => insect(p, ropes[i], [[side * 0.27, 0.62], [side * 0.26, 0.46], [side * 0.26, 0.24], [side * 0.25, 0]], [[0.94, [side * 0.36, -0.06], -side], [0.94, [side * 0.14, -0.06], side], [0.1, [side * 0.14, 0.78], side], [0.2, [side * 0.38, 0.78], -side]], i ? 'smile' : 'wide', 0.9));
    p.box(board, -0.42, 0.76, 0.84, 0.06, 0.02);
    p.at(-0.02, 0.68, 1.2, (q) => beetle(q, kit, nth(kit.accents, id), true));
    for (const x of [-0.5, 0.5]) p.arc(kit.dark, 0.012, x * 0.6, 0.4, 0.55, x < 0 ? 2.4 : 0.35, x < 0 ? 2.75 : 0.7);
  }, id % 2 ? 0.16 : -0.16);
};

/** The cord of a lantern flower */
const lantern: Scene = (pen, kit, id) => {
  const { look } = kit;
  const skin = kit.skin(0, 'shy');
  const color = nth(kit.accents, id);
  insect(pen, skin, [[0.02, 0.5], [0, 0.34], [0.01, 0.16], [0, 0]], [[0.95, [-0.16, -0.05], 0.7], [0.95, [0.16, -0.05], -0.7], [0.2, [-0.14, 0.62], -1], [0.2, [0.18, 0.62], 1]], 'calm', 1.1);
  pen.disc(withAlpha(near(look, 48, 0.9), 0.35), 0.02, 0.84, 0.36);
  pen.form(color, (c) => {
    c.moveTo(-0.08, 0.62);
    c.bezierCurveTo(-0.26, 0.72, -0.22, 0.86, -0.26, 0.98);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.19 + i * 0.14, 0.9 + (i % 2) * 0.02, -0.12 + i * 0.14, 0.98);
    c.bezierCurveTo(0.24, 0.86, 0.3, 0.72, 0.12, 0.62);
    c.closePath();
  });
  pen.ball(light(look, near(look, 48, 0.9), 0.3), 0.02, 0.98, 0.06);
  for (const x of [-0.08, 0.02, 0.12]) pen.curve(light(look, color, 0.4), 0.018, [[0.02 + (x - 0.02) * 0.3, 0.66], [x, 0.78], [x * 1.2, 0.9]]);
};

/** Hangs by the back feet like a dry twig. A spider is not sure. */
const dangler: Scene = (pen, kit, id) => {
  const { look, dark } = kit;
  const skin = kit.skin(0);
  insect(pen, skin, [[-0.18, 0.86], [-0.14, 0.62], [-0.16, 0.34], [-0.12, 0.06]], [[0.96, [-0.26, -0.05], 0.7], [0.96, [0.02, -0.05], -0.7], [0.3, [-0.42, 0.6], -1], [0.3, [0.08, 0.72], 1], [0.55, [-0.4, 0.36], 1], [0.55, [0.08, 0.42], -1]], 'shut');
  leafAt(pen, nth(kit.leaves, id), -0.42, 0.6, 0.26, 2.2, true);
  pen.line(dark, 0.01, [0.36, 0], [0.36, 0.44]);
  for (const k of [-1, 1]) for (const y of [-0.05, 0.01, 0.06]) pen.line(dark, 0.014, [0.36, 0.52], [0.36 + k * 0.13, 0.48 + y * 1.4], [0.36 + k * 0.16, 0.58 + y * 1.6]);
  pen.ball(nth(kit.accents, id + 1), 0.36, 0.53, 0.085, 0.09);
  for (const k of [-1, 1]) {
    pen.disc(look.pale, 0.36 + k * 0.03, 0.55, 0.026);
    pen.disc(look.ink, 0.35 + k * 0.03, 0.555, 0.012);
  }
};

const ABOVE: readonly Scene[] = [wave, twig, chair, leafCoat, ladder, seat, umbrella, bridge, flower];
const BELOW: readonly Scene[] = [hook, swing, note, dangler, lantern];

// scheme-mode: semantic
export const stickInsectDisguise: PatternGenerator = {
  name: 'stick-insect-disguise',
  displayName: 'Stick Insect Disguise',
  description: 'Stick insects hide in a thorny thicket: one is a twig, one a coat hook, one a sign without meaning, two are a chair, one wears leaves, a beetle has sat down on somebody by mistake, and one waves',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const insectSize = getParam(options, paramDefs, 'insectSize');
    const disguise = getParam(options, paramDefs, 'disguise');
    const thicket = getParam(options, paramDefs, 'thicket');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285 * insectSize ** 0.5, 54);
    const [slideX, slideY, firstAbove, firstBelow, strideRoll, wave1, tiltRoll] = rolls(forkRand(rand), 7);
    const caneAt = forkPlaces(rand);
    const sceneAt = forkPlaces(rand);
    const backAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const level = (day: number, dark: number) => (night ? dark : day);

    // ── Colours
    const wood = near(look, 26, level(0.36, 0.5));
    const air = night ? toned(look, lerpColor(bg, near(look, 150, 0.3), 0.45), 0.13) : lerpColor(bg, near(look, 95, 0.8), single ? 0.1 : 0.28);
    const leaves = [near(look, 140, level(0.42, 0.54)), near(look, 155, level(0.54, 0.68)), near(look, 100, level(0.48, 0.48))];
    const accents = (single ? [0.5, 0.72, 0.34] : [...brights]).map((color) => (typeof color === 'number' ? toned(look, brights[0], color) : toned(look, color, level(0.56, 0.66))));
    const bark: Skin = { main: light(look, wood, 0.12), mark: light(look, wood, 0.5), joint: deep(look, wood, 0.5) };
    const loud = accents.map((color): Skin => {
      const main = toned(look, color, level(0.6, 0.72));
      return { main, mark: light(look, main, 0.6), joint: deep(look, main, 0.6) };
    });

    // ── Behind: large pale leaves and canes in two flat tones
    const [far, farther] = [lerpColor(air, leaves[0], 0.24), lerpColor(air, leaves[0], 0.12)];
    pen.flat(air, -halfX, -halfY, halfX * 2, halfY * 2);
    for (const [layer, tone, cell, size] of [[0, farther, 1.35, 1.25], [1, far, 1.1, 0.72]] as const) {
      for (let j = Math.floor(-halfY / cell) - 1; j * cell < halfY + 1; j++) for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + 1; i++) {
        const own = rolls(backAt(layer, i, j), 5);
        if (own[4] > 0.3 + thicket * 0.7) continue;
        const [x, y] = [(i + own[0]) * cell, (j + own[1]) * cell];
        const turn = -0.5 + own[2] * 1.2 + (own[3] < 0.5 ? Math.PI : 0);
        pen.limb(tone, [polar(size * 1.4, turn + Math.PI, x, y), [x, y]], [0.03], 0);
        for (const [t, k] of [[0, 0], [0.4, 0.75], [0.4, -0.75], [0.9, 0.8], [0.9, -0.8]]) pen.at(...polar(size * t, turn + Math.PI, x, y), size * (0.75 + t * 0.2), (p) => leaf(p, tone, false, 0.24), turn + k, false, 0);
      }
    }

    // ── Canes from left to right, all leaning the same way
    const [across, down] = [2.12, 1.36];
    const lean = (tiltRoll < 0.5 ? -1 : 1) * (0.1 + (tiltRoll % 0.5) * 0.2);
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const caneY = (row: number, x: number) => offY + row * down + lean * x + Math.sin(x * 1.15 + row * 2.1 + wave1 * TAU) * 0.1;
    const reach = Math.ceil((halfY + Math.abs(lean) * halfX) / down) + 1;
    const stride = pick([1, 2, 4], strideRoll);
    const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    const inView = (x: number, y: number) => Math.abs(x) < halfX + 1 && Math.abs(y) < halfY + 1.25;
    for (let row = -reach; row <= reach; row++) {
      const line: Dot[] = [];
      for (let x = (Math.floor(-halfX / 0.27) - 2) * 0.27; x < halfX + 0.6; x += 0.27) line.push([x, caneY(row, x)]);
      if (line.every(([, y]) => Math.abs(y) > halfY + 1.3)) continue;
      // Side twigs with leaves come first, then the cane covers their roots
      for (let col = from; col <= to; col++) for (const [k, side] of [[0.16, -1], [0.3, 1], [0.5, -1], [0.66, 1], [0.84, -1], [0, 1]] as const) {
        const own = rolls(caneAt(row, col, Math.round(k * 100)), 7);
        if (own[0] > thicket) continue;
        const x = offX + (col + k + (own[1] - 0.5) * 0.1) * across;
        const y = caneY(row, x);
        if (!inView(x, y)) continue;
        const [way, long] = [own[2] < 0.5 ? -1 : 1, 0.26 + own[3] * 0.16];
        const tip: Dot = [x + way * long * 0.72, y + side * long];
        pen.limb(wood, [[x, y], [x + way * long * 0.22, y + side * long * 0.55], tip], [0.035, 0.026, 0.014]);
        const heading = Math.atan2(side * long * 0.5, way * long * 0.5);
        const tone = Math.floor(own[4] * 3);
        for (const [t, turn, size] of [[1, 0, 0.36], [0.92, 0.95, 0.3], [0.72, -0.95, 0.3]]) leafAt(pen, own[5] < 0.12 ? nth(accents, tone) : nth(leaves, tone + (t < 0.8 ? 1 : 0)), mix(x, tip[0], t), mix(y, tip[1], t), size * (0.9 + own[6] * 0.25), heading + turn, own[6] < 0.2);
      }
      for (let i = Math.floor(-halfX / 0.31) - 1; i * 0.31 < halfX + 0.3; i++) {
        const own = rolls(caneAt(row, i, 1000), 3);
        if (own[0] > 0.25 + thicket * 0.6) continue;
        const x = (i + own[1] * 0.6) * 0.31;
        const y = caneY(row, x);
        const side = own[2] < 0.5 ? -1 : 1;
        pen.poly(bark.joint, [[x - 0.05, y + side * 0.04], [x + 0.05, y + side * 0.04], [x + 0.045, y + side * 0.16]]);
      }
      pen.limb(wood, line, [0.066]);
      if (unit > 60) for (let i = Math.floor(-halfX / 0.2) - 1; i * 0.2 < halfX + 0.2; i++) {
        const own = rolls(caneAt(row, i, 2000), 3);
        const [x, dy] = [(i + own[0]) * 0.2, (own[1] - 0.5) * 0.08];
        if (own[2] < 0.16) {
          pen.disc(bark.joint, x, caneY(row, x) + dy * 0.6, 0.042, 0.03);
          pen.disc(bark.mark, x, caneY(row, x) + dy * 0.6, 0.02, 0.013);
        } else pen.line(own[2] < 0.6 ? bark.mark : bark.joint, 0.014, [x, caneY(row, x) + dy], [x + 0.1, caneY(row, x + 0.1) + dy]);
      }
    }
    // ── Who hides where
    for (let row = -reach; row <= reach; row++) for (let col = from; col <= to; col++) for (const hangs of [true, false]) {
      const x = offX + (col + wrapIndex(row, 2) * 0.5) * across;
      const y = caneY(row, x);
      if (!inView(x, y + (hangs ? 0.4 : -0.5))) continue;
      const own = rolls(sceneAt(row, col, hangs ? 1 : 0), 6);
      const serial = (col * 2 + row * 5) * stride;
      const scene = hangs ? nth(BELOW, col + row * 2 + Math.floor(firstBelow * BELOW.length)) : nth(ABOVE, serial + Math.floor(firstAbove * ABOVE.length));
      const kit: Kit = {
        look,
        wood,
        leaves,
        accents,
        paper: toned(look, lerpColor(pale, near(look, 42, 0.8), 0.12), level(0.97, 0.86)),
        skin: (index, kind) => {
          const hides = kind === 'shy' ? own[index + 1] < 0.25 + disguise * 1.25 : kind === 'bold' ? own[index + 1] < disguise * 0.8 - 0.55 : own[index + 1] < disguise;
          return hides ? bark : nth(loud, Math.floor(own[index + 3] * loud.length));
        },
        dark: lerpColor(ink, wood, 0.12),
      };
      const id = Math.floor(own[5] * 30);
      pen.at(x, y + (hangs ? 0.05 : -0.05), 0.94 * insectSize ** 0.5, (p) => scene(p, kit, id), 0, !hangs && own[0] < 0.5);
    }
    ctx.restore();
  },
};
