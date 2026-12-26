import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'deskRows', label: 'Desk Rows', min: 2, max: 4, step: 0.25, defaultValue: 3 },
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.85, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'luckSigns', label: 'Luck Signs', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Cloth, tiles and other ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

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

interface Luck {
  look: Look;
  red: string;
  gold: string;
  white: string;
  black: string;
  wood: string;
  green: string;
}

interface Neko {
  fur: string;
  /** Patches of a three-coloured cat */
  patch: string | null;
  bib: string;
  print: Print;
}

type Paw = 'up' | 'down' | 'high' | 'phone' | 'desk' | 'stamp' | 'chin';

function pawPrint(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.disc(color, x, y + r * 0.3, r * 0.56, r * 0.44);
  for (const [dx, dy] of [[-0.62, -0.2], [-0.22, -0.56], [0.22, -0.56], [0.62, -0.2]]) pen.disc(color, x + dx * r, y + dy * r, r * 0.2, r * 0.24);
}

/** An old gold coin: long, round at the ends, with a paw */
function koban(pen: Pen, { look, gold }: Luck, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.ball(gold, 0, 0, 0.66, 1);
    p.stroke(deep(look, gold, 0.4), 0.09, (c) => c.ellipse(0, 0, 0.48, 0.8, 0, 0, TAU));
    pawPrint(p, deep(look, gold, 0.5), 0, 0, 0.34);
  }, turn, false, 0.12);
}

/** A cat sits on y = 0, about 1.2 high with the paw */
function neko(pen: Pen, luck: Luck, { fur, patch, bib, print }: Neko, left: Paw, right: Paw, mood: 'smile' | 'shut' | 'sleep' | 'open', nod = 0) {
  const { look, gold, red } = luck;
  const line = distinct(fur, [look.ink, look.pale], 95);
  const pink = look.single ? lerpColor(fur, line, 0.3) : near(look, 4, 0.58);
  const body: Dot[] = [[0, -0.62], [0.24, -0.54], [0.37, -0.22], [0.33, 0], [0, 0.02], [-0.33, 0], [-0.37, -0.22], [-0.24, -0.54]];
  pen.limb(fur, [[0.26, -0.06], [0.48, -0.08], [0.52, -0.26], [0.44, -0.34]], [0.07, 0.065, 0.06, 0.05]);
  pen.blob(fur, body);
  if (patch) pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(patch, 0.3, -0.36, 0.16, 0.2);
    pen.disc(look.ink, -0.32, -0.12, 0.13, 0.16);
  });
  const paw = (s: number, how: Paw) => {
    if (how === 'up' || how === 'high') {
      const h = how === 'high' ? 0.16 : 0;
      pen.limb(fur, [[s * 0.25, -0.44], [s * 0.45, -0.68], [s * 0.42, -1.0 - h]], [0.1, 0.095, 0.09]);
      pen.ball(fur, s * 0.41, -1.04 - h, 0.115, 0.105);
      pen.disc(pink, s * 0.41, -1.01 - h, 0.045, 0.036);
      for (const k of [-1, 0, 1]) pen.disc(pink, s * 0.41 + k * 0.052, -1.085 - h + Math.abs(k) * 0.014, 0.019, 0.022);
    } else if (how === 'phone') pen.limb(fur, [[s * 0.24, -0.42], [s * 0.46, -0.5], [s * 0.38, -0.74]], [0.1, 0.09, 0.08]);
    else if (how === 'stamp') pen.limb(fur, [[s * 0.24, -0.42], [s * 0.44, -0.44], [s * 0.4, -0.3]], [0.1, 0.09, 0.08]);
    else if (how === 'chin') pen.limb(fur, [[s * 0.24, -0.34], [s * 0.34, -0.42], [s * 0.2, -0.6]], [0.1, 0.09, 0.08]);
    else pen.limb(fur, [[s * 0.22, -0.4], [s * 0.26, -0.24], [s * 0.18, how === 'desk' ? -0.2 : -0.06]], [0.1, 0.09, 0.085]);
  };
  if (left !== 'chin') paw(-1, left);
  if (right !== 'chin') paw(1, right);
  // Bib, bell
  const cloth = (c: Ctx) => {
    c.moveTo(-0.2, -0.56);
    c.lineTo(0.2, -0.56);
    c.quadraticCurveTo(0.24, -0.28, 0, -0.26);
    c.quadraticCurveTo(-0.24, -0.28, -0.2, -0.56);
    c.closePath();
  };
  printed(pen, bib, cloth, [-0.24, -0.56, 0.24, -0.24], print, distinct(bib, [gold, look.pale, look.ink], 70), 0.1);
  pen.at(0, -0.76, 1, (h) => {
    for (const s of [-1, 1]) {
      h.poly(s > 0 && patch ? patch : fur, [[s * 0.33, -0.08], [s * 0.31, -0.38], [s * 0.08, -0.25]]);
      h.facet(pink, [s * 0.27, -0.16], [s * 0.27, -0.31], [s * 0.15, -0.23]);
    }
    const head = (c: Ctx) => c.ellipse(0, 0, 0.35, 0.28, 0, 0, TAU);
    h.form(fur, head);
    if (patch) h.clip(head, () => {
      h.disc(patch, 0.26, -0.2, 0.2, 0.17);
      h.disc(look.ink, -0.28, -0.22, 0.13, 0.13);
    });
    for (const s of [-1, 1]) {
      const x = s * 0.14;
      if (mood === 'shut') h.arc(line, 0.03, x, 0, 0.05, Math.PI + 0.1, TAU - 0.1);
      else if (mood === 'sleep') h.arc(line, 0.03, x, -0.03, 0.05, 0.1, Math.PI - 0.1);
      else h.disc(line, x, -0.02, 0.033, 0.045);
      for (const y of [0.05, 0.11]) h.line(line, 0.014, [s * 0.22, y], [s * 0.33, y + (y - 0.08) * 0.8]);
      h.disc(lerpColor(pink, fur, 0.35), s * 0.22, 0.09, 0.045, 0.03);
    }
    h.poly(pink, [[-0.03, 0.05], [0.03, 0.05], [0, 0.08]], 0.008);
    if (mood === 'open') h.disc(line, 0, 0.14, 0.04, 0.045);
    else for (const s of [-1, 1]) h.arc(line, 0.022, s * 0.036, 0.095, 0.036, 0.1, Math.PI - 0.1);
  }, nod);
  pen.limb(red, [[-0.19, -0.52], [0, -0.48], [0.19, -0.52]], [0.035, 0.035, 0.035]);
  pen.ball(gold, 0, -0.44, 0.06);
  pen.line(deep(look, gold, 0.6), 0.016, [-0.05, -0.43], [0.05, -0.43]);
  if (left === 'chin') paw(-1, left);
  if (right === 'chin') paw(1, right);
}

function telephone(pen: Pen, color: string, x: number, y: number, lifted: boolean) {
  const { look } = pen;
  pen.form(color, (c) => {
    c.moveTo(x - 0.16, y);
    c.quadraticCurveTo(x - 0.12, y - 0.18, x - 0.07, y - 0.19);
    c.lineTo(x + 0.07, y - 0.19);
    c.quadraticCurveTo(x + 0.12, y - 0.18, x + 0.16, y);
    c.closePath();
  });
  pen.ball(look.pale, x, y - 0.08, 0.06);
  pen.disc(look.ink, x, y - 0.08, 0.02);
  if (!lifted) pen.limb(color, [[x - 0.17, y - 0.17], [x, y - 0.23], [x + 0.17, y - 0.17]], [0.045, 0.028, 0.045]);
}

const papers = (pen: Pen, luck: Luck, x: number, y: number, count: number) => {
  for (let i = 0; i < count; i++) pen.box(i % 4 === 3 ? luck.red : luck.white, x - 0.15 + ((i * 7) % 5) * 0.012, y - 0.045 * (i + 1), 0.3, 0.045, 0.008, 0.014);
};

interface Work {
  pen: Pen;
  luck: Luck;
  cat: (i: number, change?: Partial<Neko>) => Neko;
  roll: readonly number[];
  size: number;
}

const TOP = -0.42;
const JOBS: readonly { seat: (w: Work) => void; desk: (w: Work) => void }[] = [
  { // The boss waves customers in by phone
    seat: ({ pen, luck, cat, size }) => pen.at(0, TOP + 0.13, size * 1.24, (p) => {
      p.box(luck.red, -0.44, -0.9, 0.88, 0.9, [0.24, 0.24, 0, 0]);
      for (const x of [-0.24, 0, 0.24]) p.disc(luck.gold, x, -0.8, 0.025);
      neko(p, luck, cat(0, { fur: luck.gold, patch: null, bib: luck.red, print: 'plain' }), 'high', 'phone', 'open');
      p.limb(luck.black, [[0.42, -0.92], [0.5, -0.76], [0.4, -0.6]], [0.06, 0.035, 0.06]);
    }),
    desk: ({ pen, luck }) => {
      pen.curve(luck.black, 0.022, [[0.46, TOP - 0.62], [0.62, TOP - 0.42], [0.42, TOP - 0.3], [0.56, TOP - 0.14], [0.4, TOP - 0.06]]);
      telephone(pen, luck.black, 0.4, TOP, true);
      papers(pen, luck, -0.42, TOP, 3);
    },
  },
  { // Waves to himself
    seat: ({ pen, luck, cat, size }) => pen.at(-0.24, TOP + 0.13, size, (p) => neko(p, luck, cat(0), 'down', 'up', 'shut', 0.1)),
    desk: ({ pen, luck, cat, size }) => {
      pen.poly(luck.wood, [[0.28, TOP], [0.54, TOP], [0.46, TOP - 0.12], [0.36, TOP - 0.12]]);
      const glass = (c: Ctx) => c.ellipse(0.41, TOP - 0.52, 0.31, 0.42, 0, 0, TAU);
      pen.form(lerpColor(luck.look.pale, near(luck.look, 200, 0.66), 0.45), glass);
      pen.clip(glass, () => pen.at(0.4, TOP - 0.02, size * 0.76, (p) => neko(p, luck, cat(0), 'up', 'down', 'shut', -0.1), 0, false, 0.026));
      pen.stroke(luck.look.ink, 0.075, glass);
      pen.stroke(luck.gold, 0.045, glass);
    },
  },
  { // Staples a coin
    seat: ({ pen, luck, cat, size }) => pen.at(0.06, TOP + 0.13, size, (p) => neko(p, luck, cat(0), 'up', 'stamp', 'smile', 0.08)),
    desk: ({ pen, luck }) => {
      pen.box(luck.white, 0.08, TOP - 0.05, 0.56, 0.05);
      koban(pen, luck, 0.5, TOP - 0.17, 0.2, 0.9);
      pen.limb(luck.black, [[0.2, TOP - 0.07], [0.5, TOP - 0.3]], [0.03, 0.05]);
      pen.limb(luck.red, [[0.2, TOP - 0.12], [0.52, TOP - 0.38]], [0.035, 0.05]);
      pen.line(luck.white, 0.03, [0.56, TOP - 0.2], [0.63, TOP - 0.13]);
      papers(pen, luck, -0.42, TOP, 6);
    },
  },
  { // All paws, all sides
    seat: ({ pen, luck, cat, size }) => pen.at(0, TOP + 0.13, size, (p) => neko(p, luck, cat(0), 'up', 'up', 'shut')),
    desk: ({ pen, luck }) => {
      papers(pen, luck, -0.36, TOP, 2);
      telephone(pen, luck.red, 0.4, TOP, false);
    },
  },
  { // Asleep; the paw stays up
    seat: ({ pen, luck, cat, size }) => pen.at(0, TOP + 0.24, size, (p) => neko(p, luck, cat(0), 'high', 'desk', 'sleep', 0.2)),
    desk: ({ pen, luck }) => {
      papers(pen, luck, 0.42, TOP, 9);
pen.ball(lerpColor(pen.look.pale, near(pen.look, 200, 0.7), 0.4), 0.2, -1.08, 0.1, 0.11, 0, 0.014);
    },
  },
  { // Paints a paw on everything
    seat: ({ pen, luck, cat, size }) => pen.at(-0.04, TOP + 0.13, size, (p) => neko(p, luck, cat(0), 'up', 'stamp', 'smile')),
    desk: ({ pen, luck }) => {
      pen.poly(luck.white, [[-0.02, TOP], [0.6, TOP], [0.54, TOP - 0.34], [0.04, TOP - 0.34]]);
      pawPrint(pen, luck.red, 0.18, TOP - 0.17, 0.09);
      pawPrint(pen, luck.red, 0.42, TOP - 0.17, 0.09);
      pen.box(luck.wood, 0.3, TOP - 0.5, 0.1, 0.18, 0.03);
      pen.box(luck.red, 0.27, TOP - 0.34, 0.16, 0.05, 0.01);
    },
  },
  { // Two at one desk
    seat: ({ pen, luck, cat, size }) => {
      pen.at(-0.33, TOP + 0.13, size * 0.86, (p) => neko(p, luck, cat(0), 'up', 'down', 'smile', 0.1));
      pen.at(0.33, TOP + 0.13, size * 0.8, (p) => neko(p, luck, cat(1), 'down', 'up', 'shut', -0.1));
    },
    desk: ({ pen, luck }) => {
      for (const s of [-1, 1]) pen.form(luck.red, (c) => {
        c.moveTo(s * 0.12 - 0.08, TOP - 0.14);
        c.lineTo(s * 0.12 + 0.08, TOP - 0.14);
        c.lineTo(s * 0.12 + 0.05, TOP);
        c.lineTo(s * 0.12 - 0.05, TOP);
        c.closePath();
      });
    },
  },
  { // Counts, and the pile is higher than he is
    seat: ({ pen, luck, cat, size }) => pen.at(-0.2, TOP + 0.13, size, (p) => neko(p, luck, cat(0), 'chin', 'up', 'open', -0.08)),
    desk: ({ pen, luck }) => {
      for (const [x, n] of [[0.32, 5], [0.52, 9]] as const) for (let i = 0; i < n; i++) pen.box(i % 2 ? luck.gold : lerpColor(luck.gold, luck.look.pale, 0.3), x - 0.09, TOP - 0.06 * (i + 1), 0.18, 0.06, 0.02, 0.014);
    },
  },
];

/** Little lucky things for the shelves; each stands on y = 0, about 0.4 high */
function charm(pen: Pen, luck: Luck, kind: number) {
  const { look, red, gold, white, green, black } = luck;
  if (kind === 0) koban(pen, luck, 0, -0.2, 0.2);
  else if (kind === 1) {
    // A drum on a stick with two beads
    pen.line(luck.wood, 0.035, [0, 0], [0, -0.2]);
    for (const s of [-1, 1]) {
      pen.line(look.ink, 0.014, [s * 0.12, -0.3], [s * 0.22, -0.2]);
      pen.ball(red, s * 0.22, -0.19, 0.03);
    }
    pen.ball(red, 0, -0.29, 0.14);
    pen.ball(white, 0, -0.29, 0.1);
    pawPrint(pen, red, 0, -0.29, 0.06);
  } else if (kind === 2) {
    // A round tumbler with brows
    pen.blob(red, [[0, -0.38], [0.17, -0.28], [0.19, -0.1], [0.08, 0], [-0.08, 0], [-0.19, -0.1], [-0.17, -0.28]]);
    pen.ball(white, 0, -0.23, 0.11, 0.085);
    for (const s of [-1, 1]) {
      pen.disc(black, s * 0.045, -0.23, 0.014);
      pen.line(black, 0.02, [s * 0.02, -0.265], [s * 0.08, -0.28]);
    }
    pen.line(gold, 0.02, [-0.06, -0.07], [0.06, -0.07]);
  } else if (kind === 3) {
    for (const [x, h] of [[-0.09, 0.26], [0, 0.36], [0.09, 0.22]]) {
      pen.box(green, x - 0.035, -h, 0.07, h, 0.02);
      pen.line(deep(look, green, 0.4), 0.014, [x - 0.035, -h * 0.5], [x + 0.035, -h * 0.5]);
    }
  } else if (kind === 4) {
    pen.poly(white, [[-0.13, 0], [0.13, 0], [0.13, -0.38], [-0.13, -0.38]]);
    pawPrint(pen, red, 0, -0.19, 0.09);
  } else for (let i = 0; i < 4; i++) pen.box(i % 2 ? red : [gold, white][i / 2 % 2], -0.18, -0.08 * (i + 1), 0.36, 0.08, 0.015);
}

// scheme-mode: semantic — bg becomes the office wall, foregrounds red, gold and wood
export const manekiNekoOffice: PatternGenerator = {
  name: 'maneki-neko-office',
  displayName: 'Maneki Neko Office',
  description:
    'In the office of the lucky cats all paws go up and nobody knows the question: the boss waves customers in by phone, one has been waving to himself in the mirror, and a coin has been stapled.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const deskRows = getParam(options, paramDefs, 'deskRows');
    const catSize = getParam(options, paramDefs, 'catSize');
    const luckSigns = getParam(options, paramDefs, 'luckSigns');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const HIGH = 2.02;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1 / (deskRows * HIGH) * 1.06, 48);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const deck = deckOf(forkRand(rand), JOBS.length);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.021);

    const WIDE = 1.5;
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.9 + 0.35];
    const red = near(look, 4, 0.5);
    const gold = near(look, 44, 0.76);
    const luck: Luck = { look, red, gold, white: pale, black: lerpColor(ink, pale, 0.06), wood: near(look, 26, 0.44), green: near(look, 140, 0.5) };
    const tint = [8, 44, 160][Math.floor(hue * 3)];
    const wall = night ? lerpColor(bg, near(look, tint, 0.36), 0.35) : single ? lerpColor(pale, look.brights[0], 0.34) : lerpColor(vivid(look, tint, 0.8, 60), pale, 0.22);
    const stripe = lerpColor(wall, night ? pale : ink, night ? 0.07 : 0.06);
    const shelf = distinct(wall, [night ? lerpColor(luck.wood, pale, 0.12) : luck.wood, ink, pale], 40);
    const front = distinct(wall, [red, deep(look, red, 0.4), ink, pale], 60);
    const coats: Neko[] = [
      { fur: pale, patch: null, bib: red, print: 'dots' }, { fur: luck.black, patch: null, bib: gold, print: 'stripes' }, { fur: gold, patch: null, bib: luck.green, print: 'flowers' },
      { fur: pale, patch: near(look, 26, 0.58), bib: near(look, 215, 0.42), print: 'waves' }, { fur: red, patch: null, bib: pale, print: 'checks' }, { fur: pale, patch: null, bib: luck.green, print: 'diamonds' },
      { fur: lerpColor(ink, pale, 0.6), patch: null, bib: red, print: 'scales' },
    ];

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [s0, s1] = span(halfX, offX, 0.5, 0);
    for (let i = s0; i <= s1; i++) if (wrap(i, 2)) pen.flat(stripe, offX + i * 0.5, -halfY - 0.1, 0.5, halfY * 2 + 0.2);

    const [r0, r1] = span(halfY, offY, HIGH, 1);
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * HIGH;
      const left = offX + wrap(row, 2) * WIDE * 0.5;
      // A shelf with coins and drums above the desks
      const board = y - 1.5;
      const [k0, k1] = span(halfX, offX, 0.5, 0);
      for (let i = k0; i <= k1; i++) {
        const own = rolls(placeAt(row, i, 1), 2);
        if (own[0] < luckSigns) pen.at(offX + i * 0.5, board, 0.94, (p) => charm(p, luck, wrap(i * 5 + row * 2 + Math.floor(own[1] * 2), 6)), 0, false, 0.018);
      }
      pen.box(shelf, -halfX - 0.2, board, halfX * 2 + 0.4, 0.07);
      const [c0, c1] = span(halfX, left, WIDE, 1);
      for (let col = c0; col <= c1; col++) {
        const x = left + col * WIDE;
        const roll = rolls(placeAt(row, col), 6);
        const job = JOBS[deck[wrap(col + row * 3 + Math.floor(first * 8), 8)]];
        const cat = (i: number, change: Partial<Neko> = {}): Neko => ({ ...coats[wrap(col * 2 + row * 3 + i * 3 + Math.floor(first * 7), coats.length)], ...change });
        pen.at(x, y, 1, (p) => {
          const work: Work = { pen: p, luck, cat, roll, size: catSize };
          job.seat(work);
          // Desk with drawers
          p.box(front, -0.62, TOP + 0.06, 1.24, 0.4);
          for (const s of [-1, 1]) {
            p.box(deep(look, front, 0.16), s * 0.4 - 0.17, TOP + 0.12, 0.34, 0.12, 0.01, 0.014);
            p.box(deep(look, front, 0.16), s * 0.4 - 0.17, TOP + 0.27, 0.34, 0.12, 0.01, 0.014);
            for (const dy of [0.18, 0.33]) p.disc(gold, s * 0.4, TOP + dy, 0.022);
          }
          pawPrint(p, gold, 0, TOP + 0.27, 0.12);
          p.box(gold, -0.7, TOP, 1.4, 0.08, 0.02);
          job.desk(work);
        }, 0, roll[0] < 0.4);
      }
      pen.flat(night ? lerpColor(wall, ink, 0.4) : deep(look, wall, 0.28), -halfX - 0.1, y + 0.04, halfX * 2 + 0.2, 0.08);
    }
    ctx.restore();
  },
};
