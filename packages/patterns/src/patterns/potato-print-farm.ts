import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, paintBlend, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'printSize', label: 'Print Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkAmount', label: 'Ink Amount (thin to thick)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'farmLife', label: 'Farm Life', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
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

// ── Forms that are easy to cut from a potato ─────────

type Form = readonly Dot[];
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0, from = 0, to = TAU): Form => {
  const count = Math.round(((to - from) / TAU) * 26);
  return Array.from({ length: to - from >= TAU ? count : count + 1 }, (_, i): Dot => {
    const a = from + (i / count) * (to - from);
    const [dx, dy] = [Math.cos(a) * rx, Math.sin(a) * ry];
    return [x + dx * Math.cos(turn) - dy * Math.sin(turn), y + dx * Math.sin(turn) + dy * Math.cos(turn)];
  });
};
const box = (x: number, y: number, w: number, h: number): Form => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
/** A half moon with its flat side down, before it is turned */
const half = (x: number, y: number, r: number, turn = 0, flat = 1): Form => oval(x, y, r, r * flat, turn, Math.PI, TAU);
/** A bar between two points */
const bar = ([x0, y0]: Dot, [x1, y1]: Dot, w: number): Form => {
  const long = Math.hypot(x1 - x0, y1 - y0) || 1;
  const [nx, ny] = [(-(y1 - y0) / long) * w * 0.5, ((x1 - x0) / long) * w * 0.5];
  return [[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]];
};
/** A leaf or a feather: pointed at both ends */
const leaf = (x: number, y: number, long: number, wide: number, turn: number): Form =>
  Array.from({ length: 12 }, (_, i): Dot => {
    const t = i < 6 ? i / 6 : 2 - i / 6;
    const [dx, dy] = [t * long, Math.sin(t * Math.PI) * wide * (i < 6 ? -0.5 : 0.5)];
    return [x + dx * Math.cos(turn) - dy * Math.sin(turn), y + dx * Math.sin(turn) + dy * Math.cos(turn)];
  });
const wedge = (x: number, y: number, near: number, far: number, wide: number, turn: number): Form => [
  [x + Math.cos(turn - wide / near / 2) * near, y + Math.sin(turn - wide / near / 2) * near],
  [x + Math.cos(turn) * far, y + Math.sin(turn) * far],
  [x + Math.cos(turn + wide / near / 2) * near, y + Math.sin(turn + wide / near / 2) * near],
];

// ── The press ─────────

/** Paints with one name per ink, so that a picture has few colours */
interface Inks {
  dark: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  pink: string;
  brown: string;
  cream: string;
}

class Press {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    readonly inks: Inks,
    /** Pixels per unit */
    readonly pixel: number,
    /** 0 is nearly dry, 1 drips */
    readonly amount: number,
    readonly own: Rand,
    /** Size of a unit against the whole farm, so that the grain of the ink stays the same */
    readonly scale = 1,
  ) {}
  at(x: number, y: number, size: number, draw: (press: Press) => void, turn = 0, mirror = false) {
    const { ctx, look, inks, pixel, amount, own, scale } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Press(ctx, look, inks, pixel * size, amount, own, scale * size));
    ctx.restore();
  }
  /** Knife marks: long edges get corners, and every corner is a little off */
  private cut(form: Form): Dot[] {
    const { own, scale } = this;
    const [step, off] = [0.055 / scale, 0.0034 / scale];
    return form.flatMap((from, i): Dot[] => {
      const to = form[(i + 1) % form.length];
      const parts = Math.max(1, Math.min(9, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / step)));
      return Array.from({ length: parts }, (_, k): Dot => {
        const [x, y] = between(from, to, k / parts);
        return [x + (own() - 0.5) * 2 * off, y + (own() - 0.5) * 2 * off];
      });
    });
  }
  /**
   * One print: colour that mixes with what lies below, spots that the ink missed,
   * and a thick edge where it was squeezed out.
   */
  stamp(color: string, form: Form, over = false, clean = false) {
    const { ctx, look, own, pixel, amount, scale } = this;
    const edge = this.cut(form);
    const [xs, ys] = [edge.map((p) => p[0]), edge.map((p) => p[1])];
    const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const [w, h] = [x1 - x0, y1 - y0];
    ctx.save();
    if (!over) ctx.globalCompositeOperation = paintBlend(color, look.bg);
    ctx.beginPath();
    for (const point of edge) ctx.lineTo(...point);
    ctx.closePath();
    // Ink misses more in one corner than elsewhere
    const [cx, cy] = [x0 + own() * w, y0 + own() * h];
    const thin = 1.12 - amount;
    const count = clean ? 0 : Math.min(70, Math.floor(w * h * scale * scale * 2600 * thin));
    for (let i = 0; i < count; i++) {
      const [a, b, size, corner] = [own(), own(), own() ** 3, own()];
      const [hx, hy] = corner < 0.55 ? [cx + (a - 0.5) * w * 0.6, cy + (b - 0.5) * h * 0.6] : [x0 + a * w, y0 + b * h];
      const r = ((0.0011 + size * 0.0062) * (0.6 + thin * 0.8)) / scale;
      if (r * pixel < 0.45) continue;
      const turn = a * 9;
      for (let k = 0; k < 5; k++) {
        const spot = polar(r * (k % 2 ? 0.75 : 1.2), turn - (k / 5) * TAU, hx, hy);
        if (k) ctx.lineTo(...spot);
        else ctx.moveTo(...spot);
      }
      ctx.closePath();
    }
    ctx.fillStyle = color;
    ctx.fill('evenodd');
    ctx.globalCompositeOperation = 'source-over';
    const rim = Math.min(0.0075 / scale, Math.min(w, h) * 0.13) * (0.45 + amount * 0.8);
    if (rim * pixel > 0.5) {
      const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
      const inner = (value: number, middle: number, size: number) => middle + (value - middle) * (1 - rim / Math.max(size, rim * 2));
      ctx.beginPath();
      for (const [x, y] of edge) ctx.lineTo(inner(x, mx, w), inner(y, my, h));
      ctx.closePath();
      ctx.lineWidth = rim;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = withAlpha(lerpColor(color, look.night ? look.pale : look.ink, 0.42), 0.55);
      ctx.stroke();
    }
    ctx.restore();
  }
  /** A place that was cut out: an eye, a window, a gap between boards */
  hole(form: Form, base: string) {
    const { ctx, look } = this;
    ctx.fillStyle = contrastingColor(base, [look.bg, look.night ? look.pale : look.ink, look.pale], 2.2);
    ctx.beginPath();
    for (const point of this.cut(form)) ctx.lineTo(...point);
    ctx.closePath();
    ctx.fill();
  }
  eye(x: number, y: number, r: number, base: string) {
    const { look } = this;
    this.dot(x, y, r, contrastingColor(base, [look.bg, look.night ? look.pale : look.ink, look.pale], 2.2));
  }
  /** A smile, or a line cut with the tip of the knife */
  smile(x: number, y: number, r: number, color: string, width = r * 0.34) {
    const { ctx, pixel } = this;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.beginPath();
    ctx.arc(x, y, r, 0.16 * Math.PI, 0.84 * Math.PI);
    ctx.stroke();
  }
  dot(x: number, y: number, r: number, color: string) {
    const { ctx, pixel } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(r, 0.8 / pixel), 0, TAU);
    ctx.fill();
  }
  /** The end of a carrot: a round print with a ring and a star inside */
  carrot(color: string, x: number, y: number, r: number) {
    this.stamp(color, oval(x, y, r));
    const { ctx, look } = this;
    ctx.strokeStyle = look.bg;
    ctx.lineWidth = Math.max(r * 0.1, 0.8 / this.pixel);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.58, 0, TAU);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + 0.2;
      ctx.moveTo(...polar(r * 0.2, a, x, y));
      ctx.lineTo(...polar(r * 0.44, a, x, y));
    }
    ctx.stroke();
  }
  /** A finger that was not washed */
  finger(color: string, x: number, y: number, r: number, turn: number) {
    const { ctx, pixel, own } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(r, r);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.115, 0.7 / (pixel * r));
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const k = 0.16 + i * 0.155;
      const [from, to] = [Math.PI * (1.02 - own() * 0.1), Math.PI * (1.98 + own() * 0.1)];
      ctx.moveTo(Math.cos(from) * k * 0.8, 0.1 + Math.sin(from) * k * 1.15);
      ctx.ellipse(0, 0.1, k * 0.8, k * 1.15, 0, from, to);
      ctx.moveTo(k * 0.8, 0.12 + i * 0.05);
      ctx.quadraticCurveTo(k * 0.62, 0.62 + k * 0.4, -k * 0.2, 0.52 + k * 0.52);
    }
    ctx.stroke();
    ctx.restore();
  }
}

// ── Prints. Each stands on y = 0 and is about one unit wide or high. ─────────

type Motif = (p: Press) => void;

const legs = (p: Press, color: string, xs: readonly number[], top: number, w: number, hoof?: string) => {
  for (const x of xs) {
    p.stamp(color, [[x - w / 2, top], [x + w / 2, top], [x + w * 0.4, 0], [x - w * 0.4, 0]]);
    if (hoof) p.stamp(hoof, box(x - w * 0.5, -0.05, w, 0.05));
  }
};

const cow = (coat: keyof Inks, spots: keyof Inks): Motif => (p) => {
  const [body, dark] = [p.inks[coat], p.inks[spots]];
  legs(p, body, [-0.24, -0.1, 0.18, 0.31], -0.3, 0.085, p.inks.dark);
  p.stamp(p.inks.pink, half(0.14, -0.27, 0.09, Math.PI));
  p.stamp(body, oval(0.04, -0.45, 0.37, 0.205));
  p.stamp(body, bar([0.4, -0.52], [0.49, -0.24], 0.03));
  p.stamp(dark, oval(0.5, -0.2, 0.035, 0.055));
  for (const [x, y, rx, ry, a] of [[-0.08, -0.52, 0.1, 0.075, 0.4], [0.2, -0.42, 0.12, 0.08, -0.5], [0.08, -0.33, 0.05, 0.035, 0]]) p.stamp(dark, oval(x, y, rx, ry, a), true);
  for (const s of [-1, 1]) p.stamp(p.inks.yellow, [[-0.4 + s * 0.05, -0.76], [-0.4 + s * 0.13, -0.88], [-0.4 + s * 0.11, -0.72]]);
  p.stamp(dark, leaf(-0.32, -0.7, 0.16, 0.08, 0.15));
  p.stamp(body, oval(-0.4, -0.62, 0.125, 0.165, 0.35), true);
  p.stamp(p.inks.pink, oval(-0.455, -0.51, 0.1, 0.07, 0.3), true);
  p.eye(-0.44, -0.66, 0.022, body);
  p.eye(-0.35, -0.64, 0.022, body);
  for (const dx of [-0.035, 0.035]) p.eye(-0.455 + dx, -0.51, 0.011, p.inks.pink);
};

const pig: Motif = (p) => {
  const { pink, dark } = p.inks;
  legs(p, pink, [-0.2, -0.08, 0.16, 0.28], -0.2, 0.09, dark);
  p.stamp(pink, oval(0.04, -0.34, 0.34, 0.22));
  p.stamp(pink, oval(0.42, -0.42, 0.05, 0.06, 0, 0.4, 5.6));
  for (const s of [-1, 1]) p.stamp(pink, [[-0.34 + s * 0.05, -0.5], [-0.34 + s * 0.13, -0.68], [-0.34 + s * 0.17, -0.48]]);
  p.stamp(pink, oval(-0.34, -0.42, 0.165, 0.155), true);
  p.stamp(p.inks.red, oval(-0.4, -0.38, 0.075, 0.06), true);
  for (const s of [-1, 1]) {
    p.eye(-0.4 + s * 0.028, -0.38, 0.013, p.inks.red);
    p.eye(-0.36 + s * 0.075, -0.48, 0.019, pink);
  }
};

const sheep = (coat: keyof Inks): Motif => (p) => {
  const [wool, dark] = [p.inks[coat], p.inks.dark];
  legs(p, dark, [-0.17, -0.06, 0.16, 0.26], -0.2, 0.055);
  for (const [x, y, r] of [[-0.18, -0.34, 0.14], [0.02, -0.28, 0.15], [0.22, -0.33, 0.14], [-0.1, -0.48, 0.14], [0.12, -0.49, 0.15], [0.32, -0.42, 0.1]]) p.carrot(wool, x, y, r);
  p.stamp(dark, leaf(-0.26, -0.5, 0.15, 0.07, 0.3), true);
  p.stamp(dark, oval(-0.33, -0.44, 0.09, 0.14, 0.3), true);
  p.carrot(wool, -0.28, -0.6, 0.075);
  p.eye(-0.36, -0.47, 0.016, dark);
  p.eye(-0.29, -0.46, 0.016, dark);
};

const horse: Motif = (p) => {
  const { brown, dark, yellow } = p.inks;
  legs(p, brown, [-0.18, -0.06, 0.2, 0.31], -0.34, 0.075, dark);
  p.stamp(brown, oval(0.06, -0.47, 0.32, 0.165));
  p.stamp(brown, [[-0.28, -0.46], [-0.06, -0.58], [-0.22, -0.92], [-0.36, -0.86]], true);
  p.stamp(brown, oval(-0.42, -0.84, 0.17, 0.08, -0.5), true);
  for (const x of [-0.3, -0.22]) p.stamp(brown, [[x - 0.03, -0.92], [x + 0.01, -1.06], [x + 0.05, -0.9]]);
  for (let i = 0; i < 5; i++) p.stamp(yellow, leaf(-0.2 + i * 0.045, -0.92 + i * 0.085, 0.16, 0.07, 0.5), true);
  for (const a of [1.1, 1.35, 1.6]) p.stamp(yellow, leaf(0.36, -0.56, 0.36, 0.08, a));
  p.eye(-0.37, -0.88, 0.02, brown);
  p.stamp(p.inks.red, bar([-0.5, -0.88], [-0.44, -0.74], 0.03), true);
};

/** One triangle, one disc, and a comb */
const hen = (coat: keyof Inks, cock = false): Motif => (p) => {
  const [body, { red, yellow }] = [p.inks[coat], p.inks];
  for (const x of [0, 0.12]) {
    p.stamp(yellow, bar([x, -0.2], [x, 0], 0.03));
    p.stamp(yellow, bar([x + 0.02, -0.012], [x - 0.09, -0.012], 0.026));
  }
  if (cock) for (const [i, ink] of (['blue', 'green', 'dark', 'red'] as const).entries()) p.stamp(p.inks[ink], leaf(0.22, -0.42, 0.42, 0.13, -1.55 + i * 0.42));
  p.stamp(body, cock ? [[-0.3, -0.62], [0.44, -0.62], [0.06, -0.14]] : [[-0.32, -0.48], [0.5, -0.74], [0.08, -0.14]]);
  p.stamp(body, oval(-0.22, cock ? -0.72 : -0.6, 0.125, 0.12), true);
  for (const [dx, dy] of [[-0.09, -0.1], [0, -0.14], [0.09, -0.1]]) p.stamp(red, oval(-0.22 + dx, (cock ? -0.72 : -0.6) + dy, 0.045));
  p.stamp(red, oval(-0.31, cock ? -0.6 : -0.48, 0.035, 0.055));
  p.stamp(yellow, [[-0.32, (cock ? -0.76 : -0.64)], [-0.44, cock ? -0.7 : -0.58], [-0.32, cock ? -0.67 : -0.55]]);
  p.stamp(cock ? yellow : red, half(0.12, -0.44, 0.13, 2.9), true);
  p.eye(-0.25, cock ? -0.74 : -0.62, 0.022, body);
};

/** Thumb prints with feet */
const chicks: Motif = (p) => {
  for (const [i, x, y] of [[0, -0.42, 0], [1, -0.12, -0.02], [2, 0.2, 0], [3, 0.46, -0.03]]) {
    const up = y - 0.17;
    for (const dx of [-0.03, 0.04]) p.stamp(p.inks.red, bar([x + dx, up + 0.1], [x + dx, y], 0.02));
    p.stamp(p.inks.yellow, oval(x, up, 0.115, 0.1, 0.1));
    p.finger(withAlpha(lerpColor(p.inks.yellow, p.look.ink, 0.35), 0.7), x + 0.01, up, 0.085, 1.4 + i);
    p.stamp(p.inks.red, [[x - 0.1, up - 0.04], [x - 0.17, up], [x - 0.1, up + 0.03]]);
    p.eye(x - 0.055, up - 0.03, 0.016, p.inks.yellow);
  }
};

const duckPond: Motif = (p) => {
  const { blue, yellow, cream, green } = p.inks;
  p.stamp(blue, oval(0, -0.05, 0.56, 0.11));
  for (const [x, y] of [[-0.3, -0.03], [0.1, -0.01], [0.34, -0.07]]) p.hole(leaf(x - 0.09, y, 0.18, 0.025, 0), blue);
  for (const [x, s, ink] of [[-0.14, 1, cream], [0.28, 0.62, yellow]] as const) p.at(x, -0.07, s, (d) => {
    d.stamp(ink, half(0.04, -0.17, 0.24, Math.PI, 0.72), true);
    d.stamp(ink, [[0.2, -0.17], [0.36, -0.3], [0.3, -0.1]], true);
    d.stamp(ink, oval(-0.17, -0.3, 0.105), true);
    d.stamp(d.inks.red, leaf(-0.38, -0.29, 0.14, 0.055, 0.05));
    d.stamp(green, half(0.07, -0.13, 0.11, Math.PI + 0.2), true);
    d.eye(-0.19, -0.33, 0.02, ink);
  });
  for (const x of [-0.52, -0.46, 0.52]) {
    p.stamp(green, bar([x, -0.02], [x + 0.02, -0.36], 0.018));
    p.stamp(p.inks.brown, oval(x + 0.02, -0.4, 0.024, 0.07));
  }
};

const tree = (kind: 'round' | 'fir' | 'leaves'): Motif => (p) => {
  const { green, brown, red, yellow } = p.inks;
  p.stamp(brown, [[-0.06, 0], [0.07, 0], [0.045, -0.5], [-0.035, -0.5]]);
  if (kind === 'round') {
    p.stamp(brown, bar([0, -0.4], [0.2, -0.6], 0.04));
    p.stamp(green, oval(0, -0.76, 0.33, 0.35));
    for (const [x, y] of [[-0.16, -0.86], [0.1, -0.94], [0.18, -0.68], [-0.06, -0.62], [-0.2, -0.62], [0.02, -0.78]]) p.stamp(red, oval(x, y, 0.052), true);
    p.stamp(red, oval(0.28, -0.05, 0.05));
  } else if (kind === 'fir') for (const [y, w, h] of [[-0.24, 0.32, 0.36], [-0.5, 0.26, 0.34], [-0.74, 0.19, 0.32]]) p.stamp(green, [[-w, y], [0, y - h], [w, y]]);
  else {
    for (const [x, y] of [[-0.24, -0.76], [0.24, -0.78], [0.02, -0.98]]) p.stamp(brown, bar([0, -0.46], [x, y], 0.032));
    for (let i = 0; i < 13; i++) {
      const a = Math.PI * (1.02 + (i / 12) * 0.96);
      p.stamp(i % 3 ? green : yellow, leaf(...polar(0.17 + (i % 2) * 0.09, a, 0, -0.62), 0.25, 0.12, a + (i % 2 ? 0.2 : -0.2)));
    }
  }
};

const barn: Motif = (p) => {
  const { red, brown, cream, dark, yellow } = p.inks;
  p.stamp(red, box(-0.36, -0.5, 0.72, 0.5));
  p.stamp(brown, [[-0.45, -0.5], [-0.3, -0.75], [0, -0.92], [0.3, -0.75], [0.45, -0.5]]);
  for (const x of [-0.27, -0.2, 0.2, 0.27]) p.hole(box(x, -0.47, 0.012, 0.45), red);
  p.stamp(cream, box(-0.15, -0.33, 0.3, 0.33), true);
  for (const [a, b] of [[[-0.14, -0.32], [0.14, -0.01]], [[0.14, -0.32], [-0.14, -0.01]]] as const) p.stamp(red, bar(a, b, 0.035), true);
  p.carrot(yellow, 0, -0.66, 0.085);
  p.stamp(dark, box(0.18, -1, 0.09, 0.2));
  for (let i = 0; i < 5; i++) p.hole(half(-0.26 + i * 0.13, -0.52, 0.045), brown);
};

const tractor: Motif = (p) => {
  const { red, dark, yellow, blue, brown } = p.inks;
  for (const [i, r] of [0.04, 0.055, 0.075].entries()) p.stamp(p.look.night ? p.inks.cream : lerpColor(p.look.bg, dark, 0.35), oval(-0.36 + i * 0.07, -0.84 - i * 0.12, r));
  p.stamp(dark, box(-0.37, -0.74, 0.05, 0.24));
  p.stamp(red, box(-0.5, -0.52, 0.54, 0.27));
  p.stamp(red, box(0, -0.46, 0.38, 0.22), true);
  for (const x of [0.02, 0.34]) p.stamp(red, bar([x, -0.42], [x, -0.9], 0.04));
  p.stamp(yellow, box(-0.05, -0.96, 0.46, 0.075), true);
  farmHand(p, 0.18, -0.4, 0.5, 'drive');
  for (let i = 0; i < 4; i++) p.hole(box(-0.44 + i * 0.06, -0.47, 0.026, 0.13), red);
  p.stamp(yellow, half(-0.5, -0.4, 0.05, -Math.PI / 2));
  p.carrot(dark, 0.22, -0.24, 0.25);
  p.carrot(yellow, 0.22, -0.24, 0.12);
  p.carrot(dark, -0.36, -0.145, 0.15);
  p.stamp(blue, bar([0.4, -0.3], [0.56, -0.3], 0.035));
  p.stamp(brown, box(0.55, -0.4, 0.02, 0.18));
};

const mill: Motif = (p) => {
  const { cream, brown, blue, red, yellow } = p.inks;
  p.stamp(cream, [[-0.2, 0], [0.2, 0], [0.13, -0.66], [-0.13, -0.66]]);
  p.stamp(red, half(0, -0.65, 0.15));
  p.stamp(brown, [[-0.07, 0], [-0.07, -0.16], [0, -0.21], [0.07, -0.16], [0.07, 0]], true);
  for (const y of [-0.34, -0.48]) p.stamp(blue, box(-0.04, y, 0.08, 0.08), true);
  for (let i = 0; i < 4; i++) p.at(0, -0.68, 1, (sail) => {
    sail.stamp(brown, box(-0.012, -0.42, 0.024, 0.42), true);
    sail.stamp(i % 2 ? red : blue, box(0.012, -0.42, 0.11, 0.31));
    for (const y of [-0.34, -0.26, -0.18]) sail.hole(box(0.012, y, 0.11, 0.012), i % 2 ? red : blue);
  }, 0.5 + (i / 4) * TAU);
  p.carrot(yellow, 0, -0.68, 0.05);
};

const sunflower: Motif = (p) => {
  const { green, yellow, brown } = p.inks;
  p.stamp(green, bar([0, 0], [0.02, -0.7], 0.045));
  for (const [y, a] of [[-0.2, -0.5], [-0.34, Math.PI + 0.5], [-0.46, -0.6]]) p.stamp(green, leaf(0.01, y, 0.26, 0.13, a));
  for (let i = 0; i < 13; i++) p.stamp(yellow, wedge(0.02, -0.76, 0.12, 0.28, 0.08, (i / 13) * TAU));
  p.carrot(brown, 0.02, -0.76, 0.13);
  for (const s of [-1, 1]) p.eye(0.02 + s * 0.045, -0.78, 0.014, brown);
};

const haystack: Motif = (p) => {
  const { yellow, brown, red } = p.inks;
  p.stamp(yellow, half(0, 0, 0.4, 0, 1.25));
  for (let i = 0; i < 14; i++) {
    const [row, k] = [Math.floor(i / 4), i % 4];
    p.stamp(brown, bar([-0.26 + k * 0.16 + (row % 2) * 0.05 - row * 0.005, -0.07 - row * 0.115], [-0.2 + k * 0.16 + (row % 2) * 0.05, -0.1 - row * 0.115], 0.02), true);
  }
  p.stamp(brown, bar([0.3, -0.1], [0.5, -0.76], 0.03), true);
  for (const dx of [-0.06, 0, 0.06]) p.stamp(brown, bar([0.5 + dx, -0.74], [0.55 + dx, -0.92], 0.02));
  // A mouse has moved in
  p.stamp(red, half(-0.16, 0, 0.075), true);
  p.stamp(p.inks.dark, half(-0.16, 0, 0.05), true);
  for (const s of [-1, 1]) p.hole(oval(-0.16 + s * 0.016, -0.02, 0.008), p.inks.dark);
};

type Job = 'fork' | 'basket' | 'drive' | 'wave' | 'cat';
/** A person from a few cuts: a coat, a disc, a hat */
function farmHand(p: Press, x: number, y: number, size: number, job: Job) {
  p.at(x, y, size, (f) => {
    const [skinRoll, topRoll, hatRoll, build, dress] = rolls(f.own, 5);
    const { inks, look } = f;
    const skin = pick(look.skins, skinRoll);
    const tops = [inks.red, inks.blue, inks.yellow, inks.green];
    const top = pick(tops, topRoll);
    const low = distinct(top, [topRoll < 0.5 ? inks.dark : inks.brown, inks.dark, inks.cream]);
    const hat = distinct(skin, [pick([inks.yellow, inks.red, inks.dark], hatRoll), inks.yellow, inks.dark]);
    const wide = 0.86 + build * 0.4;
    if (job !== 'drive') {
      for (const s of [-1, 1]) {
        f.stamp(dress < 0.4 ? skin : low, bar([s * 0.07, -0.42], [s * 0.09, -0.06], 0.085), dress < 0.4);
        f.stamp(inks.dark, half(s * 0.09 - 0.03, 0, 0.075, 0, 0.9), true);
      }
      if (dress < 0.4) f.stamp(low, [[-0.1 * wide, -0.5], [0.1 * wide, -0.5], [0.23 * wide, -0.18], [-0.23 * wide, -0.18]], true);
    }
    const far = job === 'wave' ? [-0.34, -0.98] as Dot : job === 'drive' ? [-0.34, -0.42] as Dot : [-0.3, -0.52] as Dot;
    const near = job === 'fork' ? [0.3, -0.56] as Dot : job === 'drive' ? [-0.3, -0.36] as Dot : job === 'cat' ? [0.26, -0.5] as Dot : [0.28, -0.42] as Dot;
    f.stamp(top, bar([-0.1 * wide, -0.76], far, 0.09), true);
    f.stamp(skin, oval(...far, 0.05), true);
    f.stamp(top, [[-0.15 * wide, -0.8], [0.15 * wide, -0.8], [0.17 * wide, -0.42], [-0.17 * wide, -0.42]], true);
    if (dress >= 0.4 || job === 'drive') {
      f.stamp(low, box(-0.1 * wide, -0.62, 0.2 * wide, 0.22), true);
      for (const s of [-1, 1]) f.stamp(low, bar([s * 0.08 * wide, -0.62], [s * 0.1 * wide, -0.8], 0.035), true);
    }
    if (job === 'fork') {
      f.stamp(inks.brown, bar([0.3, 0], [0.3, -0.86], 0.032), true);
      f.stamp(inks.dark, bar([0.2, -0.86], [0.4, -0.86], 0.03));
      for (const dx of [-0.09, 0, 0.09]) f.stamp(inks.dark, bar([0.3 + dx, -0.86], [0.3 + dx, -1.06], 0.026));
    }
    f.stamp(top, bar([0.1 * wide, -0.76], near, 0.09), true);
    f.stamp(skin, oval(...near, 0.05), true);
    if (job === 'basket') {
      f.stamp(inks.brown, half(0.3, -0.3, 0.15, Math.PI), true);
      for (const [dx, dy] of [[-0.08, -0.33], [0.02, -0.36], [0.09, -0.32]]) f.stamp(inks.red, oval(0.3 + dx, dy, 0.045), true);
    }
    if (job === 'cat') f.at(0.24, -0.5, 0.36, cat);
    f.stamp(skin, oval(0, -0.94, 0.125, 0.135), true, true);
    f.stamp(hat, leaf(-0.25, -1.02, 0.5, 0.1, 0), true);
    f.stamp(hat, half(0, -1.02, 0.12, 0, 1.1), true);
    const feature = distinct(skin, [look.ink, look.pale], 55);
    for (const s of [-1, 1]) f.dot(s * 0.045, -0.94, 0.0145, feature);
    f.smile(0, -0.915, 0.042, feature, 0.013);
  });
}
const person = (job: Job): Motif => (p) => farmHand(p, 0, 0, 0.92, job);

const cat: Motif = (p) => {
  const { dark } = p.inks;
  p.stamp(dark, [[-0.24, 0], [0.24, 0], [0.06, -0.52], [-0.06, -0.52]]);
  p.stamp(dark, oval(0.34, -0.12, 0.13, 0.13, 0, -0.6, 2.6));
  p.stamp(dark, oval(0, -0.6, 0.18, 0.155), true);
  for (const s of [-1, 1]) {
    p.stamp(dark, [[s * 0.04, -0.7], [s * 0.15, -0.88], [s * 0.17, -0.62]], true);
    p.hole(leaf(s * 0.07 - 0.04, -0.61, 0.08, 0.05, 0), dark);
  }
  p.stamp(p.inks.red, [[-0.03, -0.55], [0.03, -0.55], [0, -0.52]], true);
};

const scarecrow: Motif = (p) => {
  const { brown, blue, yellow, red, dark } = p.inks;
  p.stamp(brown, box(-0.02, -0.5, 0.05, 0.5));
  p.stamp(brown, bar([-0.42, -0.62], [0.42, -0.66], 0.045));
  p.stamp(blue, [[-0.34, -0.72], [0.34, -0.76], [0.35, -0.6], [0.14, -0.58], [0.18, -0.24], [-0.17, -0.24], [-0.13, -0.56], [-0.34, -0.54]]);
  p.stamp(red, box(0.02, -0.4, 0.09, 0.09), true);
  for (const s of [-1, 1]) for (const a of [-0.35, 0, 0.35]) p.stamp(yellow, leaf(s * 0.36, -0.64 - s * 0.02, 0.12, 0.03, (s < 0 ? Math.PI : 0) + a));
  p.stamp(yellow, oval(0, -0.86, 0.125, 0.13), true);
  p.stamp(dark, leaf(-0.24, -0.95, 0.48, 0.09, 0.05), true);
  p.stamp(dark, [[-0.11, -0.96], [0.1, -0.94], [0.03, -1.2]], true);
  for (const s of [-1, 1]) p.eye(s * 0.045, -0.87, 0.017, yellow);
  // A bird that is not afraid
  p.stamp(red, half(0.28, -0.84, 0.08, Math.PI, 0.8));
  p.stamp(red, oval(0.21, -0.9, 0.042));
  p.stamp(yellow, wedge(0.21, -0.9, 0.035, 0.09, 0.04, Math.PI));
  p.eye(0.2, -0.91, 0.01, red);
};

const pumpkins: Motif = (p) => {
  for (const [x, s] of [[-0.24, 1], [0.24, 0.72], [0.52, 0.5]]) p.at(x, 0, s, (one) => {
    for (const dx of [-0.13, 0.13, 0]) one.stamp(one.inks.red, oval(dx, -0.19, 0.115, 0.185));
    one.stamp(one.inks.green, bar([0, -0.36], [0.05, -0.48], 0.045));
    one.stamp(one.inks.green, leaf(0.02, -0.38, 0.22, 0.1, -0.2));
  });
};

const snail: Motif = (p) => {
  p.stamp(p.inks.pink, [[-0.46, -0.02], [0.44, 0], [0.3, -0.1], [-0.2, -0.12], [-0.3, -0.34], [-0.44, -0.34]]);
  for (const x of [-0.42, -0.33]) p.stamp(p.inks.pink, bar([x, -0.32], [x - 0.02, -0.48], 0.022));
  p.carrot(p.inks.blue, 0.06, -0.28, 0.23);
  p.eye(-0.38, -0.28, 0.018, p.inks.pink);
};

const flowers: Motif = (p) => {
  for (const [i, x, h] of [[0, -0.36, 0.42], [1, -0.08, 0.6], [2, 0.2, 0.36], [3, 0.42, 0.5]]) {
    p.stamp(p.inks.green, bar([x, 0], [x, -h], 0.025));
    p.stamp(p.inks.green, leaf(x, -h * 0.3, 0.15, 0.08, i % 2 ? -0.7 : Math.PI + 0.7));
    const color = [p.inks.red, p.inks.yellow, p.inks.pink, p.inks.blue][i];
    if (i % 2) for (const dx of [-0.07, 0, 0.07]) p.stamp(color, [[x + dx - 0.035, -h - 0.12], [x + dx + 0.035, -h - 0.12], [x + dx * 0.4, -h + 0.05]]);
    else {
      for (let k = 0; k < 5; k++) p.stamp(color, oval(...polar(0.075, (k / 5) * TAU, x, -h), 0.05));
      p.stamp(p.inks.yellow, oval(x, -h, 0.036), true);
    }
  }
};

const cloud: Motif = (p) => {
  const color = p.look.night ? lerpColor(p.look.bg, p.inks.blue, 0.55) : lerpColor(p.look.bg, p.inks.blue, 0.42);
  for (const [x, r] of [[-0.26, 0.17], [0, 0.26], [0.28, 0.19]]) p.stamp(color, half(x, 0, r));
};
/** Somebody has eaten a piece of this potato */
const sun: Motif = (p) => {
  const { yellow, red } = p.inks;
  p.stamp(yellow, [...oval(0, 0, 0.3, 0.3, 0, -0.25, 4.75), [0.06, -0.08]]);
  for (let i = 0; i < 12; i++) if (i !== 10 && i !== 11) p.stamp(i % 2 ? red : yellow, wedge(0, 0, 0.36, i % 2 ? 0.48 : 0.54, 0.12, (i / 12) * TAU));
  for (const s of [-1, 1]) p.eye(-0.05 + s * 0.08, 0, 0.02, yellow);
  p.smile(-0.05, 0.05, 0.08, contrastingColor(yellow, [p.look.bg, p.look.night ? p.look.pale : p.look.ink, p.look.pale], 2.2), 0.026);
};
const birds: Motif = (p) => {
  for (const [x, y, s] of [[-0.26, 0, 1], [0.1, -0.16, 0.8], [0.34, 0.06, 0.66]]) p.at(x, y, s, (b) => {
    b.stamp(b.inks.blue, half(0, 0, 0.11, Math.PI + 0.2, 0.8));
    b.stamp(b.inks.dark, half(0.03, -0.03, 0.085, 1.2, 0.8));
    b.stamp(b.inks.red, wedge(-0.1, -0.03, 0.02, 0.09, 0.05, Math.PI - 0.1));
  });
};

const BIG: readonly Motif[] = [barn, tree('round'), tractor, mill, tree('leaves'), haystack, tree('fir')];
const MIDDLE: readonly Motif[] = [cow('cream', 'dark'), person('fork'), sheep('cream'), pig, horse, hen('red', true), cow('brown', 'cream'), scarecrow, person('basket'), sunflower, sheep('dark'), person('cat'), duckPond, person('wave')];
const SMALL: readonly Motif[] = [hen('brown'), chicks, pumpkins, flowers, cat, hen('cream'), snail];
const HIGH: readonly Motif[] = [cloud, sun, birds, cloud];

// ── What lies on the paper: potatoes with ink on the cut side, a dish of paint ─────────

/** Raised forms on the cut side of a potato */
const CUTS: readonly ((p: Press, color: string) => void)[] = [
  (p, color) => p.stamp(color, oval(0, 0, 0.52, 0.34, 0.2), true),
  (p, color) => p.stamp(color, [[-0.45, 0.32], [0.5, 0.26], [0, -0.44]], true),
  (p, color) => {
    for (let i = 0; i < 7; i++) p.stamp(color, wedge(0, 0, 0.2, 0.48, 0.18, (i / 7) * TAU), true);
    p.stamp(color, oval(0, 0, 0.2), true);
  },
  (p, color) => p.stamp(color, half(0, 0.2, 0.5, 0.1), true),
  (p, color) => {
    for (const s of [-1, 0, 1]) p.stamp(color, leaf(0, 0.36, 0.78, 0.26, -Math.PI / 2 + s * 0.6), true);
  },
];

function potato(p: Press, color: string, kind: number) {
  const { ctx, look, inks } = p;
  const skin = lerpColor(inks.brown, look.night ? look.pale : look.ink, look.night ? 0.06 : 0.1);
  const flesh = lerpColor(look.pale, inks.yellow, look.single ? 0.08 : 0.22);
  const outline = oval(0, 0, 0.98, 0.74, 0).map(([x, y], i): Dot => [x * (1 + 0.05 * Math.sin(i * 0.7)), y * (1 + 0.06 * Math.cos(i * 0.5))]);
  const layer = (fill: string, dx: number, dy: number, grow: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    outline.forEach(([x, y]) => ctx.lineTo(x * grow + dx, y * grow + dy));
    ctx.closePath();
    ctx.fill();
  };
  layer(withAlpha(look.ink, look.night ? 0.5 : 0.2), 0.1, 0.14, 1.03);
  layer(skin, 0.02, 0.06, 1.02);
  layer(flesh, 0, 0, 0.94);
  layer(lerpColor(flesh, skin, 0.16), 0, 0, 0.8);
  p.at(0, 0, 1, (face) => {
    face.at(0.035, 0.05, 1, (low) => CUTS[kind](low, lerpColor(flesh, skin, 0.55)));
    CUTS[kind](face, color);
  });
}

// scheme-mode: semantic — bg is the paper, the inks are the foreground colours closest to red, green, yellow and blue
export const potatoPrintFarm: PatternGenerator = {
  name: 'potato-print-farm',
  displayName: 'Potato Print Farm',
  description:
    'A farm printed with cut potatoes: cows from two ovals, hens from one triangle, a tractor on carrot wheels and a sun with a bite missing. The fields run in rows, some prints slipped, and the inky potatoes lie between them.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const printSize = getParam(options, paramDefs, 'printSize');
    const inkAmount = getParam(options, paramDefs, 'inkAmount');
    const farmLife = getParam(options, paramDefs, 'farmLife');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.51 * printSize, 88);

    const tint = (hue: number, day: number, dusk: number) => near(look, hue, night ? dusk : day);
    // With one foreground colour the inks are only thinner or thicker
    const thin = (by: number) => lerpColor(bg, night ? pale : ink, by);
    const inks: Inks = look.single
      ? { dark: thin(0.98), red: thin(0.74), green: thin(0.56), yellow: thin(0.38), blue: thin(0.84), pink: thin(0.32), brown: thin(0.66), cream: thin(0.2) }
      : {
          dark: night ? toned(look, nearestHue(look.brights, 230), 0.72) : lerpColor(ink, look.brights[0], 0.12),
          red: tint(8, 0.46, 0.55),
          green: tint(140, 0.46, 0.5),
          yellow: tint(44, 0.74, 0.8),
          blue: tint(212, 0.42, 0.5),
          pink: lerpColor(tint(6, 0.62, 0.66), pale, 0.32),
          brown: lerpColor(tint(24, 0.38, 0.48), tint(40, 0.38, 0.48), 0.4),
          cream: night ? lerpColor(pale, bg, 0.08) : lerpColor(bg, tint(40, 0.6, 0.7), 0.3),
        };
    const [slideX, slideY, bigFirst, midFirst, smallFirst, highFirst, bigStep, midStep] = rolls(forkRand(rand), 8);
    const strideBig = pick([1, 2, 3, 4], bigStep);
    const strideMid = pick([1, 3, 5, 9], midStep);
    const cellAt = forkPlaces(rand);
    const printAt = forkPlaces(rand);
    const fieldAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.74, 1.12];
    const [offX, offY] = [(slideX - 0.5) * across * 3, 0.3 + (slideY - 0.5) * 0.3];
    const farm = (own: Rand) => new Press(ctx, look, inks, unit, inkAmount, own);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + row * across * 1.4;
      // A strip of grass, block by block, then the rows of the field below it
      const block = 0.31;
      for (let i = Math.floor((-halfX - shift) / block) - 1; i * block + shift < halfX; i++) {
        const own = fieldAt(row, i, 0);
        const lift = (own() - 0.5) * 0.014;
        const p = farm(own);
        p.at(shift + i * block, ground + lift, 1, (g) => g.stamp(wrap(i, 4) ? inks.green : lerpColor(inks.green, inks.yellow, 0.4), [[0, 0], [0.3, 0.004], [0.3, 0.056], [0, 0.052]]));
        if (wrap(i, 2)) p.at(shift + (i + 0.4) * block, ground + lift, 0.09, (g) => {
          for (const a of [-0.5, 0, 0.5]) g.stamp(inks.green, leaf(a * 0.5, 0.1, 0.8, 0.22, -Math.PI / 2 + a));
        });
      }
      const crop = Math.floor(fieldAt(row, 0, 9)() * 4);
      for (const [line, y, size] of [[0, 0.135, 0.085], [1, 0.225, 0.105]]) {
        const step = size * 1.5;
        for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + step; i++) {
          farm(fieldAt(row, i, 1 + line)).at(shift + (i + line * 0.5) * step, ground + y, size, (f) => {
            if (wrap(crop + line, 4) === 0) { // Cabbages
              f.stamp(inks.green, half(0, 0.3, 0.52));
              f.stamp(lerpColor(inks.green, inks.yellow, 0.55), half(0, 0.3, 0.3), true);
            } else if (wrap(crop + line, 4) === 1) { // Carrots
              f.stamp(inks.red, [[-0.2, -0.12], [0.2, -0.12], [0, 0.55]]);
              for (const a of [-0.5, 0, 0.5]) f.stamp(inks.green, leaf(0, -0.1, 0.45, 0.18, -Math.PI / 2 + a));
            } else if (wrap(crop + line, 4) === 2) { // Wheat
              f.stamp(inks.yellow, bar([0, 0.5], [0, -0.2], 0.09));
              for (const s of [-1, 1]) for (const dy of [0, 0.22]) f.stamp(inks.yellow, leaf(0, -0.1 + dy, 0.42, 0.2, -Math.PI / 2 + s * 0.75));
            } else { // Furrows
              f.stamp(inks.brown, oval(0, 0.2, 0.68, 0.24));
              f.stamp(inks.green, leaf(0, 0.1, 0.4, 0.2, -1.2));
              f.stamp(inks.green, leaf(0, 0.1, 0.4, 0.2, -1.9));
            }
          });
        }
      }

      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const x = shift + (col + 0.5) * across;
        const serial = col + row * 5;
        const [life, side, tilt, slipped, sort, lift, potatoRoll, colorRoll] = rolls(cellAt(row, col), 8);
        const third = wrap(serial, 3);
        const deck = third === 0 ? BIG : MIDDLE;
        const turn = Math.floor(serial / 3);
        const motif = third === 0 ? BIG[wrap(turn * strideBig + Math.floor(bigFirst * BIG.length), BIG.length)] : MIDDLE[wrap((turn * 2 + third) * strideMid + Math.floor(midFirst * MIDDLE.length), MIDDLE.length)];
        const print = (one: Motif, k: number, dx: number, dy: number, size: number, mirror: boolean) => {
          // The same stream again gives the same cuts, for a print that slipped
          if (slipped < 0.22 && k === 0) {
            ctx.globalAlpha = 0.32;
            farm(printAt(row, col, k)).at(x + dx + 0.035, ground + dy - 0.012, size, one, 0.035, mirror);
            ctx.globalAlpha = 1;
          }
          farm(printAt(row, col, k)).at(x + dx, ground + dy, size, one, (tilt - 0.5) * 0.05, mirror);
        };
        const mirror = side < 0.5;
        if (third === 2 && potatoRoll < 0.45) {
          // Tools instead of a print
          const color = [inks.red, inks.blue, inks.green, inks.dark, inks.yellow][Math.floor(colorRoll * 5)];
          const own = printAt(row, col, 7);
          farm(own).at(x - 0.08, ground - 0.36, 0.21, (p) => potato(p, color, Math.floor(sort * CUTS.length)), tilt * 1.4 - 0.9);
          farm(own).at(x + 0.2, ground - 0.68, 0.13, (p) => potato(p, [inks.yellow, inks.red, inks.green][Math.floor(lift * 3)], Math.floor(potatoRoll * 11)), tilt * 3);
          for (let i = 0; i < 3; i++) farm(own).finger(withAlpha(color, 0.75), x + 0.16 + i * 0.062, ground - 0.3 + Math.abs(i - 1) * 0.018, 0.04, -0.3 + i * 0.25);
          if (life < farmLife) print(SMALL[wrap(serial + Math.floor(smallFirst * SMALL.length), SMALL.length)], 1, 0.2, 0, 0.2, mirror);
          continue;
        }
        print(motif, 0, 0, 0, deck === BIG ? 0.76 : 0.5, mirror);
        const small = SMALL[wrap(serial * 3 + Math.floor(smallFirst * SMALL.length), SMALL.length)];
        if (life < farmLife) print(small, 1, across * 0.5, 0, 0.17 + sort * 0.05, side < 0.3);
        if (deck === MIDDLE) print(HIGH[wrap(serial + Math.floor(highFirst * HIGH.length), HIGH.length)], 2, (lift - 0.5) * 0.24, -0.7 - lift * 0.05, 0.32, false);
      }
    }
    ctx.restore();
  },
};
