import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stampSize', label: 'Stamp Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkFaults', label: 'Ink Faults', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'post', label: 'Post', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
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

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

// ── A stamp has one ink. What is raised prints in one go, what is cut shows the paper. ─────────

class Block {
  private readonly raised: ((c: Ctx) => void)[] = [];
  private readonly cuts: ((pen: Pen) => void)[] = [];
  /** Drawn in ink on top of a cut, for eyes and other small things */
  private readonly marks: ((pen: Pen) => void)[] = [];

  ball(x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.raised.push((c) => {
      c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
      c.ellipse(x, y, rx, ry, turn, 0, TAU);
    });
    return this;
  }
  box(x: number, y: number, w: number, h: number, r: number | number[] = 0.02) {
    this.raised.push((c) => c.roundRect(x, y, w, h, r));
    return this;
  }
  /** Points in either direction; all parts must turn the same way, or they would cut each other out */
  shape(points: readonly Dot[], smooth = true) {
    const area = points.reduce((sum, [x, y], i) => {
      const [nx, ny] = points[(i + 1) % points.length];
      return sum + x * ny - nx * y;
    }, 0);
    const ordered = area < 0 ? [...points].reverse() : points;
    this.raised.push((c) => {
      if (smooth) return traceSmooth(c, ordered);
      for (const [i, p] of ordered.entries()) c[i ? 'lineTo' : 'moveTo'](...p);
      c.closePath();
    });
    return this;
  }
  limb(points: readonly Dot[], widths: readonly number[]) {
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : 5);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.raised.push((c) => {
      spots.forEach(([x, y, w], i) => c[i ? 'lineTo' : 'moveTo'](x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w));
      c.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) c.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
      c.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      c.closePath();
    });
    return this;
  }
  cut(draw: (pen: Pen) => void) {
    this.cuts.push(draw);
    return this;
  }
  mark(draw: (pen: Pen) => void) {
    this.marks.push(draw);
    return this;
  }
  print(pen: Pen, fill: string | CanvasGradient, blend: GlobalCompositeOperation) {
    const { ctx } = pen;
    ctx.fillStyle = fill;
    ctx.globalCompositeOperation = blend;
    ctx.beginPath();
    for (const trace of this.raised) trace(ctx);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    for (const draw of this.cuts) draw(pen);
    for (const draw of this.marks) draw(pen);
  }
}

interface Press {
  paper: string;
  ink: string;
  /** Light ink on dark paper: faces stay printed and only their lines are cut */
  night: boolean;
}
type Motif = (block: Block, press: Press, own: readonly number[]) => void;

/** A face looking to the right, cut out of the head */
const faceCut = (block: Block, { paper, ink, night }: Press, x: number, y: number, r: number, mood: number, beard = false) => {
  block.ball(x, y, r * (night ? 1.06 : 1));
  if (night) block.cut((pen) => pen.stroke(paper, r * 0.12, (c) => c.ellipse(x + r * 0.16, y + r * 0.12, r * 0.8, r * 0.82, 0, 0, TAU)));
  else block.cut((pen) => pen.disc(paper, x + r * 0.16, y + r * 0.12, r * 0.72, r * 0.74));
  const features = night ? paper : ink;
  block.mark((pen) => {
    pen.disc(features, x + r * 0.2, y - r * 0.06, r * 0.1, r * 0.14);
    pen.disc(features, x + r * 0.64, y - r * 0.06, r * 0.1, r * 0.14);
    if (beard) pen.limb(features, [[x - r * 0.1, y + r * 0.32], [x + r * 0.4, y + r * 0.24], [x + r * 0.86, y + r * 0.34]], [r * 0.03, r * 0.17, r * 0.03], 0);
    else if (mood < 0.5) pen.arc(features, r * 0.13, x + r * 0.42, y + r * 0.24, r * 0.26, 0.2, Math.PI - 0.2);
    else pen.disc(features, x + r * 0.44, y + r * 0.42, r * 0.14, r * 0.18);
  });
};

/** A postman with cap and bag; far hand and foot first. One unit tall on y = 0, looking to the right. */
function postman(block: Block, press: Press, hip: Dot, neck: Dot, hands: readonly [Dot, Dot], feet: readonly [Dot, Dot], own: readonly number[], bag = true) {
  const { paper } = press;
  const skirt = own[0] < 0.35;
  for (const [i, foot] of feet.entries()) {
    const knee = elbow(hip, foot, 0.24, 0.23, -1);
    block.limb([hip, knee, foot], [0.07, 0.055, 0.045]);
    block.limb([[foot[0] - 0.02, foot[1] - 0.005], [foot[0] + 0.08, foot[1] + 0.008]], [0.038, 0.03]);
    if (i) block.cut((pen) => pen.curve(paper, 0.018, [[hip[0] + 0.05, hip[1] + 0.09], [knee[0] - 0.045, knee[1]], [foot[0] - 0.05, foot[1] - 0.06]]));
    block.cut((pen) => pen.line(paper, 0.016, [foot[0] - 0.05, foot[1] - 0.055], [foot[0] + 0.05, foot[1] - 0.055]));
  }
  const at = (t: number, across: number): Dot => [mix(neck[0], hip[0], t) + across, mix(neck[1], hip[1], t)];
  block.shape([at(-0.05, -0.05), at(0.1, -0.11), at(0.6, -0.1), at(1.15, -0.13), at(1.25, 0), at(1.15, 0.13), at(0.6, 0.1), at(0.1, 0.11), at(-0.05, 0.05)]);
  if (skirt) block.shape([at(0.8, -0.1), at(1.6, -0.18), at(1.7, 0), at(1.6, 0.18), at(0.8, 0.1)]);
  for (const [i, hand] of hands.entries()) {
    const shoulder = at(0.12, i ? 0.04 : -0.03);
    const joint = elbow(shoulder, hand, 0.18, 0.17, 1);
    block.limb([shoulder, joint, hand], [0.05, 0.043, 0.035]);
    block.ball(...hand, 0.042);
    if (i) block.cut((pen) => pen.curve(paper, 0.016, [[shoulder[0] - 0.055, shoulder[1] + 0.02], [joint[0] - 0.05, joint[1] + 0.02], [hand[0] - 0.03, hand[1] + 0.05]]));
    block.cut((pen) => pen.line(paper, 0.014, [hand[0] - 0.045, hand[1] - 0.03 + (hand[1] < shoulder[1] ? 0.07 : 0)], [hand[0] + 0.045, hand[1] - 0.03 + (hand[1] < shoulder[1] ? 0.07 : 0)]));
  }
  const head: Dot = [neck[0] + 0.02, neck[1] - 0.14];
  faceCut(block, press, head[0], head[1], 0.125, own[1], own[2] < 0.35);
  if (own[2] > 0.7) block.ball(head[0] - 0.13, head[1] + 0.04, 0.065);
  block.shape([[head[0] - 0.14, head[1] - 0.05], [head[0] - 0.12, head[1] - 0.18], [head[0] + 0.02, head[1] - 0.22], [head[0] + 0.15, head[1] - 0.15], [head[0] + 0.14, head[1] - 0.06]]);
  block.limb([[head[0] + 0.08, head[1] - 0.075], [head[0] + 0.23, head[1] - 0.05]], [0.022, 0.014]);
  block.cut((pen) => {
    pen.line(paper, 0.016, [head[0] - 0.12, head[1] - 0.095], [head[0] + 0.13, head[1] - 0.105]);
    for (const t of [0.35, 0.6]) pen.disc(paper, ...at(t, 0.05), 0.014);
    pen.line(paper, 0.018, at(0.88, -0.1), at(0.88, 0.1));
  });
  if (bag) {
    const [bx, by] = at(1.0, -0.14);
    block.box(bx - 0.13, by - 0.06, 0.25, 0.2, 0.03);
    block.cut((pen) => {
      pen.stroke(paper, 0.016, (c) => c.roundRect(bx - 0.115, by - 0.045, 0.22, 0.17, 0.02));
      pen.curve(paper, 0.016, [[bx - 0.11, by - 0.01], [bx, by + 0.05], [bx + 0.1, by - 0.01]]);
      pen.line(paper, 0.022, at(0.0, 0.05), [bx + 0.04, by - 0.06]);
    });
  }
}

const letter = (block: Block, { paper }: Press, x: number, y: number, w: number, turn = 0) => {
  const h = w * 0.66;
  const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([a, b]): Dot => [x + a * Math.cos(turn) - b * Math.sin(turn), y + a * Math.sin(turn) + b * Math.cos(turn)]);
  block.shape(corners, false);
  block.cut((pen) => pen.at(x, y, 1, (p) => {
    const e = w * 0.07;
    p.poly(paper, [[-w / 2 + e, -h / 2 + e], [w / 2 - e, -h / 2 + e], [w / 2 - e, h / 2 - e], [-w / 2 + e, h / 2 - e]], 0);
  }, turn));
  return (ink: string) => block.mark((pen) => pen.at(x, y, 1, (p) => p.line(ink, w * 0.055, [-w * 0.44, -h * 0.38], [0, h * 0.1], [w * 0.44, -h * 0.38]), turn));
};

const parcel = (block: Block, { paper }: Press, x: number, y: number, w: number, h: number) => {
  block.box(x, y, w, h, 0.02);
  block.cut((pen) => {
    pen.line(paper, 0.022, [x + w * 0.42, y + 0.02], [x + w * 0.42, y + h - 0.02]);
    pen.line(paper, 0.022, [x + 0.02, y + h * 0.42], [x + w - 0.02, y + h * 0.42]);
    for (const s of [-1, 1]) pen.stroke(paper, 0.02, (c) => c.ellipse(x + w * 0.42 + s * 0.05, y + h * 0.42 - 0.03, 0.045, 0.024, s * 0.5, 0, TAU));
    pen.flat(paper, x + w * 0.58, y + h * 0.58, w * 0.3, h * 0.26, 0.01);
  });
};

const speed = (block: Block, x: number, y: number, w: number) => {
  for (const [i, dy] of [0, 0.09, 0.18].entries()) block.limb([[x - w * (i === 1 ? 1 : 0.7), y + dy], [x, y + dy]], [0.006, 0.013]);
};

const wheel = (block: Block, { paper, ink }: Press, x: number, y: number, r: number) => {
  block.ball(x, y, r);
  block.cut((pen) => pen.disc(paper, x, y, r * 0.8));
  block.mark((pen) => {
    for (let i = 0; i < 6; i++) pen.line(ink, 0.012, [x, y], polar(r * 0.84, (i / 6) * TAU + 0.2, x, y));
    pen.disc(ink, x, y, r * 0.2);
  });
};

const MEN: readonly Motif[] = [
  (b, press, own) => { // On his round
    postman(b, press, [0, -0.46], [0.03, -0.78], [[-0.16, -0.52], [0.3, -0.66]], [[-0.2, -0.05], [0.18, -0.02]], own);
    letter(b, press, 0.37, -0.7, 0.21, -0.15)(press.ink);
  },
  (b, press, own) => { // Runs, for a reason that follows
    postman(b, press, [0.1, -0.46], [0.2, -0.77], [[-0.02, -0.68], [0.46, -0.72]], [[-0.18, -0.2], [0.34, -0.04]], own);
    for (const [x, y, t] of [[-0.18, -0.86, 0.4], [-0.38, -0.98, -0.3]] as const) letter(b, press, x, y, 0.17, t)(press.ink);
    speed(b, -0.2, -0.56, 0.2);
  },
  (b, press, own) => { // Has a letter for you
    postman(b, press, [0, -0.46], [0, -0.78], [[-0.18, -0.52], [0.22, -1.06]], [[-0.11, -0.02], [0.1, -0.02]], own);
    letter(b, press, 0.27, -1.13, 0.25, 0.12)(press.ink);
  },
  (b, press, own) => { // By bicycle
    wheel(b, press, -0.32, -0.2, 0.19);
    wheel(b, press, 0.36, -0.2, 0.19);
    b.limb([[-0.32, -0.2], [-0.12, -0.46], [0.24, -0.46], [0.36, -0.2]], [0.018]);
    b.limb([[-0.12, -0.46], [0.02, -0.18], [0.24, -0.46]], [0.018]);
    b.limb([[0.24, -0.46], [0.2, -0.62], [0.28, -0.64]], [0.018]);
    postman(b, press, [-0.14, -0.55], [0.0, -0.86], [[0.24, -0.64], [0.27, -0.63]], [[0.08, -0.14], [-0.02, -0.24]], own);
    parcel(b, press, 0.28, -0.72, 0.22, 0.18);
  },
  (b, press, own) => { // Carries the stamp that he is
    postman(b, press, [0, -0.46], [0.0, -0.78], [[-0.18, -1.08], [0.18, -1.08]], [[-0.15, -0.03], [0.13, -0.02]], own, false);
    b.box(-0.27, -1.24, 0.54, 0.14, 0.02);
    b.limb([[0, -1.24], [0, -1.34]], [0.045, 0.045]);
    b.ball(0, -1.41, 0.1, 0.08);
    b.cut((pen) => {
      pen.line(press.paper, 0.018, [-0.25, -1.135], [0.25, -1.135]);
      pen.arc(press.paper, 0.02, 0, -1.4, 0.055, Math.PI * 1.1, Math.PI * 1.6);
    });
    // The print of it, very small
    b.mark((pen) => pen.at(0.36, -0.3, 0.3, (p) => {
      p.limb(press.ink, [[-0.12, 0], [0, -0.44], [0.12, 0]], [0.06, 0.08, 0.06], 0);
      p.limb(press.ink, [[0, -0.4], [0, -0.74]], [0.13, 0.12], 0);
      p.disc(press.ink, 0, -0.94, 0.13);
      p.limb(press.ink, [[-0.06, -0.72], [-0.2, -1.1]], [0.05, 0.04], 0);
      p.limb(press.ink, [[0.06, -0.72], [0.2, -1.1]], [0.05, 0.04], 0);
      p.box(press.ink, -0.3, -1.26, 0.6, 0.15, 0.02, 0);
    }));
  },
  (b, press, own) => { // The tower of parcels walks
    postman(b, press, [-0.08, -0.46], [-0.1, -0.78], [[0.2, -0.5], [0.24, -0.48]], [[-0.24, -0.04], [0.1, -0.02]], own);
    parcel(b, press, 0.13, -0.72, 0.3, 0.22);
    parcel(b, press, 0.18, -0.93, 0.24, 0.2);
    parcel(b, press, 0.15, -1.1, 0.2, 0.16);
  },
];

const POST: readonly Motif[] = [
  (b, press) => { // A parcel with only half a dog
    parcel(b, press, -0.42, -0.5, 0.5, 0.5);
    b.shape([[0.07, -0.44], [0.24, -0.42], [0.3, -0.24], [0.24, -0.06], [0.07, -0.08]]);
    for (const x of [0.14, 0.26]) b.limb([[x, -0.16], [x + 0.02, -0.02]], [0.05, 0.036]);
    b.shape([[0.16, -0.56], [0.28, -0.68], [0.42, -0.62], [0.58, -0.56], [0.58, -0.46], [0.42, -0.4], [0.24, -0.38]]);
    b.limb([[0.22, -0.6], [0.16, -0.46], [0.2, -0.36]], [0.045, 0.065, 0.04]);
    b.cut((pen) => {
      pen.disc(press.paper, 0.39, -0.56, 0.028);
      pen.curve(press.paper, 0.016, [[0.27, -0.62], [0.27, -0.48], [0.22, -0.36]]);
      pen.curve(press.paper, 0.016, [[0.42, -0.45], [0.5, -0.45], [0.57, -0.49]]);
      pen.line(press.paper, 0.03, [0.12, -0.4], [0.3, -0.34]);
    });
  },
  (b, press) => { // Express
    b.shape([[-0.36, -0.12], [-0.3, -0.36], [0, -0.48], [0.28, -0.34], [0.34, -0.12]]);
    b.limb([[0.3, -0.18], [0.44, -0.3], [0.52, -0.38]], [0.06, 0.05, 0.075]);
    for (const x of [-0.24, 0.2]) b.limb([[x, -0.12], [x + 0.03, -0.02]], [0.06, 0.055]);
    parcel(b, press, -0.14, -0.7, 0.28, 0.24);
    speed(b, -0.42, -0.42, 0.24);
    b.cut((pen) => {
      pen.curve(press.paper, 0.02, [[-0.34, -0.14], [0, -0.1], [0.33, -0.14]]);
      for (const [x, y] of [[-0.18, -0.24], [0.02, -0.29], [0.2, -0.22]]) pen.stroke(press.paper, 0.018, (c) => {
        for (let i = 0; i <= 6; i++) c.lineTo(...polar(0.075, (i / 6) * TAU, x, y));
      });
      pen.disc(press.paper, 0.54, -0.4, 0.02);
      pen.line(press.paper, 0.014, [-0.14, -0.455], [0.14, -0.455]);
    });
  },
  (b, press) => { // The letter box is glad about it
    b.shape([[-0.24, -0.62], [-0.2, -0.82], [0, -0.9], [0.2, -0.82], [0.24, -0.62]]);
    b.box(-0.28, -0.68, 0.56, 0.08, 0.02);
    b.box(-0.22, -0.62, 0.44, 0.56, 0);
    b.box(-0.27, -0.09, 0.54, 0.09, 0.02);
    b.cut((pen) => {
      pen.flat(press.paper, -0.15, -0.54, 0.3, 0.06, 0.02);
      for (const x of [-0.08, 0.08]) pen.disc(press.paper, x, -0.75, 0.024, 0.032);
      pen.flat(press.paper, -0.12, -0.4, 0.24, 0.2, 0.01);
      pen.line(press.paper, 0.016, [-0.22, -0.1], [0.22, -0.1]);
      pen.line(press.paper, 0.016, [-0.26, -0.6], [0.26, -0.6]);
    });
    b.mark((pen) => {
      for (const y of [-0.34, -0.29, -0.24]) pen.line(press.ink, 0.014, [-0.09, y], [0.09, y]);
    });
  },
  (b, press) => { // Air mail
    b.shape([[-0.5, -0.42], [-0.28, -0.42], [0, -0.5], [0.24, -0.6], [0.36, -0.52], [0.3, -0.36], [0.1, -0.24], [-0.2, -0.28]]);
    b.shape([[-0.12, -0.42], [-0.32, -0.8], [-0.1, -0.76], [0.02, -0.82], [0.12, -0.7], [0.14, -0.46]]);
    b.shape([[0.36, -0.58], [0.5, -0.52], [0.36, -0.48]], false);
    b.cut((pen) => {
      for (const [x, y] of [[-0.2, -0.7], [-0.06, -0.72], [0.06, -0.72]]) pen.line(press.paper, 0.02, [x, y], [x + 0.08, y + 0.24]);
      pen.disc(press.paper, 0.27, -0.53, 0.022);
      for (const y of [-0.39, -0.35]) pen.line(press.paper, 0.016, [-0.46, y], [-0.3, y]);
    });
    b.limb([[0.46, -0.52], [0.5, -0.4]], [0.007]);
    letter(b, press, 0.5, -0.32, 0.26, 0.1)(press.ink);
  },
  (b, press) => { // The van
    b.shape([[-0.5, -0.56], [0.12, -0.56], [0.12, -0.12], [-0.5, -0.12]], false);
    b.shape([[0.1, -0.46], [0.3, -0.46], [0.42, -0.3], [0.52, -0.28], [0.52, -0.12], [0.1, -0.12]], false);
    b.cut((pen) => pen.facet(press.paper, [0.17, -0.41], [0.28, -0.41], [0.36, -0.29], [0.17, -0.29]));
    letter(b, press, -0.2, -0.36, 0.3)(press.ink);
    wheel(b, press, -0.28, -0.11, 0.11);
    wheel(b, press, 0.32, -0.11, 0.11);
    b.cut((pen) => pen.line(press.paper, 0.018, [0.12, -0.52], [0.12, -0.14]));
  },
  (b, press) => { // The dog reads as well
    b.shape([[-0.3, 0], [-0.32, -0.26], [-0.14, -0.44], [-0.06, -0.62], [0.14, -0.6], [0.18, -0.3], [0.16, 0]]);
    b.limb([[-0.28, -0.06], [-0.46, -0.12], [-0.5, -0.3]], [0.045, 0.04, 0.02]);
    b.shape([[-0.12, -0.72], [0.02, -0.84], [0.16, -0.78], [0.34, -0.72], [0.34, -0.62], [0.14, -0.56], [-0.06, -0.58]]);
    b.limb([[-0.06, -0.78], [-0.13, -0.62], [-0.08, -0.52]], [0.045, 0.065, 0.04]);
    b.cut((pen) => {
      pen.disc(press.paper, 0.12, -0.72, 0.026);
      pen.line(press.paper, 0.03, [-0.06, -0.54], [0.16, -0.52]);
      pen.line(press.paper, 0.018, [0.05, -0.02], [0.05, -0.3]);
      pen.curve(press.paper, 0.016, [[0.01, -0.8], [-0.02, -0.64], [-0.06, -0.52]]);
      pen.curve(press.paper, 0.018, [[-0.14, -0.02], [-0.2, -0.2], [-0.06, -0.24]]);
    });
    letter(b, press, 0.38, -0.55, 0.26, 0.2)(press.ink);
  },
  (b, press) => { // A cat that must be signed for
    parcel(b, press, -0.32, -0.32, 0.64, 0.32);
    b.shape([[-0.18, -0.32], [-0.2, -0.5], [-0.08, -0.66], [0.1, -0.66], [0.2, -0.5], [0.18, -0.32]]);
    b.shape([[-0.19, -0.96], [-0.06, -0.86], [0.08, -0.86], [0.21, -0.96], [0.2, -0.7], [0.1, -0.6], [-0.08, -0.6], [-0.18, -0.7]], false);
    b.limb([[0.16, -0.36], [0.38, -0.34], [0.42, -0.16]], [0.045, 0.04, 0.025]);
    b.cut((pen) => {
      for (const x of [-0.07, 0.09]) pen.arc(press.paper, 0.018, x, -0.75, 0.036, 0.1, Math.PI - 0.1);
      for (const s of [-1, 1]) for (const y of [-0.69, -0.65]) pen.line(press.paper, 0.01, [0.01 + s * 0.08, y], [0.01 + s * 0.18, y + (y + 0.67) * 0.6]);
      pen.facet(press.paper, [-0.015, -0.7], [0.035, -0.7], [0.01, -0.675]);
      pen.line(press.paper, 0.016, [-0.17, -0.325], [0.17, -0.325]);
      for (const x of [-0.05, 0.07]) pen.line(press.paper, 0.014, [x, -0.34], [x, -0.44]);
    });
  },
  (b, press) => { // Sealed with a heart
    letter(b, press, 0, -0.4, 0.74, -0.06)(press.ink);
    b.mark((pen) => pen.form(press.ink, (c) => heartTrace(c, 0, -0.35, 0.08), 0.02, press.paper));
  },
  (b, press) => { // A postmark with a wave
    b.ball(-0.12, -0.42, 0.32);
    b.cut((pen) => pen.disc(press.paper, -0.12, -0.42, 0.275));
    b.mark((pen) => {
      pen.stroke(press.ink, 0.02, (c) => c.arc(-0.12, -0.42, 0.18, 0, TAU));
      for (let i = 0; i < 12; i++) pen.disc(press.ink, ...polar(0.228, (i / 12) * TAU, -0.12, -0.42), 0.014);
      starTrace(pen.ctx, 0, 0, 0);
      pen.form(press.ink, (c) => starTrace(c, -0.12, -0.42, 0.11), 0);
    });
    for (const y of [-0.6, -0.47, -0.34, -0.21]) b.limb([[0.2, y], [0.3, y - 0.035], [0.42, y + 0.02], [0.54, y - 0.03], [0.64, y]], [0.016]);
  },
];

/** A thumb, two legs and a beak: a bird */
function thumbBird(pen: Pen, ink: string, paper: string, x: number, y: number, r: number, own: readonly number[]) {
  pen.at(x, y, r, (p) => {
    const turn = (own[0] - 0.5) * 0.9;
    p.at(0, 0, 1, (q) => {
      q.disc(ink, 0, 0, 1, 0.74);
      if (q.pixel > 9) for (const k of [0.8, 0.58, 0.36, 0.16]) q.stroke(paper, 0.07, (c) => c.ellipse(0.1, 0.08, k, k * 0.7, 0, own[1] * 5 + k * 4, own[1] * 5 + k * 4 + 4.9));
    }, turn);
    p.facet(ink, [0.86, -0.3 + turn * 0.6], [1.36, -0.06 + turn * 0.7], [0.88, 0.12 + turn * 0.7]);
    p.disc(paper, 0.6, -0.2 + turn * 0.4, 0.16);
    p.disc(ink, 0.64, -0.2 + turn * 0.4, 0.08);
    for (const lx of [-0.1, 0.26]) p.line(ink, 0.1, [lx, 0.6], [lx, 1.14], [lx + 0.24, 1.14]);
    p.line(ink, 0.1, [-0.84, -0.2], [-1.3, -0.5]);
    p.line(ink, 0.1, [-0.9, -0.05], [-1.36, -0.2]);
  }, 0, own[2] < 0.5);
}

// scheme-mode: semantic — bg is the paper, three foregrounds are the inks
export const rubberStampPostmen: PatternGenerator = {
  name: 'rubber-stamp-postmen',
  displayName: 'Rubber Stamp Postmen',
  description:
    'A practice sheet of rubber stamps by someone with too little ink: postmen printed twice or upside down, a parcel with only half a dog, one who carries the stamp that he is, an express tortoise, and thumbprints that are birds.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stampSize = getParam(options, paramDefs, 'stampSize');
    const inkFaults = getParam(options, paramDefs, 'inkFaults');
    const post = getParam(options, paramDefs, 'post');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 48);
    const [slideX, slideY, firstMan, firstPost, firstInk, lean] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const grainAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);

    const paper = night ? lerpColor(bg, ink, 0.1) : lerpColor(bg, pale, 0.3);
    const inks = single ? [toned(look, brights[0], night ? 0.9 : 0.12), toned(look, brights[0], night ? 0.66 : 0.38)] : [near(look, 6, night ? 0.66 : 0.42), near(look, 215, night ? 0.68 : 0.3), near(look, 140, night ? 0.7 : 0.36)];
    const blend = night ? 'screen' : 'multiply';
    pen.flat(paper, -halfX, -halfY, halfX * 2, halfY * 2);

    const [stepX, stepY] = [0.98, 1.36];
    ctx.save();
    const tilt = (lean - 0.5) * 0.12;
    ctx.rotate(tilt);
    const [spanX, spanY] = [halfX + halfY * Math.abs(tilt) + 0.2, halfY + halfX * Math.abs(tilt) + 0.2];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY + 0.4];
    const r0 = Math.floor((-spanY - offY) / stepY);
    const r1 = Math.ceil((spanY - offY + 1.4) / stepY);
    const tools: (() => void)[] = [];
    for (let row = r0; row <= r1; row++) {
      const shift = offX + wrap(row, 2) * stepX * 0.5;
      const [c0, c1] = span(spanX, shift, stepX);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(col, row), 16);
        const serial = col + row * 3;
        const x = shift + col * stepX + (own[0] - 0.5) * 0.14;
        const y = offY + row * stepY + (own[1] - 0.5) * 0.16;
        if (Math.abs(x) > spanX + 0.8 || y < -spanY - 0.4 || y > spanY + 1.6) continue;
        // Thumbs in the gaps
        if (own[2] < post * 0.95) {
          const color = inks[wrap(serial + 1 + Math.floor(firstInk * 9), inks.length)];
          const [r, bx, by] = [0.1 + own[4] * 0.035, x + stepX * 0.5, y - (own[3] < 0.5 ? 1.12 : 0.14)];
          thumbBird(pen, color, paper, bx, by, r, [own[5], own[6], own[7]]);
        }
        // Now and then a real thing lies on the sheet
        if (wrap(serial * 5 + Math.floor(firstMan * 13), 13) === 0) {
          tools.push(() => pen.at(x, y - 0.42, 1.05, (p) => {
            const color = inks[wrap(serial, inks.length)];
            const shade = withAlpha(ink, 0.25);
            if (own[8] < 0.5) { // Ink pad in its tin
              p.flat(shade, -0.4, -0.24, 0.9, 0.62, 0.08);
              p.box(lerpColor(ink, pale, 0.6), -0.45, -0.3, 0.9, 0.6, 0.07);
              p.box(color, -0.37, -0.22, 0.74, 0.44, 0.03);
              for (const [a, b, c] of [[-0.14, 0.02, 0.14], [0.17, -0.06, 0.11]]) p.disc(deep(look, color, 0.35), a, b, c, c * 0.7);
              p.stroke(lerpColor(ink, pale, 0.85), 0.022, (c) => c.roundRect(-0.41, -0.26, 0.82, 0.52, 0.05));
            } else { // A block with its handle, just put down
              const wood = near(look, 30, 0.6);
              p.flat(shade, -0.27, -0.2, 0.7, 0.62, 0.06);
              p.box(color, -0.34, 0.25, 0.68, 0.07, 0.02);
              p.box(wood, -0.34, -0.28, 0.68, 0.55, 0.04);
              p.box(light(look, wood, 0.25), -0.34, -0.28, 0.68, 0.36, 0.04);
              for (const gy of [-0.19, -0.09, 0.0]) p.curve(deep(look, wood, 0.18), 0.014, [[-0.3, gy], [-0.1, gy + 0.025], [0.12, gy - 0.02], [0.3, gy]]);
              p.disc(shade, 0.06, -0.02, 0.15, 0.08);
              p.limb(wood, [[0, -0.06], [0, -0.26]], [0.075, 0.06]);
              p.ball(deep(look, wood, 0.12), 0, -0.36, 0.17, 0.15);
              p.disc(light(look, wood, 0.6), -0.06, -0.41, 0.045, 0.03, -0.5);
            }
          }, (own[9] - 0.5) * 0.7));
          continue;
        }
        const man = wrap(serial, 2) === 0;
        if (!man && own[10] > post + 0.15) continue;
        const list = man ? MEN : POST;
        const motif = list[wrap(Math.floor(serial / 2) + row * 2 + Math.floor((man ? firstMan : firstPost) * list.length * 3), list.length)];
        const color = inks[wrap(serial + row + Math.floor(firstInk * 9), inks.length)];
        const fault = own[11] * inkFaults;
        const upside = own[12] < inkFaults * 0.16;
        const twice = own[13] < inkFaults * 0.32;
        const size = (man ? 0.86 : 0.98) * stampSize;
        const block = new Block();
        motif(block, { paper, ink: color, night }, [own[4], own[5], own[6]]);
        pen.at(x, y - 0.5 * stampSize, size, (p) => p.at(0, 0.58, 1, (q) => {
          if (twice) {
            ctx.save();
            ctx.translate((own[7] - 0.5) * 0.1 - 0.1, 0.05);
            ctx.rotate(0.05);
            block.print(q, lerpColor(paper, color, 0.4), blend);
            ctx.restore();
          }
          // Ink runs out to one side
          const a = own[8] * TAU;
          const fade = ctx.createLinearGradient(...polar(0.6, a, 0, -0.5), ...polar(0.6, a + Math.PI, 0, -0.5));
          fade.addColorStop(0, color);
          fade.addColorStop(0.45, lerpColor(color, paper, fault * 0.12));
          fade.addColorStop(1, lerpColor(color, paper, 0.05 + fault * 0.62));
          block.print(q, fade, blend);
          // Where the rubber did not touch
          const grain = grainAt(col, row);
          const specks = Math.round((16 + fault * 90) * (unit > 100 ? 1 : 0.4));
          ctx.fillStyle = paper;
          ctx.beginPath();
          for (let i = 0; i < specks; i++) {
            const [u, v, s, t] = rolls(grain, 4);
            const [gx, gy] = polar(0.1 + Math.sqrt(u) * 0.66, a + Math.PI + (v - 0.5) * 3.4, 0, -0.5);
            const r = 0.006 + s ** 3 * 0.022 * (0.5 + fault);
            ctx.moveTo(gx + r, gy);
            ctx.ellipse(gx, gy, r * (1 + t), r, t * 3, 0, TAU);
          }
          ctx.fill();
          // The corners of the block print too
          const corner = lerpColor(color, paper, 0.3 + (1 - fault) * 0.3);
          for (const [i, [sx, sy]] of [[-1, -1], [1, -1], [1, 1], [-1, 1]].entries()) {
            const e = rolls(grain, 2);
            if (e[0] > 0.2 + inkFaults * 0.45) continue;
            const [cx, cy] = [sx * 0.56, sy > 0 ? 0.07 : -1.2 + (man ? -0.08 : 0.16)];
            q.limb(corner, [[cx, cy - sy * (0.08 + e[1] * 0.16)], [cx + (i % 2) * 0.008, cy]], [0.004, 0.013], 0);
            q.limb(corner, [[cx, cy], [cx - sx * (0.1 + e[1] * 0.2), cy + 0.006]], [0.013, 0.004], 0);
          }
        }), (upside ? Math.PI : 0) + (own[14] - 0.5) * 0.3, own[15] < 0.4);
      }
    }
    // Lines to practise on, not much used. Last, because the cuts are filled with paper.
    const rule = lerpColor(paper, inks[1], 0.2);
    ctx.globalCompositeOperation = blend;
    for (let j = Math.floor((-spanY - offY) / 0.34); j <= (spanY - offY) / 0.34; j++) pen.line(rule, 0.01, [-spanX, offY + 0.04 + j * 0.34], [spanX, offY + 0.04 + j * 0.34]);
    ctx.globalCompositeOperation = 'source-over';
    for (const tool of tools) tool();
    ctx.restore();
    ctx.restore();
  },
};
