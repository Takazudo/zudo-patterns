import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bellSize', label: 'Bell Size', min: 0.82, max: 1.12, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bellDesigns', label: 'Bell Designs', min: 4, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'singers', label: 'Singers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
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

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}
/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}
/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

// ── The scene ─────────

/** The endless plane with the colours that most things on it need */
interface Kit extends Scene {
  look: Look;
  tone: Tone;
  cloths: readonly string[];
  white: string;
  line: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  wood: string;
  pink: string;
}

/** Puts the origin in the middle and makes one unit `share` of the short side. The caller restores the context. */
function openKit(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Kit {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const { ink, pale, single, night } = look;
  const tone = toneOf(look);
  return {
    ...openScene(options, ctx, look, unitOf(options, granularity, share, smallest), rim),
    look,
    tone,
    cloths: dyes(look, night ? 0.56 : 0.5),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, near(look, 20, 0.2), 0.2),
    gold: tone(44, 0.74, 0.8),
    red: tone(4, 0.5, 0.4),
    blue: tone(212, 0.44, 0.34),
    green: tone(150, 0.44, 0.5),
    wood: tone(26, 0.44, 0.44),
    pink: tone(350, 0.7, 0.72),
  };
}

// ── Bells. The lid has a radius of one. ─────────

/** Ornament on the lid, a ring around the face */
function lid(pen: Pen, design: number, a: string, b: string) {
  const wedge = (from: number, to: number, r0: number, r1: number, color: string) => pen.form(color, (c) => {
    c.arc(0, 0, r1, from, to);
    c.arc(0, 0, r0, to, from, true);
    c.closePath();
  }, 0);
  const around = (n: number, draw: (angle: number, i: number) => void) => {
    for (let i = 0; i < n; i++) draw((i / n) * TAU - Math.PI / 2, i);
  };
  if (design === 0) pen.poly(a, Array.from({ length: 16 }, (_, i): Dot => polar(i % 2 ? 0.66 : 1, (i / 16) * TAU - Math.PI / 2)), 0);
  else if (design === 1) around(8, (t) => wedge(t, t + TAU / 16, 0, 1, a));
  else if (design === 2) for (const [r, w] of [[0.94, 0.1], [0.74, 0.1]]) pen.arc(a, w, 0, 0, r, 0, TAU);
  else if (design === 3) around(8, (t) => pen.disc(a, ...polar(0.8, t), 0.14));
  else if (design === 4) for (let i = -3; i <= 3; i++) pen.flat(a, i * 0.32 - 0.08, -1, 0.16, 2);
  else if (design === 5) around(12, (t, i) => wedge(t, t + TAU / 12, 0.8, 1, i % 2 ? a : b));
  else if (design === 6) around(6, (t) => pen.disc(a, ...polar(0.74, t), 0.28, 0.2, t));
  else if (design === 7) around(10, (t) => pen.facet(a, polar(1, t - 0.25), polar(1, t + 0.25), polar(0.64, t)));
  else if (design === 8) {
    wedge(-Math.PI / 2, Math.PI / 2, 0, 1, a);
    for (const y of [-0.72, 0.72]) pen.disc(b, 0, y, 0.12);
  } else if (design === 9) around(9, (t) => pen.stroke(a, 0.11, (c) => c.arc(...polar(0.5, t), 0.5, t - 0.2, t + 1.3)));
  else if (design === 10) around(7, (t, i) => {
    pen.poly(i % 2 ? b : a, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 0.075 : 0.17, (k / 10) * TAU - Math.PI / 2, ...polar(0.8, t))), 0);
  });
  else {
    for (let j = -4; j < 4; j++) for (let i = -4; i < 4; i++) if ((i + j) % 2) pen.flat(a, i * 0.25, j * 0.25, 0.25, 0.25);
  }
}

type Voice = 'high' | 'low' | 'round' | 'shut' | 'shout' | 'hum' | 'pair';

function face(pen: Pen, base: string, voice: Voice, cheek: string, way = 0) {
  const { look } = pen;
  const dark = distinct(base, [look.ink, look.pale], 100);
  const tongue = lerpColor(cheek, look.pale, 0.15);
  const x0 = way * 0.07;
  const mouth = (y: number, rx: number, ry: number) => {
    pen.disc(dark, x0, y, rx, ry);
    if (pen.pixel > 24) pen.clip((c) => c.ellipse(x0, y, rx, ry, 0, 0, TAU), () => pen.disc(tongue, x0, y + ry * 0.85, rx * 0.8, ry * 0.55));
  };
  for (const s of [-1, 1]) {
    const x = x0 + s * 0.24;
    pen.disc(lerpColor(cheek, base, 0.25), x0 + s * 0.4, 0.1, 0.1, 0.075);
    if (voice === 'high' || voice === 'shut') pen.arc(dark, 0.06, x, voice === 'high' ? -0.1 : -0.18, 0.09, voice === 'high' ? Math.PI : 0, voice === 'high' ? TAU : Math.PI);
    else if (voice === 'low') pen.line(dark, 0.06, [x - 0.09, -0.13], [x + 0.09, -0.13]);
    else {
      pen.disc(dark, x, -0.14, 0.065, 0.09);
      pen.disc(distinct(dark, [look.pale, look.ink], 90), x - 0.02, -0.17, 0.025);
    }
    if (voice === 'shout') pen.line(dark, 0.055, [x - s * 0.09, -0.3], [x + s * 0.1, -0.4]);
    if (voice === 'high') pen.line(dark, 0.045, [x - s * 0.06, -0.35], [x + s * 0.08, -0.32]);
  }
  if (voice === 'high') mouth(0.25, 0.13, 0.19);
  else if (voice === 'round') mouth(0.22, 0.12, 0.12);
  else if (voice === 'shout') mouth(0.25, 0.23, 0.18);
  else if (voice === 'low') mouth(0.25, 0.22, 0.09);
  else if (voice === 'hum') pen.curve(dark, 0.055, [[x0 - 0.15, 0.2], [x0 - 0.05, 0.16], [x0 + 0.05, 0.22], [x0 + 0.15, 0.17]]);
  else pen.arc(dark, 0.055, x0, 0.08, 0.16, 0.45, Math.PI - 0.45);
}

type Role = 'plain' | 'warning' | 'rusty' | 'cold' | 'solo' | 'double' | 'sleeper';

interface Bell {
  role: Role;
  design: number;
  voice: Voice;
  body: string;
  mark: string;
  second: string;
  plate: string;
  way: number;
}

function drawBell(pen: Pen, kit: Kit, { role, design, voice, body, mark, second, plate, way }: Bell) {
  const { look, white, line, red, gold } = kit;
  const steel = lerpColor(look.pale, look.ink, 0.28);
  // The lever, ready for a thumb
  pen.at(way * 0.82, 0.42, 1, (p) => {
    p.limb(steel, [[0, 0], [way * 0.36, 0.1], [way * 0.58, -0.1]], [0.1, 0.09, 0.08]);
    p.ball(role === 'warning' ? red : second, way * 0.62, -0.16, 0.17, 0.13, way * -0.5);
  });
  pen.ball(steel, 0, 0, 1.06);
  pen.disc(body, 0, 0, 0.97);
  pen.clip((c) => c.arc(0, 0, 0.97, 0, TAU), () => {
    lid(pen, design, mark, second);
    if (role === 'rusty') for (const [x, y, r] of [[-0.8, -0.3, 0.26], [-0.5, 0.76, 0.3], [0.76, 0.5, 0.24], [0.5, -0.82, 0.2], [0.94, -0.2, 0.16]]) pen.disc(kit.tone(20, 0.36, 0.3), x, y, r, r * 0.8);
    // Shine as one flat shape
    pen.form(withAlpha(white, 0.55), (c) => {
      c.arc(0, 0, 0.9, -2.75, -1.95);
      c.arc(0, 0, 0.74, -1.95, -2.75, true);
      c.closePath();
    }, 0);
  });
  pen.ball(plate, 0, 0.02, 0.6, 0.6, 0, 0.05);
  pen.at(0, 0.02, 1, (p) => face(p, plate, voice, red, way));
  if (role === 'rusty') {
    // The bass has a moustache of its own
    for (const s of [-1, 1]) pen.limb(kit.tone(20, 0.32, 0.26), [[0, 0.1], [s * 0.18, 0.09], [s * 0.36, -0.02]], [0.05, 0.075, 0.02], 0.03);
  } else if (role === 'cold') {
    pen.ball(red, 0, 0.0, 0.12, 0.1, 0, 0.04);
    pen.limb(second, [[-0.78, 0.62], [0, 0.98], [0.78, 0.62]], [0.15, 0.18, 0.15], 0.06);
    for (const x of [-0.36, 0, 0.36]) pen.line(white, 0.07, [x - 0.04, 0.86 - Math.abs(x) * 0.36], [x + 0.04, 1.06 - Math.abs(x) * 0.36]);
    pen.limb(second, [[0.5, 0.84], [0.66, 1.2], [0.56, 1.5]], [0.13, 0.15, 0.17], 0.06);
    // Thermometer
    pen.line(line, 0.13, [0.14, 0.26], [0.56, 0.4]);
    pen.line(white, 0.075, [0.14, 0.26], [0.56, 0.4]);
    pen.disc(red, 0.58, 0.41, 0.075);
    // A bag of ice
    pen.blob(lerpColor(kit.tone(200, 0.7, 0.66), white, 0.2), [[-0.4, -0.86], [-0.3, -1.16], [0, -1.26], [0.3, -1.16], [0.42, -0.86], [0, -0.76]], 0.05);
    pen.box(red, -0.11, -1.42, 0.22, 0.2, 0.05, 0.045);
  } else if (role === 'solo') {
    for (const s of [-1, 1]) pen.poly(red, [[0, 0.78], [s * 0.36, 0.6], [s * 0.36, 0.98]], 0.045);
    pen.ball(gold, 0, 0.79, 0.09, 0.09, 0, 0.04);
  } else if (role === 'sleeper') {
    pen.blob(second, [[-0.62, -0.66], [-0.3, -1.16], [0.3, -1.36], [0.96, -1.1], [1.06, -0.7], [0.74, -0.9], [0.56, -0.7], [0, -0.86]], 0.05);
    pen.ball(white, 1.08, -0.6, 0.13, 0.13, 0, 0.045);
  }
}

/** Sound as a few thick arcs, or as spikes when it is a warning */
function sound(pen: Pen, color: string, spiky: boolean, side: number, strength: number) {
  for (let k = 0; k < 2 + Math.round(strength); k++) {
    const r = 1.26 + k * 0.2;
    const mid = side > 0 ? -0.72 : Math.PI + 0.72;
    if (spiky) pen.line(color, 0.09, ...Array.from({ length: 7 }, (_, i): Dot => polar(r + (i % 2 ? 0.1 : -0.06), mid + (i - 3) * 0.12)));
    else pen.arc(color, 0.09, 0, 0, r, mid - 0.34, mid + 0.34);
  }
}

/** The thumb that conducts: a whole hand, two units high, that holds its stick in the fingers */
function thumb(pen: Pen, kit: Kit, skin: string, coat: string) {
  const { look, white, red, line, gold } = kit;
  const crease = lerpColor(skin, look.ink, 0.42);
  pen.line(line, 0.12, [0.3, 0.2], [1.36, -1.02]);
  pen.line(white, 0.07, [0.3, 0.2], [1.36, -1.02]);
  // Sleeve and cuff
  pen.box(coat, -0.52, 0.66, 1.04, 0.5, 0.08);
  pen.box(white, -0.58, 0.54, 1.16, 0.26, 0.08);
  pen.ball(gold, 0.36, 0.67, 0.07, 0.07, 0, 0.035);
  pen.form(skin, (c) => {
    c.moveTo(-0.56, 0.58);
    c.bezierCurveTo(-0.98, 0.3, -0.86, -0.14, -0.64, -0.42);
    c.bezierCurveTo(-0.7, -0.72, -0.72, -0.9, -0.62, -1.06);
    c.bezierCurveTo(-0.44, -1.34, 0.12, -1.34, 0.22, -0.98);
    c.bezierCurveTo(0.28, -0.76, 0.2, -0.5, 0.24, -0.34);
    c.bezierCurveTo(0.7, -0.36, 0.72, 0.4, 0.52, 0.58);
    c.closePath();
  });
  pen.form(lerpColor(skin, white, 0.6), (c) => c.roundRect(-0.42, -1.2, 0.42, 0.34, [0.2, 0.2, 0.12, 0.12]), 0.035);
  pen.at(-0.22, -0.5, 0.86, (p) => face(p, skin, 'high', red));
  // Three curled fingers around the stick
  for (const [i, y] of [-0.2, 0.06, 0.32].entries()) pen.box(skin, -0.1 + i * 0.03, y, 0.78 - i * 0.06, 0.25, 0.12, 0.04);
  for (const y of [-0.08, 0.18, 0.44]) pen.line(crease, 0.035, [0.4, y - 0.05], [0.4, y + 0.05]);
  for (const s of [-1, 1]) pen.poly(red, [[-0.3, 0.42], [-0.3 + s * 0.26, 0.28], [-0.3 + s * 0.26, 0.58]], 0.035);
}

function sheetMusic(pen: Pen, kit: Kit) {
  const { white, line, wood } = kit;
  pen.line(line, 0.13, [0, 0], [0, 0.86]);
  pen.line(wood, 0.08, [0, 0], [0, 0.86]);
  pen.box(white, -0.42, -0.42, 0.84, 0.6, 0.04, 0.05);
  for (const y of [-0.28, -0.14, 0, 0.08]) pen.line(lerpColor(white, line, 0.35), 0.025, [-0.36, y], [0.36, y]);
  for (const [x, y] of [[-0.24, -0.16], [0, -0.02], [0.22, -0.2]]) {
    pen.disc(line, x, y, 0.075, 0.055, -0.4);
    pen.line(line, 0.035, [x + 0.065, y - 0.02], [x + 0.065, y - 0.2]);
  }
}

const VOICES: readonly Voice[] = ['round', 'high', 'round', 'low', 'high', 'round', 'shut'];
const ROLES: readonly Role[] = ['warning', 'plain', 'rusty', 'double', 'cold', 'plain', 'solo', 'sleeper', 'plain'];
const [WIDE, HIGH] = [2.62, 2.75];

// scheme-mode: semantic — bg tints the hall, foregrounds paint the lids
export const bicycleBellChoir: PatternGenerator = {
  name: 'bicycle-bell-choir',
  displayName: 'Bicycle Bell Choir',
  description:
    'The bells of all bicycles meet to rehearse: one knows nothing but warnings, a rusty one sings bass, the largest has a cold and a bag of ice, one has nodded off, and a thumb in a tail coat conducts.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const kit = openKit(ctx, options, getParam(options, paramDefs, 'granularity'), 0.112, 26, 0.045);
    const bellSize = getParam(options, paramDefs, 'bellSize');
    const designs = getParam(options, paramDefs, 'bellDesigns');
    const singers = getParam(options, paramDefs, 'singers');
    const { pen, hx, hy, see, look, tone, cloths, white, line, gold, red } = kit;
    const { ink, pale, night, single, bg } = look;
    const [slideX, slideY, sway, first, hue] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 12);
    const parts = deckOf(rand, ROLES.length);

    const wall = night ? lerpColor(bg, tone(225, 0.3, 0.12), 0.45) : lerpColor(bg, tone(195, 0.8, 0.94), 0.4);
    const stripe = night ? lerpColor(wall, pale, 0.07) : lerpColor(wall, tone(195, 0.7, 0.7), 0.24);
    const bar = lerpColor(pale, ink, night ? 0.36 : 0.22);
    const cream = lerpColor(white, tone(44, 0.8, 0.9), 0.2);
    const air = night ? tone(46, 0.78, 0.8) : tone(20, 0.52, 0.44);
    pen.flat(wall, -hx, -hy, hx * 2, hy * 2);
    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * HIGH;
    // Each row hangs on one long curved handlebar
    const rows = span(-hy, hy, HIGH, offY, 1);
    const curve = (x: number, j: number) => 0.34 * Math.sin((x - offX) * (Math.PI / WIDE) + sway * TAU + j * 1.9);
    for (const j of rows) {
      // Large quiet rings on the wall
      for (const i of span(-hx, hx, WIDE * 2, offX, 1)) {
        const x = offX + (i + (wrap(j, 2) ? 0.5 : 0)) * WIDE * 2;
        for (const r of [2.3, 1.6, 0.9]) pen.arc(stripe, 0.28, x, offY + (j + 0.5) * HIGH, r, 0, TAU);
      }
    }
    for (const j of rows) {
      const y = offY + j * HIGH;
      const shift = offX + wrap(j, 2) * WIDE * 0.5;
      const at = (x: number): Dot => [x, y + 0.98 + curve(x, j)];
      const steps = Math.ceil((hx * 2 + 2) / 0.4);
      const tube: Dot[] = Array.from({ length: steps + 1 }, (_, i) => at(-hx - 1 + i * 0.4));
      pen.curve(deep(look, bar, 0.72), 0.36, tube);
      pen.curve(bar, 0.27, tube);
      pen.curve(light(look, bar, 0.6), 0.07, tube.map(([x, py]): Dot => [x, py - 0.055]));
      const cols = span(-hx, hx, WIDE, shift, 1);
      for (const i of cols) {
        // Rubber grips between the bells
        const x = shift + (i + 0.5) * WIDE;
        const grip = cloths[wrap(i + j * 2, cloths.length)];
        const piece = Array.from({ length: 5 }, (_, k) => at(x - 0.42 + k * 0.21));
        pen.curve(deep(look, grip, 0.72), 0.52, piece);
        pen.curve(grip, 0.42, piece);
        for (const k of [1, 2, 3]) pen.line(deep(look, grip, 0.4), 0.06, [piece[k][0], piece[k][1] - 0.17], [piece[k][0], piece[k][1] + 0.17]);
      }
      for (const i of cols) {
        const x = shift + i * WIDE;
        const [, by] = at(x);
        if (!see(x, by - 1, 2)) continue;
        const own = rolls(place(i, j), 8);
        const serial = i + j * 4 + Math.floor(first * 60);
        const body = cloths[wrap(serial + Math.floor(hue * 9), cloths.length)];
        if (wrap(i * 2 + j * 5 + Math.floor(first * 11), 11) === 0) {
          // The conductor stands on the bar
          pen.at(x, by - 1.02, 0.98 * bellSize, (p) => {
            p.at(-1.12, 0.14, 0.7, (q) => sheetMusic(q, kit), -0.1);
            thumb(p, kit, pick(look.skins.length > 3 ? [look.skins[0], look.skins[1], look.skins[3]] : [lerpColor(ink, pale, 0.8)], own[2]), tone(220, 0.24, 0.24));
          });
          continue;
        }
        const role = ROLES[dealt(parts, serial)];
        const design = deck[wrap(serial, Math.round(designs))];
        const bold = distinct(body, [cream, ...turned(cloths, own[3] * 7), pale, ink], 120);
        const second = distinct(body, [gold, red, ...turned(cloths, own[4] * 7), pale, ink], 90);
        const sings = own[0] < singers && role !== 'sleeper';
        const voice: Voice = role === 'warning' ? 'shout' : role === 'rusty' ? 'low' : role === 'cold' ? 'hum' : role === 'sleeper' ? 'shut' : sings ? VOICES[wrap(serial, VOICES.length)] : own[5] < 0.5 ? 'hum' : 'shut';
        const tint = role === 'rusty' ? lerpColor(body, tone(22, 0.42, 0.4), 0.5) : role === 'warning' && !single ? red : body;
        const bell: Bell = { role, design: role === 'warning' ? 7 : design, voice, body: tint, mark: role === 'warning' ? cream : bold, second, plate: role === 'cold' ? lerpColor(cream, tone(140, 0.7, 0.7), 0.3) : lerpColor(cream, body, 0.1), way: own[1] < 0.5 ? -1 : 1 };
        const size = (role === 'cold' ? 1.08 : role === 'double' ? 0.72 : 0.92 + own[6] * 0.1) * bellSize;
        const cy = by - size * 0.96;
        // The clamp
        pen.box(deep(look, bar, 0.3), x - 0.26, by - 0.26, 0.52, 0.46, 0.1);
        if (sings && voice !== 'hum' && voice !== 'shut') for (const s of [-1, 1]) if (role !== 'double' || s !== bell.way) pen.at(x, cy, size, (p) => sound(p, role === 'warning' ? red : air, role === 'warning', s, own[7]));
        if (role === 'double') {
          // A child sings along on the shoulder of the next one
          const child = distinct(tint, [...turned(cloths, own[5] * 7), pale], 90);
          pen.at(x - bell.way * 0.62, by - 0.56 * bellSize, 0.5 * bellSize, (p) => drawBell(p, kit, { ...bell, role: 'plain', design: wrap(design + 5, 12), body: child, mark: distinct(child, [cream, ink], 110), voice: 'high', way: -bell.way }));
          pen.at(x + bell.way * 0.32, cy - 0.1, size, (p) => drawBell(p, kit, bell));
        } else pen.at(x, cy, size, (p) => drawBell(p, kit, bell), (own[2] - 0.5) * 0.2);
      }
      // Notes that rise between the bells
      for (const i of cols) {
        const own = rolls(place(i, j, 1), 3);
        if (own[0] > singers) continue;
        const [x, py] = [shift + (i + 0.5) * WIDE + (own[1] - 0.5) * 0.24, y - 0.62 - own[2] * 0.34];
        pen.at(x, py, 0.5, (p) => {
          const note = own[1] < 0.5 ? air : line;
          p.line(note, 0.11, [0.2, 0], [0.2, -0.8]);
          p.limb(note, [[0.2, -0.78], [0.46, -0.6], [0.5, -0.34]], [0.06, 0.08, 0.03], 0);
          p.disc(note, 0.02, 0.02, 0.22, 0.16, -0.4);
        }, (own[2] - 0.5) * 0.5);
      }
    }
    ctx.restore();
  },
};
