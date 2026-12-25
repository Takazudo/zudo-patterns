import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'printSize', label: 'Print Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ridges', label: 'Ridges', min: 5, max: 14, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'invention', label: 'Invention', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
    /** Makes flat drawings larger all round */
    readonly grow = 0,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor, grow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor, grow / size));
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
    if (flatColor && this.grow > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = this.grow * 2;
      ctx.strokeStyle = flatColor;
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
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 300 ? 16 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(this.grow);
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
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel) + this.grow * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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

// ── Fingerprints ─────────

type Whirl = 'whorl' | 'loop' | 'arch' | 'spiral';

/** The lines of a print whose half width is one and whose half height is `tall` */
function ridgeLines(kind: Whirl, tall: number, count: number, lean: number, steps: number): Dot[][] {
  const gap = 1 / count;
  const lines: Dot[][] = [];
  if (kind === 'spiral') {
    const turns = count * 1.35;
    lines.push(Array.from({ length: Math.ceil(turns * steps * 0.8) }, (_, i): Dot => {
      const a = (i / (steps * 0.8)) * TAU;
      const r = (a / TAU) * gap + gap * 0.25;
      return [Math.cos(a + lean * 4) * r, Math.sin(a + lean * 4) * r * tall];
    }));
  } else if (kind === 'whorl') {
    for (let k = 0; k < count * 1.5; k++) {
      const r = (k + 0.35) * gap;
      const oval = mix(1.25, tall, Math.min(1, r));
      lines.push(Array.from({ length: steps + 1 }, (_, i): Dot => {
        const a = (i / steps) * TAU + k * 1.9;
        const bump = 1 + Math.sin(a * 2 + lean * 9) * 0.05 + Math.sin(a * 3 + k * 0.3) * 0.02;
        return [lean * 0.25 + Math.cos(a) * r * bump, -tall * 0.1 + Math.sin(a) * r * oval * bump];
      }));
    }
  } else if (kind === 'loop') {
    for (let k = 0; k < count * 1.7; k++) {
      const w = (k + 0.4) * gap;
      const core = -tall * 0.12;
      const bend = (y: number) => lean * 1.5 * ((y - core) / tall) ** 2;
      const low = tall * 1.15;
      const leg = Math.max(3, Math.round(steps / 5));
      const line: Dot[] = [];
      for (let i = 0; i < leg; i++) {
        const y = mix(low, core, i / leg);
        line.push([-w * 0.92 + bend(y), y]);
      }
      for (let i = 0; i <= steps / 2; i++) {
        const a = Math.PI + (i / (steps / 2)) * Math.PI;
        line.push([Math.cos(a) * w * 0.92, core + Math.sin(a) * w * 1.2]);
      }
      for (let i = 1; i <= leg; i++) {
        const y = mix(core, low, i / leg);
        line.push([w * 0.92 + bend(y), y]);
      }
      lines.push(line);
    }
  } else {
    for (let k = -Math.ceil(count * 1.5); k <= count * 1.5; k++) {
      const y0 = k * gap;
      if (y0 < -tall * 1.1 || y0 > tall * 1.6) continue;
      const lift = 0.62 * Math.exp(-(((y0 - 0.25) / 0.75) ** 2));
      const round = 0.42 * (0.8 - y0 / tall / 1.6);
      lines.push(Array.from({ length: Math.ceil(steps * 0.6) + 1 }, (_, i): Dot => {
        const x = -1.05 + (i / Math.ceil(steps * 0.6)) * 2.1;
        return [x, y0 - lift * Math.exp(-(((x - lean * 0.4) / 0.36) ** 2)) + round * x * x];
      }));
    }
  }
  return lines;
}

interface Kit {
  pen: Pen;
  look: Look;
  /** Pen lines */
  ink: string;
  paper: string;
  /** Ink of the prints */
  main: string;
  other: string;
  third: string;
  ridges: number;
  rand: Rand;
  /** Whether to add one more funny thing */
  joke: boolean;
}

/** One fingerprint: uneven ink, ridges with gaps, a soft outline */
function print(kit: Kit, x: number, y: number, rx: number, ry = rx * 1.22, turn = 0, kind?: Whirl, color = kit.main) {
  const { pen, paper, ridges } = kit;
  const random = forkRand(kit.rand);
  const { ctx } = pen;
  const pixels = rx * pen.pixel;
  const [kindRoll, lean, dry, spotX, spotY] = rolls(random, 5);
  // Small prints have room for fewer ridges, but never the same number for every setting
  const room = (pixels / 2.7) * mix(0.78, 1.16, (ridges - 5) / 9);
  const count = Math.max(2.4 + ridges * 0.07, Math.min(ridges * (rx < 0.24 ? 0.72 : 1), room));
  const tall = ry / rx;
  const lines = ridgeLines(kind ?? pick(['whorl', 'loop', 'loop', 'arch'], kindRoll), tall, count, lean - 0.5, pixels > 45 ? 26 : pixels > 18 ? 16 : 10);
  const rim = Array.from({ length: 14 }, (_, i): Dot => {
    const a = (i / 14) * TAU;
    const r = 1 + (random() - 0.5) * 0.09;
    return [Math.cos(a) * r, Math.sin(a) * r * tall];
  });
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(rx, rx);
  ctx.beginPath();
  traceSmooth(ctx, rim);
  ctx.fillStyle = lerpColor(paper, color, 0.3);
  ctx.fill();
  ctx.clip();
  // More ink where the finger pressed harder
  ctx.fillStyle = withAlpha(color, 0.2);
  ctx.beginPath();
  ctx.ellipse((spotX - 0.5) * 0.7, (spotY - 0.3) * 0.7 * tall, 0.62, 0.55 * tall, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const heavy of [0, 1]) {
    ctx.lineWidth = Math.max((heavy ? 0.62 : 0.46) / count, 1.05 / pixels);
    ctx.beginPath();
    lines.forEach((line, k) => {
      if (k % 2 !== heavy) return;
      let open = false;
      let rest = 0;
      for (const [px, py] of line) {
        if (rest > 0) {
          rest--;
          open = false;
          continue;
        }
        if (open) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
        open = true;
        if (random() < 0.05 + dry * 0.09) rest = 1;
      }
    });
    ctx.stroke();
  }
  ctx.restore();
}

const PEN = 0.034;
const stroke = ({ pen, ink }: Kit, points: readonly Dot[], width = PEN) => pen.curve(ink, width, points);
const lines = ({ pen, ink }: Kit, points: readonly Dot[], width = PEN) => pen.line(ink, width, ...points);
const dot = ({ pen, ink }: Kit, x: number, y: number, r = 0.035) => pen.disc(ink, x, y, r);
/** A white patch with a pupil that looks to one side */
function eye({ pen, ink, look }: Kit, x: number, y: number, r = 0.075, gaze: Dot = [0.3, 0]) {
  pen.form(look.pale, (c) => c.arc(x, y, r, 0, TAU), 0.026, ink);
  pen.disc(look.ink, x + gaze[0] * r, y + gaze[1] * r, r * 0.46);
}
const smile = (kit: Kit, x: number, y: number, w: number, turn = 0) => kit.pen.arc(kit.ink, PEN, x, y - w * 0.4, w, 0.2 * Math.PI + turn, 0.8 * Math.PI + turn);
/** Two-part leg with a foot */
const legs = (kit: Kit, spots: readonly number[], from: number, to: number, foot = 0.08) => {
  for (const x of spots) lines(kit, [[x, from], [x + 0.01, to], [x + foot, to]]);
};

const topHat = (kit: Kit, x: number, y: number, size: number, turn = 0) => kit.pen.at(x, y, size, (p) => {
  p.form(kit.other, (c) => c.roundRect(-0.5, -0.95, 1, 0.95, 0.06), 0.1, kit.ink);
  p.flat(kit.ink, -0.5, -0.3, 1, 0.16);
  p.form(kit.other, (c) => c.roundRect(-0.95, -0.08, 1.9, 0.18, 0.09), 0.1, kit.ink);
}, turn);
const crown = (kit: Kit, x: number, y: number, size: number, turn = 0) => kit.pen.at(x, y, size, (p) => {
  p.form(kit.other, (c) => {
    for (const [a, b] of [[-0.7, 0], [-0.8, -0.8], [-0.35, -0.4], [0, -0.95], [0.35, -0.4], [0.8, -0.8], [0.7, 0]]) c.lineTo(a, b);
    c.closePath();
  }, 0.1, kit.ink);
}, turn);
const partyHat = (kit: Kit, x: number, y: number, size: number, turn = 0) => kit.pen.at(x, y, size, (p) => {
  p.form(kit.other, (c) => {
    for (const [a, b] of [[-0.6, 0], [0, -1.4], [0.6, 0]]) c.lineTo(a, b);
    c.closePath();
  }, 0.1, kit.ink);
  for (const k of [0, 1]) p.line(kit.ink, 0.1, [-0.42 + k * 0.18, -0.36 - k * 0.42], [0.42 - k * 0.18, -0.2 - k * 0.42]);
  p.form(kit.third, (c) => c.arc(0, -1.45, 0.2, 0, TAU), 0.08, kit.ink);
}, turn);
const umbrella = (kit: Kit, x: number, y: number, size: number, turn = 0) => kit.pen.at(x, y, size, (p) => {
  p.curve(kit.ink, 0.09, [[0, -1.9], [0, 0], [0.12, 0.14], [0.24, 0]]);
  p.form(kit.other, (c) => {
    c.moveTo(-1, -1);
    c.bezierCurveTo(-0.9, -1.9, 0.9, -1.9, 1, -1);
    for (const k of [0, 1, 2, 3]) c.quadraticCurveTo(0.75 - k * 0.5, -1.22, 0.5 - k * 0.5, -1);
    c.closePath();
  }, 0.08, kit.ink);
  for (const s of [-0.5, 0, 0.5]) p.curve(kit.ink, 0.06, [[0, -1.68], [s * 0.9, -1.4], [s, -1]]);
}, turn);
const hats = [topHat, crown, partyHat];
/** Any hat, when there is room for a joke */
const hat = (kit: Kit, x: number, y: number, size: number, turn = 0) => {
  const which = kit.rand();
  if (kit.joke) pick(hats, which)(kit, x, y, size, turn);
};
const flower = (kit: Kit, x: number, y: number, tall: number, r = 0.08) => {
  stroke(kit, [[x, y], [x + 0.02, y - tall * 0.5], [x, y - tall]]);
  for (let k = 0; k < 5; k++) kit.pen.form(kit.third, (c) => c.arc(x + Math.cos(k * 1.257) * r, y - tall + Math.sin(k * 1.257) * r, r * 0.62, 0, TAU), 0.02, kit.ink);
  kit.pen.disc(kit.paper, x, y - tall, r * 0.5);
};
const ground = (kit: Kit, from: number, to: number, y: number) => stroke(kit, [[from, y + 0.01], [mix(from, to, 0.33), y - 0.01], [mix(from, to, 0.66), y + 0.012], [to, y]], 0.024);

type Creature = (kit: Kit) => void;

/** They stand on y = 0.8 and fill a circle with a radius of one. */
const CREATURES: readonly Creature[] = [
  (k) => { // Lion: the mane is a ring of small prints
    print(k, -0.32, 0.22, 0.32, 0.44, 1.5, 'loop');
    legs(k, [-0.6, -0.44, -0.2, -0.06], 0.46, 0.8, 0.07);
    stroke(k, [[-0.72, 0.12], [-0.92, 0.0], [-0.9, -0.24], [-0.78, -0.34]]);
    print(k, -0.76, -0.42, 0.09, 0.13, 0.5, 'arch', k.other);
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * TAU;
      print(k, 0.34 + Math.cos(a) * 0.4, -0.14 + Math.sin(a) * 0.42, 0.13, 0.2, a + Math.PI / 2 + 1.57, 'arch', k.other);
    }
    print(k, 0.34, -0.14, 0.31, 0.34, 0, 'whorl');
    eye(k, 0.22, -0.2);
    eye(k, 0.46, -0.2);
    k.pen.poly(k.ink, [[0.28, -0.07], [0.4, -0.07], [0.34, 0.0]], 0.01);
    stroke(k, [[0.22, 0.05], [0.29, 0.08], [0.34, 0.01], [0.4, 0.08], [0.47, 0.05]]);
    if (k.joke) crown(k, 0.34, -0.5, 0.16, 0.08);
    else k.rand();
  },
  (k) => { // Hedgehog with an apple
    for (let i = 0; i < 26; i++) {
      const a = Math.PI * 0.98 + (i / 25) * Math.PI * 0.92;
      const far = i % 2 ? 0.68 : 0.8;
      lines(k, [[-0.1 + Math.cos(a) * 0.5, 0.3 + Math.sin(a) * 0.4], [-0.1 + Math.cos(a - 0.08) * far, 0.3 + Math.sin(a - 0.08) * far * 0.86]]);
    }
    print(k, -0.08, 0.32, 0.4, 0.58, 1.57, 'loop');
    print(k, 0.52, 0.42, 0.17, 0.25, 1.75, 'arch');
    dot(k, 0.77, 0.45, 0.05);
    eye(k, 0.54, 0.32, 0.06);
    smile(k, 0.63, 0.52, 0.07);
    legs(k, [-0.38, -0.18, 0.18, 0.36], 0.66, 0.8, 0.07);
    print(k, -0.22, -0.28, 0.15, 0.15, 0, 'whorl', k.other);
    stroke(k, [[-0.22, -0.41], [-0.2, -0.52], [-0.1, -0.58]]);
  },
  (k) => { // Snail
    k.pen.form(lerpColor(k.paper, k.other, 0.5), (c) => traceSmooth(c, [[-0.86, 0.8], [-0.5, 0.62], [0.2, 0.62], [0.42, 0.4], [0.5, 0.1], [0.72, 0.06], [0.8, 0.26], [0.7, 0.6], [0.5, 0.8]]), PEN, k.ink);
    print(k, -0.14, 0.12, 0.54, 0.54, 0, 'spiral');
    for (const [x, y] of [[0.52, -0.26], [0.8, -0.2]]) {
      stroke(k, [[0.62, 0.1], [mix(0.62, x, 0.6), -0.08], [x, y]]);
      eye(k, x, y - 0.05, 0.075, [0.3, 0.1]);
    }
    smile(k, 0.68, 0.3, 0.07);
    if (k.joke) {
      lines(k, [[-0.14, -0.42], [-0.14, -0.66]]);
      k.pen.form(k.third, (c) => {
        for (const [x, y] of [[-0.14, -0.66], [0.14, -0.58], [-0.14, -0.5]]) c.lineTo(x, y);
        c.closePath();
      }, 0.024, k.ink);
    }
  },
  (k) => { // Cat that sits
    stroke(k, [[0.3, 0.66], [0.62, 0.72], [0.74, 0.44], [0.6, 0.2], [0.74, 0.06]], 0.05);
    print(k, 0, 0.34, 0.38, 0.5, 0, 'arch');
    for (const s of [-1, 1]) k.pen.form(lerpColor(k.paper, k.main, 0.45), (c) => {
      for (const [x, y] of [[s * 0.12, -0.52], [s * 0.36, -0.76], [s * 0.36, -0.36]]) c.lineTo(x, y);
      c.closePath();
    }, PEN, k.ink);
    print(k, 0, -0.26, 0.35, 0.31, 0, 'whorl');
    eye(k, -0.13, -0.3, 0.08, [0.1, 0.2]);
    eye(k, 0.13, -0.3, 0.08, [0.1, 0.2]);
    dot(k, 0, -0.17, 0.034);
    stroke(k, [[-0.1, -0.1], [-0.04, -0.07], [0, -0.14], [0.04, -0.07], [0.1, -0.1]]);
    for (const s of [-1, 1]) for (const d of [-0.05, 0.03]) lines(k, [[s * 0.2, -0.16 + d * 0.4], [s * 0.54, -0.18 + d * 2]], 0.024);
    for (const x of [-0.14, 0.14]) k.pen.arc(k.ink, PEN, x, 0.8, 0.11, Math.PI, TAU);
    ground(k, -0.6, 0.7, 0.81);
  },
  (k) => { // Mouse and cheese
    stroke(k, [[-0.5, 0.56], [-0.78, 0.62], [-0.84, 0.34], [-0.66, 0.2], [-0.76, 0.0]]);
    print(k, -0.12, 0.44, 0.33, 0.46, 1.35, 'loop');
    print(k, 0.02, -0.02, 0.2, 0.2, 0, 'whorl', k.main);
    print(k, 0.4, -0.04, 0.17, 0.18, 0, 'whorl', k.main);
    print(k, 0.3, 0.26, 0.22, 0.28, 1.9, 'arch');
    dot(k, 0.58, 0.36, 0.05);
    eye(k, 0.3, 0.2, 0.065);
    for (const d of [-0.1, 0, 0.1]) lines(k, [[0.5, 0.36], [0.72, 0.36 + d]], 0.022);
    legs(k, [-0.3, 0.05], 0.7, 0.8, 0.09);
    k.pen.form(lerpColor(k.paper, near(k.look, 46, 0.7), 0.85), (c) => {
      for (const [x, y] of [[0.48, 0.8], [0.52, 0.56], [0.94, 0.68], [0.94, 0.8]]) c.lineTo(x, y);
      c.closePath();
    }, PEN, k.ink);
    dot(k, 0.64, 0.7, 0.03);
    dot(k, 0.8, 0.74, 0.022);
  },
  (k) => { // Elephant
    print(k, -0.16, 0.14, 0.5, 0.6, 1.5, 'whorl');
    for (const x of [-0.56, -0.3, 0.02, 0.22]) stroke(k, [[x - 0.07, 0.5], [x - 0.07, 0.8], [x + 0.08, 0.8], [x + 0.08, 0.5]]);
    print(k, 0.46, -0.16, 0.33, 0.36, 0, 'loop');
    stroke(k, [[0.66, 0.06], [0.76, 0.36], [0.8, 0.56], [0.93, 0.52], [0.96, 0.36]], 0.05);
    stroke(k, [[0.58, 0.1], [0.62, 0.4], [0.7, 0.68], [0.9, 0.68], [1.02, 0.5], [0.96, 0.36]]);
    print(k, 0.24, -0.16, 0.22, 0.32, 0.2, 'arch', k.other);
    eye(k, 0.58, -0.22, 0.066);
    stroke(k, [[-0.72, 0.1], [-0.86, 0.22], [-0.84, 0.42]]);
    if (k.joke) {
      for (const [a, l] of [[-0.5, 0.2], [-0.2, 0.26], [0.1, 0.2]]) stroke(k, [[0.96, 0.3], [0.98 + a * 0.2, 0.3 - l], [0.98 + a * 0.5, 0.16 - l * 0.5]], 0.024);
      partyHat(k, 0.5, -0.46, 0.16, 0.15);
    }
  },
  (k) => { // Bird in a hat
    legs(k, [-0.1, 0.12], 0.5, 0.8, 0.1);
    for (const y of [0.0, 0.1, 0.2]) lines(k, [[-0.42, 0.08 + y * 0.6], [-0.84, -0.06 + y * 1.6]]);
    print(k, 0, 0.12, 0.42, 0.46, 0.4, 'loop');
    k.pen.form(k.other, (c) => {
      for (const [x, y] of [[0.36, -0.12], [0.72, 0.0], [0.38, 0.1]]) c.lineTo(x, y);
      c.closePath();
    }, PEN, k.ink);
    eye(k, 0.2, -0.1, 0.09);
    stroke(k, [[-0.24, 0.12], [-0.08, 0.34], [0.14, 0.18]]);
    stroke(k, [[-0.18, 0.22], [-0.06, 0.4], [0.1, 0.28]]);
    hat(k, 0.02, -0.31, 0.2, -0.05);
    ground(k, -0.4, 0.5, 0.81);
  },
  (k) => { // Bee on its way
    for (const [x, turn] of [[-0.1, -0.35], [0.14, 0.2]] as const) k.pen.form(withAlpha(k.look.pale, 0.75), (c) => c.ellipse(x, -0.42, 0.17, 0.34, turn, 0, TAU), PEN, k.ink);
    print(k, 0, 0.12, 0.34, 0.5, 1.45, 'arch');
    for (const x of [-0.24, -0.06, 0.12]) stroke(k, [[x + 0.03, -0.2 + Math.abs(x) * 0.2], [x + 0.07, 0.12], [x, 0.43 - Math.abs(x) * 0.2]], 0.075);
    eye(k, 0.34, 0.06, 0.08);
    smile(k, 0.36, 0.22, 0.07);
    for (const x of [0.3, 0.42]) {
      stroke(k, [[x, -0.12], [x + 0.03, -0.3], [x + 0.12, -0.38]]);
      dot(k, x + 0.12, -0.39, 0.036);
    }
    lines(k, [[-0.5, 0.16], [-0.66, 0.2]]);
    for (let i = 0; i < 9; i++) dot(k, -0.72 - Math.sin(i * 0.6) * 0.14, 0.24 + i * 0.075, 0.017);
  },
  (k) => { // Fish
    k.pen.form(lerpColor(k.paper, k.other, 0.55), (c) => traceSmooth(c, [[-0.4, 0.1], [-0.84, -0.2], [-0.74, 0.1], [-0.84, 0.42]]), PEN, k.ink);
    stroke(k, [[-0.2, -0.24], [0.02, -0.52], [0.26, -0.24]]);
    print(k, 0.04, 0.1, 0.4, 0.52, 1.57, 'loop');
    eye(k, 0.34, 0.02, 0.09);
    stroke(k, [[0.55, 0.16], [0.42, 0.22], [0.36, 0.2]]);
    stroke(k, [[0.0, 0.08], [-0.16, 0.18], [0.0, 0.28]]);
    for (const [x, y, r] of [[0.68, -0.14, 0.05], [0.8, -0.36, 0.07], [0.64, -0.54, 0.045]]) k.pen.arc(k.ink, 0.026, x, y, r, 0, TAU);
    if (k.joke) for (const x of [-0.12, 0.12]) lines(k, [[x, 0.48], [x, 0.76], [x + 0.14, 0.76]]);
  },
  (k) => { // Octopus with something in every hand
    for (let i = 0; i < 8; i++) {
      const s = i < 4 ? -1 : 1;
      const n = i % 4;
      stroke(k, [[s * (0.08 + n * 0.08), 0.16], [s * (0.14 + n * 0.17), 0.46 - n * 0.05], [s * (0.1 + n * 0.22), 0.76 - n * 0.13], [s * (0.22 + n * 0.21), 0.82 - n * 0.2]], 0.06);
    }
    print(k, 0, -0.2, 0.42, 0.5, 0, 'whorl');
    eye(k, -0.14, -0.16, 0.1, [0.2, 0.2]);
    eye(k, 0.16, -0.16, 0.1, [0.2, 0.2]);
    smile(k, 0.01, 0.06, 0.1);
    if (k.joke) {
      topHat(k, 0, -0.66, 0.2, 0.1);
      umbrella(k, 0.9, 0.2, 0.17, 0.2);
    }
  },
  (k) => { // Ladybird
    for (const s of [-1, 1]) for (const y of [-0.1, 0.16, 0.4]) lines(k, [[s * 0.34, y], [s * 0.66, y - 0.08 + (y - 0.1) * 0.5], [s * 0.74, y + 0.1 + (y - 0.1) * 0.6]]);
    k.pen.disc(k.ink, 0, -0.36, 0.25, 0.2);
    for (const s of [-1, 1]) stroke(k, [[s * 0.1, -0.5], [s * 0.16, -0.72], [s * 0.3, -0.78]]);
    print(k, 0, 0.14, 0.46, 0.5, 0, 'whorl');
    lines(k, [[0, -0.34], [0, 0.64]], 0.045);
    for (const [x, y] of [[-0.22, -0.04], [0.2, 0.0], [-0.2, 0.3], [0.24, 0.32], [-0.1, 0.5]]) dot(k, x, y, 0.07);
    for (const s of [-1, 1]) eye(k, s * 0.1, -0.4, 0.06, [0, -0.2]);
  },
  (k) => { // Owl on a branch
    for (const s of [-1, 1]) lines(k, [[s * 0.18, -0.46], [s * 0.34, -0.7], [s * 0.36, -0.36]]);
    print(k, 0, 0.06, 0.42, 0.56, 0, 'arch');
    for (const s of [-1, 1]) {
      k.pen.form(k.look.pale, (c) => c.arc(s * 0.17, -0.18, 0.16, 0, TAU), PEN, k.ink);
      dot(k, s * 0.16, -0.17, 0.07);
      stroke(k, [[s * 0.42, -0.06], [s * 0.54, 0.24], [s * 0.36, 0.48]]);
    }
    k.pen.poly(k.other, [[-0.06, -0.08], [0.06, -0.08], [0, 0.06]]);
    for (const y of [0.18, 0.3]) for (const x of [-0.14, 0, 0.14]) k.pen.arc(k.ink, 0.026, x, y, 0.06, 0.1, Math.PI - 0.1);
    stroke(k, [[-0.86, 0.68], [-0.3, 0.62], [0.3, 0.66], [0.86, 0.58]], 0.07);
    for (const [x, y, a] of [[-0.66, 0.54, -0.8], [0.6, 0.48, -0.6]]) print(k, x, y, 0.07, 0.13, a + 1, 'arch', k.third);
    if (k.joke) lines(k, [[-0.02, -0.18], [0.02, -0.18]], 0.05);
  },
  (k) => { // Pig
    print(k, 0, 0.14, 0.44, 0.56, 1.57, 'whorl');
    legs(k, [-0.36, -0.16, 0.14, 0.32], 0.5, 0.8, 0.06);
    stroke(k, [[-0.54, 0.1], [-0.68, 0.02], [-0.6, -0.08], [-0.54, 0.02], [-0.7, 0.12], [-0.8, 0.0]]);
    k.pen.form(lerpColor(k.paper, k.main, 0.6), (c) => c.ellipse(0.6, 0.16, 0.1, 0.14, 0, 0, TAU), PEN, k.ink);
    dot(k, 0.58, 0.12, 0.02);
    dot(k, 0.63, 0.2, 0.02);
    eye(k, 0.38, 0.0, 0.07);
    for (const x of [0.14, 0.34]) lines(k, [[x, -0.24], [x + 0.1, -0.44], [x + 0.16, -0.2]]);
    if (k.joke) for (const s of [-1, 1]) k.pen.form(withAlpha(k.look.pale, 0.8), (c) => traceSmooth(c, [[-0.06 + s * 0.04, -0.26], [s * 0.28 - 0.1, -0.68], [s * 0.42 - 0.08, -0.5], [s * 0.3 - 0.06, -0.3]]), PEN, k.ink);
  },
  (k) => { // Caterpillar in shoes
    [[-0.76, 0.36], [-0.48, 0.16], [-0.18, 0.12], [0.12, 0.26], [0.4, 0.3]].forEach(([x, y], i) => {
      lines(k, [[x, y + 0.16], [x, 0.66]]);
      k.pen.form(k.third, (c) => c.ellipse(x + 0.05, 0.72, 0.11, 0.06, 0, 0, TAU), 0.026, k.ink);
      print(k, x, y, 0.19, 0.22, i * 0.4, undefined, i % 2 ? k.other : k.main);
    });
    print(k, 0.64, 0.0, 0.26, 0.28, 0, 'whorl');
    eye(k, 0.56, -0.05, 0.07);
    eye(k, 0.75, -0.05, 0.07);
    smile(k, 0.66, 0.12, 0.08);
    for (const s of [-1, 1]) {
      stroke(k, [[0.64 + s * 0.08, -0.26], [0.64 + s * 0.12, -0.42], [0.64 + s * 0.24, -0.46]]);
      dot(k, 0.64 + s * 0.24, -0.46, 0.04);
    }
  },
  (k) => { // Frog and fly
    for (const s of [-1, 1]) {
      print(k, s * 0.5, 0.5, 0.16, 0.3, s * 0.5, 'arch');
      stroke(k, [[s * 0.5, 0.78], [s * 0.72, 0.8], [s * 0.6, 0.72], [s * 0.8, 0.7]]);
    }
    print(k, 0, 0.28, 0.42, 0.52, 1.57, 'loop');
    for (const s of [-1, 1]) {
      print(k, s * 0.22, -0.18, 0.15, 0.15, 0, 'whorl');
      eye(k, s * 0.22, -0.19, 0.1, [0.4, -0.3]);
    }
    stroke(k, [[-0.3, 0.16], [0, 0.3], [0.3, 0.16]]);
    k.pen.curve(near(k.look, 5, 0.5), 0.05, [[0.1, 0.27], [0.5, 0.1], [0.62, -0.3], [0.78, -0.5]]);
    dot(k, 0.8, -0.56, 0.05);
    for (const s of [-1, 1]) k.pen.arc(k.ink, 0.024, 0.8 + s * 0.07, -0.64, 0.06, 0, TAU);
  },
  (k) => { // Spider on a thread
    lines(k, [[0, -1], [0, -0.3]], 0.022);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) stroke(k, [[s * 0.2, 0.0 + i * 0.05], [s * (0.5 + i * 0.03), -0.36 + i * 0.22], [s * (0.62 - i * 0.03), 0.06 + i * 0.22]]);
    print(k, 0, 0.02, 0.32, 0.36, 0, 'whorl');
    for (const [x, y, r] of [[-0.1, 0.06, 0.08], [0.1, 0.06, 0.08], [-0.17, -0.09, 0.04], [0.17, -0.09, 0.04]]) eye(k, x, y, r, [0, 0.3]);
    smile(k, 0, 0.24, 0.07);
    if (k.joke) k.pen.form(k.other, (c) => {
      for (const [x, y] of [[0.04, 0.4], [-0.16, 0.32], [-0.16, 0.5], [0.0, 0.42], [0.16, 0.32], [0.16, 0.5]]) c.lineTo(x, y);
      c.closePath();
    }, 0.024, k.ink);
  },
  (k) => { // Turtle
    for (const [x, t] of [[-0.42, -0.1], [0.34, 0.1]]) stroke(k, [[x - 0.09, 0.42], [x - 0.12 + t, 0.76], [x + 0.08 + t, 0.76], [x + 0.09, 0.42]]);
    print(k, 0.66, 0.16, 0.19, 0.21, 0.4, 'whorl', k.other);
    stroke(k, [[0.4, 0.38], [0.54, 0.4], [0.62, 0.34]]);
    eye(k, 0.7, 0.1, 0.055);
    smile(k, 0.72, 0.25, 0.06);
    print(k, -0.06, 0.12, 0.4, 0.56, 1.57, 'arch');
    stroke(k, [[-0.64, 0.38], [-0.04, 0.5], [0.52, 0.38]], 0.05);
    if (k.joke) {
      print(k, -0.16, -0.38, 0.17, 0.2, 0, 'loop', k.third);
      eye(k, -0.1, -0.42, 0.05);
      stroke(k, [[-0.3, -0.24], [-0.42, -0.34], [-0.4, -0.5]]);
      stroke(k, [[-0.02, -0.26], [0.12, -0.38], [0.08, -0.52]]);
    }
  },
  (k) => { // Penguin with a scarf
    print(k, 0, 0.12, 0.38, 0.62, 0, 'loop');
    k.pen.form(k.look.pale, (c) => c.ellipse(0.06, 0.3, 0.22, 0.36, 0, 0, TAU), 0.02, k.ink);
    for (const s of [-1, 1]) stroke(k, [[s * 0.34, -0.06], [s * 0.6, 0.2], [s * 0.52, 0.32], [s * 0.36, 0.2]]);
    eye(k, -0.06, -0.24, 0.07);
    eye(k, 0.14, -0.24, 0.07);
    k.pen.poly(k.other, [[-0.02, -0.16], [0.14, -0.16], [0.07, -0.04]]);
    k.pen.limb(k.third, [[-0.33, 0.0], [0.04, 0.08], [0.33, 0.0]], [0.06, 0.07, 0.06], 0.024);
    k.pen.limb(k.third, [[-0.24, 0.06], [-0.34, 0.36]], [0.06, 0.07], 0.024);
    for (const s of [-1, 1]) k.pen.form(k.other, (c) => c.ellipse(s * 0.16 + 0.03, 0.77, 0.13, 0.06, 0, 0, TAU), 0.024, k.ink);
    if (k.joke) lines(k, [[-0.5, 0.86], [0.58, 0.86]], 0.05);
  },
  (k) => { // Giraffe with a long neck of pen lines
    print(k, -0.22, 0.28, 0.27, 0.36, 1.4, 'whorl');
    legs(k, [-0.44, -0.3, -0.12, 0.0], 0.48, 0.84, 0.05);
    stroke(k, [[-0.04, 0.12], [0.18, -0.24], [0.3, -0.62]]);
    stroke(k, [[0.08, 0.28], [0.34, -0.14], [0.46, -0.56]]);
    for (const [x, y] of [[0.1, 0.08], [0.2, -0.1], [0.28, -0.28], [0.34, -0.44]]) k.pen.disc(k.main, x + 0.01, y, 0.05, 0.036, 0.6);
    print(k, 0.48, -0.7, 0.15, 0.24, 1.8, 'loop');
    for (const x of [0.32, 0.42]) {
      lines(k, [[x, -0.82], [x - 0.02, -0.98]]);
      dot(k, x - 0.02, -0.99, 0.036);
    }
    eye(k, 0.46, -0.74, 0.055);
    stroke(k, [[-0.54, 0.22], [-0.68, 0.38], [-0.66, 0.5]]);
    if (k.joke) k.pen.limb(k.other, [[0.17, -0.16], [0.34, -0.1]], [0.055, 0.055], 0.024);
  },
  (k) => { // Sheep: curls of pen round the print
    legs(k, [-0.32, -0.14, 0.12, 0.28], 0.5, 0.8, 0.06);
    print(k, -0.04, 0.14, 0.42, 0.52, 1.57, 'whorl');
    for (let i = 0; i < 15; i++) {
      const a = (i / 15) * TAU;
      k.pen.arc(k.ink, PEN, -0.04 + Math.cos(a) * 0.54, 0.14 + Math.sin(a) * 0.43, 0.1, a - 1.9, a + 1.9);
    }
    k.pen.form(lerpColor(k.paper, k.ink, 0.8), (c) => c.ellipse(0.56, -0.02, 0.17, 0.23, -0.3, 0, TAU), PEN, k.ink);
    eye(k, 0.52, -0.06, 0.055);
    eye(k, 0.66, -0.02, 0.055);
    for (const [x, y, a] of [[0.38, -0.1, -0.4], [0.74, 0.0, 0.9]]) k.pen.form(lerpColor(k.paper, k.ink, 0.8), (c) => c.ellipse(x, y, 0.11, 0.05, a, 0, TAU), 0.02, k.ink);
    if (k.joke) flower(k, 0.86, 0.8, 0.42);
    ground(k, -0.7, 0.96, 0.81);
  },
  (k) => { // Butterfly of four prints
    print(k, -0.42, -0.2, 0.34, 0.46, -0.8, 'loop');
    print(k, 0.42, -0.2, 0.34, 0.46, 0.8, 'loop');
    print(k, -0.3, 0.36, 0.23, 0.32, 0.7, 'whorl', k.other);
    print(k, 0.3, 0.36, 0.23, 0.32, -0.7, 'whorl', k.other);
    k.pen.limb(k.ink, [[0, -0.28], [0, 0.1], [0, 0.56]], [0.055, 0.07, 0.03], 0);
    k.pen.disc(k.ink, 0, -0.36, 0.1);
    for (const s of [-1, 1]) {
      stroke(k, [[s * 0.03, -0.44], [s * 0.12, -0.7], [s * 0.28, -0.76]]);
      eye(k, s * 0.06, -0.38, 0.045, [0, 0]);
    }
  },
  (k) => { // A small dragon who has a cold
    for (const [x, y] of [[-0.46, 0.0], [-0.28, -0.12], [-0.08, -0.14], [0.1, -0.08]]) k.pen.form(k.third, (c) => {
      for (const [a, b] of [[x - 0.09, y + 0.04], [x, y - 0.18], [x + 0.09, y + 0.04]]) c.lineTo(a, b);
      c.closePath();
    }, 0.026, k.ink);
    print(k, -0.2, 0.26, 0.38, 0.46, 1.5, 'arch');
    stroke(k, [[-0.6, 0.36], [-0.86, 0.5], [-0.94, 0.26], [-0.84, 0.12]], 0.06);
    k.pen.poly(k.ink, [[-0.94, 0.14], [-0.84, -0.04], [-0.74, 0.14]], 0.01);
    legs(k, [-0.4, 0.02], 0.56, 0.8, 0.1);
    print(k, 0.26, -0.08, 0.24, 0.3, 1.8, 'loop');
    for (const s of [0, 1]) lines(k, [[0.1 + s * 0.12, -0.28], [0.06 + s * 0.12, -0.46]]);
    eye(k, 0.26, -0.16, 0.065);
    k.pen.form(near(k.look, 35, 0.66), (c) => traceSmooth(c, [[0.56, -0.02], [0.7, -0.18], [0.76, -0.06], [0.98, -0.12], [0.88, 0.02], [0.98, 0.14], [0.74, 0.1], [0.68, 0.18]]), PEN, k.ink);
  },
  (k) => { // Whale
    print(k, 0, 0.3, 0.46, 0.72, 1.5, 'loop');
    k.pen.form(lerpColor(k.paper, k.main, 0.55), (c) => traceSmooth(c, [[-0.6, 0.24], [-0.82, -0.02], [-0.98, -0.12], [-0.9, 0.06], [-0.98, 0.18], [-0.78, 0.16], [-0.62, 0.4]]), PEN, k.ink);
    eye(k, 0.4, 0.22, 0.07);
    stroke(k, [[0.7, 0.34], [0.46, 0.44], [0.3, 0.38]]);
    for (const s of [-1, 1]) for (const r of [0.16, 0.3]) stroke(k, [[0.1, -0.16], [0.1 + s * r * 0.4, -0.5 - r * 0.4], [0.1 + s * r * 1.3, -0.4 - r * 0.2]]);
    for (const y of [0.78, 0.9]) stroke(k, Array.from({ length: 9 }, (_, i): Dot => [-0.9 + i * 0.225, y + (i % 2 ? -0.035 : 0.035)]), 0.026);
    if (k.joke) {
      print(k, 0.1, -0.74, 0.14, 0.16, 0, 'whorl', k.third);
      eye(k, 0.06, -0.77, 0.04);
      eye(k, 0.16, -0.77, 0.04);
    }
  },
  (k) => { // A detective who follows the prints
    print(k, 0, 0.16, 0.36, 0.5, 0, 'loop');
    legs(k, [-0.14, 0.12], 0.62, 0.84, 0.12);
    eye(k, -0.04, -0.02, 0.07, [0.5, 0.3]);
    eye(k, 0.16, -0.02, 0.07, [0.5, 0.3]);
    lines(k, [[-0.02, 0.18], [0.16, 0.16]]);
    k.pen.form(k.other, (c) => {
      c.moveTo(-0.32, -0.2);
      c.bezierCurveTo(-0.34, -0.66, 0.34, -0.66, 0.34, -0.22);
      c.quadraticCurveTo(0.52, -0.2, 0.54, -0.1);
      c.quadraticCurveTo(0, -0.24, -0.52, -0.08);
      c.quadraticCurveTo(-0.48, -0.2, -0.32, -0.2);
    }, PEN, k.ink);
    stroke(k, [[0.32, 0.26], [0.5, 0.38], [0.6, 0.3]]);
    lines(k, [[0.6, 0.32], [0.68, 0.14]], 0.06);
    k.pen.form(withAlpha(near(k.look, 200, 0.75), 0.5), (c) => c.arc(0.75, -0.06, 0.2, 0, TAU), 0.045, k.ink);
    stroke(k, [[-0.33, 0.26], [-0.5, 0.42], [-0.42, 0.56]]);
  },
  (k) => { // Balloon with a passenger
    print(k, 0, -0.32, 0.48, 0.56, 0, 'arch');
    for (const s of [-1, 1]) lines(k, [[s * 0.34, 0.08], [s * 0.15, 0.52]], 0.026);
    lines(k, [[0, 0.24], [0, 0.5]], 0.026);
    print(k, 0, 0.42, 0.12, 0.14, 0, 'whorl', k.other);
    eye(k, -0.04, 0.39, 0.034);
    eye(k, 0.05, 0.39, 0.034);
    k.pen.form(lerpColor(k.paper, k.third, 0.7), (c) => c.roundRect(-0.18, 0.52, 0.36, 0.26, [0.02, 0.02, 0.08, 0.08]), PEN, k.ink);
    for (const y of [0.61, 0.7]) lines(k, [[-0.17, y], [0.17, y]], 0.022);
    if (k.joke) for (const s of [-1, 1]) for (const [x, y] of [[0.78, 0.3], [0.86, 0.02]]) stroke(k, [[s * x - 0.09, y - 0.03], [s * x, y + 0.03], [s * x + 0.09, y - 0.03]]);
  },
  (k) => { // Dancer
    lines(k, [[0.0, 0.4], [0.02, 0.86]]);
    stroke(k, [[0.0, 0.42], [0.36, 0.5], [0.66, 0.34]]);
    for (const s of [-1, 1]) stroke(k, [[s * 0.18, -0.02], [s * 0.42, -0.3], [s * 0.2, -0.74]]);
    for (let i = 0; i < 9; i++) print(k, Math.cos(Math.PI * (0.02 + i * 0.12)) * 0.42, 0.24 + Math.sin(Math.PI * (0.02 + i * 0.12)) * 0.12, 0.1, 0.2, Math.PI * (0.02 + i * 0.12) + Math.PI / 2, 'arch', i % 2 ? k.other : k.third);
    print(k, 0, 0.1, 0.18, 0.28, 0, 'loop');
    print(k, 0, -0.36, 0.2, 0.23, 0, 'whorl');
    print(k, 0, -0.64, 0.09, 0.1, 0, 'whorl', k.other);
    for (const s of [-1, 1]) k.pen.arc(k.ink, 0.026, s * 0.08, -0.38, 0.04, 0.1 * Math.PI, 0.9 * Math.PI);
    smile(k, 0, -0.25, 0.06);
  },
];

/** Someone made of one print, for the scenes */
function thumbFolk(k: Kit, x: number, y: number, r: number, color: string, mood = 0) {
  print(k, x, y, r, r * 1.3, (k.rand() - 0.5) * 0.2, undefined, color);
  const e = r * 0.24;
  eye(k, x - r * 0.3, y - r * 0.35, e);
  eye(k, x + r * 0.32, y - r * 0.35, e);
  if (mood === 0) smile(k, x, y + r * 0.22, r * 0.26);
  else if (mood === 1) k.pen.disc(k.ink, x, y + r * 0.2, r * 0.15, r * 0.2);
  else lines(k, [[x - r * 0.2, y + r * 0.18], [x + r * 0.2, y + r * 0.12]]);
}

/** Small scenes, two wide and a little more than one tall */
const SCENES: readonly Creature[] = [
  (k) => { // A bus full of thumbs
    const inks = [k.main, k.other, k.third];
    for (const x of [-0.62, 0.56]) print(k, x, 0.5, 0.2, 0.2, 0, 'whorl', k.ink);
    k.pen.form(lerpColor(k.paper, k.main, 0.5), (c) => c.roundRect(-0.98, -0.42, 1.9, 0.9, [0.16, 0.24, 0.08, 0.08]), PEN * 1.2, k.ink);
    k.pen.flat(lerpColor(k.paper, k.other, 0.7), -0.96, 0.2, 1.86, 0.09);
    for (let i = 0; i < 4; i++) {
      const box = (c: Ctx) => c.roundRect(-0.88 + i * 0.4, -0.3, 0.33, 0.42, 0.05);
      k.pen.form(lerpColor(k.paper, near(k.look, 200, 0.75), 0.3), box, PEN, k.ink);
      k.pen.clip(box, () => thumbFolk(k, -0.72 + i * 0.4, -0.02, 0.135, inks[i % 3], i % 3));
    }
    const front = (c: Ctx) => c.roundRect(0.72, -0.3, 0.19, 0.42, [0.04, 0.12, 0.04, 0.04]);
    k.pen.form(lerpColor(k.paper, near(k.look, 200, 0.75), 0.3), front, PEN, k.ink);
    for (const x of [-0.62, 0.56]) {
      k.pen.form(k.paper, (c) => c.arc(x, 0.5, 0.23, 0, TAU), PEN, k.ink);
      print(k, x, 0.5, 0.2, 0.2, 0, 'whorl', k.ink);
    }
    // One ran late, one rides on the roof
    lines(k, [[-0.4, -0.42], [-0.42, -0.5]]);
    thumbFolk(k, -0.4, -0.6, 0.15, k.other, 1);
    for (const s of [-1, 1]) stroke(k, [[-0.4 + s * 0.13, -0.6], [-0.4 + s * 0.24, -0.72], [-0.4 + s * 0.2, -0.86]]);
    if (k.joke) {
      print(k, 0.2, -0.54, 0.12, 0.18, 1.57, 'loop', k.third);
      stroke(k, [[0.06, -0.5], [0.2, -0.44], [0.36, -0.5]]);
      k.pen.arc(k.ink, PEN, 0.21, -0.66, 0.06, Math.PI, TAU);
    }
    for (const [i, y] of [[0, 0.3], [1, 0.16], [2, 0.44]]) lines(k, [[-1.08, y], [-1.2 - (i % 2) * 0.06, y]], 0.026);
    ground(k, -1.1, 1.12, 0.72);
  },
  (k) => { // The orchestra
    const inks = [k.other, k.main, k.third, k.other, k.main];
    [[-0.86, 0.12], [-0.52, 0.02], [-0.16, 0.0], [0.2, 0.02]].forEach(([x, y], i) => {
      thumbFolk(k, x, y, 0.17, inks[i], i === 1 ? 1 : 0);
      if (i === 0) { // Violin
        k.pen.at(x + 0.12, y + 0.18, 0.2, (p) => {
          p.form(near(k.look, 25, 0.5), (c) => traceSmooth(c, [[-0.9, 0], [-0.7, -0.4], [-0.3, -0.24], [0.1, -0.4], [0.3, 0], [0.1, 0.4], [-0.3, 0.24], [-0.7, 0.4]]), 0.14, k.ink);
          p.line(k.ink, 0.16, [0.2, 0], [1.1, 0]);
          p.line(k.ink, 0.1, [-0.6, -1], [-0.1, 1]);
        }, -0.4);
      } else if (i === 1) { // Trumpet
        lines(k, [[x + 0.02, y + 0.06], [x + 0.26, y - 0.06]], 0.05);
        k.pen.form(near(k.look, 46, 0.7), (c) => {
          for (const [a, b] of [[x + 0.24, y - 0.09], [x + 0.36, y - 0.22], [x + 0.42, y - 0.04], [x + 0.26, y - 0.03]]) c.lineTo(a, b);
          c.closePath();
        }, PEN, k.ink);
      } else if (i === 2) { // Cello
        k.pen.form(near(k.look, 25, 0.45), (c) => traceSmooth(c, [[x, y + 0.06], [x + 0.12, y + 0.14], [x + 0.08, y + 0.28], [x + 0.16, y + 0.44], [x, y + 0.56], [x - 0.16, y + 0.44], [x - 0.08, y + 0.28], [x - 0.12, y + 0.14]]), PEN, k.ink);
        lines(k, [[x, y + 0.5], [x + 0.02, y - 0.12]], 0.045);
        lines(k, [[x - 0.22, y + 0.3], [x + 0.2, y + 0.22]]);
      } else { // Drum
        print(k, x + 0.04, y + 0.38, 0.2, 0.2, 0, 'whorl', k.third);
        k.pen.arc(k.ink, PEN * 1.3, x + 0.04, y + 0.38, 0.2, 0, TAU);
        for (const s of [-1, 1]) {
          lines(k, [[x + s * 0.16, y + 0.1], [x + 0.04 + s * 0.08, y + 0.28]]);
          dot(k, x + 0.04 + s * 0.08, y + 0.28, 0.04);
        }
      }
    });
    // The conductor stands on a print
    print(k, 0.78, 0.5, 0.12, 0.26, 1.57, 'arch', k.ink);
    thumbFolk(k, 0.78, 0.06, 0.2, k.main, 2);
    legs(k, [0.72, 0.82], 0.32, 0.4, 0.04);
    stroke(k, [[0.6, 0.02], [0.5, -0.16], [0.52, -0.34]]);
    lines(k, [[0.52, -0.34], [0.4, -0.62]], 0.03);
    stroke(k, [[0.97, 0.06], [1.08, -0.1], [1.02, -0.26]]);
    stroke(k, [[0.6, -0.18], [0.68, -0.36], [0.8, -0.26], [0.9, -0.38], [0.97, -0.16]], 0.045);
    for (const [x, y] of [[-0.7, -0.44], [-0.24, -0.56], [0.12, -0.42]]) {
      k.pen.disc(k.ink, x, y, 0.055, 0.04, -0.4);
      lines(k, [[x + 0.045, y], [x + 0.045, y - 0.2], [x + 0.13, y - 0.14]], 0.03);
    }
    ground(k, -1.1, 1.12, 0.66);
  },
  (k) => { // A boat and its crew
    for (const [x, c, m] of [[-0.44, k.other, 0], [0.02, k.third, 1], [0.46, k.main, 0]] as const) thumbFolk(k, x, 0.1, 0.18, c, m);
    k.pen.form(lerpColor(k.paper, k.main, 0.6), (c) => traceSmooth(c, [[-0.92, 0.2], [0, 0.26], [0.94, 0.18], [0.7, 0.56], [0, 0.62], [-0.68, 0.56]]), PEN * 1.2, k.ink);
    for (const x of [-0.42, 0, 0.42]) print(k, x, 0.42, 0.09, 0.09, 0, 'whorl', k.ink);
    lines(k, [[-0.2, 0.2], [-0.2, -0.86]], 0.045);
    k.pen.form(lerpColor(k.paper, k.look.pale, 0.6), (c) => {
      c.moveTo(-0.16, -0.8);
      c.quadraticCurveTo(0.34, -0.5, 0.44, -0.16);
      c.lineTo(-0.16, -0.18);
      c.closePath();
    }, PEN, k.ink);
    print(k, 0.04, -0.38, 0.14, 0.18, 0.2, 'spiral', k.other);
    k.pen.poly(k.third, [[-0.2, -0.86], [-0.46, -0.78], [-0.2, -0.7]], 0.024);
    lines(k, [[0.46, 0.0], [0.8, -0.1]], 0.05);
    for (const [y, s] of [[0.62, 0], [0.76, 0.1]]) stroke(k, Array.from({ length: 13 }, (_, i): Dot => [-1.1 + i * 0.185 + s, y + (i % 2 ? -0.045 : 0.045)]), 0.03);
    if (k.joke) stroke(k, [[0.92, 0.6], [0.94, 0.42], [1.06, 0.34], [1.14, 0.44], [1.1, 0.62]], 0.045);
  },
  (k) => { // The high wire
    for (const x of [-1, 1]) {
      lines(k, [[x, -0.12], [x - 0.08, 0.7]], 0.045);
      lines(k, [[x, -0.12], [x + 0.08, 0.7]], 0.045);
      for (const y of [0.1, 0.3, 0.5]) lines(k, [[x - 0.05, y], [x + 0.05, y]], 0.03);
    }
    stroke(k, [[-1, -0.12], [-0.4, 0.0], [0.2, 0.03], [1, -0.12]], 0.028);
    legs(k, [-0.26, -0.12], -0.16, 0.0, 0.05);
    thumbFolk(k, -0.18, -0.36, 0.19, k.main, 2);
    umbrella(k, 0.1, -0.42, 0.17, 0.3);
    stroke(k, [[-0.36, -0.36], [-0.54, -0.44], [-0.62, -0.34]]);
    k.pen.arc(k.ink, 0.045, 0.52, -0.16, 0.15, 0, TAU);
    for (const a of [0, 1, 2]) lines(k, [[0.52 + Math.cos(a) * 0.14, -0.16 + Math.sin(a) * 0.14], [0.52 - Math.cos(a) * 0.14, -0.16 - Math.sin(a) * 0.14]], 0.02);
    lines(k, [[0.52, -0.16], [0.52, -0.36]]);
    thumbFolk(k, 0.52, -0.54, 0.15, k.other, 0);
    [k.third, k.main, k.other, k.third, k.other].forEach((c, i) => thumbFolk(k, -0.62 + i * 0.31, 0.56 + (i % 2) * 0.03, 0.125, c, 1));
    ground(k, -1.1, 1.1, 0.74);
  },
  (k) => { // A tree of prints with a swing
    k.pen.form(lerpColor(k.paper, near(k.look, 28, 0.42), 0.8), (c) => {
      c.moveTo(-0.22, 0.72);
      c.quadraticCurveTo(-0.08, 0.4, -0.12, 0.0);
      c.lineTo(-0.36, -0.24);
      c.lineTo(-0.28, -0.3);
      c.lineTo(-0.04, -0.12);
      c.lineTo(0.02, -0.4);
      c.lineTo(0.12, -0.38);
      c.lineTo(0.1, -0.08);
      c.lineTo(0.66, -0.18);
      c.lineTo(0.68, -0.09);
      c.lineTo(0.1, 0.08);
      c.quadraticCurveTo(0.08, 0.44, 0.2, 0.72);
      c.closePath();
    }, PEN, k.ink);
    [[-0.52, -0.34, 0], [-0.24, -0.62, 1], [0.14, -0.7, 0], [0.48, -0.5, 1], [-0.62, -0.02, 1], [0.78, -0.3, 0], [0.02, -0.38, 0]].forEach(([x, y, c], i) => print(k, x, y, 0.2, 0.25, i * 0.9, undefined, c ? k.other : k.main));
    for (const x of [0.4, 0.62]) lines(k, [[x, -0.12], [x + 0.06, 0.42]], 0.026);
    thumbFolk(k, 0.57, 0.22, 0.14, k.third, 1);
    lines(k, [[0.42, 0.42], [0.74, 0.42]], 0.05);
    legs(k, [0.54, 0.64], 0.42, 0.56, 0.06);
    print(k, -0.55, 0.58, 0.11, 0.16, 1.57, 'loop', k.third);
    eye(k, -0.46, 0.54, 0.035);
    stroke(k, [[-0.7, 0.58], [-0.82, 0.48], [-0.78, 0.36]]);
    for (const [x, y] of [[-0.26, -0.98], [0.3, -0.96]]) stroke(k, [[x - 0.09, y - 0.03], [x, y + 0.03], [x + 0.09, y - 0.03]]);
    ground(k, -1.0, 1.0, 0.74);
  },
  (k) => { // Birthday
    [[-0.42, 0.42, 0.84], [-0.3, 0.16, 0.6], [-0.18, -0.08, 0.36]].forEach(([x, y, w], tier) => {
      const box = (c: Ctx) => c.roundRect(x, y, w, 0.27, 0.04);
      k.pen.form(lerpColor(k.paper, tier === 1 ? k.other : k.main, 0.35), box, PEN, k.ink);
      k.pen.clip(box, () => {
        for (let i = 0; i <= 5 - tier; i++) print(k, x + 0.06 + i * 0.16, y + 0.17, 0.065, 0.09, 0.2, 'arch', tier === 1 ? k.main : k.other);
      });
      stroke(k, Array.from({ length: 9 }, (_, i): Dot => [x + (i / 8) * w, y + (i % 2 ? 0.09 : 0.03)]), 0.028);
    });
    for (const x of [-0.1, 0, 0.1]) {
      lines(k, [[x, -0.1], [x, -0.26]], 0.05);
      print(k, x, -0.34, 0.035, 0.055, 0, 'arch', near(k.look, 40, 0.65));
    }
    for (const [x, y, c, m] of [[-0.78, 0.42, k.third, 1], [0.76, 0.4, k.other, 1], [0.46, 0.0, k.main, 0]] as const) {
      if (y > 0.1) legs(k, [x - 0.06, x + 0.05], 0.6, 0.72, 0.05);
      thumbFolk(k, x, y, 0.17, c, m);
      partyHat(k, x, y - 0.2, 0.11, x > 0 ? 0.15 : -0.15);
    }
    stroke(k, [[-0.62, 0.42], [-0.52, 0.24], [-0.5, 0.06]]);
    for (const [x, y, c] of [[-0.86, -0.42, k.main], [-0.58, -0.6, k.other], [0.86, -0.46, k.third]] as const) {
      stroke(k, [[x, y + 0.16], [x + 0.04, y + 0.36], [x * 0.94, y + 0.56]], 0.022);
      print(k, x, y, 0.13, 0.17, 0, 'whorl', c);
    }
    ground(k, -1.05, 1.05, 0.73);
  },
];

// ── What lies between them ─────────

/** An open tin with an ink pad, one unit in radius */
function inkPad(k: Kit, tin: string) {
  const { pen, look } = k;
  pen.disc(withAlpha(look.ink, 0.22), 0.06, 0.1, 0.98, 0.8);
  pen.at(0, 0, 1, (p) => {
    p.box(tin, -0.86, -0.72, 1.72, 0.62, [0.12, 0.12, 0.03, 0.03], PEN * 1.2);
    p.box(light(look, tin, 0.25), -0.74, -0.61, 1.48, 0.42, 0.06, 0);
    p.box(deep(look, tin, 0.2), -0.92, -0.06, 1.84, 0.84, 0.12, PEN * 1.2);
    p.box(k.main, -0.78, 0.05, 1.56, 0.62, 0.05, PEN);
    p.flat(deep(look, k.main, 0.3), -0.78, 0.05, 1.56, 0.1, 0.05);
    for (const x of [-0.5, 0.5]) p.box(light(look, tin, 0.4), x - 0.1, -0.13, 0.2, 0.1, 0.03, 0.02);
  });
  // The print on the lid tells the colour, the dent in the pad tells who was here
  print(k, 0, -0.4, 0.13, 0.17, 0.3);
  print({ ...k, paper: k.main }, 0.22, 0.4, 0.2, 0.25, 0.4, 'loop', deep(look, k.main, 0.5));
  pen.line(withAlpha(look.pale, 0.6), 0.03, [-0.66, 0.18], [-0.66, 0.5]);
}

function fineLiner(k: Kit) {
  const { pen, look, ink } = k;
  pen.disc(withAlpha(look.ink, 0.2), 0.04, 0.12, 0.96, 0.12);
  pen.box(k.main, -0.98, -0.11, 1.22, 0.22, 0.06, PEN);
  pen.flat(light(look, k.main, 0.4), -0.94, -0.07, 1.14, 0.05);
  pen.box(k.other, 0.18, -0.115, 0.14, 0.23, 0.02, PEN);
  pen.poly(look.pale, [[0.32, -0.09], [0.66, -0.035], [0.66, 0.035], [0.32, 0.09]], PEN);
  pen.line(look.ink, 0.045, [0.66, 0], [0.8, 0]);
  pen.curve(ink, 0.03, [[0.82, 0], [0.92, -0.14], [0.82, -0.26], [0.7, -0.18], [0.8, -0.06], [1.0, -0.1]]);
}

function wipe(k: Kit) {
  const { pen, look } = k;
  const cloth = lerpColor(k.paper, k.other, 0.28);
  const rim: Dot[] = Array.from({ length: 12 }, (_, i): Dot => {
    const a = (i / 12) * TAU;
    const r = (i % 3 ? 0.86 : 0.68) + ((i * 0.37) % 0.13);
    return [Math.cos(a) * r, Math.sin(a) * r * 0.86];
  });
  pen.at(0.05, 0.09, 1, (p) => p.form(withAlpha(look.ink, 0.2), (c) => traceSmooth(c, rim), 0));
  pen.blob(cloth, rim, PEN);
  pen.clip((c) => traceSmooth(c, rim), () => {
    for (let i = -5; i < 6; i++) {
      pen.line(lerpColor(cloth, k.other, 0.35), 0.05, [i * 0.2, -1], [i * 0.2 + 0.1, 1]);
      pen.line(lerpColor(cloth, k.other, 0.35), 0.05, [-1, i * 0.2], [1, i * 0.2 - 0.08]);
    }
    for (const [x, y, c] of [[-0.3, -0.2, k.main], [0.2, 0.24, k.third], [0.36, -0.3, k.other]] as const) for (let i = 0; i < 5; i++) pen.limb(withAlpha(c, 0.5), [[x - 0.16, y + i * 0.05 - 0.1], [x + 0.2 - i * 0.03, y + i * 0.05 - 0.14]], [0.03, 0.012], 0);
  });
  for (const a of [0.4, 1.9, 3.2, 4.6]) pen.curve(deep(look, cloth, 0.35), 0.026, [[Math.cos(a) * 0.7, Math.sin(a) * 0.58], [Math.cos(a + 0.2) * 0.42, Math.sin(a + 0.2) * 0.34], [Math.cos(a + 0.7) * 0.2, Math.sin(a + 0.7) * 0.18]]);
}

/** The thumb that did it: ink up to the knuckle, a face that denies everything */
function guiltyThumb(k: Kit) {
  const { pen, look } = k;
  const skin = pick(look.skins, k.rand());
  const sleeve = distinct(skin, [k.other, k.third, look.pale, look.ink], 80);
  const crease = deep(look, skin, 0.42);
  pen.limb(skin, [[-0.9, 0.86], [-0.36, 0.42]], [0.24, 0.22], PEN);
  pen.blob(skin, [[-0.56, 0.2], [-0.3, -0.02], [0.12, 0.06], [0.44, 0.24], [0.5, 0.56], [0.24, 0.8], [-0.12, 0.84], [-0.4, 0.68]], PEN);
  // Folded fingers
  for (let i = 0; i < 4; i++) {
    const [x, y] = [0.44 - i * 0.075, 0.2 + i * 0.185];
    pen.limb(skin, [[x - 0.26, y + 0.02], [x + 0.06, y], [x + 0.02, y + 0.03]], [0.092, 0.1, 0.09], PEN);
  }
  pen.disc(skin, 0.02, 0.44, 0.24, 0.3);
  // The thumb stands up, blue to the first joint
  pen.limb(skin, [[-0.3, 0.3], [-0.12, -0.12], [-0.06, -0.62]], [0.2, 0.17, 0.165], PEN);
  pen.disc(skin, -0.28, 0.34, 0.2, 0.18);
  const tip = (c: Ctx) => traceSmooth(c, [[-0.27, -0.26], [-0.24, -0.62], [-0.06, -0.8], [0.12, -0.62], [0.09, -0.3], [-0.08, -0.2]]);
  pen.form(k.main, tip, 0.024, deep(look, k.main, 0.5));
  print({ ...k, paper: k.main }, -0.07, -0.5, 0.165, 0.27, 0.05, 'loop', deep(look, k.main, 0.45));
  const line = distinct(k.main, [look.pale, look.ink], 90);
  for (const s of [-1, 1]) {
    pen.disc(line, -0.05 + s * 0.07, -0.52, 0.026, 0.034);
    pen.line(line, 0.022, [-0.09 + s * 0.09, -0.63 + (s < 0 ? 0.02 : 0)], [-0.03 + s * 0.09, -0.63 + (s < 0 ? 0 : 0.02)]);
  }
  pen.curve(line, 0.026, [[-0.13, -0.39], [-0.09, -0.36], [-0.05, -0.39], [-0.01, -0.36]]);
  pen.curve(crease, 0.026, [[-0.2, 0.02], [-0.1, 0.05], [0.02, 0.0]]);
  for (const [x, y] of [[0.26, -0.72], [0.34, -0.5]]) pen.form(near(look, 205, 0.7), (c) => {
    c.moveTo(x, y - 0.11);
    c.quadraticCurveTo(x + 0.08, y + 0.02, x, y + 0.05);
    c.quadraticCurveTo(x - 0.07, y + 0.02, x, y - 0.11);
  }, 0.02, k.ink);
  pen.limb(sleeve, [[-1.04, 0.98], [-0.72, 0.72]], [0.32, 0.3], PEN);
  pen.at(-0.68, 0.69, 1, (p) => p.box(light(look, sleeve, 0.5), -0.05, -0.33, 0.13, 0.66, 0.05, PEN), Math.atan2(-0.26, 0.32));
}

/** A print that slipped */
function smudge(k: Kit) {
  const { pen } = k;
  for (let i = 0; i < 9; i++) {
    const y = -0.42 + i * 0.105;
    const long = 0.5 + ((i * 0.37) % 0.4);
    pen.limb(withAlpha(k.main, 0.5), [[-0.3, y], [0.1, y - 0.05], [long, y - 0.02]], [0.045, 0.03, 0.006], 0);
  }
  print(k, -0.46, 0, 0.42, 0.52, 0.2);
}

/** A row of prints that somebody left on the way out */
function trail(k: Kit) {
  for (let i = 0; i < 4; i++) print(k, -0.72 + i * 0.48, (i % 2 ? 0.2 : -0.2), 0.2, 0.26, 1.3 + (i % 2) * 0.4, undefined);
}

// scheme-mode: semantic — bg is the paper, foregrounds are the inks
export const fingerprintCreatures: PatternGenerator = {
  name: 'fingerprint-creatures',
  displayName: 'Fingerprint Creatures',
  description:
    'Ink fingerprints with real ridges turn into creatures with a few pen lines: a lion, a hedgehog, a snail, a bus full of thumbs, an orchestra. Between them lie ink pads, pens, smudges and a guilty thumb. Thumbprint doodles.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const printSize = getParam(options, paramDefs, 'printSize');
    const ridges = getParam(options, paramDefs, 'ridges');
    const invention = getParam(options, paramDefs, 'invention');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1, 205);
    const scene = rolls(forkRand(rand), 6);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const line = night ? pale : ink;
    const inks = withoutColor(brights, line).filter((color) => contrastRatio(color, bg) >= 1.6);
    const colors = inks.length > 0 ? inks : [lerpColor(line, bg, 0.25), lerpColor(line, bg, 0.5)];

    // ── Sheets of paper on the table
    const sheets = tossLayout(rand, { width, height, granularity: Math.min(width, height) / unit, tiers: [{ radius: 0.42, jitter: 0.1 }], gap: -0.2 });
    for (const { x, y, r, rotation, rand: own } of sheets) {
      const [tone, kind] = rolls(own, 2);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((rotation / TAU - 0.5) * 0.7);
      const [w, h] = [r * 1.75, r * 1.3];
      ctx.fillStyle = withAlpha(ink, night ? 0.3 : 0.1);
      ctx.fillRect(-w / 2 + r * 0.02, -h / 2 + r * 0.03, w, h);
      const paper = lerpColor(bg, night ? pale : tone < 0.5 ? pale : line, night ? 0.05 + tone * 0.05 : 0.02 + tone * 0.045);
      ctx.fillStyle = paper;
      ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.strokeStyle = lerpColor(paper, line, 0.09);
      ctx.lineWidth = Math.max(0.7, unit * 0.0015);
      ctx.beginPath();
      const step = unit * 0.042;
      if (kind < 0.6) for (let i = 1; i * step < h; i++) {
        ctx.moveTo(-w / 2, -h / 2 + i * step);
        ctx.lineTo(w / 2, -h / 2 + i * step);
      }
      if (kind < 0.3) for (let i = 1; i * step < w; i++) {
        ctx.moveTo(-w / 2 + i * step, -h / 2);
        ctx.lineTo(-w / 2 + i * step, h / 2);
      }
      ctx.stroke();
      ctx.restore();
    }

    // ── Creatures and scenes
    const items = tossLayout(rand, {
      width,
      height,
      granularity: Math.min(width, height) / unit / printSize,
      gap: 0.006,
      tiers: [{ radius: 0.235, jitter: 0.06, fill: 0.68 }, { radius: 0.138, jitter: 0.12 }, { radius: 0.07, jitter: 0.2 }, { radius: 0.03, jitter: 0.25, fill: 0.7 }],
    });
    const seen = [Math.floor(scene[0] * (SCENES.length + 1)), Math.floor(scene[1] * CREATURES.length)];
    for (const { x, y, r, rotation, tier, rand: own } of items) {
      const [a, b, c, turn, joke, what, ...more] = rolls(own, 8);
      const main = pick(colors, a);
      const other = distinct(main, [pick(colors, b), pick(colors, (b + 0.37) % 1), ...colors, line], 70);
      const third = distinct(other, [pick(colors, c), pick(colors, (c + 0.41) % 1), ...colors, line], 70);
      const pen = new Pen(ctx, look, r, 0.03);
      const kit: Kit = { pen, look, ink: line, paper: bg, main, other, third, ridges, rand: forkRand(own), joke: joke < invention };
      // Neighbours in the plane rarely get the same creature
      const place = unit * printSize * (tier ? 0.28 : 0.48);
      const nth = Math.round((x - width / 2) / place) * (tier ? 5 : 2) + Math.round((y - height / 2) / place) * (tier ? 11 : 3);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      if (tier === 0) {
        ctx.rotate((turn - 0.5) * 0.22);
        ctx.scale(0.88, 0.88);
        // One place more than there are scenes, for the thumb
        const scenery = wrap(nth + seen[0], SCENES.length + 1);
        if (scenery < SCENES.length) SCENES[scenery](kit);
        else guiltyThumb(kit);
      } else if (tier === 1) {
        if (what < 0.1) {
          ctx.rotate((turn - 0.5) * 0.9);
          ctx.scale(0.92, 0.92);
          inkPad(kit, distinct(main, [other, third, line], 70));
        } else {
          ctx.rotate((turn - 0.5) * 0.35);
          if (more[0] < 0.5) ctx.scale(-1, 1);
          CREATURES[wrap(nth + seen[1], CREATURES.length)](kit);
        }
      } else if (tier === 2) {
        if (what < 0.2) {
          ctx.rotate(rotation);
          ctx.scale(1.25, 1.25);
          fineLiner(kit);
        } else if (what < 0.32) wipe(kit);
        else if (what < 0.42) {
          ctx.rotate(rotation);
          smudge(kit);
        } else if (what < 0.5) {
          ctx.rotate(rotation);
          trail(kit);
        } else if (more[1] < invention) {
          // Little faces with legs
          legs(kit, [-0.22, 0.12], 0.5, 0.92, 0.16);
          thumbFolk(kit, 0, 0, 0.55, main, Math.floor(what * 30) % 3);
          for (const s of [-1, 1]) lines(kit, [[s * 0.5, 0.1], [s * 0.82, s * (turn - 0.5) * 0.9]], 0.05);
          pick(hats, b)(kit, 0, -0.62, 0.3, (turn - 0.5) * 0.4);
        } else {
          ctx.rotate(rotation);
          print(kit, 0, 0, 0.6, 0.78);
        }
      } else if (what < 0.4) {
        ctx.rotate(rotation);
        print(kit, 0, 0, 0.62, 0.8, 0, undefined);
      } else if (what < 0.7) for (const [px, py, pr] of [[-0.3, 0.1, 0.26], [0.4, -0.3, 0.16], [0.3, 0.5, 0.11]]) pen.disc(main, px, py, pr);
      else {
        ctx.rotate(rotation);
        const wide = Math.max(0.12, 1.1 / r);
        for (const turned of [0, 1.05, 2.1]) lines(kit, [[Math.cos(turned) * 0.6, Math.sin(turned) * 0.6], [-Math.cos(turned) * 0.6, -Math.sin(turned) * 0.6]], wide);
      }
      ctx.restore();
    }
  },
};
