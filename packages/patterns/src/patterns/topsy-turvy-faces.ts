import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'faceSize', label: 'Face Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'moodSwing', label: 'Mood Swing', min: 0.15, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── Things that are a hat or hair above a face, and a beard or a collar below one ─────────

interface Paint {
  main: string;
  trim: string;
  third: string;
  hair: string;
}
/** Drawn above a face whose middle is at the origin and whose width is about 1.5 */
type Half = (pen: Pen, paint: Paint) => void;

/** A curved band over the forehead: `y0` in the middle of its lower edge, `y1` of its upper edge */
const band = (c: Ctx, wide: number, y0: number, y1: number, bend = 0.14) => {
  c.moveTo(-wide, y0 + bend);
  c.quadraticCurveTo(0, y0 - bend, wide, y0 + bend);
  c.lineTo(wide * 0.98, y1 + bend);
  c.quadraticCurveTo(0, y1 - bend, -wide * 0.98, y1 + bend);
  c.closePath();
};

const HALVES = {
  /** A crown, or a collar with points and bells */
  crown(pen, { main, trim, third }) {
    pen.form(main, (c) => {
      c.moveTo(-0.72, -0.4);
      c.lineTo(-0.92, -1.08);
      c.lineTo(-0.5, -0.82);
      c.lineTo(-0.3, -1.26);
      c.lineTo(0, -0.88);
      c.lineTo(0.3, -1.26);
      c.lineTo(0.5, -0.82);
      c.lineTo(0.92, -1.08);
      c.lineTo(0.72, -0.4);
      c.quadraticCurveTo(0, -0.7, -0.72, -0.4);
    });
    for (const [x, y] of [[-0.92, -1.1], [-0.3, -1.28], [0.3, -1.28], [0.92, -1.1]] as const) pen.ball(trim, x, y, 0.085);
    pen.form(trim, (c) => band(c, 0.75, -0.55, -0.72));
    for (const [x, y] of [[-0.5, -0.56], [0, -0.64], [0.5, -0.56]] as const) pen.ball(third, x, y, 0.075, 0.075, 0, 0.02);
    for (const x of [-0.3, 0.3]) pen.ball(third, x, -0.94, 0.05, 0.1, 0, 0.02);
  },
  /** Curls on the head, or a curly beard */
  curls(pen, { hair }) {
    const shine = light(pen.look, hair, 0.22);
    const ring = (count: number, r: number, size: number, from: number, to: number) => Array.from({ length: count }, (_, i) => [...polar(r, mix(from, to, i / (count - 1)), 0, 0.02), size] as const);
    const spots = [...ring(7, 1.02, 0.25, Math.PI * 1.06, Math.PI * 1.94), ...ring(6, 0.78, 0.23, Math.PI * 1.08, Math.PI * 1.92)];
    for (const [x, y, r] of spots) pen.ball(hair, x, y, r);
    pen.form(hair, (c) => {
      c.arc(0, 0.02, 0.98, Math.PI * 1.08, Math.PI * 1.92);
      c.arc(0, 0.12, 0.72, Math.PI * 1.88, Math.PI * 1.12, true);
      c.closePath();
    }, 0);
    for (const [x, y, r] of spots) pen.arc(shine, 0.035, x, y, r * 0.52, Math.PI * 0.8, Math.PI * 1.9);
  },
  /** A cook's hat, or a cravat full of folds */
  toque(pen, { main, trim }) {
    const white = lerpColor(pen.look.pale, main, 0.06);
    const fold = lerpColor(white, pen.look.ink, 0.2);
    for (const [x, y, r] of [[-0.66, -0.98, 0.33], [0.66, -0.98, 0.33], [-0.3, -1.16, 0.35], [0.32, -1.16, 0.35]] as const) pen.ball(white, x, y, r);
    pen.form(white, (c) => traceSmooth(c, [[-0.8, -0.9], [-0.4, -1.24], [0, -1.2], [0.4, -1.24], [0.8, -0.9], [0.62, -0.62], [-0.62, -0.62]]), 0);
    for (const [x, far] of [[-0.4, -0.52], [-0.14, -0.17], [0.14, 0.17], [0.4, 0.52]] as const) pen.curve(fold, 0.035, [[x, -0.74], [x * 1.06, -0.9], [far, -1.06]]);
    pen.form(trim, (c) => band(c, 0.7, -0.5, -0.76));
    pen.stroke(light(pen.look, trim, 0.5), 0.045, (c) => {
      c.moveTo(-0.66, -0.48);
      c.quadraticCurveTo(0, -0.77, 0.66, -0.48);
    });
  },
  /** A sailor's cap, or a round collar with a bell */
  sailor(pen, { main, trim, third }) {
    pen.ball(third, 0, -1.24, 0.15, 0.13);
    pen.form(main, (c) => {
      c.moveTo(-0.72, -0.52);
      c.bezierCurveTo(-1.24, -0.7, -1.1, -1.12, 0, -1.14);
      c.bezierCurveTo(1.1, -1.12, 1.24, -0.7, 0.72, -0.52);
      c.quadraticCurveTo(0, -0.8, -0.72, -0.52);
    });
    pen.stroke(light(pen.look, main, 0.4), 0.05, (c) => {
      c.moveTo(-0.82, -0.86);
      c.quadraticCurveTo(-0.5, -1.02, -0.1, -1.03);
    });
    pen.form(lerpColor(pen.look.pale, main, 0.05), (c) => band(c, 0.74, -0.5, -0.76));
    for (const by of [0.075, 0.17]) pen.stroke(trim, 0.045, (c) => {
      c.moveTo(-0.72, -0.36 - by);
      c.quadraticCurveTo(0, -0.64 - by, 0.72, -0.36 - by);
    });
  },
  /** A knitted hat with a bobble, or a polo neck with a medal */
  bobble(pen, { main, trim, third }) {
    const dome = (c: Ctx) => {
      c.moveTo(-0.74, -0.42);
      c.bezierCurveTo(-0.74, -1.0, -0.4, -1.14, 0, -1.14);
      c.bezierCurveTo(0.4, -1.14, 0.74, -1.0, 0.74, -0.42);
      c.closePath();
    };
    pen.form(main, dome);
    pen.clip(dome, () => {
      for (const [y, color, w] of [[-0.86, trim, 0.1], [-1.02, third, 0.05]] as const) pen.stroke(color, w, (c) => {
        for (let i = -9; i <= 9; i++) c.lineTo(i * 0.09, y + (i % 2 ? 0.035 : -0.035) + i * i * 0.0016);
      });
    });
    pen.ball(third, 0, -1.22, 0.18);
    for (let i = 0; i < 7; i++) pen.line(light(pen.look, third, 0.4), 0.03, [0, -1.22], polar(0.13, i * 0.9, 0, -1.22));
    const cuff = (c: Ctx) => band(c, 0.8, -0.44, -0.74);
    pen.form(trim, cuff);
    pen.clip(cuff, () => {
      for (let i = -8; i <= 8; i++) pen.line(deep(pen.look, trim, 0.28), 0.026, [i * 0.1, -0.2], [i * 0.1, -0.95]);
    });
  },
  /** A wreath of flowers, or a garland around the neck */
  wreath(pen, { main, trim, third }) {
    const leaf = pen.look.single ? pen.look.brights[1] : near(pen.look, 135, 0.4);
    for (let i = 0; i < 10; i++) {
      const a = Math.PI * (1.1 + (i / 9) * 0.8);
      pen.at(...polar(0.86 + (i % 2) * 0.12, a, 0, 0.1), 0.17, (p) => {
        p.blob(leaf, [[0, -1.3], [0.5, -0.2], [0, 0.7], [-0.5, -0.2]], 0.12);
        p.line(deep(pen.look, leaf, 0.3), 0.08, [0, -0.9], [0, 0.6]);
      }, a + Math.PI / 2 + (i % 2 ? 0.4 : -0.4));
    }
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * (1.13 + (i / 6) * 0.74);
      const paint = [main, trim, third][i % 3];
      pen.at(...polar(0.8, a, 0, 0.12), i % 2 ? 0.15 : 0.185, (p) => {
        for (let k = 0; k < 6; k++) p.ball(paint, ...polar(0.6, k * 1.047 + i), 0.42, 0.42, 0, 0.12);
        p.ball(distinct(paint, [pen.look.pale, pen.look.ink], 90), 0, 0, 0.34, 0.34, 0, 0.08);
      });
    }
  },
  /** A tuft that turns like soft ice, or a twisted beard */
  swirl(pen, { hair }) {
    const shine = light(pen.look, hair, 0.24);
    pen.form(hair, (c) => {
      c.moveTo(-0.76, -0.28);
      c.bezierCurveTo(-1.0, -0.72, -0.72, -0.92, -0.52, -0.92);
      c.bezierCurveTo(-0.6, -1.2, -0.24, -1.2, -0.22, -1.2);
      c.bezierCurveTo(-0.2, -1.42, 0.02, -1.5, 0.28, -1.42);
      c.bezierCurveTo(0.14, -1.36, 0.16, -1.28, 0.24, -1.2);
      c.bezierCurveTo(0.56, -1.18, 0.56, -0.96, 0.5, -0.92);
      c.bezierCurveTo(0.8, -0.9, 0.98, -0.66, 0.76, -0.28);
      c.quadraticCurveTo(0.62, -0.56, 0, -0.56);
      c.quadraticCurveTo(-0.62, -0.56, -0.76, -0.28);
    });
    for (const [x, y, w] of [[-0.52, -0.92, 0.98], [-0.22, -1.2, 0.46]] as const) pen.curve(deep(pen.look, hair, 0.4), 0.04, [[x, y], [x + w * 0.45, y + 0.13], [x + w, y + 0.02]]);
    for (const [x, y] of [[-0.5, -0.72], [-0.28, -1.03]] as const) pen.curve(shine, 0.04, [[x, y], [x + 0.18, y + 0.07], [x + 0.36, y + 0.08]]);
  },
  /** Smooth hair with a parting, or a well-combed beard */
  combed(pen, { hair }) {
    const shape = (c: Ctx) => {
      c.moveTo(-0.8, -0.05);
      c.bezierCurveTo(-1.04, -0.8, -0.6, -1.2, 0, -1.2);
      c.bezierCurveTo(0.6, -1.2, 1.04, -0.8, 0.8, -0.05);
      c.quadraticCurveTo(0.74, -0.42, 0.46, -0.56);
      c.quadraticCurveTo(0.2, -0.62, 0, -0.52);
      c.quadraticCurveTo(-0.2, -0.62, -0.46, -0.56);
      c.quadraticCurveTo(-0.74, -0.42, -0.8, -0.05);
    };
    pen.form(hair, shape);
    pen.clip(shape, () => {
      for (const x of [-0.72, -0.48, -0.24, 0, 0.24, 0.48, 0.72]) pen.curve(light(pen.look, hair, 0.2), 0.035, [[x * 0.7, -1.3], [x * 1.1, -0.9], [x * 0.95, -0.4]]);
    });
  },
  /** A headscarf with a knot, or a scarf around the neck */
  scarf(pen, { main, trim }) {
    for (const side of [-1, 1]) pen.blob(main, [[side * 0.04, -0.98], [side * 0.3, -1.34], [side * 0.56, -1.3], [side * 0.42, -1.12], [side * 0.5, -0.96], [side * 0.24, -0.9]]);
    const shape = (c: Ctx) => {
      c.moveTo(-0.79, -0.2);
      c.bezierCurveTo(-0.86, -0.82, -0.44, -1.02, 0, -1.02);
      c.bezierCurveTo(0.44, -1.02, 0.86, -0.82, 0.79, -0.2);
      c.quadraticCurveTo(0, -0.86, -0.79, -0.2);
    };
    pen.form(main, shape);
    pen.clip(shape, () => {
      for (let i = 0; i < 28; i++) pen.disc(trim, -0.8 + (i % 7) * 0.26 + (Math.floor(i / 7) % 2) * 0.13, -0.96 + Math.floor(i / 7) * 0.2, 0.045);
    });
    pen.ball(main, 0, -0.98, 0.15, 0.12);
    pen.disc(trim, 0, -0.98, 0.04);
  },
  /** Hair with a bow, or a bow tie on a shirt */
  bow(pen, { main, trim, hair }) {
    const dome = (c: Ctx) => {
      c.moveTo(-0.8, 0);
      c.bezierCurveTo(-0.98, -0.72, -0.5, -1.02, 0, -1.02);
      c.bezierCurveTo(0.5, -1.02, 0.98, -0.72, 0.8, 0);
      c.quadraticCurveTo(0.7, -0.52, 0, -0.58);
      c.quadraticCurveTo(-0.7, -0.52, -0.8, 0);
    };
    pen.form(hair, dome);
    for (const side of [-1, 1]) {
      pen.blob(main, [[0, -0.92], [side * 0.28, -1.14], [side * 0.62, -1.2], [side * 0.66, -0.86], [side * 0.56, -0.62], [side * 0.26, -0.74]]);
      pen.curve(deep(pen.look, main, 0.35), 0.035, [[side * 0.14, -0.92], [side * 0.32, -0.95], [side * 0.46, -0.94]]);
      for (const [x, y] of [[0.42, -1.05], [0.52, -0.82], [0.3, -0.84]]) pen.disc(trim, side * x, y, 0.04);
    }
    pen.ball(trim, 0, -0.92, 0.13, 0.15);
  },
  /** A round hat with a brim, or a plate under the chin */
  bowler(pen, { main, trim }) {
    pen.form(main, (c) => {
      c.moveTo(-0.62, -0.62);
      c.bezierCurveTo(-0.66, -1.16, -0.4, -1.3, 0, -1.3);
      c.bezierCurveTo(0.4, -1.3, 0.66, -1.16, 0.62, -0.62);
      c.closePath();
    });
    pen.curve(light(pen.look, main, 0.45), 0.05, [[-0.42, -0.98], [-0.32, -1.12], [-0.12, -1.18]]);
    pen.form(trim, (c) => band(c, 0.635, -0.64, -0.82, 0.05));
    pen.form(main, (c) => {
      c.moveTo(-1.02, -0.72);
      c.quadraticCurveTo(-0.92, -0.5, -0.6, -0.52);
      c.quadraticCurveTo(0, -0.62, 0.6, -0.52);
      c.quadraticCurveTo(0.92, -0.5, 1.02, -0.72);
      c.quadraticCurveTo(0.8, -0.62, 0.6, -0.66);
      c.quadraticCurveTo(0, -0.76, -0.6, -0.66);
      c.quadraticCurveTo(-0.8, -0.62, -1.02, -0.72);
    });
  },
  /** Wool on a sheep's head, or a collar of fleece */
  fleece(pen, { main }) {
    const wool = lerpColor(pen.look.pale, main, 0.07);
    const curl = lerpColor(wool, pen.look.ink, 0.24);
    const spots = [[-0.62, -0.62, 0.25], [0.62, -0.62, 0.25], [-0.72, -0.9, 0.22], [0.72, -0.9, 0.22], [-0.38, -1.1, 0.26], [0.38, -1.1, 0.26], [0, -1.18, 0.27], [-0.24, -0.72, 0.25], [0.24, -0.72, 0.25], [0, -0.92, 0.32]] as const;
    for (const [x, y, r] of spots) pen.ball(wool, x, y, r);
    pen.form(wool, (c) => traceSmooth(c, [[-0.68, -0.6], [-0.7, -0.92], [-0.36, -1.14], [0, -1.22], [0.36, -1.14], [0.7, -0.92], [0.68, -0.6], [0, -0.66]]), 0);
    for (const [x, y, r] of spots) pen.arc(curl, 0.04, x, y, r * 0.5, Math.PI * 0.9, Math.PI * 2.2);
  },
} satisfies Record<string, Half>;
type HalfName = keyof typeof HALVES;

interface Head {
  /** The one who stands up and the one who stands on their head */
  halves: readonly [HalfName, HalfName];
  /** A moustache for one is a pair of brows for the other */
  brush?: boolean;
  sheep?: boolean;
  glasses?: boolean;
}
const HEADS: readonly Head[] = [
  { halves: ['crown', 'curls'] },
  { halves: ['toque', 'scarf'], brush: true },
  { halves: ['sailor', 'combed'] },
  { halves: ['fleece', 'bow'], sheep: true },
  { halves: ['wreath', 'swirl'] },
  { halves: ['bobble', 'crown'], glasses: true },
  { halves: ['bowler', 'curls'], brush: true },
  { halves: ['scarf', 'sailor'] },
  { halves: ['toque', 'swirl'] },
  { halves: ['bow', 'bobble'] },
  { halves: ['crown', 'combed'], glasses: true },
  { halves: ['fleece', 'bowler'], sheep: true },
  { halves: ['curls', 'wreath'] },
  { halves: ['sailor', 'swirl'], brush: true },
];

/** One head for two people: whatever is drawn below the eyes is a forehead when it is turned. */
function drawTwoFaces(pen: Pen, head: Head, skin: string, paints: readonly [Paint, Paint], moods: readonly [number, number], own: readonly number[]) {
  const { look } = pen;
  const line = distinct(skin, [look.ink, look.pale], 60);
  const soft = lerpColor(skin, line, 0.3);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.3);
  const each = (draw: (p: Pen, i: 0 | 1) => void) => {
    draw(pen, 0);
    pen.at(0, 0, 1, (p) => draw(p, 1), Math.PI);
  };
  each((p) => {
    if (head.sheep) {
      p.blob(skin, [[0.66, -0.1], [0.98, -0.2], [1.28, 0.02], [1.2, 0.2], [0.9, 0.16], [0.66, 0.12]]);
      p.blob(blush, [[0.82, -0.04], [1.02, -0.08], [1.18, 0.05], [1.0, 0.08]], 0);
    } else {
      p.ball(skin, 0.76, 0, 0.14, 0.18);
      p.arc(soft, 0.035, 0.77, 0, 0.07, -1.4, 1.4);
    }
  });
  pen.form(skin, (c) => traceSmooth(c, [[0, -0.84], [0.52, -0.7], [0.77, -0.3], [0.78, 0], [0.77, 0.3], [0.52, 0.7], [0, 0.84], [-0.52, 0.7], [-0.77, 0.3], [-0.78, 0], [-0.77, -0.3], [-0.52, -0.7]]));
  for (const side of [-1, 1]) pen.disc(blush, side * 0.55, 0, 0.13, 0.11);
  // Hat of one, beard of the other
  each((p, i) => HALVES[head.halves[i]](p, paints[i]));
  // Mouths and brows. The first person has the brows above and the mouth below the eyes.
  each((p, i) => {
    const mood = moods[i];
    const y = 0.41;
    if (head.brush && i === 0) {
      const hair = distinct(skin, [paints[1].hair, look.ink], 60);
      for (const side of [-1, 1]) p.blob(hair, [[side * 0.015, 0.23], [side * 0.22, 0.2], [side * 0.5, 0.27], [side * 0.6, 0.15], [side * 0.52, 0.4], [side * 0.24, 0.4], [side * 0.02, 0.35]], 0.022);
      p.stroke(line, 0.055, (c) => {
        c.moveTo(-0.16, 0.48 - mood * 0.03);
        c.quadraticCurveTo(0, 0.48 + mood * 0.12, 0.16, 0.48 - mood * 0.03);
      });
    } else if (mood > 0.55 && own[0] < 0.55) {
      p.form(line, (c) => {
        c.moveTo(-0.27, y - 0.1);
        c.quadraticCurveTo(0, y - 0.02, 0.27, y - 0.1);
        c.quadraticCurveTo(0, y + 0.26, -0.27, y - 0.1);
      }, 0);
      p.disc(look.single ? lerpColor(line, skin, 0.4) : near(look, 0, 0.5), 0, y + 0.03, 0.1, 0.035);
    } else {
      p.stroke(line, 0.06, (c) => {
        c.moveTo(-0.24, y - mood * 0.11);
        c.quadraticCurveTo(0, y + mood * 0.13, 0.24, y - mood * 0.11);
      });
    }
    if (!(head.brush && i === 1)) for (const side of [-1, 1]) {
      const [inner, outer] = [-0.2 - mood * 0.045, -0.2 + mood * 0.045 - Math.abs(mood) * 0.01];
      p.stroke(distinct(skin, [paints[1 - i].hair, line], 45), 0.06, (c) => {
        c.moveTo(side * 0.17, inner);
        c.quadraticCurveTo(side * 0.32, (inner + outer) / 2 - 0.06, side * 0.47, outer);
      });
    }
  });
  // Eyes and nose are the same both ways up
  for (const side of [-1, 1]) {
    if (head.glasses) pen.form(withAlpha(near(look, 200, 0.75), 0.4), (c) => c.ellipse(side * 0.31, 0, 0.19, 0.19, 0, 0, TAU), 0.05, paints[0].main);
    pen.disc(line, side * 0.31, 0, 0.068, 0.092);
  }
  if (head.glasses) pen.line(paints[0].main, 0.05, [-0.12, 0], [0.12, 0]);
  if (head.sheep) each((p) => {
    p.blob(line, [[0, 0.24], [0.11, 0.15], [0.09, 0.12], [-0.09, 0.12], [-0.11, 0.15]], 0);
    p.line(line, 0.035, [0, 0.2], [0, 0.31]);
  });
  else {
    pen.blob(lerpColor(skin, line, 0.13), [[0, -0.2], [0.09, -0.16], [0.05, 0], [0.09, 0.16], [0, 0.2], [-0.09, 0.16], [-0.05, 0], [-0.09, -0.16]], 0);
    each((p) => p.arc(line, 0.04, 0, 0.13, 0.085, 0.08 * Math.PI, 0.92 * Math.PI));
  }
}

// ── Playing pieces and what lies between them. Everything reads the same upside down. ─────────

const PIECES: readonly ((c: Ctx, r: number) => void)[] = [
  (c, r) => c.arc(0, 0, r, 0, TAU),
  (c, r) => {
    for (let i = 0; i < 8; i++) c.lineTo(...polar(r * 1.05, (i + 0.5) * (TAU / 8)));
    c.closePath();
  },
  (c, r) => {
    const n = 16;
    for (let i = 0; i < n; i++) c.arc(...polar(r * 0.93, (i / n) * TAU), r * 0.19, (i / n) * TAU - 1.5, (i / n) * TAU + 1.5);
    c.closePath();
  },
  (c, r) => c.roundRect(-r * 0.93, -r * 0.93, r * 1.86, r * 1.86, r * 0.42),
];

const ORNAMENTS: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  (pen, a, b) => { // Two arrows that chase each other
    pen.ball(b, 0, 0, 0.36, 0.36, 0, 0.07);
    for (const turn of [0, Math.PI]) pen.at(0, 0, 1, (p) => {
      p.arc(a, 0.15, 0, 0, 0.72, 0.15, 2.2);
      p.facet(a, polar(0.42, 2.25), polar(1.04, 2.25), polar(0.76, 2.85));
    }, turn);
  },
  (pen, a, b) => { // A star of the winds
    for (let i = 0; i < 8; i++) {
      const [tip, half] = [i % 2 ? 0.66 : 1.05, 0.39];
      const angle = (i / 8) * TAU;
      pen.facet(a, polar(tip, angle), polar(0.3, angle + half), [0, 0]);
      pen.facet(b, polar(tip, angle), polar(0.3, angle - half), [0, 0]);
    }
  },
  (pen, a, b) => { // Two scrolls
    for (const turn of [0, Math.PI]) pen.at(0, 0, 1, (p) => {
      p.stroke(a, 0.15, (c) => {
        for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.44 - i * 0.0135, 0.2 + i * 0.29, 0.46, 0.04));
      });
      p.ball(b, 0, 0.72, 0.15, 0.15, 0, 0.05);
    }, turn);
    pen.line(a, 0.15, [-0.03, -0.05], [0.03, 0.05]);
  },
  (pen, a, b) => { // Four petals
    for (let i = 0; i < 4; i++) pen.at(0, 0, 1, (p) => {
      p.blob(i % 2 ? b : a, [[0, -1.02], [0.34, -0.62], [0.2, -0.14], [-0.2, -0.14], [-0.34, -0.62]], 0.05);
      p.line(pen.look.pale, 0.05, [0, -0.7], [0, -0.32]);
    }, (i * Math.PI) / 2);
    pen.ball(pen.look.pale, 0, 0, 0.17, 0.17, 0, 0.05);
  },
  (pen, a, b) => { // A lozenge in two halves, like the suit on a card
    for (const turn of [0, Math.PI]) pen.at(0, 0, 1, (p) => {
      p.form(turn ? a : b, (c) => {
        c.moveTo(-0.74, 0);
        c.quadraticCurveTo(-0.2, -0.32, 0, -1);
        c.quadraticCurveTo(0.2, -0.32, 0.74, 0);
        c.closePath();
      }, 0.05);
      p.facet(turn ? b : a, [-0.2, -0.1], [0, -0.52], [0.2, -0.1]);
      p.ball(turn ? a : b, 0.92, 0, 0.12, 0.12, 0, 0.04);
    }, turn);
    pen.line(pen.look.pale, 0.05, [-0.62, 0], [0.62, 0]);
  },
];

// scheme-mode: semantic
export const topsyTurvyFaces: PatternGenerator = {
  name: 'topsy-turvy-faces',
  displayName: 'Topsy-Turvy Faces',
  description: 'Faces that work both ways up: a beard becomes a hairdo, a crown becomes a collar, and the grumpy one smiles when you turn the picture. Kings, cooks, sailors and a sheep on large playing pieces, some of them standing on their heads.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const place = forkPlaces(rand);
    const [slideX, slideY, firstHead, headStep, firstColor, firstOrnament] = rolls(rand, 6);
    const moodSwing = getParam(options, paramDefs, 'moodSwing');
    const ornament = getParam(options, paramDefs, 'ornament');
    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), getParam(options, paramDefs, 'faceSize'), 230);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);

    const pitch = 0.47;
    const [ox, oy] = [(slideX - 0.5) * pitch * 2, (slideY - 0.5) * pitch * 2];
    const [c0, c1] = [Math.floor((-halfX - ox) / pitch) - 1, Math.ceil((halfX - ox) / pitch) + 1];
    const [r0, r1] = [Math.floor((-halfY - oy) / pitch) - 1, Math.ceil((halfY - oy) / pitch) + 1];
    const ground = night ? lerpColor(bg, pale, 0.05) : bg;
    const field = lerpColor(ground, night ? pale : ink, night ? 0.1 : 0.1);
    ctx.fillStyle = ground;
    ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);
    // The board: quiet squares with lines that follow their edges
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [x, y] = [ox + (col - 0.5) * pitch, oy + (row - 0.5) * pitch];
      if (wrap(row + col, 2)) pen.flat(field, x, y, pitch, pitch);
      const thread = wrap(row + col, 2) ? lerpColor(field, ground, 0.7) : lerpColor(ground, field, 0.8);
      pen.stroke(thread, 0.004, (c) => c.rect(x + 0.02, y + 0.02, pitch - 0.04, pitch - 0.04));
    }
    const shown = brights.filter((color) => contrastRatio(color, ground) >= 1.35);
    const pool = shown.length > 0 ? shown : [night ? pale : ink];
    const colorAt = (index: number) => pool[wrap(index + Math.floor(firstColor * 7), pool.length)];

    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const own = rolls(place(col, row, 1), 6);
      const [x, y] = [ox + (col + 0.5) * pitch, oy + (row + 0.5) * pitch];
      const size = 0.088 * (0.72 + ornament * 0.36);
      const a = colorAt(col * 2 + row * 3 + 1);
      const b = distinct(a, [colorAt(col * 2 + row * 3 + 3), ...pool, look.single ? ink : pale], 80);
      if (own[0] < 0.25 + ornament) pen.at(x, y, size, (p) => ORNAMENTS[wrap(col + row * 2 + Math.floor(firstOrnament * 5), ORNAMENTS.length)](p, a, b), 0, false, 0.05);
      else pen.disc(a, x, y, 0.02);
      // Small beads lead from one ornament to the next
      const beads = Math.floor(ornament * 3.99);
      for (const [dx, dy] of [[1, 0], [0, 1]]) for (let i = 0; i < beads; i++) {
        const t = (i - (beads - 1) / 2) * 0.034;
        pen.disc(i === (beads - 1) / 2 ? a : b, x + dx * pitch * 0.5 + dx * t, y + dy * pitch * 0.5 + dy * t, i === (beads - 1) / 2 ? 0.012 : 0.008);
      }
    }
    const step = pick([3, 5, 9, 11], headStep);
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const own = rolls(place(col, row), 14);
      const [x, y] = [ox + col * pitch, oy + row * pitch];
      const serial = wrap(col + row * step + Math.floor(firstHead * HEADS.length), HEADS.length);
      const head = HEADS[serial];
      const base = colorAt(col + row * 2);
      const plate = own[0] < 0.4 && !look.single ? light(look, base, 0.42) : base;
      const piece = PIECES[wrap(col * 3 + row + Math.floor(own[1] * 1.4), PIECES.length)];
      const skin = head.sheep
        ? distinct(plate, [lerpColor(ink, pale, 0.48), lerpColor(pale, ink, 0.26), lerpColor(ink, pale, 0.3)], 70)
        : distinct(plate, [pick(look.skins, own[2]), pick(look.skins, own[3]), ...look.skins, pale], 62);
      const paintOf = (from: number): Paint => {
        const main = distinct(plate, [colorAt(from), colorAt(from + 1), colorAt(from + 2), ...pool, pale, ink].filter((color) => contrastRatio(color, skin) > 1.25), 90);
        const trim = distinct(main, [colorAt(from + 2), pale, colorAt(from + 3), ink], 90);
        return { main, trim, third: distinct(trim, [colorAt(from + 4), colorAt(from + 1), ink, pale], 90), hair: distinct(plate, [...[pick(look.hairs, own[from % 2 ? 4 : 5]), ...look.hairs, ink, pale].filter((color) => contrastRatio(color, skin) > 1.35)], 60) };
      };
      const swing = own[6] < 0.5 ? moodSwing : -moodSwing;
      const turned = own[7] < 0.5;
      pen.at(x, y, pitch * 0.5, (p) => {
        p.form(withAlpha(ink, night ? 0.4 : 0.2), (c) => {
          c.translate(0.03, 0.06);
          piece(c, 0.88);
          c.translate(-0.03, -0.06);
        }, 0);
        const rimColor = distinct(plate, [colorAt(col + row * 2 + 2), pale, ink], 80);
        p.form(rimColor, (c) => piece(c, 0.88));
        p.clip((c) => piece(c, 0.88), () => {
          for (let i = 0; i < 16; i++) if (i % 2) p.facet(distinct(rimColor, [pale, ink], 80), [0, 0], polar(1.4, (i - 0.5) * (TAU / 16)), polar(1.4, (i + 0.5) * (TAU / 16)));
        });
        p.form(plate, (c) => piece(c, 0.77), 0.014);
        p.stroke(lerpColor(plate, distinct(plate, [pale, ink], 80), 0.45), 0.012, (c) => piece(c, 0.71));
        p.at(0, 0, 0.665, (h) => drawTwoFaces(h, head, skin, [paintOf(col + row * 2 + 1), paintOf(col + row * 2 + 3)], [swing, -swing], own.slice(8)), (turned ? Math.PI : 0) + (own[13] - 0.5) * 0.16, false, 0.036);
      });
    }
    ctx.restore();
  },
};
