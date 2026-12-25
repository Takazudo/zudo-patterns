import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'daring', label: 'Daring (safe to wobbly)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'residents', label: 'Residents', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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

// ── Blocks. One unit is the edge of a cube, heights go up. ─────────

type Kind = 'box' | 'arch' | 'roof' | 'dome' | 'cup' | 'ramp' | 'pmar' | 'cyl' | 'cone' | 'ball';
type Mark = 'window' | 'pair' | 'grid' | 'door' | 'clock' | 'stripes' | 'bricks' | 'dots' | 'star' | 'eye' | 'penguin' | 'none';
/** Kind, left edge, bottom, width, height, paint (0 is bare wood), and what is painted on the front */
type Part = readonly [Kind, number, number, number, number, number, Mark?];

/** How far the back of a block is moved on the picture */
const BACK: Dot = [0.34, -0.24];

interface Timber {
  /** Bare wood first, then the paints */
  paints: readonly string[];
  wood: string;
  /** Bare wood that is turned away from the light */
  shade: string;
  lit: string;
  dark: string;
  /** Small blocks lose their grain */
  fine: boolean;
}

function drawMark(pen: Pen, { lit, dark }: Timber, mark: Mark, x: number, y: number, w: number, h: number, face: string) {
  const { look } = pen;
  const glass = contrastRatio(face, lit) >= 1.35 ? lit : dark;
  const pane = (cx: number, cy: number, size: number) => {
    pen.box(glass, cx - size / 2, cy - size * 0.6, size, size * 1.2, size * 0.16, 0.02);
    pen.line(deep(look, glass, 0.45), 0.03, [cx, cy - size * 0.56], [cx, cy + size * 0.56]);
  };
  const [cx, cy] = [x + w / 2, y + h / 2];
  if (mark === 'window') pane(cx, cy, Math.min(0.42, w * 0.34, h * 0.5));
  if (mark === 'pair') for (const side of [-1, 1]) pane(cx + side * w * 0.24, cy, Math.min(0.36, w * 0.24, h * 0.5));
  if (mark === 'grid') {
    const [cols, rows] = [Math.max(2, Math.round(w / 0.55)), Math.max(1, Math.round(h / 0.62))];
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) pen.flat((i * 3 + j * 5) % 7 < 5 ? glass : deep(look, glass, 0.5), x + (w * (i + 0.5)) / cols - 0.11, y + (h * (j + 0.5)) / rows - 0.15, 0.22, 0.3, 0.04);
  }
  if (mark === 'door') {
    pen.box(dark, cx - 0.24, y + h - 0.78, 0.48, 0.8, [0.24, 0.24, 0, 0], 0.02);
    pen.disc(glass === dark ? lit : glass, cx + 0.12, y + h - 0.32, 0.045);
  }
  if (mark === 'clock') {
    pen.ball(look.pale, cx, cy, Math.min(w, h) * 0.33, undefined, 0, 0.05);
    pen.line(look.ink, 0.055, [cx, cy - Math.min(w, h) * 0.2], [cx, cy], [cx + Math.min(w, h) * 0.14, cy + 0.04]);
  }
  if (mark === 'stripes') for (let i = 0; i < Math.round(w / 0.4); i += 2) pen.flat(glass, x + (i + 0.5) * 0.4, y + 0.05, 0.4, h - 0.1);
  if (mark === 'bricks') for (let j = 1; j * 0.3 < h; j++) {
    pen.line(glass, 0.03, [x + 0.05, y + j * 0.3], [x + w - 0.05, y + j * 0.3]);
    for (let i = 0; i * 0.6 < w - 0.3; i++) pen.line(glass, 0.03, [x + 0.3 + i * 0.6 + (j % 2) * 0.27, y + (j - 1) * 0.3 + 0.02], [x + 0.3 + i * 0.6 + (j % 2) * 0.27, y + j * 0.3 - 0.02]);
  }
  if (mark === 'dots') for (let i = 0; i < Math.round(w / 0.5); i++) pen.disc(glass, x + ((i + 0.5) * w) / Math.round(w / 0.5), cy, 0.12);
  if (mark === 'star') pen.poly(glass, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.15 : 0.34, (i * TAU) / 10 - Math.PI / 2, cx, cy)), 0.02);
  if (mark === 'penguin') {
    pen.disc(look.pale, cx - 0.04, y + h - 0.45, 0.36, 0.42);
    for (const side of [-1, 1]) {
      pen.disc(look.pale, cx + side * 0.24, y + 0.26, 0.17);
      pen.disc(look.ink, cx + side * 0.24 + 0.03, y + 0.27, 0.075);
    }
    pen.facet(near(look, 42, 0.7), [cx - 0.13, y + 0.4], [cx + 0.13, y + 0.4], [cx, y + 0.62]);
  }
  if (mark === 'eye') {
    pen.disc(look.pale, cx, cy, 0.15);
    pen.disc(look.ink, cx + 0.03, cy, 0.09);
  }
}

/** Lines of wood that follow the longer side */
function grain(pen: Pen, color: string, x: number, y: number, w: number, h: number, turn: number) {
  const tone = withAlpha(deep(pen.look, color, 0.6), 0.36);
  const [long, wide, lying] = w >= h ? [w, h, true] : [h, w, false];
  const lines = Math.max(2, Math.round(wide / 0.26));
  for (let i = 1; i < lines; i++) {
    const side = (wide * i) / lines;
    const bend = Math.sin(turn * 9 + i * 2.4) * 0.09;
    const line = [0, 0.3, 0.65, 1].map((t, k): Dot => {
      const [a, b] = [long * (0.04 + t * 0.92), side + (k === 1 ? bend : k === 2 ? -bend * 0.7 : 0)];
      return lying ? [x + a, y + b] : [x + b, y + a];
    });
    pen.curve(tone, 0.026, line);
  }
}

function drawBlock(pen: Pen, timber: Timber, [kind, x, up, w, h, paint, mark = 'none']: Part, roll: number) {
  const { look } = pen;
  const { wood, paints, fine } = timber;
  const y = -up - h;
  const face = paints[paint % paints.length];
  // Only the fronts are painted
  const [top, side] = [light(look, wood, 0.4), timber.shade];
  const [bx, by] = BACK;
  const shine = withAlpha(look.pale, paint ? 0.5 : 0.6);
  const quad = (color: string, a: Dot, b: Dot) => pen.poly(color, [a, b, [b[0] + bx, b[1] + by], [a[0] + bx, a[1] + by]]);
  const front = (trace: (c: Ctx) => void, rule?: CanvasFillRule) => {
    const { ctx } = pen;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(pen.rim, 1.2 / pen.pixel);
    ctx.strokeStyle = deep(look, face, 0.72);
    ctx.stroke();
    ctx.fillStyle = face;
    ctx.fill(rule);
  };

  if (kind === 'box' || kind === 'arch') {
    quad(top, [x, y], [x + w, y]);
    quad(side, [x + w, y], [x + w, y + h]);
    if (kind === 'box') front((c) => c.roundRect(x, y, w, h, 0.07));
    else {
      const r = Math.min(w * 0.33, h * 0.8);
      const hole = (c: Ctx, dx = 0, dy = 0) => {
        c.moveTo(x + w / 2 - r + dx, y + h + dy + 0.04);
        c.lineTo(x + w / 2 - r + dx, y + h - Math.max(0, h * 0.74 - r) + dy);
        c.arc(x + w / 2 + dx, y + h - Math.max(0, h * 0.74 - r) + dy, r, Math.PI, TAU);
        c.lineTo(x + w / 2 + r + dx, y + h + dy + 0.04);
      };
      front((c) => {
        c.moveTo(x, y + h);
        c.lineTo(x, y + 0.05);
        c.quadraticCurveTo(x, y, x + 0.05, y);
        c.lineTo(x + w - 0.05, y);
        c.quadraticCurveTo(x + w, y, x + w, y + 0.05);
        c.lineTo(x + w, y + h);
        c.lineTo(x + w / 2 + r, y + h);
        c.lineTo(x + w / 2 + r, y + h - Math.max(0, h * 0.74 - r));
        c.arc(x + w / 2, y + h - Math.max(0, h * 0.74 - r), r, 0, Math.PI, true);
        c.lineTo(x + w / 2 - r, y + h);
        c.closePath();
      });
      // The inside of the arch, as far as it can be seen
      pen.clip((c) => hole(c), () => {
        const { ctx } = pen;
        ctx.beginPath();
        ctx.rect(x - 1, y - 1, w + 2, h + 2);
        hole(ctx, bx, by);
        ctx.fillStyle = deep(look, timber.shade, 0.22);
        ctx.fill('evenodd');
      });
      if (fine && !paint) grain(pen, face, x + 0.05, y, w - 0.1, (h - r) * 0.5, roll);
    }
    if (kind === 'box') {
      if (fine && !paint) grain(pen, face, x, y, w, h, roll);
      else pen.flat(withAlpha(look.ink, 0.1), x + w - 0.1, y + 0.04, 0.1, h - 0.08, 0.04);
    }
    pen.line(shine, 0.05, [x + 0.07, y + h - 0.12], [x + 0.07, y + 0.09], [x + w - 0.14, y + 0.09]);
    if (kind === 'box') drawMark(pen, timber, mark, x, y, w, h, face);
  } else if (kind === 'roof' || kind === 'ramp' || kind === 'pmar') {
    const peak: Dot = [kind === 'roof' ? x + w / 2 : kind === 'ramp' ? x + w : x, y];
    const [a, b]: [Dot, Dot] = [[x, y + h], [x + w, y + h]];
    if (kind !== 'pmar') quad(top, a, peak);
    if (kind !== 'ramp') quad(kind === 'pmar' ? top : lerpColor(top, side, 0.45), peak, b);
    else quad(side, peak, b);
    front((c) => {
      for (const p of [a, peak, b]) c.lineTo(...p);
      c.closePath();
    });
    const inside = (c: Ctx) => {
      for (const p of [a, peak, b]) c.lineTo(...p);
      c.closePath();
    };
    pen.clip(inside, () => {
      if (mark === 'stripes' || mark === 'bricks') for (let i = 1; i * 0.34 < h; i++) pen.line(contrastRatio(face, timber.lit) > 1.35 ? timber.lit : timber.dark, 0.05, [x, y + i * 0.34], [x + w, y + i * 0.34]);
      else if (fine && !paint) grain(pen, face, x, y, w, h, roll);
    });
    if (mark === 'window' || mark === 'dots') pen.ball(timber.lit, kind === 'roof' ? x + w / 2 : x + w * 0.7, y + h * 0.66, Math.min(0.2, h * 0.17), undefined, 0, 0.03);
    pen.line(shine, 0.05, between(a, peak, 0.08), between(a, peak, 0.9));
  } else if (kind === 'dome' || kind === 'cup') {
    const [r, cx] = [w / 2, x + w / 2];
    const [flat, from, to] = kind === 'dome' ? [y + h, Math.PI, TAU] : [y, 0, Math.PI];
    const squeeze = h / r;
    if (kind === 'dome') {
      pen.form(side, (c) => c.ellipse(cx + bx, flat + by, r, h, 0, from, to));
      const [px, py] = [cx - r * 0.59, flat - h * 0.81];
      pen.facet(lerpColor(top, side, 0.4), [px, py], [px + bx, py + by], [cx + r + bx, flat + by], [cx + r, flat]);
    } else {
      pen.form(side, (c) => c.ellipse(cx + bx, flat + by, r, h, 0, from, to));
      pen.facet(side, [cx + r, flat], [cx + r + bx, flat + by], [cx + r * 0.6 + bx, flat + h * 0.8 + by], [cx + r * 0.6, flat + h * 0.8]);
      quad(top, [x, flat], [x + w, flat]);
    }
    front((c) => {
      c.ellipse(cx, flat, r, h, 0, from, to);
      c.closePath();
    });
    if (mark === 'stripes') for (const k of [0.72, 0.42]) pen.stroke(contrastRatio(face, timber.lit) > 1.35 ? timber.lit : timber.dark, 0.09, (c) => c.ellipse(cx, flat, r * k, r * k * squeeze, 0, from, to));
    else if (fine && !paint) for (const k of [0.75, 0.5, 0.25]) pen.stroke(withAlpha(deep(look, face, 0.6), 0.36), 0.026, (c) => c.ellipse(cx, flat, r * k, r * k * squeeze, 0, from, to));
    if (kind === 'dome') pen.stroke(shine, 0.05, (c) => c.ellipse(cx, flat, r - 0.09, h - 0.09, 0, Math.PI * 1.08, Math.PI * 1.45));
  } else {
    // Round blocks stand in the middle of the depth
    const [cx, base, r] = [x + w / 2 + bx / 2, y + h + by / 2, w / 2];
    const ry = r * 0.3;
    if (kind === 'ball') {
      pen.ball(face, cx, base - r, r);
      pen.clip((c) => c.arc(cx, base - r, r, 0, TAU), () => {
        pen.disc(withAlpha(look.ink, 0.14), cx + r * 0.5, base - r * 0.3, r, r * 0.9);
        if (mark === 'stripes') pen.stroke(timber.lit, r * 0.4, (c) => c.ellipse(cx, base - r * 1.1, r * 1.1, r * 0.3, -0.3, 0, Math.PI));
      });
      pen.disc(shine, cx - r * 0.36, base - r * 1.42, r * 0.2, r * 0.14, -0.6);
      return;
    }
    const body = (c: Ctx) => {
      if (kind === 'cyl') {
        c.moveTo(cx - r, base - h);
        c.lineTo(cx - r, base);
        c.ellipse(cx, base, r, ry, 0, Math.PI, 0, true);
        c.lineTo(cx + r, base - h);
        c.ellipse(cx, base - h, r, ry, 0, 0, Math.PI, true);
      } else {
        c.moveTo(cx - r, base);
        c.ellipse(cx, base, r, ry, 0, Math.PI, 0, true);
        c.lineTo(cx + 0.03, base - h);
        c.lineTo(cx - 0.03, base - h);
        c.closePath();
      }
    };
    front(body);
    pen.clip(body, () => {
      if (kind === 'cyl') {
        if (mark === 'stripes') for (let i = 0; i < 4; i++) pen.stroke(contrastRatio(face, timber.lit) > 1.35 ? timber.lit : timber.dark, h * 0.12, (c) => c.ellipse(cx, base - h * (0.12 + i * 0.25), r, ry, 0, 0, Math.PI));
        pen.flat(withAlpha(look.pale, 0.34), cx - r * 0.66, base - h - ry, r * 0.32, h + ry * 2);
        pen.flat(withAlpha(look.ink, 0.16), cx + r * 0.42, base - h - ry, r * 0.6, h + ry * 2);
        if (fine && !paint) for (const k of [-0.2, 0.15]) pen.line(withAlpha(deep(look, face, 0.6), 0.36), 0.026, [cx + r * k, base - h + 0.1], [cx + r * k + 0.03, base + ry]);
      } else {
        pen.facet(withAlpha(look.pale, 0.34), [cx, base - h], [cx - r * 0.66, base + ry], [cx - r * 0.3, base + ry]);
        pen.facet(withAlpha(look.ink, 0.16), [cx, base - h], [cx + r * 0.36, base + ry], [cx + r, base + ry]);
      }
    });
    if (kind === 'cyl') {
      pen.ball(top, cx, base - h, r, ry);
      if (mark === 'window' || mark === 'pair') for (let j = 0; j < Math.max(1, Math.floor(h / 1.1)); j++) pen.box(timber.lit, cx - 0.13, base - h + 0.42 + j * 1.05, 0.26, 0.42, [0.13, 0.13, 0.02, 0.02], 0.025);
      if (mark === 'door') pen.box(timber.dark, cx - 0.2, base - 0.6 + ry * 0.8, 0.4, 0.62, [0.2, 0.2, 0, 0], 0.025);
    }
  }
}

// ── Cities ─────────

interface Plan {
  title: string;
  wide: number;
  parts: readonly Part[];
  /** Places where a peg person can stand: x and height */
  spots: readonly Dot[];
  /** Middle of the highest block and its height: more blocks go on top when the builders are daring */
  tip?: Dot;
  flag?: boolean;
}

const PLANS: readonly Plan[] = [
  {
    title: 'castle',
    wide: 6.2,
    parts: [
      ['box', 2, 2.1, 2.2, 1.7, 0, 'pair'], ['roof', 1.8, 3.8, 2.6, 1.2, 1, 'window'],
      ['cyl', 0, 0, 1.3, 3, 2, 'window'], ['cone', -0.1, 3, 1.5, 1.4, 1], ['arch', 1.25, 0, 3.7, 2.1, 0],
      ['box', 1.4, 2.1, 0.5, 0.5, 3], ['box', 2.85, 2.1, 0.5, 0.5, 3], ['box', 4.3, 2.1, 0.5, 0.5, 3],
      ['cyl', 4.9, 0, 1.3, 3.4, 2, 'window'], ['cone', 4.8, 3.4, 1.5, 1.5, 1],
    ],
    spots: [[2.4, 2.1], [3.95, 2.1], [3.1, 0]],
    flag: true,
  },
  {
    title: 'station',
    wide: 7.2,
    parts: [
      ['arch', 0, 0, 2.5, 1.9, 1], ['box', 2.5, 0, 2.2, 3.1, 0, 'none'], ['arch', 4.7, 0, 2.5, 1.9, 1],
      ['box', 0, 1.9, 2.5, 0.35, 2], ['dome', 0.15, 2.25, 2.2, 1.1, 3, 'stripes'], ['box', 4.7, 1.9, 2.5, 0.35, 2], ['dome', 4.85, 2.25, 2.2, 1.1, 3, 'stripes'],
      ['box', 2.7, 3.1, 1.8, 1.7, 2, 'clock'], ['roof', 2.4, 4.8, 2.4, 1.2, 3],
    ],
    spots: [[1.25, 0], [5.95, 0], [3.6, 0]],
    tip: [3.6, 6],
  },
  {
    title: 'skyscraper',
    wide: 3,
    parts: [['box', 0, 0, 3, 1, 0, 'door'], ['box', 0.2, 1, 2.6, 1.9, 1, 'grid'], ['box', 0.5, 2.9, 2, 1.6, 2, 'grid'], ['box', 0.85, 4.5, 1.3, 1.1, 0, 'window'], ['cone', 1.05, 5.6, 0.9, 1.1, 3]],
    spots: [[0.3, 2.9], [2.6, 0]],
  },
  {
    title: 'lighthouse',
    wide: 2.6,
    parts: [
      ['box', 0, 0, 2.6, 0.5, 0], ['cyl', 0.35, 0.5, 1.9, 1.2, 1, 'door'], ['cyl', 0.45, 1.7, 1.7, 1.1, 4], ['cyl', 0.55, 2.8, 1.5, 1.1, 1], ['box', 0.2, 3.9, 2.2, 0.26, 0],
      ['cyl', 0.75, 4.16, 1.1, 0.85, 5], ['cone', 0.5, 5, 1.6, 1, 2],
    ],
    spots: [[0.45, 4.16]],
  },
  {
    title: 'pagoda',
    wide: 4.4,
    parts: [
      ['box', 0, 0, 4.4, 0.32, 0], ['box', 0.8, 0.32, 2.8, 1, 1, 'pair'], ['pmar', 3.7, 1.32, 0.7, 0.4, 2], ['ramp', 0, 1.32, 0.7, 0.4, 2], ['box', 0.7, 1.32, 3, 0.4, 2],
      ['box', 1.15, 1.72, 2.1, 0.95, 3, 'dots'], ['ramp', 0.5, 2.67, 0.6, 0.36, 2], ['pmar', 3.3, 2.67, 0.6, 0.36, 2], ['box', 1.1, 2.67, 2.2, 0.36, 2],
      ['box', 1.5, 3.03, 1.4, 0.9, 1, 'window'], ['roof', 0.9, 3.93, 2.6, 0.9, 2], ['ball', 1.9, 4.6, 0.6, 0.6, 5],
    ],
    spots: [[0.45, 0.32], [3.9, 0.32]],
  },
  {
    title: 'town houses',
    wide: 5.4,
    parts: [
      ['box', 0, 0, 1.7, 2.3, 1, 'pair'], ['roof', -0.1, 2.3, 1.9, 1.1, 0, 'window'], ['box', 1.7, 0, 1.6, 3.1, 0, 'none'], ['roof', 1.6, 3.1, 1.8, 1.3, 2, 'bricks'],
      ['box', 1.95, 3.7, 0.4, 0.8, 3], ['box', 3.3, 0, 2.1, 1.9, 3, 'door'], ['dome', 3.3, 1.9, 2.1, 1.05, 4, 'stripes'],
    ],
    spots: [[0.8, 0], [5.1, 0]],
  },
  {
    title: 'gate',
    wide: 5,
    parts: [['arch', 0.3, 0, 4.4, 3, 2], ['box', 0, 3, 5, 0.4, 0], ['box', 0.9, 3.4, 3.2, 1, 1, 'dots'], ['cup', 1.6, 4.4, 1.8, 0.7, 3]],
    spots: [[0.4, 3.4], [4.5, 3.4], [2.5, 0]],
    tip: [2.5, 5.1],
  },
  {
    title: 'column hall',
    wide: 5.6,
    parts: [
      ['box', 0, 0, 5.6, 0.36, 0], ['box', 1.3, 0.36, 2.9, 1.75, 4, 'door'], ...[0.3, 1.65, 3.05, 4.45].map((x): Part => ['cyl', x, 0.36, 0.7, 1.75, 1]),
      ['box', 0, 2.11, 5.6, 0.4, 0], ['roof', 0, 2.51, 5.6, 1.6, 2, 'window'],
    ],
    spots: [[1.3, 0.36], [2.8, 0]],
    tip: [2.8, 4.1],
  },
  {
    title: 'dome hall',
    wide: 4.6,
    parts: [['box', 0, 0, 4.6, 1.3, 0, 'grid'], ['box', 0.4, 1.3, 3.8, 0.3, 1], ['cyl', 0.8, 1.6, 2.7, 0.8, 2], ['dome', 0.95, 2.5, 2.7, 1.45, 1, 'stripes'], ['cyl', 1.9, 3.9, 0.7, 0.6, 0], ['cone', 1.8, 4.5, 0.9, 0.8, 3]],
    spots: [[0.5, 1.6], [2.2, 0]],
  },
  {
    title: 'rocket',
    wide: 3.6,
    parts: [['ramp', 0, 0, 0.95, 1.9, 1], ['cyl', 0.9, 0, 1.6, 1.8, 4, 'door'], ['cyl', 0.9, 1.8, 1.6, 1.6, 0, 'window'], ['box', 0.75, 3.4, 1.9, 0.24, 2], ['cone', 0.8, 3.64, 1.8, 2, 1], ['pmar', 2.6, 0, 0.95, 1.9, 1]],
    spots: [[3.4, 0]],
  },
  {
    title: 'mill',
    wide: 4,
    parts: [['box', 0.4, 0, 3.2, 0.5, 0], ['cyl', 0.8, 0.5, 2.2, 1.5, 4, 'door'], ['cyl', 0.95, 2, 1.9, 1.3, 2, 'window'], ['cone', 0.75, 3.3, 2.3, 1.3, 1]],
    spots: [[0.55, 0.5], [3.5, 0]],
  },
  {
    title: 'elephant',
    wide: 5,
    parts: [
      ['cyl', 0.5, 0, 0.8, 1.3, 1], ['cyl', 2.1, 0, 0.8, 1.3, 1], ['box', 0.3, 1.3, 2.9, 1.7, 1, 'none'], ['box', 0.3, 3, 2.9, 0.26, 2], ['box', 0.9, 3.26, 1.5, 0.8, 0, 'window'], ['roof', 0.7, 4.06, 1.9, 0.8, 3],
      ['box', 3.2, 1.9, 1.3, 1.4, 1, 'eye'], ['dome', 2.15, 2, 1.1, 0.95, 4], ['box', 4.5, 0.55, 0.45, 2, 1], ['box', 4.2, 0.2, 1, 0.38, 1],
    ],
    spots: [[0.6, 3.26], [3.7, 0]],
  },
  {
    title: 'giraffe',
    wide: 3.4,
    parts: [
      ['cyl', 0.3, 0, 0.6, 1.8, 0], ['cyl', 1.6, 0, 0.6, 1.8, 0], ['box', 0.1, 1.8, 2.3, 1.1, 5, 'dots'], ['box', 1.7, 2.9, 0.7, 2.2, 5, 'bricks'], ['box', 1.6, 5.1, 1.5, 0.75, 5, 'eye'],
      ['cyl', 1.7, 5.85, 0.24, 0.42, 1], ['cyl', 2.1, 5.85, 0.24, 0.42, 1],
    ],
    spots: [[0.6, 2.9]],
  },
  {
    title: 'penguin slide',
    wide: 4.2,
    parts: [
      ['arch', 0, 0, 2.2, 1.5, 3], ['pmar', 2.3, 0, 1.9, 1.5, 2, 'stripes'], ['box', 0, 1.5, 2.4, 0.3, 0],
      ['pmar', 1.45, 2.75, 0.5, 0.3, 5], ['box', 0.35, 1.8, 1.1, 1.5, 6, 'penguin'], ['dome', 0.35, 3.3, 1.1, 0.5, 6],
    ],
    spots: [[1.9, 1.8], [3.8, 0]],
  },
];

/** A wide span with its own ramps, and the train that waits in front of it */
const BRIDGE: Plan = {
  title: 'bridge',
  wide: 8.4,
  parts: [
    ['ramp', 0, 0, 1.6, 1.5, 0], ['arch', 1.6, 0, 2.6, 1.5, 1], ['arch', 4.2, 0, 2.6, 1.5, 1], ['pmar', 6.8, 0, 1.6, 1.5, 0], ['box', 1.4, 1.5, 5.6, 0.28, 2],
    ['cyl', 1.8, 1.78, 0.5, 1.5, 3], ['cone', 1.7, 3.28, 0.7, 0.7, 4], ['cyl', 6, 1.78, 0.5, 1.5, 3], ['cone', 5.9, 3.28, 0.7, 0.7, 4],
  ],
  spots: [[3, 1.78], [3.8, 1.78], [5.2, 1.78]],
};

/** Blocks of a tower that is too high, from the bottom */
const TOWER: readonly Part[] = [
  ['box', 0, 0, 2.2, 1, 1, 'door'], ['box', 0.3, 1, 1.6, 0.9, 0, 'window'], ['cyl', 0.5, 1.9, 1.2, 0.9, 2], ['box', 0.2, 2.8, 1.9, 0.4, 3], ['box', 0.55, 3.2, 1.2, 1, 4, 'star'],
  ['arch', 0.35, 4.2, 1.6, 0.9, 1], ['box', 0.6, 5.1, 1, 0.9, 0, 'window'], ['roof', 0.5, 6, 1.3, 0.8, 2],
];

/** A turned peg: a round head on a body like a bell */
function drawPeg(pen: Pen, { skin, top, trim, hair }: { skin: string; top: string; trim: string; hair: string }, kind: number, waves: boolean) {
  const { look } = pen;
  if (waves) for (const side of [-1, 1]) {
    pen.limb(top, [[side * 0.16, -0.44], [side * 0.36, -0.66]], [0.055, 0.05]);
    pen.ball(skin, side * 0.38, -0.7, 0.065);
  }
  pen.form(top, (c) => {
    c.moveTo(-0.27, 0);
    c.quadraticCurveTo(-0.28, -0.4, -0.13, -0.56);
    c.lineTo(0.13, -0.56);
    c.quadraticCurveTo(0.28, -0.4, 0.27, 0);
    c.quadraticCurveTo(0, 0.09, -0.27, 0);
  });
  pen.stroke(trim, 0.07, (c) => {
    c.moveTo(-0.25, -0.13);
    c.quadraticCurveTo(0, -0.05, 0.25, -0.13);
  });
  for (const y of [-0.42, -0.3]) pen.disc(trim, 0, y, 0.032);
  pen.ball(skin, 0, -0.75, 0.24);
  for (const side of [-1, 1]) pen.disc(look.ink, side * 0.085, -0.74, 0.03, 0.04);
  pen.arc(look.ink, 0.026, 0, -0.69, 0.07, 0.2 * Math.PI, 0.8 * Math.PI);
  if (kind === 0) pen.form(hair, (c) => {
    c.arc(0, -0.76, 0.25, Math.PI * 0.96, TAU * 1.02);
    c.quadraticCurveTo(0, -0.98, -0.25, -0.73);
  });
  else if (kind === 1) {
    pen.poly(trim, [[-0.24, -0.86], [0, -1.32], [0.24, -0.86]]);
    pen.disc(look.pale, 0, -1.32, 0.06);
  } else if (kind === 2) {
    pen.box(hair, -0.32, -0.94, 0.64, 0.08, 0.04);
    pen.box(hair, -0.19, -1.2, 0.38, 0.28, 0.05);
  } else {
    pen.form(hair, (c) => {
      c.arc(0, -0.76, 0.25, Math.PI * 0.86, TAU * 1.07);
      c.quadraticCurveTo(0, -1.02, -0.24, -0.66);
    });
    pen.ball(hair, 0, -1.02, 0.1);
  }
}

// ── The cat, one unit from the floor to the back ─────────

interface Fur {
  coat: string;
  mark: string;
  belly: string;
  inner: string;
  eye: string;
}

function catHead(pen: Pen, { coat, mark, belly, inner, eye }: Fur, gaze: number) {
  const { look } = pen;
  for (const side of [-1, 1]) {
    pen.poly(coat, [[side * 0.94, -0.2], [side * 0.86, -1.22], [side * 0.18, -0.82]]);
    pen.facet(inner, [side * 0.78, -0.5], [side * 0.75, -0.98], [side * 0.38, -0.78]);
  }
  pen.blob(coat, [[0, -0.86], [0.66, -0.7], [1.04, -0.1], [0.78, 0.56], [0, 0.78], [-0.78, 0.56], [-1.04, -0.1], [-0.66, -0.7]]);
  for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x, -0.8], [x * 0.8, -0.5]], [0.07, 0.03], 0);
  for (const side of [-1, 1]) for (const y of [0.02, 0.24]) pen.limb(mark, [[side * 1, y], [side * 0.72, y + 0.04]], [0.05, 0.02], 0);
  pen.disc(belly, 0, 0.38, 0.42, 0.3);
  for (const side of [-1, 1]) {
    pen.ball(eye, side * 0.4, -0.06, 0.22, 0.24, 0, 0.05);
    pen.disc(look.ink, side * 0.4 + gaze * 0.08, -0.03, 0.09, 0.18);
    pen.disc(look.pale, side * 0.4 + gaze * 0.08 - 0.05, -0.12, 0.045);
  }
  const line = distinct(belly, [look.ink, look.pale], 90);
  pen.facet(inner, [-0.11, 0.18], [0.11, 0.18], [0, 0.31]);
  pen.curve(line, 0.05, [[-0.2, 0.4], [-0.08, 0.46], [0, 0.32], [0.08, 0.46], [0.2, 0.4]]);
  for (const side of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(line, 0.75), 0.03, [side * 0.52, 0.34 + k * 0.07], [side * 1.28, 0.3 + k * 0.17]);
}

/** Walks to the right, one paw up */
function walkingCat(pen: Pen, fur: Fur) {
  const { coat, mark, belly } = fur;
  const far = deep(pen.look, coat, 0.22);
  pen.limb(coat, [[-0.72, -0.8], [-1.04, -0.96], [-1.12, -1.32], [-0.92, -1.5]], [0.075, 0.075, 0.07, 0.05]);
  for (const [x, y] of [[-1.05, -1.0], [-1.11, -1.2], [-1.05, -1.41]]) pen.line(mark, 0.05, [x - 0.07, y + 0.02], [x + 0.07, y - 0.02]);
  pen.limb(far, [[-0.42, -0.56], [-0.36, -0.28], [-0.24, -0.06]], [0.14, 0.09, 0.075]);
  pen.limb(far, [[0.38, -0.56], [0.34, -0.3], [0.2, -0.06]], [0.12, 0.085, 0.075]);
  const body: Dot[] = [[-0.76, -0.62], [-0.7, -0.88], [-0.4, -0.98], [0.1, -0.93], [0.5, -1], [0.68, -0.78], [0.6, -0.46], [0.2, -0.36], [-0.3, -0.36], [-0.66, -0.42]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(belly, 0.05, -0.34, 0.5, 0.1);
    for (let i = 0; i < 6; i++) pen.limb(mark, [[-0.6 + i * 0.2, -1.02], [-0.56 + i * 0.2, -0.8], [-0.62 + i * 0.2, -0.6]], [0.045, 0.035, 0.008], 0);
  });
  pen.limb(coat, [[-0.58, -0.58], [-0.72, -0.32], [-0.66, -0.07]], [0.19, 0.1, 0.08]);
  pen.ball(belly, -0.6, -0.055, 0.12, 0.065);
  pen.limb(coat, [[0.52, -0.62], [0.76, -0.5], [0.92, -0.34]], [0.14, 0.095, 0.085]);
  pen.ball(belly, 0.95, -0.3, 0.1, 0.085, 0.5);
  for (const k of [-0.03, 0.04]) pen.line(deep(pen.look, belly, 0.5), 0.016, [0.97 + k, -0.3], [1 + k, -0.24]);
  pen.at(0.72, -1.14, 0.31, (head) => catHead(head, fur, 0.8), 0.06, false, 0.08);
}

/** Sits and pushes something with one paw, on purpose */
function sittingCat(pen: Pen, fur: Fur) {
  const { coat, mark, belly } = fur;
  pen.limb(coat, [[-0.36, -0.12], [-0.72, -0.05], [-0.98, -0.2], [-0.94, -0.44]], [0.09, 0.085, 0.07, 0.05]);
  for (const [x, y] of [[-0.66, -0.06], [-0.86, -0.1], [-0.96, -0.3]]) pen.line(mark, 0.05, [x - 0.02, y - 0.07], [x + 0.03, y + 0.06]);
  const body: Dot[] = [[0, -1], [0.3, -0.8], [0.44, -0.4], [0.5, -0.06], [0.2, 0], [-0.3, 0], [-0.54, -0.08], [-0.5, -0.42], [-0.3, -0.8]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(belly, 0.02, -0.5, 0.2, 0.34);
    for (const y of [-0.62, -0.44, -0.26]) for (const side of [-1, 1]) pen.limb(mark, [[side * 0.56, y], [side * 0.28, y + 0.03]], [0.04, 0.008], 0);
  });
  pen.blob(coat, [[-0.56, -0.03], [-0.56, -0.26], [-0.38, -0.4], [-0.2, -0.28], [-0.16, -0.02]]);
  const paw = (x: number) => {
    pen.limb(belly, [[x - 0.05, -0.05], [x + 0.06, -0.05]], [0.055, 0.055]);
    for (const k of [0.02, 0.07]) pen.line(deep(pen.look, belly, 0.5), 0.014, [x + k, -0.05], [x + k + 0.01, -0.005]);
  };
  paw(-0.28);
  pen.limb(coat, [[-0.02, -0.66], [0, -0.34], [0.02, -0.08]], [0.12, 0.09, 0.08]);
  paw(0.05);
  pen.limb(coat, [[0.22, -0.72], [0.52, -0.62], [0.86, -0.78]], [0.12, 0.09, 0.08]);
  pen.ball(belly, 0.9, -0.8, 0.095, 0.095);
  pen.at(0.04, -1.2, 0.33, (head) => catHead(head, fur, 1), 0.1, false, 0.08);
}

// scheme-mode: semantic — bg for the wall, foregrounds for painted blocks, the carpet and the pegs
export const woodenBlockCities: PatternGenerator = {
  name: 'wooden-block-cities',
  displayName: 'Wooden Block Cities',
  description:
    'Cities built from wooden toy blocks: arches, cylinders and triangles become castles, stations, towers and a zoo for peg people. A cat strolls in, a toy train waits at the bridge and one tower is just falling.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const daring = getParam(options, paramDefs, 'daring');
    const residents = getParam(options, paramDefs, 'residents');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.077 * getParam(options, paramDefs, 'blockSize'), 13);
    const [slideX, slideY, firstHue] = rolls(forkRand(rand), 3);
    const rowAt = forkPlaces(rand);
    const lotAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.045);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const down = 8.2;
    const offY = 2.9 + (slideY - 0.5) * 0.9;
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.3)] : look.brights;
    const wood = look.single ? toned(look, look.brights[0], night ? 0.62 : 0.8) : lerpColor(near(look, 36, night ? 0.68 : 0.76), pale, 0.34);
    const shade = look.single ? deep(look, wood, 0.3) : lerpColor(wood, near(look, 16, 0.34), 0.42);
    const tones = colors.map((color) => toned(look, color, night ? 0.56 : look.single ? 0.4 : 0.5));
    const lit = toned(look, look.single ? pale : lerpColor(near(look, 48, 0.9), pale, 0.4), 0.95);
    const dark = lerpColor(ink, look.single ? pale : near(look, 220, 0.3), 0.2);
    const skins = look.skins.map((skin) => lerpColor(skin, wood, 0.25));

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const floor = offY + row * down;
      const random = rowAt(row);
      const [shiftRoll, hueRoll, ...order] = rolls(random, 40);
      const hue = Math.floor(firstHue * 7) + row * 2;
      const [skyTone, rugTone] = [colors[wrap(hue, colors.length)], colors[wrap(hue + 1, colors.length)]];
      const sky = night ? toned(look, lerpColor(bg, skyTone, 0.3), 0.1) : lerpColor(bg, skyTone, look.single ? 0.1 : 0.2);
      const hills = night ? toned(look, lerpColor(bg, skyTone, 0.45), 0.16) : lerpColor(bg, skyTone, look.single ? 0.2 : 0.34);
      const rug = night ? toned(look, lerpColor(bg, rugTone, 0.6), 0.24) : lerpColor(bg, rugTone, look.single ? 0.46 : 0.62);
      const top = floor + 2 - down;
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, down);

      // Large pale blocks far behind
      const slide = (hueRoll - 0.5) * 8;
      for (let i = Math.floor((-halfX - slide) / 4.6) - 1; i * 4.6 + slide < halfX + 5; i++) {
        const [kind, size, raise] = rolls(lotAt(row, i, 1), 3);
        const [x, r] = [slide + i * 4.6, 1.7 + size * 1.1];
        if (kind < 0.3) pen.disc(hills, x, floor - 0.6, r, r * 1.5);
        else if (kind < 0.6) pen.facet(hills, [x - r * 1.1, floor], [x, floor - r * 2.3], [x + r * 1.1, floor]);
        else {
          pen.flat(hills, x - r * 0.8, floor - r * 1.7, r * 1.6, r * 1.8, 0.1);
          if (raise < 0.6) pen.facet(hills, [x - r * 0.9, floor - r * 1.7], [x, floor - r * 2.5], [x + r * 0.9, floor - r * 1.7]);
          else pen.disc(hills, x, floor - r * 1.7, r * 0.66);
        }
        if (raise < 0.45) for (const [dx, k] of [[-0.5, 0.7], [0, 1], [0.52, 0.76]]) pen.disc(lerpColor(sky, pale, night ? 0.16 : 0.62), x + 2.3 + dx * 1.1, floor - 5 - size - k * 0.18, k * 0.62, k * 0.42);
      }

      // The carpet with a printed road
      pen.flat(rug, -halfX - 0.1, floor - 0.42, halfX * 2 + 0.2, 2.2);
      pen.flat(light(look, rug, 0.35), -halfX - 0.1, floor - 0.42, halfX * 2 + 0.2, 0.06);
      const road = distinct(rug, [toned(look, rug, night ? 0.4 : 0.3), light(look, rug, 0.5)], 30);
      pen.flat(road, -halfX - 0.1, floor + 0.56, halfX * 2 + 0.2, 0.86);
      const rowSlide = (shiftRoll - 0.5) * 3;
      for (let i = Math.floor((-halfX - rowSlide) / 0.9) - 1; i * 0.9 + rowSlide < halfX; i++) pen.flat(withAlpha(pale, 0.7), rowSlide + i * 0.9, floor + 0.96, 0.5, 0.07);
      pen.flat(pale, -halfX - 0.1, floor + 1.62, halfX * 2 + 0.2, 0.1);
      for (let i = Math.floor((-halfX - rowSlide) / 0.28) - 1; i * 0.28 + rowSlide < halfX + 0.3; i++) pen.line(i % 2 ? rug : light(look, rug, 0.5), 0.1, [rowSlide + i * 0.28, floor + 1.78], [rowSlide + i * 0.28 + 0.03, floor + 1.98]);

      // The order of the city: big events with a few buildings between them
      const shuffle = <T,>(list: readonly T[], from: number) => list.map((item, i) => [order[(from + i) % order.length], item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
      const plans = shuffle(PLANS, 0);
      const events = shuffle(['walk', 'bridge', 'fall', 'sit'] as const, 20);
      const lots = events.flatMap((event, i) => [{ event, wide: event === 'bridge' ? 14.6 : event === 'fall' ? 6.4 : event === 'walk' ? 8.6 : 7 }, ...plans.slice(Math.round(i * 3.5), Math.round((i + 1) * 3.5)).map((plan) => ({ event: 'plan' as const, plan, wide: plan.wide }))]);
      const gap = 0.6;
      const loop = lots.reduce((sum, lot) => sum + lot.wide + gap, 0);
      // An event stands near the middle of the picture
      const start = -lots[0].wide / 2 + (slideX - 0.5) * 9 + (row % 2 === 0 ? 0 : 3) + (shiftRoll - 0.5) * 4;

      const strip: { x: number; lot: (typeof lots)[number]; id: number }[] = [];
      for (let turn = Math.floor((-halfX - start) / loop) - 1; turn <= Math.ceil((halfX - start) / loop); turn++) {
        let x = start + turn * loop;
        lots.forEach((lot, i) => {
          if (x < halfX + 2 && x + lot.wide > -halfX - 2) strip.push({ x, lot, id: turn * lots.length + i });
          x += lot.wide + gap;
        });
      }

      const shadow = (x: number, wide: number) => pen.facet(withAlpha(ink, night ? 0.4 : 0.22), [x - 0.05, floor + 0.03], [x + wide, floor + 0.03], [x + wide + 0.95, floor - 0.34], [x + 0.9, floor - 0.34]);
      for (const { x, lot, id } of strip) {
        const random2 = lotAt(row, id, 2);
        const [paintRoll, leanRoll, stackRoll, furRoll, ...own] = rolls(random2, 30);
        const base = Math.floor(paintRoll * tones.length);
        const paint = (i: number) => tones[wrap(base + i, tones.length)];
        const timber: Timber = { paints: [wood, paint(0), paint(1), paint(2), light(look, wood, 0.55), toned(look, look.single ? wood : near(look, 46, 0.7), 0.72), dark], wood, shade, lit, dark, fine: pen.pixel > 24 };
        const lean = (leanRoll - 0.45) * 0.24 * daring;
        const peg = (px: number, up: number, k: number, size = 0.86, waves = own[k + 8] < 0.4) => {
          const [there, topRoll, skinRoll, hairRoll, kind] = rolls(lotAt(row, id, 3, k), 5);
          if (there >= residents) return;
          const top2 = pick(tones, topRoll);
          const skin = pick(skins, skinRoll);
          const coat = distinct(skin, [top2, ...tones, ink], 85);
          pen.disc(withAlpha(ink, 0.24), x + px + 0.18, floor - up - 0.02, 0.36 * size, 0.09);
          pen.at(x + px, floor - up, size, (doll) => drawPeg(doll, { skin, top: coat, trim: distinct(coat, [lit, dark], 80), hair: distinct(skin, [pick(look.hairs, hairRoll), ink], 60) }, Math.floor(kind * 4), waves), 0, false, 0.045);
        };
        const build = (at: number, plan: Plan) => {
          shadow(at, plan.wide);
          // Daring builders put a whole house on columns
          const tall = Math.max(...plan.parts.map(([, , up, , h]) => up + h));
          const lift = tall < 5.2 && own[21] < daring * 0.85 ? 0.75 + own[22] * 0.75 : 0;
          if (lift) {
            const count = plan.wide > 4.5 ? 3 : 2;
            for (let i = 0; i < count; i++) pen.at(at + 0.15 + (i * (plan.wide - 1)) / (count - 1), floor, 1, (site) => drawBlock(site, timber, i % 2 ? ['box', 0, 0, 0.7, lift - 0.28, 2, 'none'] : ['cyl', 0, 0, 0.7, lift - 0.28, 1], own[i]));
            pen.at(at - 0.2, floor, 1, (site) => drawBlock(site, timber, ['box', 0, lift - 0.28, plan.wide + 0.4, 0.28, 0], own[23]));
          }
          pen.at(at, floor - lift, 1, (site) => {
            plan.parts.forEach((part, i) => {
              const [kind, px, up, w, h, tone, mark] = part;
              drawBlock(site, timber, [kind, px + lean * up, up, w, h, tone, mark], own[i % 26]);
            });
            if (plan.title === 'mill') {
              const [hx, hy] = [2.06 + lean * 3, -3.35];
              site.at(hx, hy, 1, (sails) => {
                for (let k = 0; k < 4; k++) sails.at(0, 0, 1, (sail) => {
                  sail.box(wood, -0.07, -2.1, 0.14, 2.1, 0.04);
                  sail.box(timber.lit, 0.07, -2.05, 0.5, 1.45, 0.05);
                  for (const y of [-1.75, -1.4, -1.05]) sail.line(deep(look, wood, 0.3), 0.04, [0.1, y], [0.54, y]);
                }, k * (TAU / 4) + own[2]);
                sails.ball(timber.paints[1], 0, 0, 0.2);
              });
            }
            if (plan.flag) {
              const fx = 3.1 + BACK[0] / 2 + lean * 5;
              site.line(dark, 0.07, [fx, -4.98], [fx, -5.9]);
              site.poly(timber.paints[3], [[fx, -5.9], [fx + 0.8, -5.66], [fx, -5.4]]);
            }
            // The brave ones go on
            if (plan.tip) {
              const count = Math.floor(daring * (1.4 + stackRoll * 2.8));
              let [tx, up] = [plan.tip[0], plan.tip[1]];
              const kinds: readonly Part[] = [['box', 0, 0, 1.2, 0.3, 3], ['ball', 0, 0, 0.8, 0.8, 1], ['box', 0, 0, 0.7, 0.7, 2, 'star'], ['cyl', 0, 0, 0.6, 0.7, 0], ['roof', 0, 0, 1, 0.6, 1]];
              const first = plan.title === 'gate' ? 0 : 1;
              if (first === 0) for (const k of [0, 3, 0, 2].slice(0, count + 1)) {
                const [kind, , , w, h, tone, mark] = kinds[k];
                drawBlock(site, timber, [kind, tx - w / 2 + lean * up, up, w, h, tone, mark], own[k]);
                up += h;
                tx += lean * 0.6;
              }
              else if (count > 0) drawBlock(site, timber, ['ball', tx - 0.36 + lean * up, up - 0.12, 0.72, 0.72, 5], 0);
            }
          });
          plan.spots.forEach(([px, up], k) => peg(at - x + px + lean * up, up + lift, k));
        };

        if (lot.event === 'plan' && 'plan' in lot) build(x, lot.plan);
        else if (lot.event === 'bridge') {
          // Track, signal and train on the left, then the bridge
          const rail = deep(look, wood, 0.5);
          for (let i = 0; i < 12; i++) pen.box(deep(look, wood, 0.25), x - 0.2 + i * 0.52, floor + 0.02, 0.24, 0.26, 0.04, 0.025);
          pen.line(rail, 0.07, [x - 0.4, floor + 0.05], [x + 6.1, floor + 0.05]);
          pen.line(rail, 0.07, [x - 0.4, floor + 0.23], [x + 6.1, floor + 0.23]);
          const wheels = (list: readonly number[], r = 0.27) => {
            for (const wx of list) {
              pen.ball(dark, x + wx, floor - r + 0.1, r);
              pen.ball(wood, x + wx, floor - r + 0.1, r * 0.42, undefined, 0, 0);
            }
          };
          pen.at(x, floor - 0.3, 1, (site) => {
            // Two wagons
            drawBlock(site, timber, ['box', 0, 0, 1.7, 0.36, 0], own[1]);
            drawBlock(site, timber, ['box', 0.1, 0.36, 1.5, 0.75, 2, 'dots'], own[2]);
            site.line(dark, 0.09, [1.7, -0.16], [2, -0.16]);
            drawBlock(site, timber, ['box', 1.95, 0, 1.6, 0.36, 0], own[3]);
            drawBlock(site, timber, ['cyl', 2.05, 0.36, 0.62, 0.8, 5], own[4]);
            drawBlock(site, timber, ['cyl', 2.75, 0.36, 0.62, 0.8, 5], own[4]);
            site.line(dark, 0.09, [3.55, -0.16], [3.85, -0.16]);
            // Locomotive
            drawBlock(site, timber, ['box', 3.8, 0, 2.3, 0.36, 0], own[5]);
            drawBlock(site, timber, ['box', 3.85, 0.36, 0.95, 1.35, 1, 'window'], own[6]);
            drawBlock(site, timber, ['box', 3.7, 1.71, 1.25, 0.2, 3], own[6]);
            drawBlock(site, timber, ['box', 4.8, 0.36, 1.15, 0.72, 1], own[7]);
            drawBlock(site, timber, ['cyl', 5.3, 1.02, 0.38, 0.5, 3], own[7]);
            drawBlock(site, timber, ['pmar', 6.1, 0, 0.4, 0.36, 3], own[7]);
            site.ball(lit, 6.02, -0.76, 0.13);
          });
          wheels([0.4, 1.3, 2.3, 3.2, 4.2, 5, 5.72]);
          for (const [k, r] of [[0, 0.22], [1, 0.3], [2, 0.4]]) pen.ball(lerpColor(sky, pale, night ? 0.3 : 0.75), x + 5.6 - k * 0.42, floor - 2.4 - k * 0.42, r, r * 0.86, 0, 0.03);
          build(x + 6.7, BRIDGE);
          peg(0.8, 1.35, 4, 0.7);
          peg(6.6, 0, 5);
        } else if (lot.event === 'fall') {
          const breaks = Math.round(mix(6, 3, daring));
          shadow(x + 0.3, 2.2);
          let slip = 0;
          const [ax, ay] = [x + 0.3, floor];
          TOWER.forEach((part, i) => {
            const [kind, px, up, w, h, tone, mark] = part;
            slip += (own[i] - 0.36) * 0.16 * daring;
            if (i < breaks) pen.at(ax, ay, 1, (site) => drawBlock(site, timber, [kind, px + slip, up, w, h, tone, mark], own[i]));
            else {
              const t = i - breaks + 1;
              const [fx, fy] = [ax + 1.1 + slip + 0.46 * t + t * t * 0.16, ay - up - h / 2 + 0.17 * t * t - 0.1];
              pen.at(fx, fy, 1, (site) => drawBlock(site, timber, [kind, -w / 2, -h / 2, w, h, tone, mark], own[i]), 0.12 * t + 0.09 * t * t);
            }
          });
          for (const k of [0, 1, 2]) pen.arc(lerpColor(sky, pale, night ? 0.4 : 0.85), 0.08, ax + 0.4, floor - 2.2, 3.7 + k * 0.4, -0.98 + k * 0.05, -0.62 - k * 0.05);
          peg(3.3, 0, 0, 0.9, true);
          peg(5.9, -0.3, 3, 0.9, true);
        } else {
          const furs: readonly (readonly [string, string, string])[] = [
            [lerpColor(near(look, 14, 0.6), near(look, 42, 0.72), 0.5), near(look, 14, 0.36), pale],
            [lerpColor(ink, pale, 0.12), lerpColor(ink, pale, 0.3), pale],
            [lerpColor(ink, pale, 0.6), lerpColor(ink, pale, 0.3), pale],
            [pale, lerpColor(pale, near(look, 28, 0.5), 0.6), pale],
          ];
          const [coat, mark, belly] = [furs[Math.floor(furRoll * 4)], ...furs].find(([color]) => contrastRatio(color, sky) >= 1.5) ?? furs[1];
          const fur: Fur = { coat, mark, belly: lerpColor(belly, coat, 0.12), inner: near(look, 350, 0.62), eye: near(look, 70, 0.8) };
          const walks = lot.event === 'walk';
          pen.disc(withAlpha(ink, night ? 0.42 : 0.24), x + (walks ? 4 : 3.2), floor - 0.02, walks ? 3.7 : 3, 0.3);
          if (walks) {
            pen.at(x + 3.9, floor - 0.02, 3.75, (cat) => walkingCat(cat, fur), 0, false, 0.018);
            // What stood in the way
            pen.at(x + 7.9, floor - 1.9, 1, (site) => drawBlock(site, timber, ['roof', -0.7, -0.4, 1.4, 0.8, 1], 0.4), 0.5);
            pen.at(x + 6.9, floor, 1, (site) => drawBlock(site, timber, ['box', 0, 0, 1.2, 0.9, 2, 'window'], 0.4));
            pen.at(x + 3.3, floor + 0.42, 1, (site) => drawBlock(site, timber, ['box', 0, 0, 0.8, 0.8, 3, 'star'], 0.7));
            peg(1.7, -0.45, 0, 0.9, true);
            peg(5.4, -0.4, 2, 0.9, true);
          } else {
            pen.at(x + 2.7, floor + 0.02, 3.6, (cat) => sittingCat(cat, fur), 0, false, 0.018);
            pen.at(x + 5.1, floor, 1, (site) => {
              drawBlock(site, timber, ['box', 0, 0, 1.5, 1.1, 1, 'door'], 0.3);
              drawBlock(site, timber, ['cyl', 0.2, 1.1, 1.1, 1, 0], 0.5);
            });
            pen.at(x + 6.2, floor - 2.75, 1, (site) => drawBlock(site, timber, ['box', -0.5, -0.5, 1, 1, 3, 'star'], 0.6), 0.36);
            peg(1.2, -0.45, 1, 0.9, true);
            peg(4.3, -0.4, 3);
          }
        }
        // Walkers on the road and loose blocks
        for (const k of [0, 1]) {
          const px = (0.2 + own[10 + k] * 0.7) * lot.wide;
          if (own[14 + k] < 0.62) peg(px, -1.12 - own[12 + k] * 0.2, 6 + k * 5, 0.92);
        }
        if (own[16] < 0.4) pen.at(x + own[17] * lot.wide, floor + 1.3, 1, (site) => drawBlock(site, timber, own[18] < 0.4 ? ['dome', 0, 0, 0.9, 0.45, 2] : own[18] < 0.7 ? ['box', 0, 0, 0.55, 0.55, 3, 'dots'] : ['ball', 0, 0, 0.6, 0.6, 1, 'stripes'], own[19]));
      }
    }
    ctx.restore();
  },
};
