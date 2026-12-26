import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'materials', label: 'Materials', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'streetLife', label: 'Street Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Papers. Every piece has its shadow, and the cut edge catches the light. ─────────

interface Shop {
  look: Look;
  card: string;
  dark: string;
  white: string;
  foil: string;
  lamp: string;
  shadow: string;
  pencil: string;
  /** Coloured papers */
  papers: readonly string[];
  hues: Record<'red' | 'gold' | 'green' | 'blue' | 'pink' | 'plum', string>;
  /** Share of printed papers */
  rich: number;
}

type Print = 'plain' | 'flutes' | 'dots' | 'stripes' | 'grid' | 'waves' | 'lining' | 'stars' | 'dress';
type Area = readonly [x0: number, y0: number, x1: number, y1: number];

/** What is printed on a paper. Never letters. */
function printed(pen: Pen, print: Print, color: string, [x0, y0, x1, y1]: Area) {
  if (pen.pixel < 60 && (print === 'lining' || print === 'grid' || print === 'dress')) return;
  const span = (step: number, from: number, to: number) => Array.from({ length: Math.max(0, Math.ceil((to - from) / step)) }, (_, i) => from + i * step);
  if (print === 'flutes') for (const x of span(0.034, x0 + 0.012, x1)) pen.flat(color, x, y0, 0.012, y1 - y0);
  else if (print === 'stripes') for (const x of span(0.09, x0, x1)) pen.flat(color, x, y0, 0.045, y1 - y0);
  else if (print === 'grid') {
    for (const x of span(0.06, x0 + 0.02, x1)) pen.line(color, 0.007, [x, y0], [x, y1]);
    for (const y of span(0.06, y0 + 0.02, y1)) pen.line(color, 0.007, [x0, y], [x1, y]);
  } else if (print === 'waves') for (const y of span(0.07, y0 + 0.02, y1 + 0.03)) pen.line(color, 0.018, ...span(0.045, x0 - 0.02, x1 + 0.05).map((x, i): Dot => [x, y + (i % 2 ? -0.018 : 0.018)]));
  else if (print === 'lining') for (const x of span(0.045, x0 - (y1 - y0), x1)) {
    pen.line(color, 0.009, [x, y0], [x + (y1 - y0), y1]);
    pen.line(color, 0.009, [x + (y1 - y0), y0], [x, y1]);
  } else if (print === 'dress') {
    for (const [i, y] of span(0.1, y0 + 0.05, y1).entries()) for (const x of span(0.055, x0, x1)) pen.line(color, 0.01, [x, y + Math.sin(x * 5 + i) * 0.02], [x + 0.03, y + Math.sin(x * 5 + 0.15 + i) * 0.02]);
  } else if (print !== 'plain') for (const [j, y] of span(0.085, y0 + 0.03, y1 + 0.03).entries()) for (const x of span(0.1, x0 + (j % 2) * 0.05, x1 + 0.03)) {
    if (print === 'dots') pen.disc(color, x, y, 0.022);
    else {
      pen.line(color, 0.014, [x - 0.024, y], [x + 0.024, y]);
      pen.line(color, 0.014, [x, y - 0.024], [x, y + 0.024]);
    }
  }
}

interface Paper { color: string; print?: Print; tint?: string }

/** A piece cut with scissors and glued on */
function piece(pen: Pen, shop: Shop, points: readonly Dot[], { color, print = 'plain', tint }: Paper, lift = 0.022) {
  const trace = (c: Ctx) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  pen.facet(shop.shadow, ...points.map(([x, y]): Dot => [x + lift, y + lift * 1.1]));
  pen.form(color, trace, 0);
  if (print !== 'plain') {
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    pen.clip(trace, () => printed(pen, print, tint ?? deep(shop.look, color, 0.16), [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
  }
  pen.stroke(light(shop.look, color, shop.look.night ? 0.3 : 0.6), 0.008, trace);
}

const rect = (x: number, y: number, w: number, h: number, lean = 0): Dot[] => [[x + lean, y], [x + w + lean * 0.6, y + lean * 0.3], [x + w, y + h], [x, y + h]];

/** Torn by hand: a white, ragged edge shows round the colour */
function tornPiece(pen: Pen, shop: Shop, points: readonly Dot[], paper: Paper, rough: number, phase: number, first = 0) {
  const ragged = (seed: number, out: number): Dot[] => points.flatMap(([x, y], at): Dot[] => {
    const [x1, y1] = points[(at + 1) % points.length];
    const i = first + at;
    const long = Math.hypot(x1 - x, y1 - y);
    const n = Math.max(1, Math.round(long / 0.085));
    return Array.from({ length: n }, (_, k): Dot => {
      const t = k / n;
      const off = out + Math.sin(seed + i * 5.1 + k * 2.4) * rough + Math.sin(seed * 2 + i * 3.7 + k * 5.3) * rough * 0.7;
      return [x + (x1 - x) * t + ((y1 - y) / long) * off, y + (y1 - y) * t - ((x1 - x) / long) * off];
    });
  });
  piece(pen, shop, ragged(phase, rough * 1.6), { color: shop.look.night ? lerpColor(shop.white, paper.color, 0.45) : shop.white });
  const inner = ragged(phase + 0.5, -rough * 0.4);
  const trace = (c: Ctx) => {
    for (const point of inner) c.lineTo(...point);
    c.closePath();
  };
  pen.form(paper.color, trace, 0);
  const [xs, ys] = [inner.map(([x]) => x), inner.map(([, y]) => y)];
  if (paper.print) pen.clip(trace, () => printed(pen, paper.print!, paper.tint ?? deep(shop.look, paper.color, 0.12), [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
}

/** The cut side of corrugated card: a wave between two sheets */
function cutEdge(pen: Pen, shop: Shop, x0: number, x1: number, y: number, h = 0.05) {
  const { card, look } = shop;
  pen.flat(shop.shadow, x0 + 0.015, y + 0.015, x1 - x0, h);
  pen.flat(deep(look, card, 0.34), x0, y, x1 - x0, h);
  const step = 0.034;
  const n = Math.max(2, Math.round((x1 - x0) / step));
  pen.line(light(look, card, 0.4), h * 0.2, ...Array.from({ length: n + 1 }, (_, i): Dot => [mix(x0, x1, i / n), y + h * (i % 2 ? 0.25 : 0.75)]));
  for (const edge of [y, y + h]) pen.line(light(look, card, 0.12), h * 0.2, [x0, edge], [x1, edge]);
}

function tape(pen: Pen, { hues, white }: Shop, x: number, y: number, long: number, turn: number, k = 0) {
  pen.at(x, y, 1, (p) => {
    const color = withAlpha(nth([white, hues.gold, hues.pink], k), 0.72);
    p.poly(color, [[-long / 2, -0.035], [-long / 2 + 0.012, -0.012], [-long / 2, 0.01], [-long / 2 + 0.012, 0.035], [long / 2, 0.035], [long / 2 - 0.012, 0.012], [long / 2, -0.01], [long / 2 - 0.012, -0.035]], 0);
  }, turn);
}

/** Kitchen foil with creases, framed by pencil lines that cross at the corners */
function pane(pen: Pen, shop: Shop, x: number, y: number, w: number, h: number, lit: boolean) {
  const { look, foil, lamp, pencil } = shop;
  const color = lit ? lamp : foil;
  pen.flat(shop.shadow, x + 0.01, y + 0.012, w, h);
  pen.flat(color, x, y, w, h);
  pen.facet(light(look, color, 0.55), [x, y], [x + w * 0.62, y], [x + w * 0.2, y + h * 0.7]);
  pen.facet(deep(look, color, 0.16), [x + w, y + h * 0.3], [x + w, y + h], [x + w * 0.36, y + h]);
  if (pen.pixel < 90) return;
  const o = 0.016;
  pen.line(pencil, 0.007, [x - o, y], [x + w + o, y]);
  pen.line(pencil, 0.007, [x - o, y + h], [x + w + o, y + h]);
  pen.line(pencil, 0.007, [x, y - o], [x, y + h + o]);
  pen.line(pencil, 0.007, [x + w, y - o], [x + w, y + h + o]);
  pen.line(pencil, 0.007, [x + w / 2, y], [x + w / 2, y + h]);
}

function button(pen: Pen, { look, shadow }: Shop, color: string, x: number, y: number, r: number) {
  pen.disc(shadow, x + r * 0.15, y + r * 0.2, r);
  pen.disc(color, x, y, r);
  pen.arc(deep(look, color, 0.25), r * 0.13, x, y, r * 0.72, 0, TAU);
  for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pen.disc(deep(look, color, 0.6), x + i * r * 0.2, y + j * r * 0.2, r * 0.12);
}

function bottleCap(pen: Pen, { look, shadow }: Shop, color: string, x: number, y: number, r: number, turn: number) {
  const teeth = (size: number, dx = 0) => Array.from({ length: 42 }, (_, i): Dot => polar(size * (i % 2 ? 1 : 0.92), turn + (i / 42) * TAU, x + dx, y + dx));
  pen.facet(shadow, ...teeth(r, 0.03));
  pen.facet(deep(look, color, 0.18), ...teeth(r));
  for (let i = 0; i < 21; i++) pen.line(light(look, color, 0.4), r * 0.05, polar(r * 0.8, turn + (i / 21) * TAU, x, y), polar(r * 0.95, turn + (i / 21) * TAU, x, y));
  pen.disc(color, x, y, r * 0.78);
  pen.disc(light(look, color, 0.24), x, y, r * 0.6);
}

/** A bus ticket: round bites at the ends, a coloured band, holes from the punch. No figures. */
function ticket(pen: Pen, shop: Shop, color: string, x: number, y: number, w: number, h: number, turn = 0) {
  const { look, white } = shop;
  pen.at(x, y, 1, (p) => {
    const trace = (dx: number) => (c: Ctx) => {
      c.moveTo(-w / 2 + dx, -h / 2 + dx);
      c.lineTo(w / 2 + dx, -h / 2 + dx);
      c.arc(w / 2 + dx, dx, h * 0.18, -Math.PI / 2, Math.PI / 2, true);
      c.lineTo(w / 2 + dx, h / 2 + dx);
      c.lineTo(-w / 2 + dx, h / 2 + dx);
      c.arc(-w / 2 + dx, dx, h * 0.18, Math.PI / 2, -Math.PI / 2, true);
      c.closePath();
    };
    p.form(shop.shadow, trace(0.02), 0);
    p.form(lerpColor(white, color, 0.35), trace(0), 0);
    p.flat(color, -w / 2 + h * 0.3, -h * 0.34, w - h * 0.6, h * 0.24);
    for (let i = 0; i < 4; i++) p.flat(deep(look, color, 0.1), -w / 2 + h * 0.34 + i * w * 0.13, h * 0.06, w * 0.08, h * 0.08);
    p.disc(deep(look, color, 0.5), w * 0.3, h * 0.14, h * 0.09);
    p.disc(deep(look, color, 0.5), w * 0.2, h * 0.2, h * 0.06);
    p.line(withAlpha(look.ink, 0.35), 0.007, ...[-0.44, -0.3, -0.16, 0, 0.16, 0.3, 0.44].map((t): Dot => [w * 0.12, h * t]));
  }, turn);
}

// ── People and animals from pattern paper ─────────

interface Life { shop: Shop; own: readonly number[]; k: number }
type Pair = readonly [Dot, Dot];

/** One tall, with pins at the joints */
function paperPerson(pen: Pen, { shop, own, k }: Life, { hands, feet = [[-0.12, 0], [0.12, 0]], face = 0, skirt = false }: { hands: Pair; feet?: Pair; face?: number; skirt?: boolean }) {
  const { look, papers, white, pencil, hues } = shop;
  const coat = nth(papers, k);
  const skin = pick(look.skins, own[0]);
  const hair = distinct(skin, [pick(look.hairs, own[1]), ...look.hairs, look.ink], 60);
  const prints: readonly Print[] = ['dots', 'stripes', 'waves', 'dress', 'stars', 'lining'];
  const strip = (from: Dot, to: Dot, w0: number, w1: number, color: string) => {
    const a = Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI / 2;
    piece(pen, shop, [polar(w0, a, ...from), polar(w1, a, ...to), polar(-w1, a, ...to), polar(-w0, a, ...from)], { color }, 0.014);
  };
  for (const [i, foot] of feet.entries()) {
    strip([i ? 0.07 : -0.07, -0.44], [foot[0], foot[1] - 0.03], 0.05, 0.036, skirt ? skin : nth(papers, k + 3));
    const s = face || (i ? 1 : -1);
    piece(pen, shop, [[foot[0] - s * 0.05, foot[1] - 0.06], [foot[0] + s * 0.03, foot[1] - 0.06], [foot[0] + s * 0.11, foot[1]], [foot[0] - s * 0.05, foot[1]]], { color: look.night ? white : look.ink }, 0.01);
  }
  const wide = skirt ? 0.24 : 0.16;
  piece(pen, shop, [[-0.1, -0.76], [0.1, -0.76], [0.13, -0.6], [wide, -0.34], [-wide, -0.34], [-0.13, -0.6]], { color: coat, print: nth(prints, k + Math.floor(own[2] * 6)), tint: distinct(coat, [white, hues.gold, look.ink], 90) }, 0.018);
  for (const [i, hand] of hands.entries()) {
    const start: Dot = [i ? 0.1 : -0.1, -0.71];
    strip(start, hand, 0.045, 0.034, deep(look, coat, 0.08));
    pen.disc(skin, ...hand, 0.045);
    pen.disc(hues.gold, ...start, 0.02);
  }
  // Head
  pen.disc(shop.shadow, 0.02, -0.87, 0.125);
  const hat = Math.floor(own[3] * 5);
  if (hat === 1) pen.disc(hair, 0, -0.86, 0.17, 0.16);
  if (hat === 2) for (const s of [-1, 1]) pen.disc(hair, s * 0.13, -0.92, 0.06);
  pen.disc(skin, 0, -0.88, 0.125);
  pen.form(hair, (c) => {
    c.arc(0, -0.89, 0.13, Math.PI * (face > 0 ? 0.86 : 0.98), TAU + (face < 0 ? 0.42 : 0.06));
    c.quadraticCurveTo(face * 0.02, -0.94, -0.1, -0.88);
    c.closePath();
  }, 0);
  if (hat === 0) piece(pen, shop, [[-0.17, -0.94], [0, -1.16], [0.17, -0.94]], { color: nth(papers, k + 1), print: 'stripes' }, 0.012);
  if (hat === 3) {
    piece(pen, shop, [[-0.1, -0.97], [-0.09, -1.09], [0.09, -1.09], [0.1, -0.97]], { color: nth(papers, k + 2) }, 0.01);
    piece(pen, shop, [[-0.18, -0.98], [0.18, -0.98], [0.18, -0.95], [-0.18, -0.95]], { color: nth(papers, k + 2) }, 0.01);
  }
  const line = distinct(skin, [look.ink, pencil, white], 60);
  for (const s of [-1, 1]) pen.disc(line, face * 0.045 + s * 0.042, -0.875, 0.012);
  pen.arc(line, 0.011, face * 0.045, -0.85, 0.032, 0.3, Math.PI - 0.3);
  for (const s of [-1, 1]) pen.disc(withAlpha(hues.red, 0.4), face * 0.045 + s * 0.075, -0.845, 0.02);
}

const string = (pen: Pen, shop: Shop, points: readonly Dot[], width = 0.018) => {
  pen.curve(deep(shop.look, shop.white, 0.45), width * 1.7, points);
  pen.curve(lerpColor(shop.white, shop.hues.gold, 0.25), width, points);
};

function cardDog(pen: Pen, shop: Shop, color: string) {
  const { look } = shop;
  for (const x of [-0.17, -0.08, 0.12, 0.2]) piece(pen, shop, rect(x - 0.025, -0.18, 0.05, 0.18), { color }, 0.01);
  piece(pen, shop, [[-0.24, -0.34], [0.2, -0.32], [0.24, -0.14], [-0.22, -0.14]], { color, print: 'flutes' }, 0.014);
  piece(pen, shop, [[-0.24, -0.33], [-0.36, -0.5], [-0.31, -0.52], [-0.18, -0.34]], { color }, 0.01);
  piece(pen, shop, [[0.12, -0.5], [0.3, -0.5], [0.44, -0.4], [0.42, -0.33], [0.14, -0.3]], { color }, 0.014);
  piece(pen, shop, [[0.13, -0.51], [0.2, -0.5], [0.17, -0.32], [0.08, -0.36]], { color: deep(look, color, 0.4) }, 0.01);
  pen.disc(look.ink, 0.27, -0.43, 0.018);
  pen.disc(look.ink, 0.43, -0.385, 0.025);
}

/** Made from a brown envelope: the flap is the wing, the window shows its breast */
function pigeon(pen: Pen, shop: Shop, flying: boolean) {
  const { look, card, hues, foil } = shop;
  const brown = lerpColor(card, hues.gold, 0.12);
  if (!flying) for (const x of [-0.05, 0.06]) pen.line(hues.red, 0.024, [x, -0.12], [x + 0.01, 0], [x + 0.06, 0]);
  piece(pen, shop, [[-0.22, -0.26], [-0.56, -0.2], [-0.54, -0.08], [-0.2, -0.12]], { color: deep(look, brown, 0.12) });
  piece(pen, shop, [[-0.28, -0.38], [0.24, -0.4], [0.28, -0.12], [-0.24, -0.08]], { color: brown });
  pen.box(foil, 0.02, -0.3, 0.2, 0.13, 0.03, 0.008);
  pen.facet(light(look, foil, 0.5), [0.04, -0.29], [0.13, -0.29], [0.06, -0.19]);
  piece(pen, shop, [[0.12, -0.36], [0.2, -0.6], [0.32, -0.62], [0.36, -0.5], [0.27, -0.3]], { color: light(look, brown, 0.16) });
  piece(pen, shop, [[0.34, -0.56], [0.45, -0.51], [0.34, -0.49]], { color: hues.gold }, 0.01);
  pen.disc(look.pale, 0.28, -0.55, 0.026);
  pen.disc(look.ink, 0.285, -0.55, 0.014);
  // The flap, with its gummed edge
  const wing: Dot[] = flying ? [[-0.26, -0.36], [0.2, -0.36], [-0.12, -0.84]] : [[-0.3, -0.38], [0.18, -0.38], [-0.12, -0.12]];
  piece(pen, shop, wing, { color: light(look, brown, 0.1), print: 'lining', tint: lerpColor(brown, hues.blue, 0.6) });
}

/** Rolled up from a strip of corrugated card */
function snail(pen: Pen, shop: Shop) {
  const { look, card, hues } = shop;
  piece(pen, shop, [[-0.3, -0.07], [0.24, -0.08], [0.3, -0.28], [0.38, -0.28], [0.36, 0], [-0.34, 0]], { color: hues.pink });
  for (const x of [0.31, 0.37]) {
    pen.line(deep(look, hues.pink, 0.3), 0.014, [x, -0.27], [x + 0.02, -0.38]);
    pen.disc(look.ink, x + 0.02, -0.38, 0.018);
  }
  pen.disc(shop.shadow, 0.0, -0.2, 0.22);
  pen.disc(card, -0.02, -0.23, 0.22);
  const turnOf = (a: number, more: number): Dot => polar(0.02 + a * 0.0106 + more, a, -0.02, -0.23);
  pen.line(deep(look, card, 0.36), 0.03, ...Array.from({ length: 60 }, (_, i) => turnOf(i * 0.314, 0)));
  pen.line(light(look, card, 0.45), 0.011, ...Array.from({ length: 110 }, (_, i) => turnOf(i * 0.171, i % 2 ? 0.011 : -0.011)));
}

function paperCat(pen: Pen, shop: Shop) {
  const { look, white, hues } = shop;
  const coat = look.night ? lerpColor(look.ink, look.pale, 0.24) : lerpColor(look.ink, hues.plum, 0.12);
  piece(pen, shop, [[-0.12, 0], [-0.13, -0.22], [-0.05, -0.34], [0.08, -0.32], [0.13, 0]], { color: coat });
  piece(pen, shop, [[-0.11, -0.03], [-0.3, -0.08], [-0.28, -0.32], [-0.23, -0.3], [-0.23, -0.12], [-0.1, -0.09]], { color: coat }, 0.01);
  piece(pen, shop, [[-0.13, -0.56], [-0.06, -0.48], [0.06, -0.48], [0.13, -0.56], [0.14, -0.38], [0.07, -0.3], [-0.07, -0.3], [-0.14, -0.38]], { color: coat }, 0.012);
  for (const s of [-1, 1]) {
    pen.facet(hues.gold, [s * 0.03, -0.41], [s * 0.09, -0.44], [s * 0.08, -0.39]);
    for (const y of [-0.37, -0.34]) pen.line(white, 0.007, [s * 0.05, -0.36], [s * 0.2, y]);
  }
  pen.disc(hues.pink, 0, -0.375, 0.016);
}

type Act = readonly [room: number, draw: (pen: Pen, life: Life) => void];

/** Who is on the street. One person is one unit tall. */
const STREET: readonly Act[] = [
  [1.5, (pen, life) => { // Walks the dog on a string
    paperPerson(pen, life, { hands: [[-0.26, -0.46], [0.27, -0.55]], feet: [[-0.2, 0], [0.18, 0]], face: 1 });
    pen.at(0.72, 0, 0.95, (p) => cardDog(p, life.shop, life.shop.card));
    string(pen, life.shop, [[0.27, -0.55], [0.5, -0.36], [0.84, -0.38]]);
  }],
  [1.5, (pen, life) => { // Bicycle with buttons for wheels
    const { shop, k } = life;
    const frame = nth(shop.papers, k + 2);
    pen.at(-0.02, -0.16, 1, (p) => paperPerson(p, life, { hands: [[0.24, -0.56], [0.28, -0.54]], feet: [[-0.04, -0.06], [0.14, -0.16]], face: 1 }));
    for (const line of [[[-0.36, -0.19], [-0.08, -0.5], [0.3, -0.46], [0.38, -0.19]], [[-0.08, -0.5], [0.04, -0.18], [0.3, -0.46]], [[-0.36, -0.19], [0.04, -0.18]], [[0.3, -0.46], [0.28, -0.7]]] as Dot[][]) pen.line(frame, 0.034, ...line);
    button(pen, shop, nth(shop.papers, k), -0.36, -0.19, 0.19);
    button(pen, shop, nth(shop.papers, k), 0.38, -0.19, 0.19);
  }],
  [1.05, (pen, life) => { // Balloons punched from paper
    const { shop } = life;
    for (const [i, [x, y]] of ([[0.14, -1.5], [0.42, -1.42], [0.28, -1.24]] as Dot[]).entries()) {
      string(pen, shop, [[0.26, -0.8], [0.27, -1.0], [x, y]], 0.008);
      pen.disc(shop.shadow, x + 0.02, y + 0.03, 0.14);
      pen.disc(nth(shop.papers, life.k + i + 1), x, y, 0.14);
      pen.disc(withAlpha(shop.white, 0.5), x - 0.05, y - 0.05, 0.03);
    }
    paperPerson(pen, life, { hands: [[-0.24, -0.4], [0.26, -0.8]], skirt: true });
  }],
  [1.0, (pen, life) => { // Umbrella from a cake case
    const { shop } = life;
    const color = nth(shop.papers, life.k + 4);
    pen.line(shop.look.night ? shop.white : shop.look.ink, 0.02, [0.24, -0.56], [0.24, -1.2]);
    piece(pen, shop, [[-0.16, -1.1], [-0.1, -1.26], [0.06, -1.38], [0.24, -1.42], [0.42, -1.38], [0.58, -1.26], [0.64, -1.1], [0.54, -1.14], [0.44, -1.1], [0.34, -1.14], [0.24, -1.1], [0.14, -1.14], [0.04, -1.1], [-0.06, -1.14]], { color, print: 'stripes', tint: shop.white });
    paperPerson(pen, life, { hands: [[-0.23, -0.42], [0.24, -0.62]], feet: [[-0.16, 0], [0.16, 0]], face: -1, skirt: true });
  }],
  [1.0, (pen, { shop }) => pen.at(0.02, 0, 1.25, (p) => pigeon(p, shop, false))],
  [1.1, (pen, life) => { // Two old friends, one bench
    const { shop } = life;
    for (const [x, k] of [[-0.24, 0], [0.24, 3]]) pen.at(x, -0.12, 0.92, (p) => paperPerson(p, { ...life, k: life.k + k, own: [life.own[k ? 4 : 0], life.own[5], life.own[2], life.own[k ? 6 : 3]] }, { hands: [[-0.14, -0.4], [0.14, -0.4]], face: k ? -1 : 1, skirt: k > 0 }));
    piece(pen, shop, rect(-0.52, -0.42, 1.04, 0.09), { color: shop.card, print: 'waves' });
    for (const x of [-0.42, 0.36]) piece(pen, shop, rect(x, -0.33, 0.06, 0.33), { color: shop.dark });
  }],
  [1.3, (pen, life) => { // Pushes a matchbox with a baby in it
    const { shop } = life;
    paperPerson(pen, life, { hands: [[0.26, -0.5], [0.3, -0.47]], feet: [[-0.2, 0], [0.14, 0]], face: 1, skirt: true });
    pen.line(shop.dark, 0.026, [0.28, -0.5], [0.5, -0.34]);
    pen.disc(pick(shop.look.skins, life.own[4]), 0.84, -0.44, 0.09);
    for (const s of [-1, 1]) pen.disc(shop.look.ink, 0.84 + s * 0.03, -0.44, 0.009);
    piece(pen, shop, [[0.42, -0.4], [0.98, -0.4], [0.94, -0.14], [0.46, -0.14]], { color: nth(shop.papers, life.k + 1), print: 'dots', tint: shop.white });
    for (const x of [0.54, 0.86]) button(pen, shop, nth(shop.papers, life.k + 5), x, -0.09, 0.09);
  }],
  [1.0, (pen, life) => { // Plays the guitar, and the hat is for coins
    const { shop } = life;
    paperPerson(pen, life, { hands: [[0.0, -0.52], [0.34, -0.72]], feet: [[-0.13, 0], [0.13, 0]] });
    pen.line(shop.dark, 0.05, [-0.02, -0.52], [0.38, -0.76]);
    for (const [x, y, r] of [[-0.16, -0.44, 0.13], [-0.02, -0.52, 0.1]]) pen.disc(shop.hues.gold, x, y, r);
    pen.disc(shop.dark, -0.07, -0.49, 0.045);
    pen.disc(life.shop.look.skins[0], 0.0, -0.5, 0.03);
    piece(pen, shop, [[0.3, -0.12], [0.62, -0.12], [0.56, 0], [0.36, 0]], { color: shop.dark });
    for (const x of [0.4, 0.5]) pen.disc(shop.hues.gold, x, -0.13, 0.03);
  }],
  [0.95, (pen, { shop }) => pen.at(0, 0, 1.15, (p) => snail(p, shop))],
  [1.0, (pen, life) => { // Fixes the town with tape
    const { shop } = life;
    for (const x of [0.2, 0.42]) pen.line(shop.dark, 0.034, [x, 0], [x + 0.08, -1.2]);
    for (let i = 1; i < 7; i++) pen.line(shop.card, 0.03, [0.2 + i * 0.012, -i * 0.17], [0.42 + i * 0.012, -i * 0.17]);
    paperPerson(pen, life, { hands: [[-0.28, -0.72], [0.24, -0.66]], feet: [[-0.13, 0], [0.12, 0]] });
    pen.arc(shop.hues.gold, 0.06, -0.32, -0.74, 0.08, 0, TAU);
    tape(pen, shop, -0.46, -0.72, 0.18, 0.4, 1);
  }],
  [1.6, (pen, life) => { // Bus from a box, with buttons for wheels
    const { shop, own, k } = life;
    const color = nth(shop.papers, k);
    piece(pen, shop, [[-0.66, -0.76], [0.56, -0.76], [0.7, -0.58], [0.7, -0.14], [-0.66, -0.14]], { color, print: shop.rich > 0.4 ? 'flutes' : 'plain' });
    piece(pen, shop, rect(-0.66, -0.36, 1.36, 0.07), { color: shop.white }, 0.006);
    for (const [i, x] of [-0.58, -0.28, 0.02, 0.34].entries()) {
      pane(pen, shop, x, -0.68, 0.22, 0.26, own[i] < 0.4);
      if (i < 3) pen.at(x + 0.11, -0.32, 0.62, (p) => {
        const skin = pick(shop.look.skins, own[i + 3]);
        p.disc(distinct(skin, [pick(shop.look.hairs, own[i + 5]), shop.look.ink], 50), 0, -0.36, 0.11);
        p.disc(skin, 0, -0.33, 0.1);
        for (const s of [-1, 1]) p.disc(shop.look.ink, s * 0.035, -0.33, 0.012);
        p.arc(shop.look.ink, 0.012, 0, -0.31, 0.03, 0.3, 2.8);
      });
    }
    for (const x of [-0.38, 0.4]) button(pen, shop, shop.look.night ? shop.card : shop.dark, x, -0.13, 0.14);
  }],
  [0.7, (pen, { shop }) => pen.at(0, 0, 1.2, (p) => paperCat(p, shop))],
  [1.7, (pen, { shop, k }) => { // A horse on wheels, pulled by a child
    const { look, white, card } = shop;
    piece(pen, shop, rect(-0.5, -0.12, 0.72, 0.06), { color: shop.dark });
    for (const x of [-0.38, 0.1]) button(pen, shop, nth(shop.papers, k), x, -0.06, 0.07);
    piece(pen, shop, [[-0.42, -0.12], [-0.42, -0.5], [0.02, -0.5], [0.08, -0.76], [0.2, -0.82], [0.34, -0.66], [0.3, -0.6], [0.18, -0.62], [0.12, -0.12], [0.02, -0.12], [0.0, -0.3], [-0.3, -0.3], [-0.32, -0.12]], { color: white, print: 'stars', tint: lerpColor(white, card, 0.7) });
    piece(pen, shop, [[0.03, -0.54], [0.06, -0.78], [0.18, -0.84], [0.12, -0.7], [0.1, -0.5]], { color: nth(shop.papers, k + 1) }, 0.01);
    pen.disc(look.ink, 0.21, -0.72, 0.018);
    string(pen, shop, [[0.22, -0.1], [0.44, -0.12], [0.62, -0.32]]);
    pen.at(0.82, 0, 0.78, (p) => paperPerson(p, { shop, k: k + 2, own: [0.7, 0.4, 0.5, 0.3] }, { hands: [[-0.26, -0.42], [0.24, -0.46]], feet: [[-0.16, 0], [0.18, 0]], face: 1 }));
  }],
];

// ── Houses. They stand on y = 0. ─────────

interface Plot { shop: Shop; own: readonly number[]; k: number }
type House = readonly [room: number, draw: (pen: Pen, plot: Plot) => void];

/** Coloured paper, or plain card where there was no coloured paper */
const paperOf = ({ shop, own, k }: Plot, i: number, print: Print): Paper => {
  const plain = own[(i * 3 + 1) % own.length] > shop.rich;
  const color = plain ? nth([shop.card, light(shop.look, shop.card, 0.3), deep(shop.look, shop.card, 0.12)], k + i) : nth(shop.papers, k + i);
  return { color, print: plain ? 'flutes' : print, tint: plain ? undefined : lerpColor(color, distinct(color, [shop.white, shop.look.ink], 90), 0.5) };
};

function windows(pen: Pen, { shop, own }: Plot, xs: readonly number[], ys: readonly number[], w: number, h: number) {
  xs.forEach((x, i) => ys.forEach((y, j) => pane(pen, shop, x, y, w, h, own[(i * 2 + j * 3) % own.length] < (shop.look.night ? 0.7 : 0.3))));
}

function door(pen: Pen, { shop, k }: Plot, x: number, w = 0.16, h = 0.27) {
  const color = nth(shop.papers, k + 3);
  piece(pen, shop, [[x, 0], [x, -h + 0.05], [x + w / 2, -h], [x + w, -h + 0.05], [x + w, 0]], { color });
  pen.disc(shop.hues.gold, x + w * 0.78, -h * 0.45, 0.014);
}

const HOUSES: readonly House[] = [
  [0.7, (pen, plot) => { // Corrugated tower under two tickets
    const { shop, k } = plot;
    piece(pen, shop, rect(-0.28, -0.98, 0.56, 0.98), { color: shop.card, print: 'flutes' });
    cutEdge(pen, shop, -0.3, 0.3, -0.5);
    windows(pen, plot, [-0.2, 0.05], [-0.88, -0.68, -0.4], 0.14, 0.13);
    door(pen, plot, -0.08);
    ticket(pen, shop, nth(shop.papers, k), -0.17, -1.07, 0.46, 0.22, -0.5);
    ticket(pen, shop, nth(shop.papers, k + 1), 0.17, -1.07, 0.46, 0.22, 0.5);
  }],
  [0.66, (pen, plot) => { // Milk carton
    const { shop, k } = plot;
    const { white, look } = shop;
    piece(pen, shop, rect(-0.26, -0.72, 0.52, 0.72), { color: white });
    piece(pen, shop, [[-0.26, -0.72], [-0.12, -0.98], [0.12, -0.98], [0.26, -0.72]], { color: lerpColor(white, look.ink, 0.1) });
    piece(pen, shop, rect(-0.14, -1.08, 0.28, 0.12), { color: white });
    pen.line(shop.pencil, 0.007, [-0.26, -0.72], [0, -0.96], [0.26, -0.72]);
    piece(pen, shop, rect(-0.26, -0.3, 0.52, 0.12), paperOf(plot, 1, 'waves'), 0.006);
    windows(pen, plot, [-0.19, 0.06], [-0.62, -0.46], 0.13, 0.1);
    door(pen, plot, 0.02, 0.15, 0.24);
    piece(pen, shop, rect(-0.17, -0.2, 0.1, 0.09), { color: nth(shop.papers, k + 2) }, 0.008);
  }],
  [0.98, (pen, plot) => { // Envelope with its flap up
    const { shop } = plot;
    const paper = paperOf(plot, 0, 'lining');
    piece(pen, shop, [[-0.42, -0.56], [0, -0.98], [0.42, -0.56]], { ...paper, print: 'lining' });
    piece(pen, shop, rect(-0.42, -0.58, 0.84, 0.58), { color: light(shop.look, paper.color, 0.3) });
    for (const s of [-1, 1]) pen.line(shop.pencil, 0.008, [s * 0.42, -0.58], [0, -0.2]);
    windows(pen, plot, [-0.34], [-0.5], 0.3, 0.18);
    windows(pen, plot, [0.08, 0.24], [-0.5], 0.11, 0.14);
    door(pen, plot, 0.1);
    piece(pen, shop, rect(-0.34, -0.17, 0.26, 0.04), { color: shop.hues.green }, 0.008);
    for (const x of [-0.3, -0.2, -0.12]) pen.disc(shop.hues.pink, x, -0.19, 0.03);
    button(pen, shop, shop.hues.red, 0, -0.76, 0.07);
  }],
  [0.72, (pen, plot) => { // Matchboxes with drawers pulled out
    const { shop, k, own } = plot;
    for (const j of [0, 1, 2]) {
      const y = -0.33 - j * 0.32;
      const paper = paperOf(plot, j, nth(['dots', 'waves', 'stars'] as const, j));
      piece(pen, shop, rect(-0.3 + j * 0.02, y, 0.58, 0.31), paper);
      const out = j % 2 ? 0.1 : -0.06;
      piece(pen, shop, rect(-0.22 + out, y + 0.06, 0.42, 0.21), { color: deep(shop.look, shop.card, 0.45) }, 0.01);
      if (j === 1) { // Somebody sleeps in the drawer
        pen.disc(pick(shop.look.skins, own[5]), 0.24, y + 0.17, 0.05);
        pen.line(shop.look.ink, 0.008, [0.225, y + 0.17], [0.25, y + 0.175]);
        piece(pen, shop, [[-0.08, y + 0.15], [0.2, y + 0.13], [0.21, y + 0.24], [-0.08, y + 0.24]], { color: nth(shop.papers, k + 4), print: 'dots', tint: shop.white }, 0.006);
      } else windows(pen, plot, [-0.17 + out, 0.02 + out], [y + 0.1], 0.13, 0.12);
      piece(pen, shop, rect(-0.24 + out, y + 0.24, 0.46, 0.05), { color: shop.white }, 0.012);
      button(pen, shop, shop.hues.gold, -0.01 + out, y + 0.265, 0.024);
    }
    ticket(pen, shop, nth(shop.papers, k + 2), 0, -1.03, 0.66, 0.16, 0.05);
  }],
  [0.84, (pen, plot) => { // Dome from a doily
    const { shop, k } = plot;
    const { white } = shop;
    piece(pen, shop, rect(-0.34, -0.54, 0.68, 0.54), paperOf(plot, 1, 'grid'));
    const dome = (r: number, dy: number): Dot[] => Array.from({ length: 27 }, (_, i): Dot => polar(r * (i % 2 ? 1.05 : 0.97), Math.PI + (i / 26) * Math.PI, 0, dy));
    piece(pen, shop, dome(0.36, -0.54), { color: white });
    const lace = nth(shop.papers, k);
    for (let i = 0; i < 9; i++) pen.disc(lace, ...polar(0.28, Math.PI * (1.05 + i * 0.1125), 0, -0.55), 0.026);
    for (let i = 0; i < 6; i++) pen.disc(lace, ...polar(0.19, Math.PI * (1.08 + i * 0.168), 0, -0.55), 0.03);
    pen.disc(lace, 0, -0.6, 0.05);
    pen.line(shop.dark, 0.024, [0, -0.9], [0, -1.08]);
    piece(pen, shop, [[0, -1.08], [0.18, -1.03], [0, -0.98]], { color: nth(shop.papers, k + 2) }, 0.01);
    for (const x of [-0.24, -0.02, 0.2]) piece(pen, shop, [[x - 0.06, 0], [x - 0.06, -0.2], [x, -0.28], [x + 0.06, -0.2], [x + 0.06, 0]], { color: deep(shop.look, shop.card, 0.5) }, 0.004);
    windows(pen, plot, [-0.28, -0.07, 0.14], [-0.47], 0.13, 0.12);
  }],
  [0.94, (pen, plot) => { // Towers from cardboard rolls
    const { shop, k } = plot;
    for (const [i, [x, h, w]] of ([[-0.24, 0.72, 0.17], [0.26, 0.62, 0.16], [0.02, 0.52, 0.2]] as const).entries()) {
      const color = lerpColor(shop.card, shop.white, 0.12 * i);
      piece(pen, shop, rect(x - w, -h, w * 2, h), { color });
      pen.facet(withAlpha(shop.look.ink, 0.13), [x + w * 0.4, -h], [x + w, -h], [x + w, 0], [x + w * 0.4, 0]);
      for (let j = 0; j < 4; j++) pen.line(deep(shop.look, color, 0.2), 0.01, [x - w, -h + 0.16 + j * 0.2], [x + w, -h + 0.02 + j * 0.2]);
      piece(pen, shop, [[x - w * 1.25, -h], [x, -h - 0.36], [x + w * 1.25, -h]], paperOf(plot, i, nth(['stripes', 'dots', 'waves'] as const, i)));
      windows(pen, plot, [x - 0.05], i === 2 ? [-h + 0.08] : [-h + 0.08, -h + 0.28], 0.1, 0.13);
    }
    door(pen, plot, -0.06, 0.16, 0.24);
    piece(pen, shop, [[-0.24, -1.08], [-0.1, -1.14], [-0.24, -1.2]], { color: nth(shop.papers, k + 4) }, 0.01);
    pen.line(shop.dark, 0.018, [-0.24, -1.06], [-0.24, -1.21]);
  }],
  [0.96, (pen, plot) => { // Shop with an awning, fruit from the hole punch
    const { shop, k } = plot;
    const { hues, white } = shop;
    piece(pen, shop, rect(-0.4, -0.78, 0.8, 0.78), paperOf(plot, 2, 'dress'));
    windows(pen, plot, [-0.3, -0.07, 0.16], [-0.7], 0.15, 0.16);
    piece(pen, shop, rect(-0.32, -0.36, 0.4, 0.24), { color: deep(shop.look, shop.card, 0.5) }, 0.004);
    const awning = nth(shop.papers, k);
    for (let i = 0; i < 6; i++) piece(pen, shop, [[-0.4 + i * 0.133, -0.48], [-0.267 + i * 0.133, -0.48], [-0.267 + i * 0.133, -0.34], [-0.333 + i * 0.133, -0.29], [-0.4 + i * 0.133, -0.34]], { color: i % 2 ? white : awning }, 0.016);
    piece(pen, shop, rect(-0.36, -0.14, 0.48, 0.14), { color: shop.card, print: 'flutes' });
    for (let i = 0; i < 9; i++) pen.disc(nth([hues.red, hues.gold, hues.green, hues.plum], Math.floor(i / 2)), -0.32 + (i % 5) * 0.1 + (i > 4 ? 0.05 : 0), i > 4 ? -0.2 : -0.15, 0.042);
    door(pen, plot, 0.18, 0.17, 0.28);
    ticket(pen, shop, nth(shop.papers, k + 1), 0, -0.86, 0.9, 0.16);
  }],
  [0.74, (pen, plot) => { // Built from tickets like bricks
    const { shop, k } = plot;
    for (let j = 0; j < 5; j++) for (const i of j % 2 ? [-0.5, 0.5] : [0]) ticket(pen, shop, nth(shop.papers, k + j + Math.round(i)), i * 0.28, -0.1 - j * 0.185, j % 2 ? 0.3 : 0.58, 0.19, (nth(plot.own, j) - 0.5) * 0.04);
    windows(pen, plot, [-0.19, 0.06], [-0.76, -0.4], 0.13, 0.14);
    door(pen, plot, -0.08);
    piece(pen, shop, [[-0.36, -0.94], [-0.3, -1.12], [0.3, -1.12], [0.36, -0.94]], { color: shop.card, print: 'waves' });
  }],
  [1.12, (pen, plot) => { // Shoe box on its side, with rooms
    const { shop, own, k } = plot;
    const { look, white, hues } = shop;
    piece(pen, shop, rect(-0.5, -0.86, 1.0, 0.86), { color: shop.card, print: 'flutes' });
    for (const [i, [x, y]] of ([[-0.44, -0.8], [0.03, -0.8], [-0.44, -0.4], [0.03, -0.4]] as Dot[]).entries()) {
      const wall = lerpColor(nth(shop.papers, k + i), white, look.night ? 0.12 : 0.45);
      pen.flat(deep(look, shop.card, 0.45), x - 0.012, y - 0.014, 0.43, 0.36);
      pen.flat(wall, x, y, 0.41, 0.34);
      pen.clip((c) => c.rect(x, y, 0.41, 0.34), () => printed(pen, nth(['dots', 'stripes', 'waves', 'stars'] as const, i), light(look, wall, 0.35), [x, y, x + 0.41, y + 0.34]));
      const floor = y + 0.34;
      if (i === 0) { // Bath
        piece(pen, shop, [[x + 0.08, floor - 0.14], [x + 0.34, floor - 0.14], [x + 0.3, floor - 0.01], [x + 0.12, floor - 0.01]], { color: hues.blue }, 0.01);
        for (let j = 0; j < 5; j++) pen.disc(white, x + 0.12 + j * 0.045, floor - 0.15 - (j % 2) * 0.02, 0.032);
        const skin = pick(look.skins, own[3]);
        pen.disc(distinct(skin, [pick(look.hairs, own[6]), look.ink], 50), x + 0.24, floor - 0.235, 0.05);
        pen.disc(skin, x + 0.24, floor - 0.22, 0.044);
        for (const s of [-1, 1]) pen.disc(look.ink, x + 0.24 + s * 0.016, floor - 0.222, 0.006);
        pen.arc(look.ink, 0.007, x + 0.24, floor - 0.212, 0.013, 0.3, 2.8);
      } else if (i === 1) { // Somebody dances
        pen.at(x + 0.2, floor, 0.3, (p) => paperPerson(p, { shop, own: [own[4], own[5], own[6], own[7]], k: k + 1 }, { hands: [[-0.28, -1.0], [0.28, -1.02]], feet: [[-0.2, 0], [0.2, -0.08]], skirt: true }));
        pen.disc(hues.gold, x + 0.35, y + 0.08, 0.04);
      } else if (i === 2) { // Bed
        piece(pen, shop, rect(x + 0.04, floor - 0.12, 0.33, 0.08), { color: nth(shop.papers, k + 2), print: 'stripes', tint: white }, 0.008);
        pen.disc(pick(look.skins, own[8]), x + 0.08, floor - 0.15, 0.042);
        pane(pen, shop, x + 0.2, y + 0.05, 0.12, 0.1, true);
      } else door(pen, { ...plot, k: k + 1 }, x + 0.13, 0.17, 0.28);
    }
    cutEdge(pen, shop, -0.54, 0.54, -0.92, 0.06);
    pen.line(shop.dark, 0.05, [0.32, -0.94], [0.32, -1.1]);
    for (const [x, y, r] of [[0.34, -1.16, 0.05], [0.4, -1.22, 0.06], [0.5, -1.26, 0.07]]) pen.disc(white, x, y, r);
  }],
  [0.72, (pen, plot) => { // Leans, so there is tape
    const { shop, k } = plot;
    const paper = paperOf(plot, 1, 'stars');
    pen.at(0, 0, 1, (p) => {
      piece(p, shop, rect(-0.27, -0.9, 0.54, 0.92), paper);
      windows(p, plot, [-0.18, 0.05], [-0.8, -0.58, -0.36], 0.13, 0.14);
      door(p, plot, -0.02);
      piece(p, shop, [[-0.34, -0.88], [-0.05, -1.14], [0.34, -0.88]], { color: shop.dark, print: 'waves', tint: shop.card });
    }, 0.075);
    tape(pen, shop, 0.3, -0.5, 0.26, 0.15, 0);
    tape(pen, shop, -0.2, -0.26, 0.24, -0.5, 1);
    tape(pen, shop, 0.33, -0.1, 0.22, 0.9, 2 + k);
  }],
  [1.06, (pen, plot) => { // Big wheel from a paper plate
    const { shop, k } = plot;
    const { white, look } = shop;
    const [cx, cy, r] = [0, -0.62, 0.42];
    for (const s of [-1, 1]) piece(pen, shop, [[s * 0.02, -0.64], [s * 0.06, -0.64], [s * 0.32, 0], [s * 0.24, 0]], { color: shop.card });
    pen.disc(shop.shadow, cx + 0.03, cy + 0.04, r);
    pen.disc(lerpColor(white, look.ink, 0.12), cx, cy, r);
    for (let i = 0; i < 32; i++) pen.line(lerpColor(white, look.ink, 0.28), 0.01, polar(r * 0.8, (i / 32) * TAU, cx, cy), polar(r * 0.98, (i / 32) * TAU, cx, cy));
    pen.disc(white, cx, cy, r * 0.76);
    for (let i = 0; i < 8; i++) pen.facet(nth(shop.papers, k + i), [cx, cy], polar(r * 0.7, (i / 8) * TAU, cx, cy), polar(r * 0.7, ((i + 0.5) / 8) * TAU, cx, cy));
    button(pen, shop, shop.hues.gold, cx, cy, 0.08);
    for (let i = 0; i < 8; i++) {
      const [x, y] = polar(r, (i / 8) * TAU + 0.2, cx, cy);
      piece(pen, shop, rect(x - 0.07, y, 0.14, 0.1), { color: nth(shop.papers, k + i + 2) }, 0.012);
      const skin = pick(look.skins, nth(plot.own, i));
      pen.disc(distinct(skin, [pick(look.hairs, nth(plot.own, i + 3)), look.ink], 50), x, y - 0.045, 0.042);
      pen.disc(skin, x, y - 0.034, 0.036);
      for (const s of [-1, 1]) pen.disc(look.ink, x + s * 0.013, y - 0.034, 0.005);
    }
  }],
  [1.0, (pen, plot) => { // Factory of clouds, with a blank label
    const { shop, k } = plot;
    const { white, look, foil } = shop;
    for (const [i, x] of [-0.26, 0.0].entries()) {
      piece(pen, shop, [[x - 0.07, -0.5], [x - 0.05, -0.94 + i * 0.1], [x + 0.05, -0.94 + i * 0.1], [x + 0.07, -0.5]], { color: foil });
      for (const y of [-0.84, -0.7]) pen.line(deep(look, foil, 0.3), 0.012, [x - 0.06, y + i * 0.1], [x + 0.06, y + i * 0.1]);
      for (const [dx, dy, r] of [[0.0, -0.06, 0.07], [0.1, -0.12, 0.08], [0.2, -0.1, 0.09], [0.12, -0.03, 0.06]]) pen.disc(look.night ? lerpColor(white, look.ink, 0.3) : white, x + dx, -0.94 + i * 0.1 + dy, r);
    }
    const saw: Dot[] = [[-0.44, 0], [-0.44, -0.52], [-0.22, -0.66], [-0.22, -0.52], [0, -0.66], [0, -0.52], [0.22, -0.66], [0.22, -0.52], [0.44, -0.66], [0.44, 0]];
    piece(pen, shop, saw, paperOf(plot, 0, 'grid'));
    windows(pen, plot, [-0.38, -0.16, 0.06, 0.28], [-0.46], 0.12, 0.12);
    piece(pen, shop, rect(-0.36, -0.28, 0.36, 0.18), { color: white });
    pen.line(nth(shop.papers, k + 1), 0.016, [-0.34, -0.26], [-0.02, -0.26], [-0.02, -0.12], [-0.34, -0.12], [-0.34, -0.26]);
    for (const [i, y] of [-0.215, -0.165].entries()) pen.line(nth(shop.papers, k + 2 + i), 0.022, [-0.29, y], [-0.07 - i * 0.07, y]);
    door(pen, plot, 0.12, 0.22, 0.26);
  }],
  [0.76, (pen, plot) => { // A stamp, and what it shows is a view
    const { shop, k } = plot;
    const { white, hues, look } = shop;
    const [w, h] = [0.31, 0.88];
    const side = (n: number, from: Dot, to: Dot): Dot[] => Array.from({ length: n * 2 }, (_, i): Dot => {
      const a = Math.atan2(to[1] - from[1], to[0] - from[0]) - Math.PI / 2;
      const [x, y] = between(from, to, i / (n * 2));
      return i % 4 < 2 ? [x, y] : polar(-0.022, a, x, y);
    });
    piece(pen, shop, [...side(12, [-w, -h], [w, -h]), ...side(16, [w, -h], [w, 0]), ...side(12, [w, 0], [-w, 0]), ...side(16, [-w, 0], [-w, -h])], { color: white });
    const sky = nth([hues.gold, hues.pink, hues.blue], k);
    pen.flat(sky, -w + 0.06, -h + 0.06, w * 2 - 0.12, 0.42);
    pen.disc(light(look, sky, 0.6), 0.1, -h + 0.19, 0.07);
    pen.facet(hues.green, [-w + 0.06, -h + 0.48], [-w + 0.06, -h + 0.34], [-0.06, -h + 0.22], [0.08, -h + 0.36], [w - 0.06, -h + 0.28], [w - 0.06, -h + 0.48]);
    windows(pen, plot, [-0.23, 0.1], [-0.33], 0.13, 0.13);
    door(pen, plot, -0.07, 0.14, 0.25);
    piece(pen, shop, [[-w - 0.07, -h + 0.01], [0, -h - 0.24], [w + 0.07, -h + 0.01]], paperOf(plot, 2, 'stripes'));
  }],
  [1.7, (pen, plot) => { // String bridge over tissue paper
    const { shop, k, own } = plot;
    const { hues, look, white, dark } = shop;
    tornPiece(pen, shop, [[-0.62, -0.2], [0.62, -0.22], [0.72, 0.03], [-0.72, 0.03]], { color: hues.blue, print: 'waves', tint: light(look, hues.blue, 0.35) }, 0.014, own[0] * 9);
    for (const s of [-1, 1]) {
      piece(pen, shop, rect(s * 0.74 - 0.05, -0.86, 0.1, 0.86), { color: shop.card, print: 'flutes' });
      button(pen, shop, nth(shop.papers, k), s * 0.74, -0.88, 0.07);
    }
    const sag = (t: number, top: number, low: number): Dot => [mix(-0.74, 0.74, t), top + (1 - (2 * t - 1) ** 2) * low];
    for (let i = 1; i < 16; i++) string(pen, shop, [sag(i / 16, -0.84, 0.34), sag(i / 16, -0.36, 0.05)], 0.007);
    string(pen, shop, Array.from({ length: 13 }, (_, i) => sag(i / 12, -0.84, 0.34)), 0.016);
    for (let i = 0; i < 17; i++) {
      const [x, y] = sag(i / 16, -0.36, 0.05);
      pen.line(dark, 0.034, [x - 0.03, y], [x + 0.03, y]);
      pen.line(light(look, dark, 0.4), 0.014, [x - 0.028, y - 0.006], [x + 0.028, y - 0.006]);
    }
    pen.at(-0.2, -0.34, 0.36, (p) => paperPerson(p, { shop, own: own.slice(3), k }, { hands: [[-0.3, -0.7], [0.3, -0.66]], feet: [[-0.12, 0], [0.14, 0]], face: 1 }));
    // Paper boat
    pen.at(0.26, -0.03, 1, (p) => {
      piece(p, shop, [[-0.06, -0.09], [0.0, -0.22], [0.06, -0.09]], { color: white });
      piece(p, shop, [[-0.2, -0.13], [-0.06, -0.08], [0.06, -0.08], [0.2, -0.13], [0.11, 0], [-0.11, 0]], { color: white });
      p.line(shop.pencil, 0.007, [0, -0.21], [0, -0.09]);
    });
  }],
];

const DOWN = 1.36;

// scheme-mode: semantic
export const cardboardCityCollage: PatternGenerator = {
  name: 'cardboard-city-collage',
  displayName: 'Cardboard City Collage',
  description:
    'A city made from waste paper: houses of corrugated card, bus tickets for roofs, foil windows, a string bridge and a bottle cap sun. The people are cut from pattern paper, and the pigeon was a brown envelope.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const rich = getParam(options, paramDefs, 'materials');
    const streetLife = getParam(options, paramDefs, 'streetLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.39, 84);
    const scene = rolls(forkRand(rand), 12);
    const deck = forkRand(rand);
    const plotAt = forkPlaces(rand);
    const lifeAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const shuffle = <T,>(list: readonly T[]): T[] => list.map((item) => ({ item, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ item }) => item);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const dim = night ? 0.85 : single ? 0.8 : 1;
    const hues = { red: at(6, 0.56 * dim), gold: at(46, 0.78 * dim), green: at(150, 0.5 * dim), blue: at(212, 0.5 * dim), pink: at(345, 0.74 * dim), plum: at(285, 0.46 * dim) };
    const card = lerpColor(lerpColor(at(46, 0.66 * dim), at(12, 0.62 * dim), 0.4), lerpColor(ink, pale, 0.66), single ? 0 : 0.34);
    const white = night ? lerpColor(pale, ink, 0.1) : pale;
    const shop: Shop = {
      look, card, white, hues, rich,
      dark: lerpColor(card, ink, 0.5),
      foil: night ? lerpColor(hues.blue, ink, 0.45) : lerpColor(lerpColor(ink, pale, 0.72), hues.blue, 0.24),
      lamp: night ? at(46, 0.9) : light(look, hues.gold, 0.3),
      shadow: withAlpha(ink, night ? 0.5 : 0.24),
      pencil: withAlpha(night ? pale : ink, 0.6),
      papers: [hues.red, hues.blue, hues.gold, hues.green, hues.pink, hues.plum],
    };
    const skies = night
      ? [toned(look, at(230, 0.3), 0.2), toned(look, at(285, 0.3), 0.18), toned(look, at(170, 0.3), 0.2)]
      : [light(look, at(200, 0.66), 0.4), light(look, at(46, 0.8), 0.45), light(look, at(345, 0.78), 0.45), light(look, at(160, 0.66), 0.4)];
    pen.flat(nth(skies, scene[0] * 4 + 3), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const slide = (scene[1] - 0.5) * DOWN;
    const houses = shuffle(HOUSES);
    const acts = shuffle(STREET);
    const PERSON = 0.37;
    const first = Math.floor((-halfY - slide - 0.4) / DOWN);
    for (let row = first; row * DOWN + slide - 1.35 < halfY; row++) {
      pen.at(0, row * DOWN + slide, 1, (p) => {
        // Hills of torn paper behind this street
        const sky = nth(skies, row + Math.floor(scene[0] * 4));
        const bump = (x: number) => -0.62 + Math.sin(x * 1.9 + row * 2.1 + scene[2] * 9) * 0.12 + Math.sin(x * 0.8 + row) * 0.1;
        const from = Math.floor(-halfX / 0.4) - 1;
        const to = Math.ceil(halfX / 0.4) + 1;
        const hill = Array.from({ length: to - from + 1 }, (_, i): Dot => [(from + i) * 0.4, bump((from + i) * 0.4)]);
        tornPiece(p, shop, [...hill, [to * 0.4, 0.2], [from * 0.4, 0.2]], { color: sky }, 0.02, row * 3 + scene[3] * 9, from);

        // Between the roofs
        const wide = 1.55;
        const skip = scene[4] * wide + row * 0.7;
        for (let i = Math.floor((-halfX - skip) / wide) - 1; i * wide + skip < halfX + 1; i++) {
          const own = rolls(skyAt(row, i), 5);
          const [x, y] = [i * wide + skip + own[0] * 0.4, -0.88 - own[1] * 0.12];
          const what = wrapIndex(i + row * 2, 5);
          if (what === 0) {
            for (let k = 0; k < 9; k++) string(p, shop, [polar(0.21, (k / 9) * TAU + own[2], x, y), polar(0.28, (k / 9) * TAU + own[2], x, y)], 0.014);
            bottleCap(p, shop, hues.gold, x, y, 0.175, own[2]);
          } else if (what === 1 || what === 3) tornPiece(p, shop, [[x - 0.3, y + 0.06], [x - 0.2, y - 0.06], [x - 0.02, y - 0.12], [x + 0.16, y - 0.07], [x + 0.3, y + 0.05], [x + 0.1, y + 0.1]], { color: night ? lerpColor(sky, pale, 0.24) : white, print: 'grid' }, 0.012, own[3] * 9);
          else if (what === 2) p.at(x, y + 0.2, 0.52, (q) => pigeon(q, shop, true), -0.12);
          else { // A paper plane
            piece(p, shop, [[x - 0.24, y - 0.1], [x + 0.24, y], [x - 0.1, y + 0.02]], { color: white });
            piece(p, shop, [[x - 0.14, y + 0.12], [x + 0.24, y], [x - 0.1, y + 0.02]], { color: lerpColor(white, ink, 0.16) });
          }
        }

        // Houses, wall to wall
        const total = houses.reduce((sum, [room]) => sum + room, 0);
        const start = -((((row * 0.382 + scene[5]) % 1) + 1) % 1) * total;
        for (let lap = Math.floor((-halfX - 2 - start) / total); start + lap * total < halfX + 2; lap++) {
          let x = start + lap * total;
          houses.forEach(([room, draw], i) => {
            const own = rolls(plotAt(row, lap, i), 12);
            const middle = x + room / 2;
            x += room;
            if (Math.abs(middle) > halfX + room) return;
            p.at(middle, 0.01, houseSize, (q) => draw(q, { shop, own, k: i + lap + row * 2 + Math.floor(scene[6] * 6) }));
          });
        }

        // The street, and who is out today
        const road = lerpColor(card, night ? ink : pale, night ? 0.3 : 0.2);
        p.flat(shop.shadow, -halfX - 0.1, 0.02, halfX * 2 + 0.2, 0.33);
        p.flat(road, -halfX - 0.1, 0, halfX * 2 + 0.2, 0.3);
        for (let i = Math.floor(-halfX / 0.36) - 1; i * 0.36 < halfX; i++) p.flat(nth([white, hues.gold], row), i * 0.36, 0.15, 0.17, 0.02);
        const reach = Math.ceil(halfX / 0.68) * 0.68;
        cutEdge(p, shop, -reach, reach, -0.02, 0.05);
        cutEdge(p, shop, -reach, reach, 0.28, 0.06);
        const busy = acts.reduce((sum, [room]) => sum + room * PERSON + 0.2, 0);
        const begin = -((((row * 0.618 + scene[7]) % 1) + 1) % 1) * busy;
        for (let lap = Math.floor((-halfX - 1 - begin) / busy); begin + lap * busy < halfX + 1; lap++) {
          let x = begin + lap * busy;
          acts.forEach(([room, draw], i) => {
            const own = rolls(lifeAt(row, lap, i), 10);
            const left = x + 0.18;
            x += room * PERSON + 0.2;
            if (left > halfX + 0.6 || x < -halfX - 0.6 || own[8] > streetLife * 1.06) return;
            p.at(left, 0.13 + own[9] * 0.1, PERSON, (q) => draw(q, { shop, own, k: i * 2 + lap + row }));
          });
        }
      });
    }
    ctx.restore();
  },
};
