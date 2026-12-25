import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rain', label: 'Rain (drizzle to downpour)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'crews', label: 'Crews', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Paper. Each one fills the square from -0.7 to 0.7 around the origin. ─────────

interface Sheet {
  base: string;
  one: string;
  two: string;
}
type Paper = (pen: Pen, sheet: Sheet) => void;

const grid = (from: number, step: number, draw: (at: number, i: number) => void) => {
  for (let at = from, i = 0; at <= 0.7; at += step, i++) draw(at, i);
};
const dots = (pen: Pen, color: string, step: number, r: number) => pen.form(color, (c) => grid(-0.7, step, (y, row) => grid(-0.7 + (row % 2) * step * 0.5, step, (x) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
})), 0);

const PAPERS: readonly Paper[] = [
  // Squared
  (pen, { one }) => pen.stroke(one, 0.012, (c) => grid(-0.7, 0.085, (at) => {
    c.moveTo(-0.7, at);
    c.lineTo(0.7, at);
    c.moveTo(at, -0.7);
    c.lineTo(at, 0.7);
  })),
  // Newspaper: grey columns, a headline that says nothing, a picture
  (pen, { one, two }) => {
    pen.stroke(one, 0.018, (c) => grid(-0.7, 0.052, (y, row) => grid(-0.68, 0.24, (x, col) => {
      if ((row + col * 3) % 9 < 2) return;
      c.moveTo(x, y);
      c.lineTo(x + ((row * 7 + col) % 5 === 0 ? 0.1 : 0.19), y);
    })));
    pen.form(two, (c) => {
      c.rect(-0.44, -0.18, 0.4, 0.05);
      c.rect(0.04, 0.03, 0.2, 0.16);
      c.rect(-0.2, -0.64, 0.42, 0.06);
      c.rect(-0.2, -0.38, 0.17, 0.13);
    }, 0);
  },
  // Gift paper with stars
  (pen, { one, two }) => {
    for (const [color, shift] of [[one, 0], [two, 0.13]] as const) pen.form(color, (c) => grid(-0.66 + shift, 0.26, (y, row) => grid(-0.7 + shift + (row % 2) * 0.13, 0.26, (x) => {
      for (let i = 0; i < 10; i++) c[i ? 'lineTo' : 'moveTo'](...polar(i % 2 ? 0.026 : 0.062, i * 0.628 - 1.57, x, y));
      c.closePath();
    })), 0);
  },
  // Stripes
  (pen, { one, two }) => {
    pen.form(one, (c) => grid(-0.7, 0.14, (x) => c.rect(x, -0.7, 0.07, 1.4)), 0);
    pen.form(two, (c) => grid(-0.7, 0.14, (x) => c.rect(x + 0.095, -0.7, 0.018, 1.4)), 0);
  },
  // Lined, with a margin and a scribble
  (pen, { one, two }) => {
    pen.stroke(one, 0.012, (c) => grid(-0.7, 0.075, (y) => {
      c.moveTo(-0.7, y);
      c.lineTo(0.7, y);
    }));
    pen.line(two, 0.018, [-0.3, -0.7], [-0.3, 0.7]);
    pen.curve(two, 0.016, [[-0.18, -0.28], [-0.12, -0.34], [-0.08, -0.26], [-0.02, -0.34], [0.03, -0.26], [0.09, -0.33], [0.14, -0.28]]);
  },
  // Music
  (pen, { one, two }) => {
    pen.stroke(one, 0.009, (c) => grid(-0.66, 0.24, (y) => {
      for (let i = 0; i < 5; i++) {
        c.moveTo(-0.7, y + i * 0.032);
        c.lineTo(0.7, y + i * 0.032);
      }
    }));
    grid(-0.66, 0.24, (y, row) => grid(-0.62 + (row % 2) * 0.07, 0.16, (x, col) => {
      const at = y + ((row * 2 + col * 3) % 5) * 0.032;
      pen.disc(two, x, at, 0.03, 0.022, -0.4);
      pen.line(two, 0.012, [x + 0.026, at], [x + 0.026, at - 0.12]);
    }));
  },
  // Gingham
  (pen, { one }) => pen.form(withAlpha(one, 0.55), (c) => grid(-0.7, 0.16, (at) => {
    c.rect(at, -0.7, 0.08, 1.4);
    c.rect(-0.7, at, 1.4, 0.08);
  }), 0),
  // Gift paper with spots
  (pen, { one, two }) => {
    dots(pen, one, 0.19, 0.052);
    dots(pen, two, 0.19, 0.022);
  },
  // Wallpaper with flowers
  (pen, { one, two }) => {
    grid(-0.64, 0.23, (y, row) => grid(-0.66 + (row % 2) * 0.12, 0.24, (x) => {
      pen.form(one, (c) => {
        for (let i = 0; i < 5; i++) {
          const [px, py] = polar(0.042, i * 1.257, x, y);
          c.moveTo(px + 0.033, py);
          c.arc(px, py, 0.033, 0, TAU);
        }
      }, 0);
      pen.disc(two, x, y, 0.024);
      pen.line(two, 0.011, [x + 0.05, y + 0.06], [x + 0.11, y + 0.12]);
    }));
  },
  // A letter, sealed in red and blue
  (pen, { one, two }) => {
    pen.stroke(one, 0.04, (c) => grid(-0.7, 0.16, (x) => {
      for (const y of [-0.52, 0.0]) {
        c.moveTo(x, y);
        c.lineTo(x + 0.05, y - 0.05);
      }
    }));
    pen.stroke(two, 0.04, (c) => grid(-0.62, 0.16, (x) => {
      for (const y of [-0.52, 0.0]) {
        c.moveTo(x, y);
        c.lineTo(x + 0.05, y - 0.05);
      }
    }));
    pen.stroke(two, 0.012, (c) => {
      for (const y of [-0.36, -0.29, -0.22]) {
        c.moveTo(-0.2, y);
        c.bezierCurveTo(-0.1, y - 0.05, 0, y + 0.05, 0.18, y);
      }
    });
  },
  // Zigzags
  (pen, { one, two }) => {
    for (const [color, shift] of [[one, 0], [two, 0.07]] as const) pen.stroke(color, 0.03, (c) => grid(-0.7 + shift, 0.14, (y) => {
      for (let x = -0.7, i = 0; x <= 0.7; x += 0.07, i++) c[i ? 'lineTo' : 'moveTo'](x, y + (i % 2 ? 0.05 : 0));
    }));
  },
  // Plain, a little crumpled
  (pen, { base }) => {
    const { look } = pen;
    pen.stroke(deep(look, base, 0.14), 0.012, (c) => {
      for (const [x, y, x2, y2] of [[-0.6, -0.3, -0.2, -0.12], [-0.2, -0.12, 0.1, -0.36], [0.1, -0.36, 0.56, -0.1], [-0.2, -0.12, -0.08, 0.3], [0.1, -0.36, 0.0, -0.66]]) {
        c.moveTo(x, y);
        c.lineTo(x2, y2);
      }
    });
  },
];
/** A town map: parks, a river, streets and a marked way */
const townMap: Paper = (pen, { one, two }) => {
  const { look } = pen;
  const park = light(look, near(look, 125, 0.6), 0.3);
  pen.blob(park, [[-0.62, -0.5], [-0.3, -0.6], [-0.2, -0.36], [-0.44, -0.2]], 0);
  pen.blob(park, [[0.24, -0.2], [0.5, -0.28], [0.62, 0.0], [0.36, 0.1]], 0);
  pen.curve(light(look, near(look, 205, 0.56), 0.15), 0.07, [[-0.7, 0.02], [-0.36, -0.1], [-0.1, 0.04], [0.14, -0.3], [0.3, -0.7]]);
  pen.stroke(deep(look, look.pale, 0.3), 0.012, (c) => grid(-0.7, 0.13, (at, i) => {
    c.moveTo(-0.7, at);
    c.lineTo(0.7, at + 0.16);
    if (i % 2) {
      c.moveTo(at, -0.7);
      c.lineTo(at + 0.12, 0.7);
    }
  }));
  pen.stroke(one, 0.026, (c) => {
    c.moveTo(-0.7, -0.24);
    c.quadraticCurveTo(-0.1, -0.3, 0.7, -0.44);
    c.moveTo(-0.24, -0.7);
    c.quadraticCurveTo(-0.1, -0.2, 0.06, 0.7);
  });
  pen.ctx.setLineDash([0.035, 0.03]);
  pen.stroke(two, 0.022, (c) => {
    c.moveTo(-0.42, 0.1);
    c.bezierCurveTo(-0.3, -0.2, 0.1, 0.04, 0.4, -0.16);
  });
  pen.ctx.setLineDash([]);
  pen.stroke(two, 0.032, (c) => {
    c.moveTo(0.37, -0.2);
    c.lineTo(0.45, -0.12);
    c.moveTo(0.45, -0.2);
    c.lineTo(0.37, -0.12);
  });
};

/** One folded face: the print lies at its own angle, then light or shade */
function face(pen: Pen, points: readonly Dot[], paper: Paper, sheet: Sheet, turn: number, shade: number) {
  const { look } = pen;
  const trace = (c: Ctx) => {
    for (const [i, point] of points.entries()) c[i ? 'lineTo' : 'moveTo'](...point);
    c.closePath();
  };
  pen.form(sheet.base, trace);
  pen.clip(trace, () => {
    if (pen.pixel > 24) pen.at(0, -0.12, 1, (p) => paper(p, sheet), turn);
    pen.form(shade < 0 ? withAlpha(look.ink, -shade) : withAlpha(look.pale, shade), trace, 0);
  });
}

/** Wet paper is darker where it stands in the water */
function soak(pen: Pen, points: readonly Dot[], high: number, seed: number) {
  const { look } = pen;
  pen.clip((c) => {
    for (const [i, point] of points.entries()) c[i ? 'lineTo' : 'moveTo'](...point);
    c.closePath();
  }, () => pen.form(withAlpha(lerpColor(look.ink, near(look, 210, 0.4), 0.45), 0.36), (c) => {
    c.moveTo(-0.6, 0.1);
    for (let i = 0; i <= 12; i++) c.lineTo(-0.6 + i * 0.1, -high - Math.sin(i * 1.7 + seed * 9) * 0.022 - Math.sin(i * 0.8 + seed * 5) * 0.012);
    c.lineTo(0.6, 0.1);
    c.closePath();
  }, 0));
}

// ── Crews, about one unit tall, they look to the right and stand on y = 0 ─────────

interface Kit {
  red: string;
  gold: string;
  green: string;
  brown: string;
  blue: string;
}

type Sailor = (pen: Pen, kit: Kit, own: readonly number[]) => void;

function cap(pen: Pen, x: number, y: number, size: number, kit: Kit) {
  pen.at(x, y, size, (p) => {
    p.blob(p.look.pale, [[-0.5, -0.1], [-0.62, -0.46], [0, -0.66], [0.62, -0.46], [0.5, -0.1]], 0.07);
    p.box(kit.blue, -0.5, -0.2, 1, 0.24, 0.06, 0.07);
    p.poly(p.look.ink, [[0.1, 0.02], [0.72, 0.02], [0.6, 0.16], [0.16, 0.12]], 0.04);
    p.disc(kit.gold, 0.08, -0.34, 0.12);
  }, -0.08);
}

function ant(pen: Pen, kit: Kit, own: readonly number[], hand?: (pen: Pen) => void) {
  const { look } = pen;
  const shell = look.night ? lerpColor(near(look, 12, 0.5), look.pale, 0.12) : lerpColor(look.ink, kit.red, own[0] < 0.5 ? 0.15 : 0.5);
  for (const [x, y] of [[-0.24, 0], [-0.02, 0], [0.16, 0]]) pen.curve(shell, 0.045, [[x * 0.5 - 0.02, -0.34], [x - 0.08, -0.22], [x, y]]);
  pen.ball(shell, -0.2, -0.28, 0.21, 0.15, 0.5);
  pen.disc(light(look, shell, 0.45), -0.25, -0.34, 0.07, 0.035, 0.5);
  pen.ball(shell, 0.03, -0.45, 0.1, 0.12, 0.5);
  pen.curve(shell, 0.045, [[0.06, -0.5], [0.2, -0.46], [0.3, -0.56]]);
  pen.ball(shell, 0.12, -0.7, 0.17, 0.155);
  for (const t of [0.1, 0.34]) pen.curve(shell, 0.035, [[0.2, -0.8], [0.26 + t * 0.4, -0.96], [0.38 + t * 0.6, -0.9 + t * 0.1]]);
  pen.ball(look.pale, 0.2, -0.73, 0.055, 0.065, 0, 0.012);
  pen.disc(look.ink, 0.22, -0.725, 0.026);
  pen.arc(light(look, shell, 0.65), 0.022, 0.18, -0.66, 0.07, 0.3, 1.5);
  hand?.(pen);
}
const antCaptain: Sailor = (pen, kit, own) => {
  ant(pen, kit, own, (p) => {
    if (own[1] < 0.5) {
      // A telescope
      p.at(0.26, -0.68, 1, (q) => {
        q.box(kit.gold, 0, -0.05, 0.24, 0.1, 0.02);
        q.box(lerpColor(kit.gold, q.look.ink, 0.3), 0.22, -0.07, 0.18, 0.14, 0.02);
      }, -0.25);
    } else {
      p.line(kit.brown, 0.04, [0.3, -0.56], [0.3, -1.12]);
      p.poly(own[2] < 0.5 ? kit.red : kit.gold, [[0.3, -1.12], [0.66, -1.0], [0.3, -0.88]]);
    }
  });
  cap(pen, 0.09, -0.8, 0.34, kit);
};
const antRowers: Sailor = (pen, kit, own) => {
  for (const x of [-0.32, 0.26]) pen.at(x, 0, 0.82, (p) => ant(p, kit, [own[0]], (q) => {
    q.line(near(q.look, 40, 0.78), 0.05, [0.06, -0.66], [0.46, 0.34]);
    q.ball(kit.red, 0.48, 0.38, 0.07, 0.09, -0.4);
  }));
};
const snailPilot: Sailor = (pen, kit, own) => {
  const { look } = pen;
  const flesh = near(look, 40, 0.72);
  const shell = [kit.red, kit.gold, kit.blue][Math.floor(own[0] * 3)];
  pen.blob(flesh, [[-0.6, 0.0], [-0.3, -0.12], [0.1, -0.14], [0.24, -0.4], [0.4, -0.52], [0.54, -0.36], [0.44, -0.1], [0.3, 0.02], [-0.3, 0.04]]);
  for (const [x, y] of [[0.42, -0.74], [0.58, -0.68]]) {
    pen.curve(flesh, 0.05, [[0.44, -0.46], [x, y]]);
    pen.ball(look.pale, x, y, 0.065, 0.065, 0, 0.02);
    pen.disc(look.ink, x + 0.02, y, 0.028);
  }
  pen.ball(shell, -0.12, -0.34, 0.32, 0.31);
  pen.stroke(deep(look, shell, 0.5), 0.045, (c) => {
    for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.27 - i * 0.0095, i * 0.42 + 1, -0.12, -0.33));
  });
  pen.arc(light(look, shell, 0.6), 0.04, -0.12, -0.34, 0.25, 3.5, 4.4);
  // Scarf and helmet
  pen.blob(kit.green, [[0.18, -0.3], [0.44, -0.26], [0.46, -0.16], [0.16, -0.2]], 0.02);
  pen.blob(kit.green, [[0.2, -0.26], [-0.02, -0.36], [-0.28, -0.32], [-0.24, -0.22], [0.0, -0.22]], 0.02);
  pen.blob(kit.brown, [[0.3, -0.42], [0.34, -0.58], [0.5, -0.6], [0.56, -0.44]], 0.02);
};
const frogWithLeaf: Sailor = (pen, kit) => {
  const { look } = pen;
  const skin = kit.green;
  pen.ball(skin, -0.14, -0.14, 0.24, 0.13, -0.3);
  pen.blob(skin, [[-0.24, -0.02], [-0.22, -0.4], [0.04, -0.62], [0.26, -0.4], [0.22, -0.02]]);
  pen.disc(light(look, skin, 0.6), 0.08, -0.18, 0.13, 0.17);
  pen.ball(skin, 0.06, -0.6, 0.26, 0.17);
  for (const x of [-0.06, 0.2]) {
    pen.ball(skin, x, -0.76, 0.09);
    pen.ball(look.pale, x + 0.01, -0.77, 0.058, 0.058, 0, 0.01);
    pen.disc(look.ink, x + 0.03, -0.77, 0.03);
  }
  pen.arc(deep(look, skin, 0.7), 0.025, 0.08, -0.62, 0.15, 0.4, 2.6);
  pen.curve(skin, 0.07, [[0.2, -0.36], [0.36, -0.42], [0.4, -0.62]]);
  // Its umbrella is a leaf
  const leaf = near(look, 95, 0.62);
  pen.line(deep(look, leaf, 0.4), 0.035, [0.4, -0.5], [0.3, -1.16]);
  pen.form(leaf, (c) => {
    c.moveTo(-0.32, -0.98);
    c.quadraticCurveTo(0.0, -1.42, 0.34, -1.32);
    c.quadraticCurveTo(0.76, -1.2, 0.86, -0.86);
    c.quadraticCurveTo(0.6, -1.0, 0.44, -0.96);
    c.quadraticCurveTo(0.2, -1.08, 0.04, -0.96);
    c.quadraticCurveTo(-0.14, -1.04, -0.32, -0.98);
  });
  pen.stroke(deep(look, leaf, 0.35), 0.02, (c) => {
    c.moveTo(0.3, -1.3);
    c.lineTo(0.04, -0.98);
    c.moveTo(0.3, -1.3);
    c.lineTo(0.44, -0.98);
    c.moveTo(0.34, -1.3);
    c.lineTo(0.74, -0.96);
  });
};
const ladybird: Sailor = (pen, kit, own) => {
  const { look } = pen;
  const red = own[0] < 0.7 ? kit.red : kit.gold;
  for (const x of [-0.24, 0, 0.22]) pen.line(look.night ? look.pale : look.ink, 0.04, [x, -0.14], [x + 0.05, 0]);
  pen.ball(deep(look, look.ink, 0), 0.34, -0.26, 0.17, 0.16, 0, 0.03);
  pen.ball(look.pale, 0.42, -0.3, 0.05, 0.05, 0, 0);
  pen.disc(look.ink, 0.435, -0.3, 0.022);
  for (const t of [0, 0.12]) pen.curve(look.night ? look.pale : look.ink, 0.03, [[0.38, -0.4], [0.44 + t, -0.54], [0.54 + t, -0.52]]);
  pen.form(red, (c) => {
    c.arc(-0.02, -0.1, 0.36, Math.PI, 0);
    c.closePath();
  });
  pen.line(look.ink, 0.025, [0.0, -0.46], [0.08, -0.1]);
  for (const [x, y] of [[-0.22, -0.2], [-0.1, -0.35], [0.2, -0.3], [0.24, -0.16], [-0.04, -0.17]]) pen.disc(look.ink, x, y, 0.05);
  // An umbrella of its own
  pen.line(kit.brown, 0.035, [0.24, -0.22], [0.12, -0.9]);
  pen.form(kit.gold, (c) => {
    c.moveTo(-0.32, -0.76);
    c.bezierCurveTo(-0.24, -1.16, 0.42, -1.2, 0.56, -0.84);
    c.quadraticCurveTo(0.4, -0.94, 0.27, -0.82);
    c.quadraticCurveTo(0.12, -0.92, -0.02, -0.79);
    c.quadraticCurveTo(-0.18, -0.88, -0.32, -0.76);
  });
};
const duckling: Sailor = (pen, kit) => {
  const { look } = pen;
  const down = near(look, 50, 0.84);
  pen.blob(down, [[-0.46, -0.42], [-0.2, -0.36], [0.06, -0.44], [0.3, -0.3], [0.26, 0.02], [-0.26, 0.02]]);
  pen.ball(down, 0.18, -0.6, 0.23, 0.21);
  pen.blob(deep(look, down, 0.16), [[-0.24, -0.26], [0.04, -0.28], [0.08, -0.12], [-0.14, -0.08]]);
  pen.poly(near(look, 24, 0.6), [[0.36, -0.64], [0.6, -0.56], [0.36, -0.5]]);
  pen.disc(look.ink, 0.25, -0.65, 0.035);
  cap(pen, 0.14, -0.76, 0.32, kit);
};
const caterpillar: Sailor = (pen, kit, own) => {
  const { look } = pen;
  const skin = near(look, 105, 0.62);
  for (let i = 0; i < 5; i++) {
    const [x, y] = [-0.5 + i * 0.2, -0.14 - Math.abs(Math.sin(i * 1.05 + 0.2)) * 0.16];
    pen.line(look.night ? look.pale : look.ink, 0.04, [x, y], [x, 0]);
    pen.ball(i % 2 ? skin : light(look, skin, 0.35), x, y, 0.15);
  }
  pen.ball(skin, 0.42, -0.42, 0.2);
  pen.ball(look.pale, 0.48, -0.45, 0.06, 0.07, 0, 0.012);
  pen.disc(look.ink, 0.5, -0.445, 0.028);
  pen.arc(deep(look, skin, 0.7), 0.025, 0.46, -0.38, 0.09, 0.3, 1.9);
  // A party hat of paper
  pen.poly(own[0] < 0.5 ? kit.red : kit.blue, [[0.26, -0.54], [0.36, -0.94], [0.56, -0.58]]);
  pen.disc(kit.gold, 0.36, -0.95, 0.05);
};
const SAILORS: readonly Sailor[] = [antCaptain, snailPilot, antRowers, frogWithLeaf, antCaptain, ladybird, duckling, caterpillar];

// ── Boats, one unit long, the water stands at y = 0 ─────────

interface Boat {
  paper: Paper;
  sheet: Sheet;
  form: 'classic' | 'twin' | 'leaf' | 'tall';
  sailor: ((pen: Pen) => void) | null;
  mate: ((pen: Pen) => void) | null;
  flag: string;
  leaf: string;
  own: readonly number[];
}

function drawBoat(pen: Pen, { paper, sheet, form, sailor, mate, flag, leaf, own }: Boat, water: string) {
  const { look } = pen;
  // Mirror image, broken by ripples
  const twin = form === 'twin';
  const peak = form === 'tall' ? -0.86 : twin ? -0.5 : -0.64;
  pen.facet(withAlpha(lerpColor(water, sheet.base, 0.62), 0.6), [-0.33, 0], [0.33, 0], [0.45, 0.13], [0.2, 0.15], [0, form === 'leaf' ? 0.18 : 0.38], [-0.2, 0.15], [-0.45, 0.13]);
  pen.stroke(water, 0.022, (c) => {
    for (const [y, x] of [[0.09, 0.42], [0.15, 0.26], [0.21, 0.2], [0.28, 0.14]]) {
      c.moveTo(-x, y);
      c.quadraticCurveTo(-x * 0.3, y - 0.022, 0, y);
      c.quadraticCurveTo(x * 0.4, y + 0.022, x, y);
    }
  });
  // The far side, then the middle fold, the crew and the near side
  face(pen, [[-0.5, -0.31], [-0.18, -0.25], [0.18, -0.25], [0.5, -0.31], [0.22, -0.12], [-0.22, -0.12]], paper, sheet, 0.5, -0.42);
  const sail = (x: number, half: number, top: number, turn: number) => {
    face(pen, [[x, top], [x, -0.1], [x - half, -0.1]], paper, sheet, turn, 0.12);
    face(pen, [[x, top], [x + half, -0.1], [x, -0.1]], paper, sheet, turn + 0.35, -0.24);
  };
  if (form === 'leaf') {
    pen.line(near(look, 28, 0.36), 0.026, [0, 0], [-0.015, -0.8]);
    pen.form(leaf, (c) => {
      c.moveTo(-0.02, -0.82);
      c.bezierCurveTo(0.34, -0.72, 0.4, -0.36, 0.05, -0.18);
      c.bezierCurveTo(-0.1, -0.3, -0.12, -0.6, -0.02, -0.82);
    });
    pen.stroke(deep(look, leaf, 0.4), 0.014, (c) => {
      c.moveTo(-0.02, -0.8);
      c.quadraticCurveTo(0.14, -0.5, 0.05, -0.2);
      for (const [y, x] of [[-0.62, 0.2], [-0.48, 0.25], [-0.34, 0.2]]) {
        c.moveTo(0.07, y + 0.06);
        c.lineTo(x, y - 0.03);
        c.moveTo(0.07, y + 0.06);
        c.lineTo(-0.04, y - 0.02);
      }
    });
  } else if (twin) {
    sail(-0.13, 0.17, peak, 0.2);
    sail(0.15, 0.17, peak + 0.06, -0.2);
  } else sail(0, form === 'tall' ? 0.21 : 0.25, peak, 0.15);
  if (form !== 'leaf') {
    const x = twin ? -0.13 : 0;
    pen.line(near(look, 30, 0.5), 0.018, [x, peak + 0.03], [x, peak - 0.17]);
    pen.blob(flag, [[x, peak - 0.17], [x - 0.09, peak - 0.18], [x - 0.2, peak - 0.13], [x - 0.09, peak - 0.1], [x, peak - 0.08]], 0.014);
  }
  if (sailor) pen.at(form === 'leaf' ? 0.27 : 0.32, -0.12, 0.3, sailor, 0, false, 0.05);
  if (mate) pen.at(-0.32, -0.13, 0.25, mate, 0, false, 0.05);
  const hull: readonly Dot[] = [[-0.5, -0.31], [-0.24, -0.15], [0.24, -0.15], [0.5, -0.31], [0.32, 0.01], [-0.32, 0.01]];
  face(pen, [[-0.5, -0.31], [-0.24, -0.15], [-0.32, 0.01]], paper, sheet, -0.5, 0.16);
  face(pen, [[-0.24, -0.15], [0.24, -0.15], [0.32, 0.01], [-0.32, 0.01]], paper, sheet, 0, -0.02);
  face(pen, [[0.5, -0.31], [0.24, -0.15], [0.32, 0.01]], paper, sheet, 0.5, -0.28);
  soak(pen, hull, 0.055, own[0]);
  // Bow wave
  pen.stroke(light(look, water, 0.85), 0.026, (c) => {
    c.moveTo(0.44, 0.03);
    c.quadraticCurveTo(0.36, -0.03, 0.3, 0.025);
    c.quadraticCurveTo(0.02, 0.055, -0.3, 0.025);
    c.quadraticCurveTo(-0.42, 0.05, -0.56, 0.03);
  });
}

// ── What stands on the pavement, about one unit tall ─────────

type Thing = (pen: Pen, kit: Kit, own: readonly number[]) => void;

const boots: Thing = (pen, kit, own) => {
  const { look } = pen;
  const rubber = pick(look.brights, own[0]);
  const second = distinct(rubber, [pick(look.brights, own[1]), look.pale], 80);
  pen.disc(withAlpha(look.ink, 0.26), 0.12, 0.0, 0.62, 0.1);
  for (const [x, lean] of [[-0.24, -0.04], [0.18, 0.05]]) pen.at(x, 0, 1, (p) => {
    const trace = (c: Ctx) => {
      c.moveTo(-0.19, -0.9);
      c.lineTo(0.15, -0.9);
      c.quadraticCurveTo(0.12, -0.5, 0.17, -0.36);
      c.bezierCurveTo(0.3, -0.32, 0.46, -0.26, 0.45, -0.08);
      c.lineTo(-0.18, -0.08);
      c.quadraticCurveTo(-0.24, -0.4, -0.19, -0.9);
      c.closePath();
    };
    p.form(rubber, trace);
    p.clip(trace, () => {
      if (own[2] < 0.5) for (const [dx, dy] of [[-0.08, -0.66], [0.07, -0.5], [-0.1, -0.36], [0.2, -0.2], [0.02, -0.18], [0.07, -0.78]]) p.disc(second, dx, dy, 0.06);
      else for (const y of [-0.7, -0.48, -0.26]) p.line(second, 0.08, [-0.4, y], [0.6, y]);
      p.line(withAlpha(look.pale, 0.6), 0.05, [-0.11, -0.8], [-0.12, -0.3]);
    });
    p.box(deep(look, rubber, 0.5), -0.21, -0.1, 0.68, 0.1, 0.03);
    p.ball(deep(look, rubber, 0.7), -0.02, -0.9, 0.17, 0.05);
  }, lean);
  // Somebody lives in one of them
  if (own[3] < 0.55) pen.at(0.17, -0.86, 0.36, (p) => frogHead(p, kit));
};
const frogHead = (pen: Pen, kit: Kit) => {
  const { look } = pen;
  pen.blob(kit.green, [[-0.42, 0.06], [-0.36, -0.3], [0, -0.42], [0.36, -0.3], [0.42, 0.06]], 0.06);
  for (const s of [-1, 1]) {
    pen.ball(kit.green, s * 0.22, -0.42, 0.15, 0.15, 0, 0.06);
    pen.ball(look.pale, s * 0.22, -0.44, 0.09, 0.09, 0, 0.03);
    pen.disc(look.ink, s * 0.22, -0.43, 0.045);
  }
  pen.arc(deep(look, kit.green, 0.7), 0.04, 0, -0.26, 0.2, 0.4, 2.74);
};
/** A child in a raincoat crouches at the kerb and lets a boat go */
const launcher: Thing = (pen, kit, own) => {
  const { look } = pen;
  const skin = pick(look.skins, own[0]);
  const coat = distinct(skin, [own[1] < 0.3 ? kit.gold : pick(look.brights, own[2]), kit.gold], 70);
  const boot = distinct(coat, [kit.red, kit.blue, look.ink], 90);
  pen.disc(withAlpha(look.ink, 0.26), 0, 0, 0.44, 0.07);
  for (const x of [-0.06, 0.1]) {
    pen.limb(deep(look, kit.blue, 0.1), [[-0.12, -0.3], [x + 0.14, -0.36], [x + 0.06, -0.14]], [0.09, 0.08, 0.06]);
    pen.box(boot, x - 0.02, -0.2, 0.14, 0.2, 0.03);
    pen.form(boot, (c) => c.roundRect(x - 0.02, -0.09, 0.23, 0.09, [0.04, 0.07, 0.02, 0.02]));
  }
  pen.blob(coat, [[-0.34, -0.16], [-0.3, -0.42], [-0.16, -0.62], [0.08, -0.66], [0.2, -0.5], [0.16, -0.3], [0.04, -0.2], [-0.14, -0.08]]);
  pen.curve(deep(look, coat, 0.35), 0.016, [[-0.24, -0.2], [-0.12, -0.34], [0.06, -0.4]]);
  // Face in the hood
  pen.ball(coat, 0.13, -0.8, 0.2, 0.2);
  pen.ball(skin, 0.19, -0.79, 0.135, 0.15);
  pen.form(pick(look.hairs, own[3]), (c) => {
    c.moveTo(0.08, -0.82);
    c.quadraticCurveTo(0.12, -0.97, 0.3, -0.88);
    c.quadraticCurveTo(0.2, -0.86, 0.08, -0.82);
  }, 0);
  for (const x of [0.2, 0.28]) pen.disc(look.ink, x, -0.78, 0.016, 0.02);
  pen.disc(near(look, 8, 0.6), 0.16, -0.74, 0.024, 0.017);
  pen.arc(look.ink, 0.013, 0.24, -0.74, 0.035, 0.2, 2.6);
  // One arm down to the water
  const hand: Dot = [0.52, -0.06];
  pen.limb(skin, [[0.06, -0.52], [0.34, -0.36], hand], [0.06, 0.05, 0.035]);
  pen.limb(coat, [[0.04, -0.54], [0.32, -0.38], [0.44, -0.18]], [0.085, 0.075, 0.07]);
  pen.ball(skin, hand[0], hand[1], 0.05, 0.045);
  pen.stroke(skin, 0.026, (c) => {
    for (const t of [-0.05, -0.015, 0.02, 0.055]) {
      c.moveTo(hand[0] + 0.01, hand[1] + t * 0.4);
      c.lineTo(hand[0] + 0.085, hand[1] + 0.02 + t);
    }
  });
};
const umbrella: Thing = (pen, kit, own) => {
  const { look } = pen;
  const [one, two] = [pick(look.brights, own[0]), distinct(pick(look.brights, own[0]), [pick(look.brights, own[1]), look.pale], 80)];
  pen.disc(withAlpha(look.ink, 0.26), 0.05, -0.02, 0.66, 0.1);
  pen.at(-0.05, -0.42, 1, (p) => {
    p.line(near(look, 30, 0.42), 0.045, [0, 0], [0.62, 0.2]);
    p.curve(near(look, 30, 0.42), 0.055, [[0.6, 0.2], [0.72, 0.22], [0.74, 0.34], [0.64, 0.36]]);
    const rim: Dot[] = [[0.18, -0.52], [0.24, -0.22], [0.16, 0.06], [0.0, 0.3], [-0.2, 0.42]];
    for (let i = 0; i < 4; i++) p.form(i % 2 ? two : one, (c) => {
      c.moveTo(-0.44, -0.2);
      c.quadraticCurveTo(mix(-0.2, -0.46, i / 3), mix(-0.62, 0.1, i / 3), ...rim[i]);
      c.quadraticCurveTo((rim[i][0] + rim[i + 1][0]) / 2 - 0.07, (rim[i][1] + rim[i + 1][1]) / 2 - 0.02, ...rim[i + 1]);
      c.quadraticCurveTo(mix(-0.28, -0.52, i / 3), mix(-0.36, 0.24, i / 3), -0.44, -0.2);
    });
    p.ball(kit.brown, -0.47, -0.21, 0.035);
  });
};
const autumnLeaf: Thing = (pen, kit, own) => {
  const { look } = pen;
  const color = [kit.red, kit.gold, near(look, 24, 0.58), kit.green][Math.floor(own[0] * 4)];
  pen.at(0, -0.2, 0.62, (p) => {
    const maple: Dot[] = [];
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i - 2) * 0.95;
      const long = [0.62, 0.88, 1, 0.88, 0.62][i];
      maple.push(polar(0.36, a - 0.46), polar(long * 0.72, a - 0.2), polar(long, a), polar(long * 0.72, a + 0.2));
    }
    maple.push(polar(0.36, Math.PI / 2 - 0.9), [0, 0.22], polar(0.36, Math.PI / 2 + 0.9));
    p.line(deep(look, color, 0.4), 0.06, [0, 0.1], [0.06, 0.66]);
    p.poly(color, maple, 0.05);
    p.stroke(deep(look, color, 0.4), 0.032, (c) => {
      for (let i = 0; i < 5; i++) {
        c.moveTo(0, 0.12);
        c.lineTo(...polar([0.44, 0.62, 0.74, 0.62, 0.44][i], -Math.PI / 2 + (i - 2) * 0.95));
      }
    });
  }, own[1] * TAU);
};
const wanderingSnail: Thing = (pen, kit, own) => {
  pen.disc(withAlpha(pen.look.ink, 0.22), 0, 0.02, 0.6, 0.07);
  snailPilot(pen, kit, own);
};
const grass: Thing = (pen, kit) => {
  for (const t of [-0.8, -0.4, 0, 0.4, 0.8]) pen.at(0, 0, 1, (p) => p.poly(t % 0.8 ? kit.green : light(p.look, kit.green, 0.2), [[-0.1, 0], [0.05, -0.8 + Math.abs(t) * 0.25], [0.1, 0]]), t);
};
/** Ants carry a fold of paper for the next boat */
const porters: Thing = (pen, kit, own) => {
  const { look } = pen;
  for (const x of [-0.42, 0.02, 0.44]) pen.at(x, 0, 0.52, (p) => ant(p, kit, own));
  pen.at(0.06, -0.5, 0.86, (p) => {
    p.poly(look.pale, [[-0.62, -0.02], [-0.3, -0.24], [0.3, -0.24], [0.62, -0.02], [0.3, 0.04], [-0.3, 0.04]], 0.03);
    p.poly(deep(look, look.pale, 0.2), [[-0.24, -0.02], [0, -0.46], [0.24, -0.02]], 0.03);
    p.facet(look.pale, [-0.22, -0.03], [0, -0.44], [0, -0.03]);
  }, -0.04);
};
const THINGS: readonly [Thing, number][] = [
  [autumnLeaf, 0.1], [boots, 0.19], [porters, 0.16], [grass, 0.06], [launcher, 0.34], [autumnLeaf, 0.085], [umbrella, 0.23], [wanderingSnail, 0.1], [grass, 0.055], [autumnLeaf, 0.095],
];

// scheme-mode: semantic — bg tints the paving, a blue or the strongest hue is the water, all hues print the papers
export const paperBoatGutters: PatternGenerator = {
  name: 'paper-boat-gutters',
  displayName: 'Paper Boat Gutters',
  description:
    'Paper boats folded from newspaper, squared sheets, gift wrap and one big town map race down rainy street gutters, over drains, round stones and under twig bridges, with ant captains, a snail pilot, leaf sails and a child in a raincoat.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const rain = getParam(options, paramDefs, 'rain');
    const crews = getParam(options, paramDefs, 'crews');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 8);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const water = single ? lerpColor(bg, night ? pale : ink, night ? 0.34 : 0.62) : near(look, 205, night ? 0.42 : 0.42);
    const flags = night ? lerpColor(bg, pale, 0.16) : lerpColor(lerpColor(pale, ink, 0.2), near(look, 40, 0.7), 0.16);
    const road = night ? lerpColor(bg, pale, 0.07) : lerpColor(lerpColor(pale, ink, 0.44), water, 0.16);
    const kit: Kit = { red: near(look, 4, night ? 0.56 : 0.48), gold: near(look, 48, 0.78), green: near(look, 125, night ? 0.6 : 0.5), brown: near(look, 25, night ? 0.5 : 0.34), blue: near(look, 220, night ? 0.46 : 0.36) };

    // The street shrinks more slowly than the control grows and stops at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 72));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0035);
    pen.flat(road, -w, -h, w * 2, h * 2);

    // ── Gutters run down one slope, one below the other
    const flow = scene[0] < 0.5 ? 1 : -1;
    const slope = flow * (0.07 + scene[1] * 0.13);
    const [wave, wave2] = [scene[2] * TAU, scene[3] * TAU];
    const pace = 0.5;
    const shift = (scene[4] - 0.5) * pace;
    const deepness = 0.205;
    const lip = 0.032;
    const paving = 0.2;
    const bend = (x: number) => shift + slope * x + Math.sin(x * 2.3 + wave) * 0.042 + Math.sin(x * 5.1 + wave2) * 0.01;
    const lean = (x: number) => Math.atan(slope + Math.cos(x * 2.3 + wave) * 0.097);
    const reach = Math.abs(slope) * w + 0.08;
    const paperStart = Math.floor(scene[5] * PAPERS.length);
    const step = 0.05;
    const strip = (top: number, from: number, to: number) => (c: Ctx) => {
      for (let x = -w - step; x < w + step; x += step) c.lineTo(x, bend(x) + top + from);
      c.lineTo(w + step, bend(w + step) + top + from);
      for (let x = w + step; x > -w - step; x -= step) c.lineTo(x, bend(x) + top + to);
      c.lineTo(-w - step, bend(-w - step) + top + to);
      c.closePath();
    };
    const edge = (top: number, y: number) => (c: Ctx) => {
      for (let x = -w - step; x < w + step * 2; x += step) c.lineTo(x, bend(x) + top + y);
    };

    for (let row = Math.floor((-h - reach - shift) / pace) - 1; row * pace + shift - reach < h + paving + 0.35; row++) {
      /** y of the water's upper edge */
      const top = row * pace;
      const seen = (x: number, margin: number) => {
        const y = bend(x) + top;
        return y > -h - margin - deepness && y < h + margin + 0.3;
      };

      // ── Road with setts below the water
      const sett = 0.062;
      for (let k = Math.floor(-w / sett) - 1; k * sett < w + sett; k++) {
        if (!seen(k * sett, 0.1)) continue;
        for (let i = 0; i < 2; i++) {
          const own = rolls(place(1, row, k, i), 3);
          const x = (k + (i % 2) * 0.5) * sett;
          const y = bend(x) + top + deepness + 0.026 + i * 0.042;
          pen.at(x, y, 1, (p) => p.form(own[0] < 0.5 ? light(look, road, 0.05 + own[1] * 0.1) : deep(look, road, own[1] * 0.12), (c) => c.roundRect(-sett * 0.46, -0.018, sett * 0.92, 0.037, 0.012), 0.004, deep(look, road, 0.35)), lean(x));
        }
      }

      // ── Pavement above it
      pen.form(flags, strip(top, -paving - lip, -lip), 0);
      const course = paving / 3;
      const slab = 0.15;
      for (let i = 0; i < 3; i++) for (let k = Math.floor(-w / slab) - 2; k * slab < w + slab; k++) {
        const x0 = (k + (i % 2) * 0.5) * slab;
        if (!seen(x0, 0.35)) continue;
        const own = rolls(place(2, row, k, i), 4);
        const [y0, y1] = [top - paving - lip + i * course, top - paving - lip + (i + 1) * course];
        const stone = own[0] < 0.5 ? light(look, flags, own[1] * (night ? 0.1 : 0.42)) : deep(look, flags, own[1] * 0.1);
        pen.form(stone, (c) => {
          c.moveTo(x0, bend(x0) + y0);
          c.lineTo(x0 + slab, bend(x0 + slab) + y0);
          c.lineTo(x0 + slab - 0.014, bend(x0 + slab) + y1);
          c.lineTo(x0 - 0.014, bend(x0) + y1);
          c.closePath();
        }, 0.004, deep(look, flags, 0.28));
        // Wet shine
        if (own[2] < 0.2 + rain * 0.5) pen.disc(withAlpha(night ? pale : light(look, water, 0.6), night ? 0.1 : 0.42), x0 + slab * (0.3 + own[3] * 0.3), bend(x0 + slab * 0.5) + mix(y0, y1, 0.5), 0.03 + own[3] * 0.02, 0.009, lean(x0));
      }
      // Kerb: a pale edge and a dark face
      pen.form(light(look, flags, night ? 0.22 : 0.6), strip(top, -lip - 0.026, -lip), 0);
      pen.form(deep(look, flags, 0.5), strip(top, -lip, 0.004), 0);
      pen.stroke(deep(look, flags, 0.35), 0.005, (c) => {
        for (let k = Math.floor(-w / 0.21) - 1; k * 0.21 < w + 0.21; k++) {
          c.moveTo(k * 0.21, bend(k * 0.21) + top - lip - 0.026);
          c.lineTo(k * 0.21, bend(k * 0.21) + top);
        }
      });

      // ── Water
      pen.form(water, strip(top, 0, deepness), 0);
      pen.form(withAlpha(ink, 0.2), strip(top, 0, 0.022), 0);
      pen.form(withAlpha(pale, night ? 0.08 : 0.13), strip(top, deepness * 0.42, deepness * 0.8), 0);
      interface Rock {
        x: number;
        y: number;
        r: number;
        own: readonly number[];
      }
      const rocks: Rock[] = [];
      const lattice = 0.62;
      const drains: number[] = [];
      const bridges: { x: number; own: readonly number[] }[] = [];
      for (let k = Math.floor(-w / lattice) - 1; k * lattice < w + lattice; k++) {
        const own = rolls(place(3, row, k), 14);
        const x = (k + 0.2 + own[0] * 0.5) * lattice;
        if (own[1] < 0.42) for (let i = 0; i < 2 + Math.floor(own[2] * 2); i++) rocks.push({ x: x + (i - 0.8) * 0.055 + own[3 + i] * 0.02, y: deepness * (0.2 + ((own[6] + i * 0.41) % 1) * 0.62), r: 0.017 + own[7 + i] * 0.014, own: own.slice(9) });
        else if (own[1] < 0.66) drains.push(x);
        else if (own[1] < 0.9) bridges.push({ x, own: own.slice(3) });
      }
      /** The water makes way for stones */
      const push = (x: number, y: number) => {
        let by = 0;
        for (const rock of rocks) {
          const away = (x - rock.x) / (rock.r * 1.7);
          if (Math.abs(away) > 3) continue;
          const side = y - rock.y;
          by += (side < 0 ? -1 : 1) * rock.r * 1.25 * Math.exp(-away * away) * Math.exp(-((side / (rock.r * 2.4)) ** 2));
        }
        return by;
      };
      for (const x of drains) {
        // A grate at the bottom of the gutter
        const iron = night ? lerpColor(ink, pale, 0.36) : lerpColor(ink, water, 0.25);
        const y = (dx: number, dy: number): Dot => [x + dx - dy * 0.2, bend(x + dx) + top + dy];
        pen.poly(iron, [y(-0.12, 0.05), y(0.12, 0.05), y(0.12, deepness - 0.025), y(-0.12, deepness - 0.025)], 0.006);
        for (let i = 0; i < 7; i++) {
          const dx = -0.098 + i * 0.031;
          pen.poly(deep(look, ink, 0), [y(dx, 0.065), y(dx + 0.017, 0.065), y(dx + 0.017, deepness - 0.04), y(dx, deepness - 0.04)], 0);
          pen.line(light(look, iron, 0.3), 0.003, y(dx + 0.02, 0.065), y(dx + 0.02, deepness - 0.04));
        }
        pen.stroke(light(look, water, 0.6), 0.005, (c) => {
          for (let i = 0; i < 6; i++) {
            const dx = -0.09 + i * 0.031;
            c.moveTo(...y(dx - 0.02, 0.05 + (i % 3) * 0.04));
            c.quadraticCurveTo(...y(dx + 0.01, 0.055 + (i % 3) * 0.04), ...y(dx + 0.012, 0.085 + (i % 3) * 0.04));
          }
        });
      }
      for (const [layer, color] of [light(look, water, 0.3), light(look, water, 0.72)].entries()) pen.stroke(color, layer ? 0.0042 : 0.007, (c) => {
        for (let i = 0; i < 7; i++) {
          const y = deepness * ((i + 0.6 + layer * 0.35) / 7.4);
          for (let k = Math.floor(-w / 0.2) - 1; k * 0.2 < w + 0.2; k++) {
            if (!seen(k * 0.2, 0.05)) continue;
            const own = rolls(place(4 + layer, row, k, i), 3);
            if (own[2] < (layer ? 0.5 : 0.25)) continue;
            const [from, long] = [(k + own[0] * 0.6) * 0.2, 0.05 + own[1] * (layer ? 0.08 : 0.13)];
            for (let s = 0; s <= 5; s++) {
              const x = from + (s / 5) * long;
              c[s ? 'lineTo' : 'moveTo'](x, bend(x) + top + y + push(x, y));
            }
          }
        }
      });
      pen.stroke(light(look, water, 0.8), 0.006, edge(top, 0.004));
      pen.stroke(light(look, water, 0.8), 0.007, edge(top, deepness - 0.002));
      for (const { x, y, r, own } of rocks) pen.at(x, bend(x) + top + y, r, (p) => {
        const stone = lerpColor(lerpColor(ink, pale, 0.4 + own[0] * 0.25), near(look, 30, 0.6), 0.15);
        // Foam in front, a wake behind
        p.stroke(light(look, water, 0.88), 0.2, (c) => {
          c.moveTo(flow * 2.6, 0.95);
          c.quadraticCurveTo(-flow * 0.8, 1.15, -flow * 1.3, 0.1);
          c.quadraticCurveTo(-flow * 1.0, -0.9, flow * 0.6, -0.75);
          c.moveTo(flow * 1.5, 0.3);
          c.lineTo(flow * 2.9, 0.36);
        });
        p.blob(stone, [[-1, 0.2], [-0.8, -0.5], [-0.1, -0.86], [0.7, -0.6], [1.04, 0.1], [0.5, 0.56], [-0.5, 0.6]], 0.16);
        p.blob(light(look, stone, 0.4), [[-0.7, -0.3], [-0.1, -0.66], [0.4, -0.5], [-0.1, -0.3]], 0);
      });

      // ── Boats
      const length = 0.29 * boatSize;
      const pitch = 0.385;
      const fleet: { x: number; y: number; k: number; own: readonly number[] }[] = [];
      const offset = place(6, row)();
      for (let k = Math.floor(-w / pitch) - 2; (k - 1) * pitch < w + pitch; k++) {
        const own = rolls(place(7, row, k), 26);
        const x = (k + offset + (own[0] - 0.5) * 0.3) * pitch;
        if (!seen(x, 0.5)) continue;
        fleet.push({ x, y: bend(x) + top + deepness * (0.42 + ((k % 2) + 2) % 2 * 0.26 + own[1] * 0.16), k, own });
      }
      fleet.sort((a, b) => a.y - b.y);
      for (const { x, y, k, own } of fleet) {
        const number = k * 5 + row * 3 + paperStart;
        const big = (((k + row * 3) % 7) + 7) % 7 === 3;
        const paper = big ? townMap : PAPERS[((number % PAPERS.length) + PAPERS.length) % PAPERS.length];
        const tinted = own[2] < 0.42;
        const hue = pick(brights, own[3]);
        const base = big ? light(look, near(look, 45, 0.84), 0.45) : single ? (tinted ? lerpColor(ink, pale, 0.12) : light(look, hue, 0.92)) : tinted ? light(look, hue, 0.08) : light(look, hue, 0.9);
        const sheet: Sheet = {
          base,
          one: big ? near(look, 20, 0.62) : distinct(base, [tinted ? pale : hue, pick(brights, own[4]), ink], 100),
          two: big ? kit.red : distinct(base, [pick(brights, own[5]), kit.red, ink, pale], 100),
        };
        const newspaper = paper === PAPERS[1];
        if (newspaper) Object.assign(sheet, { base: lerpColor(pale, ink, 0.05), one: lerpColor(pale, ink, 0.5), two: lerpColor(pale, ink, 0.72) });
        const form = big ? 'classic' : own[6] < 0.5 ? 'classic' : own[6] < 0.68 ? 'leaf' : own[6] < 0.84 ? 'twin' : 'tall';
        const crew = own[7] < crews * 1.02 || big;
        const sailor = SAILORS[(((k * 3 + row) % SAILORS.length) + SAILORS.length) % SAILORS.length];
        const mate = SAILORS[(((k * 3 + row + 5) % SAILORS.length) + SAILORS.length) % SAILORS.length];
        const size = length * (big ? 1.5 : 0.92 + own[8] * 0.16);
        pen.at(x, y + (big ? 0.012 : 0), size, (p) => drawBoat(p, {
          paper, sheet, form, own: own.slice(9), flag: distinct(base, [pick(brights, own[10]), kit.red], 70), leaf: [kit.green, kit.gold, kit.red][Math.floor(own[11] * 3)],
          sailor: crew ? (q) => sailor(q, kit, own.slice(12)) : null,
          mate: crew && own[9] < crews * 0.55 && form !== 'twin' ? (q) => mate(q, kit, own.slice(16)) : null,
        }, water), lean(x) * 0.8 + (own[20] - 0.5) * 0.12, flow < 0, 0.014);
      }

      // ── Twig bridges with ants
      for (const { x, own } of bridges) {
        const bark = near(look, 26, night ? 0.5 : 0.36);
        const at = (dx: number, t: number): Dot => [x + dx + (t - 0.5) * 0.24 * flow, bend(x + dx + (t - 0.5) * 0.24 * flow) + top + mix(-0.05, deepness + 0.05, t) - Math.sin(t * Math.PI) * 0.1 + dx * 0.25];
        pen.form(withAlpha(ink, 0.24), (c) => {
          for (const [dx, t] of [[-0.05, 0.1], [0.05, 0.1], [0.05, 0.96], [-0.05, 0.96]]) {
            const spot = x + dx + 0.03 + (t - 0.5) * 0.24 * flow;
            c.lineTo(spot, bend(spot) + top + mix(0, deepness, t));
          }
          c.closePath();
        }, 0);
        // Four long twigs, tied with grass, still with some leaves on them
        for (let i = 0; i < 4; i++) {
          const dx = -0.045 + i * 0.03;
          const [from, to] = [-0.1 + own[i] * 0.12, 1.1 - own[i + 3] * 0.12];
          const wood = [bark, light(look, bark, 0.32), deep(look, bark, 0.22), light(look, bark, 0.16)][i];
          const stem = [0, 0.33, 0.66, 1].map((t, j): Dot => at(dx + (own[(i + j) % 7] - 0.5) * 0.014, mix(from, to, t)));
          for (const j of [0, 1]) {
            const [bx, by] = stem[j + 1];
            const reachOut = (i < 2 ? -1 : 1) * (0.05 + own[(i + j) % 6] * 0.03);
            if ((i + j) % 2) continue;
            pen.limb(wood, [[bx, by], [bx + reachOut * 0.6, by - 0.012], [bx + reachOut, by - 0.034]], [0.006, 0.005, 0.003]);
            pen.at(bx + reachOut, by - 0.034, 0.034, (p) => p.blob([kit.green, kit.gold, kit.red][(i + j) % 3], [[0, 0], [0.3, -0.42], [0.9, -0.56], [1.1, -0.3], [0.7, 0.06]], 0.1), 0, reachOut < 0);
          }
          pen.limb(wood, stem, [0.0075, 0.0125, 0.0115, 0.0065]);
          pen.curve(light(look, wood, 0.35), 0.003, stem.map(([px, py]): Dot => [px - 0.004, py]));
        }
        for (const t of [0.16, 0.86]) for (const more of [0, 0.03, 0.06]) pen.curve(kit.green, 0.0075, [at(-0.062, t + more), at(0, t + more - 0.012), at(0.062, t + more + 0.01)]);
        for (const [i, t] of [0.2, 0.52, 0.84].entries()) {
          const [ax, ay] = at(0, t);
          pen.at(ax, ay + 0.004, 0.062, (p) => {
            ant(p, kit, [0.2]);
            p.ball(pick([kit.gold, pale, kit.red], own[i]), 0.36, -0.66, 0.15, 0.12, 0, 0.04);
          }, 0, flow > 0, 0.05);
        }
      }

      // ── On the pavement
      const spread = 0.27;
      for (let k = Math.floor(-w / spread) - 1; k * spread < w + spread; k++) {
        const own = rolls(place(8, row, k), 10);
        const x = (k + 0.2 + own[0] * 0.6) * spread;
        if (!seen(x, 0.45)) continue;
        const [thing, size] = THINGS[(((k * 3 + row * 4 + Math.floor(own[1] * 2)) % THINGS.length) + THINGS.length) % THINGS.length];
        const y = bend(x) + top - lip - (thing === launcher ? 0.012 : 0.03 + own[2] * 0.09);
        pen.at(x, y, size, (p) => thing(p, kit, own.slice(3)), 0, thing === launcher ? flow < 0 : own[9] < 0.5, 0.0035 / size);
      }

      // ── Rings and splashes
      const drop = 0.13;
      for (let k = Math.floor(-w / drop) - 1; k * drop < w + drop; k++) {
        if (!seen(k * drop, 0.05)) continue;
        for (let i = 0; i < 4; i++) {
          const own = rolls(place(9, row, k, i), 5);
          if (own[0] > rain * 0.85) continue;
          const x = (k + own[1]) * drop;
          if (i < 2) {
            const y = bend(x) + top + deepness * (0.12 + own[2] * 0.78);
            pen.stroke(withAlpha(light(look, water, 0.85), 0.9), 0.0032, (c) => {
              for (const r of [0.009 + own[3] * 0.008, 0.021 + own[3] * 0.012]) {
                c.moveTo(x + r, y);
                c.ellipse(x, y, r, r * 0.42, 0, 0, TAU);
              }
            });
          } else {
            const y = bend(x) + top - lip - 0.012 - own[2] * (paving - 0.02);
            pen.stroke(withAlpha(night ? pale : light(look, water, 0.45), 0.85), 0.0038, (c) => {
              c.moveTo(x + 0.013, y);
              c.ellipse(x, y, 0.013, 0.005, 0, 0, TAU);
              for (const [dx, dy] of [[-0.014, -0.014], [0, -0.022], [0.014, -0.014]]) {
                c.moveTo(x + dx * 0.6, y - 0.005);
                c.lineTo(x + dx, y + dy);
              }
            });
          }
        }
      }
    }

    // ── Rain falls over everything
    const streak = 0.11;
    const pour = (rain / 0.6) ** 1.9;
    for (const [layer, [long, alpha]] of ([[0.055, night ? 0.36 : 0.5], [0.095, night ? 0.55 : 0.8]] as const).entries()) pen.stroke(withAlpha(night ? pale : light(look, water, 0.78), alpha), (layer ? 0.0045 : 0.003) * (0.35 + rain * 1.1), (c) => {
      for (let row = Math.floor(-h / streak) - 1; row * streak < h + streak; row++) for (let k = Math.floor(-w / streak) - 1; k * streak < w + streak; k++) {
        const own = rolls(place(10 + layer, row, k), 4);
        if (own[0] > pour * (layer ? 0.19 : 0.31)) continue;
        const [x, y] = [(k + own[1]) * streak, (row + own[2]) * streak];
        const size = long * (0.3 + own[3] * 0.4 + rain * 0.95);
        c.moveTo(x, y);
        c.lineTo(x - size * 0.26, y + size);
      }
    });
    ctx.restore();
  },
};
