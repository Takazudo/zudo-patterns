import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'puffinSize', label: 'Puffin Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ferries', label: 'Ferries', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'luggage', label: 'Luggage', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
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

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Puffins stand on y = 0, look to the right and are one unit tall. ─────────

interface Puffin {
  coat: string;
  belly: string;
  /** From the face to the tip */
  bill: readonly [string, string, string];
  feet: string;
  scarf: string;
  trim: string;
  wear: 0 | 1 | 2 | 3;
}

interface Stance {
  /** Where the near wing points, and the far one if it is seen */
  wing?: Dot;
  far?: Dot;
  foot?: Dot;
  nod?: number;
  mood?: 'calm' | 'happy' | 'loud' | 'ill';
  held?: (pen: Pen) => void;
}

function drawPuffin(pen: Pen, { coat, belly, bill, feet, scarf, trim, wear }: Puffin, { wing = [-0.2, -0.2], far, foot, nod = 0, mood = 'calm', held }: Stance = {}) {
  const { ink, pale } = pen.look;
  const flap = (to: Dot) => pen.limb(coat, [[0, -0.52], [to[0] * 0.55, mix(-0.52, to[1], 0.45)], to], [0.085, 0.085, 0.035]);
  if (far) flap(far);
  pen.poly(coat, [[-0.2, -0.24], [-0.4, -0.1], [-0.16, -0.1]]);
  for (const [x, to] of [[-0.06, [-0.05, -0.02]], [0.1, foot ?? [0.12, -0.02]]] as [number, Dot][]) {
    pen.limb(feet, [[x, -0.12], to], [0.03, 0.026], 0.014);
    pen.poly(feet, [[to[0] - 0.05, to[1] + 0.03], [to[0] + 0.15, to[1] + 0.03], [to[0] + 0.13, to[1] - 0.015], [to[0] + 0.02, to[1] - 0.035]], 0.014);
  }
  const body = (c: Ctx) => traceSmooth(c, [[0.02, -0.66], [0.2, -0.5], [0.27, -0.28], [0.13, -0.08], [-0.13, -0.09], [-0.26, -0.26], [-0.18, -0.52]]);
  pen.form(coat, body);
  pen.clip(body, () => pen.disc(belly, 0.17, -0.3, 0.2, 0.25));
  pen.at(0.03, -0.72, 1, (p) => {
    p.ball(coat, 0, 0, 0.2, 0.2);
    p.blob(mood === 'ill' ? lerpColor(belly, near(p.look, 120, 0.56), 0.55) : belly, [[0.17, -0.11], [0.18, 0.1], [0.05, 0.14], [-0.09, 0.05], [-0.05, -0.08], [0.06, -0.13]], 0);
    // The bill, large and banded
    const open = mood === 'loud' ? 0.09 : 0;
    const top: Dot[] = [[0.13, -0.13], [0.3, -0.13], [0.47, 0.03 - open], [0.14, 0.03]];
    if (open) p.poly(bill[2], [[0.14, 0.04], [0.37, 0.1], [0.28, 0.16], [0.13, 0.12]]);
    else p.poly(bill[2], [[0.14, 0.02], [0.46, 0.03], [0.3, 0.12], [0.13, 0.12]]);
    p.poly(bill[2], top);
    p.facet(bill[0], [0.13, -0.13], [0.19, -0.135], [0.2, open ? 0.03 : 0.12], [0.13, open ? 0.03 : 0.12]);
    p.facet(bill[1], [0.19, -0.135], [0.25, -0.135], [0.26, open ? 0.01 : 0.12], [0.2, open ? 0.03 : 0.12]);
    if (mood === 'happy') p.arc(ink, 0.028, 0.06, -0.01, 0.036, Math.PI, TAU);
    else if (mood === 'ill') p.arc(ink, 0.028, 0.06, -0.04, 0.036, 0, Math.PI);
    else {
      p.disc(ink, 0.06, -0.025, 0.032, 0.038);
      p.disc(pale, 0.07, -0.037, 0.011);
    }
    if (wear === 1) {
      p.form(trim, (c) => {
        c.moveTo(-0.19, -0.08);
        c.quadraticCurveTo(-0.16, -0.32, 0.02, -0.31);
        c.quadraticCurveTo(0.17, -0.3, 0.17, -0.12);
        c.closePath();
      });
      p.ball(scarf, -0.01, -0.33, 0.055);
      p.line(scarf, 0.035, [-0.17, -0.11], [0.15, -0.14]);
    } else if (wear === 3) {
      p.box(trim, -0.15, -0.29, 0.28, 0.13, 0.04);
      p.limb(ink, [[0.02, -0.15], [0.23, -0.15]], [0.026, 0.02], 0);
    }
  }, nod);
  if (wear === 2 || wear === 1) {
    pen.limb(scarf, [[-0.15, -0.54], [0.04, -0.49], [0.19, -0.55]], [0.045, 0.05, 0.045]);
    pen.limb(scarf, [[-0.13, -0.53], [-0.26, -0.44], [-0.34, -0.5]], [0.04, 0.045, 0.05]);
    pen.line(trim, 0.024, [-0.3, -0.52], [-0.29, -0.42]);
  }
  flap(wing);
  if (held) pen.at(wing[0], wing[1], 1, held);
}

function drawFish(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[-0.3, 0], [-0.52, -0.2], [-0.52, 0.2]]);
    p.ball(color, 0, 0, 0.36, 0.17);
    p.disc(p.look.ink, 0.2, -0.03, 0.04);
  }, turn, false, 0.05);
}

function drawCase(pen: Pen, color: string, trim: string, x: number, y: number, w: number, h: number) {
  pen.stroke(trim, 0.024, (c) => c.arc(x + w / 2, y - h, w * 0.17, Math.PI, TAU));
  pen.box(color, x, y - h, w, h, 0.03);
  for (const k of [0.2, 0.72]) pen.flat(trim, x + w * k, y - h, w * 0.09, h);
}

const WIDE = 2.36;
const HIGH = 1.16;
const DECK = -0.3;

// scheme-mode: semantic — sea and cliffs fixed by hue and tone, foregrounds for hulls, scarves and cases
export const puffinFerryCrossing: PatternGenerator = {
  name: 'puffin-ferry-crossing',
  displayName: 'Puffin Ferry Crossing',
  description:
    'The ferry is only for puffins, and all want to stand at the front: a captain steers with one foot, suitcases are full of fish, one is seasick and is given a mint, and a whale carries those who came too late.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const puffinSize = getParam(options, paramDefs, 'puffinSize');
    const ferries = getParam(options, paramDefs, 'ferries');
    const luggage = getParam(options, paramDefs, 'luggage');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 86);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);

    const by = (level: number) => lerpColor(ink, pale, level);
    const seas = single
      ? (night ? [by(0.2), by(0.3)] : [by(0.66), by(0.56)])
      : (night ? [near(look, 212, 0.28), near(look, 195, 0.36)] : [near(look, 200, 0.62), near(look, 212, 0.5)]);
    const mist = single ? by(night ? 0.12 : 0.84) : near(look, 200, night ? 0.2 : 0.84);
    const foam = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const rock = single ? by(night ? 0.46 : 0.42) : lerpColor(near(look, 260, night ? 0.44 : 0.42), by(0.4), 0.5);
    const grass = single ? by(night ? 0.62 : 0.3) : near(look, 130, night ? 0.5 : 0.52);
    const orange = single ? by(0.6) : lerpColor(near(look, 8, 0.56), near(look, 45, 0.66), 0.42);
    const gold = single ? by(0.92) : near(look, 45, 0.76);
    const grey = single ? by(0.36) : near(look, 215, 0.4);
    const coat = lerpColor(ink, near(look, 230, 0.2), single ? 0 : 0.35);
    const yellow = nearestHue(look.brights, 45);
    const paints = single ? [by(0.24), by(0.9)] : look.brights.map((color, i) => toned(look, color, color === yellow ? 0.74 : 0.48 + (i % 2) * 0.1));
    const wood = single ? by(0.74) : near(look, 32, 0.68);
    pen.flat(mist, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    for (let row = Math.floor((-halfY - offY) / HIGH) - 1; offY + (row - 1) * HIGH < halfY; row++) {
      const y = offY + row * HIGH;
      const sea = seas[wrap(row, 2)];
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const c0 = Math.floor((-halfX - shift) / WIDE) - 1;
      const c1 = Math.ceil((halfX - shift) / WIDE);
      // Islands with grass roofs behind the ferries
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(row, col, 7), 8);
        const x = shift + col * WIDE + (own[0] - 0.5) * 0.2;
        const w = 0.62 + own[1] * 0.2;
        const h = 0.62 + own[2] * 0.12;
        pen.blob(rock, [[x - w, y + 0.2], [x - w * 0.86, y - h * 0.5], [x - w * 0.62, y - h], [x + w * 0.4, y - h * 0.94], [x + w * 0.7, y - h * 0.6], [x + w, y + 0.2]]);
        for (const [dx, dy, l] of [[-0.5, -0.5, 0.36], [-0.18, -0.62, 0.3], [0.2, -0.5, 0.4], [0.5, -0.3, 0.3]]) pen.line(deep(look, rock, 0.28), 0.022, [x + dx * w, y + dy * h], [x + dx * w + 0.03, y + (dy + l) * h]);
        pen.blob(grass, [[x - w * 0.84, y - h * 0.78], [x - w * 0.5, y - h * 1.1], [x + w * 0.2, y - h * 1.08], [x + w * 0.66, y - h * 0.74], [x + w * 0.3, y - h * 0.82], [x, y - h * 0.72], [x - w * 0.4, y - h * 0.84]]);
        const hx = x - w * 0.34 + own[3] * 0.14;
        const hy = y - h * 1.02;
        const wall = distinct(grass, [cycle(paints, col + row, hue), foam], 80);
        pen.box(wall, hx - 0.13, hy - 0.16, 0.26, 0.18);
        pen.poly(grass, [[hx - 0.19, hy - 0.14], [hx, hy - 0.3], [hx + 0.19, hy - 0.14]]);
        for (const k of [-0.1, 0, 0.1]) pen.line(grass, 0.022, [hx + k, hy - 0.2], [hx + k + 0.012, hy - 0.29 + Math.abs(k) * 0.7]);
        pen.box(gold, hx - 0.035, hy - 0.11, 0.07, 0.075, 0, 0.01);
      }

      const puffin = (n: number, own: readonly number[], captain = false): Puffin => {
        const scarf = distinct(coat, [cycle(paints, n + row * 2 + Math.floor(own[5] * 9), hue), gold, pale], 80);
        return { coat, belly: foam, bill: [grey, gold, orange], feet: orange, scarf, trim: captain ? foam : distinct(scarf, [cycle(paints, n + 3, hue), foam, ink], 80), wear: captain ? 3 : (wrap(n * 2 + Math.floor(own[6] * 4), 3) as 0 | 1 | 2) };
      };
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(row, col), 10);
        const x = shift + (col + 0.5) * WIDE;
        const kind = wrap(col + row + Math.floor(first * 3), 3);
        const s = 0.42 * puffinSize;
        const bird = (p: Pen, n: number, bx: number, by0: number, stance: Stance, flip = false, turn = 0, captain = false, size = s) => p.at(bx, by0, size, (q) => drawPuffin(q, puffin(n, own, captain), stance), turn, flip, 0.028);
        const flag = (p: Pen) => {
          p.line(wood, 0.035, [0, 0.12], [0, -0.52]);
          const cloth = cycle(paints, col + row, hue);
          p.poly(cloth, [[0, -0.52], [0.36, -0.46], [0.24, -0.36], [0.36, -0.26], [0, -0.24]]);
          p.disc(distinct(cloth, [foam, ink]), 0.12, -0.38, 0.05);
        };
        const bag = (color: string) => (p: Pen) => drawCase(p, color, distinct(color, [gold, foam, ink], 70), -0.16, 0.3, 0.34, 0.24);
        if (kind === 2) {
          // Too late for the ferry
          pen.at(x, y + 0.03, 1, (p) => {
            const skin = single ? by(night ? 0.56 : 0.4) : near(look, 222, night ? 0.52 : 0.36);
            p.limb(skin, [[-0.66, 0.05], [-0.92, -0.06], [-1.0, -0.3]], [0.16, 0.09, 0.06]);
            p.blob(skin, [[-1.0, -0.26], [-1.24, -0.42], [-1.12, -0.5], [-0.98, -0.38], [-0.84, -0.52], [-0.74, -0.42]]);
            const back = (c: Ctx) => {
              c.moveTo(-0.86, 0.2);
              c.bezierCurveTo(-0.74, -0.3, -0.1, -0.44, 0.44, -0.38);
              c.bezierCurveTo(0.86, -0.34, 0.98, -0.08, 0.94, 0.2);
              c.closePath();
            };
            p.form(skin, back);
            p.clip(back, () => {
              p.disc(foam, 0.7, 0.24, 0.5, 0.24);
              for (const k of [0, 1, 2, 3]) p.line(lerpColor(foam, skin, 0.5), 0.016, [0.4 + k * 0.14, 0.05], [0.36 + k * 0.14, 0.2]);
            });
            p.disc(ink, 0.6, -0.12, 0.032, 0.042);
            p.disc(foam, 0.61, -0.135, 0.011);
            p.arc(ink, 0.02, 0.76, -0.1, 0.12, 0.7, 2.2);
            p.blob(skin, [[0.22, 0], [0.36, 0.02], [0.24, 0.22], [0.08, 0.2]]);
            // Breath
            for (const k of [-1, 1]) p.curve(foam, 0.045, [[0.7, -0.36], [0.7, -0.56], [0.7 + k * 0.1, -0.68], [0.7 + k * 0.2, -0.56]]);
            bird(p, 0, 0.42, -0.36, { wing: [0.34, -0.7], mood: 'happy', held: flag });
            bird(p, 1, 0.1, -0.36, { wing: [-0.32, -0.72], far: [0.3, -0.74], mood: 'loud' });
            bird(p, 2, -0.2, -0.31, { wing: [0.12, -0.24], held: bag(cycle(paints, col + 2, hue)) });
            bird(p, 3, -0.48, -0.2, { wing: [-0.2, -0.24], mood: 'happy', nod: -0.1 });
          }, 0.03 - own[0] * 0.05);
          continue;
        }
        if (own[1] >= ferries) {
          // Two swim across by themselves
          for (const k of [0, 1]) pen.at(x - 0.2 + k * 0.42, y + 0.1, s, (q) => drawPuffin(q, puffin(k, own), { mood: k ? 'calm' : 'happy' }), 0, false, 0.028);
          continue;
        }
        const flip = wrap(row, 2) === 1;
        // Everybody is in front, so the bow goes down
        pen.at(x, y - 0.02, 1, (p) => {
          const hull = distinct(sea, [cycle(paints, col * 2 + row, hue), cycle(paints, col * 2 + row + 1, hue), ink], 80);
          const stripe = distinct(hull, [foam, gold, ink], 90);
          // House, funnel and bridge at the stern
          p.poly(stripe === foam ? hull : cycle(paints, col + 3, hue), [[-0.5, -0.6], [-0.5, -0.92], [-0.32, -0.92], [-0.3, -0.6]]);
          p.box(foam, -0.515, -0.86, 0.21, 0.07, 0.01);
          for (const [i, r] of [0.05, 0.075, 0.1].entries()) p.disc(withAlpha(foam, night ? 0.5 : 0.9), -0.44 - i * 0.13, -1.0 - i * 0.04, r * 1.25, r);
          p.box(foam, -0.9, -0.62, 0.68, 0.34, 0.03);
          p.box(hull, -0.94, -0.66, 0.76, 0.06, 0.02);
          for (const wx of [-0.76, -0.56, -0.36]) {
            // Those inside look out as well
            const pane = (c: Ctx) => c.arc(wx, -0.46, 0.09, 0, TAU);
            p.form(gold, pane);
            p.clip(pane, () => p.at(wx - 0.025, -0.2, 0.36, (q) => drawPuffin(q, puffin(0, own), {}), 0, false, 0.03));
          }
          // The captain, one foot on the wheel
          const wheel: Dot = [-0.6, -0.8];
          p.line(wood, 0.035, [wheel[0], -0.66], wheel);
          bird(p, 9, -0.79, -0.66, { wing: [-0.24, -0.3], foot: [0.38, -0.36], mood: 'happy', far: [0.1, -0.3] }, false, -0.06, true);
          p.stroke(wood, 0.032, (c) => c.arc(wheel[0], wheel[1], 0.085, 0, TAU));
          for (let i = 0; i < 6; i++) p.line(wood, 0.018, polar(0.03, (i / 6) * TAU, ...wheel), polar(0.13, (i / 6) * TAU, ...wheel));
          // The crowd: first the back rows
          bird(p, 1, 0.42, DECK - 0.1, { wing: [-0.3, -0.76], mood: 'loud' });
          bird(p, 2, 0.66, DECK - 0.12, { wing: [-0.22, -0.2], nod: -0.12, mood: 'calm' });
          bird(p, 3, 0.55, DECK - 0.42 * puffinSize, { wing: [0.34, -0.72], far: [-0.26, -0.7], mood: 'happy', held: flag });
          if (kind === 0) {
            // Seasick, and somebody has a mint
            bird(p, 4, -0.02, DECK, { wing: [0.36, -0.42], mood: 'calm', held: (q) => {
              q.poly(foam, [[-0.02, 0], [-0.1, -0.07], [-0.1, 0.07]]);
              q.poly(foam, [[0.14, 0], [0.22, -0.07], [0.22, 0.07]]);
              q.ball(foam, 0.06, 0, 0.09);
              q.stroke(single ? by(0.3) : near(look, 5, 0.5), 0.034, (c) => c.arc(0.06, 0, 0.045, 0.4, 4.6));
            } });
            bird(p, 5, 0.29, DECK + 0.02, { wing: [0.12, -0.16], mood: 'ill', nod: 0.32 });
          } else {
            // Suitcases, and what is in them
            const open = cycle(paints, col + 1, hue);
            const lining = distinct(open, [gold, foam], 60);
            p.poly(open, [[-0.2, DECK - 0.2], [-0.3, DECK - 0.44], [0.12, DECK - 0.44], [0.18, DECK - 0.2]]);
            for (const [fx, fy, t] of [[-0.12, -0.24, -1.2], [-0.02, -0.29, -1.7], [0.09, -0.24, -1.4]]) drawFish(p, single ? by(0.7) : near(look, 205, 0.7), fx, DECK + fy, 0.36, t);
            p.box(open, -0.2, DECK - 0.2, 0.38, 0.2, 0.02);
            p.flat(lining, -0.13, DECK - 0.2, 0.04, 0.2);
            p.flat(lining, 0.07, DECK - 0.2, 0.04, 0.2);
            bird(p, 5, 0.28, DECK, { wing: [0.02, -0.18], mood: 'happy' });
          }
          bird(p, 6, 0.78, DECK - 0.01, { wing: [0.4, -0.5], mood: 'loud' });
          bird(p, 7, 0.55, DECK + 0.03, { wing: [0.12, -0.2], held: own[2] < luggage ? bag(cycle(paints, col + 4, hue)) : undefined });
          bird(p, 8, 1.0, DECK - 0.05, { wing: [-0.3, -0.66], far: [0.36, -0.6], mood: 'happy', nod: -0.1 });
          // Cases on the roof of the house
          if (own[3] < luggage) {
            drawCase(p, cycle(paints, col + 5, hue), foam, -0.3, -0.66, 0.2, 0.13);
            if (own[4] < luggage) drawCase(p, cycle(paints, col + 6, hue), gold, -0.28, -0.8, 0.16, 0.11);
          }
          const form = (c: Ctx) => {
            c.moveTo(-1.02, -0.3);
            c.lineTo(0.86, -0.27);
            c.quadraticCurveTo(1.04, -0.29, 1.22, -0.36);
            c.quadraticCurveTo(1.14, 0.1, 0.92, 0.3);
            c.lineTo(-0.88, 0.3);
            c.quadraticCurveTo(-1.02, 0.06, -1.02, -0.3);
          };
          p.form(hull, form);
          p.clip(form, () => {
            p.flat(stripe, -1.1, -0.05, 2.4, 0.06);
            p.flat(stripe, -1.1, 0.05, 2.4, 0.025);
          });
          p.curve(stripe, 0.045, [[-1.0, -0.275], [0, -0.265], [0.86, -0.25], [1.19, -0.33]]);
          for (let i = 0; i < 6; i++) {
            const wx = -0.76 + i * 0.29;
            p.ball(foam, wx, -0.14, 0.068);
            p.disc(i % 2 ? gold : grey, wx, -0.14, 0.046);
          }
        }, flip ? -0.07 : 0.07, flip);
      }

      // Rolled waves in front
      const roll = 0.46;
      const wave = shift + wrap(row, 3) * 0.13;
      const w0 = Math.floor((-halfX - wave) / roll) - 1;
      const w1 = Math.ceil((halfX - wave) / roll) + 1;
      pen.form(sea, (c) => {
        c.moveTo(wave + w0 * roll, y + 0.17);
        for (let i = w0; i < w1; i++) {
          const x = wave + i * roll;
          c.bezierCurveTo(x + roll * 0.2, y + 0.16, x + roll * 0.3, y + 0.01, x + roll * 0.62, y + 0.02);
          c.quadraticCurveTo(x + roll * 0.96, y + 0.04, x + roll, y + 0.17);
        }
        c.lineTo(wave + w1 * roll, y + HIGH + 0.4);
        c.lineTo(wave + w0 * roll, y + HIGH + 0.4);
        c.closePath();
      }, 0.02);
      for (let i = w0; i < w1; i++) {
        const x = wave + i * roll;
        pen.stroke(foam, 0.034, (c) => {
          c.moveTo(x + roll * 0.1, y + 0.18);
          c.bezierCurveTo(x + roll * 0.26, y + 0.14, x + roll * 0.36, y + 0.04, x + roll * 0.62, y + 0.05);
          for (let k = 0; k <= 12; k++) {
            const a = -Math.PI / 2 + (k / 12) * TAU * 1.1;
            c.lineTo(x + roll * 0.62 + Math.cos(a) * 0.1 * (1 - k / 16), y + 0.15 + Math.sin(a) * 0.1 * (1 - k / 16));
          }
        });
        if (wrap(i, 2)) pen.curve(lerpColor(sea, foam, 0.42), 0.026, [[x, y + 0.42], [x + 0.14, y + 0.38], [x + 0.28, y + 0.42], [x + 0.42, y + 0.38]]);
      }
    }
    ctx.restore();
  },
};
