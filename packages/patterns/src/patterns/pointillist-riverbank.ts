import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'vibration', label: 'Vibration (calm to flickering)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'afternoon', label: 'Afternoon (noon to golden)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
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

// ── The flat sketch that the dots are taken from. Light comes from the upper left. ─────────

interface Colors {
  red: string;
  rose: string;
  orange: string;
  yellow: string;
  green: string;
  leaf: string;
  blue: string;
  sky: string;
  violet: string;
  white: string;
  dark: string;
  brass: string;
  wood: string;
  skin: readonly string[];
  hair: readonly string[];
}

class Sketch {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly warm: (color: string) => string,
    readonly cool: (color: string) => string,
  ) {}
  at(x: number, y: number, size: number, draw: (sketch: Sketch) => void, turn = 0, mirror = false) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    // The sun stays on the left for everybody
    draw(mirror ? new Sketch(ctx, this.c, this.cool, this.warm) : this);
    ctx.restore();
  }
  /** A round body: warm on the left, cool on the right */
  mass(color: string, trace: (ctx: Ctx) => void, x0: number, x1: number) {
    const { ctx } = this;
    const glow = ctx.createLinearGradient(x0, 0, x1, 0);
    glow.addColorStop(0, this.warm(color));
    glow.addColorStop(0.42, color);
    glow.addColorStop(1, this.cool(color));
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = glow;
    ctx.fill();
  }
  flat(color: string, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = color;
    ctx.fill();
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.mass(color, (k) => k.ellipse(x, y, rx, ry, turn, 0, TAU), x - rx, x + rx);
  }
  blob(color: string, points: readonly Dot[]) {
    const xs = points.map(([x]) => x);
    this.mass(color, (k) => traceSmooth(k, points), Math.min(...xs), Math.max(...xs));
  }
  poly(color: string, points: readonly Dot[]) {
    const xs = points.map(([x]) => x);
    this.mass(color, (k) => { for (const spot of points) k.lineTo(...spot); k.closePath(); }, Math.min(...xs), Math.max(...xs));
  }
  line(color: string, width: number, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.beginPath();
    if (points.length > 2) traceSmooth(ctx, points, false);
    else for (const spot of points) ctx.lineTo(...spot);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
}

/** What a figure wears */
interface Dress {
  skin: string;
  hair: string;
  main: string;
  second: string;
  third: string;
}

function head(s: Sketch, d: Dress, x: number, y: number, r = 0.078) {
  s.ball(d.hair, x - r * 0.35, y - r * 0.12, r * 1.02, r * 1.02);
  s.ball(d.skin, x + r * 0.22, y + r * 0.08, r * 0.82, r * 0.9);
}
function strawHat(s: Sketch, color: string, band: string, x: number, y: number, size: number, tilt = 0) {
  s.at(x, y, size, (q) => {
    q.ball(color, 0, 0, 1.5, 0.34);
    q.mass(color, (k) => k.roundRect(-0.74, -0.82, 1.48, 0.84, 0.24), -0.74, 0.74);
    q.flat(band, (k) => k.rect(-0.74, -0.3, 1.48, 0.26));
  }, tilt);
}
function parasol(s: Sketch, color: string, second: string, x: number, y: number, r: number, turn: number) {
  s.at(x, y, r, (q) => {
    q.line(s.c.dark, 0.09, [[0, -0.1], [0, 1.35]]);
    q.mass(color, (k) => { k.moveTo(-1, 0); k.bezierCurveTo(-0.86, -0.86, 0.86, -0.86, 1, 0); k.quadraticCurveTo(0.75, -0.16, 0.5, 0.02); k.quadraticCurveTo(0.25, -0.14, 0, 0.02); k.quadraticCurveTo(-0.25, -0.14, -0.5, 0.02); k.quadraticCurveTo(-0.75, -0.16, -1, 0); }, -1, 1);
    for (const side of [-1, 1]) q.flat(second, (k) => { k.moveTo(0, -0.65); k.quadraticCurveTo(side * 0.34, -0.5, side * 0.52, 0.02); k.quadraticCurveTo(side * 0.36, -0.1, side * 0.2, -0.05); k.quadraticCurveTo(side * 0.14, -0.4, 0, -0.65); });
    q.line(s.c.dark, 0.09, [[0, -0.66], [0, -0.8]]);
  }, turn);
}
/** The upper body of somebody who sits, hips at the origin */
function torso(s: Sketch, d: Dress, hand: Dot, lean = 0) {
  s.at(0, 0, 1, (q) => {
    q.blob(d.main, [[-0.1, 0.02], [-0.12, -0.2], [-0.07, -0.34], [0.06, -0.34], [0.11, -0.2], [0.1, 0.02]]);
    q.line(q.cool(d.main), 0.075, [[0.0, -0.27], between([0.0, -0.27], hand, 0.5), hand]);
    q.ball(d.skin, hand[0], hand[1], 0.036);
    head(q, d, 0.015, -0.42);
  }, lean);
}

type Figure = (s: Sketch, d: Dress, roll: number) => void;

/** People and animals on the grass, a grown-up is one unit tall, y = 0 is the ground */
const FIGURES: readonly { wide: number; draw: Figure }[] = [
  { wide: 0.75, draw: (s, d) => { // A lady with a parasol and a bustle
    s.blob(d.main, [[0.0, -0.8], [0.1, -0.7], [0.07, -0.55], [0.12, -0.3], [0.2, 0.0], [-0.02, 0.02], [-0.3, 0.0], [-0.32, -0.24], [-0.27, -0.46], [-0.08, -0.54], [-0.09, -0.7]]);
    s.line(d.second, 0.045, [[-0.3, -0.06], [-0.06, -0.04], [0.19, -0.06]]);
    s.blob(d.second, [[-0.26, -0.5], [-0.12, -0.54], [-0.1, -0.4], [-0.24, -0.34]]);
    head(s, d, 0.015, -0.88);
    strawHat(s, d.third, d.second, 0.02, -0.95, 0.075, -0.12);
    s.line(s.cool(d.main), 0.07, [[0.01, -0.7], [0.1, -0.56], [0.2, -0.66]]);
    s.ball(d.skin, 0.2, -0.67, 0.035);
    parasol(s, d.third, d.second, 0.1, -1.08, 0.36, 0.2);
  } },
  { wide: 0.55, draw: (s, d) => { // A gentleman who has somewhere to be
    for (const [x, f] of [[-0.05, -0.1], [0.05, 0.12]]) { s.line(d.second, 0.1, [[x, -0.42], [f, -0.05]]); s.ball(s.c.dark, f + 0.04, -0.02, 0.075, 0.035); }
    s.blob(d.main, [[0, -0.82], [0.12, -0.72], [0.13, -0.5], [0.13, -0.3], [-0.16, -0.24], [-0.14, -0.5], [-0.11, -0.74]]);
    s.line(s.cool(d.main), 0.075, [[0.0, -0.72], [0.1, -0.54], [0.24, -0.5]]);
    s.ball(d.skin, 0.25, -0.5, 0.036);
    s.line(s.c.wood, 0.034, [[0.25, -0.54], [0.3, 0]]);
    head(s, d, 0.015, -0.88);
    s.ball(s.c.dark, 0.01, -0.945, 0.13, 0.028);
    s.mass(s.c.dark, (k) => k.roundRect(-0.072, -1.13, 0.16, 0.19, 0.02), -0.07, 0.09);
  } },
  { wide: 1.05, draw: (s, d, roll) => { // The tuba
    s.line(s.c.wood, 0.05, [[-0.17, -0.3], [-0.2, 0]]);
    s.line(s.c.wood, 0.05, [[0.1, -0.3], [0.12, 0]]);
    s.line(d.second, 0.11, [[-0.05, -0.34], [0.22, -0.32], [0.26, -0.04]]);
    s.ball(s.c.dark, 0.3, -0.02, 0.08, 0.036);
    s.at(-0.03, -0.32, 1.1, (q) => { q.blob(d.main, [[-0.15, 0.04], [-0.17, -0.2], [-0.08, -0.38], [0.07, -0.38], [0.15, -0.2], [0.14, 0.04]]); head(q, d, 0.02, -0.47, 0.084); });
    s.ball(d.main, -0.02, -0.92, 0.1, 0.035);
    const brass = s.c.brass;
    s.line(s.cool(brass), 0.13, [[0.1, -0.32], [0.38, -0.3], [0.42, -0.62], [0.2, -0.72], [0.1, -0.52], [0.24, -0.42]]);
    s.line(brass, 0.08, [[0.09, -0.34], [0.36, -0.32], [0.4, -0.62], [0.2, -0.7], [0.1, -0.52]]);
    s.line(brass, 0.1, [[0.4, -0.5], [0.42, -0.8], [0.44, -0.98]]);
    s.poly(brass, [[0.38, -0.9], [0.22, -1.2], [0.72, -1.2], [0.52, -0.9]]);
    s.ball(s.cool(brass), 0.47, -1.2, 0.26, 0.07);
    for (const [k, [x, y]] of ([[0.66, -1.42], [0.36, -1.52]] as const).entries()) { s.ball(s.c.dark, x, y + Math.sin(roll * 6 + k) * 0.03, 0.055, 0.045); s.line(s.c.dark, 0.026, [[x + 0.05, y], [x + 0.05, y - 0.18]]); }
    s.line(s.warm(d.main), 0.075, [[0.0, -0.62], [0.12, -0.48], [0.24, -0.54]]);
    s.ball(d.skin, 0.25, -0.54, 0.038);
  } },
  { wide: 1.0, draw: (s, d) => { // She sits in a wide skirt
    s.blob(d.main, [[-0.42, 0.02], [-0.3, -0.18], [-0.05, -0.26], [0.16, -0.24], [0.44, -0.1], [0.52, 0.02], [0.05, 0.07]]);
    s.line(d.second, 0.04, [[-0.38, -0.02], [0.02, 0.02], [0.47, -0.02]]);
    s.at(-0.04, -0.2, 1, (q) => torso(q, { ...d }, [0.2, -0.14], -0.06));
    strawHat(s, d.third, d.second, -0.055, -0.68, 0.08, -0.1);
    parasol(s, d.second, d.third, -0.2, -0.84, 0.36, -0.42);
  } },
  { wide: 1.15, draw: (s, d) => { // He has not moved since lunch
    s.line(d.second, 0.12, [[-0.02, -0.1], [0.3, -0.24], [0.5, -0.05]]);
    s.line(s.cool(d.second), 0.11, [[0.0, -0.07], [0.36, -0.08], [0.62, -0.05]]);
    for (const x of [0.54, 0.68]) s.ball(s.c.dark, x, -0.07, 0.05, 0.075);
    s.blob(d.main, [[-0.42, -0.36], [-0.26, -0.4], [0.06, -0.2], [0.1, -0.02], [-0.2, 0.0], [-0.4, -0.14]]);
    s.line(s.cool(d.main), 0.075, [[-0.36, -0.3], [-0.5, -0.14], [-0.42, 0.0]]);
    head(s, d, -0.4, -0.48);
    strawHat(s, s.c.yellow, d.second, -0.4, -0.55, 0.075, -0.25);
    s.line(s.c.wood, 0.026, [[-0.33, -0.44], [-0.24, -0.42]]);
    s.ball(s.c.wood, -0.23, -0.45, 0.036);
  } },
  { wide: 0.9, draw: (s, _, roll) => { // The dog shares the river
    const fur = roll < 0.5 ? s.c.wood : s.c.dark;
    const wet = s.c.sky;
    for (let k = 0; k < 24; k++) {
      const a = -Math.PI * (0.02 + (k / 23) * 0.96);
      const r = 0.42 + ((k * 0.37) % 1) * 0.26;
      s.ball(k % 3 ? wet : s.c.white, Math.cos(a) * r, -0.24 + Math.sin(a) * r * 0.85, 0.022 + (k % 3) * 0.009);
    }
    for (const [x, f] of [[-0.18, -0.22], [-0.1, -0.08], [0.14, 0.11], [0.22, 0.26]]) s.line(fur, 0.062, [[x, -0.2], [f, -0.02]]);
    s.blob(fur, [[-0.28, -0.24], [-0.2, -0.38], [0.06, -0.37], [0.26, -0.42], [0.3, -0.24], [0.02, -0.16], [-0.22, -0.14]]);
    s.line(fur, 0.05, [[-0.26, -0.3], [-0.38, -0.44], [-0.34, -0.54]]);
    s.ball(fur, 0.33, -0.44, 0.115, 0.1);
    s.ball(fur, 0.44, -0.41, 0.075, 0.055);
    s.ball(s.c.dark, 0.5, -0.43, 0.026);
    for (const [x, y, t] of [[0.23, -0.55, 0.9], [0.4, -0.57, -0.9]]) s.ball(s.cool(fur), x, y, 0.1, 0.045, t);
  } },
  { wide: 1.1, draw: (s, d) => { // A very high bicycle
    const ring = (x: number, r: number) => {
      const { ctx } = s;
      for (let k = 0; k < 8; k++) s.line(s.c.white, 0.012, [[x, -r], polar(r * 0.94, k * 0.785, x, -r)]);
      ctx.beginPath();
      ctx.arc(x, -r, r * 0.94, 0, TAU);
      ctx.strokeStyle = s.c.dark;
      ctx.lineWidth = 0.05;
      ctx.stroke();
    };
    ring(0.12, 0.36);
    ring(-0.46, 0.12);
    s.line(d.second, 0.045, [[0.06, -0.8], [-0.26, -0.56], [-0.46, -0.13]]);
    s.line(d.second, 0.04, [[0.12, -0.36], [0.16, -0.88], [0.24, -0.92]]);
    s.line(d.second, 0.1, [[-0.04, -0.82], [0.14, -0.66], [0.16, -0.44]]);
    s.ball(s.c.dark, 0.2, -0.41, 0.07, 0.034);
    s.at(-0.05, -0.8, 0.92, (q) => torso(q, d, [0.29, -0.12], 0.14));
    s.ball(s.c.dark, 0.02, -1.29, 0.12, 0.026);
    s.ball(s.c.dark, 0.0, -1.32, 0.085, 0.065);
  } },
  { wide: 0.7, draw: (s, d) => { // A child and a hoop
    s.at(0, 0, 0.72, (q) => {
      for (const [x, f] of [[-0.04, -0.2], [0.05, 0.14]]) { q.line(q.c.white, 0.065, [[x, -0.36], [f, -0.05]]); q.ball(q.c.dark, f + 0.03, -0.03, 0.06, 0.034); }
      q.blob(d.third, [[0.02, -0.72], [0.12, -0.62], [0.12, -0.5], [0.28, -0.26], [0.0, -0.22], [-0.26, -0.3], [-0.1, -0.5], [-0.1, -0.64]]);
      q.line(d.main, 0.07, [[-0.12, -0.46], [0.13, -0.46]]);
      q.line(d.third, 0.07, [[0.05, -0.62], [0.2, -0.58], [0.34, -0.62]]);
      q.ball(d.skin, 0.36, -0.62, 0.04);
      q.line(q.c.wood, 0.035, [[0.36, -0.62], [0.52, -0.5]]);
      head(q, d, 0.03, -0.82, 0.105);
      strawHat(q, q.c.yellow, d.main, 0.02, -0.92, 0.1, -0.2);
      q.line(d.main, 0.05, [[-0.12, -0.9], [-0.28, -0.8], [-0.36, -0.86]]);
    });
    const { ctx } = s;
    ctx.beginPath();
    ctx.ellipse(0.52, -0.24, 0.2, 0.24, 0, 0, TAU);
    ctx.strokeStyle = s.c.red;
    ctx.lineWidth = 0.05;
    ctx.stroke();
  } },
  { wide: 1.15, draw: (s, d) => { // The painter counts dots
    for (const [a, b] of [[0.16, 0.08], [0.5, 0.6], [0.34, 0.36]]) s.line(s.c.wood, 0.036, [[a, -0.86], [b, 0]]);
    s.mass(s.c.white, (k) => k.rect(0.12, -0.84, 0.46, 0.38), 0.05, 0.9);
    s.flat(s.c.leaf, (k) => k.rect(0.12, -0.6, 0.46, 0.14));
    s.flat(s.c.sky, (k) => k.rect(0.12, -0.68, 0.46, 0.09));
    s.ball(s.c.green, 0.24, -0.68, 0.07, 0.08);
    s.ball(s.c.red, 0.44, -0.62, 0.05, 0.04);
    s.line(s.c.wood, 0.045, [[0.08, -0.45], [0.6, -0.45]]);
    for (const [x, f] of [[-0.24, -0.28], [-0.14, -0.1]]) { s.line(d.second, 0.095, [[x, -0.4], [f, -0.04]]); s.ball(s.c.dark, f + 0.04, -0.02, 0.07, 0.034); }
    s.blob(d.main, [[-0.18, -0.8], [-0.07, -0.7], [-0.04, -0.4], [-0.02, -0.22], [-0.36, -0.22], [-0.33, -0.5], [-0.29, -0.72]]);
    s.line(s.cool(d.main), 0.075, [[-0.18, -0.7], [-0.08, -0.56], [0.06, -0.62]]);
    s.ball(d.skin, 0.06, -0.62, 0.036);
    s.line(s.c.dark, 0.022, [[0.05, -0.62], [0.17, -0.68]]);
    head(s, d, -0.16, -0.87);
    s.ball(s.c.red, -0.2, -0.95, 0.12, 0.05, -0.2);
  } },
  { wide: 1.0, draw: (s, d) => { // The pram is asleep
    s.blob(d.main, [[-0.16, -0.78], [-0.06, -0.68], [-0.08, -0.52], [0.02, -0.02], [-0.18, 0.02], [-0.4, 0], [-0.26, -0.52], [-0.26, -0.7]]);
    s.blob(s.c.white, [[-0.1, -0.52], [-0.05, -0.5], [0.0, -0.06], [-0.12, -0.05]]);
    s.line(s.cool(d.main), 0.07, [[-0.16, -0.7], [-0.04, -0.54], [0.12, -0.54]]);
    head(s, d, -0.15, -0.86);
    s.ball(s.c.white, -0.17, -0.94, 0.08, 0.05);
    s.line(s.c.dark, 0.034, [[0.1, -0.56], [0.24, -0.38]]);
    s.mass(d.second, (k) => { k.moveTo(0.18, -0.4); k.lineTo(0.72, -0.4); k.quadraticCurveTo(0.7, -0.16, 0.5, -0.15); k.lineTo(0.34, -0.15); k.quadraticCurveTo(0.2, -0.16, 0.18, -0.4); }, 0.18, 0.72);
    s.mass(s.cool(d.second), (k) => { k.moveTo(0.46, -0.4); k.arc(0.46, -0.4, 0.27, -Math.PI / 2, 0); k.closePath(); }, 0.4, 0.75);
    for (const x of [0.32, 0.58]) { s.ball(s.c.dark, x, -0.085, 0.09); s.ball(s.c.white, x, -0.085, 0.045); }
  } },
  { wide: 1.2, draw: (s, d) => { // A cloth, a basket and a slice of melon
    s.blob(s.c.white, [[-0.3, -0.02], [0.05, -0.07], [0.62, -0.04], [0.68, 0.05], [0.1, 0.09], [-0.24, 0.07]]);
    s.mass(s.c.wood, (k) => { k.moveTo(0.36, -0.18); k.lineTo(0.64, -0.18); k.lineTo(0.6, 0); k.lineTo(0.4, 0); k.closePath(); }, 0.36, 0.64);
    s.line(s.c.wood, 0.03, [[0.4, -0.18], [0.5, -0.34], [0.6, -0.18]]);
    s.flat(s.c.red, (k) => { k.arc(0.16, -0.06, 0.11, 0, Math.PI); k.closePath(); });
    s.line(s.c.green, 0.03, [[0.06, -0.03], [0.16, 0.05], [0.26, -0.03]]);
    s.blob(d.second, [[-0.52, 0.02], [-0.5, -0.16], [-0.3, -0.22], [-0.1, -0.08], [-0.06, 0.03]]);
    s.at(-0.38, -0.14, 0.98, (q) => torso(q, d, [0.26, -0.18], 0.05));
    strawHat(s, d.third, d.main, -0.36, -0.6, 0.082, 0.08);
  } },
];

/** The rowing boat, water line at y = 0 */
function boat(s: Sketch, d: Dress, e: Dress) {
  s.line(s.c.wood, 0.034, [[-0.02, -0.26], [0.34, 0.1]]);
  s.at(-0.2, -0.12, 0.9, (q) => { torso(q, d, [0.24, -0.16], 0.14); strawHat(q, q.c.yellow, d.second, 0.06, -0.5, 0.08, 0.1); });
  s.at(0.44, -0.12, 0.9, (q) => { q.blob(e.main, [[-0.2, 0.04], [-0.16, -0.12], [0.02, -0.16], [0.18, -0.04], [0.18, 0.05]]); torso(q, e, [-0.16, -0.2], -0.06); strawHat(q, e.third, e.second, -0.02, -0.5, 0.08, -0.1); parasol(q, e.third, e.second, 0.2, -0.62, 0.34, 0.36); });
  s.mass(d.third, (k) => { k.moveTo(-0.72, -0.2); k.quadraticCurveTo(0, -0.1, 0.86, -0.22); k.quadraticCurveTo(0.7, 0.1, 0.44, 0.12); k.lineTo(-0.44, 0.12); k.quadraticCurveTo(-0.64, 0.08, -0.72, -0.2); }, -0.72, 0.86);
  s.line(d.second, 0.045, [[-0.68, -0.16], [0, -0.07], [0.82, -0.17]]);
}
function sail(s: Sketch, d: Dress) {
  s.line(s.c.wood, 0.036, [[0, -1.05], [0, 0]]);
  s.mass(s.c.white, (k) => { k.moveTo(0.03, -1.02); k.quadraticCurveTo(0.52, -0.6, 0.46, -0.16); k.lineTo(0.03, -0.16); k.closePath(); }, -0.1, 0.7);
  s.mass(d.main, (k) => { k.moveTo(-0.03, -0.9); k.quadraticCurveTo(-0.12, -0.44, -0.38, -0.16); k.lineTo(-0.03, -0.16); k.closePath(); }, -0.4, 0.1);
  s.mass(d.second, (k) => { k.moveTo(-0.46, -0.1); k.lineTo(0.54, -0.1); k.quadraticCurveTo(0.42, 0.1, 0.24, 0.1); k.lineTo(-0.26, 0.1); k.quadraticCurveTo(-0.42, 0.06, -0.46, -0.1); }, -0.46, 0.54);
}
function swan(s: Sketch) {
  s.blob(s.c.white, [[-0.28, -0.12], [-0.1, -0.22], [0.14, -0.14], [0.2, 0.0], [-0.02, 0.06], [-0.2, 0.04]]);
  s.line(s.c.white, 0.06, [[0.14, -0.06], [0.24, -0.2], [0.17, -0.34], [0.24, -0.42]]);
  s.ball(s.c.white, 0.26, -0.42, 0.055, 0.045);
  s.poly(s.c.orange, [[0.3, -0.44], [0.4, -0.39], [0.3, -0.38]]);
}

/** Sunday laundry between two poles, 1.7 units wide */
function laundry(s: Sketch, d: Dress, roll: number) {
  const { c } = s;
  for (const x of [-0.92, 0.92]) s.line(c.wood, 0.055, [[x, 0], [x, -1.0]]);
  const rope = (x: number) => -0.96 + (1 - (x / 0.92) ** 2) * 0.12;
  s.line(c.dark, 0.022, [[-0.92, -0.96], [-0.46, rope(-0.46)], [0, rope(0)], [0.46, rope(0.46)], [0.92, -0.96]]);
  const hang = (x: number, draw: () => void) => { const { ctx } = s; ctx.save(); ctx.translate(x, rope(x)); ctx.rotate((roll - 0.3) * 0.2 + x * 0.05); draw(); ctx.restore(); };
  hang(-0.66, () => s.mass(c.white, (k) => { k.moveTo(-0.17, 0); k.lineTo(0.17, 0); k.quadraticCurveTo(0.22, 0.25, 0.15, 0.52); k.lineTo(-0.19, 0.5); k.closePath(); }, -0.2, 0.24));
  hang(-0.24, () => { s.poly(d.main, [[-0.09, 0], [0.09, 0], [0.24, 0.12], [0.17, 0.22], [0.1, 0.16], [0.12, 0.44], [-0.12, 0.44], [-0.1, 0.16], [-0.17, 0.22], [-0.24, 0.12]]); });
  hang(0.17, () => { s.poly(d.second, [[-0.12, 0], [0.12, 0], [0.16, 0.54], [0.05, 0.54], [0, 0.2], [-0.05, 0.54], [-0.16, 0.54]]); });
  for (const [k, x] of [0.42, 0.56].entries()) hang(x, () => s.line(k ? c.red : d.third, 0.07, [[0, 0.03], [0, 0.18], [0.07, 0.22]]));
  hang(0.76, () => s.poly(d.third, [[-0.07, 0], [0.07, 0], [0.16, 0.42], [-0.14, 0.44]]));
}

export const pointillistRiverbank: PatternGenerator = {
  name: 'pointillist-riverbank',
  displayName: 'Pointillist Riverbank',
  description:
    'A long quiet Sunday at the river, painted in nothing but dots: people with parasols, a rowing boat, a tuba player, a dog who shares the water, laundry on a line and sunlight through the leaves. Every colour is mixed from dots of its neighbours.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const vibration = getParam(options, paramDefs, 'vibration');
    const afternoon = getParam(options, paramDefs, 'afternoon');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 84);
    const [slideX, slideY, firstFigure, seedRoll, wave] = rolls(forkRand(rand), 5);
    const treeAt = forkPlaces(rand);
    const figureAt = forkPlaces(rand);
    const riverAt = forkPlaces(rand);
    const dressRand = forkRand(rand);

    const dim = night ? 0.13 : 0;
    const c: Colors = {
      red: near(look, 6, 0.48),
      rose: near(look, 350, 0.7),
      orange: near(look, 24, 0.62),
      yellow: near(look, 46, 0.8),
      green: near(look, 150, 0.36 - dim * 0.6),
      leaf: near(look, 100, 0.64 - dim * 1.6),
      blue: near(look, 214, 0.36 - dim * 0.4),
      sky: near(look, 205, 0.68 - dim * 1.4),
      violet: near(look, 285, 0.36),
      white: single ? lerpColor(ink, pale, 0.97) : pale,
      dark: lerpColor(ink, look.brights[0], 0.12),
      brass: near(look, 44, 0.74),
      wood: single ? toned(look, look.brights[0], 0.34) : lerpColor(near(look, 24, 0.4), ink, 0.12),
      skin: look.skins,
      hair: look.hairs,
    };
    // Light is warm and shade is cool, more so when the sun is low
    const sun = single ? pale : lerpColor(pale, lerpColor(c.yellow, c.orange, afternoon * 0.6), 0.45 + afternoon * 0.3);
    const dusk = single ? ink : lerpColor(near(look, 250, 0.24), ink, 0.15);
    const warm = (color: string) => lerpColor(color, sun, 0.2 + afternoon * 0.2);
    const cool = (color: string) => lerpColor(color, dusk, 0.3 + afternoon * 0.12);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const sketch = new Sketch(ctx, c, warm, cool);
    const paints = single ? (night ? [1, 0.86, 0.74, 0.95, 0.04] : [0, 0.12, 0.24, 0.04, 1]).map((share) => lerpColor(ink, pale, share)) : [c.red, near(look, 214, 0.3), c.violet, c.orange, near(look, 160, 0.28), c.rose, c.yellow, c.white];
    const dresses = Array.from({ length: 12 }, (_, k): Dress => {
      const own = rolls(dressRand, 4);
      const main = paints[wrap(k * 3 + Math.floor(seedRoll * 8), paints.length)];
      const others = paints.filter((color) => color !== main);
      const second = distinct(main, [others[Math.floor(own[0] * others.length)], c.white, c.dark], 110);
      return { main, second, third: distinct(second, [others[Math.floor(own[1] * others.length)], c.white, c.yellow, c.red], 110), skin: pick(c.skin, own[2]), hair: pick(c.hair, own[3]) };
    });

    // Water, then grass, and again: a river that comes back
    const PERIOD = 2.62;
    const WATER = 0.92;
    const grass = single ? lerpColor(ink, pale, night ? 0.3 : 0.84) : lerpColor(lerpColor(c.leaf, c.yellow, 0.14 + afternoon * 0.3), c.orange, afternoon * 0.12);
    const sunny = lerpColor(grass, sun, night ? 0.25 : 0.5);
    const shady = single ? lerpColor(grass, ink, 0.34) : lerpColor(lerpColor(c.green, c.blue, 0.25), grass, 0.3);
    const water = single ? lerpColor(ink, pale, night ? 0.12 : 0.6) : lerpColor(lerpColor(c.sky, c.blue, night ? 0.6 : 0.25), c.rose, afternoon * 0.2);
    const reach = Math.ceil(halfX * 4) + 2;
    const bank = (y: number, row: number, side: number, k: Ctx) => {
      // The lower bank is drawn backwards, so that both make one shape
      for (let i = -reach; i <= reach; i++) {
        const x = (side ? -i : i) / 4;
        k.lineTo(x, y + Math.sin(x * 0.9 + wave * 9 + row * 2.1 + side) * 0.09 + Math.sin(x * 2.3 + row + side * 2) * 0.03);
      }
    };
    sketch.flat(grass, (k) => k.rect(-halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2));
    const first = Math.floor(-halfY / PERIOD) - 2;
    const last = Math.ceil(halfY / PERIOD) + 1;
    const deck = 5;
    for (let row = first; row <= last; row++) {
      const top = (row + slideY - 0.5) * PERIOD;
      if (top > halfY + 1.7 || top + PERIOD < -halfY - 0.6) continue;
      const shore = top + WATER;
      // Grass first, because this meadow ends where the next river starts
      sketch.flat(grass, (k) => k.rect(-halfX - 1, shore - 0.2, halfX * 2 + 2, PERIOD - WATER + 0.4));
      const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
        for (let k = Math.floor((-halfX - margin) / step - 1); k * step < halfX + margin + step; k++) draw((k + slideX + shift) * step, k);
      };
      slots(1.3, 1, 0.2, (x, k) => {
        const [a, b, d] = rolls(treeAt(row, k + 500), 3);
        sketch.flat(sunny, (g) => g.ellipse(x + a * 0.6, shore + 0.3 + b * 1.1, 0.5 + d * 0.4, 0.13 + a * 0.08, 0, 0, TAU));
        sketch.flat(shady, (g) => g.ellipse(x + 0.65 + b * 0.5, shore + 0.25 + d * 1.2, 0.34 + a * 0.3, 0.08 + b * 0.05, 0, 0, TAU));
      });
      sketch.flat(water, (k) => { bank(top, row, 0, k); bank(shore, row, 1, k); k.closePath(); });
      // Light and shade lie flat on the water
      slots(0.5, 0.5, 0, (x, k) => {
        const own = rolls(riverAt(row, k + 700), 5);
        const y = top + 0.14 + own[0] * (WATER - 0.24);
        sketch.line(own[1] < 0.5 ? lerpColor(water, sun, night ? 0.4 : 0.72) : lerpColor(water, dusk, 0.36), 0.045, [[x, y], [x + 0.2 + own[2] * 0.4, y]]);
        if (own[3] < 0.35) sketch.line(lerpColor(water, c.green, 0.6), 0.05, [[x + 0.1, top + 0.1], [x + 0.35 + own[4] * 0.2, top + 0.1]]);
      });
      slots(2.7, 1, 0.1, (x, k) => {
        const own = rolls(riverAt(row, k), 5);
        const [d, e] = [dresses[Math.floor(own[0] * 12)], dresses[(Math.floor(own[0] * 12) + 5) % 12]];
        const y = top + WATER * 0.62 + (own[1] - 0.5) * 0.12;
        const kind = wrap(k + row * 2 + Math.floor(firstFigure * 3), 3);
        const mirror = own[2] < 0.5;
        const under = lerpColor(water, dusk, 0.42);
        if (kind === 0) { sketch.flat(under, (g) => g.ellipse(x + 0.05, y + 0.13, 0.78, 0.1, 0, 0, TAU)); sketch.at(x, y, 0.92, (s) => boat(s, d, e), 0, mirror); }
        else if (kind === 1) { sketch.flat(under, (g) => g.ellipse(x + 0.05, y + 0.12, 0.5, 0.08, 0, 0, TAU)); sketch.at(x, y, 0.95, (s) => sail(s, d), 0.03, mirror); }
        else for (const [q, dx] of [[0, -0.3], [1, 0.32]]) { sketch.flat(under, (g) => g.ellipse(x + dx, y + q * 0.1 + 0.06, 0.26, 0.05, 0, 0, TAU)); sketch.at(x + dx, y + q * 0.1, 0.95, swan, 0, q === (mirror ? 1 : 0)); }
      });
      // Long shadows in the grass, then the trees
      const long = 0.5 + afternoon * 0.9;
      const cast = (x: number, y: number, wide: number, reach: number) => sketch.flat(shady, (g) => { g.moveTo(x - wide * 0.5, y - 0.03); g.quadraticCurveTo(x + reach * 0.6, y - 0.09, x + reach, y + 0.03); g.quadraticCurveTo(x + reach * 0.6, y + 0.11, x - wide * 0.5, y + 0.05); g.closePath(); });
      slots(2.7, 2, 0.6, (x0, k) => {
        const own = rolls(treeAt(row, k), 10);
        const [x, y] = [x0 + (own[0] - 0.5) * 0.36, shore + 0.36 + own[1] * 0.14];
        const washing = wrap(k * 2 + row, 5) === 0;
        if (washing) {
          cast(x, y + 0.08, 1.8, 1.0);
          sketch.at(x, y + 0.12, 1, (s) => laundry(s, dresses[Math.floor(own[2] * 12)], own[3]));
          return;
        }
        sketch.flat(shady, (g) => g.ellipse(x + 0.5 * long, y + 0.06, 0.6 + long * 0.35, 0.16, 0, 0, TAU));
        sketch.mass(c.wood, (g) => { g.moveTo(x - 0.11, y + 0.04); g.quadraticCurveTo(x - 0.05, y - 0.4, x - 0.08, y - 1.0); g.lineTo(x + 0.08, y - 1.0); g.quadraticCurveTo(x + 0.05, y - 0.4, x + 0.13, y + 0.04); g.closePath(); }, x - 0.1, x + 0.12);
        const crown = single ? lerpColor(ink, pale, (night ? 0.44 : 0.3) + own[4] * 0.08) : lerpColor(c.green, c.leaf, own[4] * 0.5);
        const puffs = Array.from({ length: 7 }, (_, i): [number, number, number] => [x + Math.cos(i * 0.9 + own[5]) * 0.4 * (i % 2 ? 1 : 0.62), y - 1.16 + Math.sin(i * 0.9 + own[5]) * 0.26, 0.27 + ((i * 0.37 + own[6]) % 1) * 0.1]);
        for (const [px, py, r] of puffs) sketch.ball(crown, px, py, r, r * 0.86);
        // The sun comes through
        for (let i = 0; i < 9; i++) sketch.flat(i % 3 ? lerpColor(crown, sun, 0.5) : lerpColor(crown, dusk, 0.4), (g) => g.ellipse(x + Math.sin(i * 2.4 + own[7] * 6) * 0.48, y - 1.18 + Math.cos(i * 1.7 + own[8] * 6) * 0.28, 0.09, 0.05, 0, 0, TAU));
      });
      // Two rows of people, the front one larger
      for (const [line, [deep2, step, size]] of ([[0.86, 1.16, 0.8], [1.52, 1.32, 1]] as const).entries()) slots(step, 1, line * 0.5 + row * 0.27, (x0, k) => {
        const own = rolls(figureAt(row * 2 + line, k), 6);
        const serial = k * deck + (row * 2 + line) * 3 + Math.floor(firstFigure * FIGURES.length);
        const { wide, draw } = FIGURES[wrap(serial, FIGURES.length)];
        const [x, y] = [x0 + (own[0] - 0.5) * 0.2, shore + deep2 + (own[1] - 0.5) * 0.12];
        cast(x, y, wide * size * 0.7, long * size);
        const dress = dresses[wrap(k * 7 + row * 5 + line * 3, 12)];
        sketch.at(x, y, size, (s) => draw(s, dress, own[2]), 0, own[3] < 0.45);
      });
    }
    ctx.restore();

    // ── Now everything becomes dots ─────────
    const { data } = ctx.getImageData(0, 0, width, height);
    const step = Math.max(3.4, unit * 0.0345) * dotSize;
    const cache = new Map<number, string[]>();
    /** What a colour is made of: itself, its sunny side, its shade and two neighbours */
    const mixes = (r: number, g: number, b: number) => {
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let list = cache.get(key);
      if (!list) {
        const part = (v: number) => Math.min(255, (v >> 3) * 8 + 4).toString(16).padStart(2, '0');
        const base = `#${part(r)}${part(g)}${part(b)}`;
        const by = (0.12 + vibration * 0.34) * (single ? 0.5 : 1);
        const { h } = rgbToHsl(...hexToRgb(base));
        const beside = single ? [ink, pale] : [nearestHue(look.brights, (h + 38) % 360), nearestHue(look.brights, (h + 322) % 360)];
        list = [base, lerpColor(base, sun, by), lerpColor(base, dusk, by * 0.9), lerpColor(base, beside[0], by * 0.8), lerpColor(base, beside[1], by * 0.8), lerpColor(base, single ? pale : nearestHue(look.brights, (h + 180) % 360), by * 0.62)];
        cache.set(key, list);
      }
      return list;
    };
    const salt = seedRoll * 97 + 3;
    const noise = (a: number, b: number) => Math.abs(Math.sin(a * 127.1 + b * 311.7 + salt) * 43758.5453) % 1;
    // Dots that reach over the edge of the visible frame take the colour of the edge, on a larger canvas as well
    const inFrame = (v: number, size: number) => {
      const half = size / 2 / getOversampleScale(options);
      const [low, high] = [size / 2 - half, size / 2 + half - 1];
      const spot = Math.round(v);
      const held = spot < low && spot > low - step * 2 ? low : spot > high && spot < high + step * 2 ? high : spot;
      return Math.max(0, Math.min(size - 1, Math.round(held)));
    };
    const sample = (x: number, y: number) => (inFrame(y, height) * width + inFrame(x, width)) * 4;
    const layer = (gap: number, radius: number, off: number, choose: (n: number) => number, share: number, edgesOnly = false) => {
      const groups = new Map<string, number[]>();
      const [nx, ny] = [Math.ceil(width / 2 / gap) + 1, Math.ceil(height / 2 / (gap * 0.866)) + 1];
      for (let j = -ny; j <= ny; j++) for (let i = -nx; i <= nx; i++) {
        const [n1, n2, n3] = [noise(i + off, j), noise(i, j + off + 31), noise(i + 57 + off, j + 13)];
        if (n3 > share) continue;
        const x = width / 2 + (i + (wrap(j, 2) ? 0.5 : 0) + off * 0.29 + (n1 - 0.5) * 0.42) * gap;
        const y = height / 2 + (j + off * 0.31 + (n2 - 0.5) * 0.42) * gap * 0.866;
        const at = sample(x, y);
        if (edgesOnly) {
          let most = 0;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const other = sample(x + dx * gap * 1.3, y + dy * gap * 1.3);
            most = Math.max(most, Math.abs(data[at] - data[other]) + Math.abs(data[at + 1] - data[other + 1]) + Math.abs(data[at + 2] - data[other + 2]));
          }
          if (most < 70) continue;
        }
        const color = mixes(data[at], data[at + 1], data[at + 2])[choose(noise(i * 3 + 7, j * 5 + off))];
        const spots = groups.get(color);
        const r = radius * gap * (0.86 + n1 * 0.28);
        if (spots) spots.push(x, y, r);
        else groups.set(color, [x, y, r]);
      }
      // Sorted, because overlapping dots must not depend on which one came first
      for (const [color, spots] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let k = 0; k < spots.length; k += 3) {
          ctx.moveTo(spots[k] + spots[k + 2], spots[k + 1]);
          ctx.arc(spots[k], spots[k + 1], spots[k + 2], 0, TAU);
        }
        ctx.fill();
      }
    };
    ctx.fillStyle = single ? grass : lerpColor(night ? ink : pale, grass, 0.4);
    ctx.fillRect(0, 0, width, height);
    layer(step, 0.6, 0, (n) => (n < 0.4 ? 0 : n < 0.62 ? 1 : n < 0.82 ? 2 : 3), 1);
    layer(step * 1.12, 0.34, 1, (n) => 1 + Math.floor(n * 4.999), 0.7);
    // Small careful dots where one thing ends and the next begins
    layer(step * 0.62, 0.52, 2, (n) => (n < 0.7 ? 0 : n < 0.85 ? 1 : 2), 1, true);
  },
};
