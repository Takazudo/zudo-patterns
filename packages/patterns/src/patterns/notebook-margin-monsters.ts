import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineSpacing', label: 'Line Spacing', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'monsterSize', label: 'Monster Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'margins', label: 'Margins', min: 1, max: 3, step: 1, defaultValue: 2 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Page {
  paper: string;
  rule: string;
  margin: string;
  /** Blue, black, and a third pen that was borrowed */
  inks: readonly string[];
  cover: string;
  coffee: string;
  scribble: string;
  /** Crayons */
  tints: readonly string[];
}

// ── Ink. Every shape is a line from a pen, filled by hatching. ─────────

type Fill = 'solid' | 'hatch' | 'cross' | 'dots' | 'bands' | 'none' | 'curls';
const FILLS: readonly Fill[] = ['solid', 'hatch', 'cross', 'bands', 'solid', 'curls', 'hatch', 'dots'];

function inked(pen: Pen, page: Page, ink: string, fill: Fill, trace: (c: Ctx) => void, turn = -0.7, box = 0.8, tint = page.paper) {
  pen.form(fill === 'solid' ? ink : tint, trace, 0.045, ink);
  if (fill === 'solid' || fill === 'none') return;
  const gap = Math.max(0.085, 4.2 / pen.pixel);
  const n = Math.ceil(box / gap);
  pen.clip(trace, () => {
    if (fill === 'dots') {
      for (let j = -n; j <= n; j += 2) for (let i = -n; i <= n; i += 2) pen.disc(ink, (i + (wrap(j, 4) ? 1 : 0)) * gap, j * gap, gap * 0.42);
      return;
    }
    if (fill === 'curls') {
      for (let j = -n; j <= n; j += 2) pen.stroke(ink, gap * 0.36, (c) => {
        for (let i = -n * 2; i <= n * 2; i++) c.lineTo(i * gap * 0.55 + Math.sin(i * 1.5) * gap * 0.8, j * gap + Math.cos(i * 1.5) * gap * 0.75);
      });
      return;
    }
    pen.at(0, 0, 1, (p) => {
      for (let i = -n; i <= n; i++) if (fill !== 'bands' || wrap(i, 3) < 2) p.line(ink, gap * (fill === 'bands' ? 0.8 : 0.4), [-box, i * gap * (fill === 'bands' ? 0.9 : 1)], [box, i * gap * (fill === 'bands' ? 0.9 : 1) + 0.03]);
    }, turn);
    if (fill === 'cross') pen.at(0, 0, 1, (p) => {
      for (let i = -n; i <= n; i++) p.line(ink, gap * 0.36, [-box, i * gap], [box, i * gap]);
    }, turn + Math.PI / 2);
  });
}

type Look2 = 'left' | 'right' | 'down' | 'shut' | 'up';

/** Eyes and a mouth on a clear patch, so that the hatching does not cross them */
function monsterFace(pen: Pen, page: Page, ink: string, eyes: number, to: Look2, mouth: 'teeth' | 'smile' | 'open' | 'puff' | 'fangs', y = -0.1, size = 1) {
  pen.at(0, y, size, (p) => {
    const r = eyes === 1 ? 0.19 : eyes === 2 ? 0.135 : 0.105;
    const [dx, dy] = { left: [-0.4, 0.1], right: [0.4, 0.1], down: [0, 0.45], up: [0.1, -0.45], shut: [0, 0] }[to];
    for (let i = 0; i < eyes; i++) {
      const [x, ey] = eyes === 1 ? [0, 0] : eyes === 2 ? [i * 0.28 - 0.14, 0] : [(i - 1) * 0.225, i === 1 ? -0.09 : 0];
      p.form(page.paper, (c) => c.arc(x, ey, r, 0, TAU), 0.04, ink);
      if (to === 'shut') p.line(ink, 0.04, [x - r, ey], [x + r, ey]);
      else p.disc(page.inks[1], x + dx * r, ey + dy * r, r * 0.46);
    }
    const my = 0.24;
    if (mouth === 'puff') p.form(page.paper, (c) => c.arc(0, my + 0.03, 0.06, 0, TAU), 0.035, ink);
    else if (mouth === 'smile') p.form(page.paper, (c) => {
      c.moveTo(-0.17, my - 0.03);
      c.quadraticCurveTo(0, my + 0.2, 0.17, my - 0.03);
      c.closePath();
    }, 0.035, ink);
    else {
      const wide = mouth === 'open' ? 0.17 : 0.23;
      p.form(mouth === 'open' ? page.inks[1] : page.paper, (c) => c.roundRect(-wide, my - 0.05, wide * 2, mouth === 'open' ? 0.24 : 0.17, 0.06), 0.035, ink);
      if (mouth === 'teeth') p.line(ink, 0.028, ...Array.from({ length: 9 }, (_, i): Dot => [-0.2 + i * 0.05, my + (i % 2 ? 0.0 : 0.075)]));
      else for (const s of [-1, 1]) p.poly(page.paper, [[s * 0.13 - 0.04, my - 0.04], [s * 0.13 + 0.04, my - 0.04], [s * 0.13, my + 0.07]], 0.022);
    }
  });
}

interface Beast {
  ink: string;
  fill: Fill;
  /** Crayon under the hatching */
  tint: string;
  /** Decides on body, eyes, horns */
  kind: number;
  roll: number;
}
const TRACES: readonly ((c: Ctx) => void)[] = [
  (c) => traceSmooth(c, [[0, -0.46], [0.34, -0.36], [0.46, 0.0], [0.36, 0.34], [0, 0.4], [-0.36, 0.34], [-0.46, 0.0], [-0.34, -0.36]]),
  (c) => c.roundRect(-0.34, -0.54, 0.68, 0.94, [0.3, 0.3, 0.1, 0.1]),
  (c) => traceSmooth(c, Array.from({ length: 22 }, (_, i) => polar(i % 2 ? 0.36 : 0.5, (i / 22) * TAU, 0, -0.04))),
  (c) => traceSmooth(c, [[0, -0.34], [0.3, -0.36], [0.56, -0.12], [0.56, 0.22], [0.2, 0.4], [-0.2, 0.4], [-0.56, 0.22], [-0.56, -0.12], [-0.3, -0.36]]),
  (c) => traceSmooth(c, [[0, -0.62], [0.2, -0.3], [0.42, 0.1], [0.34, 0.38], [0, 0.42], [-0.34, 0.38], [-0.42, 0.1], [-0.2, -0.3]]),
];
const TOPS = [-0.42, -0.52, -0.42, -0.34, -0.56];

/** Horns, body and face of a monster. Its feet belong on y = 0.6. */
function beast(pen: Pen, page: Page, { ink, fill, kind, roll, tint }: Beast, to: Look2, mouth: Parameters<typeof monsterFace>[5]) {
  const body = wrap(kind, 5);
  const top = TOPS[body];
  const deco = wrap(kind * 3 + 1, 6);
  if (deco === 0) for (const s of [-1, 1]) inked(pen, page, ink, 'none', (c) => {
    c.moveTo(s * 0.12, top + 0.08);
    c.quadraticCurveTo(s * 0.2, top - 0.2, s * 0.42, top - 0.26);
    c.quadraticCurveTo(s * 0.4, top - 0.02, s * 0.3, top + 0.14);
  });
  else if (deco === 1) for (const x of [-0.16, 0, 0.16]) {
    pen.line(ink, 0.04, [x, top + 0.05], [x * 1.6, top - 0.2]);
    pen.disc(ink, x * 1.6, top - 0.22, 0.05);
  } else if (deco === 2) for (const s of [-1, 1]) inked(pen, page, ink, 'solid', (c) => c.ellipse(s * 0.3, top + 0.04, 0.15, 0.17, 0, 0, TAU));
  else if (deco === 3) inked(pen, page, ink, 'none', (c) => {
    for (const [x, y] of [[-0.26, top + 0.12], [-0.22, top - 0.16], [-0.1, top - 0.02], [0, top - 0.24], [0.1, top - 0.02], [0.22, top - 0.16], [0.26, top + 0.12]]) c.lineTo(x, y);
  });
  else if (deco === 4) for (let i = -2; i <= 2; i++) pen.curve(ink, 0.035, [[i * 0.07, top + 0.06], [i * 0.12, top - 0.1], [i * 0.12 + 0.07, top - 0.2]]);
  inked(pen, page, ink, fill, TRACES[body], -0.7 + (roll - 0.5) * 0.5, 0.8, tint);
  monsterFace(pen, page, ink, 1 + wrap(kind * 2 + 1, 3), to, mouth, body === 4 ? 0.02 : -0.1);
}
const limbs = (pen: Pen, ink: string, ...ways: readonly Dot[][]) => ways.forEach((way) => pen.curve(ink, 0.065, way));
const foot = (pen: Pen, ink: string, x: number, y: number, s: number) => pen.curve(ink, 0.06, [[x, y], [x + s * 0.13, y]]);

/** A monster and what it does with the line at y = 0.6. `gap` is the way to the next line. */
type Prank = (pen: Pen, page: Page, who: Beast, other: Beast, gap: number) => void;
const legsOn = (pen: Pen, ink: string) => {
  limbs(pen, ink, [[-0.16, 0.36], [-0.18, 0.58]], [[0.16, 0.36], [0.18, 0.58]]);
  foot(pen, ink, -0.18, 0.58, -1);
  foot(pen, ink, 0.18, 0.58, 1);
};

const PRANKS: readonly Prank[] = [
  // Stairs, one line up with every step
  (pen, page, who, _other, gap) => {
    pen.stroke(who.ink, 0.05, (c) => {
      c.moveTo(-0.72, 0.6);
      for (let i = 0; i < 3; i++) {
        c.lineTo(-0.36 + i * 0.4, 0.6 - i * gap);
        c.lineTo(-0.36 + i * 0.4, 0.6 - (i + 1) * gap);
      }
      c.lineTo(0.86, 0.6 - 3 * gap);
    });
    pen.at(-0.02, -gap * 0.9, 0.8, (p) => {
      limbs(p, who.ink, [[-0.4, 0], [-0.62, 0.16]], [[0.4, -0.02], [0.64, -0.24]]);
      limbs(p, who.ink, [[-0.16, 0.36], [-0.24, 0.72]], [[0.16, 0.34], [0.32, 0.36], [0.3, 0.54]]);
      beast(p, page, who, 'right', 'smile');
    });
  },
  // Hangs on the line like on a rope
  (pen, page, who, _other, gap) => {
    const line = 0.6 - Math.max(3, Math.round(1.3 / gap)) * gap;
    limbs(pen, who.ink, [[-0.34, 0.0], [-0.44, line * 0.6], [-0.26, line]], [[0.34, 0.0], [0.46, line * 0.6], [0.3, line]]);
    limbs(pen, who.ink, [[-0.14, 0.42], [-0.24, 0.62], [-0.12, 0.74]], [[0.14, 0.42], [0.1, 0.64], [0.26, 0.74]]);
    pen.at(0, 0.08, 0.92, (p) => beast(p, page, who, 'down', 'teeth'), 0.1);
  },
  // Swims
  (pen, page, who) => {
    limbs(pen, who.ink, [[0.3, 0.2], [0.62, -0.1], [0.8, 0.2]], [[-0.36, 0.2], [-0.62, 0.02]]);
    pen.at(0, 0.16, 0.9, (p) => beast(p, page, who, 'up', 'puff'), -0.12);
    const wave = (dy: number) => (c: Ctx) => {
      c.moveTo(-0.94, 0.42 + dy);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.94 + i * 0.32 + 0.16, 0.24 + dy, -0.94 + (i + 1) * 0.32, 0.42 + dy);
    };
    pen.form(page.paper, (c) => {
      wave(0)(c);
      c.lineTo(0.98, 0.66);
      c.lineTo(-0.94, 0.66);
    }, 0);
    pen.stroke(page.inks[0], 0.05, wave(0));
    pen.stroke(page.inks[0], 0.04, wave(0.15));
  },
  // The dragon dries a wet spot
  (pen, page, who) => {
    const { ink } = who;
    inked(pen, page, ink, who.fill === 'none' ? 'hatch' : who.fill, (c) => traceSmooth(c, [[-0.94, 0.46], [-0.7, 0.3], [-0.4, 0.0], [-0.14, -0.14], [0.0, -0.44], [0.24, -0.56], [0.52, -0.4], [0.54, -0.24], [0.3, -0.2], [0.24, 0.1], [0.14, 0.42], [-0.3, 0.5], [-0.62, 0.52]]), -0.7, 1, who.tint);
    pen.poly(ink, [[-0.5, 0.02], [-0.56, -0.2], [-0.32, -0.06], [-0.32, -0.32], [-0.12, -0.18], [-0.08, -0.46], [0.02, -0.44], [-0.16, -0.08]], 0);
    inked(pen, page, ink, 'none', (c) => traceSmooth(c, [[-0.2, 0.1], [-0.36, -0.5], [-0.6, -0.62], [-0.54, -0.3], [-0.5, 0.0], [-0.3, 0.14]]));
    limbs(pen, ink, [[-0.24, 0.46], [-0.26, 0.58]], [[0.06, 0.46], [0.06, 0.58]]);
    foot(pen, ink, -0.26, 0.58, 1);
    foot(pen, ink, 0.06, 0.58, 1);
    pen.form(page.paper, (c) => c.arc(0.26, -0.42, 0.085, 0, TAU), 0.035, ink);
    pen.disc(page.inks[1], 0.29, -0.4, 0.038);
    for (const [a, b] of [[0.62, -0.2], [0.72, -0.02], [0.62, 0.12]]) pen.curve(page.margin, 0.04, [[0.56, -0.28], [a, b - 0.06], [a + 0.1, b + 0.06]]);
    pen.blob(page.inks[0], [[0.62, 0.5], [0.76, 0.34], [0.98, 0.42], [1.02, 0.58], [0.82, 0.66], [0.66, 0.62]], 0);
    for (const [x, y] of [[0.56, 0.36], [1.08, 0.4]]) pen.disc(page.inks[0], x, y, 0.035);
  },
  // Fishes for commas
  (pen, page, who) => {
    limbs(pen, who.ink, [[-0.14, 0.34], [0.08, 0.42], [0.1, 0.72]], [[0.12, 0.34], [0.32, 0.4], [0.34, 0.72]], [[0.36, 0.0], [0.6, -0.12]]);
    pen.at(-0.06, 0.12, 0.92, (p) => beast(p, page, who, 'right', 'smile'));
    pen.line(page.inks[1], 0.045, [0.52, -0.02], [0.98, -0.5]);
    pen.curve(page.inks[1], 0.024, [[0.98, -0.5], [1.0, 0.1], [0.94, 0.42]]);
    pen.disc(page.margin, 0.94, 0.48, 0.065);
    pen.curve(page.margin, 0.045, [[0.99, 0.5], [0.98, 0.58], [0.9, 0.64]]);
  },
  // Pulls the line up like a skipping rope
  (pen, page, who) => {
    legsOn(pen, who.ink);
    pen.at(0, 0, 0.94, (p) => beast(p, page, who, 'shut', 'open'));
    pen.curve(page.inks[0], 0.045, [[-0.62, -0.1], [-0.7, 0.4], [0, 0.72], [0.7, 0.4], [0.62, -0.1]]);
    limbs(pen, who.ink, [[-0.38, 0.0], [-0.62, -0.1]], [[0.38, 0.0], [0.62, -0.1]]);
  },
  // Wears a worked example as a hat, and walks a small one
  (pen, page, who, other) => {
    legsOn(pen, who.ink);
    limbs(pen, who.ink, [[-0.4, 0], [-0.6, -0.3]], [[0.4, 0.04], [0.6, 0.2]]);
    pen.at(0, 0, 0.94, (p) => beast(p, page, who, 'right', 'fangs'));
    pen.curve(page.inks[1], 0.03, [[0.6, 0.2], [0.74, 0.34], [0.86, 0.36]]);
    pen.at(0.98, 0.42, 0.34, (p) => {
      legsOn(p, other.ink);
      beast(p, page, { ...other, fill: 'solid' }, 'left', 'smile');
    });
  },
];

/** Two of them saw at the red line. It stands on x = 0. */
function sawyers(pen: Pen, page: Page, a: Beast, b: Beast) {
  for (const [who, s] of [[a, -1], [b, 1]] as const) pen.at(s * 0.84, 0, 0.8, (p) => {
    legsOn(p, who.ink);
    beast(p, page, who, s < 0 ? 'right' : 'left', 'teeth');
    limbs(p, who.ink, [[-s * 0.38, 0.06], [-s * 0.62, 0.22]]);
  });
  pen.poly(page.tints[0], [[-0.4, 0.08], [0.4, 0.08], [0.4, 0.2], ...Array.from({ length: 11 }, (_, i): Dot => [0.36 - i * 0.072, i % 2 ? 0.2 : 0.3]), [-0.4, 0.2]], 0.045);
  for (const [x, y] of [[-0.14, 0.42], [0.1, 0.48], [-0.04, 0.54], [0.18, 0.38]]) pen.disc(page.margin, x, y, 0.028);
}

/** One eats the holes. The next hole is (0, 0). */
function holeEater(pen: Pen, page: Page, who: Beast) {
  limbs(pen, who.ink, [[-0.2, 0.42], [-0.3, 0.66]], [[0.1, 0.46], [0.14, 0.68]], [[-0.44, 0.06], [-0.6, 0.3]]);
  foot(pen, who.ink, -0.3, 0.66, -1);
  foot(pen, who.ink, 0.14, 0.68, 1);
  for (const [x, y, r] of [[-0.5, 0.1, 0.13], [-0.5, -0.12, 0.13], [-0.4, -0.32, 0.13]]) inked(pen, page, who.ink, 'solid', (c) => {
    c.moveTo(x, y - r);
    c.lineTo(x - 0.17, y);
    c.lineTo(x, y + r);
    c.closePath();
  });
  // Long jaws, like a pair of tongs
  const trace = (c: Ctx) => traceSmooth(c, [[-0.3, 0.44], [-0.5, 0.1], [-0.42, -0.3], [-0.16, -0.46], [0.1, -0.34], [0.5, -0.32], [0.62, -0.22], [0.5, -0.12], [0.06, 0.03], [0.46, 0.16], [0.58, 0.26], [0.46, 0.36], [0.1, 0.4]]);
  inked(pen, page, who.ink, who.fill === 'none' ? 'cross' : who.fill, trace, -0.7, 0.8, who.tint);
  for (const [x, y, s] of [[0.5, -0.13, 1], [0.36, -0.09, 1], [0.46, 0.16, -1], [0.32, 0.11, -1]]) pen.poly(page.paper, [[x - 0.05, y], [x + 0.05, y], [x, y + s * 0.11]], 0.025);
  for (const x of [-0.24, 0.0]) {
    pen.form(page.paper, (c) => c.arc(x, -0.42, 0.13, 0, TAU), 0.04, who.ink);
    pen.disc(page.inks[1], x + 0.04, -0.39, 0.058);
  }
}

/** The teacher has been drawn too kindly, with hearts and a small crown */
function teacher(pen: Pen, page: Page, ink: string) {
  const heart = (x: number, y: number, r: number) => pen.at(x, y, r, (p) => p.form(page.margin, (c) => {
    c.moveTo(0, 0.8);
    c.bezierCurveTo(-1.4, -0.2, -0.7, -1.1, 0, -0.4);
    c.bezierCurveTo(0.7, -1.1, 1.4, -0.2, 0, 0.8);
  }, 0));
  inked(pen, page, ink, 'bands', (c) => traceSmooth(c, [[-0.46, 0.6], [-0.36, 0.24], [0, 0.16], [0.36, 0.24], [0.46, 0.6], [0, 0.66]]), 0);
  inked(pen, page, ink, 'curls', (c) => traceSmooth(c, [[0, -0.62], [0.36, -0.5], [0.46, -0.1], [0.42, 0.22], [-0.42, 0.22], [-0.46, -0.1], [-0.36, -0.5]]));
  inked(pen, page, ink, 'none', (c) => c.ellipse(0, -0.1, 0.29, 0.32, 0, 0, TAU));
  inked(pen, page, ink, 'none', (c) => {
    for (const [x, y] of [[-0.2, -0.52], [-0.24, -0.78], [-0.1, -0.64], [0, -0.84], [0.1, -0.64], [0.24, -0.78], [0.2, -0.52]]) c.lineTo(x, y);
  });
  for (const s of [-1, 1]) {
    pen.arc(ink, 0.03, s * 0.12, -0.12, 0.085, 0, TAU);
    pen.arc(ink, 0.03, s * 0.12, -0.1, 0.04, Math.PI, TAU);
    pen.disc(lerpColor(page.margin, page.paper, 0.4), s * 0.19, 0.01, 0.045);
  }
  pen.line(ink, 0.025, [-0.035, -0.12], [0.035, -0.12]);
  pen.arc(ink, 0.035, 0, -0.03, 0.11, 0.3, Math.PI - 0.3);
  for (const [x, y, r] of [[-0.6, -0.4, 0.1], [0.62, -0.5, 0.13], [0.66, 0.02, 0.08], [-0.66, 0.02, 0.07]]) heart(x, y, r);
}

const STEP = 1.62;
const ROW = 1.5;
const LINE = 0.3;

// scheme-mode: semantic — paper in a tint of bg, ink in the darkest or the palest tones, the margin in the red of the palette
export const notebookMarginMonsters: PatternGenerator = {
  name: 'notebook-margin-monsters',
  displayName: 'Notebook Margin Monsters',
  description:
    'In the margin of the maths book the monsters have a better time: one eats the holes, two saw at the red line, a dragon dries a wet spot, others climb, fish and swim on the ruled lines, and the teacher has been drawn too kindly.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lineSpacing = getParam(options, paramDefs, 'lineSpacing');
    const monsterSize = getParam(options, paramDefs, 'monsterSize');
    const margins = Math.round(getParam(options, paramDefs, 'margins'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.184, 46);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const prankDeck = deckOf(rand, PRANKS.length);

    // A dark palette gets a black notebook and a white pen
    const paper = night ? lerpColor(ink, tone(230, 0.2, 0.14), 0.4) : lerpColor(pale, tone(46, 0.9, 0.95), 0.16);
    const line = night ? pale : toned(look, ink, 0.02);
    const page: Page = {
      tints: [tone(46, 0.8, 0.86), tone(350, 0.72, 0.8), tone(165, 0.66, 0.9)].map((color) => lerpColor(paper, color, night ? 0.4 : 0.62)),
      paper,
      rule: lerpColor(paper, tone(205, night ? 0.5 : 0.62, night ? 0.5 : 0.6), night ? 0.5 : 0.6),
      margin: tone(4, night ? 0.62 : 0.52, night ? 0.66 : 0.52),
      inks: [tone(218, night ? 0.68 : 0.3, night ? 0.7 : 0.26), line, tone(150, night ? 0.72 : 0.36, night ? 0.84 : 0.4)],
      cover: tone(165, 0.4, 0.4),
      coffee: lerpColor(paper, tone(28, 0.5, 0.5), night ? 0.36 : 0.42),
      scribble: lerpColor(paper, line, night ? 0.42 : 0.46),
    };
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.04);
    pen.flat(paper, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const gap = LINE * lineSpacing;
    // Rows of monsters stand on ruled lines, whatever the spacing
    const step = Math.max(1, Math.round(ROW / gap)) * gap;
    const [offX, offY] = [(slideX - 0.5) * STEP, (slideY - 0.5) * step];
    const start = Math.floor(first * 80);
    // A margin takes the place of a column of monsters
    const every = [6, 4, 3][margins - 1];
    const isMargin = (col: number) => wrap(col + start, every) === 0;
    const cols = repeats(offX, STEP, hx, STEP * 1.1);
    const width = Math.max(0.022, 1 / unit);
    for (const i of repeats(offY, gap, hy)) pen.line(page.rule, width, [-hx - 0.1, offY + i * gap], [hx + 0.1, offY + i * gap]);
    // Every second page has squares
    for (const col of cols) {
      if (!isMargin(col) || wrap(Math.floor((col + start) / every), 2)) continue;
      const x = offX + col * STEP;
      for (let k = 1; k * gap < every * STEP; k++) pen.line(page.rule, width, [x + k * gap, -hy - 0.1], [x + k * gap, hy + 0.1]);
    }
    if (cols.length > 0 && !isMargin(cols[0]) && wrap(Math.floor((cols[0] + start) / every), 2) === 0) {
      const from = offX + (cols[0] - wrap(cols[0] + start, every)) * STEP;
      for (let k = 1; k * gap < every * STEP; k++) pen.line(page.rule, width, [from + k * gap, -hy - 0.1], [from + k * gap, hy + 0.1]);
    }
    const rows = repeats(offY, step, hy, step);
    // Scribbles that say nothing, a ring from a cup
    for (const row of rows) for (const col of cols) {
      if (isMargin(col)) continue;
      const own = rolls(place(row, col, 1), 5);
      const [x, y] = [offX + (col + 0.5) * STEP, offY + row * step];
      const kind = wrap(col * 2 + row * 3 + start, 7);
      if (kind === 0) {
        pen.arc(page.coffee, 0.075, x, y - 0.5, 0.52, own[0] * 6, own[0] * 6 + 5.5);
        pen.arc(page.coffee, 0.03, x + 0.03, y - 0.48, 0.44, own[1] * 6, own[1] * 6 + 3.6);
      } else if (own[2] < 0.8) {
        if (own[2] < 0.4) pen.box(page.tints[wrap(kind, 3)], x - 0.52, y + 0.6 - gap * 5.4, 0.9, gap * 0.76, 0.03, 0);
        for (let k = 0; k < 2; k++) pen.stroke(page.scribble, 0.03, (c) => {
          const long = 8 + Math.floor(own[3 + k] * 9);
          for (let i = 0; i <= long * 3; i++) c.lineTo(x - 0.46 + i * 0.027 + Math.sin(i * 1.15) * 0.035, y + 0.6 - gap * (4 + k * 1.0) + 0.05 + Math.cos(i * 1.15) * 0.05 * (0.6 + Math.sin(i * 0.5 + own[k] * 6) * 0.4));
        });
      }
    }
    // The margins: a double line and a row of holes that go through to the cover
    for (const col of cols) {
      if (!isMargin(col)) continue;
      const x = offX + col * STEP;
      for (const dx of [0, 0.09]) pen.line(page.margin, Math.max(0.035, 1.3 / unit), [x + dx, -hy - 0.1], [x + dx, hy + 0.1]);
      for (const row of rows) {
        const y = offY + row * step + 0.06;
        pen.ball(page.cover, x - 0.62, y, 0.17, 0.17, 0, 0.03);
        pen.arc(deep(look, page.cover, 0.5), 0.05, x - 0.62, y, 0.14, Math.PI, TAU - 0.3);
      }
    }
    const inkAt = (n: number) => page.inks[wrap(n, 5) === 4 ? 2 : wrap(n, 2)];
    for (const row of rows) for (const col of cols) {
      const own = rolls(place(row, col), 6);
      const n = col * 3 + row * 5 + start;
      const x = offX + col * STEP;
      const floor = offY + (row + 1) * step;
      const y = floor - 0.6 * monsterSize;
      if (!see(x, y, 1.5)) continue;
      const who: Beast = { ink: inkAt(n), fill: FILLS[wrap(n, FILLS.length)], tint: page.tints[wrap(n, 3)], kind: Math.floor(own[0] * 30), roll: own[1] };
      const other: Beast = { ink: inkAt(n + 1), fill: FILLS[wrap(n + 3, FILLS.length)], tint: page.tints[wrap(n + 1, 3)], kind: Math.floor(own[2] * 30), roll: own[3] };
      if (isMargin(col)) {
        const scene = wrap(row + Math.floor((col + start) / every), 2);
        if (scene === 0) pen.at(x + 0.045, y, monsterSize * 0.94, (p) => sawyers(p, page, who, other));
        else {
          pen.ball(page.cover, x - 0.5, y + 0.02, 0.17, 0.17, 0, 0.03);
          pen.at(x + 0.02, y, monsterSize * 1.1, (p) => holeEater(p, page, who), 0, true);
        }
        continue;
      }
      // Saws need elbow room on both sides
      const beside = isMargin(col - 1) || isMargin(col + 1);
      const push = isMargin(col - 1) ? 0.2 : isMargin(col + 1) ? -0.2 : 0;
      if (wrap(col + row * 4 + start, 9) === 5) pen.at(x + push, y, monsterSize, (p) => teacher(p, page, page.inks[wrap(n, 2)]), (own[4] - 0.5) * 0.14);
      else pen.at(x + push + (own[4] - 0.5) * 0.12, y, monsterSize * (beside ? 0.84 : 1), (p) => PRANKS[dealt(prankDeck, n)](p, page, who, other, gap / monsterSize), 0, own[5] < 0.5);
    }
    ctx.restore();
  },
};
