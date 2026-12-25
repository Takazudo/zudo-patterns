import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slideWidth', label: 'Slide Width', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tangle', label: 'Tangle', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'splashing', label: 'Splashing', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[mod(i, n)] : points[clamp(i, 0, n - 1)]);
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
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
    /** Rims that are already known */
    readonly darks = new Map<string, string>(),
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim, this.darks));
    ctx.restore();
  }
  /** The rim of a colour. See-through colours get a see-through rim. */
  dark(color: string) {
    let dark = this.darks.get(color);
    if (!dark) this.darks.set(color, (dark = color.startsWith('#') ? lerpColor(color, this.ink, 0.76) : withAlpha(this.ink, 0.5)));
    return dark;
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = this.dark(color);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(this.dark(color), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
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

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Lightest and darkest colour, the strong ones between them, and skin that belongs to the palette */
function readPalette(bg: string, fgColors: readonly string[]) {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const single = new Set([ink, pale, ...strong]).size < 3;
  const brights = single ? (night ? [0.8, 0.42, 0.62] : [0.16, 0.5, 0.32]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
  const warm = hasWarmth(fgColors) && !single;
  const skins = warm ? ['#8a573a', '#d39a70', '#6b4027', '#efc19a'] : [0.86, 0.56, 0.72].map((by) => lerpColor(ink, pale, by));
  const hairs = warm ? ['#2b1c18', '#4a2a1c', lerpColor(ink, '#5a3a28', 0.4)] : [ink, lerpColor(ink, pale, 0.2)];
  return { pale, ink, night, single, brights, warm, skins, hairs, paint: paintBox(brights, bg) };
}
type PaletteReading = ReturnType<typeof readPalette>;

interface Look extends PaletteReading {
  water: string;
  foam: string;
  deck: string;
  wood: string;
  red: string;
  gold: string;
  green: string;
  blue: string;
}

// ── Space. x and y lie on the ground, z goes up, and we look along (1, 1, 1). ─

type Spot = readonly [number, number, number];
const project = ([x, y, z]: Spot): Dot => [(x - y) * 0.866, (x + y) * 0.5 - z];
/** What is larger here lies in front. */
const nearness = ([x, y, z]: Spot) => x + y + z;
const add = (a: Spot, b: Spot, by = 1): Spot => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const facing = (n: Spot) => (n[0] + n[1] + n[2]) * 0.577;
/** Light from the upper left, 0 to 1 */
const lit = (n: Spot) => clamp(0.5 + (n[0] * -0.35 + n[1] * 0.42 + n[2] * 0.72) * 0.5);
const flat = (ctx: Ctx, points: readonly Spot[]) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...project(point)) : ctx.moveTo(...project(point))));
  ctx.closePath();
};
const circle = (x: number, y: number, z: number, r: number, count = 28): Spot[] => Array.from({ length: count }, (_, i) => [x + Math.cos((i / count) * TAU) * r, y + Math.sin((i / count) * TAU) * r, z]);

interface Sprite {
  near: number;
  draw: () => void;
}

// ── People in sporty swimwear, as bones in space. One unit tall, +x is forward. ─

interface Bones {
  hip: Spot;
  neck: Spot;
  /** Right first, then left: elbow and hand */
  arms: readonly [readonly [Spot, Spot], readonly [Spot, Spot]];
  legs: readonly [readonly [Spot, Spot], readonly [Spot, Spot]];
}
const both = (a: Spot, b: Spot): readonly [readonly [Spot, Spot], readonly [Spot, Spot]] => [[[a[0], -a[1], a[2]], [b[0], -b[1], b[2]]], [a, b]];
const SITS: Bones = { hip: [0, 0, 0.1], neck: [-0.12, 0, 0.46], arms: both([-0.06, 0.24, 0.62], [0.02, 0.24, 0.86]), legs: both([0.28, 0.09, 0.24], [0.52, 0.09, 0.07]) };
const LEANS: Bones = { ...SITS, neck: [-0.24, 0, 0.4], arms: both([-0.26, 0.24, 0.24], [-0.32, 0.22, 0.05]) };
const DIVES: Bones = { hip: [-0.1, 0, 0.12], neck: [0.27, 0, 0.18], arms: both([0.46, 0.17, 0.14], [0.68, 0.08, 0.1]), legs: both([-0.36, 0.09, 0.1], [-0.6, 0.09, 0.16]) };
const LIES: Bones = { hip: [0, 0, 0.09], neck: [-0.36, 0, 0.13], arms: both([-0.36, 0.26, 0.2], [-0.52, 0.1, 0.2]), legs: both([0.27, 0.08, 0.14], [0.52, 0.07, 0.08]) };
const SURFS: Bones = { hip: [0, 0, 0.42], neck: [0.05, 0, 0.72], arms: both([0.05, 0.26, 0.72], [0.1, 0.46, 0.78]), legs: [[[0.2, -0.02, 0.26], [0.22, -0.02, 0.05]], [[-0.16, 0.02, 0.24], [-0.24, 0.02, 0.05]]] };
const STANDS: Bones = { hip: [0, 0, 0.45], neck: [0, 0, 0.77], arms: both([0.02, 0.17, 0.62], [0.1, 0.16, 0.45]), legs: both([0.02, 0.06, 0.24], [0, 0.06, 0.03]) };
const WAVES: Bones = { ...STANDS, arms: [[[0.02, -0.17, 0.62], [0.1, -0.16, 0.45]], [[0.02, 0.22, 0.86], [0.06, 0.2, 1.08]]] };
const FLOATS: Bones = { hip: [0, 0, -0.2], neck: [0, 0, 0.1], arms: both([0.1, 0.22, 0.08], [0.26, 0.2, 0.04]), legs: both([0, 0, -0.2], [0, 0, -0.2]) };
const CURLS: Bones = { hip: [0, 0, 0.1], neck: [-0.02, 0, 0.4], arms: both([0.16, 0.18, 0.3], [0.3, 0.05, 0.22]), legs: both([0.26, 0.08, 0.32], [0.16, 0.08, 0.06]) };

interface Swimmer {
  skin: string;
  hair: string;
  suit: string;
  second: string;
  cap: boolean;
  shorts: boolean;
}

function drawSwimmer(pen: Pen, at: Spot, heading: number, slope: number, size: number, bones: Bones, who: Swimmer) {
  const [c, s, cs, sn] = [Math.cos(heading), Math.sin(heading), Math.cos(slope), Math.sin(slope)];
  const place = ([x, y, z]: Spot): Spot => [at[0] + size * (c * (x * cs + z * sn) - s * y), at[1] + size * (s * (x * cs + z * sn) + c * y), at[2] + size * (z * cs - x * sn)];
  const dot = (spot: Spot) => project(place(spot));
  const { hip, neck, arms, legs } = bones;
  const { skin, hair, suit, second, cap, shorts } = who;
  // The left side is nearer when it points to the viewer.
  const order = c - s > 0 ? [0, 1] : [1, 0];
  const towards = c + s > 0;
  // Too small for rims and faces: one stroke for every limb
  if (size * pen.pixel < 14) {
    for (const i of order) {
      pen.line(skin, 0.15 * size, dot(hip), dot(legs[i][0]), dot(legs[i][1]));
      pen.line(skin, 0.11 * size, dot([neck[0], (i ? 1 : -1) * 0.13, neck[2] - 0.05]), dot(arms[i][0]), dot(arms[i][1]));
    }
    pen.line(suit, 0.28 * size, dot(hip), dot([neck[0], neck[1], neck[2] - 0.08]));
    const [hx, hy] = dot([neck[0] * 1.2 + 0.02, 0, neck[2] + 0.13]);
    pen.disc(cap ? second : hair, hx, hy, 0.14 * size);
    if (towards) pen.disc(skin, hx, hy + 0.04 * size, 0.1 * size);
    return;
  }
  const parts: { near: number; draw: () => void }[] = [];
  for (const i of order) {
    const side = i ? 1 : -1;
    const shoulder: Spot = [neck[0], neck[1] + side * 0.13, neck[2] - 0.05];
    const socket: Spot = [hip[0], hip[1] + side * 0.06, hip[2]];
    const near = side * (c - s) * 0.3;
    parts.push({ near: near - 0.05, draw: () => {
      const [knee, foot] = legs[i];
      pen.limb(skin, 0.1 * size, dot(socket), dot(knee), dot(foot));
      if (shorts) pen.limb(second, 0.125 * size, dot(socket), dot([mix(socket[0], knee[0], 0.62), mix(socket[1], knee[1], 0.62), mix(socket[2], knee[2], 0.62)]));
    } });
    parts.push({ near: near + 0.04, draw: () => pen.limb(skin, 0.075 * size, dot(shoulder), dot(arms[i][0]), dot(arms[i][1])) });
  }
  parts.push({ near: 0, draw: () => {
    pen.limb(suit, 0.23 * size, dot(hip), dot([neck[0], neck[1], neck[2] - 0.08]));
    pen.line(second, 0.05 * size, dot([mix(hip[0], neck[0], 0.5), -0.09, mix(hip[2], neck[2], 0.5)]), dot([mix(hip[0], neck[0], 0.5), 0.09, mix(hip[2], neck[2], 0.5)]));
  } });
  parts.sort((a, b) => a.near - b.near).forEach(({ draw }) => draw());
  const lean: Spot = [neck[0] - hip[0], 0, neck[2] - hip[2]];
  const long = Math.hypot(lean[0], lean[2]) || 1;
  const head: Spot = [neck[0] + (lean[0] / long) * 0.12 + 0.03, 0, neck[2] + (lean[2] / long) * 0.12 + 0.02];
  const [hx, hy] = dot(head);
  const [fx, fy] = dot([head[0] + 0.07, 0, head[2] - 0.02]);
  const cover = () => pen.ball(cap ? second : hair, hx + (hx - fx) * 0.35, hy - 0.022 * size, 0.125 * size);
  const face = () => pen.ball(skin, hx + (fx - hx) * 0.45, hy + (fy - hy) * 0.45 + 0.02 * size, 0.1 * size, 0.105 * size);
  if (towards) {
    cover();
    face();
    const eye = (y: number) => {
      const [x, z] = dot([head[0] + 0.16, y, head[2] + 0.0]);
      pen.disc(pen.ink, x, z, Math.max(0.016 * size, 0.45 / pen.pixel));
    };
    eye(-0.045);
    eye(0.045);
  } else {
    face();
    cover();
  }
}

/** Swim ring that lies at the height z */
function drawRing(pen: Pen, [x, y, z]: Spot, r: number, color: string, second: string, part: 'back' | 'front' | 'all' = 'all') {
  const [cx, cy] = project([x, y, z]);
  const [rx, ry] = [r * 1.22, r * 0.72];
  const { ctx } = pen;
  const [from, to] = part === 'back' ? [Math.PI, TAU] : part === 'front' ? [0, Math.PI] : [0, TAU];
  ctx.lineCap = part === 'all' ? 'butt' : 'round';
  for (const [color2, wide, a, b] of [[pen.dark(color), 0.62 * r + 2.4 * pen.rim, from, to], [color, 0.62 * r, from, to]] as const) {
    ctx.strokeStyle = color2;
    ctx.lineWidth = wide;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.76, ry * 0.76, 0, a, b);
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  ctx.strokeStyle = second;
  ctx.lineWidth = 0.62 * r;
  for (let i = 0; i < 6; i++) {
    const a = ((i + 0.3) / 6) * TAU;
    if (a < from || a + 0.4 > to + 0.01) continue;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.76, ry * 0.76, 0, a, a + 0.42);
    ctx.stroke();
  }
}

/** Duck, one unit long, on the water line y = 0, facing right */
function drawDuck(pen: Pen, body: string, beak: string) {
  pen.blob(body, [[-0.56, -0.44], [-0.4, -0.3], [-0.1, -0.32], [0.12, -0.36], [0.4, -0.24], [0.4, -0.04], [0.2, 0.08], [-0.24, 0.08], [-0.46, -0.08]]);
  pen.blob(beak, [[0.42, -0.62], [0.62, -0.58], [0.6, -0.5], [0.42, -0.48]]);
  pen.ball(body, 0.26, -0.56, 0.22);
  pen.blob(pen.dark(body), [[-0.3, -0.16], [-0.06, -0.24], [0.14, -0.14], [-0.04, -0.04]], 0);
  pen.blob(body, [[-0.28, -0.19], [-0.06, -0.26], [0.12, -0.17], [-0.06, -0.08]], 0);
  pen.disc(pen.ink, 0.33, -0.6, 0.034);
}

// ── Slides ──────────────────────────────────────────────────────────────────

interface Section {
  at: Spot;
  /** Level direction across the slide */
  across: Spot;
  heading: number;
  slope: number;
}

/** Seven shades of a colour, from the shadow to the light */
const ramp = (color: string, look: Look) => Array.from({ length: 7 }, (_, i) => (i < 4 ? lerpColor(color, look.ink, 0.46 - i * 0.14) : lerpColor(color, look.pale, (i - 4) * 0.16)));

function makeSections(path: (t: number) => Spot, count: number): Section[] {
  return Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const [a, b] = [path(Math.max(0, t - 0.004)), path(Math.min(1, t + 0.004))];
    const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const level = Math.hypot(dx, dy) || 1e-6;
    return { at: path(t), across: [-dy / level, dx / level, 0], heading: Math.atan2(dy, dx), slope: Math.atan2(-dz, level) };
  });
}

/** One short piece of a slide. An open one is half a pipe with water, a closed one is a tube. */
function drawPiece(pen: Pen, look: Look, a: Section, b: Section, w: number, shades: readonly string[], closed: boolean, index: number, faces: number) {
  const { ctx } = pen;
  const wall = ({ at, across }: Section, phi: number): Spot => add([at[0], at[1], at[2] + w * (closed ? 1 : 0.86) * (1 - Math.sin(phi))], across, w * Math.cos(phi));
  const span = closed ? TAU : Math.PI;
  const angles = Array.from({ length: faces + 1 }, (_, k) => (k / faces) * span);
  const [pa, pb] = [angles.map((phi) => project(wall(a, phi))), angles.map((phi) => project(wall(b, phi)))];
  // Dark edge along both sides
  const [dx, dy] = [pb[0][0] - pa[0][0], pb[0][1] - pa[0][1]];
  const side = ([x, y]: Dot) => -x * dy + y * dx;
  const edge = (dots: Dot[], sign: number) => dots.reduce((best, dot) => (side(dot) * sign > side(best) * sign ? dot : best));
  ctx.strokeStyle = pen.dark(shades[3]);
  ctx.lineWidth = 2 * Math.max(pen.rim, 0.6 / pen.pixel);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const sign of [-1, 1]) {
    ctx.moveTo(...edge(pa, sign));
    ctx.lineTo(...edge(pb, sign));
  }
  ctx.stroke();
  const order = angles.slice(0, -1).map((phi, k) => {
    const middle = (phi + angles[k + 1]) / 2;
    const inward: Spot = [-a.across[0] * Math.cos(middle), -a.across[1] * Math.cos(middle), Math.sin(middle)];
    return { k, middle, inward, near: nearness(wall(a, middle)) };
  }).sort((p, q) => p.near - q.near);
  // Pieces overlap a little, so no seams show.
  const past = (p: Dot, q: Dot): Dot => [q[0] + (q[0] - p[0]) * 0.12, q[1] + (q[1] - p[1]) * 0.12];
  for (const { k, middle, inward } of order) {
    const inside = facing(inward) > 0;
    if (closed && inside) continue;
    const normal: Spot = inside ? inward : [-inward[0], -inward[1], -inward[2]];
    const wet = !closed && inside && middle > 0.95 && middle < 2.2;
    ctx.fillStyle = wet ? (index % 5 === 0 ? look.foam : look.water) : shades[clamp(Math.floor(lit(normal) * 7) - (inside && !closed ? 0 : 1), 0, 6)];
    ctx.beginPath();
    ctx.moveTo(...pa[k]);
    ctx.lineTo(...past(pa[k], pb[k]));
    ctx.lineTo(...past(pa[k + 1], pb[k + 1]));
    ctx.lineTo(...pa[k + 1]);
    ctx.fill();
  }
  if (closed) {
    // Rings that hold the tube together, and a long shine
    if (index % 7 === 0) {
      ctx.strokeStyle = shades[1];
      ctx.lineWidth = w * 0.2;
      ctx.beginPath();
      let open = false;
      for (let k = 0; k <= faces * 2; k++) {
        const phi = (k / (faces * 2)) * TAU;
        const out: Spot = [a.across[0] * Math.cos(phi), a.across[1] * Math.cos(phi), -Math.sin(phi)];
        if (facing(out) < -0.02) {
          open = false;
          continue;
        }
        if (open) ctx.lineTo(...project(wall(a, phi)));
        else ctx.moveTo(...project(wall(a, phi)));
        open = true;
      }
      ctx.stroke();
    }
    if (faces < 9) return;
    ctx.strokeStyle = shades[6];
    ctx.lineWidth = w * 0.16;
    ctx.beginPath();
    ctx.moveTo(...project(wall(a, 4.35)));
    ctx.lineTo(...project(wall(b, 4.35)));
    ctx.stroke();
    return;
  }
  // Rolled rims
  ctx.lineCap = 'butt';
  for (const k of [0, faces]) for (const [color, wide, on] of [[pen.dark(shades[3]), 0.27 * w + 2 * Math.max(pen.rim, 0.6 / pen.pixel), 0.02], [shades[6], 0.27 * w, 0.3]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.beginPath();
    ctx.moveTo(pa[k][0] - (pb[k][0] - pa[k][0]) * 0.1, pa[k][1] - (pb[k][1] - pa[k][1]) * 0.1);
    ctx.lineTo(pb[k][0] + (pb[k][0] - pa[k][0]) * on, pb[k][1] + (pb[k][1] - pa[k][1]) * on);
    ctx.stroke();
  }
}

// ── On the deck ─────────────────────────────────────────────────────────────

function drawPalm(pen: Pen, look: Look, roll: number) {
  const lean = (roll - 0.5) * 0.16;
  const trunk: Dot[] = [[0, 0], [lean * 0.4, -0.16], [lean, -0.32]];
  pen.limb(look.wood, 0.03, ...trunk);
  for (let i = 1; i < 6; i++) pen.line(pen.dark(look.wood), 0.005, [mix(0, lean, i / 6) - 0.012, -i * 0.052], [mix(0, lean, i / 6) + 0.012, -i * 0.052 - 0.006]);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + roll * 3;
    const [c, s] = [Math.cos(a), Math.sin(a) * 0.55];
    pen.blob(i % 2 ? look.green : lerpColor(look.green, look.ink, 0.18), [[lean, -0.32], [lean + c * 0.09 - s * 0.03, -0.37 + s * 0.05], [lean + c * 0.17, -0.31 + s * 0.13], [lean + c * 0.19, -0.27 + s * 0.15], [lean + c * 0.09 + s * 0.03, -0.32 + s * 0.09]]);
  }
  for (const x of [-0.016, 0.018]) pen.ball(look.wood, lean + x, -0.31, 0.017);
}

function drawShade(pen: Pen, a: string, b: string) {
  pen.line(pen.ink, 0.01, [0, 0], [0, -0.17]);
  for (let i = 0; i < 6; i++) {
    const at = (k: number): Dot => [Math.cos((k / 6) * Math.PI) * -0.12, -0.15 + Math.sin((k / 6) * Math.PI) * 0.045];
    pen.poly(i % 2 ? a : b, [[0, -0.215], at(i), at(i + 1)]);
  }
  pen.ball(b, 0, -0.218, 0.009);
}

const ROOFS: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  // Tent
  (pen, a, b) => {
    for (let i = 0; i < 8; i++) {
      const at = (k: number): Dot => [Math.cos((k / 8) * Math.PI) * -0.235, 0.1 * Math.sin((k / 8) * Math.PI)];
      pen.poly(i % 2 ? a : b, [[0, -0.2], at(i), at(i + 1)]);
    }
    pen.line(pen.ink, 0.008, [0, -0.2], [0, -0.29]);
    pen.poly(a, [[0, -0.29], [0.08, -0.265], [0, -0.24]]);
  },
  // Toadstool
  (pen, a, b) => {
    pen.blob(a, [[-0.24, 0.02], [-0.2, -0.12], [0, -0.21], [0.2, -0.12], [0.24, 0.02], [0.12, 0.085], [-0.12, 0.085]]);
    for (const [x, y, r] of [[-0.13, -0.05, 0.03], [0, -0.12, 0.036], [0.12, -0.06, 0.032], [-0.03, 0.0, 0.026], [0.07, 0.035, 0.022]]) pen.ball(b, x, y, r, r * 0.8);
  },
  // Shell
  (pen, a, b) => {
    pen.blob(a, [[-0.24, 0.0], [-0.21, -0.12], [-0.12, -0.2], [0, -0.23], [0.12, -0.2], [0.21, -0.12], [0.24, 0], [0.12, 0.08], [0, 0.1], [-0.12, 0.08]]);
    for (let i = -3; i <= 3; i++) pen.line(b, 0.014, [i * 0.028, -0.2 + Math.abs(i) * 0.012], [i * 0.056, -0.06], [i * 0.066, 0.07 - Math.abs(i) * 0.02]);
  },
];

// scheme-mode: semantic — slides and swimwear in the strong colours, water in the nearest blue, the deck close to the background
export const waterslideTowerTangle: PatternGenerator = {
  name: 'waterslide-tower-tangle',
  displayName: 'Waterslide Tower Tangle',
  description:
    'A water park in the round: open slides and closed tubes wind around striped towers, over and under each other and always downhill, with a queue on the stairs, swim rings, a giant duck and splashes in every pool. Isometric summer fun.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slideWidth = getParam(options, paramDefs, 'slideWidth');
    const tangle = getParam(options, paramDefs, 'tangle');
    const splashing = getParam(options, paramDefs, 'splashing');
    const short = Math.min(width, height);
    // A tower needs room for its loops, so there is a smallest one.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), short / 110);
    const place = forkPlaces(rand);
    const unit = (short / granularity) * 0.63;

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, brights, paint } = palette;
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(205, 0.8)];
    const water = single ? lerpColor(ink, pale, night ? 0.34 : 0.62) : lerpColor(lerpColor(blue, pale, 0.32), bg, night ? 0.16 : 0);
    const look: Look = {
      ...palette,
      red,
      gold,
      green,
      blue,
      water,
      foam: lerpColor(water, pale, 0.75),
      deck: single ? lerpColor(bg, night ? pale : ink, 0.08) : lerpColor(bg, gold, night ? 0.14 : 0.16),
      wood: single ? lerpColor(ink, pale, 0.45) : lerpColor(lerpColor(red, gold, 0.6), ink, 0.36),
    };
    const [shiftX, shiftY, colorRoll] = rolls(place(0), 3);
    const slideColors = [...brights].sort((a, b) => contrastRatio(b, water) - contrastRatio(a, water)).slice(0, 5);

    ctx.fillStyle = look.deck;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const CELL = 1.17;
    const HIGH = 0.62;
    const pipe = 0.043 * slideWidth;
    const seen = ([x, y]: Dot, reach: number) => Math.abs(x) < halfX + reach && Math.abs(y) < halfY + reach;

    const cells: { i: number; k: number; x: number; y: number }[] = [];
    const far = Math.ceil((halfX / 0.866 + 2 * halfY + 2.4) / CELL);
    for (let i = -far; i <= far; i++) for (let k = -far; k <= far; k++) {
      const [dx, dy] = rolls(place(1, i, k), 2);
      const [x, y] = [(i + shiftX - 0.5 + (dx - 0.5) * 0.11) * CELL, (k + shiftY - 0.5 + (dy - 0.5) * 0.11) * CELL];
      const [sx, sy] = project([x, y, 0]);
      if (Math.abs(sx) < halfX + 0.9 && sy > -halfY - 0.6 && sy < halfY + 1.4) cells.push({ i, k, x, y });
    }

    // Deck tiles run along both ground directions.
    ctx.strokeStyle = lerpColor(look.deck, night ? pale : ink, 0.13);
    ctx.lineWidth = 0.004;
    ctx.beginPath();
    const tile = 0.098;
    const lines = Math.ceil((halfX / 0.866 + 2 * halfY) / 2 / tile) + 2;
    const wide = halfX * 2 + 2;
    for (let i = -lines * 2; i <= lines * 2; i++) {
      const c = i * tile * 0.5 * 2;
      ctx.moveTo(-wide, c - wide * 0.577);
      ctx.lineTo(wide, c + wide * 0.577);
      ctx.moveTo(-wide, c + wide * 0.577);
      ctx.lineTo(wide, c - wide * 0.577);
    }
    ctx.stroke();

    const sprites: Sprite[] = [];
    const swimmerOf = (own: Rand): Swimmer => {
      const [s, h, t, u, cap, shorts] = rolls(own, 6);
      const suit = pick(brights, t);
      const skin = contrastingColor(suit, [pick(palette.skins, s), ...palette.skins], 1.35);
      return { skin, hair: contrastingColor(skin, [pick(palette.hairs, h), ink, pale], 1.6), suit, second: contrastingColor(suit, [pick([pale, ...brights], u), pale, ink], 1.3), cap: cap < 0.3, shorts: shorts < 0.55 };
    };
    const PERSON = 0.125;
    const small = PERSON * unit < 14;
    const swimmer = (spot: Spot, heading: number, slope: number, bones: Bones, who: Swimmer, size = PERSON, lift = 0.6) => {
      if (seen(project(spot), 0.15)) sprites.push({ near: nearness(spot) + size * lift, draw: () => drawSwimmer(pen, spot, heading, slope, size, bones, who) });
    };
    const drops = (spot: Spot, roll: number, size: number, most: number) => {
      const [cx, cy] = project(spot);
      const count = small ? Math.ceil(most / 2) : most;
      for (let i = 0; i < count; i++) {
        const a = Math.PI * (1.08 + ((i + mod(roll * 7 + i * 0.37, 1) * 0.6) / count) * 0.86);
        const long = size * (0.55 + mod(roll * 13 + i * 0.618, 1) * 0.75);
        const [x, y] = [cx + Math.cos(a) * long, cy + Math.sin(a) * long];
        const r = size * (0.07 + mod(roll * 5 + i * 0.29, 1) * 0.09);
        pen.blob(look.foam, [[x, y - r], [x + r * 0.9, y + r * 0.3], [x, y + r], [x - r * 0.9, y + r * 0.3]], small ? 0 : 0.0022);
      }
    };

    for (const { i, k, x, y } of cells) {
      const own = place(2, i, k);
      const [phase, waveA, waveB, roofRoll, kindRoll, bridgeRoll, duckRoll, spin] = rolls(own, 8);
      const turn = spin < 0.5 ? 1 : -1;
      const at = (a: number, r: number, z = 0): Spot => [x + Math.cos(a) * r, y + Math.sin(a) * r, z];
      const shore = (a: number) => 0.5 + 0.022 * Math.sin(2 * a + waveA * TAU) + 0.012 * Math.sin(3 * a + waveB * TAU);
      const bank = (grow: number, z: number) => Array.from({ length: 44 }, (_, n) => at((n / 44) * TAU, shore((n / 44) * TAU) + grow, z));

      // Pool: rim, wall and water a step lower
      const edge = lerpColor(pale, look.water, 0.12);
      pen.form(edge, (c) => flat(c, bank(0.034, 0)));
      const wallColor = lerpColor(look.water, ink, 0.42);
      pen.form(wallColor, (c) => flat(c, bank(0, 0)));
      ctx.save();
      ctx.beginPath();
      flat(ctx, bank(0, 0));
      ctx.clip();
      ctx.fillStyle = look.water;
      ctx.beginPath();
      flat(ctx, bank(0.004, -0.028));
      ctx.fill();
      const wash = place(3, i, k);
      for (let n = 0; n < (small ? 12 : 34); n++) {
        const [a, r, s] = rolls(wash, 3);
        const [cx, cy] = project(at(a * TAU, 0.18 + Math.sqrt(r) * 0.31, -0.02));
        pen.line(s < 0.6 ? look.foam : lerpColor(look.water, ink, 0.16), 0.005, [cx - 0.02 - s * 0.02, cy], [cx - 0.008, cy - 0.007], [cx + 0.008, cy + 0.004], [cx + 0.022 + s * 0.015, cy - 0.002]);
      }

      // Slides are strands of one screw, so they never meet, however far they swing out.
      const strands = tangle > 0.45 ? 3 : 2;
      const turns = 0.85 + tangle * 0.75;
      const petals = 2 + Math.floor(waveB * 2);
      const slides = Array.from({ length: strands }, (_, n) => {
        const from = phase * TAU + (n / strands) * TAU * turn;
        const swing = 0.03 + tangle * 0.065;
        const path = (t: number): Spot => {
          const a = from + turn * turns * TAU * t;
          const body = 0.262 + swing * Math.sin(petals * a + waveA * TAU + n * 2.4) + 0.02 * Math.sin(a * 1.3 + n);
          const out = clamp(t / 0.1);
          const end = clamp((t - 0.86) / 0.14);
          const r = mix(mix(0.13, body, out * out * (3 - 2 * out)), 0.33, end * end * (3 - 2 * end));
          return at(a, r, mix(HIGH, 0.004, clamp(t + 0.012 * Math.sin(t * 17 + n * 2) * Math.sin(t * Math.PI))));
        };
        const color = slideColors[mod(n + Math.floor(colorRoll * 5) + i + k * 2, slideColors.length)];
        return { path, n, closed: mod(n + Math.floor(kindRoll * 3), 3) === 0, shades: ramp(color, look), end: from + turn * turns * TAU };
      });
      // Shadows on the water
      ctx.strokeStyle = withAlpha(ink, night ? 0.26 : 0.13);
      ctx.lineWidth = pipe * 1.7;
      ctx.lineJoin = 'round';
      for (const { path } of slides) {
        ctx.beginPath();
        for (let n = 0; n <= 40; n++) {
          const [px, py, pz] = path(0.05 + (n / 40) * 0.95);
          const dot = project([px + pz * 0.1, py - pz * 0.04, -0.02]);
          if (n) ctx.lineTo(...dot);
          else ctx.moveTo(...dot);
        }
        ctx.stroke();
      }
      ctx.restore();

      const [topX, topY] = project([x, y, HIGH]);
      if (!seen([topX, topY + HIGH / 2], 0.9)) continue;

      // Island with the stairs, and a bridge that keeps clear of the slides' ends
      const bridge = Array.from({ length: 12 }, (_, n) => ((n + bridgeRoll) / 12) * TAU).reduce((best, a) => {
        const free = (b: number) => Math.min(...slides.map(({ end }) => Math.abs(mod(b - end - turn * 0.35 + Math.PI, TAU) - Math.PI)));
        return free(a) > free(best) ? a : best;
      });
      const stone = lerpColor(look.deck, pale, 0.4);
      const [bc, bs] = [Math.cos(bridge), Math.sin(bridge)];
      const plank = (r: number, by: number): Spot => [x + bc * r - bs * by, y + bs * r + bc * by, 0.012];
      pen.form(look.wood, (c) => flat(c, [plank(0.12, -0.045), plank(0.55, -0.045), plank(0.55, 0.045), plank(0.12, 0.045)]));
      for (let n = 0; n < 10; n++) pen.line(pen.dark(look.wood), 0.004, project(plank(0.16 + n * 0.042, -0.045)), project(plank(0.16 + n * 0.042, 0.045)));
      pen.form(lerpColor(stone, ink, 0.3), (c) => flat(c, circle(x, y, -0.015, 0.142)));
      pen.form(stone, (c) => flat(c, circle(x, y, 0.012, 0.142)));

      // Middle post, winding stairs and the queue
      const post = lerpColor(look.wood, pale, 0.25);
      const floors = 11;
      for (let n = 0; n < floors; n++) {
        const [z0, z1] = [(n / floors) * HIGH, ((n + 1) / floors) * HIGH];
        sprites.push({ near: x + y + (z0 + z1) / 2, draw: () => {
          const [px, py] = project([x, y, z0]);
          pen.box(n % 2 ? post : lerpColor(post, red, single ? 0.3 : 0.75), px - 0.036, py - (z1 - z0), 0.072, z1 - z0 + 0.012, 0, 0);
          for (const side of [-1, 1]) pen.line(pen.dark(post), 0.0045, [px + side * 0.036, py + 0.012], [px + side * 0.036, py - (z1 - z0)]);
          pen.box(withAlpha(ink, 0.16), px + 0.012, py - (z1 - z0), 0.024, z1 - z0 + 0.012, 0, 0);
        } });
      }
      const steps = small ? 22 : 34;
      const stairTurns = 2.1;
      const stairAt = (n: number) => bridge + turn * (n / steps) * stairTurns * TAU;
      const queue = place(4, i, k);
      for (let n = 0; n < steps; n++) {
        const [a0, a1, z] = [stairAt(n), stairAt(n + 1.15), ((n + 1) / steps) * (HIGH - 0.015)];
        const middle = at((a0 + a1) / 2, 0.08, z);
        sprites.push({ near: nearness(middle) - 0.02, draw: () => {
          const step = [at(a0, 0.036, z), at(a0, 0.118, z), at(a1, 0.118, z), at(a1, 0.036, z)];
          pen.form(lerpColor(look.wood, ink, 0.4), (c) => flat(c, step.map(([px, py, pz]): Spot => [px, py, pz - 0.016])), 0.0024);
          pen.form(lerpColor(look.wood, pale, 0.42), (c) => flat(c, step), 0.0024);
        } });
        if (n % 3 === 1) {
          const who = swimmerOf(queue);
          const [there, wave] = rolls(queue, 2);
          if (there < 0.86) swimmer(middle, (a0 + a1) / 2 + (turn * Math.PI) / 2, 0, wave < 0.2 ? WAVES : STANDS, who, PERSON * (wave > 0.75 ? 0.76 : 0.94), 0.35);
        }
      }

      // Platform, those who go next, and the roof
      sprites.push({ near: x + y + HIGH + 0.1, draw: () => {
        pen.form(lerpColor(look.wood, ink, 0.35), (c) => flat(c, circle(x, y, HIGH - 0.03, 0.155)));
        pen.form(lerpColor(look.wood, pale, 0.5), (c) => flat(c, circle(x, y, HIGH, 0.155)));
      } });
      slides.forEach(({ n }) => {
        const a = phase * TAU + (n / strands) * TAU * turn - turn * 0.75;
        swimmer(at(a, 0.09, HIGH), a + turn * 1.4, 0, n % 2 ? WAVES : STANDS, swimmerOf(queue), PERSON, (0.12 - (Math.cos(a) + Math.sin(a)) * 0.075) / PERSON);
      });
      for (let n = 0; n < 6; n++) {
        const a = (n / 6) * TAU + 0.3;
        const foot = at(a, 0.148, HIGH);
        sprites.push({ near: nearness(foot) + 0.05, draw: () => pen.limb(pale, 0.008, project(foot), project([foot[0], foot[1], HIGH + 0.2])) });
      }
      const [first, second] = [slideColors[mod(i + k * 2 + 1, slideColors.length)], single ? lerpColor(ink, pale, 0.96) : pale];
      sprites.push({ near: x + y + HIGH + 0.62, draw: () => {
        const [px, py] = project([x, y, HIGH + 0.2]);
        pen.at(px, py, 1, (p) => pick(ROOFS, roofRoll)(p, first, second));
      } });

      // The slides themselves
      const pixels = turns * TAU * 0.27 * 1.1 * unit;
      const count = Math.round(clamp(pixels / 9, 28, 150));
      const faces = pipe * unit > 11 ? 8 : small ? 4 : 5;
      const tracks = slides.map((slide) => ({ ...slide, sections: makeSections(slide.path, count) }));
      for (const { sections, shades, closed } of tracks) for (let n = 0; n < count; n++) {
        const [a, b] = [sections[n], sections[n + 1]];
        if (seen(project(a.at), 0.1)) sprites.push({ near: nearness(a.at) + pipe * 0.6, draw: () => drawPiece(pen, look, a, b, pipe, shades, closed, n, closed ? faces + 4 : faces) });
      }
      // Posts stand where nothing is in the way.
      for (const { sections } of tracks) for (let n = Math.round(count * 0.14); n < count * 0.8; n += Math.max(3, Math.round(count / 13))) {
        const { at: [px, py, pz], across } = sections[n];
        const outward = across[0] * (px - x) + across[1] * (py - y) > 0 ? 1 : -1;
        const foot: Dot = [px + across[0] * outward * pipe * 1.55, py + across[1] * outward * pipe * 1.55];
        const blocked = tracks.some((other) => other.sections.some(({ at: [ox, oy, oz] }) => oz < pz - 0.03 && Math.hypot(ox - foot[0], oy - foot[1]) < pipe * 1.45));
        if (blocked || pz < 0.1) continue;
        sprites.push({ near: px + py + pz - pipe, draw: () => pen.limb(pale, 0.009, project([px, py, pz - 0.004]), project([...foot, pz - 0.016])) });
        const parts = Math.ceil(pz / 0.07);
        for (let m = 0; m < parts; m++) {
          const [z0, z1] = [(m / parts) * (pz - 0.012), ((m + 1) / parts) * (pz - 0.012)];
          sprites.push({ near: foot[0] + foot[1] + (z0 + z1) / 2, draw: () => {
            const [a, b] = [project([...foot, z0 - (m ? 0 : 0.025)]), project([...foot, z1 + 0.004])];
            pen.line(pen.dark(pale), 0.0155, a, b);
            pen.line(pale, 0.0095, a, b);
          } });
        }
      }

      // Ways to slide
      const fun = place(5, i, k);
      for (const { sections, closed, n: lane, end } of tracks) {
        for (const base of closed ? [0.03] : [0.2, 0.42, 0.64, 0.84]) {
          const [dt, way, there] = rolls(fun, 3);
          const who = swimmerOf(fun);
          const friend = swimmerOf(fun);
          if (there > 0.92) continue;
          const spot = sections[Math.round(count * clamp(base + (dt - 0.5) * 0.08))];
          const { at: here, heading, slope } = spot;
          const floor: Spot = [here[0], here[1], here[2] + pipe * 0.12];
          if (!seen(project(floor), 0.15)) continue;
          const style = Math.floor(way * 11);
          const size = PERSON * Math.min(1.1, slideWidth);
          const show = (draw: () => void) => sprites.push({ near: nearness(here) + pipe * 1.9, draw });
          const ringed = (r: number, draw: () => void) => show(() => {
            const raised: Spot = [floor[0], floor[1], floor[2] + 0.016];
            drawRing(pen, raised, r, who.second, who.suit, 'all');
            draw();
          });
          if (style < 2) show(() => drawSwimmer(pen, floor, heading, slope, size, SITS, who));
          else if (style === 2) show(() => drawSwimmer(pen, floor, heading, slope, size, DIVES, who));
          else if (style === 3) show(() => drawSwimmer(pen, floor, heading, slope, size, LIES, who));
          else if (style === 4) ringed(pipe * 0.86, () => drawSwimmer(pen, [floor[0], floor[1], floor[2] + 0.02], heading, slope, size * 0.95, SITS, who));
          else if (style === 5) show(() => drawSwimmer(pen, floor, heading, slope, size * 0.96, SURFS, who));
          else if (style === 6) show(() => drawSwimmer(pen, floor, heading + Math.PI, -slope, size, LEANS, who));
          else if (style === 7) show(() => {
            // Head first on a mat
            const mat = ([[0.62, 0.24], [0.62, -0.24], [-0.5, -0.24], [-0.5, 0.24]] as const).map(([mx, my]): Spot => [floor[0] + size * (Math.cos(heading) * mx - Math.sin(heading) * my), floor[1] + size * (Math.sin(heading) * mx + Math.cos(heading) * my), floor[2] - size * mx * Math.sin(slope) + 0.006]);
            pen.form(who.second, (c) => flat(c, mat));
            drawSwimmer(pen, floor, heading, slope, size, DIVES, who);
          });
          else if (style === 8) {
            // A train of three
            for (const [m, person] of [[-1, who], [0, friend], [1, who]] as const) {
              const wagon = sections[clamp(Math.round(count * base) + Math.round((m * count) / 38), 0, count)];
              const seat: Spot = [wagon.at[0], wagon.at[1], wagon.at[2] + pipe * 0.12];
              sprites.push({ near: nearness(wagon.at) + pipe * 1.9, draw: () => drawSwimmer(pen, seat, wagon.heading, wagon.slope, size * 0.8, m ? SITS : LEANS, person) });
            }
          } else show(() => {
            const [px, py] = project(floor);
            const flip = Math.cos(heading) - Math.sin(heading) < 0;
            if (style === 9) pen.at(px, py - 0.008, 0.088, (p) => drawDuck(p, gold, red), 0, flip, 0.036);
            else {
              drawRing(pen, [floor[0], floor[1], floor[2] + 0.016], pipe * 0.8, red, pale);
              pen.at(px, py - 0.022, 0.09, (p) => {
                // Dog with goggles
                p.blob(look.wood, [[-0.3, 0.06], [-0.26, -0.34], [0, -0.42], [0.22, -0.3], [0.24, 0.06]]);
                p.blob(look.wood, [[-0.12, -0.5], [0.0, -0.76], [0.26, -0.74], [0.54, -0.56], [0.52, -0.42], [0.2, -0.36]]);
                p.blob(p.dark(look.wood), [[-0.06, -0.7], [-0.24, -0.62], [-0.2, -0.36], [-0.04, -0.46]], 0);
                p.line(p.ink, 0.06, [-0.02, -0.66], [0.3, -0.64]);
                p.ball(look.blue, 0.24, -0.64, 0.09, 0.075);
                p.disc(p.ink, 0.53, -0.5, 0.05);
              }, 0, flip, 0.036);
            }
          });
          if (splashing > 0.3) sprites.push({ near: nearness(here) + pipe * 1.95, draw: () => {
            const tail: Spot = add(floor, [Math.cos(heading), Math.sin(heading), 0], -0.06);
            drops([tail[0], tail[1], tail[2] + 0.012], dt, 0.028 + splashing * 0.022, 4);
          } });
        }
        // Splash where the slide runs out
        const [over, roll] = rolls(fun, 2);
        const out = at(end + turn * 0.32, 0.33, 0);
        const landing = swimmerOf(fun);
        sprites.push({ near: nearness(out) + 0.04, draw: () => {
          const [px, py] = project(out);
          const size = 0.05 + splashing * 0.055;
          for (const [grow, color] of [[1, look.foam], [0.66, look.water]] as const) pen.ball(color, px, py + 0.012, size * 1.25 * grow, size * 0.55 * grow, 0, 0.003);
          for (let m = 0; m < 9; m++) {
            // Sheets of water that lean away from the middle, the outer ones first
            const s = (m % 2 ? 1 : -1) * (1 - Math.ceil(m / 2) / 4.5);
            const tall = size * (1.35 - Math.abs(s) * 0.62 + mod(roll * 9 + m * 0.37, 1) * 0.35);
            const [foot, tip] = [px + s * size * 0.72, px + s * size * 1.42];
            pen.blob(m % 3 === 1 ? lerpColor(look.water, look.foam, 0.5) : look.foam, [[foot - size * 0.17, py + 0.014], [mix(foot, tip, 0.35) - size * 0.13, py - tall * 0.55], [tip, py - tall], [mix(foot, tip, 0.45) + size * 0.12, py - tall * 0.5], [foot + size * 0.17, py + 0.014]], 0.0028);
          }
          drops([out[0], out[1], size * 0.7], roll, size * 1.35, Math.round(5 + splashing * 7));
          if (over < 0.8) drawSwimmer(pen, [out[0], out[1], size * 0.5], end + (turn * Math.PI) / 2, lane === 1 ? 0.5 : 0, PERSON, lane === 1 ? DIVES : CURLS, landing);
        } });
      }

      // In the water: rings, a duck, a ball and people who float or swim
      const bath = place(6, i, k);
      for (let n = 0; n < 12; n++) {
        const [kind, dr, da, who2] = rolls(bath, 4);
        const who = swimmerOf(bath);
        const a = ((n + da * 0.5) / 12) * TAU + phase;
        const spot = at(a, (n % 2 ? 0.24 : 0.37) + dr * 0.08, -0.02);
        const nearEnd = slides.some(({ end }) => Math.cos(a - end - turn * 0.32) > 0.86);
        if ((nearEnd && n % 2 === 0) || Math.cos(a - bridge) > 0.94 || !seen(project(spot), 0.2)) continue;
        const [px, py] = project(spot);
        if (n === Math.floor(duckRoll * 6) * 2) sprites.push({ near: nearness(spot) + 0.03, draw: () => {
          pen.ball(look.foam, px, py + 0.012, 0.098, 0.036, 0, 0);
          pen.at(px, py, 0.17, (p) => drawDuck(p, single ? pale : gold, single ? ink : red), 0, who2 < 0.5, 0.02);
        } });
        else if (kind < 0.42) sprites.push({ near: nearness(spot) + 0.03, draw: () => {
          pen.ball(look.foam, px, py + 0.008, 0.075, 0.042, 0, 0);
          drawRing(pen, spot, 0.05, who.second, who.suit);
          drawSwimmer(pen, [spot[0], spot[1], -0.012], a + who2 * TAU, 0, PERSON, { ...LIES, legs: SITS.legs }, who);
        } });
        else if (kind < 0.84) sprites.push({ near: nearness(spot) + 0.03, draw: () => {
          pen.ball(look.foam, px, py + 0.002, 0.044, 0.02, 0, 0);
          pen.clip((c) => c.rect(px - 0.2, py - 0.3, 0.4, 0.305), () => drawSwimmer(pen, spot, a + who2 * TAU, 0, PERSON, kind < 0.62 ? { ...FLOATS, arms: WAVES.arms.map((arm, side) => (side ? ([[0.02, 0.2, 0.24], [0.06, 0.2, 0.44]] as const) : arm)) as unknown as Bones['arms'] } : FLOATS, who));
        } });
        else sprites.push({ near: nearness(spot) + 0.03, draw: () => {
          pen.ball(look.foam, px, py + 0.008, 0.044, 0.018, 0, 0);
          pen.ball(pale, px, py - 0.022, 0.034);
          pen.blob(red, [[px - 0.006, py - 0.055], [px - 0.03, py - 0.04], [px - 0.03, py - 0.006], [px - 0.004, py - 0.022]], 0);
          pen.blob(blue, [[px + 0.008, py - 0.055], [px + 0.03, py - 0.036], [px + 0.028, py - 0.008], [px + 0.004, py - 0.022]], 0);
        } });
      }

      // Between four pools
      const yard = place(7, i, k);
      const [kindOf, roll, tone] = rolls(yard, 3);
      const mid: Spot = [x + CELL / 2, y + CELL / 2, 0];
      const spots: [Spot, number][] = [[mid, kindOf], [[mid[0] - 0.12, mid[1] + 0.12, 0], mod(kindOf + 0.36, 1)], [[mid[0] + 0.12, mid[1] - 0.12, 0], mod(kindOf + 0.67, 1)]];
      for (const [spot, kind] of spots) {
        const [px, py] = project(spot);
        const guest = swimmerOf(yard);
        if (!seen([px, py], 0.4)) continue;
        sprites.push({ near: nearness(spot), draw: () => {
          pen.ball(withAlpha(ink, night ? 0.3 : 0.14), px + 0.02, py + 0.004, 0.07, 0.026, 0, 0);
          if (kind < 0.36) pen.at(px, py, 0.9 + roll * 0.2, (p) => drawPalm(p, look, mod(roll + kind * 3, 1)));
          else if (kind < 0.7) {
            // Towel, and somebody resting under a sunshade
            const heading = tone < 0.5 ? 0 : -Math.PI / 2;
            const [c, s] = [Math.cos(heading), Math.sin(heading)];
            const corner = (a: number, b: number): Spot => [spot[0] + c * a - s * b, spot[1] + s * a + c * b, 0.004];
            pen.form(pick(brights, mod(tone * 3 + kind, 1)), (ct) => flat(ct, [corner(-0.09, -0.04), corner(0.09, -0.04), corner(0.09, 0.04), corner(-0.09, 0.04)]));
            for (const a of [-0.05, 0, 0.05]) pen.line(pale, 0.008, project(corner(a, -0.036)), project(corner(a, 0.036)));
            drawSwimmer(pen, [spot[0], spot[1], 0.004], heading, 0, PERSON, LIES, guest);
            pen.at(px - 0.055, py - 0.012, 1, (p) => drawShade(p, pick(brights, tone), pale));
          } else {
            drawSwimmer(pen, spot, tone * TAU, 0, PERSON, WAVES, guest);
            drawRing(pen, [spot[0], spot[1], 0.05], 0.042, guest.second, guest.suit);
          }
        } });
      }
    }
    sprites.sort((a, b) => a.near - b.near).forEach(({ draw }) => draw());
    ctx.restore();
  },
};
