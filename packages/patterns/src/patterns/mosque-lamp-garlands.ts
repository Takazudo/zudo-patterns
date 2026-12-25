import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lampSize', label: 'Lamp Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament (plain to rich)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'light', label: 'Light', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mod = (value: number, by: number) => ((value % by) + by) % by;
const lightness = (color: string) => contrastRatio(color, '#000000');
const polar = (r: number, angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];

/** Width of one arch in shorter picture sides, and height of a storey in arches */
const BAY = 0.41;
const STOREY = 1.62;

// ── Colours ─────────────────────────────────────────────────────────────────

interface Look {
  ink: string;
  pale: string;
  night: boolean;
  /** Glass and enamel, never empty */
  brights: string[];
  gold: string;
  wall: string;
  star: string;
  cross: string;
  /** The dim room behind the arches */
  deep: string;
  stone: string;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const single = new Set(fgColors).size === 1;
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const brights = single ? [0.42, 0.62, 0.24].map((by) => lerpColor(ink, pale, by)) : strong;
  const blue = single ? lerpColor(ink, pale, 0.2) : nearestHue(strong, 215);
  const green = single ? lerpColor(ink, pale, 0.4) : nearestHue(withoutColor(strong, blue), 160);
  return {
    ink,
    pale,
    night,
    brights,
    gold: single ? lerpColor(ink, pale, 0.78) : lerpColor(nearestHue(strong, 42), pale, 0.15),
    wall: night ? lerpColor(ink, blue, 0.32) : lerpColor(pale, blue, single ? 0.1 : 0.14),
    star: night ? lerpColor(ink, blue, 0.78) : lerpColor(blue, pale, single ? 0.55 : 0.28),
    cross: night ? lerpColor(ink, green, 0.55) : lerpColor(green, pale, single ? 0.42 : 0.4),
    deep: night ? lerpColor(ink, blue, 0.1) : lerpColor(ink, blue, 0.3),
    stone: night ? lerpColor(ink, pale, 0.5) : lerpColor(pale, ink, 0.1),
  };
}

// ── Drawing tools ───────────────────────────────────────────────────────────

class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit */
    readonly pixel: number,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(size, size);
    draw(new Pen(ctx, look, pixel * size));
    ctx.restore();
  }
  fill(color: string | CanvasGradient, trace: (ctx: Ctx) => void) {
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void, least = 0.8) {
    const { ctx, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(width, least / pixel);
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  /** Fill with a dark line around it */
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, width = 0.012) {
    this.stroke(this.look.ink, width * 2, trace, 1.8);
    this.fill(color, trace);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx) {
    this.fill(color, (c) => c.ellipse(x, y, rx, ry, 0, 0, TAU));
  }
  ring(color: string, x: number, y: number, r: number, width: number) {
    this.stroke(this.look.ink, width * 1.7, (c) => c.arc(x, y, r, 0, TAU), 1.8);
    this.stroke(color, width, (c) => c.arc(x, y, r, 0, TAU));
  }
}

const poly = (points: readonly Dot[]) => (c: Ctx) => {
  points.forEach((point, i) => (i === 0 ? c.moveTo(...point) : c.lineTo(...point)));
  c.closePath();
};
const line = (points: readonly Dot[]) => (c: Ctx) => points.forEach((point, i) => (i === 0 ? c.moveTo(...point) : c.lineTo(...point)));
const starDots = (x: number, y: number, count: number, r: number, inner: number, turn = -Math.PI / 2): Dot[] =>
  Array.from({ length: count * 2 }, (_, i): Dot => {
    const [dx, dy] = polar(i % 2 ? inner : r, turn + (i / count) * Math.PI);
    return [x + dx, y + dy];
  });

/** Links along a line of points, one flat and one on edge by turns */
function drawChain(pen: Pen, points: readonly Dot[], size: number) {
  const { look, ctx } = pen;
  const link = Math.max(size, 3.4 / pen.pixel);
  let left = 0;
  let index = 0;
  pen.stroke(look.ink, link * 0.62, line(points), 1.6);
  if (link * pen.pixel < 6) {
    pen.stroke(look.gold, link * 0.26, line(points), 0.9);
    return;
  }
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (; left < long; left += link * 0.82) {
      const t = left / long;
      ctx.save();
      ctx.translate(mix(a[0], b[0], t), mix(a[1], b[1], t));
      ctx.rotate(angle);
      if (index++ % 2) pen.stroke(look.gold, link * 0.2, (c) => c.ellipse(0, 0, link * 0.5, link * 0.27, 0, 0, TAU));
      else pen.stroke(look.gold, link * 0.24, line([[-link * 0.42, 0], [link * 0.42, 0]]));
      ctx.restore();
    }
    left -= long;
  }
}

// ── Glass turned on a wheel, seen a little from below ───────────────────────

const SAG = 0.2;

interface Band {
  from: number;
  to: number;
  kind: number;
  /** Enamel behind the ornament, or clear glass */
  enamel: boolean;
}

interface Form {
  /** Radius and height, from the top at -0.5 down to 0.5 */
  profile: readonly Dot[];
  /** Flat sides instead of a round body */
  sides?: number;
  bands: readonly Band[];
  /** Height at which the chains are fixed */
  hold: number;
  /** Open at the top */
  open?: boolean;
  under?: 'drop' | 'foot' | 'tassel';
  extra?: (pen: Pen, colors: Glass) => void;
}

interface Glass {
  body: string;
  enamel: string;
  mark: string;
}

const LEAVES = 0;
const STARS = 1;
const KNOT = 2;
const SCROLL = 3;
const ARCHES = 4;
const NET = 5;
const PEARLS = 6;
const PETALS = 7;

const band = (from: number, to: number, kind: number, enamel = false): Band => ({ from, to, kind, enamel });

const FORMS: readonly Form[] = [
  // The classic lamp with its wide neck
  {
    profile: [[0.27, -0.5], [0.18, -0.24], [0.17, -0.17], [0.3, -0.05], [0.37, 0.08], [0.31, 0.24], [0.14, 0.38], [0.11, 0.42], [0.19, 0.5]],
    bands: [band(-0.46, -0.25, LEAVES, true), band(-0.13, -0.02, PEARLS), band(0.0, 0.17, STARS, true), band(0.2, 0.34, PETALS)],
    hold: -0.05,
    open: true,
    under: 'foot',
  },
  // Globe
  {
    profile: [[0.1, -0.5], [0.12, -0.42], [0.09, -0.36], [0.28, -0.24], [0.38, 0.0], [0.3, 0.26], [0.1, 0.4], [0.05, 0.44]],
    bands: [band(-0.27, -0.15, SCROLL), band(-0.12, 0.11, KNOT, true), band(0.14, 0.32, PETALS)],
    hold: -0.37,
    under: 'tassel',
  },
  // Six-sided lantern
  {
    profile: [[0.05, -0.52], [0.13, -0.42], [0.25, -0.3], [0.3, -0.27], [0.26, -0.24], [0.26, 0.2], [0.3, 0.23], [0.22, 0.32], [0.08, 0.44]],
    sides: 6,
    bands: [band(-0.4, -0.29, PETALS, true), band(-0.21, 0.17, ARCHES), band(0.24, 0.38, NET, true)],
    hold: -0.42,
    under: 'drop',
  },
  // Tulip cup
  {
    profile: [[0.34, -0.44], [0.29, -0.28], [0.31, -0.1], [0.33, 0.06], [0.26, 0.26], [0.08, 0.4], [0.05, 0.46]],
    bands: [band(-0.4, -0.29, PEARLS, true), band(-0.24, 0.02, ARCHES, true), band(0.05, 0.28, LEAVES)],
    hold: -0.36,
    open: true,
    under: 'drop',
  },
  // Gourd
  {
    profile: [[0.12, -0.52], [0.09, -0.46], [0.2, -0.34], [0.22, -0.24], [0.13, -0.12], [0.24, 0.0], [0.36, 0.16], [0.27, 0.36], [0.1, 0.46]],
    bands: [band(-0.38, -0.2, STARS, true), band(-0.02, 0.06, PEARLS), band(0.08, 0.27, SCROLL, true), band(0.29, 0.41, PETALS)],
    hold: -0.46,
    under: 'drop',
  },
  // Tall cylinder with domed ends
  {
    profile: [[0.06, -0.54], [0.2, -0.42], [0.24, -0.34], [0.24, 0.24], [0.2, 0.36], [0.06, 0.46]],
    bands: [band(-0.43, -0.32, PETALS, true), band(-0.29, -0.11, NET), band(-0.08, 0.08, STARS, true), band(0.11, 0.24, KNOT), band(0.27, 0.41, PETALS, true)],
    hold: -0.44,
    under: 'tassel',
  },
  // Wide bowl with small cups on its rim
  {
    profile: [[0.46, -0.16], [0.47, -0.1], [0.42, 0.04], [0.26, 0.18], [0.1, 0.26], [0.06, 0.32]],
    bands: [band(-0.13, 0.0, SCROLL, true), band(0.03, 0.2, PETALS)],
    hold: -0.14,
    open: true,
    under: 'tassel',
    extra: (pen, { body }) => {
      for (const x of [-0.36, -0.18, 0, 0.18, 0.36]) {
        const y = -0.19 - Math.sqrt(1 - (x / 0.46) ** 2) * 0.09;
        pen.form(lerpColor(body, pen.look.pale, 0.55), poly([[x - 0.06, y - 0.13], [x + 0.06, y - 0.13], [x + 0.04, y + 0.03], [x - 0.04, y + 0.03]]), 0.008);
        pen.fill(pen.look.gold, (c) => {
          c.moveTo(x, y - 0.27);
          c.quadraticCurveTo(x + 0.055, y - 0.16, x, y - 0.13);
          c.quadraticCurveTo(x - 0.055, y - 0.16, x, y - 0.27);
        });
        pen.ball(pen.look.pale, x, y - 0.165, 0.014, 0.026);
      }
    },
  },
  // Amphora with ears
  {
    profile: [[0.16, -0.5], [0.11, -0.4], [0.11, -0.3], [0.3, -0.14], [0.31, 0.0], [0.2, 0.26], [0.1, 0.38], [0.17, 0.47]],
    bands: [band(-0.46, -0.33, PEARLS, true), band(-0.16, 0.04, LEAVES, true), band(0.07, 0.28, NET)],
    hold: -0.2,
    under: 'foot',
    extra: (pen, { enamel }) => {
      for (const side of [-1, 1]) {
        const ear = (c: Ctx) => {
          c.moveTo(side * 0.13, -0.42);
          c.bezierCurveTo(side * 0.36, -0.5, side * 0.44, -0.24, side * 0.27, -0.15);
        };
        pen.stroke(pen.look.ink, 0.06, ear, 1.8);
        pen.stroke(enamel, 0.036, ear);
      }
    },
  },
  // Onion
  {
    profile: [[0.03, -0.56], [0.06, -0.46], [0.24, -0.26], [0.36, -0.02], [0.32, 0.2], [0.16, 0.34], [0.12, 0.38]],
    bands: [band(-0.36, -0.2, SCROLL), band(-0.17, 0.08, ARCHES, true), band(0.11, 0.26, KNOT)],
    hold: -0.46,
    under: 'tassel',
  },
];

/** The radius at a height, on a smooth line through the profile */
function radiusOf(form: Form): (y: number) => number {
  const { profile, sides } = form;
  return (y) => {
    const n = profile.length;
    let i = 0;
    while (i < n - 2 && y > profile[i + 1][1]) i++;
    const [a, b] = [profile[i], profile[i + 1]];
    const t = Math.max(0, Math.min(1, (y - a[1]) / (b[1] - a[1])));
    if (sides) return mix(a[0], b[0], t);
    const slope = (k: number) => {
      const [p, q] = [profile[Math.max(0, k - 1)], profile[Math.min(n - 1, k + 1)]];
      return (q[0] - p[0]) / (q[1] - p[1]);
    };
    const long = b[1] - a[1];
    const [t2, t3] = [t * t, t * t * t];
    return Math.max(0.02, (2 * t3 - 3 * t2 + 1) * a[0] + (t3 - 2 * t2 + t) * long * slope(i) + (3 * t2 - 2 * t3) * b[0] + (t3 - t2) * long * slope(i + 1));
  };
}

function drawLamp(pen: Pen, form: Form, glass: Glass, spin: number, ornament: number, glow: number) {
  const { ctx, look, pixel } = pen;
  const { ink, pale, gold } = look;
  const radius = radiusOf(form);
  const [top, bottom] = [form.profile[0][1], form.profile[form.profile.length - 1][1]];
  /** From an angle around the lamp and a height to the picture */
  const wrap = (angle: number, y: number): Dot => {
    let [across, near] = [Math.sin(angle), Math.cos(angle)];
    if (form.sides) {
      const step = TAU / form.sides;
      const k = Math.floor(angle / step + 0.5);
      const t = angle / step + 0.5 - k;
      const [a, b] = [(k - 0.5) * step, (k + 0.5) * step];
      [across, near] = [mix(Math.sin(a), Math.sin(b), t), mix(Math.cos(a), Math.cos(b), t)];
    }
    const r = radius(y);
    return [r * across, y - SAG * r * near];
  };
  const level = (y: number, back = false): Dot[] => Array.from({ length: 21 }, (_, i) => wrap((i / 20 - 0.5) * Math.PI * (back ? -1 : 1), y));
  const side = (from: number, to: number): Dot[] => Array.from({ length: 41 }, (_, i): Dot => {
    const y = mix(from, to, i / 40);
    return [radius(y), y];
  });
  const outline: Dot[] = [...level(top), ...side(top, bottom), ...[...level(bottom, true)].map(([x, y]): Dot => [x, 2 * bottom - y]), ...side(bottom, top).map(([x, y]): Dot => [-x, y])];

  if (form.under === 'tassel') {
    const y = bottom + SAG * radius(bottom);
    pen.form(glass.enamel, poly([[-0.03, y + 0.05], [0.03, y + 0.05], [0.055, y + 0.2], [-0.055, y + 0.2]]), 0.008);
    for (const x of [-0.025, 0, 0.025]) pen.stroke(ink, 0.005, line([[x * 0.6, y + 0.08], [x * 1.4, y + 0.19]]));
    pen.form(gold, (c) => c.arc(0, y + 0.03, 0.036, 0, TAU), 0.008);
  } else if (form.under === 'drop') {
    const y = bottom + SAG * radius(bottom);
    pen.form(gold, (c) => {
      c.moveTo(-0.035, y - 0.02);
      c.quadraticCurveTo(-0.06, y + 0.06, 0, y + 0.12);
      c.quadraticCurveTo(0.06, y + 0.06, 0.035, y - 0.02);
      c.closePath();
    }, 0.008);
  }

  // The glass, lit from inside
  const heart = form.profile.reduce((best, [r, y]) => (r > best[0] ? [r, y] : best), [0, 0]);
  const shine = ctx.createRadialGradient(0, heart[1] - 0.04, 0.01, 0, heart[1], 0.52);
  shine.addColorStop(0, lerpColor(glass.body, pale, 0.45 + 0.5 * glow));
  shine.addColorStop(0.42, lerpColor(glass.body, pale, 0.12 + 0.42 * glow));
  shine.addColorStop(1, lerpColor(glass.body, ink, 0.22 - 0.12 * glow));
  pen.stroke(ink, 0.026, poly(outline), 2);
  if (form.open) {
    const r = form.profile[0][0];
    pen.form(lerpColor(glass.body, ink, 0.4), (c) => c.ellipse(0, top, r, r * SAG, 0, 0, TAU), 0.012);
  }
  pen.fill(shine, poly(outline));

  ctx.save();
  ctx.beginPath();
  poly(outline)(ctx);
  ctx.clip();
  if (form.sides) {
    const step = TAU / form.sides;
    pen.fill(withAlpha(ink, 0.16), poly([...side(top, bottom), ...side(bottom, top).map(([, y]): Dot => wrap(step / 2, y))]));
    for (const angle of [-step / 2, step / 2]) pen.stroke(gold, 0.018, line(Array.from({ length: 21 }, (_, i) => wrap(angle, mix(top, bottom, i / 20)))));
  }
  const clear = lerpColor(glass.body, pale, 0.7);
  form.bands.forEach(({ from, to, kind, enamel }, index) => {
    const [high, r] = [to - from, radius((from + to) / 2)];
    if (enamel) pen.fill(withAlpha(glass.enamel, 0.92), poly([...level(from), ...level(to, true)]));
    for (const y of [from, to]) {
      pen.stroke(ink, 0.024, line(level(y)), 0);
      pen.stroke(gold, 0.013, line(level(y)));
    }
    if (index / form.bands.length > ornament * 1.1 && !enamel) return;
    if (high * pixel < 7) return;
    const main = enamel ? clear : glass.enamel;
    const second = enamel ? glass.mark : glass.mark === glass.body ? glass.enamel : glass.mark;
    const wide = [0.72, 0.9, 1.7, 1.6, 0.62, 0.8, 0.9, 0.42][kind] / (0.72 + 0.28 * ornament);
    const count = form.sides ? form.sides * (kind === ARCHES ? 1 : 2) : Math.max(5, Math.round((TAU * r) / (high * wide)));
    const step = TAU / count;
    const at = (cell: number) => ([a, b]: Dot): Dot => wrap((cell + a) * step + (form.sides ? 0 : spin * step), from + b * high);
    const reach = Math.ceil(count / 4) + 1;
    const cells = Array.from({ length: reach * 2 + 1 }, (_, i) => i - reach).filter((cell) => Math.abs((cell + (form.sides ? 0 : spin)) * step) < Math.PI / 2 + step * 0.7);
    const rich = ornament > 0.45 && high * pixel > 11;
    const thin = Math.max(0.011, high * 0.055);
    if (kind === SCROLL || kind === KNOT) {
      const strand = (sign: number, start: number, end: number): Dot[] => {
            const steps = Math.max(8, Math.round((end - start) * (rich ? 22 : 12)));
        return Array.from({ length: steps + 1 }, (_, i): Dot => {
          const a = mix(start, end, i / steps);
          return [a, 0.5 + sign * (kind === KNOT ? 0.3 : 0.22) * Math.sin(a * TAU)];
        });
      };
      const [start, end] = [cells[0] - 0.5, cells[cells.length - 1] + 0.5];
      const map = at(0);
      const draw = (points: readonly Dot[], color: string) => {
        pen.stroke(enamel ? glass.enamel : ink, high * 0.27, line(points.map(map)), 0);
        pen.stroke(color, high * (kind === KNOT ? 0.17 : 0.1), line(points.map(map)));
      };
      if (kind === KNOT) {
        draw(strand(-1, start, end), second);
        draw(strand(1, start, end), main);
        // Every other crossing goes the other way.
        for (const cell of cells) draw(strand(-1, cell + 0.36, cell + 0.64), second);
        if (rich) for (const cell of cells) for (const a of [0.25, 0.75]) pen.fill(gold, poly(starDots(0, 0, 4, 0.13, 0.05).map(([x, y]) => map([cell + a + (x * high) / (r * step), 0.5 + y]))));
      } else {
        pen.stroke(main, thin * 1.3, line(strand(1, start, end).map(map)));
        const ratio = high / (r * step);
        for (const cell of cells) {
          for (const flip of [1, -1]) {
            // Three leaves fill each hollow of the vine.
            const [a, b] = [cell + (flip > 0 ? 0.25 : 0.75), 0.5 + flip * 0.2];
            for (const [lean, long] of [[-0.85, 0.42], [0.85, 0.42], [0, 0.56]]) {
              const [dx, dy] = [Math.sin(lean) * long, -flip * Math.cos(lean) * long];
              const leaf = Array.from({ length: 13 }, (_, i): Dot => {
                const t = i <= 6 ? i / 6 : (12 - i) / 6;
                const bulge = Math.sin(t * Math.PI) * (i <= 6 ? 0.17 : -0.17);
                return map([a + (dx * t - dy * bulge) * ratio, b + dy * t + dx * bulge]);
              });
              pen.fill(lean === 0 ? main : second, poly(leaf));
            }
            if (rich) pen.ball(gold, ...map([a, b + flip * 0.17]), high * 0.06);
          }
        }
      }
      return;
    }
    // Lengths across a cell in band heights, so that stars keep their shape
    const square = high / (r * step);
    for (const cell of cells) {
      const map = at(cell);
      const place = (points: readonly Dot[]) => poly(points.map(([x, y]) => map([x * square, y])));
      if (kind === STARS) {
        pen.fill(main, place(starDots(0, 0.5, 8, 0.44, 0.3)));
        pen.fill(second, place(starDots(0, 0.5, 8, 0.28, 0.17, -Math.PI / 2 + Math.PI / 8)));
        if (rich) {
          pen.fill(gold, place(starDots(0, 0.5, 8, 0.1, 0.08)));
          for (const y of [0.16, 0.84]) pen.fill(second, place(starDots(0.5 / square, y, 4, 0.11, 0.05)));
          pen.fill(main, place(starDots(0.5 / square, 0.5, 4, 0.2, 0.07)));
        }
      } else if (kind === LEAVES) {
        const up = mod(cell, 2) ? 1 : -1;
        const petal = (lean: number, long: number, fat: number): Dot[] => Array.from({ length: 13 }, (_, i): Dot => {
          const t = i <= 6 ? i / 6 : (12 - i) / 6;
          const out = Math.sin(Math.min(1, t * 1.06) * Math.PI) * fat * (i <= 6 ? 1 : -1);
          const [dx, dy] = [Math.sin(lean), -Math.cos(lean)];
          return [dx * t * long - dy * out, 0.5 + up * (-0.42 + -dy * t * long + dx * out)];
        });
        for (const lean of [-1.05, 1.05]) pen.fill(second, place(petal(lean, 0.5, 0.075)));
        for (const lean of [-0.52, 0.52]) pen.fill(main, place(petal(lean, 0.66, 0.09)));
        pen.fill(second, place(petal(0, 0.86, 0.11)));
        if (rich) pen.fill(gold, place(starDots(0, 0.5 - up * 0.34, 6, 0.1, 0.08)));
      } else if (kind === ARCHES) {
        const wideArch = form.sides ? 0.4 / square : 0.38 / square;
        const arch = (k: number): Dot[] => [
          [-wideArch * k, 0.94],
          ...Array.from({ length: 9 }, (_, i): Dot => {
            const t = i / 8;
            return [-wideArch * k * Math.cos((t * Math.PI) / 2) ** 0.8, mix(0.42, 0.08 + 0.12 * (1 - k), Math.sin((t * Math.PI) / 2) ** 1.5)];
          }),
          ...Array.from({ length: 9 }, (_, i): Dot => {
            const t = 1 - i / 8;
            return [wideArch * k * Math.cos((t * Math.PI) / 2) ** 0.8, mix(0.42, 0.08 + 0.12 * (1 - k), Math.sin((t * Math.PI) / 2) ** 1.5)];
          }),
          [wideArch * k, 0.94],
        ];
        pen.fill(second, place(arch(1)));
        pen.fill(enamel ? main : clear, place(arch(0.76)));
        pen.fill(glass.enamel, place(starDots(0, 0.6, 8, 0.15, 0.1)));
        if (rich) {
          pen.fill(gold, place(starDots(0, 0.6, 8, 0.07, 0.05)));
          pen.fill(second, place(starDots(0, 0.84, 4, 0.07, 0.035)));
          pen.fill(second, place(starDots(0, 0.32, 4, 0.08, 0.035)));
        }
      } else if (kind === NET) {
        for (const flip of [0, 1]) pen.stroke(main, thin * 1.3, line(Array.from({ length: 7 }, (_, i) => map([i / 6 - 0.5, flip ? i / 6 : 1 - i / 6]))));
        pen.fill(second, place(starDots(0, 0.14, 4, 0.13, 0.09)));
        pen.fill(second, place(starDots(0, 0.86, 4, 0.13, 0.09)));
        if (rich) pen.fill(gold, place(starDots(0.5 / square, 0.5, 8, 0.17, 0.11)));
      } else if (kind === PEARLS) {
        pen.fill(main, place(starDots(0, 0.5, 10, 0.27, 0.26)));
        if (rich) pen.fill(second, place(starDots(0.5 / square, 0.5, 4, 0.24, 0.1)));
      } else {
        const petal = (k: number): Dot[] => Array.from({ length: 17 }, (_, i): Dot => {
          const t = i <= 8 ? i / 8 : (16 - i) / 8;
          return [((i <= 8 ? -1 : 1) * 0.44 * k * Math.cos((t * Math.PI) / 2) ** 0.7) / square, 0.02 + t * 0.92 * k];
        });
        pen.fill(mod(cell, 2) ? main : second, place(petal(1)));
        if (rich) pen.fill(mod(cell, 2) ? second : clear, place(petal(0.5)));
      }
    }
  });
  const bloom = ctx.createRadialGradient(0, heart[1] - 0.03, 0.02, 0, heart[1], 0.34);
  bloom.addColorStop(0, withAlpha(pale, 0.62 * glow));
  bloom.addColorStop(0.5, withAlpha(pale, 0.2 * glow));
  bloom.addColorStop(1, withAlpha(pale, 0));
  pen.fill(bloom, (c) => c.rect(-0.6, -0.6, 1.2, 1.2));
  // Glints
  pen.stroke(withAlpha(pale, 0.85), 0.02, line(Array.from({ length: 9 }, (_, i) => wrap(-1.02, heart[1] - 0.12 + i * 0.022))));
  pen.stroke(withAlpha(ink, 0.2), 0.06, line(side(top, bottom).map(([x, y]): Dot => [x - 0.02, y])));
  ctx.restore();
  if (form.under === 'foot') pen.stroke(gold, 0.022, line(level(bottom - 0.01).map(([x, y]): Dot => [x, 2 * (bottom - 0.01) - y])));
  if (!form.open) {
    const r = form.profile[0][0];
    pen.form(gold, (c) => c.ellipse(0, top - 0.01, r * 0.9 + 0.02, 0.028, 0, 0, TAU), 0.008);
  } else {
    pen.stroke(gold, 0.018, line(level(top)));
  }
  form.extra?.(pen, glass);
}

/** A lantern like a star with many points */
function drawStarLantern(pen: Pen, glass: Glass, spin: number, ornament: number, glow: number) {
  const { look } = pen;
  const { ink, pale, gold } = look;
  const points = 12;
  const lit = lerpColor(glass.body, pale, 0.25 + 0.5 * glow);
  const turn = -Math.PI / 2;
  pen.stroke(ink, 0.028, poly(starDots(0, 0, points, 0.48, 0.27, turn)), 2);
  for (let i = 0; i < points; i++) {
    const angle = turn + (i / points) * TAU;
    const [tip, left, right] = [polar(0.48, angle), polar(0.27, angle - Math.PI / points), polar(0.27, angle + Math.PI / points)];
    pen.fill(i % 2 ? lit : lerpColor(glass.enamel, pale, 0.18), poly([[0, 0], left, tip]));
    pen.fill(i % 2 ? lerpColor(lit, ink, 0.2) : lerpColor(glass.enamel, ink, 0.12), poly([[0, 0], tip, right]));
    pen.stroke(gold, 0.01, line([[0, 0], tip]));
    if (ornament > 0.35) {
      for (const [r, size] of [[0.33, 0.02], [0.39, 0.014]]) pen.ball(i % 2 ? glass.enamel : pale, ...polar(r, angle), size);
    }
  }
  pen.stroke(gold, 0.012, poly(starDots(0, 0, points, 0.48, 0.27, turn)));
  const inner = starDots(0, 0, 8, 0.27, 0.175, turn + spin * 0.4);
  pen.form(lerpColor(glass.mark, pale, 0.2 + 0.4 * glow), poly(inner), 0.01);
  for (let i = 0; i < 16; i += 2) pen.fill(withAlpha(ink, 0.16), poly([[0, 0], inner[i], inner[i + 1]]));
  pen.form(pale, poly(starDots(0, 0, 8, 0.13, 0.085, turn + spin * 0.4)), 0.008);
  pen.fill(gold, poly(starDots(0, 0, 8, 0.065, 0.045, turn)));
  pen.form(gold, (c) => c.arc(0, -0.49, 0.036, 0, TAU), 0.008);
  pen.form(gold, (c) => c.arc(0, 0.49, 0.03, 0, TAU), 0.008);
}

/** Ornament of light that a lamp throws around itself */
function throwLight(pen: Pen, x: number, y: number, size: number, color: string, light: number, spin: number, flat = 1) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size * flat);
  const glow = ctx.createRadialGradient(0, 0, 0.15, 0, 0, 1.5);
  glow.addColorStop(0, withAlpha(color, 0.62 * light));
  glow.addColorStop(0.45, withAlpha(color, 0.26 * light));
  glow.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-1.5, -1.5, 3, 3);
  // The same count in every ring, so that the light keeps the order of the pierced glass
  const count = 16;
  const rings: readonly (readonly [number, number, (angle: number) => Dot[]])[] = [
    [0.62, 0, (angle) => [polar(0.5, angle), polar(0.58, angle - 0.07), polar(0.72, angle), polar(0.58, angle + 0.07)]],
    [0.5, 0.5, (angle) => starDots(...polar(0.75, angle), 8, 0.075, 0.05, angle)],
    [0.42, 0, (angle) => [polar(0.8, angle), polar(0.93, angle - 0.1), polar(1.12, angle), polar(0.93, angle + 0.1)]],
    [0.34, 0.5, (angle) => starDots(...polar(1.1, angle), 4, 0.1, 0.045, angle)],
    [0.26, 0, (angle) => [polar(1.18, angle), polar(1.26, angle - 0.05), polar(1.42, angle), polar(1.26, angle + 0.05)]],
  ];
  for (const [strength, shift, form] of size * pen.pixel < 45 ? rings.slice(0, 3) : rings) {
    ctx.fillStyle = withAlpha(color, strength * light);
    ctx.beginPath();
    for (let i = 0; i < count; i++) poly(form(((i + shift) / count) * TAU + spin * 0.4))(ctx);
    ctx.fill();
  }
  ctx.restore();
}

// ── The hall ────────────────────────────────────────────────────────────────

/** The opening of an arch about x = 0: apex at `top`, foot at `foot` */
const archLine = (half: number, top: number, spring: number, foot: number, lobes: number): Dot[] => {
  const points: Dot[] = [];
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = Math.PI * (1.06 - 1.12 * t);
    // A round arch whose crown is drawn up to a point
    const lift = 1 + 0.2 * Math.max(0, 1 - Math.abs(t - 0.5) * 5.5) ** 1.6;
    const r = lobes > 0 ? 1 - 0.09 * (1 - Math.abs(Math.sin(t * Math.PI * lobes))) : 1;
    points.push([Math.cos(angle) * half * 1.04 * r, spring - Math.max(0, Math.sin(angle)) * (spring - top) * 0.83 * lift * r + Math.max(0, -Math.sin(angle)) * half]);
  }
  return [[-half, foot], ...points, [half, foot]];
};

// scheme-mode: semantic — blue and green tiles from the nearest hues, the deepest colours for the room, other foregrounds for glass and enamel
export const mosqueLampGarlands: PatternGenerator = {
  name: 'mosque-lamp-garlands',
  displayName: 'Mosque Lamp Garlands',
  description:
    'Enamelled glass lamps hang on long chains in a tiled hall and glow from inside. Bands of leaves, stars and knots bend around them, and coloured light falls through arches onto star tiles and floor. Islamic lantern, arabesque, zellige.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lampSize = getParam(options, paramDefs, 'lampSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const light = getParam(options, paramDefs, 'light');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const look = lookOf(bg, fgColors);
    const { ink, pale, gold } = look;

    ctx.fillStyle = look.wall;
    ctx.fillRect(0, 0, options.width, options.height);
    const { width, height } = enterVisibleFrame(ctx, options);

    const wanted = (Math.min(width, height) * BAY * (0.88 + 0.3 * whole())) / granularity ** 0.78;
    const cols = Math.max(1, Math.round(width / wanted));
    const unit = width / cols;
    const floor = Math.min(0.34, (height / unit) * 0.17);
    const tall = height / unit - floor;
    const near = (n: number) => Math.abs(Math.log(tall / n / STOREY));
    let storeys = 1;
    while (near(storeys + 1) < near(storeys)) storeys++;
    const high = tall / storeys;
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit);

    // ── Star tiles
    const across = Math.max(3, Math.round(mix(6, 11, ornament)));
    const tile = Math.max(1 / across, 13 / unit);
    const starTurn = whole() < 0.5 ? 0 : Math.PI / 8;
    const tileRows = Math.ceil(tall / tile) + 1;
    const tileCols = Math.ceil(cols / tile) + 1;
    const spots: Dot[] = [];
    for (let j = 0; j <= tileRows; j++) for (let i = 0; i <= tileCols; i++) spots.push([i * tile, j * tile]);
    // Short paths are much faster than one with thousands of stars.
    const groups = Array.from({ length: Math.ceil(spots.length / 60) }, (_, i) => spots.slice(i * 60, i * 60 + 60));
    for (const group of groups) {
      pen.fill(look.cross, (c) => {
        for (const [x, y] of group) poly(starDots(x + tile / 2, y + tile / 2, 4, tile * 0.34, tile * 0.13, 0))(c);
      });
    }
    const eight = (x: number, y: number, r: number) => starDots(x, y, 8, r, r * 0.765, starTurn);
    const [thread, heart] = [lerpColor(look.wall, pale, 0.5), lerpColor(gold, look.wall, 0.25)];
    for (const group of groups) {
      pen.fill(look.star, (c) => {
        for (const [x, y] of group) poly(eight(x, y, tile * 0.43))(c);
      });
      if (tile * unit <= 20) continue;
      pen.stroke(thread, tile * 0.03, (c) => {
        for (const [x, y] of group) poly(eight(x, y, tile * 0.32))(c);
      });
      pen.fill(heart, (c) => {
        for (const [x, y] of group) poly(eight(x, y, tile * 0.16))(c);
      });
    }

    const lobed = Math.floor(whole() * 4);
    const forms = Array.from({ length: FORMS.length + 1 }, (_, i) => i);
    for (let i = forms.length - 1; i > 0; i--) {
      const j = Math.floor(whole() * (i + 1));
      [forms[i], forms[j]] = [forms[j], forms[i]];
    }
    const { brights } = look;
    const first = Math.floor(whole() * brights.length);
    const glassAt = (n: number): Glass => {
      const at = (k: number) => brights[mod(first + n + k, brights.length)];
      const [body, other, mark] = [at(0), at(1), at(2)];
      // Light bodies carry dark enamel and the other way round.
      const enamel = contrastRatio(other, pale) > 2.2 ? lerpColor(other, ink, 0.12) : lerpColor(other, ink, 0.5);
      return { body, enamel, mark };
    };

    interface Lamp {
      x: number;
      y: number;
      size: number;
      form: number;
      glass: Glass;
      spin: number;
      /** Where its chains meet */
      ring: Dot;
    }
    const topOf = (lamp: Lamp) => (lamp.form < FORMS.length ? FORMS[lamp.form].hold : -0.5);

    const drawHanging = (lamp: Lamp) => {
      const { x, y, size, form, glass, spin, ring } = lamp;
      const link = 0.03;
      const holdY = y + topOf(lamp) * size;
      const meet: Dot = [x, Math.max(ring[1] + 0.05, holdY - 0.36 * size)];
      drawChain(pen, [[x, ring[1] + 0.034], [x, meet[1] - 0.026]], link);
      if (form < FORMS.length) {
        const r = radiusOf(FORMS[form])(FORMS[form].hold) * size;
        const hooks: Dot[] = r > 0.1 ? [[x - r * 0.95, holdY], [x + r * 0.95, holdY], [x + r * 0.08, holdY - SAG * r]] : [[x, holdY]];
        const fromRing = ([hx, hy]: Dot): Dot => {
          const long = Math.hypot(hx - meet[0], hy - meet[1]) || 1;
          return [meet[0] + ((hx - meet[0]) / long) * 0.026, meet[1] + ((hy - meet[1]) / long) * 0.026];
        };
        for (const hook of hooks.slice(0, 2)) drawChain(pen, [fromRing(hook), hook], link * 0.8);
        pen.at(x, y, size, (p) => drawLamp(p, FORMS[form], glass, spin, ornament, light));
        if (hooks[2]) drawChain(pen, [fromRing(hooks[2]), hooks[2]], link * 0.8);
        for (const hook of hooks) pen.form(gold, (c) => c.arc(...hook, 0.017, 0, TAU), 0.006);
      } else {
        drawChain(pen, [[x, meet[1] + 0.026], [x, holdY]], link * 0.8);
        pen.at(x, y, size, (p) => drawStarLantern(p, glass, spin, ornament, light));
      }
      pen.ring(gold, ...meet, 0.026, 0.013);
    };

    const pools: { x: number; size: number; color: string; spin: number }[] = [];
    for (let row = 0; row < storeys; row++) {
      const [y0, y1] = [row * high, (row + 1) * high];
      const [apex, spring] = [y0 + 0.2, y0 + 0.2 + Math.min(0.46, high * 0.3)];
      const foot = y1 - 0.075;
      const half = 0.365;

      // ── Openings
      for (let col = 0; col < cols; col++) {
        const lobes = lobed === 2 ? 9 : lobed === 3 ? 0 : mod(col + row + lobed, 2) ? 9 : 0;
        const opening = (grow: number) => archLine(half + grow, apex - grow * 1.5, spring, foot, grow > 0.05 ? 0 : lobes);
        pen.at(col + 0.5, 0, 1, (p) => {
          // Wedge stones in two colours
          p.stroke(ink, 0.02, poly(opening(0.085)), 1.8);
          p.fill(look.stone, poly(opening(0.085)));
          ctx.save();
          ctx.beginPath();
          poly(opening(0.085))(ctx);
          ctx.clip();
          const second = lerpColor(brights[mod(first, brights.length)], look.night ? ink : pale, 0.12);
          for (let i = 0; i < 15; i++) {
            const [a, b] = [Math.PI + ((i + 0.0) / 15) * Math.PI, Math.PI + ((i + 0.5) / 15) * Math.PI];
            p.fill(second, poly([[0, spring], [Math.cos(a) * 2, spring + Math.sin(a) * 2], [Math.cos(b) * 2, spring + Math.sin(b) * 2]]));
          }
          ctx.restore();
          p.stroke(ink, 0.024, poly(opening(0)), 1.8);
          p.fill(look.deep, poly(opening(0)));
          p.stroke(gold, 0.012, line(opening(0.012)));
        });
        // The far wall with a window of pierced stone
        ctx.save();
        ctx.beginPath();
        poly(opening(0).map(([x, y]): Dot => [x + col + 0.5, y]))(ctx);
        ctx.clip();
        const back = lerpColor(look.deep, look.star, look.night ? 0.42 : 0.3);
        const step = 0.145;
        for (let j = 0; j < (foot - apex) / step + 1; j++) {
          for (let i = -2; i <= 2; i++) pen.stroke(back, 0.012, poly(starDots(col + 0.5 + i * step, foot - 0.1 - j * step, step * unit < 14 ? 4 : 8, step * 0.46, step * 0.34, starTurn)), 0.7);
        }
        const random = place(1, col, row);
        const [roll, drop, spin, tone] = [random(), random(), random(), random()];
        const n = col + row * (cols + 2);
        const size = lampSize * 0.82 * Math.min(1, high / 1.45);
        const lowest = foot - 0.62 * size - 0.02;
        const lamp: Lamp = {
          x: col + 0.5,
          y: mix(Math.min(lowest, apex + 0.42 + size * 0.55), lowest, mod(col, 2) ? drop * 0.5 : 0.5 + drop * 0.5),
          size,
          form: forms[mod(n * 2 + Math.floor(roll * 1.2), forms.length)],
          glass: glassAt(Math.floor(tone * 3) + n * 2),
          spin,
          ring: [col + 0.5, apex + 0.13],
        };
        throwLight(pen, lamp.x, lamp.y, size * 0.95, lerpColor(lamp.glass.body, pale, 0.55), light, spin);
        ctx.restore();
        pools.push({ x: lamp.x, size, color: lamp.glass.body, spin });
        drawHanging(lamp);
      }

      // ── Pillars
      for (let col = 0; col <= cols; col++) {
        const [w, neck] = [0.05, spring + 0.045];
        for (const x of [col - 0.062, col + 0.062]) {
          pen.form(look.stone, (c) => c.rect(x - w / 2, neck, w, foot - neck), 0.01);
          pen.fill(withAlpha(ink, 0.22), (c) => c.rect(x + w * 0.16, neck, w * 0.34, foot - neck));
          pen.form(gold, poly([[x - 0.05, neck - 0.07], [x + 0.05, neck - 0.07], [x + 0.03, neck + 0.02], [x - 0.03, neck + 0.02]]), 0.009);
          pen.form(gold, (c) => c.roundRect(x - 0.042, foot - 0.05, 0.084, 0.05, 0.01), 0.009);
        }
      }

      // ── Ledge with a row of small niches
      pen.form(look.stone, (c) => c.rect(-0.1, y1 - 0.075, cols + 0.2, 0.075), 0.01);
      const niches = Math.round(cols * mix(7, 13, ornament));
      pen.fill(lerpColor(brights[mod(first + 1, brights.length)], ink, 0.15), (c) => {
        for (let i = 0; i < niches; i++) {
          const x = ((i + 0.5) / niches) * cols;
          const w = (cols / niches) * 0.34;
          c.moveTo(x - w, y1 - 0.01);
          c.quadraticCurveTo(x - w, y1 - 0.05, x, y1 - 0.064);
          c.quadraticCurveTo(x + w, y1 - 0.05, x + w, y1 - 0.01);
          c.closePath();
        }
      });

      // ── Garlands from pillar to pillar, with small glasses, and a lamp before each pillar
      for (let col = 0; col < cols; col++) {
        const random = place(2, col, row);
        const centre: Dot = [col + 0.5, apex + 0.13];
        for (const side of [-1, 1]) {
          const from: Dot = [col + 0.5 + side * 0.5, y0 + 0.12];
          const sag: Dot = [col + 0.5 + side * 0.27, apex + 0.2];
          const swag = Array.from({ length: 13 }, (_, i): Dot => {
            const t = 0.055 + (i / 12) * 0.89;
            return [mix(mix(from[0], sag[0], t), mix(sag[0], centre[0], t), t), mix(mix(from[1], sag[1], t), mix(sag[1], centre[1], t), t)];
          });
          drawChain(pen, swag, 0.024);
          for (const at of [3, 6, 9]) {
            const [x, y] = swag[at];
            const color = brights[Math.floor(random() * brights.length)];
            const [r, drop] = [0.034, 0.075];
            pen.stroke(gold, 0.006, line([[x, y], [x, y + drop - r]]));
            if (light > 0.3) pen.ball(withAlpha(lerpColor(color, pale, 0.5), 0.3 * light), x, y + drop, r * 2);
            pen.form(lerpColor(color, pale, 0.1 + 0.3 * light), (c) => {
              c.moveTo(x - r * 0.45, y + drop - r * 1.1);
              c.bezierCurveTo(x - r * 1.5, y + drop + r * 0.2, x - r * 0.6, y + drop + r * 1.3, x, y + drop + r * 1.5);
              c.bezierCurveTo(x + r * 0.6, y + drop + r * 1.3, x + r * 1.5, y + drop + r * 0.2, x + r * 0.45, y + drop - r * 1.1);
              c.closePath();
            }, 0.007);
            pen.ball(pale, x - r * 0.3, y + drop - r * 0.05, r * 0.26, r * 0.4);
          }
        }
        pen.ring(gold, ...centre, 0.034, 0.016);
      }
      for (let col = 0; col <= cols; col++) {
        const random = place(3, col, row);
        const [roll, drop, spin, tone] = [random(), random(), random(), random()];
        const n = col + row * (cols + 2);
        const size = lampSize * 0.4;
        const lamp: Lamp = {
          x: col,
          y: Math.min(y0 + 0.12 + 0.36 + size * 0.5 + drop * 0.32 * high, foot - 0.32),
          size,
          form: forms[mod(n * 2 + 1 + forms.length / 2 + Math.floor(roll * 1.2), forms.length) | 0],
          glass: glassAt(Math.floor(tone * 3) + n * 2 + 1),
          spin,
          ring: [col, y0 + 0.12],
        };
        throwLight(pen, lamp.x, lamp.y, size * 0.95, look.night ? lerpColor(lamp.glass.body, pale, 0.4) : lerpColor(lamp.glass.body, pale, 0.2), light * 0.8, spin);
        drawHanging(lamp);
        pen.ring(gold, ...lamp.ring, 0.034, 0.016);
      }
    }

    // ── Floor
    const [f0, f1] = [tall, tall + floor];
    const [tone, other] = [look.night ? lerpColor(ink, look.star, 0.3) : lerpColor(look.stone, look.star, 0.18), look.night ? lerpColor(ink, look.star, 0.12) : lerpColor(look.stone, look.star, 0.62)];
    pen.fill(tone, (c) => c.rect(-0.1, f0, cols + 0.2, floor + 0.1));
    ctx.save();
    ctx.beginPath();
    ctx.rect(-0.1, f0, cols + 0.2, floor + 0.1);
    ctx.clip();
    const depth = 4;
    const rowAt = (j: number) => f0 + (floor + 0.02) * (j / depth) ** 1.5;
    const spread = (j: number) => 0.62 + 0.5 * (j / depth) ** 1.5;
    const xAt = (i: number, j: number) => cols / 2 + i * 0.25 * spread(j);
    const wideTiles = Math.ceil((cols / 2 / 0.25) * 1.7) + 1;
    pen.fill(other, (c) => {
      for (let j = 0; j < depth; j++) {
        for (let i = -wideTiles; i < wideTiles; i++) if (mod(i + j, 2)) poly([[xAt(i, j), rowAt(j)], [xAt(i + 1, j), rowAt(j)], [xAt(i + 1, j + 1), rowAt(j + 1)], [xAt(i, j + 1), rowAt(j + 1)]])(c);
      }
    });
    for (const { x, size, color, spin } of pools.slice(-cols)) throwLight(pen, x, mix(f0, f1, 0.55), size * 0.66, look.night ? lerpColor(color, pale, 0.25) : color, 0.25 + 0.75 * light, spin, 0.3);
    ctx.restore();
    pen.stroke(ink, 0.012, line([[-0.1, f0], [cols + 0.1, f0]]), 1);
    ctx.restore();
  },
};
