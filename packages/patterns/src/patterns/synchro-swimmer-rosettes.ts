import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rosetteSize', label: 'Rosette Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 5, max: 11, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'splash', label: 'Splash', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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

// ── Swimmers from above, floating on their backs. One unit long, the hips at (0, 0), the head towards -y. ─────────

interface Kit {
  suit: string;
  trim: string;
  cap: string;
  dots: string;
  skin: string;
  /** Pattern of cap and suit */
  style: number;
}

interface Pose {
  /** Knee and toes, left and right */
  legs: readonly [readonly Dot[], readonly Dot[]];
  /** Elbow and hand, left and right */
  arms: readonly [readonly Dot[], readonly Dot[]];
  /** Curve of the whole body, 0 is straight */
  bend: number;
}

/** Where a point of the straight body lies on a body that curves to one side. */
function curved([x, y]: Dot, bend: number): Dot {
  if (Math.abs(bend) < 0.01) return [x, y];
  const r = 1 / bend;
  return [r - (r - x) * Math.cos(y * bend), (r - x) * Math.sin(y * bend)];
}

function drawSwimmer(pen: Pen, { suit, trim, cap, dots, skin, style }: Kit, { legs, arms, bend }: Pose) {
  const { look, pixel } = pen;
  const at = (x: number, y: number) => curved([x, y], bend);
  const all = (points: readonly Dot[]) => points.map(([x, y]) => at(x, y));
  const lean = (y: number) => y * bend;
  legs.forEach((leg, i) => {
    const side = i ? 1 : -1;
    const hip: Dot = [side * 0.04, 0.01];
    pen.limb(skin, all([hip, ...leg]), [0.042, 0.032, 0.016]);
    pen.limb(suit, all([hip, between(hip, leg[0], 0.62)]), [0.049, 0.042]);
    const toe = leg[leg.length - 1];
    if (style % 2 === 0) pen.limb(trim, all([between(leg[0], toe, 0.72), toe]), [0.026, 0.016]);
  });
  pen.limb(skin, all([[0, -0.3], [0, -0.4]]), [0.026, 0.028]);
  arms.forEach((arm, i) => {
    const side = i ? 1 : -1;
    const shoulder: Dot = [side * 0.082, -0.292];
    pen.limb(skin, all([shoulder, ...arm]), [0.027, 0.023, 0.017]);
    pen.disc(skin, ...at(...arm[arm.length - 1]), 0.025);
    pen.limb(suit, all([shoulder, between(shoulder, arm[0], 0.6)]), [0.034, 0.031]);
  });
  const torso: Dot[] = [[-0.045, -0.335], [-0.112, -0.312], [-0.094, -0.2], [-0.064, -0.13], [-0.088, -0.01], [-0.05, 0.05], [0, 0.032], [0.05, 0.05], [0.088, -0.01], [0.064, -0.13], [0.094, -0.2], [0.112, -0.312], [0.045, -0.335], [0, -0.315]];
  pen.blob(suit, all(torso));
  if (pixel > 45) {
    pen.clip((c) => traceSmooth(c, all(torso)), () => {
      if (style % 4 === 0) for (const y of [-0.26, -0.19, -0.12, -0.05, 0.02]) pen.curve(trim, 0.024, all([[-0.13, y - 0.02], [0, y + 0.02], [0.13, y - 0.02]]));
      else if (style % 4 === 1) for (const side of [-1, 1]) pen.curve(trim, 0.042, all([[side * 0.12, -0.33], [side * 0.07, -0.13], [side * 0.1, 0.05]]));
      else if (style % 4 === 2) {
        const [x, y] = at(0, -0.21);
        pen.disc(trim, x, y, 0.042);
        pen.curve(trim, 0.026, all([[-0.13, -0.06], [0, -0.03], [0.13, -0.06]]));
      } else pen.facet(trim, at(-0.13, -0.3), at(0.13, -0.14), at(0.13, -0.05), at(-0.13, -0.22));
    });
  }
  // The head
  const [hx, hy] = at(0, -0.435);
  pen.at(hx, hy, 1, (head) => {
    head.ball(skin, 0, 0, 0.066, 0.078);
    const cover = (c: Ctx) => {
      c.moveTo(-0.071, 0.012);
      c.bezierCurveTo(-0.088, -0.112, 0.088, -0.112, 0.071, 0.012);
      c.quadraticCurveTo(0, -0.034, -0.071, 0.012);
    };
    head.form(cap, cover);
    if (pixel < 60 || head.flatColor) return;
    head.clip(cover, () => {
      if (style % 3 === 0) for (const [x, y] of [[0, -0.055], [-0.043, -0.03], [0.043, -0.03], [-0.026, -0.078], [0.026, -0.078]]) head.disc(dots, x, y, 0.0135);
      else if (style % 3 === 1) for (const x of [-0.042, 0, 0.042]) head.line(dots, 0.016, [x * 1.4, 0.02], [x * 0.5, -0.09]);
      else head.curve(dots, 0.022, [[-0.08, -0.02], [0, -0.058], [0.08, -0.02]]);
    });
    if (style % 5 === 3) {
      head.line(look.ink, 0.012, [-0.066, 0.004], [0.066, 0.004]);
      for (const side of [-1, 1]) head.ball(dots, side * 0.026, 0.006, 0.019, 0.014, 0, 0.01);
    } else for (const side of [-1, 1]) head.arc(look.ink, 0.0085, side * 0.027, 0.002, 0.012, 0.15 * Math.PI, 0.85 * Math.PI);
    head.arc(look.ink, 0.009, 0, 0.026, 0.019, 0.12 * Math.PI, 0.88 * Math.PI);
    for (const side of [-1, 1]) head.disc(near(look, 8, 0.6), side * 0.042, 0.029, 0.01, 0.007);
  }, lean(-0.435));
}

const STRAIGHT: Pose['legs'] = [[[-0.034, 0.24], [-0.018, 0.5]], [[0.034, 0.24], [0.018, 0.5]]];
/** Straight legs, opened by an angle on either side */
const split = (angle: number): Pose['legs'] => {
  const leg = (side: number): Dot[] => [
    [side * (0.04 + Math.sin(angle) * 0.23), Math.cos(angle) * 0.24],
    [side * (0.03 + Math.sin(angle) * 0.49), Math.cos(angle) * 0.5],
  ];
  return [leg(-1), leg(1)];
};
/** Arms that reach a hand on each side; the elbow gives way outwards or towards the feet */
const reaching = (hand: Dot, sag = 0.03): Pose['arms'] => {
  const arm = (side: number): Dot[] => {
    const [from, to]: Dot[] = [[side * 0.082, -0.292], [side * hand[0], hand[1]]];
    const middle = between(from, to, 0.5);
    return [[middle[0] + side * sag * 0.4, middle[1] + sag], to];
  };
  return [arm(-1), arm(1)];
};

// ── Formations ─────────

interface Member {
  x: number;
  y: number;
  turn: number;
  pose: Pose;
  /** Which of the team's two kits */
  kit: 0 | 1;
}

interface Formation {
  members: Member[];
  /** Radius that holds the whole figure, in body lengths */
  reach: number;
}

const around = (n: number, r: number, inward: boolean, pose: (i: number) => Pose, phase = 0): Member[] =>
  Array.from({ length: n }, (_, i) => {
    const a = ((i + phase) / n) * TAU;
    // The head points along -y of the body, so turn it to the middle or away from it.
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, turn: a + (inward ? -Math.PI / 2 : Math.PI / 2), pose: pose(i), kit: (i % 2) as 0 | 1 };
  });

/** A hand that meets the neighbour's hand halfway, `out` from the middle of the figure */
const meeting = (n: number, r: number, inward: boolean, out: number): Dot => {
  const half = Math.PI / n;
  const [across, along] = [Math.sin(half) * out, Math.cos(half) * out];
  return [across, inward ? along - r : r - along];
};

/** Heads in the middle, legs open: the petals of a daisy */
function daisy(n: number): Formation {
  const heads = Math.max(0.13, (n * 0.172) / TAU);
  const r = heads + 0.435;
  const open = Math.min(0.5, (Math.PI / n) * 0.92);
  return { members: around(n, r, true, () => ({ legs: split(open), arms: reaching(meeting(n, r, true, heads + 0.29)), bend: 0 })), reach: r + 0.5 };
}

/** Feet in the middle, hands joined at the rim: a wheel */
function wheel(n: number): Formation {
  const r = 0.5 + Math.max(0.05, (n * 0.05) / TAU);
  const rim = Math.min(r + 0.4, 0.4 / Math.sin(Math.PI / n));
  return { members: around(n, r, false, () => ({ legs: STRAIGHT, arms: reaching(meeting(n, r, false, Math.max(r + 0.1, rim))), bend: 0 })), reach: r + 0.5 };
}

/** Everybody curls the same way: a pinwheel */
function pinwheel(n: number, bend: number): Formation {
  const heads = Math.max(0.14, (n * 0.165) / TAU);
  const r = heads + 0.43;
  return { members: around(n, r, true, () => ({ legs: [[[-0.034, 0.24], [-0.018, 0.5]], [[0.05, 0.22], [0.1, 0.42]]], arms: [[[-0.2, -0.24], [-0.24, -0.08]], [[0.13, -0.17], [0.06, -0.09]]], bend })), reach: r + 0.44 };
}

/** Wide split legs, toe to toe: a star with one point less than the swimmers of a daisy */
function star(n: number): Formation {
  const heads = Math.max(0.12, (n * 0.17) / TAU);
  const r = heads + 0.435;
  const open = Math.atan2(r * Math.tan(Math.PI / n), 0.42) * 0.9;
  return { members: around(n, r, true, () => ({ legs: split(Math.min(1.15, open)), arms: [[[-0.1, -0.15], [-0.07, -0.02]], [[0.1, -0.15], [0.07, -0.02]]], bend: 0 })), reach: r + 0.36 };
}

/** Swimmers head to toe, each holding the ankles of the next. One of them goes the wrong way. */
function garland(n: number, wrong: number): Formation {
  const r = (n * 1.13) / TAU;
  return {
    members: Array.from({ length: n }, (_, i): Member => {
      const a = (i / n) * TAU;
      const back = i === wrong;
      return {
        x: Math.cos(a) * r,
        y: Math.sin(a) * r,
        turn: back ? a + Math.PI : a,
        pose: { legs: STRAIGHT, arms: back ? [[[-0.24, -0.34], [-0.2, -0.52]], [[0.24, -0.3], [0.36, -0.42]]] : [[[-0.1, -0.44], [-0.035, -0.62]], [[0.1, -0.44], [0.035, -0.62]]], bend: (back ? -1 : 1) / r },
        kit: (i % 2) as 0 | 1,
      };
    }),
    reach: r + 0.16,
  };
}

/** A garland around a daisy */
function rose(n: number, wrong: number): Formation {
  const inner = daisy(n);
  const count = Math.max(6, Math.ceil(((inner.reach + 0.2) * TAU) / 1.13));
  const outer = garland(count, wrong % count);
  return { members: [...inner.members, ...outer.members.map((member): Member => ({ ...member, kit: 1 }))], reach: outer.reach };
}

/** Two who mirror each other */
const DUET: Formation = {
  members: [
    { x: -0.2, y: 0.12, turn: 0.42, kit: 0, pose: { legs: [[[-0.034, 0.24], [-0.018, 0.5]], [[0.16, 0.17], [0.0, 0.25]]], arms: [[[-0.24, -0.4], [-0.33, -0.53]], [[0.19, -0.4], [0.2, -0.56]]], bend: 0.7 } },
    { x: 0.2, y: 0.12, turn: -0.42, kit: 1, pose: { legs: [[[-0.16, 0.17], [0.0, 0.25]], [[0.034, 0.24], [0.018, 0.5]]], arms: [[[-0.19, -0.4], [-0.2, -0.56]], [[0.24, -0.4], [0.33, -0.53]]], bend: -0.7 } },
  ],
  reach: 0.66,
};

/** Five in a chevron, arm in arm */
const CHEVRON: Formation = {
  members: [-2, -1, 0, 1, 2].map((i) => ({ x: i * 0.36, y: Math.abs(i) * 0.26 - 0.2, turn: 0, kit: (Math.abs(i) % 2) as 0 | 1, pose: { legs: STRAIGHT, arms: [[[-0.2, i <= 0 ? -0.18 : -0.38], [-0.27, i <= 0 ? -0.1 : -0.42]], [[0.2, i >= 0 ? -0.18 : -0.38], [0.27, i >= 0 ? -0.1 : -0.42]]], bend: 0 } })),
  reach: 1.0,
};

const SOLO: readonly Pose[] = [
  // A backstroke, a layout with open arms, and a ballet leg
  { legs: [[[-0.05, 0.24], [-0.07, 0.48]], [[0.06, 0.23], [0.05, 0.5]]], arms: [[[-0.16, -0.44], [-0.12, -0.63]], [[0.17, -0.18], [0.16, 0.0]]], bend: 0.25 },
  { legs: split(0.3), arms: [[[-0.24, -0.36], [-0.4, -0.42]], [[0.24, -0.36], [0.4, -0.42]]], bend: 0 },
  { legs: [[[-0.034, 0.24], [-0.018, 0.5]], [[0.2, 0.13], [0.03, 0.22]]], arms: [[[-0.2, -0.2], [-0.34, -0.12]], [[0.2, -0.2], [0.34, -0.12]]], bend: -0.4 },
];

// ── On the water ─────────

/** Rings that start where hands and feet touch the water */
function drawRings(pen: Pen, foam: string, spots: readonly Dot[], strength: number, size: number) {
  for (const [k, r] of [0.05, 0.1, 0.16].entries()) {
    if (k > 0.6 + strength * 2) break;
    pen.stroke(withAlpha(foam, (0.62 - k * 0.17) * (0.55 + strength * 0.45)), 0.013, (c) => {
      for (const [x, y] of spots) {
        c.moveTo(x + r * size, y);
        c.arc(x, y, r * size, 0, TAU);
      }
    });
  }
}

/** Drops thrown up by the feet, fanning out from the middle of the figure */
function drawDrops(pen: Pen, foam: string, spots: readonly Dot[], strength: number, rand: Rand) {
  for (const [x, y] of spots) {
    const out = Math.atan2(y, x);
    for (let i = 0; i < 7; i++) {
      const [turn, far, big, there] = rolls(rand, 4);
      if (there > strength) continue;
      const a = out + (turn - 0.5) * 1.5;
      const d = 0.06 + far * 0.2 * (0.5 + strength * 0.6);
      const r = 0.009 + big * 0.013;
      pen.ball(foam, x + Math.cos(a) * d, y + Math.sin(a) * d, r * 1.35, r, a, 0);
    }
  }
}

/** The trainer leans back on a round float: a whistle, a stopwatch, the plan for the next figure */
function drawTrainer(pen: Pen, a: string, b: string, kit: Kit, foam: string) {
  const { look } = pen;
  const { skin, suit, trim, cap } = kit;
  const gold = near(look, 48, 0.8);
  // The whistle, and how loud it is
  for (const [k, r] of [0.98, 1.16, 1.34].entries()) pen.arc(foam, 0.06 - k * 0.012, 0, -0.3, r, -0.36, 0.2);
  pen.ball(a, 0, 0, 0.92, 0.92, 0, 0.04);
  for (let i = 0; i < 8; i += 2) pen.form(a === look.pale ? b : look.pale, (c) => {
    c.arc(0, 0, 0.9, (i / 8) * TAU, ((i + 1) / 8) * TAU);
    c.arc(0, 0, 0.6, ((i + 1) / 8) * TAU, (i / 8) * TAU, true);
    c.closePath();
  }, 0);
  pen.ball(b, 0, 0, 0.6, 0.6, 0, 0.035);
  pen.arc(light(look, b, 0.4), 0.03, 0, 0, 0.52, 0, TAU);
  for (const side of [-1, 1]) {
    pen.limb(skin, [[side * 0.1, 0.2], [side * 0.25, 0.52], [side * 0.18, 0.94]], [0.095, 0.075, 0.045], 0.03);
    pen.limb(trim, [[side * 0.1, 0.18], [side * 0.21, 0.42]], [0.12, 0.1], 0.03);
  }
  pen.limb(skin, [[-0.23, -0.1], [-0.47, 0.03], [-0.36, 0.24]], [0.06, 0.055, 0.045], 0.03);
  pen.limb(skin, [[0.23, -0.1], [0.47, -0.2], [0.55, -0.46]], [0.06, 0.055, 0.045], 0.03);
  pen.blob(suit, [[-0.12, -0.2], [-0.29, -0.14], [-0.23, 0.05], [-0.2, 0.25], [0, 0.29], [0.2, 0.25], [0.23, 0.05], [0.29, -0.14], [0.12, -0.2], [0, -0.17]], 0.03);
  for (const side of [-1, 1]) {
    pen.limb(suit, [[side * 0.23, -0.1], [side * 0.34, side < 0 ? -0.04 : -0.15]], [0.08, 0.08], 0.03);
    pen.line(trim, 0.035, [side * 0.09, -0.17], [0, -0.03]);
  }
  pen.line(look.ink, 0.022, [-0.02, -0.03], [0.01, 0.12]);
  // The next figure, on a board
  pen.at(-0.38, 0.25, 1, (board) => {
    board.box(deep(look, b, 0.6), -0.15, -0.18, 0.3, 0.37, 0.03, 0.03);
    board.flat(look.pale, -0.12, -0.12, 0.24, 0.28);
    for (let i = 0; i < 6; i++) board.line(look.ink, 0.025, [Math.cos(i * 1.047) * 0.03, 0.02 + Math.sin(i * 1.047) * 0.03], [Math.cos(i * 1.047) * 0.09, 0.02 + Math.sin(i * 1.047) * 0.09]);
  }, -0.25, false, 0.03);
  // The stopwatch
  pen.disc(skin, 0.55, -0.47, 0.06);
  pen.line(gold, 0.05, [0.56, -0.62], [0.56, -0.7]);
  pen.ball(gold, 0.56, -0.54, 0.1, 0.1, 0, 0.03);
  pen.ball(look.pale, 0.56, -0.54, 0.066, 0.066, 0, 0);
  pen.line(look.ink, 0.018, [0.56, -0.54], [0.56, -0.59]);
  // Head, cheeks full of air, dark glasses and a peaked cap
  pen.limb(skin, [[0, -0.18], [0, -0.26]], [0.055, 0.055], 0);
  pen.ball(skin, 0, -0.38, 0.145, 0.165, 0, 0.03);
  for (const side of [-1, 1]) {
    pen.disc(near(look, 8, 0.6), side * 0.095, -0.325, 0.036, 0.03);
    pen.ball(look.ink, side * 0.06, -0.39, 0.05, 0.038, 0, 0);
  }
  pen.line(look.ink, 0.02, [-0.14, -0.4], [0.14, -0.4]);
  pen.form(cap, (c) => {
    c.moveTo(-0.155, -0.42);
    c.bezierCurveTo(-0.17, -0.62, 0.17, -0.62, 0.155, -0.42);
    c.quadraticCurveTo(0, -0.47, -0.155, -0.42);
  }, 0.03);
  pen.form(trim, (c) => {
    c.moveTo(-0.15, -0.44);
    c.quadraticCurveTo(0, -0.53, 0.15, -0.44);
    c.quadraticCurveTo(0, -0.39, -0.15, -0.44);
  }, 0.025);
  pen.line(look.ink, 0.075, [0.03, -0.285], [0.13, -0.28]);
  pen.line(gold, 0.045, [0.03, -0.285], [0.13, -0.28]);
  pen.ball(gold, 0.16, -0.265, 0.04, 0.04, 0, 0.02);
}

function drawBeachBall(pen: Pen, a: string, b: string) {
  pen.ball(pen.look.pale, 0, 0, 0.7, 0.7, 0, 0.06);
  for (let i = 0; i < 6; i += 2) pen.form(i % 4 ? b : a, (c) => {
    const [from, to] = [(i / 6) * TAU, ((i + 1) / 6) * TAU];
    c.moveTo(0.12, -0.12);
    c.quadraticCurveTo(Math.cos(from) * 0.5 + 0.1, Math.sin(from) * 0.5 - 0.1, Math.cos(from) * 0.68, Math.sin(from) * 0.68);
    c.arc(0, 0, 0.68, from, to);
    c.quadraticCurveTo(Math.cos(to) * 0.5 + 0.1, Math.sin(to) * 0.5 - 0.1, 0.12, -0.12);
  }, 0);
  pen.ball(a, 0.12, -0.12, 0.12, 0.12, 0, 0.035);
}

function drawRingFloat(pen: Pen, a: string) {
  pen.arc(pen.look.ink, 0.42, 0, 0, 0.6, 0, TAU);
  pen.arc(pen.look.pale, 0.34, 0, 0, 0.6, 0, TAU);
  for (let i = 0; i < 4; i++) {
    const { ctx } = pen;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = a;
    ctx.lineWidth = 0.34;
    ctx.beginPath();
    ctx.arc(0, 0, 0.6, i * 1.5708, i * 1.5708 + 0.7);
    ctx.stroke();
  }
}

// scheme-mode: the water takes the palette's bluest colour, the background tints it, teams take turns through the rest
export const synchroSwimmerRosettes: PatternGenerator = {
  name: 'synchro-swimmer-rosettes',
  displayName: 'Synchro Swimmer Rosettes',
  description:
    'Synchronised swimmers seen from above make flowers, stars, pinwheels and rings in blue pool water, in patterned bathing caps and sporty suits, with splashes, a trainer on a float who blows a whistle, and one swimmer who goes the wrong way.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const rosetteSize = getParam(options, paramDefs, 'rosetteSize');
    const swimmers = Math.round(getParam(options, paramDefs, 'swimmers'));
    const splash = getParam(options, paramDefs, 'splash');

    const look = lookOf(bg, fgColors);
    const blue = look.single ? fgColors[0] : nearestHue(look.brights, 205);
    const { h: hue, s: saturation } = rgbToHsl(...hexToRgb(blue));
    const water = look.single ? lerpColor(look.ink, look.pale, look.night ? 0.07 : 0.03) : rgbToHex(...hslToRgb(hue, saturation < 12 ? saturation : Math.max(46, Math.min(66, saturation)), look.night ? 31 : 55));
    const foam = lerpColor(water, look.pale, 0.9);
    const teams = withoutColor(look.brights, blue);
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });

    // Light nets: bright water, with rounded patches of deeper water that leave a net between them.
    const netAt = forkPlaces(rand);
    ctx.fillStyle = lerpColor(water, look.pale, look.single ? 0.14 : look.night ? 0.18 : 0.3);
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const cell = 0.135;
    const knots = new Map<string, Dot>();
    const knot = (i: number, j: number): Dot => {
      const key = `${i},${j}`;
      let found = knots.get(key);
      if (!found) {
        const [dx, dy] = rolls(netAt(i, j), 2);
        found = [(i + (j % 2 ? 0.5 : 0) + (dx - 0.5) * 0.62) * cell, (j + (dy - 0.5) * 0.62) * cell];
        knots.set(key, found);
      }
      return found;
    };
    const [cols, rows] = [Math.ceil(width / unit / 2 / cell) + 2, Math.ceil(height / unit / 2 / cell) + 1];
    ctx.fillStyle = water;
    ctx.beginPath();
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const corners = [knot(i, j), knot(i + 1, j), knot(i + 1, j + 1), knot(i, j + 1)];
        const middle: Dot = [corners.reduce((sum, p) => sum + p[0], 0) / 4, corners.reduce((sum, p) => sum + p[1], 0) / 4];
        const ring = corners.flatMap((p, k): Dot[] => [between(p, middle, 0.15), between(between(p, corners[(k + 1) % 4], 0.5), middle, 0.045)]);
        traceSmooth(ctx, ring);
      }
    }
    ctx.fill();
    ctx.restore();

    // One large figure always lies near the middle, the others are tossed around it.
    const heroRand = forkRand(rand);
    const [heroX, heroY, heroTurn] = rolls(heroRand, 3);
    const hero = { x: width / 2 + (heroX - 0.5) * 0.8 * unit, y: height / 2 + (heroY - 0.5) * 0.24 * unit, r: 0.31 * rosetteSize * unit };
    const tossed = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      accept: (x, y, r) => Math.hypot(x - hero.x, y - hero.y) > hero.r + r,
      tiers: [
        { radius: 0.275 * rosetteSize, jitter: 0.12 },
        { radius: 0.165 * rosetteSize, jitter: 0.14 },
        { radius: 0.115 * rosetteSize, jitter: 0.1 },
        { radius: 0.058 * rosetteSize, jitter: 0.2, fill: unit < 230 ? 0.35 : 0.7 },
      ],
    });
    const items = [{ ...hero, rotation: heroTurn * TAU, tier: 0, rand: heroRand }, ...tossed];
    const rootPen = new Pen(ctx, look, 1, 0.022);
    const shade = withAlpha(lerpColor(water, look.ink, 0.72), 0.42);

    for (const { x, y, r, rotation, tier, rand: own } of items) {
      if (!inPicture((x - width / 2) / unit, (y - height / 2) / unit, (r * 1.12) / unit)) continue;
      const [kindRoll, one, two, skinRoll, styleRoll, wrongRoll, capRoll] = rolls(own, 7);
      const suit = pick(teams, one);
      const other = pick(withoutColor(teams, suit), two);
      const skins = look.skins;
      const kitOf = (flip: boolean, index: number, spread: number): Kit => {
        const skin = skins[Math.floor(skinRoll * skins.length + index * spread) % skins.length];
        const base = flip ? other : suit;
        const wear = distinct(skin, look.single ? [flip ? toned(look, base, 0.42) : toned(look, base, 0.6)] : [base, deep(look, base, 0.4), look.pale, look.ink]);
        const trim = contrastingColor(wear, [flip ? suit : other, look.pale, look.ink], 1.6);
        const cap = distinct(water, [trim, wear, look.pale], 120);
        return { suit: wear, trim, cap, dots: contrastingColor(cap, [wear, look.pale, look.ink], 1.9), skin, style: Math.floor(styleRoll * 12) };
      };
      const draw = (formation: Formation, turn: number, scale = 1) => {
        const size = (r / formation.reach) * scale;
        const kits = [0, 1, 2, 3, 4].flatMap((index) => [kitOf(false, index, 2), kitOf(true, index, 2)]);
        const each = (pen: Pen, paint: (member: Member, i: number, pen: Pen) => void) =>
          formation.members.forEach((member, i) => pen.at(member.x, member.y, 1, (body) => paint(member, i, body), member.turn));
        // Shadow on the floor of the pool
        new Pen(ctx, look, 1, 0, shade).at(x + size * 0.1, y + size * 0.16, size, (pen) => each(pen, (member, i, body) => drawSwimmer(body, kits[i % 10], member.pose)), turn);
        rootPen.at(x, y, size, (pen) => {
          const place = (member: Member, point: Dot): Dot => {
            const [px, py] = curved(point, member.pose.bend);
            const [cos, sin] = [Math.cos(member.turn), Math.sin(member.turn)];
            return [member.x + px * cos - py * sin, member.y + px * sin + py * cos];
          };
          // Feet that meet in the middle of a wheel make no rings of their own.
          const toes = formation.members.flatMap((member) => member.pose.legs.map((leg) => place(member, leg[leg.length - 1]))).filter(([px, py]) => formation.members.length < 3 || Math.hypot(px, py) > 0.2);
          const hands = formation.members.flatMap((member) => member.pose.arms.map((arm) => place(member, arm[arm.length - 1])));
          drawRings(pen, foam, toes, splash, 1 + splash * 0.5);
          drawRings(pen, foam, hands, splash * 0.6, 0.8);
          each(pen, (member, i, body) => drawSwimmer(body, kits[(i % 5) * 2 + member.kit], member.pose));
          if (size > 26) drawDrops(pen, foam, toes, splash, own);
        }, turn);
      };
      const n = swimmers;
      if (tier === 0) {
        // The middle of the plane always holds a figure of its own kind, so neighbours differ.
        const wrong = Math.floor(wrongRoll * n);
        const figures: (() => Formation)[] = [
          () => daisy(n),
          () => wheel(n),
          () => rose(Math.max(4, n - 3), Math.floor(wrongRoll * 6)),
          () => pinwheel(n, wrongRoll < 0.5 ? 1.25 : -1.25),
          () => star(Math.max(4, n - 2)),
          () => garland(Math.max(5, n - 1), wrong % Math.max(5, n - 1)),
        ];
        draw(pick(figures, kindRoll)(), rotation);
      } else if (tier < 3) {
        if (kindRoll < 0.22) {
          const [a, b] = [contrastingColor(water, [suit, look.pale], 1.4), other];
          new Pen(ctx, look, 1, 0, shade).at(x + r * 0.07, y + r * 0.1, r * 0.92, (pen) => pen.disc(shade, 0, 0, 0.92));
          rootPen.at(x, y, r * 0.82, (pen) => drawTrainer(pen, a, b, kitOf(false, 1, 2), foam), (rotation - Math.PI) * 0.25);
        } else if (kindRoll < 0.42) draw(DUET, rotation);
        else if (kindRoll < 0.58) draw(CHEVRON, rotation);
        else if (kindRoll < 0.72) draw(star(3), rotation);
        else if (kindRoll < 0.86) draw(daisy(4), rotation);
        else draw(pinwheel(4, 1.25), rotation);
      } else if (kindRoll < 0.55) {
        draw({ members: [{ x: 0, y: 0, turn: 0, pose: pick(SOLO, capRoll), kit: 0 }], reach: 0.52 }, rotation);
      } else {
        const [a, b] = [distinct(look.pale, [suit, other, ...teams, look.ink]), contrastingColor(suit, [other, look.ink], 1.3)];
        new Pen(ctx, look, 1, 0, shade).at(x + r * 0.14, y + r * 0.2, r * 0.7, (pen) => pen.disc(shade, 0, 0, 0.72));
        rootPen.at(x, y, r * 0.7, (pen) => {
          drawRings(pen, foam, [[0, 0]], splash, 6.4);
          if (kindRoll < 0.8) drawBeachBall(pen, a, b);
          else drawRingFloat(pen, a);
        }, rotation);
      }
    }
  },
};
