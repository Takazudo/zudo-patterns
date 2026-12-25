import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tentSize', label: 'Tent Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes (broad to fine)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'performers', label: 'Performers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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

/** The sun stands at the upper left, so shadows fall along this line */
const SUN = Math.atan2(-0.66, -0.75);
const FALL: Dot = [0.75, 0.66];

// ── Tents, one unit in radius ─────────

interface Tent {
  /** Tops of the masts */
  peaks: readonly Dot[];
  /** Poles around the rim, clockwise, each with the mast it hangs from */
  poles: readonly { at: Dot; from: number }[];
  /** A second, smaller roof on top */
  lantern?: boolean;
  /** The roof also dips between four masts */
  dip?: boolean;
  /** How deep the cloth sags between two poles */
  sag: number;
}

const around = (n: number, r: number, turn = 0) => Array.from({ length: n }, (_, i) => polar(r, turn + (i * TAU) / n));
const single = (poles: readonly Dot[]): Pick<Tent, 'peaks' | 'poles'> => ({ peaks: [[0, 0]], poles: poles.map((at) => ({ at, from: 0 })) });
/** Poles around several masts, each held by the nearest one */
const shared = (peaks: readonly Dot[], poles: readonly Dot[]): Pick<Tent, 'peaks' | 'poles'> => ({
  peaks,
  poles: poles.map((at) => {
    const far = peaks.map(([x, y]) => Math.hypot(at[0] - x, at[1] - y));
    return { at, from: far.indexOf(Math.min(...far)) };
  }),
});
const oval = (n: number, rx: number, ry: number, square = 1) => Array.from({ length: n }, (_, i): Dot => {
  const a = ((i + 0.5) * TAU) / n;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [Math.sign(c) * Math.abs(c) ** square * rx, Math.sign(s) * Math.abs(s) ** square * ry];
});

const TENTS: readonly Tent[] = [
  // The big top, twelve sides and a lantern roof
  { ...single(around(12, 1, 0.13)), lantern: true, sag: 0.07 },
  // Two masts
  { ...shared([[-0.44, 0], [0.44, 0]], oval(12, 1.16, 0.74, 0.72)), sag: 0.07 },
  // A star with eight points
  { ...single(Array.from({ length: 16 }, (_, i) => polar(i % 2 ? 0.7 : 1.08, (i * TAU) / 16))), sag: 0.04 },
  // Four masts with a dip between them
  { ...shared([[-0.38, -0.38], [0.38, -0.38], [0.38, 0.38], [-0.38, 0.38]], oval(16, 0.98, 0.98, 0.55)), dip: true, sag: 0.05 },
  // Six sides, deeply hung
  { ...single(around(6, 1.02, 0.26)), sag: 0.17 },
  // A long gallery with three masts
  { ...shared([[-0.72, 0], [0, 0], [0.72, 0]], [[-1.18, 0], [-0.98, -0.5], [-0.33, -0.56], [0.33, -0.56], [0.98, -0.5], [1.18, 0], [0.98, 0.5], [0.33, 0.56], [-0.33, 0.56], [-0.98, 0.5]]), sag: 0.07 },
  // A pagoda on four poles, two roofs
  { ...single(around(4, 1.14, 0.785)), lantern: true, sag: 0.2 },
  // Nine sides
  { ...single(around(9, 1, 0.3)), sag: 0.1 },
];

interface Canvas {
  /** Colours of the stripes in turn */
  stripes: readonly string[];
  hem: string;
  flag: string;
  rope: string;
  /** Stripes on each panel */
  fine: number;
  /** 0 to 1: stars or a zigzag on some of the tents */
  extra: number;
}

/** The hanging edge between two poles */
function edgeOf(a: Dot, b: Dot, sag: number, middle: Dot): (t: number) => Dot {
  const mid = between(a, b, 0.5);
  const long = Math.hypot(mid[0] - middle[0], mid[1] - middle[1]) || 1;
  const pull: Dot = [mid[0] - ((mid[0] - middle[0]) / long) * sag * 2, mid[1] - ((mid[1] - middle[1]) / long) * sag * 2];
  return (t) => between(between(a, pull, t), between(pull, b, t), t);
}

function drawTent(pen: Pen, tent: Tent, { stripes, hem, flag, rope, fine, extra }: Canvas, turn: number, top = false) {
  const { look, pixel } = pen;
  const spin = ([x, y]: Dot): Dot => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
  const peaks = tent.peaks.map(spin);
  const poles = tent.poles.map(({ at, from }) => ({ at: spin(at), from }));
  const n = poles.length;
  const sides = poles.map(({ at, from }, i) => {
    const next = poles[(i + 1) % n];
    const inner = between(peaks[from], peaks[next.from], 0.5);
    return { a: at, b: next.at, p: peaks[from], q: peaks[next.from], inner, rim: edgeOf(at, next.at, tent.sag, inner) };
  });
  const outline = (grow = 0) => (c: Ctx) => {
    for (const { rim } of sides) for (let k = 0; k < 6; k++) {
      const [x, y] = rim(k / 6);
      c.lineTo(x * (1 + grow), y * (1 + grow));
    }
    c.closePath();
  };
  const lift = top ? 0.07 : 0.17;
  pen.at(FALL[0] * lift, FALL[1] * lift, 1, (p) => p.form(withAlpha(look.ink, look.night ? 0.46 : 0.3), outline(top ? 0 : 0.03), 0));
  if (!top) for (const { at: [x, y] } of poles) {
    // Ropes and pegs
    pen.line(rope, 0.014, [x, y], [x * 1.17, y * 1.17]);
    pen.disc(deep(look, rope, 0.5), x * 1.18, y * 1.18, 0.022);
  }
  // Scallops hang from the rim
  for (const { rim, inner } of sides) {
    const m = Math.max(2, Math.round((Math.hypot(rim(1)[0] - rim(0)[0], rim(1)[1] - rim(0)[1]) / 0.13)));
    for (const odd of [0, 1]) pen.form(odd ? hem : look.pale, (c) => {
      for (let k = odd; k < m; k += 2) {
        const [a, b] = [rim(k / m), rim((k + 1) / m)];
        const [mx, my] = between(a, b, 0.5);
        const out = Math.hypot(mx - inner[0], my - inner[1]) || 1;
        const deepness = 0.092;
        c.moveTo(...a);
        c.bezierCurveTo(a[0] + ((mx - inner[0]) / out) * deepness, a[1] + ((my - inner[1]) / out) * deepness, b[0] + ((mx - inner[0]) / out) * deepness, b[1] + ((my - inner[1]) / out) * deepness, ...b);
        c.closePath();
      }
    }, 0.016);
  }
  pen.form(stripes[0], outline(), 0.03);
  // Stripes run from the mast to the rim
  const count = stripes.length;
  for (let color = 1; color < count; color++) pen.form(stripes[color], (c) => {
    let run = 0;
    for (const { rim, p, q } of sides) for (let k = 0; k < fine; k++, run++) {
      if (run % count !== color) continue;
      const [t0, t1] = [k / fine, (k + 1) / fine];
      c.moveTo(...between(p, q, t0));
      c.lineTo(...rim(t0));
      c.lineTo(...rim((t0 + t1) / 2));
      c.lineTo(...rim(t1));
      c.lineTo(...between(p, q, t1));
      c.closePath();
    }
  }, 0);
  const across = (from: number, to: number) => (c: Ctx) => {
    for (const { rim, inner } of sides) {
      for (let k = 0; k <= 5; k++) c[k ? 'lineTo' : 'moveTo'](...between(inner, rim(k / 5), from));
      for (let k = 5; k >= 0; k--) c.lineTo(...between(inner, rim(k / 5), to));
      c.closePath();
    }
  };
  if (peaks.length === 1 && extra > 0.52) {
    // A coloured hem with a zigzag above it
    pen.form(hem, across(0.86, 1), 0);
    pen.form(hem, (c) => {
      for (const { rim, inner } of sides) for (let k = 0; k < 4; k++) {
        c.moveTo(...between(inner, rim(k / 4), 0.87));
        c.lineTo(...between(inner, rim((k + 0.5) / 4), 0.7));
        c.lineTo(...between(inner, rim((k + 1) / 4), 0.87));
        c.closePath();
      }
    }, 0);
  } else pen.form(hem, across(0.93, 1), 0);
  if (peaks.length === 1 && extra > 0.24 && extra < 0.52 && pixel > 26) for (const [i, { rim, inner }] of sides.entries()) {
    if (i % 2 && n > 6) continue;
    const [x, y] = between(inner, rim(0.5), 0.66);
    pen.poly(look.pale, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 0.045 : 0.105, k * 0.628 + i, x, y)), 0.014);
  }
  // Light and shade on each side, a crease where the cloth sags
  for (const { rim, inner, p, q } of sides) {
    const [mx, my] = rim(0.5);
    const facing = Math.cos(Math.atan2(my - inner[1], mx - inner[0]) - SUN);
    const panel = (c: Ctx) => {
      c.moveTo(...p);
      for (let k = 0; k <= 6; k++) c.lineTo(...rim(k / 6));
      c.lineTo(...q);
      c.closePath();
    };
    pen.form(facing < 0 ? withAlpha(look.ink, -facing * 0.4) : withAlpha(look.pale, facing * 0.26), panel, 0);
    pen.form(withAlpha(look.ink, 0.1), (c) => {
      c.moveTo(...between(inner, rim(0.5), 0.3));
      c.lineTo(...rim(0.2));
      c.lineTo(...rim(0.5));
      c.lineTo(...rim(0.8));
      c.closePath();
    }, 0);
  }
  if (tent.dip) {
    // Between four masts the roof runs down to the middle
    const colors = [stripes[0], stripes[1 % count]];
    peaks.forEach((a, i) => {
      const b = peaks[(i + 1) % peaks.length];
      for (let k = 0; k < 4; k++) pen.facet(colors[k % 2], between(a, b, k / 4), between(a, b, (k + 1) / 4), [0, 0]);
      const mid = between(a, b, 0.5);
      const facing = -Math.cos(Math.atan2(mid[1], mid[0]) - SUN);
      pen.facet(facing < 0 ? withAlpha(look.ink, -facing * 0.4 + 0.06) : withAlpha(look.pale, facing * 0.24), a, b, [0, 0]);
    });
    pen.stroke(deep(look, hem, 0.4), 0.02, (c) => {
      for (const [i, peak] of peaks.entries()) c[i ? 'lineTo' : 'moveTo'](...peak);
      c.closePath();
    });
  }
  // Ropes under the cloth show as ridges
  pen.stroke(withAlpha(look.pale, 0.75), 0.014, (c) => {
    for (const { a, p } of sides) {
      c.moveTo(...p);
      c.lineTo(...a);
    }
  });
  if (peaks.length > 1 && !tent.dip) pen.line(light(look, hem, 0.3), 0.03, ...peaks);
  if (tent.lantern && !top) pen.at(0, 0, 0.42, (p) => drawTent(p, { ...tent, lantern: false }, { stripes: [stripes[1 % count], stripes[0]], hem, flag, rope, fine: Math.max(1, fine - 1), extra: 0 }, turn + Math.PI / n, true));
  // Masts and pennants, all in one wind
  if (!tent.lantern || top) for (const [x, y] of peaks) {
    const s = top ? 2 : 1;
    pen.ball(hem, x, y, 0.055 * s, 0.055 * s, 0, 0.018);
    pen.blob(flag, [[x, y - 0.03 * s], [x + 0.12 * s, y - 0.12 * s], [x + 0.24 * s, y - 0.07 * s], [x + 0.36 * s, y - 0.13 * s], [x + 0.25 * s, y - 0.01 * s], [x + 0.12 * s, y - 0.02 * s]], 0.016);
    pen.disc(look.pale, x - 0.012, y - 0.014, 0.02 * s);
  }
}

// ── People from above, shoulders one unit wide, they look up ─────────

interface Suit {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
}
type Crown = (pen: Pen, suit: Suit) => void;

const plainHead: Crown = (pen, { hair, skin }) => {
  pen.ball(skin, 0, -0.26, 0.06, 0.07);
  pen.ball(hair, 0, 0, 0.29, 0.31);
  pen.arc(light(pen.look, hair, 0.35), 0.035, 0, 0, 0.19, 3.6, 5.2);
};
const topHat: Crown = (pen, { trim }) => {
  const { look } = pen;
  const band = distinct(trim, [look.pale, near(look, 48, 0.8), look.ink], 90);
  pen.ball(trim, 0, 0, 0.45, 0.43);
  pen.ball(band, 0.03, 0.03, 0.3, 0.29);
  pen.ball(light(look, trim, 0.16), -0.01, -0.02, 0.27, 0.26);
  pen.arc(light(look, trim, 0.55), 0.045, -0.01, -0.02, 0.18, 3.5, 4.9);
};
const clownHead: Crown = (pen, { hair, trim }) => {
  const { look } = pen;
  for (const s of [-1, 1]) for (const [x, y] of [[0.26, 0.05], [0.33, -0.09], [0.3, 0.18], [0.41, 0.05]]) pen.ball(hair, s * x, y, 0.13);
  pen.ball(look.pale, 0, 0, 0.27, 0.29);
  pen.ball(near(look, 4, 0.5), 0, -0.3, 0.09, 0.09, 0, 0.02);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.11, -0.2, 0.035);
  pen.ball(trim, 0, 0.07, 0.15, 0.15);
  pen.disc(light(look, trim, 0.6), 0, 0.07, 0.06);
};
const cap: Crown = (pen, { trim }) => {
  pen.form(trim, (c) => {
    c.moveTo(-0.25, -0.12);
    c.bezierCurveTo(-0.22, -0.56, 0.22, -0.56, 0.25, -0.12);
    c.closePath();
  });
  pen.ball(trim, 0, 0, 0.29);
  pen.disc(pen.look.pale, 0, 0, 0.06);
};
const plaits: Crown = (pen, suit) => {
  for (const side of [-1, 1]) {
    pen.limb(suit.hair, [[side * 0.22, 0.05], [side * 0.36, 0.18], [side * 0.33, 0.42]], [0.08, 0.09, 0.04]);
    pen.ball(suit.trim, side * 0.26, 0.07, 0.06, 0.06, 0, 0.02);
  }
  plainHead(pen, suit);
};

function figure(pen: Pen, suit: Suit, crown: Crown, hands: readonly [Dot, Dot], { shoes = 0.12, ruff = false }: { shoes?: number; ruff?: boolean } = {}) {
  const { look } = pen;
  const { skin, top, low, trim } = suit;
  for (const s of [-1, 1]) {
    pen.ball(low, s * 0.17, -0.02, 0.13, 0.2);
    pen.ball(distinct(low, [trim, look.ink, look.pale], 60), s * 0.19, -0.2 - shoes * 0.6, 0.1, shoes + 0.05, s * 0.2);
  }
  for (const [i, s] of [-1, 1].entries()) {
    const hand = hands[i];
    const elbow: Dot = [s * 0.42 + (hand[0] - s * 0.4) * 0.5 + s * 0.05, hand[1] * 0.5 + 0.04];
    pen.limb(skin, [[s * 0.4, 0.05], elbow, hand], [0.12, 0.1, 0.075]);
    pen.limb(top, [[s * 0.38, 0.08], elbow, between(elbow, hand, 0.45)], [0.16, 0.13, 0.11]);
    pen.ball(skin, hand[0], hand[1], 0.09, 0.085);
  }
  pen.blob(top, [[-0.5, 0.06], [-0.3, -0.18], [0, -0.22], [0.3, -0.18], [0.5, 0.06], [0.34, 0.26], [0, 0.31], [-0.34, 0.26]]);
  if (ruff) pen.blob(trim, Array.from({ length: 20 }, (_, i): Dot => polar(i % 2 ? 0.42 : 0.34, (i * TAU) / 20)));
  else pen.arc(trim, 0.05, 0, 0.0, 0.33, 0.5, 2.64);
  pen.at(0, -0.02, 1.05, (p) => crown(p, suit));
}

// ── Animals from above, about two units long, they look up ─────────

function elephant(pen: Pen, cloth: string, trim: string, trunk: readonly Dot[]) {
  const { look } = pen;
  const hide = look.single ? lerpColor(look.ink, look.pale, 0.62) : lerpColor(lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.56), near(look, 215, 0.6), 0.2);
  for (const [x, y] of [[-0.4, -0.2], [0.4, -0.2], [-0.4, 0.62], [0.4, 0.62]]) pen.ball(hide, x, y, 0.17, 0.2);
  pen.curve(deep(look, hide, 0.4), 0.05, [[0, 0.95], [0.08, 1.14], [-0.02, 1.26]]);
  pen.blob(hide, [[-0.42, 0.75], [-0.5, 0.2], [-0.36, -0.34], [0, -0.46], [0.36, -0.34], [0.5, 0.2], [0.42, 0.75], [0, 1.0]]);
  pen.blob(cloth, [[-0.4, -0.05], [0, -0.14], [0.4, -0.05], [0.44, 0.5], [0, 0.6], [-0.44, 0.5]]);
  pen.curve(trim, 0.06, [[-0.38, 0.03], [0, -0.05], [0.38, 0.03]]);
  pen.curve(trim, 0.06, [[-0.42, 0.42], [0, 0.51], [0.42, 0.42]]);
  pen.poly(trim, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 0.07 : 0.16, k * 0.628, 0, 0.22)), 0.02);
  for (const s of [-1, 1]) pen.blob(light(look, hide, 0.12), [[s * 0.18, -0.62], [s * 0.5, -0.86], [s * 0.78, -0.64], [s * 0.72, -0.3], [s * 0.44, -0.22], [s * 0.2, -0.36]]);
  for (const s of [-1, 1]) pen.blob(near(look, 5, 0.72), [[s * 0.4, -0.66], [s * 0.62, -0.6], [s * 0.6, -0.38], [s * 0.4, -0.38]], 0);
  pen.limb(hide, [[0, -0.7], ...trunk], [0.18, 0.12, 0.09, 0.07, 0.06]);
  pen.ball(hide, 0, -0.58, 0.31, 0.34);
  for (const s of [-1, 1]) {
    pen.limb(look.pale, [[s * 0.15, -0.84], [s * 0.2, -1.02]], [0.045, 0.025]);
    pen.disc(look.ink, s * 0.2, -0.7, 0.036);
  }
  pen.ball(cloth, 0, -0.46, 0.14, 0.12);
}

const bucket = (pen: Pen, x: number, y: number, r: number, color: string) => {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.28), x + r * 0.3, y + r * 0.26, r * 1.05);
  pen.ball(color, x, y, r);
  pen.disc(light(look, near(look, 205, 0.56), 0.15), x, y, r * 0.78);
  pen.arc(light(look, near(look, 205, 0.6), 0.75), r * 0.12, x, y, r * 0.5, 3.4, 5.2);
};
const splash = (pen: Pen, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  const water = light(p.look, near(p.look, 205, 0.6), p.look.night ? 0.3 : 0.18);
  for (let i = 0; i < 9; i++) {
    const [px, py] = polar(0.3 + ((i * 0.37) % 1) * 0.7, -Math.PI / 2 + (i - 4) * 0.2);
    p.ball(water, px, py, 0.1 - ((i * 0.23) % 1) * 0.045, undefined, 0, 0.03);
  }
}, turn);

function horse(pen: Pen, plume: string, own: number) {
  const { look } = pen;
  const coat = own < 0.34 ? lerpColor(look.pale, look.ink, 0.06) : own < 0.67 ? near(look, 24, look.night ? 0.52 : 0.42) : near(look, 40, look.night ? 0.72 : 0.66);
  const mane = own < 0.34 ? near(look, 46, 0.76) : deep(look, coat, 0.6);
  // Trotting: one front hoof and the opposite back hoof show from under the body
  for (const [x, y, to] of [[-0.2, -0.3, -0.7], [0.22, -0.3, -0.5], [0.2, 0.6, 0.96], [-0.22, 0.6, 0.82]]) {
    pen.limb(coat, [[x, y], [x * 1.08, to]], [0.1, 0.075]);
    pen.ball(deep(look, coat, 0.65), x * 1.08, to + Math.sign(to) * 0.05, 0.08, 0.075);
  }
  pen.blob(mane, [[0, 0.72], [0.14, 0.98], [0.02, 1.36], [-0.12, 1.2], [-0.12, 0.92]]);
  pen.blob(coat, [[-0.33, 0.62], [-0.38, 0.1], [-0.27, -0.4], [0, -0.52], [0.27, -0.4], [0.38, 0.1], [0.33, 0.62], [0, 0.86]]);
  pen.blob(plume, [[-0.37, -0.06], [0, -0.14], [0.37, -0.06], [0.38, 0.36], [0, 0.45], [-0.38, 0.36]]);
  pen.curve(light(look, plume, 0.65), 0.06, [[-0.35, 0.27], [0, 0.36], [0.35, 0.27]]);
  pen.blob(coat, [[-0.2, -0.36], [-0.17, -0.78], [-0.17, -1.02], [-0.1, -1.3], [0.1, -1.3], [0.17, -1.02], [0.17, -0.78], [0.2, -0.36]]);
  pen.blob(mane, [[0, -1.02], [0.11, -0.8], [0.08, -0.5], [0.02, -0.22], [-0.08, -0.5], [-0.09, -0.8]]);
  for (const s of [-1, 1]) {
    pen.blob(coat, [[s * 0.07, -0.94], [s * 0.24, -1.0], [s * 0.2, -0.84]], 0.025);
    pen.disc(look.ink, s * 0.12, -1.08, 0.032);
    pen.disc(deep(look, coat, 0.5), s * 0.05, -1.27, 0.026);
  }
  pen.blob(plume, [[0, -1.08], [0.13, -0.96], [0.08, -0.78], [0, -0.86], [-0.08, -0.78], [-0.13, -0.96]], 0.025);
}

function lion(pen: Pen) {
  const { look } = pen;
  const fur = near(look, 42, look.night ? 0.74 : 0.7);
  const mane = near(look, 22, look.night ? 0.52 : 0.44);
  pen.limb(fur, [[0.05, 0.75], [0.36, 0.98], [0.62, 0.72]], [0.06, 0.05, 0.04]);
  pen.ball(mane, 0.64, 0.68, 0.1, 0.13, 0.5);
  for (const [x, y] of [[-0.24, -0.72], [0.24, -0.74]]) pen.limb(fur, [[x, -0.2], [x, y]], [0.11, 0.1]);
  for (const s of [-1, 1]) pen.ball(fur, s * 0.32, 0.62, 0.14, 0.24, s * -0.5);
  pen.blob(fur, [[-0.33, 0.6], [-0.3, 0.0], [0, -0.3], [0.3, 0.0], [0.33, 0.6], [0, 0.82]]);
  pen.blob(mane, Array.from({ length: 22 }, (_, i): Dot => polar(i % 2 ? 0.47 : 0.38, (i * TAU) / 22, 0, -0.42)));
  pen.ball(fur, 0, -0.48, 0.24, 0.23);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.21, -0.28, 0.08);
    pen.arc(look.ink, 0.03, s * 0.1, -0.52, 0.05, 0.2, 2.94);
  }
  pen.disc(look.ink, 0, -0.66, 0.06, 0.045);
}

function seal(pen: Pen, ball: readonly [string, string]) {
  const { look } = pen;
  const skin = lerpColor(look.ink, look.pale, look.night ? 0.56 : 0.42);
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.2, -0.1], [s * 0.6, 0.16], [s * 0.58, 0.32], [s * 0.2, 0.16]]);
    pen.blob(skin, [[0, 0.7], [s * 0.26, 0.92], [s * 0.2, 1.12], [0, 0.9]]);
  }
  pen.blob(skin, [[0, 0.88], [-0.26, 0.4], [-0.3, -0.1], [-0.18, -0.5], [0, -0.66], [0.18, -0.5], [0.3, -0.1], [0.26, 0.4]]);
  pen.arc(light(look, skin, 0.4), 0.06, 0, 0.0, 0.18, 3.4, 4.6);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.1, -0.5, 0.035);
  pen.ball(ball[0], 0, -0.92, 0.29);
  for (let i = 0; i < 3; i++) pen.form(ball[1], (c) => {
    c.moveTo(0, -0.92);
    c.arc(0, -0.92, 0.28, i * 2.094, i * 2.094 + 1.047);
    c.closePath();
  }, 0);
  pen.disc(look.pale, 0, -0.92, 0.07);
}

// ── Wagons and other things ─────────

function wagon(pen: Pen, paint: string, trim: string, kind: number) {
  const { look } = pen;
  pen.at(FALL[0] * 0.14, FALL[1] * 0.14, 1, (p) => p.flat(withAlpha(look.ink, look.night ? 0.42 : 0.28), -0.5, -0.32, 1, 0.64, 0.1));
  for (const x of [-0.32, 0.32]) for (const s of [-1, 1]) pen.box(look.ink, x - 0.1, s * 0.33 - 0.05, 0.2, 0.1, 0.03, 0);
  pen.line(deep(look, trim, 0.4), 0.05, [0.5, 0], [0.74, 0]);
  pen.box(paint, -0.5, -0.32, 1, 0.64, 0.08);
  if (kind < 0.5) {
    // An arched roof with ribs
    pen.flat(withAlpha(look.pale, 0.32), -0.5, -0.24, 1, 0.2);
    pen.flat(withAlpha(look.ink, 0.2), -0.5, 0.12, 1, 0.2);
    pen.stroke(trim, 0.04, (c) => {
      for (const x of [-0.38, -0.13, 0.13, 0.38]) {
        c.moveTo(x, -0.31);
        c.lineTo(x, 0.31);
      }
    });
  } else {
    // A raised roof with a skylight
    pen.box(trim, -0.4, -0.18, 0.8, 0.36, 0.06);
    pen.box(light(look, paint, 0.6), -0.28, -0.1, 0.24, 0.2, 0.03);
    pen.box(light(look, paint, 0.6), 0.06, -0.1, 0.24, 0.2, 0.03);
  }
  pen.ball(lerpColor(look.ink, look.pale, 0.4), -0.3, -0.24, 0.065, 0.065, 0, 0.02);
}

/** A very small car with very many clowns */
function clownCar(pen: Pen, paint: string, trim: string, suits: readonly Suit[]) {
  const { look } = pen;
  pen.at(FALL[0] * 0.13, FALL[1] * 0.13, 1, (p) => p.flat(withAlpha(look.ink, look.night ? 0.42 : 0.28), -0.42, -0.72, 0.84, 1.4, 0.24));
  for (const s of [-1, 1]) for (const y of [-0.46, 0.4]) pen.ball(look.ink, s * 0.42, y, 0.1, 0.17);
  pen.box(paint, -0.42, -0.74, 0.84, 1.42, 0.26);
  for (const s of [-1, 1]) pen.ball(near(look, 50, 0.84), s * 0.24, -0.72, 0.09, 0.07);
  pen.form(light(look, near(look, 205, 0.6), 0.6), (c) => c.roundRect(-0.32, -0.44, 0.64, 0.14, 0.05));
  pen.flat(deep(look, paint, 0.5), -0.33, -0.3, 0.66, 0.8, 0.12);
  for (const [x, y] of [[-0.2, -0.56], [0.12, -0.6]]) pen.ball(trim, x, y, 0.07, 0.07, 0, 0.02);
  for (const [i, [x, y, turn]] of ([[-0.17, 0.36, 0.3], [0.2, 0.34, -0.4], [-0.44, 0.04, -0.7], [0.46, 0.06, 0.7], [0, -0.04, 0]] as const).entries()) pen.at(x, y, 0.5, (p) => figure(p, suits[i], clownHead, [[-0.5 - (i % 2) * 0.16, -0.42], [0.5 + (i % 3) * 0.1, -0.36]], { ruff: true }), turn, false, 0.05);
}

/** Stilts are short from above; the shadow tells how tall they are */
function stiltWalker(pen: Pen, suit: Suit) {
  const { look } = pen;
  const shadow = withAlpha(look.ink, look.night ? 0.5 : 0.36);
  pen.at(0, 0, 1, (p) => {
    // Lying figure: legs, trousers, coat, arms, head and hat, in one path
    p.form(shadow, (c) => {
      for (const [x, wide] of [[-0.3, 0.05], [0.26, 0.05]]) {
        c.moveTo(x - wide, 0);
        c.lineTo(x * 0.62 - 0.09, 2.7);
        c.lineTo(x * 0.62 + 0.09, 2.7);
        c.lineTo(x + wide, 0);
        c.closePath();
      }
      c.moveTo(-0.3, 2.66);
      c.lineTo(-0.27, 3.3);
      c.lineTo(-0.86, 2.96);
      c.lineTo(-0.9, 3.06);
      c.lineTo(-0.2, 3.56);
      c.lineTo(0.2, 3.56);
      c.lineTo(0.88, 3.22);
      c.lineTo(0.84, 3.12);
      c.lineTo(0.27, 3.3);
      c.lineTo(0.3, 2.66);
      c.closePath();
      c.moveTo(-0.3, 3.86);
      c.lineTo(-0.3, 3.92);
      c.lineTo(-0.17, 3.92);
      c.lineTo(-0.18, 4.26);
      c.lineTo(0.18, 4.26);
      c.lineTo(0.17, 3.92);
      c.lineTo(0.3, 3.92);
      c.lineTo(0.3, 3.86);
      c.lineTo(0.14, 3.82);
      c.lineTo(0.1, 3.52);
      c.lineTo(-0.1, 3.52);
      c.lineTo(-0.14, 3.82);
      c.closePath();
    }, 0);
  }, Math.atan2(FALL[1], FALL[0]) - Math.PI / 2);
  for (const s of [-1, 1]) {
    pen.limb(suit.low, [[s * 0.12, 0.06], [s * 0.34, 0.2 - s * 0.22]], [0.1, 0.07]);
    pen.ball(near(look, 32, 0.5), s * 0.36, 0.2 - s * 0.24, 0.07);
  }
  figure(pen, suit, topHat, [[-0.72, -0.26], [0.74, -0.16]], { shoes: 0 });
}

const juggler = (pen: Pen, suit: Suit, balls: readonly string[]) => {
  figure(pen, suit, cap, [[-0.46, -0.52], [0.46, -0.52]]);
  for (let i = 0; i < 7; i++) {
    const [x, y] = polar(0.78, Math.PI + 0.2 + i * 0.46, 0, -0.5);
    pen.disc(withAlpha(pen.look.ink, 0.22), x + 0.16, y + 0.14, 0.12);
    pen.ball(balls[i % balls.length], x, y, 0.14);
    pen.disc(withAlpha(pen.look.pale, 0.8), x - 0.045, y - 0.05, 0.04);
  }
};

const balloons = (pen: Pen, colors: readonly string[]) => {
  for (const [i, [x, y]] of ([[0.7, -0.96], [1.06, -0.66], [0.98, -1.12], [0.62, -1.32], [1.3, -0.98]] as const).entries()) pen.line(withAlpha(pen.look.ink, 0.6), 0.025, [0.42, -0.36], [x, y + i * 0.01]);
  for (const [i, [x, y]] of ([[0.7, -0.96], [1.06, -0.66], [0.98, -1.12], [0.62, -1.32], [1.3, -0.98]] as const).entries()) {
    pen.disc(withAlpha(pen.look.ink, 0.2), x + 0.42, y + 0.38, 0.22);
    pen.ball(colors[i % colors.length], x, y, 0.24, 0.25);
    pen.disc(withAlpha(pen.look.pale, 0.75), x - 0.08, y - 0.09, 0.06, 0.04, -0.7);
  }
};

function popcornCart(pen: Pen, paint: string, trim: string, suit: Suit) {
  const { look } = pen;
  pen.at(FALL[0] * 0.12, FALL[1] * 0.12, 1, (p) => p.flat(withAlpha(look.ink, look.night ? 0.42 : 0.28), -0.5, -0.4, 1, 0.8, 0.06));
  for (const s of [-1, 1]) pen.box(look.ink, s * 0.52 - 0.06, -0.2, 0.12, 0.42, 0.04, 0);
  for (let i = 0; i < 6; i++) pen.flat(i % 2 ? look.pale : paint, -0.5 + i / 6, -0.4, 1 / 6, 0.8);
  pen.form(withAlpha(look.pale, 0), (c) => c.roundRect(-0.5, -0.4, 1, 0.8, 0.05), 0.04, deep(look, paint, 0.6));
  pen.box(deep(look, paint, 0.45), -0.3, -0.24, 0.6, 0.48, 0.05);
  for (let i = 0; i < 18; i++) {
    const [x, y] = polar(0.22 * Math.sqrt((i + 0.4) / 18), i * 2.4);
    pen.ball(light(look, near(look, 50, 0.84), 0.4), x * 1.2, y, 0.062, 0.055, i, 0.014);
  }
  pen.line(trim, 0.05, [-0.38, 0.4], [-0.38, 0.62]);
  pen.line(trim, 0.05, [0.38, 0.4], [0.38, 0.62]);
  pen.line(trim, 0.06, [-0.42, 0.62], [0.42, 0.62]);
  pen.at(0, 0.86, 0.6, (p) => figure(p, suit, cap, [[-0.42, -0.4], [0.42, -0.4]]));
}

// scheme-mode: semantic — bg tints the field, all hues sew the tents, the palest colour is the second stripe
export const circusTentTops: PatternGenerator = {
  name: 'circus-tent-tops',
  displayName: 'Circus Tent Tops',
  description:
    'A travelling circus seen from the sky. Striped big tops with many corners, scalloped rims and pennants stand among wagon circles, sawdust rings, horses, elephants with buckets, a lion on a picnic rug, clowns in a tiny car, a rope walker and a stilt walker with a very long shadow.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tentSize = getParam(options, paramDefs, 'tentSize');
    const stripes = getParam(options, paramDefs, 'stripes');
    const performers = getParam(options, paramDefs, 'performers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 6);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const one = look.single;
    const grass = one ? lerpColor(bg, night ? pale : ink, night ? 0.12 : 0.24) : lerpColor(night ? bg : pale, near(look, 115, night ? 0.5 : 0.62), night ? 0.36 : 0.5);
    const sand = one ? lerpColor(bg, night ? pale : ink, night ? 0.24 : 0.09) : lerpColor(night ? bg : pale, near(look, 40, night ? 0.6 : 0.74), night ? 0.36 : 0.42);
    const reds = near(look, 4, night ? 0.56 : 0.5);
    const golds = near(look, 48, 0.8);
    const rope = night ? lerpColor(ink, pale, 0.6) : lerpColor(ink, pale, 0.34);

    // The field shrinks more slowly than the control grows and stops at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 72));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0035);

    // ── Places: tents on a triangle grid, performers where three of them leave room
    const pitch = 0.56;
    const row0 = pitch * 0.866;
    const slide: Dot = [(scene[0] - 0.5) * pitch, (scene[1] - 0.5) * row0];
    const cellAt = (row: number, col: number): Dot => {
      const own = rolls(place(1, row, col), 2);
      return [(col + (row & 1) * 0.5) * pitch + slide[0] + (own[0] - 0.5) * 0.06, row * row0 + slide[1] + (own[1] - 0.5) * 0.06];
    };
    const seen = (x: number, y: number, r: number) => Math.abs(x) < w + r && Math.abs(y) < h + r;
    const cells: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = Math.floor(-h / row0) - 3; row <= h / row0 + 3; row++) for (let col = Math.floor(-w / pitch) - 3; col <= w / pitch + 3; col++) {
      const [x, y] = cellAt(row, col);
      // Ropes and bunting come from tents far outside the picture
      if (seen(x, y, 1)) cells.push({ row, col, x, y });
    }
    /** The two gaps to the right of a cell, below and above */
    const gapAt = (row: number, col: number, side: 0 | 1): Dot => {
      const [a, b] = [cellAt(row, col), cellAt(row, col + 1)];
      const c = cellAt(row + (side ? -1 : 1), col + (row & 1));
      return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
    };
    const typeOf = (row: number, col: number): 'tent' | 'wagons' | 'ring' => {
      const roll = place(2, row, col)();
      const turn = (((col - row * 2 + Math.floor(scene[3] * 5)) % 5) + 5) % 5;
      return turn === 0 ? 'wagons' : turn === 3 && roll < 0.8 ? 'ring' : 'tent';
    };

    // ── Field and trodden paths
    pen.flat(grass, -w, -h, w * 2, h * 2);
    const tuft = 0.085;
    for (let row = Math.floor(-h / tuft) - 1; row * tuft < h + tuft; row++) for (let k = Math.floor(-w / tuft) - 1; k * tuft < w + tuft; k++) {
      const own = rolls(place(3, row, k), 4);
      const [x, y] = [(k + own[0]) * tuft, (row + own[1]) * tuft];
      pen.stroke(own[2] < 0.5 ? deep(look, grass, 0.22) : light(look, grass, night ? 0.16 : 0.42), 0.004, (c) => {
        for (const dx of [-0.007, 0, 0.007]) {
          c.moveTo(x + dx * 0.4, y);
          c.lineTo(x + dx, y - 0.012 - own[3] * 0.006);
        }
      });
      if (own[3] > 0.93) pen.disc(own[2] < 0.5 ? pale : golds, x + 0.02, y, 0.005);
    }
    for (const [color, wide] of [[deep(look, sand, 0.14), 0.106], [sand, 0.094]] as const) pen.stroke(color, wide, (c) => {
      for (const { row, col } of cells) {
        const [down, up] = [gapAt(row, col, 0), gapAt(row, col, 1)];
        const links: Dot[] = [up, gapAt(row + 1, col + (row & 1) - 1, 1), gapAt(row + 1, col + (row & 1), 1)];
        for (const [i, to] of links.entries()) {
          const mid = between(down, to, 0.5);
          const own = rolls(place(4, row, col, i), 3);
          if (own[2] > 0.74) continue;
          c.moveTo(...down);
          c.quadraticCurveTo(mid[0] + (own[0] - 0.5) * 0.13, mid[1] + (own[1] - 0.5) * 0.13, ...to);
        }
      }
    });
    pen.form(sand, (c) => {
      for (const { row, col } of cells) for (const side of [0, 1] as const) {
        const [x, y] = gapAt(row, col, side);
        const r = 0.066 + place(10, row, col, side)() * 0.03;
        c.moveTo(x + r, y);
        c.ellipse(x, y, r, r * 0.9, 0, 0, TAU);
      }
    }, 0);
    // Sawdust, straw and footprints
    for (const { row, col } of cells) for (const side of [0, 1] as const) {
      const [x, y] = gapAt(row, col, side);
      if (!seen(x, y, 0.2)) continue;
      const own = rolls(place(5, row, col, side), 24);
      pen.stroke(deep(look, sand, 0.24), 0.004, (c) => {
        for (let i = 0; i < 12; i++) {
          const [px, py] = polar(0.03 + own[i] * 0.11, own[i + 12] * TAU, x, y);
          c.moveTo(px, py);
          c.lineTo(px + 0.007, py + 0.003);
        }
      });
    }

    const suitOf = (own: readonly number[]): Suit => {
      const skin = pick(look.skins, own[0]);
      const top = distinct(skin, [pick(brights, own[1]), pick(brights, own[2]), pale], 80);
      return { skin, hair: pick(look.hairs, own[3]), top, low: distinct(top, [pick(brights, own[4]), pale, ink], 80), trim: distinct(top, [pick(brights, own[5]), pale, golds], 80) };
    };
    const clownOf = (own: readonly number[]): Suit => ({ ...suitOf(own), hair: own[3] < 0.5 ? near(look, 20, 0.6) : pick(brights, own[3]) });
    const shadowOf = (x: number, y: number, r: number, long = 1) => pen.disc(withAlpha(ink, night ? 0.42 : 0.28), x + FALL[0] * r * 0.5 * long, y + FALL[1] * r * 0.5 * long, r * (0.7 + long * 0.2), r * 0.5, Math.atan2(FALL[1], FALL[0]));
    const person = (x: number, y: number, size: number, turn: number, suit: Suit, crown: Crown, hands: readonly [Dot, Dot], more?: { shoes?: number; ruff?: boolean }) => {
      shadowOf(x, y, size * 0.62);
      pen.at(x, y, size, (p) => figure(p, suit, crown, hands, more), turn, false, 0.03);
    };
    const CROWNS = [plainHead, cap, plaits, topHat, plainHead];

    // ── Rings and wagon circles lie on the ground
    const base = 0.2 * tentSize;
    for (const { row, col, x, y } of cells) {
      const type = typeOf(row, col);
      if (type === 'tent' || !seen(x, y, 0.42)) continue;
      const own = rolls(place(6, row, col), 40);
      if (type === 'ring') {
        const r = base * 0.98;
        const [curbA, curbB] = [pick([reds, ...brights], own[0]), distinct(pick([reds, ...brights], own[0]), [pale, golds], 80)];
        pen.disc(withAlpha(ink, night ? 0.4 : 0.24), x + 0.012, y + 0.011, r * 1.04);
        pen.ball(curbA, x, y, r, r, 0, 0.006);
        for (let i = 0; i < 14; i += 2) pen.form(curbB, (c) => {
          c.arc(x, y, r * 0.99, (i * TAU) / 14, ((i + 1) * TAU) / 14);
          c.arc(x, y, r * 0.8, ((i + 1) * TAU) / 14, (i * TAU) / 14, true);
          c.closePath();
        }, 0);
        const dust = light(look, sand, night ? 0.1 : 0.3);
        pen.ball(dust, x, y, r * 0.84, r * 0.84, 0, 0.005);
        pen.at(x, y, r * 0.62, (p) => {
          p.poly(lerpColor(dust, golds, 0.55), Array.from({ length: 16 }, (_, k): Dot => polar(k % 2 ? 0.45 : 1, k * 0.3927 + own[1])), 0);
          p.disc(lerpColor(dust, curbA, 0.5), 0, 0, 0.3);
        });
        const act = own[2];
        if (act < 0.36) {
          // Elephants pour water over each other
          for (const [i, a] of [0, Math.PI].entries()) {
            const turn = a + own[3] * TAU;
            const [ex, ey] = polar(r * 0.4, turn, x, y);
            shadowOf(ex, ey, r * 0.42, 0.8);
            pen.at(ex, ey, r * 0.38, (p) => {
              elephant(p, pick(brights, own[4 + i]), distinct(pick(brights, own[4 + i]), [golds, pale], 80), [[0.12, -1.06], [0.4, -1.26], [0.72, -1.14], [0.8, -0.9]]);
              splash(p, 0.8, -0.96, 0.62, 1.1);
            }, turn + Math.PI * 0.62, false, 0.035);
          }
          pen.at(...polar(r * 0.52, own[3] * TAU + 1.6, x, y), r * 0.17, (p) => bucket(p, 0, 0, 1, reds), 0, false, 0.09);
        } else if (act < 0.7) {
          // Horses trot round the ring
          for (let i = 0; i < 3; i++) {
            const a = own[3] * TAU + (i * TAU) / 3;
            const [zx, zy] = polar(r * 0.55, a, x, y);
            shadowOf(zx, zy, r * 0.32, 0.8);
            pen.at(zx, zy, r * 0.33, (p) => horse(p, pick(brights, own[5 + i]), (own[8] + i * 0.36) % 1), a + Math.PI, false, 0.035);
          }
          person(x, y, r * 0.42, own[4] * TAU, { ...suitOf(own.slice(10)), top: reds }, topHat, [[-0.6, -0.3], [0.62, -0.42]]);
        } else {
          // Clowns with a cake, a seal in a paddling pool
          pen.at(x - r * 0.26, y + r * 0.2, r * 0.42, (p) => {
            const water = light(look, near(look, 205, 0.6), 0.25);
            p.ball(golds, 0, 0, 1);
            p.ball(water, 0, 0, 0.82, 0.82, 0, 0.02);
            p.at(0, 0.12, 0.72, (q) => seal(q, [reds, pale]), -0.7);
            p.arc(light(look, water, 0.7), 0.04, 0, 0, 0.7, 0.4, 1.5);
          }, 0, false, 0.03);
          person(x + r * 0.42, y - r * 0.2, r * 0.46, -2.0, clownOf(own.slice(10)), clownHead, [[-0.5, -0.5], [0.5, -0.5]], { shoes: 0.24, ruff: true });
          person(x + r * 0.2, y + r * 0.52, r * 0.44, -0.9, clownOf(own.slice(18)), clownHead, [[-0.7, -0.1], [0.5, -0.56]], { shoes: 0.24, ruff: true });
          for (let i = 0; i < 6; i++) pen.disc(pick(brights, own[26 + i]), ...polar(r * (0.3 + own[32 + i] * 0.45), own[20 + i] * TAU, x, y), 0.006);
        }
      } else {
        // Wagons round a fire
        const r = base * 0.98;
        pen.disc(sand, x, y, r * 0.98);
        const n = 6 + Math.floor(own[0] * 2);
        for (let i = 0; i < n; i++) {
          const a = own[1] * TAU + (i * TAU) / n;
          const [wx, wy] = polar(r * 0.88, a, x, y);
          const paint = pick(brights, (own[2] + i * 0.29) % 1);
          pen.at(wx, wy, r * 0.62, (p) => {
            const back = a + Math.PI / 2;
            // The shadow has to fall the same way for every wagon
            const [sx, sy] = [FALL[0] * Math.cos(-back) - FALL[1] * Math.sin(-back), FALL[0] * Math.sin(-back) + FALL[1] * Math.cos(-back)];
            p.flat(withAlpha(ink, night ? 0.42 : 0.28), -0.5 + sx * 0.13, -0.32 + sy * 0.13, 1, 0.64, 0.1);
            wagon(p, paint, distinct(paint, [pick(brights, own[3 + i]), pale, golds], 80), own[10 + i]);
          }, a + Math.PI / 2, false, 0.03);
        }
        // Fire, washing and company
        pen.at(x, y, r * 0.2, (p) => {
          for (let i = 0; i < 8; i++) p.ball(lerpColor(ink, pale, 0.5), ...polar(0.86, i * 0.785), 0.24, 0.2, i, 0.07);
          for (const t of [0.3, 1.4, 2.5]) p.at(0, 0, 1, (q) => q.box(near(look, 24, 0.36), -0.62, -0.1, 1.24, 0.2, 0.06, 0.05), t);
          p.blob(reds, [[0, -0.8], [0.34, -0.2], [0.5, 0.2], [0, 0.46], [-0.5, 0.2], [-0.3, -0.3]], 0.05);
          p.blob(golds, [[0.04, -0.42], [0.22, 0.0], [0, 0.3], [-0.24, 0.04]], 0);
        }, 0, false, 0.05);
        for (let i = 0; i < 3; i++) {
          const a = own[1] * TAU + 0.5 + i * 2.1;
          const [px, py] = polar(r * 0.42, a, x, y);
          if (i < 2 || own[20] < 0.5) person(px, py, r * 0.32, a - Math.PI / 2, suitOf(own.slice(21 + i * 5)), CROWNS[Math.floor(own[17 + i] * 5)], [[-0.3, -0.5], [0.3, -0.5]]);
          else {
            shadowOf(px, py, r * 0.22, 0.6);
            pen.at(px, py, r * 0.25, (p) => lion(p), a - Math.PI / 2, false, 0.035);
          }
        }
      }
    }

    // ── Who meets where the paths cross
    for (const { row, col } of cells) for (const side of [0, 1] as const) {
      const [x, y] = gapAt(row, col, side);
      if (!seen(x, y, 0.42)) continue;
      const own = rolls(place(7, row, col, side), 44);
      if (own[0] > performers * 1.02) {
        // Nobody here: a bale of straw
        pen.at(x, y, 0.034, (p) => {
          const straw = near(look, 46, 0.74);
          p.flat(withAlpha(ink, 0.26), -0.8, -0.3, 2, 1.1, 0.1);
          p.box(straw, -1, -0.6, 2, 1.2, 0.12, 0.1);
          p.stroke(deep(look, straw, 0.4), 0.09, (c) => {
            for (const sx of [-0.4, 0.4]) {
              c.moveTo(sx, -0.6);
              c.lineTo(sx, 0.6);
            }
          });
        }, own[1] * 3);
        continue;
      }
      const act = (((col * 2 + row * 5 + side * 3 + Math.floor(scene[4] * 9)) % 9) + 9) % 9;
      const turn = own[2] * TAU;
      if (act === 0) {
        shadowOf(x, y, 0.066, 0.9);
        pen.at(x, y, 0.058, (p) => {
          const cloth = pick(brights, own[3]);
          bucket(p, 0.62, -1.24, 0.3, distinct(grass, [reds, golds], 80));
          elephant(p, cloth, distinct(cloth, [golds, pale], 80), [[0.02, -1.04], [0.14, -1.26], [0.34, -1.34], [0.56, -1.24]]);
        }, turn, false, 0.035);
      } else if (act === 1) pen.at(x, y, 0.108, (p) => clownCar(p, pick(brights, own[3]), distinct(pick(brights, own[3]), [pale, golds], 80), [0, 1, 2, 3, 4].map((i) => clownOf(own.slice(4 + i * 6)))), Math.round(own[2] * 2 - 1) * 0.5 - 0.4, false, 0.022);
      else if (act === 2) pen.at(x - 0.03, y - 0.03, 0.076, (p) => stiltWalker(p, suitOf(own.slice(3))), 0, false, 0.03);
      else if (act === 3) {
        shadowOf(x, y, 0.05);
        pen.at(x, y, 0.08, (p) => juggler(p, suitOf(own.slice(3)), [reds, golds, pick(brights, own[9]), pale]), (own[2] - 0.5) * 1.4, false, 0.03);
      } else if (act === 4) pen.at(x, y, 0.1, (p) => popcornCart(p, reds, distinct(sand, [ink, pale]), suitOf(own.slice(3))), (own[2] - 0.5) * 0.9, false, 0.028);
      else if (act === 5) {
        // A horse out for a walk, a child beside it
        shadowOf(x, y, 0.058, 0.8);
        pen.at(x, y, 0.056, (p) => horse(p, pick(brights, own[3]), own[1]), turn, false, 0.035);
        const [px, py] = polar(0.062, turn, x, y);
        person(px, py, 0.056, turn, suitOf(own.slice(4)), plaits, [[-0.6, -0.1], [0.3, -0.5]]);
      } else if (act === 6) {
        // Balloons
        shadowOf(x, y, 0.05);
        pen.at(x, y, 0.076, (p) => {
          figure(p, suitOf(own.slice(3)), topHat, [[-0.5, -0.3], [0.42, -0.36]]);
          balloons(p, [reds, golds, ...brights]);
        }, (own[2] - 0.7) * 1.2, false, 0.03);
        person(x - 0.075, y - 0.03, 0.05, 1.3, suitOf(own.slice(10)), plaits, [[-0.3, -0.56], [0.4, -0.6]]);
      } else if (act === 7) {
        // A lion on a picnic rug
        pen.at(x, y, 0.09, (p) => {
          const rug = pick(brights, own[3]);
          p.box(light(look, rug, 0.5), -0.8, -0.72, 1.6, 1.44, 0.06);
          for (let i = 0; i < 4; i++) {
            p.flat(withAlpha(rug, 0.5), -0.8 + i * 0.4, -0.72, 0.2, 1.44);
            p.flat(withAlpha(rug, 0.5), -0.8, -0.72 + i * 0.36, 1.6, 0.18);
          }
          p.at(-0.14, 0.02, 0.6, (q) => lion(q), 0.4, false, 0.04);
          p.ball(pale, 0.5, 0.3, 0.2);
          p.ball(near(look, 345, 0.66), 0.5, 0.3, 0.13);
          p.disc(reds, 0.5, 0.27, 0.05);
        }, (own[2] - 0.5) * 1.2, false, 0.028);
      } else for (let i = 0; i < 3; i++) {
        // Visitors
        const [px, py] = polar(0.052, turn + i * 2.1, x, y);
        person(px, py, i === 2 ? 0.052 : 0.07, turn + (own[4 + i] - 0.5) * 1.6, suitOf(own.slice(8 + i * 6)), CROWNS[Math.floor(own[28 + i] * 5)], [[-0.5, -0.3 + own[32] * 0.6], [0.5, 0.2 - own[33] * 0.6]]);
      }
    }

    // ── Tents
    const fine = Math.round(1 + stripes * 3);
    const walk = Math.floor(scene[2] * TENTS.length);
    const spots: { row: number; col: number; peak: Dot }[] = [];
    for (const { row, col, x, y } of cells) {
      if (typeOf(row, col) !== 'tent') continue;
      const own = rolls(place(8, row, col), 14);
      const tent = TENTS[(((col * 3 + row * 5 + walk) % TENTS.length) + TENTS.length) % TENTS.length];
      const main = own[0] < 0.4 ? reds : pick(brights, own[1]);
      const second = own[2] < 0.66 ? pale : distinct(main, [pick(brights, own[3]), golds, pale], 90);
      const third = distinct(main, [pick(brights, own[4]), golds, ink], 90);
      const wide = tent.peaks.length === 2 || tent.peaks.length === 3;
      const slots = tent.poles.length;
      // A tent with few poles needs more stripes on each side
      const each = Math.max(1, Math.round((fine * 12) / slots));
      const colors = own[2] >= 0.86 ? [main, pale, third, pale] : [main, second];
      const per = colors.length === 2 && (slots * each) % 2 ? each + 1 : each;
      const turn = wide ? (own[6] - 0.5) * 0.7 + (own[7] < 0.35 ? Math.PI / 2.6 : 0) : own[6] * TAU;
      const size = base * (0.96 + own[8] * 0.12);
      if (seen(x, y, 0.42)) pen.at(x, y, size, (p) => drawTent(p, tent, { stripes: colors, hem: distinct(main, [third, golds], 60), flag: distinct(main, [pick(brights, own[9]), golds, reds], 70), rope, fine: per, extra: own[10] }, turn), 0, false, 0.02);
      const [px, py] = tent.peaks[tent.peaks.length - 1];
      spots.push({ row, col, peak: [x + (px * Math.cos(turn) - py * Math.sin(turn)) * size, y + (px * Math.sin(turn) + py * Math.cos(turn)) * size] });
    }

    // ── Bunting from mast to mast, and somebody on a rope
    for (const { row, col, peak } of spots) {
      for (const [i, [dr, dc]] of ([[0, 1], [1, row & 1]] as const).entries()) {
        const other = spots.find((spot) => spot.row === row + dr && spot.col === col + dc);
        const own = rolls(place(9, row, col, i), 14);
        if (!other) continue;
        const [a, b] = [peak, other.peak];
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        if (own[0] < 0.42) {
          const mid = between(a, b, 0.5);
          pen.line(withAlpha(ink, night ? 0.4 : 0.2), 0.005, [a[0] + 0.075, a[1] + 0.066], [b[0] + 0.075, b[1] + 0.066]);
          pen.line(night ? light(look, rope, 0.4) : deep(look, rope, 0.3), 0.0065, a, b);
          const [sx, sy] = [mid[0] + 0.082, mid[1] + 0.072];
          pen.at(sx, sy, 0.076, (p) => {
            p.form(withAlpha(ink, night ? 0.44 : 0.3), (c) => {
              c.ellipse(0, 0, 0.5, 0.3, 0, 0, TAU);
              c.rect(-1.5, -0.42, 3, 0.07);
            }, 0);
          }, angle + Math.PI / 2);
          pen.at(mid[0], mid[1], 0.076, (p) => {
            const suit = suitOf(own.slice(2));
            figure(p, suit, own[9] < 0.5 ? plaits : topHat, [[-0.62, -0.36], [0.62, -0.36]], { shoes: 0.08 });
            p.line(deep(look, golds, 0.55), 0.1, [-1.56, -0.4], [1.56, -0.4]);
            p.line(golds, 0.055, [-1.56, -0.4], [1.56, -0.4]);
            for (const s of [-1, 1]) {
              p.ball(reds, s * 1.56, -0.4, 0.1);
              p.ball(suit.skin, s * 0.62, -0.4, 0.09, 0.08);
            }
          }, angle + Math.PI / 2, false, 0.03);
        } else {
          const sag = 0.035;
          const curve = edgeOf(a, b, -sag, [(a[0] + b[0]) / 2 - Math.sin(angle), (a[1] + b[1]) / 2 + Math.cos(angle)]);
          const n = 13;
          pen.stroke(rope, 0.0045, (c) => {
            for (let k = 0; k <= n; k++) c.lineTo(...curve(k / n));
          });
          for (let k = 1; k < n; k++) {
            const [p, q] = [curve((k - 0.3) / n), curve((k + 0.3) / n)];
            const mid = curve(k / n);
            pen.poly(pick([reds, golds, pale, ...brights], (k * 0.381 + own[1]) % 1), [p, q, [mid[0] + 0.012, mid[1] + 0.03]], 0.0035);
          }
        }
      }
    }
    ctx.restore();
  },
};
