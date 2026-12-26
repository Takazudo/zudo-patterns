import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bookSize', label: 'Book Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tunnels', label: 'Tunnel Width', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'worms', label: 'Worms', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** At least five tones around one brightness, however poor the palette is */
function paintsOf(look: Look, level: number): string[] {
  const tones = [...new Set(look.brights.map((color) => toned(look, color, level)))];
  if (look.single || tones.length < 3) return [0, 0.16, -0.14, 0.28, -0.22].map((more) => toned(look, look.brights[0], Math.max(0.12, Math.min(0.92, level + more))));
  return tones.length < 5 ? [...tones, ...tones.slice(0, 5 - tones.length).map((color) => toned(look, color, Math.min(0.9, level + 0.2)))] : tones;
}

/** The scattered order of `count` things, so that neighbours differ */
function orderOf(rand: Rand, count: number): number[] {
  const own = forkRand(rand);
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(own() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** An endless maze without dead areas: every block of cells is a perfect maze, with one door to the block on the right and one to the block below. */
function mazeOf(rand: Rand, size: number) {
  const streamAt = forkPlaces(rand);
  const blocks = new Map<string, { right: boolean[]; down: boolean[] }>();
  const blockAt = (bx: number, by: number) => {
    const key = `${bx},${by}`;
    const known = blocks.get(key);
    if (known) return known;
    const own = streamAt(bx, by);
    const [right, down] = [Array<boolean>(size * size).fill(false), Array<boolean>(size * size).fill(false)];
    const path = [Math.floor(own() * size * size)];
    const seen = new Set(path);
    while (path.length > 0) {
      const here = path[path.length - 1];
      const [x, y] = [here % size, Math.floor(here / size)];
      const next = [x > 0 ? here - 1 : -1, x < size - 1 ? here + 1 : -1, y > 0 ? here - size : -1, y < size - 1 ? here + size : -1].filter((cell) => cell >= 0 && !seen.has(cell));
      if (next.length === 0) {
        path.pop();
        continue;
      }
      const to = pick(next, own());
      if (Math.abs(to - here) === 1) right[Math.min(here, to)] = true;
      else down[Math.min(here, to)] = true;
      seen.add(to);
      path.push(to);
    }
    right[Math.floor(own() * size) * size + size - 1] = true;
    down[(size - 1) * size + Math.floor(own() * size)] = true;
    const block = { right, down };
    blocks.set(key, block);
    return block;
  };
  const cell = (x: number, y: number) => wrap(y, size) * size + wrap(x, size);
  return {
    /** Whether the way from a cell to the one on its right is free */
    right: (x: number, y: number) => blockAt(Math.floor(x / size), Math.floor(y / size)).right[cell(x, y)],
    /** Whether the way from a cell to the one below is free */
    down: (x: number, y: number) => blockAt(Math.floor(x / size), Math.floor(y / size)).down[cell(x, y)],
  };
}

/** Height of a book; a tunnel runs through the middle of each. Worms live in every third cell. */
const CELL = 1.5;
const COVERS = 10;
/** Worms until the jokes come again */
const ROUND = 9;

const SIDES: readonly Dot[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

interface Study {
  look: Look;
  hollow: string;
  dark: string;
  white: string;
  page: string;
  wood: string;
  lamp: string;
  paints: readonly string[];
}

/** A book that lies on its side, from the left end to the right one, seen from its front edge. Its spine is on the left. */
function drawBook(pen: Pen, { look, dark, page }: Study, long: number, plan: number, cover: string, trim: string, extra: string, paper: string) {
  const h = CELL / 2;
  const thick = 0.115;
  pen.flat(dark, 0, -h, long, h * 2);
  pen.box(paper, 0.3, -h + 0.06, long - 0.42, h * 2 - 0.12, 0, 0);
  const line = lerpColor(paper, dark, 0.26);
  if (pen.pixel > 26) for (let i = 0; i < 7; i++) pen.line(line, 0.018, [0.4, -h + 0.25 + i * 0.167], [long - 0.14 - (i % 2) * 0.03, -h + 0.25 + i * 0.167]);
  pen.flat(lerpColor(page, dark, 0.14), long - 0.2, -h + 0.06, 0.08, h * 2 - 0.12);
  const shell = (c: Ctx) => {
    c.moveTo(long - 0.03, -h + 0.03);
    c.lineTo(0.3, -h + 0.03);
    c.bezierCurveTo(-0.06, -h + 0.03, -0.06, h - 0.03, 0.3, h - 0.03);
    c.lineTo(long - 0.03, h - 0.03);
    c.lineTo(long - 0.03, h - 0.03 - thick);
    c.lineTo(0.42, h - 0.03 - thick);
    c.quadraticCurveTo(0.3, 0, 0.42, -h + 0.03 + thick);
    c.lineTo(long - 0.03, -h + 0.03 + thick);
    c.closePath();
  };
  pen.form(cover, shell, 0.022);
  pen.clip(shell, () => {
    // Spines carry pictures, no titles
    const spine = (draw: (x: number) => void) => draw(0.19);
    if (plan === 0) for (const y of [-0.36, -0.12, 0.12, 0.36]) pen.flat(trim, 0, y - 0.05, 0.42, 0.1);
    else if (plan === 1) for (const y of [-0.3, 0, 0.3]) pen.disc(trim, 0.2, y, 0.08);
    else if (plan === 2) spine((x) => {
      pen.at(x, 0, 0.15, (p) => p.form(trim, starPath(5, 1, 0.45), 0));
      for (const y of [-0.4, 0.4]) pen.flat(extra, 0, y - 0.05, 0.45, 0.1);
    });
    else if (plan === 3) for (let i = 0; i < 9; i++) pen.facet(trim, [0, -0.7 + i * 0.2], [0.42, -0.6 + i * 0.2], [0.42, -0.5 + i * 0.2], [0, -0.6 + i * 0.2]);
    else if (plan === 4) {
      pen.flat(trim, 0, -0.26, 0.45, 0.52);
      pen.flat(cover, 0.08, -0.16, 0.26, 0.32);
    } else if (plan === 5) for (const y of [-0.34, 0, 0.34]) pen.facet(trim, [0.2, y - 0.14], [0.33, y], [0.2, y + 0.14], [0.07, y]);
    else if (plan === 6) {
      pen.flat(trim, 0, -h, 0.45, 0.42);
      pen.flat(extra, 0, 0.2, 0.45, 0.42);
    } else if (plan === 7) for (let y = -4; y < 5; y++) for (const x of [0, 1, 2]) if ((x + y) % 2) pen.flat(trim, 0.04 + x * 0.13, y * 0.13 - 0.06, 0.13, 0.13);
    if (plan === 8) for (let i = 0; i < 5; i++) pen.disc(trim, ...polar(0.1, i * 1.257, 0.2, 0), 0.07);
    if (plan === 8) pen.disc(extra, 0.2, 0, 0.055);
    if (plan === 9) for (const x of [0.1, 0.26]) pen.flat(trim, x, -h, 0.07, h * 2);
    for (const y of [-h + 0.03, h - 0.145]) for (let x = 0.7; x < long; x += 0.5) pen.flat(plan % 2 ? trim : light(look, cover, 0.25), x, y + 0.035, plan % 3 === 0 ? 0.36 : 0.12, 0.045, 0.02);
  });
}

type Dress = 'glasses' | 'scarf' | 'nightcap' | 'bow' | 'top' | 'lamp' | 'baker' | 'none';

/** From the tail to the neck, with a face at the end that looks to us */
function drawWorm(pen: Pen, study: Study, points: readonly Dot[], skin: string, ring: string, cloth: string, dress: Dress, mood: Mood, thick: number, size: number, turn = 0) {
  const { look, dark, white } = study;
  const last = points.length - 1;
  pen.limb(skin, points, points.map((_, i) => (i === 0 ? thick * 0.35 : i === 1 ? thick * 0.9 : thick)), 0.026);
  // Rings across the body
  const spots = sampleLimb(points, points.map(() => 1), 5);
  const gap = pen.pixel > 40 ? 2 : 3;
  for (let i = 3; i < spots.length - 3; i += gap) {
    const [x, y] = spots[i];
    const a = Math.atan2(spots[i + 1][1] - spots[i - 1][1], spots[i + 1][0] - spots[i - 1][0]);
    const w = thick * 0.86;
    pen.curve(ring, 0.045, [[x + Math.sin(a) * w, y - Math.cos(a) * w], [x + Math.cos(a) * 0.045, y + Math.sin(a) * 0.045], [x - Math.sin(a) * w, y + Math.cos(a) * w]]);
  }
  const [hx, hy] = points[last];
  if (dress === 'scarf') {
    pen.limb(cloth, [[hx + 0.12, hy + size * 0.8], [hx + 0.2, hy + size * 0.8 + 0.24]], [0.06, 0.07]);
    pen.limb(cloth, [[hx - size * 0.8, hy + size * 0.66], [hx, hy + size * 0.95], [hx + size * 0.8, hy + size * 0.66]], [0.06, 0.075, 0.06]);
  }
  pen.at(hx, hy, size, (p) => {
    p.ball(skin, 0, 0, 1, 0.96, 0, 0.1);
    p.disc(light(look, skin, 0.45), -0.42, -0.5, 0.24, 0.16);
    const tone = distinct(skin, [dark, white], 90);
    const glasses = dress === 'glasses';
    for (const s of [-1, 1]) {
      const x = s * 0.4;
      if (glasses) p.ball(white, x, -0.1, 0.36, 0.36, 0, 0.12);
      const eye = glasses ? distinct(white, [dark, look.ink], 90) : tone;
      if (mood === 'sleep') p.arc(eye, 0.12, x, -0.12, 0.2, 0.2, Math.PI - 0.2);
      else if (mood === 'laugh' || mood === 'shut') p.arc(eye, 0.12, x, 0, 0.19, Math.PI + 0.2, TAU - 0.2);
      else p.disc(eye, x + 0.03, -0.08, 0.13, 0.18);
      p.disc(withAlpha(look.single ? tone : near(look, 6, 0.5), 0.35), s * 0.64, 0.34, 0.18, 0.12);
    }
    if (glasses) p.line(tone, 0.11, [-0.06, -0.12], [0.06, -0.12]);
    if (mood === 'open') p.disc(tone, 0, 0.48, 0.16, 0.2);
    else if (mood === 'puff') p.line(tone, 0.12, [-0.18, 0.48], [0.18, 0.46]);
    else p.arc(tone, 0.12, 0, 0.3, 0.26, 0.3, Math.PI - 0.3);
    if (dress === 'nightcap') {
      p.limb(cloth, [[0, -0.8], [0.6, -1.45], [1.25, -0.95]], [0.62, 0.42, 0.1], 0.1);
      p.ball(white, 1.3, -0.82, 0.2, 0.2, 0, 0.08);
      p.limb(white, [[-0.72, -0.7], [0, -0.92], [0.72, -0.7]], [0.15, 0.15, 0.15], 0.08);
    } else if (dress === 'bow' || dress === 'top' || dress === 'baker') drawHat(p, dress, dress === 'baker' ? white : cloth, true);
    else if (dress === 'lamp') { // Like a miner
      p.stroke(cloth, 0.2, (c) => {
        c.moveTo(-0.88, -0.44);
        c.quadraticCurveTo(0, -0.86, 0.88, -0.44);
      });
      p.ball(study.lamp, 0, -0.72, 0.26, 0.26, 0, 0.1);
      p.disc(white, 0, -0.72, 0.12);
    }
  }, turn);
}

function heart(pen: Pen, color: string, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => p.form(color, (c) => {
    c.moveTo(0, 0.9);
    c.bezierCurveTo(-1.5, -0.1, -0.8, -1.15, 0, -0.45);
    c.bezierCurveTo(0.8, -1.15, 1.5, -0.1, 0, 0.9);
  }, 0.12), turn);
}

export const bookwormTunnelMaze: PatternGenerator = {
  name: 'bookworm-tunnel-maze',
  displayName: 'Bookworm Tunnel Maze',
  description:
    'Bookworms have gnawed ways through a whole library. One is stuck in a comma, two meet in a love story, and one eats nothing but recipes and has become quite round.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bookSize = getParam(options, paramDefs, 'bookSize');
    const tunnels = getParam(options, paramDefs, 'tunnels');
    const worms = getParam(options, paramDefs, 'worms');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.152 * bookSize, 32, 0.02);
    const [slideX, slideY, firstCover] = rolls(forkRand(rand), 3);
    const maze = mazeOf(rand, 4);
    const placeAt = forkPlaces(rand);
    const bookAt = forkPlaces(rand);
    const covers = orderOf(rand, COVERS);

    const dark = lerpColor(ink, near(look, 26, 0.2), 0.2);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
    const page = lerpColor(lerpColor(pale, near(look, 42, 0.82), 0.22), ink, night ? 0.16 : 0.03);
    const hollow = single ? lerpColor(ink, pale, 0.24) : lerpColor(ink, near(look, 26, night ? 0.36 : 0.44), 0.72);
    const crumb = lerpColor(page, near(look, 34, 0.6), single ? 0.2 : 0.45);
    const paints = paintsOf(look, night ? 0.42 : 0.46);
    const lights = paintsOf(look, 0.72);
    const study: Study = { look, hollow, dark, white, page, wood: near(look, 28, 0.5), lamp: near(look, 48, 0.82), paints };
    const paint = (i: number, not: string, list: readonly string[] = paints) => distinct(not, [list[wrap(i, list.length)], list[wrap(i + 1, list.length)], ...list, pale, ink], 80);
    const skins = lights.map((tone) => distinct(hollow, [tone, pale], 90));

    const offX = (slideX - 0.5) * CELL * 4;
    const offY = (slideY - 0.5) * CELL * 3;
    const cellX = (col: number) => offX + (col + 0.5) * CELL;
    const cellY = (row: number) => offY + (row + 0.5) * CELL;
    const [row0, row1] = [Math.floor((-halfY - offY) / CELL) - 1, Math.ceil((halfY - offY) / CELL)];
    const [col0, col1] = [Math.floor((-halfX - offX) / CELL) - 1, Math.ceil((halfX - offX) / CELL)];

    pen.flat(dark, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const isHome = (col: number, row: number) => wrap(col + row * 2, 3) === 0;
    /** Which story the worm of a cell lives in */
    const story = (col: number, row: number) => wrap((col + row * 2) / 3 + row * 2, ROUND);

    // Books, two to four cells long. Stories colour the paper.
    for (let row = row0; row <= row1; row++) {
      const endOf = (k: number) => (k * 3 + wrap(row * 2, 3) + (bookAt(row, k, 1)() < 0.4 ? 1 : 0)) * CELL + offX;
      for (let k = Math.floor((-halfX - offX) / (3 * CELL)) - 3; ; k++) {
        const [x0, x1] = [endOf(k), endOf(k + 1)];
        if (x0 > halfX + 0.5) break;
        if (x1 < -halfX - 0.5) continue;
        const serial = k * 3 + row * 7 + Math.floor(firstCover * 10);
        const cover = paint(serial, page);
        const [flip] = rolls(bookAt(row, k), 1);
        const middle = Math.floor(((x0 + x1) / 2 - offX) / CELL);
        const home = [middle - 1, middle, middle + 1].find((col) => isHome(col, row)) ?? middle;
        const tale = story(home, row);
        const paper = tale === 2 ? lerpColor(page, near(look, 350, 0.62), 0.4) : tale === 6 ? lerpColor(page, near(look, 48, 0.76), 0.4) : page;
        pen.at(flip < 0.5 ? x0 : x1, cellY(row), 1, (p) => drawBook(p, study, x1 - x0, covers[wrap(serial, COVERS)], cover, distinct(cover, [wrap(serial, 3) ? lights[wrap(serial + 2, lights.length)] : white, white, ink], 85), distinct(cover, [paint(serial + 3, cover), white, ink], 85), paper), 0, flip >= 0.5);
      }
    }

    // Tunnels: first the gnawed edge, then the hollow
    const wide = 0.6 * tunnels;
    const openings = (col: number, row: number) => [maze.right(col, row), maze.down(col, row), maze.right(col - 1, row), maze.down(col, row - 1)];
    const roomy = (col: number, row: number) => isHome(col, row) || openings(col, row).filter(Boolean).length > 2;
    const dig = (more: number) => {
      pen.stroke(more > 0.04 ? dark : more > 0 ? crumb : hollow, wide + more, (c) => {
        for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) {
          const [x, y] = [cellX(col), cellY(row)];
          const [right, down] = [maze.right(col, row), maze.down(col, row)];
          c.moveTo(x, y);
          c.lineTo(x + 0.001, y);
          if (right) {
            c.moveTo(x, y);
            c.lineTo(x + CELL, y);
          }
          if (down) {
            c.moveTo(x, y);
            c.lineTo(x, y + CELL);
          }
        }
      });
      ctx.fillStyle = more > 0.04 ? dark : more > 0 ? crumb : hollow;
      ctx.beginPath();
      for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) if (roomy(col, row)) {
        const [x, y, r] = [cellX(col), cellY(row), 0.54 * (0.6 + tunnels * 0.4) + more / 2];
        c0(ctx, x, y, r);
      }
      ctx.fill();
    };
    const c0 = (c: Ctx, x: number, y: number, r: number) => {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    };
    dig(0.17);
    dig(0.12);
    dig(0);
    const glow = lerpColor(hollow, study.lamp, single ? 0.2 : 0.3);

    /** The side on which the tunnel of a worm goes on, or none */
    const wayOf = (col: number, row: number) => {
      const ways = [0, 1, 2, 3].filter((i) => openings(col, row)[i]);
      return ways.length > 0 ? pick(ways, placeAt(col, row, 1)()) : -1;
    };
    const homes: { col: number; row: number }[] = [];
    for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) {
      const [x, y] = [cellX(col), cellY(row)];
      if (isHome(col, row)) homes.push({ col, row });
      else if (roomy(col, row)) { // Small rooms at the crossings
        const [a, b] = rolls(placeAt(col, row, 3), 2);
        pen.disc(glow, x, y - 0.05, 0.44);
        // No furniture under a tail
        if (SIDES.some(([dx, dy], i) => isHome(col + dx, row + dy) && wayOf(col + dx, row + dy) === (i + 2) % 4)) continue;
        pen.at(x, y + 0.3, 1, (p) => {
          if (a < 0.4) { // Lamp and a pile of books
            p.line(study.wood, 0.045, [0.17, 0.02], [0.17, -0.42]);
            p.poly(study.lamp, [[0.03, -0.36], [0.31, -0.36], [0.24, -0.58], [0.1, -0.58]], 0.02);
            [0, 1, 2].forEach((i) => p.box(paint(col + i * 2, glow), -0.32 + (i % 2) * 0.05, -0.1 - i * 0.12, 0.36, 0.11, 0.03, 0.02));
          } else if (a < 0.7) { // Armchair
            const tone = paint(col + row + 1, glow);
            p.box(tone, -0.24, -0.52, 0.48, 0.44, [0.16, 0.16, 0.03, 0.03]);
            p.box(light(look, tone, 0.3), -0.2, -0.22, 0.4, 0.14, 0.05);
            for (const s of [-1, 1]) p.box(tone, s * 0.27 - 0.08, -0.3, 0.16, 0.3, 0.07);
          } else { // Table with tea
            p.line(study.wood, 0.05, [0, 0.02], [0, -0.2]);
            p.box(study.wood, -0.28, -0.26, 0.56, 0.08, 0.04);
            p.box(white, -0.14, -0.44, 0.2, 0.18, [0.02, 0.02, 0.07, 0.07]);
            p.arc(white, 0.035, 0.08, -0.36, 0.055, -1.4, 1.4);
            p.curve(lerpColor(glow, white, 0.6), 0.035, [[-0.06, -0.5], [0, -0.57], [-0.06, -0.64]]);
          }
        }, 0, b < 0.5);
      } else {
        const [a, b] = rolls(placeAt(col, row, 3), 2);
        if (a < 0.5) for (const k of [0, 1, 2]) pen.disc(crumb, x + (k - 1) * 0.13, y + wide * 0.36 - (k === 1 ? 0.03 : 0), 0.03 + b * 0.015);
      }
    }

    for (const { col, row } of homes) {
      const [x, y] = [cellX(col), cellY(row)];
      const own = rolls(placeAt(col, row), 3);
      const tale = story(col, row);
      const index = col * 2 + row * 3;
      pen.disc(glow, x, y, 0.46);
      if (own[0] * 0.99 >= worms && tale !== 2) continue;
      const skin = skins[wrap(index, skins.length)];
      const ring = lerpColor(skin, ink, 0.28);
      const cloth = distinct(skin, [paint(index + 2, hollow, [...lights, ...paints]), white, ink], 85);
      const from = wayOf(col, row);
      const [dx, dy] = SIDES[Math.max(0, from)];
      const thick = 0.18 * (0.5 + tunnels * 0.5);
      // Bodies wind a little and end in the neighbouring cell
      const [sx, sy] = [-dy * 0.07, dx * 0.07];
      const body: Dot[] = from >= 0
        ? [[dx * 1.55, dy * 1.55], [dx * 1.2 + sx, dy * 1.2 + sy], [dx * 0.85 - sx, dy * 0.85 - sy], [dx * 0.45 + sx, dy * 0.45 + sy], [0, -0.05]]
        : [[-0.3, 0.3], [0, 0.34], [0.3, 0.25], [0.15, 0.05], [0, -0.05]];
      pen.at(x, y, 1, (p) => {
        if (tale === 4) { // The comma holds on
          p.form(white, (c) => c.arc(0, 0, 0.56, 0, TAU), 0.03);
          const points: Dot[] = [[-0.5, 0.66], [-0.45, 0.35], [-0.1, 0.2], [0.2, 0.32]];
          p.limb(skin, points, [thick * 0.4, thick * 0.8, thick * 0.9, thick * 0.9], 0.026);
          p.form(dark, (c) => {
            c.arc(-0.12, -0.12, 0.27, Math.PI * 0.62, Math.PI * 2.05);
            c.bezierCurveTo(0.17, 0.2, 0.0, 0.42, -0.3, 0.48);
            c.bezierCurveTo(-0.14, 0.34, -0.1, 0.24, -0.2, 0.14);
          }, 0);
          drawWorm(p, study, [[0.2, 0.32], [0.42, 0.2], [0.46, -0.06], [0.32, -0.3]], skin, ring, cloth, 'none', 'open', thick * 0.8, 0.24);
          for (const s of [-1, 1]) p.limb(near(look, 205, 0.7), [[0.32 + s * 0.32, -0.54], [0.32 + s * 0.38, -0.42]], [0.012, 0.03], 0.014);
        } else if (tale === 2) { // They have both reached the same line
          const other = skins[wrap(index + 2, skins.length)];
          drawWorm(p, study, [[-0.62, 0.36], [-0.42, 0.4], [-0.3, 0.26], [-0.24, 0.06]], skin, ring, cloth, 'bow', 'laugh', thick * 0.72, 0.22, 0.16);
          drawWorm(p, study, [[0.62, 0.36], [0.42, 0.4], [0.3, 0.26], [0.24, 0.06]], other, lerpColor(other, ink, 0.28), distinct(other, [paint(index + 1, hollow), white], 80), 'top', 'laugh', thick * 0.72, 0.22, -0.16);
          const red = near(look, 354, 0.5);
          for (const [hx, hy, r, a] of [[0, -0.42, 0.17, 0], [-0.4, -0.52, 0.1, -0.3], [0.42, -0.5, 0.1, 0.3]]) heart(p, red, hx, hy, r, a);
        } else if (tale === 6) { // Page after page of puddings
          p.ball(skin, 0, 0.12, 0.47, 0.41, 0, 0.026);
          for (const r of [0.16, 0.3]) p.curve(ring, 0.05, [[-0.4, r - 0.04], [0, r + 0.08], [0.4, r - 0.04]]);
          p.limb(skin, [[0.36, 0.3], [0.62, 0.42], [0.72, 0.3]], [0.13, 0.09, 0.04], 0.026);
          p.poly(white, [[-0.24, 0.06], [0.24, 0.06], [0, 0.4]], 0.02);
          drawWorm(p, study, [[0, 0.1], [0, 0], [0, -0.16]], skin, skin, cloth, 'baker', 'laugh', 0.13, 0.26);
          p.at(-0.5, 0.36, 0.2, (q) => { // Pudding
            q.ball(white, 0, 0.5, 1, 0.22, 0, 0.1);
            q.form(near(look, 28, 0.54), (c) => {
              c.moveTo(-0.7, 0.45);
              c.lineTo(-0.45, -0.5);
              c.lineTo(0.45, -0.5);
              c.lineTo(0.7, 0.45);
              c.closePath();
            }, 0.1);
            q.ball(near(look, 354, 0.5), 0, -0.68, 0.25, 0.25, 0, 0.1);
          });
        } else {
          const dress = (['glasses', 'lamp', 'scarf', 'glasses', 'nightcap', 'top', 'bow', 'scarf', 'glasses'] as const)[tale];
          drawWorm(p, study, body, skin, ring, cloth, dress, dress === 'nightcap' ? 'sleep' : pick(['smile', 'laugh', 'smile', 'open'] as const, own[2]), thick, 0.34 * (0.6 + tunnels * 0.4), (own[1] - 0.5) * 0.4);
          if (dress === 'glasses' && dy <= 0) p.at(0, 0.36, 1, (q) => { // Reads what is left of the page
            q.poly(white, [[0, 0.02], [-0.26, -0.06], [-0.26, 0.12], [0, 0.2]], 0.02);
            q.poly(white, [[0, 0.02], [0.26, -0.06], [0.26, 0.12], [0, 0.2]], 0.02);
            for (const s of [-1, 1]) for (const l of [0.02, 0.08]) q.line(lerpColor(white, dark, 0.45), 0.014, [s * 0.05, l + 0.03], [s * 0.2, l - 0.015]);
          });
        }
      });
    }
    ctx.restore();
  },
};
