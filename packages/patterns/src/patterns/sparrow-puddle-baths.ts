import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, traceClosedPath, contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sparrowSize', label: 'Sparrow Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'puddles', label: 'Puddles', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'splashes', label: 'Splashes', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Sparrows. One is about one high, stands on y = 0 and looks to the right. ─────────

interface Street {
  look: Look;
  line: string;
  white: string;
  cap: string;
  back: string;
  belly: string;
  cheek: string;
  beak: string;
  water: string;
  foam: string;
  gold: string;
  red: string;
  cloths: readonly string[];
}
type Wings = 'fold' | 'up' | 'spread' | 'hug';
type Dress = 'none' | 'shower' | 'turban' | 'towel' | 'ring' | 'glasses';
interface Bird {
  wings: Wings;
  dress: Dress;
  /** Where each foot is; none for one that sits in the water */
  feet?: readonly [Dot, Dot];
  eye?: 'open' | 'shut' | 'happy';
  sings?: boolean;
  /** Turn of the head */
  nod?: number;
  /** A hen has a paler cap and no bib */
  hen: boolean;
  color: string;
  mark: string;
}

function wing(pen: Pen, street: Street, spread: boolean) {
  // Root at (0, 0), points to the left
  const { look, back, cap, white, line } = street;
  if (spread) {
    for (let i = 0; i < 5; i++) pen.limb(i % 2 ? cap : back, [[-0.02, 0.02], [-0.24 - i * 0.03, -0.12 + i * 0.07], [-0.52 + i * 0.05, -0.18 + i * 0.12]], [0.07, 0.075, 0.03]);
    pen.limb(white, [[-0.2, -0.15], [-0.26, 0.02], [-0.22, 0.16]], [0.03, 0.035, 0.025], 0);
    return;
  }
  const trace = (c: Ctx) => traceSmooth(c, [[0.08, -0.1], [0.12, 0.08], [-0.08, 0.2], [-0.44, 0.24], [-0.3, 0.04], [-0.12, -0.12]]);
  pen.form(back, trace);
  pen.clip(trace, () => {
    for (const y of [0.1, 0.17]) pen.line(deep(look, cap, 0.4), 0.026, [-0.5, y + 0.05], [0.06, y - 0.04]);
    pen.line(white, 0.05, [-0.16, -0.16], [0.03, 0.2]);
    pen.line(line, 0.022, [-0.21, -0.14], [-0.02, 0.22]);
  });
}

function sparrow(pen: Pen, street: Street, bird: Bird) {
  const { look, line, white, cap, back, belly, cheek, beak } = street;
  const { wings, dress, feet, eye = 'open', sings, nod = 0, hen, color, mark } = bird;
  const crown = hen ? lerpColor(back, belly, 0.3) : cap;
  if (feet) for (const [i, [x, y]] of feet.entries()) {
    const hip: Dot = [i ? 0.08 : -0.08, -0.2];
    pen.line(line, 0.055, hip, [x, y]);
    pen.line(beak, 0.032, hip, [x, y]);
    for (const dx of [-0.05, 0.05, 0.1]) pen.line(beak, 0.03, [x, y], [x + dx, y + 0.02]);
  }
  if (wings === 'spread') pen.at(-0.06, -0.52, 1, (p) => wing(p, street, true), 0.5);
  if (wings === 'up') pen.at(0.02, -0.54, 1, (p) => wing(p, street, true), 1.0);
  // Tail and body
  pen.poly(back, [[-0.3, -0.42], [-0.66, -0.5], [-0.68, -0.38], [-0.3, -0.24]]);
  const body = (c: Ctx) => traceSmooth(c, [[0.14, -0.72], [0.36, -0.5], [0.34, -0.24], [0.1, -0.1], [-0.2, -0.14], [-0.4, -0.34], [-0.24, -0.6]]);
  pen.form(belly, body);
  pen.clip(body, () => pen.limb(back, [[-0.5, -0.3], [-0.24, -0.56], [0.06, -0.74]], [0.06, 0.12, 0.1], 0));
  if (dress === 'ring') {
    pen.limb(color, [[-0.46, -0.2], [-0.2, -0.1], [0.14, -0.08], [0.42, -0.22]], [0.09, 0.1, 0.1, 0.09]);
    for (const [x, y] of [[-0.32, -0.15], [0, -0.09], [0.3, -0.15]]) pen.limb(mark, [[x - 0.03, y - 0.09], [x + 0.03, y + 0.09]], [0.045, 0.045], 0);
  }
  // The head
  pen.at(0.13, -0.78, 1, (p) => {
    const head = (c: Ctx) => c.ellipse(0, 0, 0.27, 0.25, 0, 0, TAU);
    p.poly(beak, [[0.2, -0.06], [0.42, sings ? -0.07 : 0.02], [0.21, 0.05]]);
    if (sings) p.poly(beak, [[0.18, 0.04], [0.36, 0.12], [0.14, 0.12]]);
    p.form(cheek, head);
    p.clip(head, () => {
      p.disc(crown, -0.04, -0.2, 0.36, 0.17);
      p.disc(crown, -0.28, -0.02, 0.13, 0.22);
      if (!hen) p.disc(line, 0.2, 0.2, 0.17, 0.13);
      p.disc(white, -0.03, 0.08, 0.1, 0.08);
    });
    if (eye === 'open') {
      p.disc(line, 0.1, -0.04, 0.05, 0.056);
      p.disc(white, 0.115, -0.06, 0.018);
    } else p.arc(line, 0.034, 0.1, eye === 'happy' ? 0 : -0.06, 0.055, eye === 'happy' ? Math.PI : 0, eye === 'happy' ? TAU : Math.PI);
    if (dress === 'shower') {
      p.form(color, (c) => {
        c.moveTo(-0.29, -0.06);
        c.bezierCurveTo(-0.36, -0.46, 0.3, -0.48, 0.25, -0.1);
        c.quadraticCurveTo(0, -0.2, -0.29, -0.06);
      });
      for (const [x, y] of [[-0.18, -0.2], [-0.02, -0.3], [0.13, -0.2]]) p.disc(mark, x, y, 0.036);
      for (let i = 0; i < 6; i++) p.ball(white, -0.27 + i * 0.1, -0.1 - Math.sin((i / 5) * Math.PI) * 0.07, 0.042);
    } else if (dress === 'turban') {
      p.blob(color, [[-0.28, -0.08], [-0.3, -0.26], [-0.08, -0.36], [0.16, -0.3], [0.24, -0.1], [0, -0.17]]);
      p.blob(color, [[-0.1, -0.28], [-0.14, -0.5], [0.04, -0.56], [0.1, -0.3]]);
      p.curve(mark, 0.03, [[-0.24, -0.14], [-0.06, -0.26], [0.18, -0.2]]);
    } else if (dress === 'glasses') {
      p.line(line, 0.03, [-0.12, -0.08], [0.1, -0.08]);
      p.box(color, 0.0, -0.12, 0.17, 0.12, 0.04);
      p.line(light(look, color, 0.6), 0.02, [0.05, -0.04], [0.1, -0.09]);
    }
  }, nod);
  if (dress === 'towel') {
    pen.limb(color, [[-0.28, -0.6], [0, -0.52], [0.34, -0.58]], [0.08, 0.09, 0.075]);
    pen.poly(color, [[0.12, -0.54], [0.32, -0.56], [0.33, -0.16], [0.13, -0.13]]);
    for (const y of [-0.42, -0.26]) pen.line(mark, 0.04, [0.14, y], [0.31, y - 0.02]);
  }
  if (wings === 'fold') pen.at(-0.05, -0.44, 1, (p) => wing(p, street, false));
  else if (wings === 'hug') pen.limb(back, [[-0.14, -0.5], [0.04, -0.32], [0.26, -0.36]], [0.09, 0.09, 0.04]);
  else if (wings === 'spread') pen.at(0.04, -0.5, 1, (p) => wing(p, street, true), 0.9, true);
  else pen.at(-0.02, -0.44, 1, (p) => wing(p, street, true), 0.5);
}

function drop(pen: Pen, street: Street, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(street.foam, (c) => {
      c.moveTo(0, -1.5);
      c.bezierCurveTo(0.3, -0.7, 0.9, -0.3, 0.9, 0.2);
      c.bezierCurveTo(0.9, 1.2, -0.9, 1.2, -0.9, 0.2);
      c.bezierCurveTo(-0.9, -0.3, -0.3, -0.7, 0, -1.5);
    });
  }, turn, false, pen.rim / r);
}

/** Water leaves in a crown */
function splash(pen: Pen, street: Street, strength: number, wide: number) {
  if (strength <= 0.02) return;
  const reach = 0.6 + strength * 0.6;
  for (let i = 0; i < 7; i++) {
    const a = Math.PI * (1.08 + i * 0.14);
    const [x, y] = [Math.cos(a) * wide * reach, Math.sin(a) * 0.62 * reach];
    if (i % 2 === 0) pen.limb(street.foam, [[x * 0.62, 0.02], [x * 0.84, y * 0.3], [x, y * 0.62]], [0.07, 0.055, 0.02]);
    drop(pen, street, x * 1.12, y * 0.86 - 0.04, 0.05 + 0.022 * ((i * 2) % 3), Math.cos(a) * 0.7);
  }
}

/** A sky that lies on the ground. The puddle has a half axis of one and is `flat` high. */
function reflection(pen: Pen, street: Street, kind: number, sky: string) {
  const { white, gold, red, cloths, look } = street;
  const cloud = (x: number, y: number, s: number) => {
    for (const [dx, dy, r] of [[-0.2, 0, 0.14], [0, 0.05, 0.19], [0.2, 0, 0.13]]) pen.disc(white, x + dx * s, y + dy * s, r * s, r * s * 0.7);
    pen.disc(white, x, y - 0.04 * s, 0.34 * s, 0.08 * s);
  };
  if (kind === 0) {
    cloud(-0.4, 0.04, 1);
    cloud(0.44, -0.16, 0.8);
    pen.disc(gold, 0.36, 0.2, 0.14, 0.1);
  } else if (kind === 1) {
    // Houses stand on their heads
    for (const [i, [x, w, h]] of ([[-0.8, 0.3, 0.34], [-0.48, 0.24, 0.5], [-0.2, 0.32, 0.3], [0.16, 0.26, 0.44], [0.46, 0.4, 0.28]] as const).entries()) {
      const tone = lerpColor(cloths[i % cloths.length], sky, 0.3);
      pen.facet(tone, [x, -0.7], [x + w, -0.7], [x + w, -0.55 + h], [x + w / 2, -0.44 + h], [x, -0.55 + h]);
      pen.flat(lerpColor(gold, sky, 0.1), x + w * 0.34, -0.42 + h * 0.4, w * 0.32, 0.08);
    }
    cloud(0.3, 0.3, 0.7);
  } else if (kind === 2) {
    for (const [i, r] of [0.62, 0.5, 0.38].entries()) pen.stroke([red, gold, cloths[1 % cloths.length]][i], 0.12, (c) => c.ellipse(0.05, -0.3, r, r * 0.8, 0, 0.05, Math.PI - 0.05));
    cloud(-0.55, -0.2, 0.7);
    cloud(0.62, -0.2, 0.7);
  } else if (kind === 3) {
    // A kite
    pen.facet(red, [-0.1, -0.3], [0.16, -0.02], [-0.06, 0.32], [-0.3, 0]);
    pen.facet(gold, [-0.1, -0.3], [0.16, -0.02], [-0.07, 0]);
    pen.curve(white, 0.035, [[-0.06, 0.32], [0.16, 0.36], [0.3, 0.2], [0.52, 0.26]]);
    cloud(0.52, -0.16, 0.7);
  } else if (kind === 4) {
    const wood = lerpColor(street.cap, sky, 0.15);
    pen.limb(wood, [[-1, -0.3], [-0.3, -0.1], [0.4, -0.16], [0.86, 0.1]], [0.07, 0.05, 0.035, 0.015], 0);
    pen.limb(wood, [[-0.3, -0.1], [-0.05, 0.2], [0.24, 0.3]], [0.035, 0.025, 0.012], 0);
    for (const [x, y] of [[-0.55, 0.02], [-0.16, 0.26], [0.1, -0.28], [0.32, 0.12], [0.6, -0.24], [0.7, 0.2], [-0.36, -0.32]]) pen.disc(near(look, 110, 0.6), x, y, 0.11, 0.07, 0.5);
  } else {
    pen.disc(white, 0.3, -0.02, 0.24, 0.2);
    pen.disc(sky, 0.4, -0.07, 0.2, 0.18);
    for (const [x, y] of [[-0.6, -0.1], [-0.3, 0.2], [-0.2, -0.24], [0, 0.3], [0.66, 0.18], [0.02, -0.02]]) pen.disc(white, x, y, 0.035, 0.028);
  }
}

// ── Baths. The puddle's middle is (0, 0), one unit is the size of a sparrow. ─────────

interface Bath {
  street: Street;
  splashes: number;
  wide: number;
}
type Guest = (pen: Pen, bath: Bath, bird: (more: Partial<Bird>, roll: number) => Bird, roll: number) => void;

/** Up to the belly in the water */
function bathing(pen: Pen, bath: Bath, bird: Bird, x: number, y: number, mirror = false) {
  const { street } = bath;
  pen.at(x, y, 1, (p) => {
    p.stroke(street.foam, 0.045, (c) => c.ellipse(0, 0, 0.56, 0.17, 0, 0, TAU));
    p.clip((c) => {
      c.rect(-2, -3, 4, 3);
      c.ellipse(0, 0, 0.46, 0.1, 0, 0, Math.PI);
    }, () => p.at(0, 0.16, 1, (q) => sparrow(q, street, bird)));
  }, 0, mirror);
}

const GUESTS: readonly Guest[] = [
  // In with both wings
  (pen, bath, bird, roll) => {
    pen.at(0, 0, 1, (p) => splash(p, bath.street, bath.splashes, 0.86));
    bathing(pen, bath, bird({ wings: 'up', dress: 'none', eye: 'happy', sings: true }, roll), 0, 0, roll < 0.5);
  },
  // Only a toe
  (pen, bath, bird, roll) => {
    const side = roll < 0.5 ? -1 : 1;
    pen.at(side * (bath.wide * 0.82), -0.02, 1, (p) => sparrow(p, bath.street, bird({ wings: 'hug', dress: 'towel', feet: [[-0.08, 0], [0.42, -0.02]], nod: 0.16 }, roll)), 0, side > 0);
    pen.stroke(bath.street.foam, 0.035, (c) => c.ellipse(side * (bath.wide * 0.82 - 0.42), 0.02, 0.2, 0.07, 0, 0, TAU));
    bathing(pen, bath, bird({ wings: 'fold', dress: 'shower' }, 1 - roll), -side * bath.wide * 0.26, 0.06, side < 0);
  },
  // From the kerb, head first
  (pen, bath, bird, roll) => {
    const side = roll < 0.5 ? -1 : 1;
    pen.at(side * 0.42, -0.86, 1, (p) => sparrow(p, bath.street, bird({ wings: 'spread', dress: roll < 0.4 ? 'glasses' : 'none', feet: [[-0.26, -0.04], [-0.14, 0.02]], eye: 'happy' }, roll)), side * -0.5, side > 0);
    pen.stroke(bath.street.foam, 0.035, (c) => c.ellipse(-side * 0.4, 0.06, 0.34, 0.1, 0, 0, TAU));
    bathing(pen, bath, bird({ wings: 'fold', dress: 'none', nod: -0.24 }, 1 - roll), -side * bath.wide * 0.42, 0.02, side < 0);
  },
  // Swimming lesson
  (pen, bath, bird, roll) => {
    bathing(pen, bath, bird({ wings: 'spread', dress: 'ring', eye: 'open' }, roll), -0.42, 0.02);
    bathing(pen, bath, bird({ wings: 'fold', dress: 'shower', sings: true }, 1 - roll), 0.56, 0.06, true);
  },
  // On the back, with glasses
  (pen, bath, bird, roll) => {
    pen.stroke(bath.street.foam, 0.045, (c) => c.ellipse(0, 0.08, 0.8, 0.2, 0, 0, TAU));
    pen.at(0.22, 0.24, 1, (p) => sparrow(p, bath.street, bird({ wings: 'fold', dress: 'glasses', feet: [[-0.12, -0.02], [0.1, 0]] }, roll)), -1.35);
    pen.at(bath.wide * 0.76, -0.16, 1, (p) => sparrow(p, bath.street, bird({ wings: 'fold', dress: 'turban', feet: [[-0.08, 0], [0.08, 0]], eye: 'shut' }, 1 - roll)), 0, true);
  },
  // Three abreast, and they sing
  (pen, bath, bird, roll) => {
    for (const [i, x] of [-0.66, 0, 0.66].entries()) bathing(pen, bath, bird({ wings: 'fold', dress: (['shower', 'none', 'turban'] as const)[i], sings: true, eye: i === 1 ? 'happy' : 'open' }, (roll + i * 0.37) % 1), x, i === 1 ? 0.1 : -0.02, i === 2);
  },
  // One does the back of the other
  (pen, bath, bird, roll) => {
    bathing(pen, bath, bird({ wings: 'fold', dress: 'none', eye: 'happy' }, roll), 0.3, 0.02);
    bathing(pen, bath, bird({ wings: 'hug', dress: 'none' }, 1 - roll), -0.5, 0.06);
    for (const [x, y, r] of [[-0.12, -0.36, 0.1], [0, -0.24, 0.12], [-0.02, -0.46, 0.08], [0.1, -0.36, 0.09]]) pen.ball(bath.street.white, x, y, r);
  },
];

/** She is too large, so she gets her own */
function pigeon(pen: Pen, street: Street) {
  const { look, line, white, beak } = street;
  const grey = lerpColor(look.ink, look.pale, 0.6);
  const dark = lerpColor(look.ink, look.pale, 0.42);
  pen.poly(dark, [[-0.6, -0.3], [-1.12, -0.42], [-1.1, -0.2], [-0.6, -0.06]]);
  const body = (c: Ctx) => traceSmooth(c, [[0.4, -0.72], [0.62, -0.36], [0.44, 0.08], [-0.2, 0.14], [-0.72, -0.06], [-0.5, -0.46], [0, -0.66]]);
  pen.form(grey, body);
  pen.limb(near(look, 160, 0.5), [[0.28, -0.6], [0.44, -0.96]], [0.24, 0.19]);
  pen.limb(near(look, 300, 0.54), [[0.24, -0.52], [0.36, -0.48]], [0.25, 0.25]);
  pen.poly(beak, [[0.66, -1.16], [0.9, -1.06], [0.66, -1.02]]);
  pen.ball(white, 0.68, -1.15, 0.05, 0.04);
  pen.ball(grey, 0.48, -1.12, 0.22, 0.2);
  pen.disc(near(look, 18, 0.6), 0.55, -1.15, 0.065);
  pen.disc(line, 0.555, -1.15, 0.035);
  const wingOf = (c: Ctx) => traceSmooth(c, [[0.24, -0.42], [0.2, -0.1], [-0.4, 0.02], [-0.86, -0.12], [-0.3, -0.46]]);
  pen.form(lerpColor(grey, white, 0.3), wingOf);
  pen.clip(wingOf, () => {
    for (const x of [-0.42, -0.18]) pen.line(dark, 0.09, [x, -0.6], [x + 0.12, 0.1]);
  });
}

function worm(pen: Pen, street: Street) {
  const pink = near(street.look, 350, 0.68);
  pen.disc(street.line, -0.02, 0, 0.17, 0.07);
  pen.limb(pink, [[0, 0], [-0.03, -0.18], [0.04, -0.32]], [0.09, 0.085, 0.09]);
  for (const y of [-0.1, -0.18]) pen.arc(deep(street.look, pink, 0.3), 0.02, -0.02, y - 0.06, 0.09, 0.2 * Math.PI, 0.8 * Math.PI);
  for (const s of [-1, 1]) pen.disc(street.line, 0.05 + s * 0.035, -0.34, 0.018, 0.024);
  pen.arc(street.line, 0.018, 0.05, -0.31, 0.03, 0.2, Math.PI - 0.2);
  // What kind of place is this?
  pen.at(0.32, -0.62, 1, (p) => {
    p.form(street.white, (c) => {
      c.roundRect(-0.17, -0.18, 0.36, 0.32, 0.12);
      c.moveTo(-0.1, 0.1);
      c.lineTo(-0.2, 0.24);
      c.lineTo(0.02, 0.13);
    });
    drop(p, street, 0.01, 0.0, 0.07);
  });
}

/** Shoes of people who have no time. They stand on y = 0, the legs go up to `top`. */
function shoes(pen: Pen, street: Street, kind: number, a: string, b: string, top: number) {
  const { look, line, white } = street;
  const trouser = deep(look, b, 0.18);
  const stride: readonly (readonly [number, number, number])[] = [[-0.24, 0, 0.1], [0.22, 0, -0.06]];
  for (const [x, y, lean] of stride) pen.at(x, y, 1, (p) => {
    if (kind === 0) {
      // Rubber boots
      p.limb(trouser, [[0, -0.3], [0, top]], [0.1, 0.12]);
      p.form(a, (c) => {
        c.moveTo(-0.13, -0.5);
        c.lineTo(0.13, -0.5);
        c.lineTo(0.12, -0.18);
        c.quadraticCurveTo(0.38, -0.18, 0.38, 0);
        c.lineTo(-0.14, 0);
        c.closePath();
      });
      p.flat(white, -0.12, -0.47, 0.24, 0.05);
    } else if (kind === 1) {
      p.limb(lerpColor(look.skins[1], line, 0.05), [[0, -0.08], [0.02, top]], [0.05, 0.1]);
      p.form(a, (c) => {
        c.moveTo(-0.14, -0.2);
        c.quadraticCurveTo(0, -0.08, 0.12, -0.12);
        c.quadraticCurveTo(0.34, -0.1, 0.38, 0);
        c.lineTo(0.08, 0);
        c.quadraticCurveTo(-0.02, -0.06, -0.08, -0.08);
        c.lineTo(-0.09, 0.01);
        c.lineTo(-0.14, 0.01);
        c.closePath();
      });
    } else {
      p.form(trouser, (c) => {
        c.moveTo(-0.15, top);
        c.lineTo(0.15, top);
        c.lineTo(0.15, -0.12);
        c.lineTo(-0.15, -0.12);
        c.closePath();
      });
      p.form(a, (c) => {
        c.moveTo(-0.14, -0.14);
        c.lineTo(0.1, -0.15);
        c.quadraticCurveTo(0.38, -0.14, 0.38, -0.02);
        c.lineTo(-0.15, -0.02);
        c.closePath();
      });
      p.flat(kind === 2 ? line : white, -0.15, -0.045, 0.54, 0.05, 0.02);
    }
  }, lean);
}

const BAND = 1.42;

// scheme-mode: semantic — bg tints the paving, foregrounds for shoes and towels, blue for the sky in the puddles
export const sparrowPuddleBaths: PatternGenerator = {
  name: 'sparrow-puddle-baths',
  displayName: 'Sparrow Puddle Baths',
  description:
    'After the rain the sparrows open the baths. One only dips a toe, one jumps in from the kerb, a pigeon is too large and gets a puddle of her own, and a worm asks what kind of place this is.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sparrowSize = getParam(options, paramDefs, 'sparrowSize');
    const puddles = getParam(options, paramDefs, 'puddles');
    const splashes = getParam(options, paramDefs, 'splashes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.56, 170, 0.009);
    const [slideX, slideY, firstGuest, firstSky, firstShoe] = rolls(forkRand(rand), 5);
    const bathAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);
    const shoeAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const tone = (hue: number, level: number, grey: number) => (single ? by(grey) : near(look, hue, level));
    const stone = night ? lerpColor(by(0.34), bg, 0.45) : lerpColor(bg, tone(32, 0.62, 0.7), 0.34);
    const cloths = single ? [by(0.9), by(0.66), by(0.8)] : look.brights.map((color, i) => toned(look, color, [0.6, 0.72, 0.54][i % 3]));
    const water = single ? (night ? by(0.42) : by(0.34)) : near(look, 205, night ? 0.5 : 0.56);
    const street: Street = {
      look,
      line: lerpColor(ink, tone(20, 0.15, 0.05), 0.3),
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.4),
      cap: tone(18, 0.42, 0.36),
      back: tone(28, 0.54, 0.56),
      belly: lerpColor(tone(36, 0.8, 0.88), pale, 0.45),
      cheek: lerpColor(pale, ink, 0.12),
      beak: tone(36, 0.66, 0.74),
      water,
      foam: lerpColor(water, pale, 0.62),
      gold: tone(46, 0.76, 0.86),
      red: tone(6, 0.56, 0.62),
      cloths,
    };
    const { line } = street;
    const skies = single ? [water, lerpColor(water, ink, 0.2)] : [water, lerpColor(near(look, 200, 0.72), water, 0.3), near(look, 25, 0.7), lerpColor(near(look, 235, 0.36), water, 0.2), near(look, 340, 0.68)];

    // ── Paving: rows of stones, narrower the farther they are ─────────
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * 0.9];
    const joint = lerpColor(stone, line, 0.34);
    pen.flat(joint, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const size = 0.27 * sparrowSize;
    for (let row = Math.floor((-halfY - offY - 0.4) / BAND) - 1; row * BAND + offY - 0.5 < halfY; row++) {
      const y0 = row * BAND + offY;
      const courses = [0, 0.11, 0.23, 0.36, 0.5, 0.65, 0.81, 0.98];
      for (let k = 0; k < 7; k++) {
        const [a, b] = [y0 + courses[k], y0 + courses[k + 1]];
        if (b < -halfY || a > halfY) continue;
        const w = 0.2 + k * 0.022;
        const shift = offX + k * 0.37 + wrap(row, 2) * 0.1;
        for (let i = Math.floor((-halfX - shift) / w) - 1; i * w + shift < halfX; i++) {
          const roll = stoneAt(row * 7 + k, i)();
          pen.flat(lerpColor(stone, roll < 0.5 ? line : pale, Math.abs(roll - 0.5) * 0.24), i * w + shift + 0.008, a + 0.008, w - 0.016, b - a - 0.016, 0.03);
        }
      }

      // ── The baths, far ones first ─────────
      for (let k = 0; k < 2; k++) {
        const pitch = 1.24;
        const y = y0 + (k ? 0.76 : 0.3);
        const shift = offX + k * pitch * 0.5 + wrap(row, 3) * 0.4;
        for (let col = Math.floor((-halfX - shift) / pitch) - 1; (col - 0.6) * pitch + shift < halfX; col++) {
          const own = rolls(bathAt(row * 2 + k, col), 8);
          const serial = col + (row * 2 + k) * 2;
          const x = shift + col * pitch + (own[0] - 0.5) * 0.12;
          const grand = wrap(serial, 9) === 4;
          const wide = (grand ? 0.5 : 0.4 + own[1] * 0.08) * (k ? 1.06 : 0.94);
          const wet = own[2] < puddles;
          const birds = (more: Partial<Bird>, roll: number): Bird => {
            const color = cloths[Math.floor(roll * 97) % cloths.length];
            return { wings: 'fold', dress: 'none', hen: Math.floor(roll * 31) % 3 === 0, color, mark: distinct(color, [street.white, line], 80), ...more };
          };
          if (wet) {
            const sky = skies[wrap(serial + Math.floor(firstSky * skies.length), skies.length)];
            const shore = blobPoints(bathAt(row * 2 + k, col, 1), { x: 0, y: 0, rx: 1, ry: 0.43, points: 11, irregularity: 0.11 });
            pen.at(x, y, wide, (p) => {
              const trace = (c: Ctx) => traceClosedPath(c, shore);
              p.stroke(lerpColor(stone, line, 0.3), 0.14, trace);
              p.form(sky, trace, 0.045);
              p.clip(trace, () => {
                reflection(p, street, wrap(serial * 5 + Math.floor(firstSky * 6), 6), sky);
                p.stroke(lerpColor(sky, pale, 0.5), 0.07, (c) => c.ellipse(0, 0.03, 0.9, 0.38, 0, 0.3, 1.2));
              });
            }, 0, false, 0.02);
          }
          if (wet) for (const [dx, dy, r, from] of [[-0.86, -0.42, 0.05, 0.1], [0.74, -0.62, 0.065, 0.3], [0.94, -0.3, 0.045, 0.5], [-0.62, -0.7, 0.05, 0.7]]) if (splashes > from) drop(pen, street, x + dx * wide, y + dy * wide * 0.9, r * (0.24 + splashes * 0.12), dx * 0.5);
          const bath: Bath = { street, splashes, wide: wide / size };
          if (grand && wet) pen.at(x, y + 0.02, size * 1.04, (p) => {
            p.stroke(street.foam, 0.05, (c) => c.ellipse(-0.1, 0.02, 0.86, 0.22, 0, 0, TAU));
            p.clip((c) => {
              c.rect(-3, -3, 6, 3);
              c.ellipse(-0.1, 0, 0.7, 0.12, 0, 0, Math.PI);
            }, () => pigeon(p, street));
            p.at(-0.2, -0.52, 0.6, (q) => sparrow(q, street, birds({ feet: [[-0.08, 0], [0.08, 0]], dress: 'shower', sings: true }, own[3])));
          }, 0, own[4] < 0.5, 0.034);
          else if (wet) pen.at(x, y, size, (p) => GUESTS[wrap(serial * 3 + Math.floor(firstGuest * GUESTS.length), GUESTS.length)](p, bath, birds, own[3]), 0, false, 0.034);
          else pen.at(x, y, size, (p) => sparrow(p, street, birds({ feet: [[-0.08, 0], [0.08, 0]], dress: 'towel', eye: 'shut' }, own[3])), 0, own[4] < 0.5, 0.034);
          // Between two puddles: those who queue, and a worm
          pen.at(x + pitch * 0.5, y + 0.09, size, (p) => {
            const what = wrap(serial, 4);
            if (what === 1) worm(p, street);
            else if (what === 3) sparrow(p, street, birds({ feet: [[-0.08, 0], [0.08, 0]], dress: own[5] < 0.5 ? 'towel' : 'turban', nod: own[6] < 0.5 ? -0.12 : 0 }, own[6]));
            else if (what === 0) sparrow(p, street, birds({ feet: [[-0.08, 0], [0.08, 0]], wings: 'hug', sings: own[5] < 0.5, eye: 'happy' }, own[6]));
            else if (splashes > 0.1) for (const [dx, dy, r] of [[-0.2, 0, 0.07], [0.1, -0.1, 0.1], [0.3, 0.04, 0.06]]) drop(p, street, dx, dy, r * (0.6 + splashes * 0.6));
          }, 0, own[7] < 0.5, 0.034);
        }
      }

      // ── The kerb, a gutter with a stream, and people who walk by behind it ─────────
      const kerb = y0 + 0.98;
      if (kerb < halfY + 0.1) {
        const gutter = lerpColor(stone, line, 0.62);
        pen.flat(gutter, -halfX - 0.1, kerb, halfX * 2 + 0.2, BAND - 0.98);
        const pitch = 1.1;
        const shift = offX + wrap(row, 2) * 0.47;
        pen.clip((c) => c.rect(-halfX - 0.2, kerb, halfX * 2 + 0.4, BAND), () => {
        for (let i = Math.floor((-halfX - shift) / pitch) - 1; (i - 0.5) * pitch + shift < halfX; i++) {
          const roll = rolls(shoeAt(row, i), 4);
          const a = cloths[Math.floor(roll[0] * cloths.length)];
          const b = distinct(gutter, [cloths[wrap(Math.floor(roll[0] * cloths.length) + 1, cloths.length)], pale], 70);
          pen.at(i * pitch + shift + (roll[1] - 0.5) * 0.2, y0 + BAND - 0.045, 0.62, (p) => shoes(p, street, wrap(i + row * 2 + Math.floor(firstShoe * 4), 4), distinct(gutter, [a, ...cloths, pale], 80), b, -0.75), 0, roll[2] < 0.4, 0.016);
        }
        });
        const slab = 0.62;
        for (let i = Math.floor((-halfX - offX) / slab) - 1; i * slab + offX < halfX; i++) {
          pen.box(lerpColor(stone, pale, night ? 0.24 : 0.4), i * slab + offX + 0.006, kerb - 0.05, slab - 0.012, 0.07, 0.015, 0.006);
          pen.box(lerpColor(stone, line, 0.26), i * slab + offX + 0.006, kerb + 0.02, slab - 0.012, 0.07, [0, 0, 0.015, 0.015], 0.006);
        }
        pen.flat(joint, -halfX - 0.1, y0 + BAND - 0.03, halfX * 2 + 0.2, 0.035);
      }
    }
    ctx.restore();
  },
};
