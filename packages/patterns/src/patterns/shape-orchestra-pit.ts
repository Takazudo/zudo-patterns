import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'volume', label: 'Volume (pause to finale)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
}

/** The colours of one player on one floor */
interface Suit {
  body: string;
  tool: string;
  extra: string;
  face: string;
  eyes: string;
  /** Small marks on the instrument */
  mark: string;
  line: string;
  floor: string;
}

// ── Circles, squares, triangles and lines, nothing else. Players are one unit tall and look to the right. ─────────

type Mouth = 'shut' | 'open' | 'blow' | 'smile';

function headOf(p: Pen, s: Suit, x: number, y: number, mouth: Mouth = 'shut', r = 0.125) {
  p.disc(s.face, x, y, r);
  for (const dx of [0, 0.075]) p.disc(s.eyes, x + dx + r * 0.12, y - r * 0.15, r * 0.14);
  const [mx, my] = [x + r * 0.45, y + r * 0.45];
  if (mouth === 'open') p.disc(s.eyes, mx, my, r * 0.24);
  else if (mouth === 'blow') p.disc(s.eyes, x + r * 0.8, my - r * 0.05, r * 0.14);
  else if (mouth === 'smile') p.arc(s.eyes, r * 0.15, mx, my - r * 0.2, r * 0.3, 0.2, Math.PI - 0.2);
  else p.line(s.eyes, r * 0.15, [mx - r * 0.25, my], [mx + r * 0.25, my]);
}
const legs = (p: Pen, s: Suit, a: number, b: number, from = -0.2) => { for (const x of [a, b]) { p.line(s.line, 0.036, [x, from], [x, -0.02]); p.line(s.line, 0.036, [x, -0.02], [x + 0.07, -0.02]); } };
/** A triangle in a dress or a square in a suit */
const dress = (p: Pen, color: string, x: number, half = 0.24, top = -0.76, foot = -0.16) => p.facet(color, [x, top], [x + half, foot], [x - half, foot]);
const suit = (p: Pen, color: string, x: number, size = 0.34, foot = -0.24) => p.flat(color, x - size / 2, foot - size * 1.25, size, size * 1.25);
const arm = (p: Pen, s: Suit, ...points: Dot[]) => p.line(s.line, 0.04, ...points);
/** Sound: arcs that open to one side */
function sound(p: Pen, s: Suit, x: number, y: number, turn: number, loud: number) {
  const count = Math.round(loud * 3);
  for (let k = 0; k < count; k++) p.arc(k % 2 ? s.extra : s.line, 0.03, x, y, 0.1 + k * 0.085, turn - 0.6, turn + 0.6);
}

type Player = (p: Pen, s: Suit, loud: number) => void;

/** Two circles and a stick, for every bowed instrument */
function strings(p: Pen, s: Suit, x: number, y: number, size: number, turn: number) {
  p.at(x, y, size, (q) => {
    q.line(s.line, 0.07, [0, -0.6], [0, -1.28]);
    q.disc(s.line, 0, -1.32, 0.07);
    q.disc(s.tool, 0, -0.66, 0.24);
    q.disc(s.tool, 0, -0.28, 0.33);
    q.disc(s.floor, 0, -0.5, 0.065);
    q.line(s.mark, 0.02, [-0.03, -0.9], [-0.03, -0.18]);
    q.line(s.mark, 0.02, [0.03, -0.9], [0.03, -0.18]);
    q.flat(s.mark, -0.1, -0.2, 0.2, 0.05);
  }, turn);
}

const doubleBass: Player = (p, s, loud) => {
  legs(p, s, -0.3, -0.16);
  dress(p, s.body, -0.22, 0.24, -0.84, -0.14);
  headOf(p, s, -0.2, -0.92, 'smile');
  strings(p, s, 0.17, -0.02, 0.8, 0.04);
  arm(p, s, [-0.2, -0.72], [0.0, -0.8], [0.2, -0.88]);
  arm(p, s, [-0.22, -0.64], [-0.12, -0.42], [0.0, -0.36]);
  p.line(s.extra, 0.03, [-0.06, -0.34], [0.52, -0.4]);
  sound(p, s, 0.42, -0.2, 0, loud * 0.7);
};
const cello: Player = (p, s, loud) => {
  p.flat(s.extra, -0.38, -0.22, 0.24, 0.22);
  suit(p, s.body, -0.2, 0.3, -0.2);
  headOf(p, s, -0.18, -0.7);
  p.line(s.line, 0.036, [-0.1, -0.24], [0.26, -0.24], [0.28, -0.02]);
  p.line(s.line, 0.024, [0.1, -0.1], [0.06, 0]);
  strings(p, s, 0.12, -0.06, 0.56, -0.12);
  arm(p, s, [-0.16, -0.52], [0.0, -0.36], [0.02, -0.26]);
  p.line(s.extra, 0.026, [-0.12, -0.28], [0.42, -0.2]);
  sound(p, s, 0.36, -0.36, -0.2, loud * 0.8);
};
const violin: Player = (p, s, loud) => {
  legs(p, s, -0.14, 0.0);
  dress(p, s.body, -0.06);
  headOf(p, s, -0.04, -0.85, 'smile');
  strings(p, s, 0.06, -0.64, 0.34, 1.32);
  arm(p, s, [-0.02, -0.62], [0.2, -0.46], [0.42, -0.66]);
  arm(p, s, [-0.1, -0.62], [-0.26, -0.5], [-0.12, -0.38]);
  p.line(s.extra, 0.026, [-0.16, -0.34], [0.34, -0.9]);
  sound(p, s, 0.32, -0.86, -0.7, loud);
};
const flute: Player = (p, s, loud) => {
  legs(p, s, -0.2, -0.06);
  dress(p, s.body, -0.12);
  headOf(p, s, -0.1, -0.85, 'blow');
  p.line(s.tool, 0.055, [-0.06, -0.8], [0.46, -0.72]);
  for (let k = 0; k < 4; k++) p.disc(s.mark, 0.12 + k * 0.09, -0.772 + k * 0.014, 0.015);
  arm(p, s, [-0.1, -0.64], [0.08, -0.52], [0.18, -0.74]);
  arm(p, s, [-0.08, -0.6], [0.2, -0.48], [0.34, -0.72]);
  for (let k = 0; k < Math.round(loud * 5); k++) p.disc(k % 2 ? s.extra : s.line, 0.2 + k * 0.08, -0.92 - (k % 3) * 0.07, 0.024);
};
const clarinet: Player = (p, s, loud) => {
  p.flat(s.extra, -0.32, -0.2, 0.26, 0.2);
  suit(p, s.body, -0.16, 0.32, -0.18);
  headOf(p, s, -0.14, -0.72, 'blow');
  p.line(s.line, 0.036, [-0.04, -0.2], [0.2, -0.2], [0.22, -0.02]);
  p.line(s.tool, 0.06, [-0.02, -0.66], [0.28, -0.3]);
  p.facet(s.tool, [0.24, -0.38], [0.46, -0.24], [0.28, -0.12]);
  for (const t of [0.3, 0.5, 0.7]) p.disc(s.mark, mix(-0.02, 0.28, t), mix(-0.66, -0.3, t), 0.017);
  arm(p, s, [-0.16, -0.5], [-0.02, -0.38], [0.1, -0.5]);
  arm(p, s, [-0.14, -0.44], [0.06, -0.28], [0.2, -0.38]);
  sound(p, s, 0.36, -0.2, -0.6, loud * 0.8);
};
const trumpet: Player = (p, s, loud) => {
  legs(p, s, -0.26, -0.12, -0.26);
  suit(p, s.body, -0.18);
  headOf(p, s, -0.18, -0.82, 'blow');
  p.line(s.tool, 0.05, [-0.08, -0.78], [0.18, -0.88]);
  p.facet(s.tool, [0.08, -0.84], [0.36, -1.1], [0.42, -0.8]);
  for (const k of [0, 1, 2]) p.flat(s.extra, 0.0 + k * 0.065, -0.95 - k * 0.024, 0.036, 0.09);
  arm(p, s, [-0.14, -0.6], [0.06, -0.56], [0.06, -0.82]);
  sound(p, s, 0.38, -0.94, -0.36, loud);
};
const trombone: Player = (p, s, loud) => {
  legs(p, s, -0.28, -0.14, -0.26);
  suit(p, s.body, -0.2);
  p.facet(s.tool, [-0.12, -0.78], [-0.42, -0.9], [-0.42, -0.62]);
  headOf(p, s, -0.18, -0.82, 'blow');
  p.line(s.tool, 0.036, [-0.08, -0.78], [0.44, -0.7]);
  p.line(s.tool, 0.036, [-0.06, -0.68], [0.43, -0.6]);
  p.line(s.tool, 0.036, [0.44, -0.7], [0.43, -0.6]);
  arm(p, s, [-0.16, -0.54], [0.08, -0.44], [0.26, -0.64]);
  sound(p, s, 0.42, -0.86, -0.9, loud * 0.7);
};
const tuba: Player = (p, s, loud) => {
  p.flat(s.extra, -0.4, -0.2, 0.28, 0.2);
  suit(p, s.body, -0.24, 0.34, -0.18);
  headOf(p, s, -0.22, -0.74, 'blow');
  p.line(s.line, 0.036, [-0.12, -0.2], [0.2, -0.2], [0.22, -0.02]);
  p.facet(s.tool, [0.12, -0.3], [-0.1, -1.04], [0.42, -1.04]);
  p.disc(s.tool, 0.12, -0.38, 0.2);
  p.disc(s.floor, 0.12, -0.38, 0.09);
  p.line(s.tool, 0.04, [-0.1, -0.7], [0.06, -0.62]);
  arm(p, s, [-0.2, -0.48], [-0.02, -0.34], [0.1, -0.52]);
  sound(p, s, 0.16, -1.04, -Math.PI / 2, loud * 0.75);
};
const horn: Player = (p, s, loud) => {
  p.flat(s.extra, -0.32, -0.2, 0.26, 0.2);
  dress(p, s.body, -0.18, 0.24, -0.72, -0.16);
  headOf(p, s, -0.16, -0.78, 'blow');
  p.line(s.line, 0.036, [-0.04, -0.18], [0.16, -0.18], [0.18, -0.02]);
  p.facet(s.tool, [0.12, -0.54], [0.5, -0.36], [0.3, -0.08]);
  p.arc(s.tool, 0.05, 0.12, -0.54, 0.17, 0, TAU);
  p.arc(s.tool, 0.036, 0.12, -0.54, 0.09, 0, TAU);
  p.line(s.tool, 0.036, [-0.06, -0.74], [0.08, -0.7]);
  arm(p, s, [-0.16, -0.54], [-0.06, -0.38], [0.08, -0.42]);
  sound(p, s, 0.4, -0.22, 0.3, loud * 0.5);
};
const drummer: Player = (p, s, loud) => {
  p.line(s.line, 0.026, [-0.42, 0], [-0.42, -0.66]);
  p.line(s.line, 0.026, [0.42, 0], [0.42, -0.62]);
  p.flat(s.body, -0.2, -0.76, 0.4, 0.4);
  headOf(p, s, 0, -0.88, 'open');
  // Four arms are just enough
  const up = 0.1 + loud * 0.12;
  arm(p, s, [-0.18, -0.68], [-0.34, -0.76], [-0.3, -0.82 - up]);
  arm(p, s, [0.18, -0.68], [0.34, -0.76], [0.3, -0.82 - up]);
  arm(p, s, [-0.18, -0.52], [-0.3, -0.48], [-0.22, -0.4]);
  arm(p, s, [0.18, -0.52], [0.3, -0.48], [0.22, -0.4]);
  p.line(s.extra, 0.026, [-0.3, -0.82 - up], [-0.44, -0.94]);
  p.line(s.extra, 0.026, [0.3, -0.82 - up], [0.44, -0.94]);
  p.disc(s.tool, 0, -0.24, 0.24);
  p.disc(s.line, 0, -0.24, 0.17);
  p.facet(s.body, [0, -0.35], [0.09, -0.18], [-0.09, -0.18]);
  for (const side of [-1, 1]) {
    p.flat(s.extra, side * 0.34 - 0.1, -0.36, 0.2, 0.16);
    p.line(s.tool, 0.045, [side * 0.42 - 0.13, -0.66 + side * 0.03], [side * 0.42 + 0.1, -0.64 - side * 0.03]);
  }
};
const triangle: Player = (p, s, loud) => {
  p.at(-0.08, 0, 0.58, (q) => {
    legs(q, s, -0.1, 0.04);
    dress(q, s.body, -0.02, 0.26, -0.72, -0.16);
    headOf(q, s, -0.02, -0.82, 'smile', 0.15);
    arm(q, s, [0.04, -0.52], [0.24, -0.6], [0.38, -0.94]);
    arm(q, s, [0.04, -0.44], [0.2, -0.32], [0.36, -0.42]);
    q.line(s.extra, 0.03, [0.32, -0.42], [0.5, -0.5]);
  });
  p.line(s.line, 0.012, [0.14, -0.55], [0.18, -0.48]);
  p.line(s.tool, 0.034, [0.18, -0.47], [0.3, -0.27], [0.08, -0.27], [0.18, -0.47]);
  sound(p, s, 0.18, -0.36, -0.5, 0.35 + loud * 0.65);
};
const harp: Player = (p, s) => {
  p.flat(s.extra, -0.42, -0.24, 0.24, 0.24);
  dress(p, s.body, -0.28, 0.2, -0.76, -0.14);
  headOf(p, s, -0.26, -0.82);
  for (let k = 0; k < 6; k++) { const x = 0.0 + k * 0.07; p.line(s.line, 0.014, [x, -0.08 - k * 0.012], [x, -0.84 + k * 0.09 - (k > 3 ? 0.02 : 0)]); }
  p.line(s.tool, 0.06, [-0.1, -0.06], [-0.08, -0.98], [0.44, -0.24], [-0.1, -0.06]);
  p.disc(s.tool, -0.08, -0.98, 0.065);
  arm(p, s, [-0.24, -0.58], [-0.1, -0.44], [0.06, -0.5]);
  arm(p, s, [-0.24, -0.5], [-0.06, -0.3], [0.13, -0.38]);
};
const piano: Player = (p, s, loud) => {
  p.flat(s.extra, -0.46, -0.24, 0.2, 0.05);
  p.line(s.line, 0.03, [-0.36, -0.2], [-0.36, 0]);
  dress(p, s.body, -0.34, 0.16, -0.72, -0.24);
  headOf(p, s, -0.32, -0.8, 'smile', 0.115);
  p.facet(s.tool, [0.02, -0.5], [0.46, -0.98], [0.46, -0.5]);
  p.line(s.line, 0.02, [0.32, -0.5], [0.24, -0.72]);
  p.flat(s.tool, -0.1, -0.5, 0.58, 0.2);
  for (let k = 0; k < 4; k++) p.flat(k % 2 ? s.eyes : s.line, -0.2 + k * 0.05, -0.45, 0.05, 0.05);
  for (const x of [-0.04, 0.4]) p.line(s.line, 0.036, [x, -0.3], [x, 0]);
  arm(p, s, [-0.3, -0.54], [-0.24, -0.42], [-0.12, -0.48]);
  for (let k = 0; k < Math.round(loud * 4); k++) p.disc(k % 2 ? s.extra : s.line, 0.02 + k * 0.08, -0.72 - k * 0.09, 0.026);
};
const timpani: Player = (p, s, loud) => {
  suit(p, s.body, 0, 0.32, -0.3);
  headOf(p, s, 0, -0.82, 'open');
  const up = 0.1 + loud * 0.16;
  for (const side of [-1, 1]) {
    arm(p, s, [side * 0.12, -0.62], [side * 0.3, -0.6], [side * 0.22, -0.62 - up]);
    p.line(s.extra, 0.024, [side * 0.22, -0.62 - up], [side * 0.4, -0.72 - up]);
    p.disc(s.extra, side * 0.41, -0.725 - up, 0.04);
    p.form(s.tool, (k) => { k.arc(side * 0.235, -0.36, 0.22, 0, Math.PI); k.closePath(); }, 0);
    p.line(s.line, 0.036, [side * 0.235 - 0.21, -0.37], [side * 0.235 + 0.21, -0.37]);
    for (const dx of [-0.1, 0.1]) p.line(s.line, 0.028, [side * 0.235 + dx, -0.17], [side * 0.235 + dx * 1.5, 0]);
  }
};
const cymbals: Player = (p, s, loud) => {
  legs(p, s, -0.1, 0.06, -0.26);
  suit(p, s.body, 0, 0.32);
  headOf(p, s, 0, -0.84, 'open');
  for (const side of [-1, 1]) {
    arm(p, s, [side * 0.14, -0.6], [side * 0.26, -0.44], [side * 0.29, -0.6]);
    p.disc(s.tool, side * 0.3, -0.62, 0.17);
    p.disc(s.line, side * 0.3, -0.62, 0.05);
    for (let k = 0; k < Math.round(loud * 5); k++) { const a = (side > 0 ? 0 : Math.PI) + (k - Math.round(loud * 5) / 2 + 0.5) * 0.4; p.line(s.extra, 0.024, polar(0.21, a, side * 0.3, -0.62), polar(0.28, a, side * 0.3, -0.62)); }
  }
};
const xylophone: Player = (p, s, loud) => {
  dress(p, s.body, 0, 0.22, -0.78, -0.3);
  headOf(p, s, 0, -0.86, 'smile');
  for (let k = 0; k < 6; k++) p.flat([s.tool, s.extra][k % 2], -0.42 + k * 0.144, -0.42 + k * 0.016, 0.11, 0.24 - k * 0.032);
  p.line(s.line, 0.03, [-0.44, -0.3], [0.44, -0.3]);
  for (const x of [-0.32, 0.32]) p.line(s.line, 0.03, [x - 0.08, 0], [x + 0.08, -0.28]);
  for (const x of [-0.32, 0.32]) p.line(s.line, 0.03, [x + 0.08, 0], [x - 0.08, -0.28]);
  for (const side of [-1, 1]) { arm(p, s, [side * 0.06, -0.62], [side * 0.22, -0.56]); p.line(s.line, 0.022, [side * 0.22, -0.56], [side * 0.34, -0.5 - (side > 0 ? loud * 0.2 : 0)]); p.disc(s.line, side * 0.34, -0.5 - (side > 0 ? loud * 0.2 : 0), 0.036); }
};
const accordion: Player = (p, s, loud) => {
  p.flat(s.extra, -0.16, -0.22, 0.32, 0.22);
  dress(p, s.body, 0, 0.24, -0.76, -0.18);
  headOf(p, s, 0, -0.84, 'smile');
  p.line(s.line, 0.036, [0.06, -0.18], [0.22, -0.18], [0.24, -0.02]);
  const wide = 0.2 + loud * 0.1;
  for (const side of [-1, 1]) p.flat(s.tool, side * wide - 0.05 + side * 0.05, -0.62, 0.1, 0.32);
  const folds = 6;
  for (let k = 0; k < folds; k++) { const [a, b] = [mix(-wide, wide, k / folds), mix(-wide, wide, (k + 1) / folds)]; p.facet(k % 2 ? s.line : s.extra, [a, -0.6], [b, -0.6], [(a + b) / 2, -0.32]); p.facet(k % 2 ? s.extra : s.line, [a, -0.32], [b, -0.32], [(a + b) / 2, -0.6]); }
};
const gong: Player = (p, s, loud) => {
  p.line(s.line, 0.045, [-0.14, 0], [-0.14, -0.94], [0.46, -0.94], [0.46, 0]);
  p.disc(s.tool, 0.16, -0.5, 0.26);
  p.disc(s.extra, 0.16, -0.5, 0.15);
  p.disc(s.tool, 0.16, -0.5, 0.06);
  legs(p, s, -0.38, -0.28, -0.24);
  suit(p, s.body, -0.32, 0.24, -0.2);
  headOf(p, s, -0.32, -0.62, 'open', 0.11);
  arm(p, s, [-0.24, -0.44], [-0.14, -0.4], [-0.1, -0.52]);
  p.line(s.extra, 0.03, [-0.1, -0.52], [0.0, -0.62]);
  p.disc(s.line, 0.02, -0.64, 0.055);
  if (loud > 0.45) p.arc(s.line, 0.02, 0.16, -0.5, 0.31, -1.2, 1.2);
};
const singer: Player = (p, s, loud) => {
  p.facet(s.body, [0, -0.8], [0.34, 0], [-0.34, 0]);
  p.facet(s.extra, [0, -0.8], [0.115, -0.53], [-0.115, -0.53]);
  headOf(p, s, 0, -0.88, 'open', 0.14);
  arm(p, s, [-0.08, -0.62], [-0.26, -0.5], [-0.02, -0.42]);
  arm(p, s, [0.08, -0.62], [0.28, -0.6], [0.36, -0.78]);
  sound(p, s, 0.14, -0.9, -0.35, loud);
};

const NEAR: readonly Player[] = [violin, cello, flute, violin, triangle, cello, harp];
const MIDDLE: readonly Player[] = [clarinet, horn, doubleBass, singer, accordion, piano, violin, flute, harp, doubleBass, clarinet];
const FAR: readonly Player[] = [trumpet, drummer, tuba, timpani, trombone, gong, xylophone, cymbals, trumpet, doubleBass, tuba];

/** Everybody follows the smallest line in the room */
function conductor(p: Pen, s: Suit) {
  p.flat(s.extra, -0.3, 0, 0.6, 0.12);
  p.flat(s.tool, -0.38, 0.12, 0.76, 0.12);
  p.line(s.line, 0.05, [-0.08, -0.28], [-0.1, 0]);
  p.line(s.line, 0.05, [0.08, -0.28], [0.1, 0]);
  p.facet(s.body, [-0.2, -0.88], [0.2, -0.88], [0, -0.32]);
  p.facet(s.body, [-0.04, -0.62], [-0.02, -0.3], [-0.24, -0.1]);
  p.facet(s.body, [0.04, -0.62], [0.02, -0.3], [0.24, -0.1]);
  p.facet(s.extra, [-0.07, -0.88], [0.07, -0.88], [0, -0.7]);
  p.line(s.line, 0.05, [-0.18, -0.84], [-0.4, -0.72], [-0.46, -1.02]);
  p.line(s.line, 0.05, [0.18, -0.84], [0.38, -0.94], [0.42, -1.18]);
  p.line(s.tool, 0.026, [0.42, -1.18], [0.74, -1.42]);
  for (let k = 0; k < 7; k++) p.line(s.line, 0.03, [0, -1.06], polar(0.24, -Math.PI / 2 + (k - 3) * 0.36, 0, -1.06));
  p.disc(s.face, 0, -1.04, 0.155);
  for (const dx of [-0.05, 0.05]) p.line(s.eyes, 0.022, [dx - 0.025, -1.07], [dx + 0.025, -1.07]);
  p.facet(s.extra, [0, -1.07], [0.03, -0.99], [-0.03, -0.99]);
  p.line(s.eyes, 0.022, [-0.03, -0.955], [0.03, -0.955]);
}

export const shapeOrchestraPit: PatternGenerator = {
  name: 'shape-orchestra-pit',
  displayName: 'Shape Orchestra Pit',
  description:
    'An orchestra built only from circles, squares, triangles and lines: a double bass is two circles and a stick, the brass are cones, the drummer is a square with four arms, and the smallest triangle plays the triangle. Rows curve around the conductor.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const players = getParam(options, paramDefs, 'players');
    const volume = getParam(options, paramDefs, 'volume');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.215, 60) * getParam(options, paramDefs, 'shapeSize');
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const seatAt = forkPlaces(rand);
    const pitAt = forkPlaces(rand);

    const wall = single ? bg : night ? lerpColor(ink, near(look, 214, 0.14), 0.4) : lerpColor(pale, near(look, 46, 0.9), 0.12);
    const floors = single
      ? (night ? [0.95, 0.2] : [0.02, 0.3]).map((level) => lerpColor(ink, pale, level))
      : night ? [near(look, 214, 0.3), near(look, 6, 0.32), near(look, 160, 0.3)] : [lerpColor(near(look, 214, 0.22), ink, 0.35), near(look, 6, 0.5), near(look, 160, 0.27), near(look, 46, 0.78)];
    const paints = single ? [0, 1, 0.45, 0.8, 0.25].map((level) => lerpColor(ink, pale, level)) : [near(look, 6, 0.5), near(look, 46, 0.8), near(look, 214, 0.38), pale, near(look, 350, 0.74), near(look, 160, 0.4), ink, near(look, 24, 0.64)];
    const wardrobe = (floor: string): readonly Suit[] => {
      const line = contrastingColor(floor, [pale, ink]);
      const seen = paints.filter((color) => distinct(floor, [color], single ? 60 : 95) === color && contrastRatio(color, floor) > 1.45);
      const usable = seen.length > 2 ? seen : [line, lerpColor(line, floor, 0.35), lerpColor(line, floor, 0.55)];
      return Array.from({ length: 8 }, (_, k): Suit => {
        const body = usable[k % usable.length];
        const tool = distinct(body, [1, 2, 3, 4, 5].map((i) => usable[(k + i + (k % 2)) % usable.length]), 120);
        const face = distinct(body, [usable[(k + 3) % usable.length], line, usable[(k + 2) % usable.length]], 90);
        return { body, tool, extra: distinct(tool, [usable[(k + 4) % usable.length], line], 80), face, eyes: contrastingColor(face, [pale, ink]), mark: contrastingColor(tool, [pale, ink]), line, floor };
      });
    };
    const suits = floors.map(wardrobe);
    const outside = wardrobe(wall);

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0);

    const ROWS = [1.22, 2.18, 3.14] as const;
    const PIT = 4.14;
    const STEP = 9.1;
    const ROW = 4.72;
    const visible = (x: number, y: number, reach: number) => Math.abs(x) < halfX + reach && Math.abs(y) < halfY + reach;
    const eachPit = (draw: (x: number, y: number, row: number, k: number) => void) => {
      for (let row = Math.floor(-halfY / ROW) - 2; row <= Math.ceil(halfY / ROW) + 1; row++) for (let k = Math.floor(-halfX / STEP) - 1; k <= Math.ceil(halfX / STEP) + 1; k++) {
        const [x, y] = [(k + (wrap(row, 2) ? 0.5 : 0) + (slideX - 0.5) * 0.24) * STEP, row * ROW + 1.62 + (slideY - 0.5) * 0.7];
        if (visible(x, y - 1, PIT + 2.2)) draw(x, y, row, k);
      }
    };
    const kindOf = (row: number, k: number) => wrap(row + k * 2 + Math.floor(first * 4), floors.length);

    // Sound leaves the pit as arcs of dots
    eachPit((x, y, row, k) => {
      const floor = floors[kindOf(row, k)];
      const rings = Math.round(volume * 3);
      for (let ring = 0; ring < rings; ring++) {
        const r = PIT + 0.17 + ring * 0.17;
        const count = Math.round((r * Math.PI) / 0.19);
        ctx.fillStyle = ring % 2 ? distinct(wall, [paints[(kindOf(row, k) + 1) % paints.length], floor], 80) : floor;
        ctx.beginPath();
        for (let i = 0; i <= count; i++) {
          const a = Math.PI + (i / count) * Math.PI;
          const size = 0.052 * (0.35 + 0.65 * Math.abs(Math.sin(i * 0.21 + row + k * 3 + ring * 0.7))) * (1 - ring * 0.18);
          const [dx, dy] = polar(r, a, x, y);
          ctx.moveTo(dx + size, dy);
          ctx.arc(dx, dy, size, 0, TAU);
        }
        ctx.fill();
      }
    });
    eachPit((x, y, row, k) => {
      const kind = kindOf(row, k);
      const floor = floors[kind];
      const own = suits[kind];
      const step = lerpColor(floor, own[0].line, 0.12);
      for (const [i, r] of [PIT, ROWS[2] - 0.1, ROWS[1] - 0.1, ROWS[0] - 0.1].entries()) pen.form(i === 3 ? wall : i % 2 ? step : floor, (g) => { g.arc(x, y, r, Math.PI, TAU); g.closePath(); }, 0);
      const pit = rolls(pitAt(row, k), 3);
      ROWS.forEach((r, line) => {
        const seats = [4, 7, 10][line];
        const cast = [NEAR, MIDDLE, FAR][line];
        for (let i = 0; i < seats; i++) {
          const a = ((i + 0.5) / seats - 0.5) * Math.PI * 0.985;
          const [sx, sy] = [x + Math.sin(a) * r, y - Math.cos(a) * r];
          const seat = rolls(seatAt(row * 8 + line, k * 32 + i), 2);
          if (!visible(sx, sy - 0.5, 0.9)) continue;
          const dressed = { ...own[wrap(i * 3 + line + Math.floor(pit[1] * 8), 8)], floor: line === 1 ? step : floor };
          pen.at(sx, sy, 0.86, (p) => {
            if (seat[0] < players) cast[wrap(i + Math.floor(pit[0] * 11) + line, cast.length)](p, dressed, Math.max(0, Math.min(1, volume + (seat[1] - 0.5) * 0.4)));
            else { // Gone home with a cold
              p.flat(dressed.extra, -0.16, -0.24, 0.3, 0.05);
              p.line(dressed.extra, 0.05, [-0.16, -0.24], [-0.16, -0.56]);
              for (const lx of [-0.13, 0.11]) p.line(dressed.line, 0.03, [lx, -0.2], [lx, 0]);
            }
          }, 0, a > 0);
        }
      });
      // In front of everybody
      const lead = outside[wrap(kind * 3 + 1, 8)];
      pen.at(x, y + 0.02, 0.86, (p) => conductor(p, { ...lead, body: lead.line }));
      // Between the pits, one soloist and a lot of room
      const solo = outside[wrap(kind * 3 + row + 2, 8)];
      pen.at(x, y + 1.98, 1.5, (p) => [doubleBass, triangle, piano, singer, harp, drummer][wrap(row + k * 2 + Math.floor(pit[2] * 6), 6)](p, solo, volume), 0, pit[1] < 0.5);
    });
    ctx.restore();
  },
};
