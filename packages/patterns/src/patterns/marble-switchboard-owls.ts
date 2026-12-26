import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boardSize', label: 'Board Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'channelTurns', label: 'Channel Turns', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'operators', label: 'Operators', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

interface Exchange {
  look: Look;
  red: string;
  gold: string;
  blue: string;
  green: string;
  wood: string;
  bark: string;
  dark: string;
}

function marble(pen: Pen, { look }: Exchange, color: string, x: number, y: number, r = 0.1) {
  pen.ball(color, x, y, r, r, 0, r * 0.24);
  pen.disc(light(look, color, 0.7), x - r * 0.34, y - r * 0.36, r * 0.26);
}

interface OwlPose {
  /** Hands of the wings, from the middle */
  wings?: readonly [Dot, Dot];
  mood?: 'awake' | 'shut' | 'worried' | 'glad';
  nod?: number;
  belly?: (pen: Pen) => void;
  held?: (pen: Pen) => void;
  set?: boolean;
}

/** From the front, sits on y = 0, about one unit high */
function owl(pen: Pen, tones: Exchange, coat: string, x: number, y: number, size: number, { wings = [[-0.34, -0.2], [0.34, -0.2]], mood = 'awake', nod = 0, belly, held, set = true }: OwlPose = {}, old = false) {
  const { look, gold, red } = tones;
  const { ink, pale } = look;
  const soft = lerpColor(coat, pale, 0.62);
  const edge = deep(look, coat, 0.32);
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) for (const d of [-0.05, 0, 0.05]) p.ball(gold, s * 0.12 + d, -0.01, 0.03, 0.045);
    p.blob(coat, [[-0.24, -0.04], [-0.33, -0.3], [-0.27, -0.58], [0, -0.66], [0.27, -0.58], [0.33, -0.3], [0.24, -0.04], [0, 0]]);
    p.ball(soft, 0, -0.26, 0.2, 0.23, 0, 0);
    if (p.pixel > 40) for (const [fx, fy] of [[-0.1, -0.36], [0.02, -0.36], [0.12, -0.34], [-0.05, -0.24], [0.08, -0.23], [-0.1, -0.13], [0.03, -0.12]]) p.arc(edge, 0.022, fx, fy, 0.045, 0.2, Math.PI - 0.2);
    belly?.(p);
    p.at(0, -0.68, 1, (h) => {
      for (const s of [-1, 1]) h.poly(coat, [[s * 0.1, -0.2], [s * 0.3, -0.36], [s * 0.3, -0.06]]);
      h.ball(coat, 0, 0, 0.32, 0.27);
      for (const s of [-1, 1]) {
        h.ball(soft, s * 0.135, 0, 0.15, 0.15, 0, 0);
        if (mood === 'shut' || mood === 'glad') h.arc(ink, 0.032, s * 0.135, mood === 'glad' ? 0.03 : -0.02, 0.07, mood === 'glad' ? Math.PI + 0.2 : 0.2, mood === 'glad' ? TAU - 0.2 : Math.PI - 0.2);
        else {
          h.ball(gold, s * 0.135, 0, 0.1, 0.1, 0, 0.016);
          h.disc(ink, s * 0.135 + (mood === 'worried' ? 0.03 : 0), mood === 'worried' ? 0.03 : 0, 0.055);
          h.disc(pale, s * 0.135 - 0.02, -0.025, 0.018);
        }
        if (mood === 'worried') h.line(edge, 0.035, [s * 0.06, -0.17], [s * 0.22, -0.12]);
        // Eyebrows that have seen everything
        if (old) h.limb(pale, [[s * 0.04, -0.12], [s * 0.2, -0.2], [s * 0.4, -0.12]], [0.04, 0.045, 0.012]);
      }
      h.poly(red, [[-0.05, 0.05], [0.05, 0.05], [0, 0.15]], 0.014);
      if (!set) return;
      h.arc(ink, 0.045, 0, 0, 0.33, Math.PI * 1.05, Math.PI * 1.95);
      for (const s of [-1, 1]) h.box(tones.blue, s * 0.33 - 0.055, -0.08, 0.11, 0.18, 0.04);
      h.curve(ink, 0.026, [[0.33, 0.08], [0.26, 0.2], [0.12, 0.2]]);
      h.ball(ink, 0.11, 0.2, 0.035);
    }, nod);
    for (const i of [0, 1] as const) {
      const s = i ? 1 : -1;
      const [wx, wy] = wings[i];
      p.limb(deep(look, coat, 0.14), [[s * 0.27, -0.46], [(s * 0.34 + wx) / 2 + s * 0.06, (wy - 0.42) / 2], [wx, wy]], [0.075, 0.09, 0.03]);
    }
    if (held) p.at(wings[1][0], wings[1][1], 1, held);
  }, 0, false, pen.rim / size);
}

interface Shift {
  pen: Pen;
  tones: Exchange;
  coat: string;
  roll: number;
  /** Colour of the marble at hand */
  ball: string;
  /** From the ledge up to the board */
  gap: number;
}

/** Below the board: the ledge is at zero, the lower edge of the board at `-gap` */
const SHIFTS: readonly ((shift: Shift) => void)[] = [
  ({ pen, tones, coat, ball }) => owl(pen, tones, coat, 0, 0, 0.92, { wings: [[-0.4, -0.12], [0.3, -1.02]], held: (p) => marble(p, tones, ball, 0.02, -0.08, 0.1) }),
  ({ pen, tones, coat }) => { // Red: come to dinner
    owl(pen, tones, coat, -0.26, 0, 0.88, { wings: [[-0.42, -0.3], [0.4, -0.5]], mood: 'glad' });
    pen.ball(tones.look.pale, 0.38, -0.1, 0.24, 0.07);
    pen.form(tones.blue, (c) => {
      c.moveTo(0.16, -0.28);
      c.lineTo(0.6, -0.28);
      c.quadraticCurveTo(0.58, -0.02, 0.38, -0.02);
      c.quadraticCurveTo(0.18, -0.02, 0.16, -0.28);
      c.closePath();
    });
    marble(pen, tones, tones.red, 0.38, -0.36, 0.13);
    for (const x of [0.28, 0.46]) pen.curve(tones.look.pale, 0.026, [[x, -0.56], [x + 0.05, -0.64], [x - 0.02, -0.72], [x + 0.04, -0.8]]);
  },
  ({ pen, tones, coat, ball }) => { // Swallowed one
    owl(pen, tones, coat, 0, 0, 0.96, { wings: [[-0.2, -0.16], [0.2, -0.16]], mood: 'worried', belly: (p) => {
      p.ball(tones.look.pale, 0, -0.26, 0.15, 0.15, 0, 0.014);
      marble(p, tones, ball, 0, -0.26, 0.1);
    } });
    for (const s of [-1, 1]) pen.arc(tones.look.pale, 0.024, 0, -0.26, 0.42, s < 0 ? Math.PI - 0.3 : -0.3, s < 0 ? Math.PI + 0.3 : 0.3);
  },
  ({ pen, tones, coat, gap, ball }) => { // The bat has the wrong number again
    const { look } = tones;
    const fur = lerpColor(look.ink, near(look, 280, 0.5), 0.55);
    owl(pen, tones, coat, -0.3, 0, 0.84, { wings: [[-0.38, -0.2], [0.24, -0.62]], mood: 'shut', nod: -0.1 });
    pen.at(0.4, -gap, 0.88, (p) => {
      for (const s of [-1, 1]) {
        p.line(look.ink, 0.03, [s * 0.05, -0.04], [s * 0.05, 0.12]);
        p.poly(fur, [[s * 0.06, 0.16], [s * 0.42, 0.14], [s * 0.5, 0.46], [s * 0.36, 0.38], [s * 0.26, 0.52], [s * 0.18, 0.4], [s * 0.06, 0.48]]);
      }
      p.ball(fur, 0, 0.32, 0.15, 0.21);
      p.ball(fur, 0, 0.58, 0.17, 0.15);
      for (const s of [-1, 1]) {
        p.poly(fur, [[s * 0.04, 0.68], [s * 0.18, 0.86], [s * 0.17, 0.62]]);
        p.ball(look.pale, s * 0.06, 0.57, 0.042, 0.05, 0, 0.01);
        p.disc(look.ink, s * 0.06, 0.58, 0.02);
      }
      p.arc(look.pale, 0.02, 0, 0.5, 0.05, Math.PI + 0.3, TAU - 0.3);
      marble(p, tones, ball, 0.32, 0.6, 0.09);
    });
  },
  ({ pen, tones, roll }) => { // The oldest does it all with her eyes closed
    const coat = lerpColor(tones.look.ink, tones.look.pale, 0.66 + roll * 0.1);
    owl(pen, tones, coat, 0, 0, 1, { wings: [[-0.42, -0.72], [0.42, -0.72]], mood: 'shut' }, true);
    for (const [i, x, y] of [[0, -0.5, -0.92], [1, 0.5, -0.92], [2, -0.3, -1.16], [3, 0.3, -1.16], [4, 0, -1.24]]) marble(pen, tones, [tones.red, tones.gold, tones.blue, tones.green, tones.look.pale][i], x, y, 0.085);
  },
  ({ pen, tones, coat }) => { // A nest of marbles
    owl(pen, tones, coat, -0.1, -0.12, 0.88, { wings: [[-0.36, -0.12], [0.36, -0.12]], mood: 'glad' });
    for (let i = 0; i < 6; i++) marble(pen, tones, [tones.gold, tones.blue, tones.red, tones.green][i % 4], -0.48 + i * 0.17, -0.2 + (i % 2) * 0.05, 0.085);
    pen.blob(tones.wood, [[-0.6, -0.18], [-0.1, -0.1], [0.42, -0.18], [0.3, 0.02], [-0.48, 0.02]]);
    for (const x of [-0.4, -0.1, 0.2]) pen.line(tones.dark, 0.022, [x - 0.1, -0.1], [x + 0.12, -0.03]);
  },
  ({ pen, tones, coat, ball }) => { // Teaches the small one
    owl(pen, tones, coat, -0.24, 0, 0.94, { wings: [[-0.38, -0.2], [0.36, -0.36]] });
    owl(pen, tones, lerpColor(coat, tones.look.pale, 0.3), 0.4, 0, 0.56, { wings: [[-0.36, -0.7], [0.36, -0.7]], mood: 'glad', set: false });
    marble(pen, tones, ball, 0.4, -0.66, 0.1);
  },
  ({ pen, tones, coat }) => { // Listens to three at once
    owl(pen, tones, coat, 0, 0, 0.92, { wings: [[-0.3, -0.66], [0.3, -0.66]], nod: 0.2, mood: 'worried' });
    for (const s of [-1, 1]) for (const r of [0.5, 0.6]) pen.arc(tones.gold, 0.026, 0, -0.62, r, s < 0 ? Math.PI - 0.24 : -0.24, s < 0 ? Math.PI + 0.24 : 0.24);
  },
];

// scheme-mode: semantic — bg and the darkest tone make the night, foregrounds wood, owls and marbles
export const marbleSwitchboardOwls: PatternGenerator = {
  name: 'marble-switchboard-owls',
  displayName: 'Marble Switchboard Owls',
  description:
    'At night the owls connect the forest by rolling marbles: a red one means come to dinner, one marble has been swallowed, a bat has the wrong number again, and the oldest owl does it all with her eyes closed.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boardSize = getParam(options, paramDefs, 'boardSize');
    const channelTurns = getParam(options, paramDefs, 'channelTurns');
    const operators = getParam(options, paramDefs, 'operators');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.196, 53);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const deck = deckOf(forkRand(rand), SHIFTS.length);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);

    const tint = [215, 170, 260][Math.floor(hue * 3)];
    const sky = night ? lerpColor(bg, vivid(look, tint, 0.4), 0.24) : single ? lerpColor(ink, pale, 0.1) : lerpColor(ink, vivid(look, tint, 0.46, 60), 0.56);
    const wood = single ? lerpColor(ink, pale, 0.62) : near(look, 32, 0.62);
    const tones: Exchange = {
      look, wood, bark: single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 22, 0.36), ink, 0.24), dark: single ? lerpColor(ink, pale, 0.16) : lerpColor(near(look, 22, 0.3), ink, 0.5),
      red: near(look, 4, 0.54), gold: near(look, 44, 0.74), blue: single ? lerpColor(ink, pale, 0.76) : vivid(look, 208, 0.62, 64), green: near(look, 145, 0.58),
    };
    const coats = single ? [0.5, 0.72, 0.4].map((by) => lerpColor(ink, pale, by)) : [near(look, 26, 0.56), lerpColor(near(look, 20, 0.44), pale, 0.1), near(look, 345, 0.56), lerpColor(ink, pale, 0.5), near(look, 40, 0.66)].map((color) => distinct(sky, [color, light(look, color, 0.4), pale], 60));
    const balls = [tones.red, tones.gold, tones.blue, pale, tones.green];

    const TILE = 0.37 * boardSize;
    const [ROWS, COLS] = [3, 9];
    const [BW, BH] = [TILE * COLS, TILE * ROWS];
    const POST = 0.42;
    const GAP = 1.06;
    const [WIDE, HIGH] = [BW + POST + 0.08, BH + GAP + 0.24];
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [c0, c1] = span(halfX, offX, WIDE, 1);
    const [r0, r1] = span(halfY, offY, HIGH, 1);
    // Leaves and stars between the trunks
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [x, y] = [offX + col * WIDE, offY + row * HIGH];
      for (let i = 0; i < 9; i++) {
        const own = rolls(placeAt(row, col, 30 + i), 4);
        const [px, py] = [x + own[0] * WIDE, y - own[1] * GAP * 0.9];
        if (i < 4) pen.disc(lerpColor(sky, tones.green, 0.24), px, y - GAP + own[1] * 0.3, 0.3 + own[2] * 0.2, 0.22);
        else pen.form(lerpColor(sky, tones.gold, 0.7), (c) => starTrace(c, px, py, 0.03 + own[2] * 0.03, 4, 0.4), 0);
      }
    }
    for (let col = c0; col <= c1; col++) {
      // Trunks go through the whole picture
      const x = offX + col * WIDE - POST / 2;
      const own = rolls(placeAt(0, col, 60), 3);
      const sway = (y: number) => Math.sin(y * 0.9 + own[0] * TAU) * 0.03;
      pen.form(tones.bark, (c) => {
        for (let y = -halfY - 0.3; y <= halfY + 0.6; y += 0.4) c.lineTo(x - POST / 2 + sway(y), y);
        for (let y = halfY + 0.5; y >= -halfY - 0.3; y -= 0.4) c.lineTo(x + POST / 2 + sway(y + 2), y);
        c.closePath();
      });
      for (const s of [-0.1, 0.02, 0.12]) pen.stroke(tones.dark, 0.026, (c) => {
        const from = Math.floor((-halfY - own[1]) / 0.9) - 1;
        for (let i = from; i * 0.9 < halfY + 1; i++) {
          const y = i * 0.9 + own[1] + s * 2.4;
          c.moveTo(x + s, y);
          c.quadraticCurveTo(x + s + 0.04, y + 0.25, x + s, y + 0.5);
        }
      });
    }

    for (let row = r0; row <= r1; row++) {
      const y = offY + row * HIGH;
      for (let col = c0; col <= c1; col++) {
        const x = offX + col * WIDE;
        const serial = col + row * 3 + Math.floor(first * 8);
        const [bx, by] = [x + 0.04, y - GAP - BH];
        // The ledge
        pen.box(tones.bark, x - 0.1, y, BW + 0.28, 0.13, 0.05);
        pen.box(wood, bx - 0.06, by - 0.07, BW + 0.12, BH + 0.14, 0.08);
        for (let i = 1; i < 4; i++) pen.line(deep(look, wood, 0.14), 0.016, [bx, by + (i / 4) * BH + 0.03], [bx + BW, by + (i / 4) * BH + 0.03]);
        for (const [sx, sy] of [[-0.01, -0.02], [BW + 0.01, -0.02], [-0.01, BH + 0.02], [BW + 0.01, BH + 0.02]]) pen.disc(tones.dark, bx + sx, by + sy, 0.024);
        // Tiles whose lines always go on in the next one
        const paths: ((c: Ctx) => void)[] = [];
        const h = TILE / 2;
        for (let r = 0; r < ROWS; r++) for (let q = 0; q < COLS; q++) {
          const own = rolls(placeAt(row, col, 100 + r * 20 + q), 2);
          const [tx, ty] = [bx + (q + 0.5) * TILE, by + (r + 0.5) * TILE];
          if (own[0] < channelTurns) {
            const s = own[1] < 0.5 ? 1 : -1;
            paths.push((c) => {
              c.moveTo(tx - h, ty);
              c.quadraticCurveTo(tx, ty, tx, ty - s * h);
              c.moveTo(tx + h, ty);
              c.quadraticCurveTo(tx, ty, tx, ty + s * h);
            });
          } else paths.push((c) => {
            c.moveTo(tx - h, ty);
            c.lineTo(tx + h, ty);
            c.moveTo(tx, ty - h);
            c.lineTo(tx, ty + h);
          });
        }
        pen.clip((c) => c.rect(bx, by, BW, BH), () => {
          const all = (c: Ctx) => paths.forEach((path) => path(c));
          pen.stroke(light(look, wood, 0.4), TILE * 0.52, all);
          pen.stroke(tones.dark, TILE * 0.44, all);
          pen.stroke(lerpColor(tones.dark, wood, 0.24), TILE * 0.24, all);
        });
        for (let i = 0; i < 9; i++) {
          const own = rolls(placeAt(row, col, 200 + i), 3);
          // Marbles wait where two tiles meet
          const q = 1 + ((i * 3 + Math.floor(own[0] * 2)) % (COLS - 1));
          marble(pen, tones, balls[wrap(i + serial, 5)], bx + q * TILE, by + ((i % ROWS) + 0.5) * TILE, TILE * 0.27);
        }
        for (const slot of [0, 1]) {
          const own = rolls(placeAt(row, col, slot + 1), 4);
          const sx = bx + BW * (slot ? 0.76 : 0.25) + (own[0] - 0.5) * 0.12;
          // A short pipe comes down between the two
          if (!slot) {
            pen.flat(tones.dark, bx + BW / 2 - 0.1, by + BH, 0.2, 0.3);
            pen.box(wood, bx + BW / 2 - 0.15, by + BH + 0.24, 0.3, 0.1, 0.03);
            marble(pen, tones, balls[wrap(serial, 3)], bx + BW / 2, y - 0.1 - own[3] * 0.4, 0.1);
          }
          if (own[1] >= operators) continue;
          pen.at(sx, y, 0.98, (p) => SHIFTS[deck[wrap(serial * 2 + slot, SHIFTS.length)]]({ pen: p, tones, coat: coats[wrap(serial * 2 + slot * 3, coats.length)], roll: own[2], ball: balls[wrap(serial + slot * 2, 5)], gap: GAP - 0.07 }), 0, own[2] < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
