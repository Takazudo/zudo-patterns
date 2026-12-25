import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ninjaSize', label: 'Ninja Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'roofs', label: 'Roofs', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'smoke', label: 'Smoke', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  /** Natural skin tones fit the palette */
  warm: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = new Set(fgColors).size === 1 || strong.length === 0;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.5, 0.2, 0.68]) : strong,
    single,
    night: contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000'),
    warm,
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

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
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    traceSmooth(ctx, points, closed);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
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

// ── Tones: palette colours with a set brightness, so that roofs, sky and figures stay apart ───────

interface Tones {
  look: Look;
  ink: string;
  pale: string;
  /** Any colour with a brightness between ink (0) and pale (1) */
  toned: (color: string, level: number) => string;
  blue: string;
  green: string;
  violet: string;
  red: string;
  gold: string;
  sky: string;
  suit: string;
  /** Thin light line about every figure */
  edge: string;
  scarves: string[];
  skin: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, brights, single, night, warm, bg } = look;
  const span = Math.log(lightness(pale) / lightness(ink));
  const toned = (color: string, level: number) => {
    if (span < 0.05) return color;
    const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
    return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
  };
  const near = (hue: number) => (single ? brights[0] : nearestHue(brights, hue));
  const [blue, red, gold] = [near(215), near(8), near(44)];
  const bright = brights.filter((color) => contrastRatio(color, ink) > 2.2);
  return {
    look, ink, pale, toned, blue, red, gold,
    green: near(150),
    violet: near(290),
    sky: night ? toned(blue, 0.1) : lerpColor(bg, gold, single ? 0 : 0.1),
    suit: toned(blue, 0.02),
    edge: night ? toned(blue, 0.72) : pale,
    scarves: single ? [toned(red, 0.75)] : (bright.length > 0 ? bright : [red]).map((color) => toned(color, 0.55)),
    skin: warm ? '#f0c39d' : toned(gold, 0.86),
  };
}

/** Collects the parts of a figure, then draws one light edge about all of them. */
class Cutout {
  private parts: { color: string; trace: (ctx: Ctx) => void; width: number }[] = [];
  constructor(private readonly pen: Pen) {}
  add(color: string, trace: (ctx: Ctx) => void) {
    this.parts.push({ color, trace, width: 0 });
  }
  bone(color: string, a: Dot, ra: number, b: Dot, rb: number) {
    this.add(color, (ctx) => traceCapsule(ctx, a, ra, b, rb));
  }
  line(color: string, width: number, points: readonly Dot[]) {
    this.parts.push({ color, trace: (ctx) => traceSmooth(ctx, points, false), width });
  }
  paint(edge: string, by: number) {
    const { ctx, pixel } = this.pen;
    const rim = Math.max(by, 1.1 / pixel);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (by > 0) {
      ctx.strokeStyle = edge;
      for (const { trace, width } of this.parts) {
        ctx.lineWidth = width + rim * 2;
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    for (const { color, trace, width } of this.parts) {
      ctx.beginPath();
      trace(ctx);
      if (width > 0) {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(width, 0.7 / pixel);
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
  }
}

/** Two circles and the skin around them */
function traceCapsule(ctx: Ctx, a: Dot, ra: number, b: Dot, rb: number) {
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 0.001;
  const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const open = Math.acos(Math.max(-1, Math.min(1, (ra - rb) / far)));
  ctx.moveTo(a[0] + Math.cos(way + open) * ra, a[1] + Math.sin(way + open) * ra);
  ctx.arc(a[0], a[1], ra, way + open, way + TAU - open);
  ctx.arc(b[0], b[1], rb, way - open, way + open);
  ctx.closePath();
}

/** Joint of a two-part limb that reaches from `a` to `b`. `side` says to which side it bends. */
function joint(a: Dot, b: Dot, long: number, side: number): { joint: Dot; end: Dot } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const real = Math.hypot(dx, dy) || 0.001;
  const far = Math.min(real, long * 1.99);
  const [ux, uy] = [dx / real, dy / real];
  const out = Math.sqrt(Math.max(0, long * long - (far / 2) ** 2)) * side;
  return { joint: [a[0] + (ux * far) / 2 - uy * out, a[1] + (uy * far) / 2 + ux * out], end: [a[0] + ux * far, a[1] + uy * far] };
}

// ── Ninjas, about one unit tall. They face right, their feet stand at (0, 0). ─────────

interface Pose {
  hip: Dot;
  lean: number;
  /** Far and near hand */
  hands: readonly [Dot, Dot];
  /** Far and near foot */
  feet: readonly [Dot, Dot];
  elbows: readonly [number, number];
  knees: readonly [number, number];
  /** Head turned with the body, or kept level */
  nod?: number;
  /** Where the scarf flies: direction and strength */
  wind?: Dot;
}

const POSES = {
  run: { hip: [0, -0.37], lean: 0.62, hands: [[-0.34, -0.62], [-0.42, -0.5]], feet: [[0.27, -0.12], [-0.27, -0.02]], elbows: [-1, -1], knees: [-1, 1], nod: 0.1 },
  chase: { hip: [0, -0.37], lean: 0.5, hands: [[0.5, -0.78], [0.52, -0.6]], feet: [[-0.32, -0.16], [0.2, 0]], elbows: [1, 1], knees: [1, -1] },
  carry: { hip: [0, -0.39], lean: 0.12, hands: [[0.2, -0.93], [-0.12, -0.93]], feet: [[-0.28, -0.12], [0.22, 0]], elbows: [1, -1], knees: [1, -1] },
  leap: { hip: [0, -0.42], lean: 0.34, hands: [[0.42, -0.82], [-0.32, -0.84]], feet: [[0.38, -0.34], [-0.42, -0.24]], elbows: [1, 1], knees: [-1, 1] },
  tiptoe: { hip: [0, -0.4], lean: 0.02, hands: [[0.27, -0.78], [0.18, -0.46]], feet: [[0.2, -0.1], [-0.06, 0]], elbows: [1, 1], knees: [-1, 1], wind: [-0.7, 0.35] },
  crouch: { hip: [-0.08, -0.17], lean: 0.62, hands: [[0.36, -0.02], [0.3, -0.53]], feet: [[0.14, 0], [-0.22, 0]], elbows: [-1, 1], knees: [-1, -1], nod: -0.15 },
  throw: { hip: [-0.02, -0.35], lean: -0.18, hands: [[-0.36, -0.52], [0.36, -0.9]], feet: [[-0.24, 0], [0.24, 0]], elbows: [-1, 1], knees: [1, -1], wind: [-0.8, 0.2] },
  slide: { hip: [-0.06, -0.09], lean: -0.5, hands: [[-0.42, -0.14], [0.06, -0.72]], feet: [[0.42, -0.05], [0.34, -0.2]], elbows: [1, 1], knees: [-1, -1], nod: 0.2, wind: [-0.85, -0.5] },
  climb: { hip: [0.02, -0.42], lean: 0.04, hands: [[0.12, -1.04], [0.11, -0.84]], feet: [[0.12, -0.22], [0.11, -0.04]], elbows: [1, 1], knees: [-1, -1], wind: [-0.75, 0.4] },
  fly: { hip: [0, -0.4], lean: 0, hands: [[-0.42, -0.86], [0.42, -0.86]], feet: [[-0.24, -0.02], [0.24, -0.02]], elbows: [1, -1], knees: [-1, 1], wind: [-0.4, 0.8] },
  dangle: { hip: [0, -0.4], lean: 0.06, hands: [[0.2, -1.12], [-0.12, -1.14]], feet: [[0.07, 0], [-0.08, 0]], elbows: [1, -1], knees: [-1, 1], wind: [-0.35, -0.8] },
} satisfies Record<string, Pose>;

function drawScarf(cut: Cutout, color: string, shade: string, neck: Dot, [wx, wy]: Dot, phase: number, long: number) {
  const tail = (length: number, spin: number, wide: number, tint: string) => {
    const n = 7;
    const spine = Array.from({ length: n + 1 }, (_, i): Dot => {
      const t = i / n;
      const wave = Math.sin(t * 6.2 + phase + spin) * 0.085 * t;
      return [neck[0] + (wx * t - wy * wave * 3) * length, neck[1] + (wy * t + wave * 3 * Math.abs(wx)) * length + 0.02 * spin * t];
    });
    const side = (way: number) => spine.map(([x, y], i): Dot => {
      const w = wide * (0.55 + 0.6 * Math.min(1, (i / n) * 1.6)) * way;
      const bend = 0.8 * Math.cos((i / n) * 6.2 + phase + spin);
      return [x + w * (wy * 1 + bend * 0.25), y - w * (Math.abs(wx) + 0.25)];
    });
    cut.add(tint, (ctx) => {
      const [a, b] = [side(1), side(-1).reverse()];
      traceSmooth(ctx, [...a, ...b]);
    });
  };
  tail(long * 0.82, 1.4, 0.034, shade);
  tail(long, 0, 0.042, color);
}

function drawNinja(pen: Pen, tones: Tones, pose: Pose, scarf: string, phase: number, front?: (cut: Cutout, hands: readonly Dot[]) => void) {
  const { look, toned, suit, skin, edge, blue } = tones;
  const { pixel } = pen;
  const cut = new Cutout(pen);
  const near = toned(blue, look.night ? 0.16 : 0.12);
  const trim = toned(blue, 0.42);
  const { hip, lean } = pose;
  const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
  const at = (up: number, side: number): Dot => [hip[0] + up * sin + side * cos, hip[1] - up * cos + side * sin];
  const neck = at(0.27, 0);
  drawScarf(cut, scarf, lerpColor(scarf, look.ink, 0.28), at(0.285, -0.06), pose.wind ?? [-0.95, -0.12], phase, 0.62);
  // Sword across the back
  cut.line(trim, 0.05, [at(-0.03, -0.2), at(0.3, 0.05)]);
  cut.line(scarf, 0.045, [at(0.33, 0.07), at(0.42, 0.14)]);
  const limb = (from: Dot, to: Dot, long: number, side: number, wide: readonly [number, number, number], color: string, foot: boolean) => {
    const { joint: bend, end } = joint(from, to, long, side);
    cut.bone(color, from, wide[0], bend, wide[1]);
    cut.bone(color, bend, wide[1], end, wide[2]);
    if (foot) {
      const way = Math.atan2(end[1] - bend[1], end[0] - bend[0]) - Math.PI / 2;
      const step = pose === POSES.dangle ? 0 : Math.max(-0.9, Math.min(0.9, way * 0.8));
      cut.bone(color, [end[0], end[1] - 0.02], 0.04, [end[0] + Math.cos(step) * 0.08, end[1] - 0.012 + Math.sin(step) * 0.08], 0.03);
      if (pixel > 45) for (const t of [0.42, 0.62, 0.82]) {
        const [x, y] = between(bend, end, t);
        const [nx, ny] = [-(end[1] - bend[1]) / long, (end[0] - bend[0]) / long];
        cut.line(trim, 0.013, [[x - nx * 0.046, y - ny * 0.046], [x + nx * 0.046, y + ny * 0.046]]);
      }
    } else cut.add(skin, (ctx) => ctx.arc(end[0], end[1], 0.041, 0, TAU));
    return end;
  };
  const far = limb(at(0.22, 0.02), pose.hands[0], 0.17, pose.elbows[0], [0.052, 0.045, 0.038], suit, false);
  limb(at(0, 0.03), pose.feet[0], 0.205, pose.knees[0], [0.082, 0.062, 0.045], suit, true);
  limb(at(0, -0.03), pose.feet[1], 0.205, pose.knees[1], [0.085, 0.064, 0.047], near, true);
  // Body with crossed jacket and belt
  cut.add(near, (ctx) => {
    ctx.moveTo(...at(0.29, -0.06));
    ctx.quadraticCurveTo(...at(0.26, -0.135), ...at(0.12, -0.115));
    ctx.quadraticCurveTo(...at(0.02, -0.105), ...at(-0.06, -0.115));
    ctx.quadraticCurveTo(...at(-0.1, 0), ...at(-0.06, 0.115));
    ctx.quadraticCurveTo(...at(0.02, 0.105), ...at(0.12, 0.115));
    ctx.quadraticCurveTo(...at(0.26, 0.13), ...at(0.29, 0.06));
    ctx.closePath();
  });
  cut.line(trim, 0.017, [at(0.27, -0.01), at(0.14, 0.06), at(0.03, 0.1)]);
  cut.line(scarf, 0.05, [at(0.015, -0.085), at(0.0, 0), at(0.015, 0.085)]);
  const close = limb(at(0.22, -0.02), pose.hands[1], 0.17, pose.elbows[1], [0.055, 0.047, 0.039], near, false);
  front?.(cut, [far, close]);
  // Scarf about the neck, hood and eyes
  cut.line(scarf, 0.085, [at(0.29, -0.075), at(0.275, 0.0), at(0.295, 0.08)]);
  const nod = (pose.nod ?? 0) + lean * 0.35;
  const [hx, hy] = [neck[0] + Math.sin(lean * 0.8) * 0.155, neck[1] - Math.cos(lean * 0.8) * 0.155];
  const [c, s] = [Math.cos(nod), Math.sin(nod)];
  const on = (x: number, y: number): Dot => [hx + x * c - y * s, hy + x * s + y * c];
  cut.add(suit, (ctx) => {
    ctx.moveTo(...on(-0.12, -0.07));
    ctx.quadraticCurveTo(...on(-0.24, -0.16), ...on(-0.25, -0.05));
    ctx.quadraticCurveTo(...on(-0.2, -0.05), ...on(-0.12, -0.02));
    ctx.closePath();
  });
  cut.add(suit, (ctx) => ctx.ellipse(hx, hy, 0.148, 0.138, nod, 0, TAU));
  cut.add(skin, (ctx) => {
    ctx.moveTo(...on(-0.055, -0.045));
    ctx.quadraticCurveTo(...on(0.06, -0.075), ...on(0.138, -0.042));
    ctx.quadraticCurveTo(...on(0.16, 0.005), ...on(0.134, 0.043));
    ctx.quadraticCurveTo(...on(0.05, 0.06), ...on(-0.055, 0.04));
    ctx.quadraticCurveTo(...on(-0.085, 0), ...on(-0.055, -0.045));
  });
  const eye = contrastingColor(skin, [look.ink, look.pale], 2);
  for (const x of [0.012, 0.096]) {
    cut.add(eye, (ctx) => ctx.ellipse(...on(x + 0.004, 0.002), 0.017, 0.026, nod, 0, TAU));
    if (pixel > 60) cut.line(eye, 0.012, [on(x - 0.024, -0.036 - (x < 0.05 ? 0.004 : -0.004)), on(x + 0.026, -0.036 + (x < 0.05 ? 0.008 : -0.008))]);
    if (pixel > 110) cut.add(look.pale === eye ? look.ink : look.pale, (ctx) => ctx.arc(...on(x + 0.01, -0.008), 0.006, 0, TAU));
  }
  cut.paint(edge, 0.017);
}

/** Dumplings on a stick or on a plate */
function drawDumplings(pen: Pen, tones: Tones, x: number, y: number) {
  const { toned, gold, red, pale, look } = tones;
  pen.at(x, y, 1, (tray) => {
    const bun = (bx: number, by: number, r: number) => {
      tray.form(pale, (ctx) => {
        ctx.moveTo(bx - r, by + r * 0.55);
        ctx.bezierCurveTo(bx - r * 1.15, by - r * 0.7, bx - r * 0.3, by - r * 0.8, bx, by - r * 1.15);
        ctx.bezierCurveTo(bx + r * 0.3, by - r * 0.8, bx + r * 1.15, by - r * 0.7, bx + r, by + r * 0.55);
        ctx.closePath();
      }, 0.022, deep(look, pale, 0.6));
      for (const side of [-0.35, 0, 0.35]) tray.line(deep(look, pale, 0.4), 0.012, [bx + side * r * 0.4, by - r * 0.85], [bx + side * r, by - r * 0.25]);
    };
    for (const [bx, by] of [[-0.17, -0.08], [0, -0.08], [0.17, -0.08], [-0.085, -0.2], [0.085, -0.2], [0, -0.32]]) bun(bx, by, 0.09);
    tray.box(toned(gold, 0.62), -0.31, -0.04, 0.62, 0.075, 0.03, 0.022);
    tray.line(toned(red, 0.45), 0.018, [-0.28, -0.002], [0.28, -0.002]);
    for (const side of [-0.1, 0.12]) tray.curve(withAlpha(pale, 0.85), 0.024, [[side, -0.46], [side + 0.04, -0.52], [side - 0.03, -0.59], [side + 0.02, -0.66]]);
  }, -0.06);
}

/** A cloth printed like the roof, held up by hidden hands */
function drawCloth(pen: Pen, tones: Tones, roof: string, phase: number) {
  const { toned, look, skin, suit, edge, pale } = tones;
  const cloth = toned(roof, look.night ? 0.5 : 0.56);
  const cut = new Cutout(pen);
  cut.bone(suit, [-0.12, -0.05], 0.045, [-0.02, -0.02], 0.035);
  cut.bone(suit, [0.14, -0.05], 0.045, [0.24, -0.02], 0.035);
  cut.add(suit, (ctx) => ctx.ellipse(0.02, -0.8, 0.148, 0.138, 0, 0, TAU));
  cut.add(skin, (ctx) => ctx.roundRect(-0.1, -0.85, 0.24, 0.1, 0.05));
  for (const x of [-0.025, 0.065]) cut.add(look.ink, (ctx) => ctx.ellipse(x, -0.8, 0.017, 0.025, 0, 0, TAU));
  cut.paint(edge, 0.017);
  const wave = (x: number) => Math.sin(x * 9 + phase) * 0.02;
  const sheet = (ctx: Ctx) => {
    ctx.moveTo(-0.44, -0.75);
    ctx.quadraticCurveTo(0, -0.7, 0.44, -0.75);
    ctx.lineTo(0.42, -0.1);
    for (let i = 0; i <= 10; i++) ctx.lineTo(0.42 - i * 0.084, -0.09 + wave(0.42 - i * 0.084));
    ctx.closePath();
  };
  pen.form(cloth, sheet, 0.034, edge);
  pen.clip(sheet, () => {
    const { ctx } = pen;
    ctx.strokeStyle = toned(roof, 0.28);
    ctx.lineWidth = Math.max(0.016, 0.7 / pen.pixel);
    ctx.beginPath();
    for (let row = 0; row < 6; row++) {
      for (let i = -5; i < 6; i++) {
        const [x, y] = [i * 0.1 + (row % 2) * 0.05, -0.7 + row * 0.115];
        ctx.moveTo(x - 0.05, y);
        ctx.quadraticCurveTo(x - 0.045, y + 0.075, x, y + 0.08);
        ctx.quadraticCurveTo(x + 0.045, y + 0.075, x + 0.05, y);
      }
    }
    ctx.stroke();
    ctx.fillStyle = withAlpha(pale, 0.22);
    for (const x of [-0.3, 0.02, 0.27]) ctx.fillRect(x, -0.8, 0.05, 0.8);
  });
  for (const x of [-0.41, 0.41]) pen.ball(skin, x, -0.74, 0.04, 0.045, 0, 0.018);
}

function drawCat(pen: Pen, coat: string, eyes: string, kind: number, edge: string) {
  const cut = new Cutout(pen);
  const dark = contrastingColor(coat, [pen.look.ink, pen.look.pale], 2.4);
  const head = (x: number, y: number) => {
    cut.add(coat, (ctx) => {
      ctx.moveTo(x - 0.2, y + 0.02);
      ctx.lineTo(x - 0.19, y - 0.27);
      ctx.lineTo(x - 0.07, y - 0.16);
      ctx.lineTo(x + 0.07, y - 0.16);
      ctx.lineTo(x + 0.19, y - 0.27);
      ctx.lineTo(x + 0.2, y + 0.02);
      ctx.bezierCurveTo(x + 0.17, y + 0.17, x - 0.17, y + 0.17, x - 0.2, y + 0.02);
    });
    for (const side of [-1, 1]) cut.add(eyes, (ctx) => ctx.ellipse(x + side * 0.085, y - 0.01, 0.045, 0.052, 0, 0, TAU));
    for (const side of [-1, 1]) cut.add(dark, (ctx) => ctx.ellipse(x + side * 0.08, y - 0.01, 0.016, 0.042, 0, 0, TAU));
    cut.line(dark, 0.016, [[x - 0.03, y + 0.07], [x, y + 0.085], [x + 0.03, y + 0.07]]);
  };
  if (kind === 0) {
    // Sits and watches
    cut.line(coat, 0.085, [[-0.16, -0.06], [-0.42, -0.08], [-0.46, -0.3], [-0.34, -0.42]]);
    cut.add(coat, (ctx) => {
      ctx.moveTo(-0.1, -0.52);
      ctx.bezierCurveTo(-0.34, -0.3, -0.3, 0, -0.18, 0);
      ctx.lineTo(0.2, 0);
      ctx.bezierCurveTo(0.24, -0.1, 0.16, -0.4, 0.12, -0.52);
    });
    head(0.02, -0.62);
  } else if (kind === 1) {
    // Runs with a fish
    for (const [a, b] of [[[-0.3, -0.3], [-0.52, -0.05]], [[-0.24, -0.3], [-0.4, 0]], [[0.24, -0.3], [0.5, -0.12]], [[0.2, -0.3], [0.4, -0.02]]] as Dot[][]) cut.bone(coat, a, 0.07, b, 0.04);
    cut.line(coat, 0.08, [[-0.36, -0.36], [-0.58, -0.5], [-0.62, -0.72], [-0.52, -0.8]]);
    cut.bone(coat, [-0.24, -0.36], 0.15, [0.22, -0.38], 0.14);
    head(0.4, -0.5);
    cut.add(contrastingColor(coat, [pen.look.pale, pen.look.ink], 1.6), (ctx) => {
      ctx.ellipse(0.46, -0.36, 0.17, 0.07, 0.1, 0, TAU);
      ctx.moveTo(0.3, -0.38);
      ctx.lineTo(0.16, -0.48);
      ctx.lineTo(0.17, -0.28);
      ctx.closePath();
    });
  } else {
    // Arches its back
    for (const x of [-0.32, -0.22, 0.2, 0.3]) cut.bone(coat, [x, -0.36], 0.065, [x, -0.03], 0.045);
    cut.line(coat, 0.09, [[-0.34, -0.42], [-0.46, -0.62], [-0.4, -0.84], [-0.5, -0.96]]);
    cut.add(coat, (ctx) => {
      ctx.moveTo(-0.4, -0.3);
      ctx.bezierCurveTo(-0.4, -0.82, 0.34, -0.86, 0.38, -0.34);
      ctx.quadraticCurveTo(0, -0.42, -0.4, -0.3);
    });
    head(0.42, -0.5);
  }
  cut.paint(edge, 0.028);
}

function drawLantern(pen: Pen, paper: string, wood: string, rib: string) {
  pen.line(wood, 0.05, [0, -0.2], [0, 0]);
  pen.disc(withAlpha(paper, 0.25), 0, 0.55, 0.85);
  pen.box(wood, -0.2, -0.02, 0.4, 0.13, 0.03, 0);
  pen.ball(paper, 0, 0.54, 0.42, 0.46, 0, 0);
  if (pen.pixel > 22) for (const y of [0.3, 0.46, 0.62, 0.78]) {
    const w = 0.42 * Math.sqrt(Math.max(0, 1 - ((y - 0.54) / 0.46) ** 2));
    pen.curve(rib, 0.03, [[-w, y - 0.02], [0, y + 0.03], [w, y - 0.02]]);
  }
  pen.box(wood, -0.2, 0.95, 0.4, 0.12, 0.03, 0);
  pen.line(wood, 0.05, [0, 1.07], [0, 1.28]);
}

function drawSmoke(pen: Pen, tones: Tones, tint: string, phase: number, bomb: boolean) {
  const { toned, look } = tones;
  const cut = new Cutout(pen);
  const [body, shade] = [toned(tint, 0.9), toned(tint, 0.68)];
  const lumps = Array.from({ length: 9 }, (_, i) => {
    const a = (i / 9) * TAU + phase;
    return [Math.cos(a) * 0.33, -0.36 + Math.sin(a) * 0.23, 0.17 + 0.055 * Math.sin(i * 2.4 + phase * 3)] as const;
  });
  for (const [x, y, r] of lumps) cut.add(shade, (ctx) => ctx.arc(x, y, r, 0, TAU));
  cut.paint(toned(tint, look.night ? 0.2 : 0.3), 0.022);
  for (const [x, y, r] of lumps) pen.disc(body, x * 0.92 - 0.012, y - 0.035, r * 0.84);
  pen.disc(body, 0, -0.38, 0.3, 0.2);
  const curl = toned(tint, 0.5);
  for (const [x, y, r, a] of [[-0.22, -0.4, 0.1, 0.4], [0.18, -0.46, 0.12, 2.2], [0.08, -0.22, 0.075, 4]]) pen.curve(curl, 0.024, Array.from({ length: 9 }, (_, i): Dot => [x + Math.cos(a + i * 0.62) * r * (1 - i / 11), y + Math.sin(a + i * 0.62) * r * (1 - i / 11)]));
  if (bomb) {
    // The ninja has gone; a log with the scarf lies in their place
    const [bark, cut2] = [toned(tones.gold, 0.4), toned(tones.gold, 0.76)];
    pen.at(0.0, -0.24, 1, (log) => {
      log.poly(bark, [[-0.04, -0.1], [-0.1, -0.27], [-0.02, -0.3], [0.07, -0.1]]);
      log.box(bark, -0.33, -0.13, 0.62, 0.26, 0.05);
      for (const [x, y, w] of [[-0.24, -0.06, 0.16], [-0.02, 0.05, 0.18], [-0.26, 0.07, 0.1], [0.06, -0.05, 0.1]]) log.line(toned(tones.gold, 0.24), 0.018, [x, y], [x + w, y]);
      log.ball(cut2, 0.29, 0, 0.085, 0.13);
      log.form(cut2, (ctx) => ctx.ellipse(0.29, 0, 0.045, 0.07, 0, 0, TAU), 0.014, bark);
      log.poly(tones.scarves[0], [[-0.2, -0.14], [-0.08, -0.14], [-0.09, 0.14], [-0.02, 0.27], [-0.12, 0.25], [-0.19, 0.14]]);
      log.at(-0.06, -0.29, 1, (leaf) => {
        leaf.form(toned(tones.green, 0.55), (ctx) => {
          ctx.moveTo(-0.02, 0);
          ctx.quadraticCurveTo(0.02, -0.17, 0.2, -0.13);
          ctx.quadraticCurveTo(0.17, 0.04, -0.02, 0);
        }, 0.016);
      });
    }, -0.14);
  }
}


// ── Roofs ─────────

interface Roof {
  x: number;
  y: number;
  wide: number;
  tall: number;
  scale: number;
  /** -1 or 1: the gable shows at that end; 0: hipped at both ends */
  side: number;
  tilt: number;
  color: string;
  lit: number;
  kind: number;
}

/** Points on a roof: `u` runs along it, `v` from the ridge down to the eaves */
function surfaceOf({ x, y, wide, tall, side, tilt }: Roof) {
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  return (u: number, v: number, up = 0): Dot => {
    const e = 2 * u - 1;
    const spread = side === 0 ? e * v * tall * 0.42 : -side * v * tall * 0.3;
    const corner = Math.abs(e) ** 5;
    const px = e * wide * 0.5 + spread;
    const py = tall * (0.68 * v + 0.32 * v * v) - corner * tall * (0.09 + 0.13 * v) - up;
    return [x + px * cos - py * sin, y + px * sin + py * cos];
  };
}

function drawRoof(ctx: Ctx, tones: Tones, roof: Roof, unit: number, far: number) {
  const { toned, look, ink, gold, red } = tones;
  const { wide, tall, scale, side, color, lit, kind } = roof;
  const on = surfaceOf(roof);
  const pixel = scale * unit;
  const fade = (level: number) => lerpColor(toned(color, level), tones.sky, far * 0.5);
  const dusk = look.night ? 0 : 0.05;
  const [pan, rib, shine, line] = [fade(0.3 + dusk), fade(0.44 + dusk), fade(0.62 + dusk), fade(0.16)];
  const plaster = lerpColor(lerpColor(toned(gold, look.night ? 0.36 : 0.78), look.night ? ink : look.pale, 0.35), tones.sky, far * 0.4);
  const beam = lerpColor(toned(red, 0.17), tones.sky, far * 0.4);
  const lamp = toned(gold, 0.9);
  const pen = new Pen(ctx, look, unit);
  const polygon = (fill: string, points: readonly Dot[]) => pen.facet(fill, ...points);
  const row = (v: number, from = 0, to = 1, up = 0, n = 14): Dot[] => Array.from({ length: n + 1 }, (_, i) => on(mix(from, to, i / n), v, up));

  // Walls with paper windows, half hidden by the houses in front
  const [el, er] = [on(0.05, 0.93), on(0.95, 0.93)];
  const drop = tall * 5;
  polygon(plaster, [el, er, [er[0], er[1] + drop], [el[0], el[1] + drop]]);
  polygon(withAlpha(ink, 0.35), [el, er, [er[0], er[1] + tall * 0.17], [el[0], el[1] + tall * 0.17]]);
  const posts = Math.max(3, Math.round(wide / (tall * 0.62)));
  for (let i = 0; i <= posts; i++) {
    const [a, b] = [between(el, er, i / posts), between(el, er, Math.min(1, (i + 1) / posts))];
    pen.line(beam, tall * 0.05, a, [a[0], a[1] + drop]);
    if (i === posts || pixel < 60) continue;
    const open = mod(Math.floor(lit * 97) + i * 3, 5) < 2;
    const [x, w, y, h] = [a[0] + tall * 0.08, b[0] - a[0] - tall * 0.16, a[1] + tall * 0.24, tall * 0.5];
    pen.flat(open ? lamp : lerpColor(plaster, ink, 0.25), x, y, w, h);
    pen.line(beam, tall * 0.026, [x, y + h / 2], [x + w, y + h / 2]);
    for (const t of [0.33, 0.67]) pen.line(beam, tall * 0.02, [x + w * t, y], [x + w * t, y + h]);
    pen.line(beam, tall * 0.045, [x - tall * 0.05, y + h], [x + w + tall * 0.05, y + h]);
  }

  if (side !== 0) {
    // Gable end
    const end = side > 0 ? 1 : 0;
    const [r, e] = [on(end, 0.02), on(end, 1)];
    const back: Dot = [r[0] + side * tall * 0.62, r[1] + tall * 0.56];
    const foot = tall * 5;
    polygon(lerpColor(plaster, ink, 0.22), [r, e, [e[0], e[1] + foot], [back[0], back[1] + foot], back]);
    const middle: Dot = [mix(e[0], back[0], 0.42), mix(e[1], back[1], 0.42)];
    pen.line(beam, tall * 0.045, r, middle);
    pen.line(beam, tall * 0.05, [mix(r[0], e[0], 0.62), mix(r[1], e[1], 0.62)], [mix(r[0], back[0], 0.62), mix(r[1], back[1], 0.62)]);
    pen.disc(lit < 0.5 ? lamp : beam, mix(r[0], middle[0], 0.42), mix(r[1], middle[1], 0.42), tall * 0.07);
    pen.curve(line, tall * 0.15, [r, [mix(r[0], back[0], 0.5) - side * tall * 0.03, mix(r[1], back[1], 0.5) + tall * 0.05], back]);
    pen.curve(rib, tall * 0.1, [r, [mix(r[0], back[0], 0.5) - side * tall * 0.03, mix(r[1], back[1], 0.5) + tall * 0.05], back]);
  }

  // Tiles: pans, courses, round ribs and their caps at the eaves
  const face: Dot[] = [...row(0), ...Array.from({ length: 6 }, (_, i) => on(1, (i + 1) / 6)), ...row(1).reverse(), ...Array.from({ length: 6 }, (_, i) => on(0, 1 - (i + 1) / 6))];
  pen.poly(pan, face, tall * 0.05);
  const columns = Math.max(5, Math.round(wide / (scale * 0.05)));
  if (pixel > 70) {
    ctx.strokeStyle = line;
    ctx.lineWidth = Math.max(tall * 0.022, 0.7 / unit);
    ctx.beginPath();
    for (let k = 1; k < 7; k++) row(k / 7, 0, 1).forEach((dot, i) => (i ? ctx.lineTo(...dot) : ctx.moveTo(...dot)));
    ctx.stroke();
  }
  const ribs = (color2: string, width: number, shift: number) => {
    ctx.strokeStyle = color2;
    ctx.lineCap = 'butt';
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let i = 0; i <= columns; i++) {
      for (let k = 0; k <= 5; k++) {
        const [x, y] = on(i / columns, k / 5);
        if (k) ctx.lineTo(x + shift, y);
        else ctx.moveTo(x + shift, y);
      }
    }
    ctx.stroke();
  };
  const pitch = wide / columns;
  ribs(line, pitch * 0.66, pitch * 0.07);
  ribs(rib, pitch * 0.5, 0);
  if (pixel > 90) ribs(shine, pitch * 0.12, -pitch * 0.12);
  pen.line(line, tall * 0.1, ...row(1, 0, 1, -tall * 0.02));
  for (let i = 0; i <= columns; i++) {
    const [x, y] = on(i / columns, 1);
    pen.disc(line, x, y, pitch * 0.42);
    pen.disc(shine, x, y, pitch * 0.32);
    if (pixel > 90) pen.disc(pan, x, y, pitch * 0.14);
  }

  // Ridge and its ends
  pen.poly(rib, [...row(0, 0, 1, tall * 0.17), ...row(0, 0, 1, -tall * 0.05).reverse()], tall * 0.05);
  pen.line(line, tall * 0.025, ...row(0, 0.01, 0.99, tall * 0.05));
  pen.line(shine, tall * 0.045, ...row(0, 0.01, 0.99, tall * 0.155));
  for (const u of [0, 1]) {
    const [x, y] = on(u, 0, tall * 0.02);
    const way = u ? 1 : -1;
    pen.at(x, y, tall * 0.5, (end) => {
      if (kind < 0.45) {
        // Fish that stands on its head
        end.form(shine, (c) => {
          c.moveTo(-0.3, 0.12);
          c.bezierCurveTo(-0.34, -0.3, 0.16, -0.36, 0.0, -0.72);
          c.quadraticCurveTo(-0.24, -0.82, -0.2, -1.08);
          c.quadraticCurveTo(0.02, -1.0, 0.1, -0.88);
          c.quadraticCurveTo(0.2, -1.06, 0.44, -1.02);
          c.quadraticCurveTo(0.44, -0.78, 0.24, -0.68);
          c.bezierCurveTo(0.46, -0.3, 0.32, 0.1, 0.24, 0.12);
        }, 0.09, line);
        end.disc(line, -0.12, -0.06, 0.05);
        for (const h of [-0.2, -0.38, -0.54]) end.curve(line, 0.045, [[0.02, h + 0.05], [0.13, h], [0.27, h + 0.04]]);
      } else {
        // Curled end tile
        end.form(shine, (c) => {
          c.moveTo(-0.28, 0.14);
          c.bezierCurveTo(-0.3, -0.34, -0.1, -0.56, 0.2, -0.64);
          c.bezierCurveTo(0.46, -0.66, 0.5, -0.36, 0.3, -0.32);
          c.bezierCurveTo(0.44, -0.12, 0.34, 0.08, 0.26, 0.14);
        }, 0.09, line);
        end.disc(line, 0.03, -0.13, 0.12);
        end.disc(shine, 0.03, -0.13, 0.055);
      }
    }, 0, way < 0);
  }
}

// scheme-mode: background colour is the sky, roofs and figures are mixed from the palette to set tones
export const ninjaRooftopChase: PatternGenerator = {
  name: 'ninja-rooftop-chase',
  displayName: 'Ninja Rooftop Chase',
  description:
    'Ninjas chase each other over the tiled roofs of an old town under a big moon: running, leaping, sliding, climbing ropes, flying a kite and hiding under a cloth, with smoke, lanterns and cats, all after the one who took the dumplings. Manga, Edo night, comic.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ninjaSize = getParam(options, paramDefs, 'ninjaSize');
    const roofs = getParam(options, paramDefs, 'roofs');
    const smoke = getParam(options, paramDefs, 'smoke');
    const granularity = getParam(options, paramDefs, 'granularity');
    const oversample = getOversampleScale(options);

    const look = lookOf(bg, fgColors);
    const tones = tonesOf(look);
    const { ink, pale, night } = look;
    const { toned, gold, red, blue, green, violet, sky, scarves } = tones;
    const place = forkPlaces(rand);
    const [moonRoll, wayRoll, shift, actRoll, scarfRoll, cloudRoll, kiteRoll] = rolls(place(0), 7);

    const frame = enterVisibleFrame(ctx, options);
    const short = Math.min(frame.width, frame.height);
    const unit = short / granularity;
    const [wide, high] = [frame.width / unit, frame.height / unit];
    const [sideX, sideY] = [((oversample - 1) * wide) / 2, ((oversample - 1) * high) / 2];
    const way = wayRoll < 0.5 ? 1 : -1;
    ctx.scale(unit, unit);
    // The chase always runs to the right of this plane
    if (way < 0) {
      ctx.translate(wide, 0);
      ctx.scale(-1, 1);
    }
    const pen = new Pen(ctx, look, unit);

    // ── Sky
    ctx.fillStyle = sky;
    ctx.fillRect(-sideX, -sideY, wide + sideX * 2, high + sideY * 2);
    const horizon = high * 0.4;
    const glow = night ? toned(violet, 0.26) : lerpColor(sky, red, 0.22);
    for (const [y, alpha] of [[0.5, 0.4], [0.7, 0.45], [0.88, 0.5]]) {
      ctx.fillStyle = withAlpha(glow, alpha);
      ctx.fillRect(-sideX, horizon * y, wide + sideX * 2, high);
    }
    const moonR = granularity * 0.27;
    const moon: Dot = [wide * (0.3 + moonRoll * 0.4), Math.max(moonR * 0.92, horizon * 0.76)];
    const moonColor = night ? toned(gold, 0.88) : toned(gold, 0.74);
    const gap = Math.sqrt((wide * horizon) / 46);
    for (let j = Math.floor(-sideY / gap); j * gap < horizon; j++) {
      for (let i = Math.floor(-sideX / gap); i * gap < wide + sideX; i++) {
        const [a, b, c] = rolls(place(1, i, j), 3);
        const [x, y] = [(i + a) * gap, (j + b) * gap];
        if (Math.hypot(x - moon[0], y - moon[1]) < moonR * 1.15) continue;
        const r = (0.004 + c * 0.01) * Math.sqrt(granularity);
        pen.form(night ? toned(gold, 0.85) : toned(gold, 0.5), (g) => {
          for (let k = 0; k < 8; k++) g.lineTo(x + Math.sin((k * TAU) / 8) * r * (k % 2 ? 0.35 : 1), y - Math.cos((k * TAU) / 8) * r * (k % 2 ? 0.35 : 1));
          g.closePath();
        }, 0);
      }
    }
    pen.disc(withAlpha(moonColor, 0.25), ...moon, moonR * 1.14);
    pen.disc(moonColor, ...moon, moonR);
    for (const [x, y, r] of [[-0.4, -0.34, 0.18], [0.3, -0.48, 0.11], [0.46, 0.04, 0.2], [-0.16, 0.12, 0.12], [-0.62, 0.2, 0.08]]) pen.disc(lerpColor(moonColor, night ? ink : toned(red, 0.5), 0.13), moon[0] + x * moonR, moon[1] + y * moonR, r * moonR);
    const cloud = night ? toned(blue, 0.24) : lerpColor(pale, blue, look.single ? 0.14 : 0.2);
    for (let i = 0; i < 5; i++) {
      const [a, b, c, d] = rolls(place(2, i), 4);
      const bar = granularity * 0.034;
      const x = mix(-0.05, 0.95, mod(cloudRoll + i * 0.38, 1)) * wide + (a - 0.5) * 0.2;
      const y = horizon * (0.14 + i * 0.17) + b * 0.03;
      const long = granularity * (0.24 + c * 0.3);
      pen.flat(cloud, x - long / 2, y, long, bar, bar / 2);
      pen.flat(cloud, x - long * (0.1 + d * 0.3), y + bar * 0.98, long * 0.62, bar, bar / 2);
      pen.flat(cloud, x - long * 0.1, y - bar * 0.98, long * 0.42, bar, bar / 2);
    }

    const figure = (x: number, y: number, s: number, draw: (inner: Pen) => void, turn = 0, mirror = false, flip = false) => {
      ctx.save();
      ctx.translate(x, y);
      if (turn) ctx.rotate(turn);
      ctx.scale(mirror ? -s : s, flip ? -s : s);
      draw(new Pen(ctx, look, s * unit, 0.022));
      ctx.restore();
    };
    const roofColors = [blue, green, violet, blue, red];
    const scarfOf = (i: number) => scarves[mod(Math.floor(scarfRoll * 9) + i, scarves.length)];

    // ── Far town
    const town = (level: number, y0: number, pitch: number, seed: number) => {
      const color = lerpColor(toned(blue, night ? 0.2 : 0.5), sky, level);
      for (let i = Math.floor(-sideX / pitch) - 1; (i - 1) * pitch < wide + sideX; i++) {
        const [a, b, c, d] = rolls(place(3, seed, i), 4);
        const [x, y, w] = [(i + shift) * pitch, y0 - a * pitch * 0.35, pitch * (0.5 + b * 0.16)];
        const house = (hx: number, hy: number, hw: number, hh: number) => {
          pen.facet(color, [hx - hw * 0.62, hy + hh], [hx - hw * 0.72, hy + hh * 0.9], [hx - hw * 0.36, hy], [hx + hw * 0.36, hy], [hx + hw * 0.72, hy + hh * 0.9], [hx + hw * 0.62, hy + hh]);
          pen.flat(color, hx - hw * 0.44, hy + hh * 0.9, hw * 0.88, 0.5);
        };
        house(x, y, w, pitch * 0.28);
        if (seed === 1 && c < 0.3 && Math.abs(x - moon[0]) > moonR * 0.8) {
          // Pagoda
          for (let k = 0; k < 4; k++) house(x, y - pitch * (0.24 + k * 0.2), w * (0.78 - k * 0.12), pitch * 0.13);
          pen.line(color, pitch * 0.03, [x, y - pitch * 0.8], [x, y - pitch * 1.12]);
        }
        for (const k of [-0.22, 0.02, 0.26]) if (mod(d * 7 + k * 9, 1) < 0.6) pen.flat(toned(gold, night ? 0.75 : 0.93), x + w * k, y + pitch * 0.34, w * 0.12, pitch * 0.09);
      }
    };
    town(0.5, horizon * 0.98, 0.23, 0);
    town(0.15, horizon * 1.1, 0.29, 1);

    // ── One of them rides a kite in front of the moon
    if (kiteRoll < 0.8) {
      const s = 0.25 * ninjaSize * Math.min(1.5, granularity ** 0.5);
      const [x, yk] = [moon[0] + moonR * (0.1 + kiteRoll * 0.3), moon[1] - moonR * 0.1];
      pen.curve(ink, 0.004, [[x - s * 0.1, yk], [x - s * 1.2, yk + s * 1.3], [x - s * 3, horizon * 1.25]]);
      figure(x, yk, s, (inner) => {
        const [cloth, stripe] = [toned(red, 0.45), toned(look.single ? red : pale, 0.92)];
        for (const side of [-1, 1]) inner.curve(cloth, 0.05, [[side * 0.36, 0.42], [side * 0.46, 0.66], [side * 0.34, 0.86], [side * 0.46, 1.08]]);
        inner.box(stripe, -0.56, -0.62, 1.12, 1.06, 0.03, 0.04);
        inner.clip((c) => c.rect(-0.55, -0.61, 1.1, 1.04), () => {
          for (let k = 0; k < 25; k += 2) inner.flat(cloth, -0.56 + (k % 5) * 0.224, -0.62 + Math.floor(k / 5) * 0.212, 0.224, 0.212);
        });
        inner.at(0, 0.45, 0.92, (rider) => drawNinja(rider, tones, POSES.fly, scarfOf(4), kiteRoll * 9));
      }, -0.18);
    }
    // ── Rows of roofs with everything that happens on them
    const ACTS = ['carry', 'chase', 'cat', 'run', 'cloth', 'leap', 'throw', 'tiptoe', 'cat', 'climb', 'crouch', 'log', 'slide', 'run', 'dangle'] as const;
    let y = horizon * 1.16 + 0.05;
    let act = Math.floor(actRoll * 3);
    const step = 0.222 / roofs;
    for (let row = 0; y - 0.3 < high + sideY; row++) {
      const scale = [0.72, 0.88, 1][Math.min(row, 2)];
      const far = [0.32, 0.12, 0][Math.min(row, 2)];
      const pitch = 0.84 * scale;
      const count = Math.ceil((wide + sideX * 2) / pitch) + 3;
      const first = Math.floor(-sideX / pitch) - 1;
      const line: Roof[] = [];
      for (let i = first; i < first + count; i++) {
        const [a, b, c, d, e, f, g] = rolls(place(4, row, i), 7);
        line.push({
          x: (i + 0.5 + mod(shift + row * 0.43, 1)) * pitch + (a - 0.5) * 0.06,
          y: y + (b - 0.5) * 0.11 * scale,
          wide: pitch * (0.6 + c * 0.14),
          tall: 0.185 * scale,
          scale,
          side: [-1, 0, 1][Math.floor(d * 3)],
          tilt: (e - 0.5) * 0.1,
          color: roofColors[mod(i * 2 + row, roofColors.length)],
          lit: f,
          kind: g,
        });
      }
      const seen = (x: number, y0: number, r: number) => x > -sideX - r && x < wide + sideX + r && y0 < high + sideY + r;
      for (const roof of line) if (seen(roof.x, roof.y, 0.6)) drawRoof(ctx, tones, roof, unit, far);

      const tall = 0.215 * scale * ninjaSize;
      line.forEach((roof, n) => {
        const i = first + n;
        const next = line[n + 1];
        const roll = rolls(place(5, row, i), 8);
        const on = surfaceOf(roof);
        if (!seen(roof.x, roof.y, 0.7)) return;

        // Lanterns between the eaves
        if (next && roll[0] < 0.42) {
          const [p, q] = [on(0.97, 0.98), surfaceOf(next)(0.03, 0.98)];
          const sag = 0.05 * scale;
          const at = (t: number): Dot => [mix(p[0], q[0], t), mix(p[1], q[1], t) + Math.sin(t * Math.PI) * sag];
          pen.curve(ink, 0.005, [p, at(0.33), at(0.67), q]);
          for (const t of [0.2, 0.5, 0.8]) figure(...at(t), 0.052 * scale, (lamp) => drawLantern(lamp, toned(t === 0.5 ? red : gold, t === 0.5 ? 0.55 : 0.82), ink, toned(red, 0.3)));
        }

        const slots = [[0.3, 0], [0.74, 1]] as const;
        for (const [u0, k] of slots) {
          const mine = rolls(place(6, row, i, k), 5);
          const kind = ACTS[mod(act + i * 2 + k + row * 5, ACTS.length)];
          const u = u0 + (mine[0] - 0.5) * 0.12;
          const [x, ground] = on(u, 0, roof.tall * 0.16);
          const scarf = scarfOf(i * 2 + k + row);
          const phase = mine[1] * TAU;
          const s = tall * (0.94 + mine[2] * 0.12);
          switch (kind) {
            case 'cat':
              figure(x, ground, tall * 0.62, (cat) => drawCat(cat, [ink, pale, toned(gold, 0.62)][Math.floor(mine[3] * 3)], toned(gold, 0.84), Math.floor(mine[4] * 3), tones.edge), roof.tilt, mine[2] < 0.4);
              break;
            case 'cloth':
              figure(x, ground, s, (inner) => drawCloth(inner, tones, roof.color, phase), roof.tilt);
              break;
            case 'log':
              if (mine[3] < 0.25 + smoke) figure(x, ground, s * 1.05, (inner) => drawSmoke(inner, tones, mine[4] < 0.5 ? blue : violet, phase, true));
              else figure(x, ground, s, (inner) => drawNinja(inner, tones, POSES.crouch, scarf, phase), roof.tilt);
              break;
            case 'carry':
              figure(x, ground, s, (inner) => {
                drawNinja(inner, tones, POSES.carry, scarf, phase);
                drawDumplings(inner, tones, 0.05, -0.99);
              }, roof.tilt);
              break;
            case 'leap': {
              // Over the gap to the next roof
              const target = next ? surfaceOf(next)(0.05, 0) : on(1, 0);
              const from = on(1, 0);
              const [mx, my] = between(from, target, 0.45);
              for (const dy of [0, 0.022, 0.044]) pen.line(withAlpha(night ? tones.edge : ink, 0.45), 0.005, [mx - s * 0.75, my - s * 0.55 + dy], [mx - s * (0.5 - dy * 3), my - s * 0.56 + dy]);
              figure(mx, my - s * 0.12, s, (inner) => drawNinja(inner, tones, POSES.leap, scarf, phase), -0.12);
              break;
            }
            case 'climb': {
              // A hook on the ridge and a rope down the tiles
              const [hx, hy] = on(u, 0, roof.tall * 0.2);
              const [fx, fy] = on(u, 1.02);
              pen.curve(ink, 0.013, [[hx, hy], [mix(hx, fx, 0.5) + 0.004, mix(hy, fy, 0.5)], [fx, fy], [fx + 0.012, fy + roof.tall * 0.6]]);
              pen.curve(toned(gold, 0.78), 0.0075, [[hx, hy], [mix(hx, fx, 0.5) + 0.004, mix(hy, fy, 0.5)], [fx, fy], [fx + 0.012, fy + roof.tall * 0.6]]);
              pen.curve(ink, 0.011, [[hx - 0.022, hy + 0.012], [hx - 0.014, hy - 0.012], [hx, hy], [hx + 0.014, hy - 0.012], [hx + 0.022, hy + 0.012]]);
              const s2 = s * 0.92;
              const lean = Math.atan2(fx - hx, fy - hy);
              figure(mix(hx, fx, 0.98) - 0.11 * s2, mix(hy, fy, 0.98) + s2 * 0.1, s2, (inner) => drawNinja(inner, tones, POSES.climb, scarf, phase), -lean);
              break;
            }
            case 'slide': {
              const [px, py] = on(0.62, 0.5);
              const [ex, ey] = on(0.86, 0.96);
              const down = Math.atan2(ey - py, ex - px);
              for (const d of [0, 1, 2]) pen.line(withAlpha(pale, 0.7), 0.006, [px - s * (0.62 + d * 0.1), py - s * 0.36 + d * 0.018], [px - s * 0.36, py - s * 0.18 + d * 0.018]);
              for (const [dx, dy, r] of [[-0.3, 0.02, 0.1], [-0.44, -0.05, 0.075], [-0.54, -0.13, 0.05]]) pen.disc(toned(blue, 0.92), px + dx * s, py + dy * s, r * s);
              figure(px, py, s, (inner) => drawNinja(inner, tones, POSES.slide, scarf, phase), down);
              break;
            }
            case 'dangle': {
              // Upside down from the eaves
              const [ex, ey] = on(u, 1);
              figure(ex, ey - 0.012, s * 0.92, (inner) => drawNinja(inner, tones, POSES.dangle, scarf, phase), 0, false, true);
              break;
            }
            case 'throw':
              figure(x, ground, s, (inner) => {
                drawNinja(inner, tones, POSES.throw, scarf, phase, (cut, hands) => {
                  cut.add(toned(gold, 0.66), (c) => c.arc(hands[1][0] + 0.03, hands[1][1] - 0.05, 0.062, 0, TAU));
                });
              }, roof.tilt);
              if (smoke > 0.1) figure(x + s * 0.95, ground - s * 0.1, s * (0.5 + smoke * 0.5), (inner) => drawSmoke(inner, tones, [violet, blue, green][Math.floor(mine[4] * 3)], phase, false));
              break;
            default:
              figure(x, ground, s, (inner) => drawNinja(inner, tones, POSES[kind], scarf, phase), roof.tilt);
          }
        }
        if (roll[1] < smoke * 0.55) {
          const [x, ground] = on(0.12 + roll[2] * 0.76, 0.35 + roll[3] * 0.6);
          figure(x, ground, tall * (0.6 + roll[4] * 0.5), (inner) => drawSmoke(inner, tones, [blue, gold, violet, green][Math.floor(roll[5] * 4)], roll[6] * TAU, false));
        }
      });
      act += 7;
      y += step * (scale + 0.12);
    }

    ctx.restore();
  },
};
