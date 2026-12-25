import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, forkPlaces, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'instrumentSize', label: 'Instrument Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'engraving', label: 'Engraving', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'tableItems', label: 'Small Things on the Table', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** The outline of a tube along a smooth line; `widths` belong to the points of the line. */
function ribbon(spine: readonly Pt[], widths: readonly number[], per = 5): Pt[] {
  const n = spine.length;
  const at = (i: number) => spine[Math.max(0, Math.min(n - 1, i))];
  const place = (s: number): [number, number] => {
    const i = Math.max(0, Math.min(n - 2, Math.floor(s)));
    const t = s - i;
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const curve = (axis: 0 | 1) =>
      0.5 * (2 * p1[axis] + (p2[axis] - p0[axis]) * t + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t + (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3);
    return [curve(0), curve(1)];
  };
  const [left, right]: Pt[][] = [[], []];
  const steps = (n - 1) * per;
  for (let i = 0; i <= steps; i++) {
    const s = i / per;
    const [x, y] = place(s);
    const [x1, y1] = place(Math.max(0, s - 0.06));
    const [x2, y2] = place(Math.min(n - 1, s + 0.06));
    const long = Math.hypot(x2 - x1, y2 - y1) || 1;
    const k = Math.min(n - 2, Math.floor(s));
    const wide = mix(widths[k], widths[k + 1], s - k) / 2;
    const [nx, ny] = [(-(y2 - y1) / long) * wide, ((x2 - x1) / long) * wide];
    const corner = i === 0 || i === steps ? 1 : undefined;
    left.push([x + nx, y + ny, corner]);
    right.push([x - nx, y - ny, corner]);
  }
  return [...left, ...right.reverse()];
}

/** A pen that knows the smallest line worth drawing at the current scale. */
class Pen {
  readonly ctx: Ctx;
  /** One pixel in local units. */
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.8);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  tube(points: readonly Pt[], color: string, wide: number, edge = this.edge) {
    this.line(points, edge, wide + this.rim * 2);
    this.line(points, color, wide);
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.arc(x, y, Math.max(r, this.fine * 0.6), 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  dots(points: readonly Pt[], color: string, size: number, gap: number) {
    if (size < this.fine * 0.8) return;
    this.ctx.setLineDash([0.0001, Math.max(gap, this.fine * 2.4)]);
    this.line(points, color, size);
    this.ctx.setLineDash([]);
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

// ── Metal ──

interface Metal { dark: string; base: string; light: string; line: string }
interface Look {
  ink: string;
  pale: string;
  brass: Metal;
  copper: Metal;
  silver: Metal;
  /** Blue enamel or blued steel. */
  night: Metal;
  green: Metal;
  red: string;
  gold: string;
  wood: string;
  paper: string;
  engraving: number;
}

/** The lamp stands at the upper left of every instrument, however it is turned. */
const LAMP = -Math.PI * 0.72;
const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];
const spoke = (a: number, r: number): [number, number] => [Math.cos(a) * r, Math.sin(a) * r];
const starOf = (n: number, inner: number, r: number, turn = -Math.PI / 2): Pt[] =>
  Array.from({ length: n * 2 }, (_, i): Pt => [...spoke(turn + (i / (n * 2)) * TAU, i % 2 ? r * inner : r), 1]);

/** A turned ring or disc of metal: it shines in bands that run out from the centre. */
function drawRing(p: Pen, inner: number, outer: number, metal: Metal, turn: number, x = 0, y = 0) {
  const { ctx } = p;
  const px = outer / p.fine;
  p.disc(x, y, outer, metal.base, p.edge);
  if (px > 5) {
    const steps = px > 60 ? 72 : px > 22 ? 40 : 20;
    for (let i = 0; i < steps; i++) {
      const [a, b] = [(i / steps) * TAU, ((i + 1.15) / steps) * TAU];
      const facing = (a + b) / 2 + turn - LAMP;
      const shine = 0.5 + 0.5 * Math.cos(facing * 2);
      const t = shine ** 2.2 * 0.92 + 0.1 * Math.sin(facing * 7) + 0.07 * Math.sin(facing * 17);
      ctx.fillStyle = t > 0.42 ? lerpColor(metal.base, metal.light, Math.min(1, (t - 0.42) * 1.8)) : lerpColor(metal.base, metal.dark, (0.42 - t) * 1.5);
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * inner, y + Math.sin(a) * inner);
      ctx.arc(x, y, outer, a, b);
      if (inner > 0) ctx.arc(x, y, inner, b, a, true);
      else ctx.lineTo(x, y);
      ctx.fill();
    }
  }
}

function drawCircle(p: Pen, x: number, y: number, r: number, color: string, wide: number) {
  p.ctx.strokeStyle = color;
  p.ctx.lineWidth = Math.max(wide, p.fine);
  p.ctx.beginPath();
  p.ctx.arc(x, y, r, 0, TAU);
  p.ctx.stroke();
}

/** A scale of even steps in three lengths, read from the outside in. */
function drawScale(p: Pen, r: number, long: number, steps: readonly [number, number, number], color: string, wide: number, x = 0, y = 0, from = 0, span = TAU) {
  const { ctx } = p;
  const [great, middle, small] = steps;
  const total = great * middle * small;
  const room = (r * span) / total / p.fine;
  const skip = room > 2.6 ? 1 : room * small > 2.6 ? small : small * middle;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(wide, p.fine);
  ctx.beginPath();
  for (let i = 0; i <= total; i += skip) {
    if (span === TAU && i === total) break;
    const a = from + (i / total) * span;
    const deep = i % (middle * small) === 0 ? long : i % small === 0 ? long * 0.68 : long * 0.38;
    ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    ctx.lineTo(x + Math.cos(a) * (r - deep), y + Math.sin(a) * (r - deep));
  }
  ctx.stroke();
}

/** Twelve invented signs; none is a letter, a number or a sign that is in use. */
function drawSign(p: Pen, kind: number, x: number, y: number, s: number, turn: number, color: string) {
  if (s < p.fine * 3.2) return;
  p.in(x, y, s, s, turn, (q) => {
    const wide = 0.17;
    const dot = (a: number, b: number, r = 0.14) => q.disc(a, b, r, color);
    switch (wrapIndex(kind, 12)) {
      case 0:
        q.line([[-0.5, 0.1], [0, -0.35], [0.5, 0.1]], color, wide);
        dot(0, 0.25);
        break;
      case 1:
        q.line([[-0.5, -0.2], [-0.2, -0.4], [0.2, 0], [0.5, -0.2]], color, wide);
        q.line([[-0.5, 0.25], [-0.2, 0.05], [0.2, 0.45], [0.5, 0.25]], color, wide);
        break;
      case 2:
        q.line([[0, -0.5, 1], [0.42, 0, 1], [0, 0.5, 1], [-0.42, 0, 1]], color, wide, true);
        dot(0, 0);
        break;
      case 3:
        for (const a of [0, 1, 2]) dot(...spoke(a * (TAU / 3) - Math.PI / 2, 0.36), 0.17);
        break;
      case 4:
        q.line([[-0.42, 0.42], [-0.3, -0.3], [0.32, -0.32], [0.3, 0.2], [-0.02, 0.18], [0, -0.04]], color, wide);
        break;
      case 5:
        q.fill(starOf(4, 0.32, 0.6), color);
        break;
      case 6:
        q.line([[-0.45, -0.35], [0, 0.0], [0.45, -0.35]], color, wide);
        q.line([[-0.45, 0.1], [0, 0.45], [0.45, 0.1]], color, wide);
        break;
      case 7:
        q.fill([[0, -0.6, 1], [0.34, 0.1], [0, 0.45], [-0.34, 0.1]], color);
        break;
      case 8:
        q.line([[-0.5, 0], [0.5, 0]], color, wide);
        dot(-0.25, -0.33);
        dot(0.25, 0.33);
        break;
      case 9:
        drawCircle(q, 0, -0.12, 0.3, color, wide);
        q.line([[-0.45, 0.45], [0, 0.32], [0.45, 0.45]], color, wide);
        break;
      case 10:
        q.line([[-0.45, -0.45, 1], [0.45, -0.45, 1], [0, 0.1, 1]], color, wide, true);
        dot(0, 0.42);
        break;
      default:
        for (const s2 of [-1, 1]) q.line([[s2 * 0.12, -0.5], [s2 * 0.45, 0], [s2 * 0.12, 0.5]], color, wide);
    }
  });
}

/** A border of engraved petals between two circles; there are more of them the richer the engraving is. */
function drawPetals(p: Pen, inner: number, outer: number, engraving: number, color: string) {
  const n = 6 * Math.round(mix(2, 8, engraving));
  if (engraving < 0.3 || Math.abs(outer - inner) < p.fine * 5) return;
  const { ctx } = p;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const half = (Math.PI / n) * 0.82;
    ctx.moveTo(...spoke(a - half, inner));
    ctx.quadraticCurveTo(...spoke(a - half * 0.9, mix(inner, outer, 0.8)), ...spoke(a, outer));
    ctx.quadraticCurveTo(...spoke(a + half * 0.9, mix(inner, outer, 0.8)), ...spoke(a + half, inner));
    ctx.lineTo(...spoke(a, mix(inner, outer, 0.42)));
    ctx.closePath();
  }
  ctx.fill();
}

/** An engraved sun with a face. */
function drawSun(p: Pen, x: number, y: number, r: number, color: string, ground: string) {
  p.in(x, y, r, r, 0, (q) => {
    q.fill(starOf(8, 0.55, 1), color);
    for (let i = 0; i < 8; i++) q.line([spoke((i + 0.5) * (TAU / 8) - Math.PI / 2, 0.52), spoke((i + 0.5) * (TAU / 8) - Math.PI / 2, 0.9)], color, 0.07);
    q.disc(0, 0, 0.56, ground);
    q.disc(0, 0, 0.48, color);
    if (r < q.fine * r * 14) return;
    for (const s of [-1, 1]) {
      q.disc(s * 0.17, -0.08, 0.055, ground);
      q.line([[s * 0.28, -0.2], [s * 0.17, -0.25], [s * 0.07, -0.2]], ground, 0.045);
    }
    q.line([[0, -0.08], [-0.05, 0.08], [0.03, 0.09]], ground, 0.045);
    q.line([[-0.17, 0.2], [0, 0.28], [0.17, 0.2]], ground, 0.05);
  });
}

function gearPoints(teeth: number, r: number, turn: number, x = 0, y = 0): Pt[] {
  const pitch = TAU / teeth;
  const deep = Math.min(0.2, 2.6 / teeth);
  return Array.from({ length: teeth }, (_, i) => i).flatMap((i): Pt[] => {
    const a = turn + i * pitch;
    return ([[-0.3, 1 - deep], [-0.17, 1], [0.17, 1], [0.3, 1 - deep]] as const).map(([d, far]): Pt => [x + Math.cos(a + d * pitch) * r * far, y + Math.sin(a + d * pitch) * r * far, 1]);
  });
}

function drawGear(p: Pen, x: number, y: number, r: number, teeth: number, turn: number, metal: Metal, look: Look, back: string, light: number) {
  p.fill(gearPoints(teeth, r, turn, x + r * 0.05, y + r * 0.07), withAlpha(look.ink, 0.3));
  p.form(gearPoints(teeth, r, turn, x, y), metal.base);
  drawRing(p, r * 0.56, r * 0.8, metal, light, x, y);
  p.disc(x, y, r * 0.56, back);
  const arms = teeth > 16 ? 5 : 4;
  for (let i = 0; i < arms; i++) {
    const a = turn + (i / arms) * TAU;
    p.line([[x, y], [x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6]], p.edge, r * 0.15 + p.rim * 2);
  }
  for (let i = 0; i < arms; i++) {
    const a = turn + (i / arms) * TAU;
    p.line([[x, y], [x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62]], metal.base, r * 0.15);
  }
  drawRing(p, 0, r * 0.2, metal, light, x, y);
  p.disc(x, y, r * 0.07, metal.line);
}

/** A flat bar that turns on the middle, `a` its angle, from `back` to `long`. */
function drawHand(p: Pen, a: number, long: number, back: number, wide: number, color: string, look: Look, style: 0 | 1 | 2) {
  const shape: Pt[] =
    style === 0
      ? [[long, 0, 1], [long * 0.8, -wide * 0.5], [long * 0.2, -wide * 0.5], [0, -wide], [-back * 0.5, -wide * 0.5], [-back, 0, 1], [-back * 0.5, wide * 0.5], [0, wide], [long * 0.2, wide * 0.5], [long * 0.8, wide * 0.5]]
      : style === 1
        ? [[long, 0, 1], [0, -wide, 1], [-back, 0, 1], [0, wide, 1]]
        : [[long, 0, 1], [long * 0.86, -wide * 1.5, 1], [long * 0.74, -wide * 0.4, 1], [0, -wide * 0.7], [-back * 0.7, -wide * 0.6], [-back, 0], [-back * 0.7, wide * 0.6], [0, wide * 0.7], [long * 0.74, wide * 0.4, 1], [long * 0.86, wide * 1.5, 1]];
  p.in(0.012, 0.022, 1, 1, a, (q) => q.fill(shape, withAlpha(look.ink, 0.35)));
  p.in(0, 0, 1, 1, a, (q) => q.form(shape, color));
}

function drawChain(p: Pen, points: readonly Pt[], size: number, metal: Metal) {
  if (size < p.fine * 2) {
    p.line(points, metal.base, size);
    return;
  }
  // Links seen from the front and from the side in turn
  const line = ribbon(points, points.map(() => 0), 24);
  const path = line.slice(0, line.length / 2);
  let far = 0;
  let odd = false;
  for (let i = 1; i < path.length; i++) {
    far += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    if (far < size * 1.35) continue;
    far = 0;
    odd = !odd;
    const a = Math.atan2(path[i][1] - path[i - 1][1], path[i][0] - path[i - 1][0]);
    p.in(path[i][0], path[i][1], size, size, a, (q) => {
      const link: Pt[] = odd ? [[-1.05, 0], [-0.6, -0.5], [0.6, -0.5], [1.05, 0], [0.6, 0.5], [-0.6, 0.5]] : [[-1, 0], [1, 0]];
      q.line(link, q.edge, (odd ? 0.3 : 0.42) + q.rim * 2, odd);
      q.line(link, odd ? metal.base : metal.light, odd ? 0.3 : 0.42, odd);
    });
  }
}

// ── Great instruments, one unit in radius ──

/** The ring with a handle at the top that every hanging instrument needs. */
function drawThrone(p: Pen, r: number, metal: Metal, look: Look) {
  p.form([[-0.3, -r * 0.94, 1], [-0.24, -r - 0.05], [-0.14, -r - 0.03], [-0.09, -r - 0.13], [0, -r - 0.18], [0.09, -r - 0.13], [0.14, -r - 0.03], [0.24, -r - 0.05], [0.3, -r * 0.94, 1]], metal.base);
  p.line([[-0.17, -r + 0.005], [-0.07, -r - 0.06], [0, -r - 0.02], [0.07, -r - 0.06], [0.17, -r + 0.005]], metal.line, 0.012);
  p.disc(0, -r - 0.09, 0.022, metal.line);
  drawCircle(p, 0, -r - 0.235, 0.065, p.edge, 0.035 + p.rim * 2);
  drawCircle(p, 0, -r - 0.235, 0.065, look.silver.base, 0.035);
}

function drawAstrolabe(p: Pen, look: Look, r: readonly number[], turn: number) {
  const { ctx } = p;
  const { ink, brass, silver, night, engraving } = look;
  const [body, plate, web] = r[0] < 0.5 ? [brass, silver, brass] : [look.copper, night, brass];
  const R = 0.88;
  drawThrone(p, R, body, look);
  drawRing(p, 0.7, R, body, turn);
  drawCircle(p, 0, 0, 0.86, body.line, 0.007);
  drawScale(p, 0.855, 0.075, engraving > 0.5 ? [12, 3, 5] : [12, 3, 2], body.line, 0.006);
  drawCircle(p, 0, 0, 0.775, body.line, 0.007);
  drawPetals(p, 0.71, 0.768, engraving, body.line);
  drawRing(p, 0, 0.71, plate, turn);
  // The plate: circles of height that close in on the zenith
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.7, 0, TAU);
  ctx.clip();
  const lines = Math.round(mix(4, 9, engraving));
  for (let i = 0; i < lines; i++) {
    const t = i / lines;
    drawCircle(p, 0, mix(0.3, -0.2, t), mix(0.78, 0.06, t), plate.line, i ? 0.006 : 0.012);
  }
  for (const s of [-1, 1]) for (const k of [0.42, 0.85, 1.7]) drawCircle(p, s * k, -0.2 + 0.02, Math.hypot(k, 0.24), plate.line, 0.005);
  for (const k of [0.3, 0.5]) drawCircle(p, 0, 0, k, plate.line, 0.006);
  ctx.restore();

  // The web of stars: first the shadow it throws on the plate, then its edge, then the metal
  const tilt = (r[1] - 0.5) * 1.6;
  const zodiac = { y: -0.25, r: 0.4 };
  const flames = Array.from({ length: 11 }, (_, i) => {
    const a = (i / 11) * TAU + r[2 + (i % 5)] * 0.4;
    const inside = i % 2 === 0;
    const from = inside ? spoke(a, 0.64) : ([Math.cos(a) * zodiac.r, zodiac.y + Math.sin(a) * zodiac.r] as [number, number]);
    const back = inside ? a + Math.PI + 0.5 : a;
    return { x: from[0], y: from[1], a: back + (r[(i % 7) + 2] - 0.5) * 0.7, long: 0.16 + 0.05 * r[(i + 3) % 8] };
  }).filter((f) => Math.hypot(f.x + Math.cos(f.a) * f.long, f.y + Math.sin(f.a) * f.long) < 0.6);
  const stroke = (color: string, grow: number) => {
    const w = (wide: number) => wide + grow;
    drawCircle(p, 0, 0, 0.665, color, w(0.055));
    drawCircle(p, 0, zodiac.y, zodiac.r, color, w(0.085));
    p.line([[-0.66, 0], [-0.3, 0], [0, 0], [0.3, 0], [0.66, 0]], color, w(0.045));
    p.line([[0, -0.66], [0, 0.66]], color, w(0.04));
    p.line([[-0.62, 0.22], [-0.3, 0.36], [0, 0.3], [0.3, 0.36], [0.62, 0.22]], color, w(0.032));
    for (const f of flames) {
      p.in(f.x, f.y, 1, 1, f.a, (q) => {
        const flame: Pt[] = [[-0.01, -0.035, 1], [f.long * 0.4, -0.045], [f.long * 0.75, 0.0], [f.long, -0.045, 1], [f.long * 0.72, 0.045], [f.long * 0.35, 0.02], [-0.01, 0.035, 1]];
        if (grow > 0) q.line(flame, color, grow, true);
        q.fill(flame, color);
      });
    }
  };
  ctx.save();
  ctx.rotate(tilt);
  ctx.save();
  const [sx, sy] = [0.026 * Math.cos(-turn - tilt + 0.9), 0.026 * Math.sin(-turn - tilt + 0.9)];
  ctx.translate(sx, sy);
  stroke(lerpColor(plate.dark, ink, 0.5), 0);
  ctx.restore();
  stroke(ink, p.rim * 2);
  stroke(web.base, 0);
  // Light on the web, and its own scale and signs
  drawCircle(p, -0.006, -0.008, 0.672, web.light, 0.014);
  drawCircle(p, -0.006, zodiac.y - 0.008, zodiac.r + 0.014, web.light, 0.014);
  drawScale(p, zodiac.r + 0.04, 0.03, [12, 3, 2], web.line, 0.006, 0, zodiac.y);
  for (let i = 0; i < 12; i++) {
    const a = ((i + 0.5) / 12) * TAU;
    drawSign(p, i + Math.floor(r[3] * 12), Math.cos(a) * (zodiac.r - 0.014), zodiac.y + Math.sin(a) * (zodiac.r - 0.014), 0.04, a + Math.PI / 2, web.line);
  }
  for (const f of flames) p.disc(f.x + Math.cos(f.a) * f.long * 0.98, f.y + Math.sin(f.a) * f.long * 0.98, 0.012, look.red);
  ctx.restore();
  drawHand(p, r[4] * TAU, 0.84, 0.84, 0.036, silver.base, look, 0);
  drawRing(p, 0, 0.075, body, turn);
  p.form([[-0.05, 0.014, 1], [-0.04, -0.03], [0.03, -0.045], [0.06, -0.01, 1], [0.03, 0.03]], silver.light);
}

function drawSundial(p: Pen, look: Look, r: readonly number[], turn: number) {
  const { ink, engraving, pale } = look;
  const metal = r[0] < 0.6 ? look.brass : look.copper;
  const R = 0.96;
  const corner = (k: number, far: number): Pt => [...spoke(((k + 0.5) / 8) * TAU, far), 1];
  if (r[1] < 0.5) p.form([0, 1, 2, 3, 4, 5, 6, 7].map((k) => corner(k, 1.0)), metal.dark);
  drawRing(p, 0.6, r[1] < 0.5 ? 0.91 : R, metal, turn);
  const rim = r[1] < 0.5 ? 0.9 : R - 0.01;
  drawScale(p, rim, 0.075, engraving > 0.5 ? [24, 2, 4] : [24, 2, 1], metal.line, 0.007);
  drawCircle(p, 0, 0, rim - 0.085, metal.line, 0.008);
  for (let i = 0; i < 24; i += 2) {
    const a = ((i + 1) / 24) * TAU;
    drawSign(p, i / 2 + Math.floor(r[2] * 12), ...spoke(a, rim - 0.145), 0.075, a + Math.PI / 2, metal.line);
  }
  drawCircle(p, 0, 0, rim - 0.2, metal.line, 0.008);
  drawRing(p, 0, rim - 0.21, r[3] < 0.5 ? look.silver : metal, turn + 0.5);
  const inner = r[3] < 0.5 ? look.silver : metal;
  // Hour lines leave the foot of the gnomon, wider apart towards the sides
  const foot: Pt = [0, 0.22];
  const reach = rim - 0.23;
  for (let i = -6; i <= 6; i++) {
    const a = Math.atan(Math.sin(0.72) * Math.tan((i / 12.01) * Math.PI)) - Math.PI / 2 + (Math.abs(i) === 6 ? 0 : 0);
    const [dx, dy] = [Math.cos(a), Math.sin(a)];
    const b = foot[1] * dy;
    const far = -b + Math.sqrt(b * b - foot[1] * foot[1] + reach * reach);
    p.line([[dx * 0.16, foot[1] + dy * 0.16], [dx * far, foot[1] + dy * far]], inner.line, i % 3 === 0 ? 0.013 : 0.007);
  }
  drawPetals(p, rim - 0.23, rim - 0.32, engraving, inner.line);
  if (engraving > 0.35) drawSun(p, 0, 0.44, 0.17, inner.line, inner.base);
  // The gnomon leans up out of the plate; its shadow falls away from the lamp
  const fall = LAMP + Math.PI - turn;
  const shade = spoke(fall, 0.46);
  p.fill([foot, [0, -0.42, 1], [shade[0], -0.42 + shade[1], 1]], withAlpha(ink, 0.42));
  const lean = spoke(-turn - 0.3, 0.2);
  p.form([[-0.02, foot[1], 1], [0.02, foot[1], 1], [0.02, -0.42, 1], [lean[0] + 0.02, -0.42 + lean[1], 1], [lean[0] - 0.02, -0.42 + lean[1], 1]], metal.light);
  p.line([[0, foot[1]], [lean[0], -0.42 + lean[1]]], pale, 0.012);
  p.fill([[0.02, -0.02, 1], [0.02, -0.34, 1], [lean[0] * 0.6 + 0.01, -0.34 + lean[1] * 0.55]], withAlpha(ink, 0.3));
  for (const k of [0, 2, 4, 6]) if (r[1] < 0.5) p.disc(...spoke(((k + 0.5) / 8) * TAU, 0.95), 0.025, metal.light, ink);
}

/** A moon that shows its phase, 0 new, 0.5 full. */
function drawPhase(p: Pen, x: number, y: number, r: number, phase: number, lit: string, dark: string, edge?: string) {
  p.disc(x, y, r, dark, edge);
  const bow = Math.cos(phase * TAU);
  const side = phase < 0.5 ? 1 : -1;
  const n = 14;
  const outer = Array.from({ length: n + 1 }, (_, i): Pt => [x + side * Math.cos((i / n - 0.5) * Math.PI) * r, y + Math.sin((i / n - 0.5) * Math.PI) * r, i === 0 || i === n ? 1 : undefined]);
  const inner = Array.from({ length: n - 1 }, (_, i): Pt => {
    const a = (0.5 - (i + 1) / n) * Math.PI;
    return [x + side * bow * Math.cos(a) * r, y + Math.sin(a) * r];
  });
  if (phase > 0.02 && phase < 0.98) p.fill([...outer, ...inner], lit);
}

function drawMoonDial(p: Pen, look: Look, r: readonly number[], turn: number) {
  const { pale, night, engraving, gold } = look;
  const metal = r[0] < 0.55 ? look.silver : look.brass;
  drawThrone(p, 0.9, metal, look);
  drawRing(p, 0.72, 0.9, metal, turn);
  drawScale(p, 0.89, 0.07, engraving > 0.5 ? [30, 2, 2] : [30, 2, 1], metal.line, 0.007);
  drawCircle(p, 0, 0, 0.8, metal.line, 0.008);
  drawPetals(p, 0.73, 0.795, engraving, metal.line);
  drawRing(p, 0.0, 0.73, night, turn);
  for (let i = 0; i < 12; i++) drawPhase(p, ...spoke((i / 12) * TAU - Math.PI / 2, 0.615), 0.072, i / 12, pale, lerpColor(night.dark, look.ink, 0.4), gold);
  drawCircle(p, 0, 0, 0.5, gold, 0.014);
  const phase = 0.12 + r[1] * 0.34;
  for (let i = 0; i < 9; i++) {
    const [x, y] = spoke(i * 2.4 + r[2] * 6, 0.4 + 0.05 * (i % 2));
    p.fill(starOf(4, 0.3, 0.032 + 0.018 * (i % 3), 0).map(([a, b]): Pt => [a + x, b + y, 1]), gold);
  }
  drawPhase(p, 0, 0, 0.31, phase, pale, lerpColor(night.base, night.light, 0.3), look.ink);
  // The lit side has a face
  p.line([[0.1, -0.1], [0.15, -0.13], [0.2, -0.1]], night.dark, 0.015);
  p.disc(0.155, -0.075, 0.02, night.dark);
  p.line([[0.07, -0.06], [0.03, 0.02], [0.09, 0.035]], night.dark, 0.013);
  p.line([[0.07, 0.11], [0.13, 0.14], [0.19, 0.1]], look.red, 0.02);
  drawHand(p, r[3] * TAU, 0.86, 0.2, 0.026, look.copper.base, look, 2);
  drawRing(p, 0, 0.05, metal, turn);
}

function drawPlanetDial(p: Pen, look: Look, r: readonly number[], turn: number) {
  const { ink, brass, night, engraving, gold, pale } = look;
  const metal = r[0] < 0.6 ? brass : look.silver;
  drawRing(p, 0.78, 0.97, metal, turn);
  drawScale(p, 0.96, 0.08, engraving > 0.5 ? [36, 2, 5] : [36, 2, 1], metal.line, 0.006);
  drawCircle(p, 0, 0, 0.86, metal.line, 0.007);
  for (let i = 0; i < 12; i++) drawSign(p, i + Math.floor(r[1] * 12), ...spoke(((i + 0.5) / 12) * TAU, 0.822), 0.05, ((i + 0.5) / 12) * TAU + Math.PI / 2, metal.line);
  drawRing(p, 0, 0.78, night, turn);
  drawPetals(p, 0.775, 0.69, engraving, lerpColor(night.base, gold, 0.75));
  for (let i = 0; i < 20; i++) p.disc(...spoke(i * 2.4 + r[2] * 6, 0.16 + 0.6 * ((i * 0.618 + r[3]) % 1)), 0.006 + 0.004 * (i % 2), pale);
  const orbits = [0.27, 0.38, 0.5, 0.65];
  for (const d of orbits) {
    drawCircle(p, 0, 0, d, ink, 0.018 + p.rim);
    drawCircle(p, 0, 0, d, metal.base, 0.016);
  }
  const worlds: [string, number][] = [[look.red, 0.036], [look.green.base, 0.05], [look.copper.light, 0.045], [gold, 0.08]];
  worlds.forEach(([color, size], i) => {
    const a = r[4 + i] * TAU;
    const [x, y] = spoke(a, orbits[i]);
    p.line([[0, 0], [x, y]], metal.dark, 0.014);
    p.disc(x + 0.015, y + 0.02, size, withAlpha(ink, 0.35));
    p.disc(x, y, size, color, ink);
    p.disc(x - size * 0.3, y - size * 0.32, size * 0.32, lerpColor(color, pale, 0.65));
    if (i === 3) p.in(x, y, 1, 1, -0.4, (q) => {
      q.line([[-size * 1.75, 0], [0, size * 0.42], [size * 1.75, 0]], ink, 0.02 + q.rim * 2);
      q.line([[-size * 1.75, 0], [0, size * 0.42], [size * 1.75, 0]], pale, 0.02);
    });
  });
  p.disc(0, 0, 0.155, gold, ink);
  drawSun(p, 0, 0, 0.21, gold, look.copper.dark);
}

function drawGearDial(p: Pen, look: Look, r: readonly number[], turn: number) {
  const { ink, brass, copper, silver, engraving, pale } = look;
  drawThrone(p, 0.93, copper, look);
  drawRing(p, 0.76, 0.93, copper, turn);
  drawScale(p, 0.92, 0.07, engraving > 0.5 ? [12, 5, 2] : [12, 5, 1], copper.line, 0.008);
  drawCircle(p, 0, 0, 0.83, copper.line, 0.007);
  drawPetals(p, 0.76, 0.825, engraving, copper.line);
  const back = lerpColor(look.night.dark, ink, 0.55);
  p.disc(0, 0, 0.76, back, ink);
  p.clip(starOf(24, 0.999, 0.755), () => {
    // Every pair of wheels has teeth of the same size, so the pitch circles touch
    const pitch = 0.0171;
    const wheels: { x: number; y: number; teeth: number; metal: Metal; turn: number }[] = [{ x: 0, y: -0.02, teeth: 20, metal: brass, turn: 0 }];
    for (const [n, a, teeth, metal] of [[0, -2.5 + r[1] * 0.5, 13, copper], [0, -0.7 + r[2] * 0.3, 11, silver], [0, 0.75 + r[3] * 0.3, 15, silver], [0, 2.3 + r[4] * 0.3, 12, brass]] as const) {
      const from = wheels[n];
      const far = (from.teeth + teeth) * pitch * 0.92;
      // Turned so that a tooth of one wheel stands in a gap of the other
      wheels.push({ x: from.x + Math.cos(a) * far, y: from.y + Math.sin(a) * far, teeth, metal, turn: a + Math.PI + Math.PI / teeth + ((a - from.turn) * from.teeth) / teeth });
    }
    for (const w of [...wheels].reverse()) drawGear(p, w.x, w.y, w.teeth * pitch, w.teeth, w.turn, w.metal, look, back, turn);
  });
  // A small dial on top of the wheels
  drawRing(p, 0, 0.23, silver, turn, 0, -0.02);
  drawScale(p, 0.225, 0.05, [12, 2, 1], silver.line, 0.009, 0, -0.02);
  p.in(0, -0.02, 1, 1, 0, (q) => {
    drawHand(q, r[5] * TAU, 0.2, 0.05, 0.02, look.red, look, 1);
    drawHand(q, r[6] * TAU, 0.13, 0.04, 0.022, ink, look, 1);
    q.disc(0, 0, 0.026, brass.light, ink);
  });
  p.line([[-0.6, -0.36], [-0.42, -0.56], [-0.2, -0.67]], withAlpha(pale, 0.4), 0.035);
}

// ── Middle-sized instruments ──

function drawCompass(p: Pen, look: Look, r: readonly number[], turn: number) {
  const { ink, pale, silver } = look;
  const metal = pick([look.brass, look.copper, silver], r[0]);
  if (r[1] < 0.6) drawThrone(p, 0.88, metal, look);
  drawRing(p, 0.72, 0.9, metal, turn);
  drawScale(p, 0.885, 0.1, [8, 3, look.engraving > 0.5 ? 3 : 1], metal.line, 0.012);
  const card = r[2] < 0.5 ? pale : look.night.base;
  const [dark, light] = r[2] < 0.5 ? [look.night.base, look.red] : [look.brass.base, pale];
  p.disc(0, 0, 0.73, card, ink);
  drawCircle(p, 0, 0, 0.64, dark, 0.014);
  p.in(0, 0, 1, 1, r[3] * TAU, (q) => {
    // Every point of the rose has a light and a dark half
    for (const [n, long, wide, from] of [[8, 0.44, 0.09, Math.PI / 8], [4, 0.55, 0.12, Math.PI / 4], [4, 0.68, 0.14, 0]] as const) {
      for (let i = 0; i < n; i++) {
        q.in(0, 0, 1, 1, from + (i / n) * TAU, (s) => {
          s.fill([[0, 0, 1], [wide, -wide, 1], [long, 0, 1]], dark);
          s.fill([[0, 0, 1], [wide, wide, 1], [long, 0, 1]], long > 0.6 ? light : lerpColor(card, dark, 0.35));
        });
      }
    }
  });
  drawHand(p, r[4] * TAU, 0.6, 0.0, 0.075, look.red, look, 1);
  drawHand(p, r[4] * TAU + Math.PI, 0.6, 0.0, 0.075, silver.base, look, 1);
  drawRing(p, 0, 0.085, metal, turn);
  p.line([[-0.56, -0.24], [-0.42, -0.46], [-0.2, -0.58]], withAlpha(look.pale, 0.6), 0.05);
}

/** Rings that stand for the sky, on a turned foot. */
function drawArmillary(p: Pen, look: Look, r: readonly number[]) {
  const { ink, brass, copper, silver, wood } = look;
  p.form([[-0.4, 0.98, 1], [-0.34, 0.86], [-0.12, 0.8], [-0.07, 0.68], [-0.13, 0.6], [-0.05, 0.5, 1], [0.05, 0.5, 1], [0.13, 0.6], [0.07, 0.68], [0.12, 0.8], [0.34, 0.86], [0.4, 0.98, 1]], wood);
  p.line([[-0.3, 0.9], [0, 0.88], [0.3, 0.9]], brass.light, 0.025);
  const loop = (rx: number, ry: number, a: number, half: 0 | 1 | 2): Pt[] =>
    Array.from({ length: half === 2 ? 24 : 13 }, (_, i): Pt => {
      const t = half === 2 ? (i / 24) * TAU : (i / 12) * Math.PI + (half === 0 ? Math.PI : 0);
      const [x, y] = [Math.cos(t) * rx, Math.sin(t) * ry];
      return [x * Math.cos(a) - y * Math.sin(a), -0.2 + x * Math.sin(a) + y * Math.cos(a)];
    });
  const rings: [number, number, number, Metal, number][] = [[0.6, 0.17, -0.42 + r[0] * 0.2, silver, 0.05], [0.68, 0.2, 0.36 + r[1] * 0.3, brass, 0.085], [0.24, 0.62, -0.1, copper, 0.05]];
  for (const [rx, ry, a, metal, wide] of rings) {
    p.line(loop(rx, ry, a, 0), ink, wide + p.rim * 2);
    p.line(loop(rx, ry, a, 0), metal.dark, wide);
  }
  p.tube([[-0.36, -0.88], [0.36, 0.48]], silver.base, 0.03);
  p.disc(0, -0.2, 0.19, look.night.base, ink);
  p.fill([[-0.13, -0.29], [-0.02, -0.33], [0.05, -0.24], [-0.05, -0.17], [-0.12, -0.2]], look.green.light);
  p.fill([[0.03, -0.13], [0.13, -0.16], [0.11, -0.06], [0.04, -0.05]], look.green.light);
  for (const [rx, ry, a, metal, wide] of rings) {
    p.line(loop(rx, ry, a, 1), ink, wide + p.rim * 2);
    p.line(loop(rx, ry, a, 1), metal.base, wide);
    if (wide > 0.07) p.dots(loop(rx, ry, a, 1), metal.line, 0.03, 0.09);
  }
  p.line(loop(0.74, 0.74, 0, 2), ink, 0.08 + p.rim * 2, true);
  p.line(loop(0.74, 0.74, 0, 2), brass.base, 0.08, true);
  p.line(loop(0.755, 0.755, 0, 2).slice(12, 19), brass.light, 0.028);
  drawScale(p, 0.775, 0.045, [12, 3, 1], brass.line, 0.012, 0, -0.2);
}

/** A star clock for the hand: a toothed disc, a handle and a long pointer. */
function drawNocturnal(p: Pen, look: Look, r: readonly number[], turn: number) {
  const metal = pick([look.copper, look.brass, look.green], r[0]);
  p.form([[-0.11, 0.3, 1], [-0.09, 0.62], [-0.16, 0.8], [-0.12, 0.98], [0, 1.04], [0.12, 0.98], [0.16, 0.8], [0.09, 0.62], [0.11, 0.3, 1]], metal.base);
  p.disc(0, 0.87, 0.045, look.ink);
  const y = -0.24;
  p.form(gearPoints(24, 0.7, 0, 0, y), metal.base);
  drawRing(p, 0.42, 0.62, metal, turn, 0, y);
  drawScale(p, 0.61, 0.1, [12, 2, look.engraving > 0.5 ? 3 : 1], metal.line, 0.013, 0, y);
  drawRing(p, 0, 0.42, look.silver, turn, 0, y);
  for (let i = 0; i < 8; i++) drawSign(p, i + 4, Math.cos((i / 8) * TAU) * 0.31, y + Math.sin((i / 8) * TAU) * 0.31, 0.11, (i / 8) * TAU + Math.PI / 2, look.silver.line);
  p.in(0, y, 1, 1, 0, (q) => {
    drawHand(q, r[1] * TAU, 0.92, 0.18, 0.07, look.brass.light, look, 0);
    drawRing(q, 0.05, 0.12, metal, turn);
    q.disc(0, 0, 0.05, look.ink);
  });
}

/** Four wheels in one another's teeth, without a case. */
function drawTrain(p: Pen, look: Look, r: readonly number[], turn: number) {
  const pitch = 0.0305;
  const first = { x: -0.34, y: -0.2, teeth: 18, turn: r[0] };
  const place = (from: typeof first, a: number, teeth: number) => {
    const far = (from.teeth + teeth) * pitch * 0.92;
    return { x: from.x + Math.cos(a) * far, y: from.y + Math.sin(a) * far, teeth, turn: a + Math.PI + Math.PI / teeth + ((a - from.turn) * from.teeth) / teeth };
  };
  const second = place(first, 0.32, 11);
  const third = place(second, 1.75, 13);
  [first, second, third].forEach((w, i) => drawGear(p, w.x, w.y, w.teeth * pitch, w.teeth, w.turn, [look.brass, look.silver, look.copper][wrapIndex(i + Math.floor(r[1] * 3), 3)], look, look.paper, turn));
}

// ── Small things, one unit in radius ──

type Small = (p: Pen, look: Look, r: readonly number[], turn: number) => void;
const SMALL: readonly Small[] = [
  // Dividers
  (p, look) => {
    for (const s of [-1, 1]) {
      p.form([[s * 0.02, -0.72, 1], [s * 0.16, -0.66], [s * 0.4, 0.3, 1], [s * 0.3, 0.32, 1], [-s * 0.02, -0.6, 1]], look.brass.base);
      p.form([[s * 0.4, 0.3, 1], [s * 0.3, 0.32, 1], [s * 0.45, 0.98, 1]], look.silver.base);
      p.line([[s * 0.09, -0.56], [s * 0.32, 0.22]], look.brass.light, 0.035);
    }
    p.line([[-0.3, 0.02], [0, 0.12], [0.3, 0.02]], p.edge, 0.06 + p.rim * 2);
    p.line([[-0.3, 0.02], [0, 0.12], [0.3, 0.02]], look.copper.base, 0.06);
    p.disc(0, -0.72, 0.17, look.brass.base, look.ink);
    p.disc(0, -0.72, 0.07, look.ink);
    p.form([[-0.05, -0.88, 1], [0.05, -0.88, 1], [0.07, -1, 1], [-0.07, -1, 1]], look.copper.base);
  },
  // A reading glass
  (p, look, _r, turn) => {
    p.form(ribbon([[0.14, 0.14], [0.5, 0.5], [0.9, 0.9]], [0.12, 0.17, 0.22], 4), look.wood);
    p.form(ribbon([[0.1, 0.1], [0.28, 0.28]], [0.16, 0.16], 3), look.brass.base);
    drawRing(p, 0.44, 0.58, look.brass, turn, -0.26, -0.26);
    p.disc(-0.26, -0.26, 0.45, lerpColor(look.paper, look.pale, 0.55), look.ink);
    p.line([[-0.56, -0.28], [-0.5, -0.46], [-0.34, -0.57]], look.pale, 0.08);
    p.line([[-0.12, 0.02], [0, -0.1]], withAlpha(look.night.base, 0.4), 0.05);
  },
  // A sand glass
  (p, look, r) => {
    p.form([[-0.4, -0.72, 1], [-0.42, -0.4], [-0.06, 0, 1], [-0.42, 0.4], [-0.4, 0.72, 1], [0.4, 0.72, 1], [0.42, 0.4], [0.06, 0, 1], [0.42, -0.4], [0.4, -0.72, 1]], lerpColor(look.paper, look.pale, 0.7));
    const h = mix(-0.5, -0.25, r[0]);
    p.fill([[-0.36, h, 1], [0.36, h, 1], [0.04, -0.02, 1], [-0.04, -0.02, 1]], look.red);
    p.fill([[-0.38, 0.7, 1], [-0.3, 0.5], [0, 0.26, 1], [0.3, 0.5], [0.38, 0.7, 1]], look.red);
    p.line([[0, 0], [0, 0.4]], look.red, 0.035);
    for (const s of [-1, 1]) {
      p.tube([[s * 0.5, -0.76], [s * 0.46, 0], [s * 0.5, 0.76]], look.wood, 0.08);
      p.form(box(-0.62, s * 0.8 - 0.1, 0.62, s * 0.8 + 0.1), look.brass.base);
      p.line([[-0.52, s * 0.8 - 0.03], [0.52, s * 0.8 - 0.03]], look.brass.light, 0.04);
    }
  },
  // One wheel
  (p, look, r, turn) => drawGear(p, 0, 0, 0.82, 10 + Math.floor(r[0] * 5) * 2, r[1], pick([look.copper, look.silver, look.brass], r[2]), look, look.paper, turn),
  // A sun medal
  (p, look, r, turn) => {
    const metal = pick([look.brass, look.copper, look.silver], r[0]);
    drawRing(p, 0, 0.76, metal, turn);
    p.dots(Array.from({ length: 12 }, (_, i): Pt => spoke((i / 12) * TAU, 0.66)).concat([spoke(0.01, 0.66)]), metal.line, 0.05, 0.13);
    drawSun(p, 0, 0, 0.56, metal.line, metal.light);
  },
  // A quill
  (p, look, r) => {
    const color = pick([look.pale, look.red, look.night.light], r[0]);
    p.form([[-0.62, 0.62, 1], [-0.56, 0.2], [-0.2, -0.4], [0.5, -0.94], [0.92, -0.98, 1], [0.86, -0.5], [0.36, 0.14], [0.2, 0.12, 1], [0.12, 0.34], [-0.2, 0.52], [-0.3, 0.44, 1]], color);
    p.line([[-0.92, 0.94], [-0.5, 0.5], [0.1, -0.16], [0.78, -0.82]], look.ink, 0.05);
    for (const k of [0.2, 0.36, 0.52, 0.68]) p.line([[mix(-0.62, 0.8, k), mix(0.62, -0.84, k)], [mix(-0.62, 0.8, k) + 0.24, mix(0.62, -0.84, k) + 0.02]], lerpColor(color, look.ink, 0.35), 0.03);
  },
  // A small dial with a lid
  (p, look, r, turn) => {
    p.in(0, -0.62, 1, 0.42, 0, (q) => drawRing(q, 0, 0.62, look.copper, turn));
    p.in(0, 0.2, 0.76, 0.76, 0, (q) => drawCompass(q, look, [r[0], 1, r[1], r[2], r[3]], turn));
    p.form(box(-0.14, -0.5, 0.14, -0.38), look.brass.base);
  },
  // A rule with an exact scale
  (p, look) => {
    p.form(box(-1, -0.17, 1, 0.17), look.brass.base);
    p.fill(box(-0.98, -0.15, 0.98, -0.07), look.brass.light);
    for (let i = 0; i <= 40; i++) if (i % 2 === 0 || p.fine < 0.02) p.line([[-0.94 + i * 0.047, 0.15], [-0.94 + i * 0.047, 0.15 - (i % 10 === 0 ? 0.2 : i % 5 === 0 ? 0.14 : 0.08)]], look.brass.line, 0.014);
    p.disc(0.9, -0.06, 0.05, look.ink);
  },
];
const TINY: readonly Small[] = [
  (p, look, r, turn) => drawGear(p, 0, 0, 0.9, 8 + Math.floor(r[0] * 3) * 2, r[1], pick([look.copper, look.silver, look.brass], r[2]), look, look.paper, turn),
  (p, look, r, turn) => {
    drawRing(p, 0, 0.7, r[0] < 0.5 ? look.silver : look.brass, turn);
    p.line([[-0.5, 0], [0.5, 0]], look.ink, 0.16);
  },
  (p, look, r) => {
    const color = pick([look.red, look.night.base, look.green.base], r[0]);
    p.disc(0, 0, 0.62, color, look.ink);
    p.disc(-0.2, -0.22, 0.17, lerpColor(color, look.pale, 0.7));
  },
  (p, look, r) => p.form(starOf(r[0] < 0.5 ? 5 : 6, 0.5, 0.9), look.brass.light),
];

// ── The map on the table ──

function drawIsland(p: Pen, rand: Rand, x: number, y: number, size: number, land: string, coast: string, line: string) {
  const r = rolls(rand, 14);
  const shape = blobPoints(rand, { x, y, rx: size, ry: size * mix(0.6, 0.95, r[0]), points: 13, irregularity: 0.34 }).map((q): Pt => [q.x, q.y]);
  const grown = (k: number): Pt[] => shape.map(([a, b]) => [x + (a - x) * k, y + (b - y) * k]);
  p.line(grown(1.2), withAlpha(line, 0.28), 0.0022, true);
  p.line(grown(1.11), withAlpha(line, 0.5), 0.0022, true);
  p.line(shape, line, 0.0085, true);
  p.fill(shape, land);
  p.clip(shape, () => p.line(shape, coast, 0.03, true));
  // Hills, trees and a town
  for (let i = 0; i < 6; i++) {
    const [hx, hy] = [x + (r[i + 1] - 0.5) * size * 1.0, y + (r[i + 7] - 0.4) * size * 0.8];
    if (i < 4) {
      p.form([[hx - 0.022, hy], [hx, hy - 0.034, 1], [hx + 0.022, hy]], land, line);
      p.line([[hx + 0.004, hy - 0.024], [hx + 0.012, hy - 0.004]], line, 0.002);
    } else {
      p.line([[hx, hy], [hx, hy - 0.014]], line, 0.003);
      p.disc(hx, hy - 0.022, 0.011, coast, line);
    }
  }
}

function drawSerpent(p: Pen, color: string, line: string) {
  for (const [x, s] of [[-0.5, 0.8], [0, 1]] as const) p.line([[x - 0.2 * s, 0.1], [x - 0.12 * s, -0.24 * s], [x + 0.12 * s, -0.24 * s], [x + 0.2 * s, 0.1]], line, 0.2);
  for (const [x, s] of [[-0.5, 0.8], [0, 1]] as const) p.line([[x - 0.2 * s, 0.1], [x - 0.12 * s, -0.24 * s], [x + 0.12 * s, -0.24 * s], [x + 0.2 * s, 0.1]], color, 0.13);
  p.form([[0.38, 0.1, 1], [0.42, -0.4], [0.6, -0.62], [0.86, -0.56], [1.0, -0.42, 1], [0.8, -0.36], [0.62, -0.38], [0.56, 0.1, 1]], color, line);
  p.disc(0.68, -0.5, 0.035, line);
  for (const x of [-0.85, -0.25, 0.25, 0.75]) p.line([[x - 0.14, 0.12], [x, 0.17], [x + 0.14, 0.12]], line, 0.03);
}

function drawShip(p: Pen, sail: string, hull: string, line: string) {
  p.form([[-0.6, 0.1, 1], [0.7, 0.02, 1], [0.44, 0.42], [-0.44, 0.42]], hull, line);
  p.line([[0, 0.1], [0, -0.86]], line, 0.05);
  p.form([[-0.4, -0.62, 1], [0.3, -0.68, 1], [0.46, -0.2], [0.34, 0.0, 1], [-0.34, 0.0, 1], [-0.22, -0.3]], sail, line);
  p.form([[0, -0.96, 1], [-0.34, -0.86, 1], [0, -0.78, 1]], hull, line);
  p.line([[-0.8, 0.46], [-0.4, 0.54], [0, 0.46], [0.4, 0.54], [0.8, 0.46]], line, 0.035);
}

// scheme-mode: tinted-ground (the chart takes a tint of the background; metals come from the warm, cool and pale colours)
export const astrolabeBrassDials: PatternGenerator = {
  name: 'astrolabe-brass-dials',
  displayName: 'Astrolabe Brass Dials',
  description:
    'Old star instruments on a sea chart: astrolabes with pierced plates, sundials, moon dials, planet dials, compasses and gears, with fine scales, engraved suns, chains and shining brass. Astronomy, navigation, antique, steampunk.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const instrumentSize = getParam(options, paramDefs, 'instrumentSize');
    const engraving = getParam(options, paramDefs, 'engraving');
    const tableItems = getParam(options, paramDefs, 'tableItems');
    const granularity = getParam(options, paramDefs, 'granularity') / instrumentSize;
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    let [pale, ink] = [tones[0], tones[tones.length - 1]];
    if (contrastRatio(pale, ink) < 4) {
      if (night) pale = lerpColor(pale, '#ffffff', 0.8);
      else ink = lerpColor(ink, '#000000', 0.8);
    }
    const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
    const single = middle.length < 2;
    const base = middle[0] ?? ink;
    const strong = single ? [0, 0.4, 0.66, 0.2, 0.54].map((t) => lerpColor(lerpColor(base, ink, 0.4), pale, t)) : middle;
    const hue = (degrees: number, tint: number, without: string[] = []) => {
      const left = without.reduce((list, color) => withoutColor(list, color), strong);
      return single ? lerpColor(lerpColor(base, ink, 0.4), pale, tint) : nearestHue(left, degrees);
    };
    const red = hue(8, 0.3);
    const gold = hue(44, 0.62, [red]);
    const green = hue(150, 0.4, [red, gold]);
    const blue = hue(215, 0.02, [red, gold, green]);
    const metal = (color: string, shine = 0.62, shade = 0.42): Metal => ({ dark: lerpColor(color, ink, shade), base: color, light: lerpColor(color, lerpColor(pale, '#ffffff', 0.4), shine), line: lerpColor(color, ink, mix(0.4, 0.9, engraving)) });
    const paper = night ? lerpColor(bg, blue, single ? 0.08 : 0.2) : lerpColor(lerpColor(bg, gold, single ? 0.06 : 0.12), blue, 0.05);
    const enamel = metal(lerpColor(blue, ink, night ? 0.4 : 0.22), 0.34, 0.5);
    const look: Look = {
      ink,
      pale: lerpColor(pale, '#ffffff', 0.25),
      brass: metal(gold),
      copper: metal(single ? hue(0, 0.42) : lerpColor(red, lerpColor(gold, ink, 0.35), 0.35)),
      silver: metal(lerpColor(lerpColor(pale, ink, 0.24), blue, 0.08), 0.8, 0.36),
      night: { ...enamel, line: lerpColor(enamel.base, pale, mix(0.45, 0.75, engraving)) },
      green: metal(green),
      red,
      gold,
      wood: lerpColor(lerpColor(red, gold, 0.3), ink, 0.5),
      paper,
      engraving,
    };

    ctx.save();
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, ink, 0.0016);
    const [shiftX, shiftY, kindRoll, midRoll] = rolls(place(0), 4);

    // ── The chart ──
    const far = night ? pale : ink;
    const line = lerpColor(paper, far, 0.42);
    const land = lerpColor(paper, single ? far : lerpColor(gold, green, 0.25), night ? 0.2 : 0.34);
    const coast = lerpColor(paper, single ? far : lerpColor(gold, red, 0.35), night ? 0.32 : 0.5);
    const grid = 0.21;
    for (let i = Math.floor(-halfX / grid) - 1; i <= Math.ceil(halfX / grid) + 1; i++) pen.line([[(i + shiftX) * grid, -halfY - 0.1], [(i + shiftX) * grid, halfY + 0.1]], lerpColor(paper, far, 0.12), 0.002);
    for (let j = Math.floor(-halfY / grid) - 1; j <= Math.ceil(halfY / grid) + 1; j++) pen.line([[-halfX - 0.1, (j + shiftY) * grid], [halfX + 0.1, (j + shiftY) * grid]], lerpColor(paper, far, 0.12), 0.002);
    const plot = 0.46;
    const shift = [shiftX * plot, shiftY * plot];
    for (let j = Math.floor((-halfY - shift[1]) / plot) - 1; j <= Math.ceil((halfY - shift[1]) / plot) + 1; j++) {
      for (let i = Math.floor((-halfX - shift[0]) / plot) - 1; i <= Math.ceil((halfX - shift[0]) / plot) + 1; i++) {
        const r = rolls(place(1, i, j), 5);
        const [x, y] = [shift[0] + (i + 0.5 + (r[1] - 0.5) * 0.4) * plot, shift[1] + (j + 0.5 + (r[2] - 0.5) * 0.4) * plot];
        if (!seen(x, y, 0.3)) continue;
        if (r[0] < 0.6) drawIsland(pen, place(2, i, j), x, y, mix(0.09, 0.19, r[3]), land, coast, line);
        else if (r[0] < 0.8) pen.in(x, y, 0.07, 0.07, 0, (p) => drawSerpent(p, lerpColor(paper, green, 0.5), line));
        else pen.in(x, y, 0.055, 0.055, (r[4] - 0.5) * 0.2, (p) => drawShip(p, lerpColor(paper, night ? pale : '#ffffff', 0.5), lerpColor(paper, red, 0.5), line));
      }
    }
    for (let j = Math.floor(-halfY / plot) - 2; j <= Math.ceil(halfY / plot) + 1; j++) {
      const [a, b] = rolls(place(3, j), 2);
      const y = shift[1] + (j + a) * plot;
      if (wrapIndex(j, 2)) continue;
      const route: Pt[] = [];
      for (let i = Math.floor(-halfX / 0.3) - 2; i <= Math.ceil(halfX / 0.3) + 2; i++) route.push([i * 0.3 + b * 0.3, y + 0.13 * Math.sin(i * 1.3 + a * 9)]);
      // Dashes start at a fixed place of the chart, not at the edge of the picture
      for (let k = 1; k < route.length - 2; k++) pen.dots([route[k], route[k + 1]], lerpColor(paper, red, 0.6), 0.007, 0.0299);
    }

    // ── The instruments ──
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.016,
      tiers: [
        { radius: 0.275, jitter: 0.07 },
        { radius: 0.145, jitter: 0.1, fill: 0.95 },
        { radius: 0.088, jitter: 0.12, fill: mix(0.05, 1, tableItems) },
        { radius: 0.03, jitter: 0.25, fill: mix(0.02, 0.8, tableItems) },
      ],
    }).map((item) => ({ ...item, x: (item.x - width / 2) / unit, y: (item.y - height / 2) / unit, r: item.r / unit, own: rolls(item.rand, 12) }));
    for (const { x, y, r, tier, own } of items) {
      if (tier > 1 || !seen(x, y, r + 0.55)) continue;
      if (own[11] < (tier ? 0.25 : 0.8)) {
        // Chains lie under everything else
        const lean = tier ? (own[10] - 0.5) * 1.2 : (own[10] - 0.5) * 0.7;
        const up = -Math.PI / 2 + lean;
        const way = own[9] < 0.5 ? -1 : 1;
        const from: [number, number] = [x + Math.cos(up) * r * 1.12, y + Math.sin(up) * r * 1.12];
        const step = (n: number, side: number): Pt => [from[0] + Math.cos(up + way * side) * n, from[1] + Math.sin(up + way * side) * n];
        drawChain(pen, [from, step(0.08, 0.2), step(0.17, 1), step(0.3, 1.35), step(0.38, 1.0), step(0.47, 1.15)], tier ? 0.009 : 0.012, tier ? look.silver : look.brass);
      }
    }
    for (const { x, y, r, tier, rotation, own } of [...items].sort((a, b) => b.tier - a.tier)) {
      if (!seen(x, y, r * 1.4)) continue;
      const lean = tier === 0 ? (own[10] - 0.5) * 0.7 : tier === 1 ? (own[10] - 0.5) * 1.2 : rotation;
      const spot = Math.floor(x / 0.55) + 2 * Math.floor(y / 0.55);
      const kind = wrapIndex(Math.floor(x / 0.3) + 2 * Math.floor(y / 0.3) + Math.floor(midRoll * 5), 5);
      if (tier === 0 || (tier === 1 && kind !== 2 && kind !== 3)) {
        pen.in(x + 0.05 * r, y + 0.075 * r, r, r, lean, (p) => p.disc(0, tier === 1 && kind === 1 ? -0.24 : 0, tier === 1 && kind === 1 ? 0.7 : 0.93, withAlpha(ink, 0.3)));
      }
      pen.in(x, y, r, r, lean, (p) => {
        if (tier === 0) [drawAstrolabe, drawSundial, drawMoonDial, drawPlanetDial, drawGearDial][wrapIndex(spot + Math.floor(kindRoll * 5), 5)](p, look, own, lean);
        else if (tier === 1) {
          if (kind === 2) drawArmillary(p, look, own);
          else (kind === 1 ? drawNocturnal : kind === 3 ? drawTrain : drawCompass)(p, look, own, lean);
        } else if (tier === 2) SMALL[Math.floor(own[8] * SMALL.length)](p, look, own, lean);
        else TINY[Math.floor(own[8] * TINY.length)](p, look, own, lean);
      });
    }
    ctx.restore();
  },
};
