import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  pictureTest,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vaseSize', label: 'Vase Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'profiles', label: 'Profiles (gentle to caricature)', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1.05 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  skins: string[];
  hairs: string[];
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.9, 0.66, 0.78]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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

/*
 * One vase and the two people who look at each other across it share one line.
 * Heights run from 0 (lip of the vase, hat) to 1 (foot of the vase, collar).
 * A point is [how far the face reaches towards the vase, height].
 */

/** Half the width of a vase where the face line is at 0 */
const WIDE = 0.3;
/** Half the distance between two vases */
const HALF = 0.66;

type Hat = 'none' | 'bald' | 'topper' | 'cap' | 'sun' | 'witch' | 'crown' | 'laurel' | 'turban' | 'bowler' | 'sailor';
type Hair = 'short' | 'bun' | 'bob' | 'curls' | 'fringe' | 'long' | 'ring';

interface Person {
  hat: Hat;
  hair: Hair;
  brow: number;
  root: number;
  /** Length of the nose and the height of its tip */
  nose: Dot;
  ball?: boolean;
  /** Upper lip, corner of the mouth, lower lip */
  lips: readonly [number, number, number];
  /** How far the mouth is open */
  open?: number;
  chin: number;
  throat: number;
  moustache?: number;
  beard?: number;
  collar: 'plain' | 'ruff' | 'high' | 'scarf';
  glasses?: boolean;
  old?: boolean;
  earring?: boolean;
  closed?: boolean;
  sad?: boolean;
}

const PEOPLE: readonly Person[] = [
  // Young woman with a bun
  { hat: 'none', hair: 'bun', brow: 0.085, root: 0.062, nose: [0.15, 0.478], lips: [0.135, 0.104, 0.128], chin: 0.112, throat: 0.02, collar: 'plain', earring: true },
  // Old man with a drooping nose and a strong chin
  { hat: 'bald', hair: 'ring', brow: 0.112, root: 0.07, nose: [0.215, 0.51], lips: [0.098, 0.074, 0.092], chin: 0.148, throat: 0.01, collar: 'high', glasses: true, old: true },
  // Gentleman with a top hat and a moustache
  { hat: 'topper', hair: 'short', brow: 0.09, root: 0.06, nose: [0.178, 0.488], lips: [0.12, 0.09, 0.114], chin: 0.116, throat: 0.02, moustache: 0.185, collar: 'high' },
  // Laughing girl with a fringe
  { hat: 'none', hair: 'fringe', brow: 0.08, root: 0.06, nose: [0.142, 0.466], lips: [0.126, 0.04, 0.108], open: 1, chin: 0.106, throat: 0.02, collar: 'scarf', closed: true },
  // Witch with a hooked nose
  { hat: 'witch', hair: 'long', brow: 0.098, root: 0.066, nose: [0.238, 0.516], lips: [0.094, 0.066, 0.1], chin: 0.18, throat: 0.01, collar: 'plain', old: true },
  // Captain with a round beard
  { hat: 'sailor', hair: 'short', brow: 0.094, root: 0.062, nose: [0.172, 0.488], lips: [0.112, 0.086, 0.106], chin: 0.12, throat: 0.02, beard: 0.17, collar: 'high' },
  // Lady with a sun hat
  { hat: 'sun', hair: 'bob', brow: 0.08, root: 0.058, nose: [0.138, 0.476], lips: [0.142, 0.106, 0.134], chin: 0.108, throat: 0.02, collar: 'plain', earring: true, closed: true },
  // Emperor with a laurel wreath and a straight nose
  { hat: 'laurel', hair: 'curls', brow: 0.112, root: 0.1, nose: [0.19, 0.494], lips: [0.118, 0.092, 0.118], chin: 0.134, throat: 0.03, collar: 'plain' },
  // Clown with a ball on the nose
  { hat: 'bowler', hair: 'curls', brow: 0.082, root: 0.058, nose: [0.208, 0.476], ball: true, lips: [0.118, 0.042, 0.112], open: 0.7, chin: 0.104, throat: 0.02, collar: 'ruff' },
  // Queen with a crown and a double chin
  { hat: 'crown', hair: 'bun', brow: 0.088, root: 0.064, nose: [0.156, 0.468], lips: [0.128, 0.102, 0.128], chin: 0.11, throat: 0.066, collar: 'ruff', earring: true },
  // Boy with a cap who whistles
  { hat: 'cap', hair: 'short', brow: 0.082, root: 0.06, nose: [0.134, 0.464], lips: [0.16, 0.146, 0.154], chin: 0.094, throat: 0.02, collar: 'scarf' },
  // Sultan with a turban and a pointed beard
  { hat: 'turban', hair: 'short', brow: 0.1, root: 0.066, nose: [0.196, 0.502], lips: [0.116, 0.088, 0.108], chin: 0.12, throat: 0.02, moustache: 0.166, beard: 0.215, collar: 'plain' },
  // Grandmother with glasses
  { hat: 'none', hair: 'curls', brow: 0.09, root: 0.064, nose: [0.182, 0.504], lips: [0.1, 0.078, 0.1], chin: 0.142, throat: 0.04, collar: 'ruff', glasses: true, old: true, earring: true },
  // Grumpy man with a heavy brow and a pushed-out lip
  { hat: 'bald', hair: 'ring', brow: 0.136, root: 0.074, nose: [0.166, 0.484], lips: [0.106, 0.094, 0.15], chin: 0.13, throat: 0.05, collar: 'scarf', sad: true },
  // Storyteller with a very long nose
  { hat: 'cap', hair: 'fringe', brow: 0.084, root: 0.06, nose: [0.262, 0.462], lips: [0.12, 0.056, 0.112], open: 0.5, chin: 0.106, throat: 0.02, collar: 'ruff' },
];

const TOPS: Record<Hat, readonly Dot[]> = {
  none: [[-0.05, 0], [0.03, 0.05], [0.082, 0.12], [0.088, 0.18], [0.07, 0.235]],
  bald: [[-0.12, 0], [-0.03, 0.05], [0.04, 0.12], [0.08, 0.2], [0.092, 0.27]],
  topper: [[0.105, 0], [0.09, 0.02], [0.075, 0.1], [0.085, 0.142], [0.17, 0.148], [0.21, 0.162], [0.19, 0.182], [0.09, 0.19], [0.07, 0.24]],
  cap: [[-0.09, 0], [0.01, 0.04], [0.07, 0.11], [0.1, 0.155], [0.19, 0.178], [0.215, 0.2], [0.16, 0.208], [0.08, 0.212], [0.07, 0.25]],
  sun: [[-0.06, 0], [0.02, 0.04], [0.06, 0.1], [0.1, 0.14], [0.2, 0.185], [0.235, 0.222], [0.18, 0.226], [0.09, 0.212], [0.07, 0.25]],
  witch: [[-0.17, 0], [-0.09, 0.05], [0.0, 0.11], [0.06, 0.15], [0.17, 0.176], [0.225, 0.204], [0.16, 0.214], [0.09, 0.21], [0.076, 0.25]],
  crown: [[0.13, 0], [0.1, 0.03], [0.055, 0.08], [0.075, 0.14], [0.1, 0.165], [0.1, 0.2], [0.075, 0.21], [0.07, 0.25]],
  laurel: [[-0.06, 0], [0.02, 0.05], [0.07, 0.11], [0.115, 0.15], [0.135, 0.18], [0.105, 0.21], [0.09, 0.25]],
  turban: [[-0.06, 0], [0.05, 0.03], [0.12, 0.08], [0.145, 0.135], [0.13, 0.19], [0.085, 0.222], [0.078, 0.255]],
  bowler: [[-0.07, 0], [0.03, 0.035], [0.075, 0.09], [0.09, 0.14], [0.165, 0.145], [0.195, 0.162], [0.17, 0.182], [0.09, 0.19], [0.07, 0.24]],
  sailor: [[0.03, 0], [0.1, 0.02], [0.125, 0.05], [0.09, 0.09], [0.075, 0.14], [0.15, 0.176], [0.185, 0.202], [0.13, 0.208], [0.08, 0.212], [0.072, 0.25]],
};

const COLLARS: Record<Person['collar'], readonly Dot[]> = {
  plain: [[-0.02, 0.885], [0.03, 0.92], [0.09, 0.955], [0.13, 1]],
  high: [[0.02, 0.866], [0.055, 0.885], [0.05, 0.925], [0.08, 0.96], [0.12, 1]],
  ruff: [[0.05, 0.858], [0.125, 0.876], [0.15, 0.902], [0.115, 0.926], [0.09, 0.955], [0.12, 1]],
  scarf: [[0.03, 0.85], [0.075, 0.872], [0.085, 0.905], [0.06, 0.93], [0.09, 0.962], [0.12, 1]],
};

/** Smooth line through the points, as short straight pieces */
function sampled(points: readonly Dot[], per: number): Dot[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const line: Dot[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const spline = (m: 0 | 1) => 0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t * t * t);
      line.push([spline(0), spline(1)]);
    }
  }
  line.push(points[points.length - 1]);
  return line;
}

/** The shared line, as x (distance from the middle of the vase) and height */
function profileOf(who: Person, strength: number): Dot[] {
  const { nose, lips, open = 0, chin, throat, moustache, beard } = who;
  const [tip, tipY] = nose;
  const drop = open * 0.034;
  const points: Dot[] = [
    ...TOPS[who.hat],
    [who.brow - 0.012, 0.3],
    [who.brow, 0.336],
    [who.root, 0.376],
    [mix(who.root, tip, 0.42), mix(0.376, tipY, 0.46)],
  ];
  if (who.ball) points.push([0.135, 0.43], [0.19, 0.436], [0.215, 0.47], [0.19, 0.508], [0.135, 0.514], [0.108, 0.53]);
  else points.push([tip - 0.012, tipY - 0.03], [tip, tipY], [tip - 0.022, tipY + 0.026], [0.108, Math.max(0.528, tipY + 0.03)]);
  if (moustache) points.push([moustache - 0.02, 0.546], [moustache, 0.566], [moustache - 0.035, 0.582]);
  else points.push([lips[0] - 0.012, 0.55], [lips[0], 0.57]);
  points.push([lips[1], 0.594 + drop * 0.5], [lips[2], 0.62 + drop], [Math.min(lips[2], chin) - 0.022, 0.652 + drop]);
  if (beard) {
    const long = beard > 0.2 ? 0.875 : 0.8;
    points.push([beard - 0.03, 0.69], [beard, mix(0.69, long, 0.55)], [beard - 0.045, long - 0.012], [0.05, long + 0.004]);
    if (long < 0.85) points.push([throat - 0.03, 0.836]);
  } else points.push([chin, 0.7 + drop * 0.8], [chin - 0.028, 0.738 + drop * 0.6], [throat + 0.02, 0.772], [throat - 0.03, 0.81], [throat - 0.045, 0.84]);
  if (!beard || beard <= 0.2) points.push(...COLLARS[who.collar]);
  else points.push([0.06, 0.93], [0.1, 0.965], [0.13, 1]);
  return sampled(points, 5).map(([d, y]): Dot => {
    const out = (d - 0.05) * strength * 1.6;
    // Long noses stop before they meet in the middle of the vase.
    return [WIDE - 0.03 - (out > 0.16 ? 0.16 + (out - 0.16) * 0.4 : out), y];
  });
}

const xAt = (line: readonly Dot[], y: number) => line.reduce((best, dot) => (Math.abs(dot[1] - y) < Math.abs(best[1] - y) ? dot : best))[0];

/** Middle of the gap: two backs of heads touch here and part at the neck. */
const backOf = (y: number) => HALF - 0.075 * Math.exp(-(((y - 0.79) / 0.075) ** 2)) - 0.03 * Math.exp(-((y / 0.05) ** 2));

interface Colours {
  skin: string;
  hair: string;
  cloth: string;
  trim: string;
  hat: string;
  band: string;
}

/** The person on the right of the vase, who looks left. Everything is clipped to their half of the gap. */
function drawPerson(pen: Pen, who: Person, line: readonly Dot[], wear: Colours, roll: number) {
  const { ctx, look, pixel } = pen;
  const { skin, hair, cloth, trim, hat, band } = wear;
  const mark = contrastingColor(skin, [look.ink, look.pale], 2.2);
  const dim = lerpColor(skin, mark, 0.3);
  const backs: Dot[] = Array.from({ length: 41 }, (_, i) => [backOf(1 - i / 40), 1 - i / 40]);
  const half = (c: Ctx) => {
    for (const dot of line) c.lineTo(...dot);
    for (const dot of backs) c.lineTo(...dot);
    c.closePath();
  };
  pen.clip(half, () => {
    pen.flat(skin, 0, -0.02, HALF, 1.04);
    // Neck in the shade of the jaw
    pen.blob(lerpColor(skin, mark, 0.16), [[0.24, 0.79], [0.36, 0.77], [0.5, 0.64], [0.6, 0.7], [0.62, 0.92], [0.2, 0.92]], 0);
    const face = xAt(line, 0.376);
    const [ex, ey] = [face + 0.072, 0.392];

    // Hair
    const back = hair;
    if (who.hair === 'ring') {
      pen.blob(back, [[0.44, 0.3], [0.5, 0.26], [0.7, 0.24], [0.7, 0.68], [0.55, 0.7], [0.52, 0.56], [0.47, 0.44]], 0);
    } else {
      const low = { short: 0.68, bun: 0.66, bob: 0.79, curls: 0.7, fringe: 0.9, long: 1.05 }[who.hair];
      pen.form(back, (c) => {
        c.moveTo(0.05, -0.05);
        c.lineTo(0.05, 0.2);
        c.lineTo(face - 0.03, 0.226);
        c.quadraticCurveTo(face + 0.09, 0.262, face + 0.165, who.hair === 'fringe' ? 0.32 : 0.29);
        c.quadraticCurveTo(face + 0.2, 0.38, face + 0.2, 0.44);
        c.lineTo(face + 0.215, 0.52);
        c.quadraticCurveTo(face + 0.24, 0.62, face + (low > 0.75 ? 0.2 : 0.27), low);
        c.lineTo(0.8, low + 0.02);
        c.lineTo(0.8, -0.05);
        c.closePath();
      }, 0);
      const strand = lerpColor(hair, contrastingColor(hair, [look.pale, look.ink], 1.6), 0.24);
      if (pixel > 130) {
        if (who.hair === 'curls') for (let i = 0; i < 15; i++) pen.arc(strand, 0.009, face + 0.27 + (i % 3) * 0.075, 0.27 + Math.floor(i / 3) * 0.092 + (i % 2) * 0.03, 0.028, 0.3, 4.6);
        else for (let i = 0; i < 5; i++) pen.curve(strand, 0.008, [[face + 0.18 + i * 0.05, 0.18], [face + 0.25 + i * 0.045, 0.34], [face + 0.265 + i * 0.045, low - 0.06]]);
      }
      if (who.hair === 'bun') {
        pen.ball(hair, HALF - 0.085, 0.36, 0.075, 0.085, 0, 0.012);
        for (const r of [0.028, 0.052]) pen.arc(strand, 0.009, HALF - 0.085, 0.365, r, 0.4, 5);
        pen.curve(band, 0.024, [[HALF - 0.155, 0.29], [HALF - 0.175, 0.36], [HALF - 0.155, 0.43]]);
      }
      if (who.hair === 'curls' && who.hat === 'none') for (let i = 0; i < 6; i++) pen.disc(hair, face - 0.01 + i * 0.05, 0.225 + (i % 2) * 0.012, 0.036);
    }

    // Ear
    const [ax, ay] = [face + 0.225, 0.455];
    pen.ball(skin, ax, ay, 0.036, 0.05, -0.15, 0.01);
    if (pixel > 110) pen.arc(dim, 0.009, ax + 0.004, ay, 0.02, -1.9, 1.4);
    if (who.earring) pen.ball(contrastingColor(skin, [band, trim, look.pale], 1.5), ax - 0.006, ay + 0.075, 0.02, 0.026, 0, 0.008);

    // Beard and moustache
    if (who.beard) {
      const long = who.beard > 0.2 ? 0.93 : 0.82;
      pen.blob(hair, [[ax - 0.02, 0.5], [face + 0.12, 0.6], [face + 0.03, 0.65], [face - 0.2, 0.655], [face - 0.25, long], [face + 0.03, long + 0.02], [ax, 0.72], [ax + 0.05, 0.56]], 0);
      if (pixel > 120) for (let i = 0; i < 4; i++) pen.curve(lerpColor(hair, contrastingColor(hair, [look.pale, look.ink], 1.6), 0.24), 0.008, [[face + 0.13 - i * 0.04, 0.66], [face + 0.07 - i * 0.035, 0.72], [face + 0.03 - i * 0.03, 0.77]]);
    }
    // Mouth
    const corner = xAt(line, 0.594 + (who.open ?? 0) * 0.017);
    if (who.open) {
      const w = 0.075 + who.open * 0.035;
      pen.blob(lerpColor(mark, look.warm ? '#7a1f1f' : mark, 0.4), [[corner - 0.03, 0.582], [corner + w * 0.6, 0.578], [corner + w, 0.566], [corner + w * 0.8, 0.622], [corner - 0.03, 0.62 + who.open * 0.03]], 0);
      pen.poly(look.pale === mark ? look.ink : look.pale, [[corner - 0.03, 0.578], [corner + w * 0.7, 0.576], [corner + w * 0.6, 0.594], [corner - 0.03, 0.594]], 0);
    } else pen.curve(mark, 0.012, [[corner - 0.01, 0.594], [corner + 0.04, who.sad ? 0.602 : 0.6], [corner + 0.075, who.sad ? 0.622 : 0.582]]);
    if (who.hair === 'bun' || who.hair === 'bob') {
      const lip = look.warm ? lerpColor(skin, '#c03028', 0.62) : lerpColor(skin, mark, 0.4);
      pen.blob(lip, [[corner - 0.05, 0.594], [corner - 0.02, 0.56], [corner + 0.055, 0.592], [corner - 0.02, 0.632]], 0);
      pen.line(mark, 0.008, [corner - 0.01, 0.594], [corner + 0.058, 0.591]);
    }
    if (who.moustache) pen.blob(hair, [[face - 0.2, 0.54], [face - 0.04, 0.536], [face + 0.06, 0.558], [face + 0.125, 0.545], [face + 0.09, 0.59], [face, 0.588], [face - 0.2, 0.6]], 0);
    // Nose wing, cheek and wrinkles
    if (who.ball) pen.ball(contrastingColor(skin, [band, trim, mark], 1.6), xAt(line, 0.472) + 0.047, 0.473, 0.048, 0.046, 0, 0);
    else pen.arc(dim, 0.011, face - 0.006, 0.505, 0.021, -0.9, 1.7);
    pen.disc(lerpColor(skin, look.warm ? '#d9482b' : mark, look.warm ? 0.3 : 0.14), face + 0.115, 0.52, 0.036, 0.028);
    if (who.old && pixel > 110) {
      for (const [x, y, dx, dy] of [[ex + 0.055, 0.38, 0.035, -0.014], [ex + 0.058, 0.4, 0.036, 0.008]]) pen.line(dim, 0.008, [x, y], [x + dx, y + dy]);
      pen.curve(dim, 0.009, [[face + 0.03, 0.53], [face + 0.062, 0.57], [face + 0.06, 0.61]]);
      if (who.hat === 'bald') for (const y of [0.25, 0.28]) pen.curve(dim, 0.008, [[face + 0.02, y], [face + 0.08, y - 0.008], [face + 0.13, y + 0.004]]);
    }
    if (who.hat === 'witch') pen.disc(dim, face - 0.09, 0.462, 0.014);

    // Eye
    if (who.closed) {
      pen.curve(mark, 0.013, [[ex - 0.035, ey + 0.002], [ex, ey + 0.018], [ex + 0.036, ey]]);
      if (pixel > 120) for (const x of [-0.03, -0.012]) pen.line(mark, 0.008, [ex + x, ey + 0.012], [ex + x - 0.014, ey + 0.028]);
    } else {
      const white = contrastingColor(mark, [look.pale, look.ink], 2);
      const lid = (c: Ctx) => {
        c.moveTo(ex - 0.034, ey + 0.004);
        c.quadraticCurveTo(ex - 0.012, ey - 0.034, ex + 0.04, ey + 0.002);
        c.quadraticCurveTo(ex, ey + 0.024, ex - 0.034, ey + 0.004);
      };
      pen.form(white, lid, 0.008, mark);
      pen.disc(mark, ex - 0.012, ey - 0.004, 0.014, 0.017);
      pen.curve(mark, 0.012, [[ex - 0.034, ey - 0.002], [ex, ey - 0.02], [ex + 0.044, ey]]);
    }
    const lift = who.sad ? 0.018 : -0.008;
    pen.curve(who.hat === 'bald' || who.old ? lerpColor(hair, mark, 0.2) : hair === skin ? mark : hair, who.old || who.sad ? 0.024 : 0.015, [[ex - 0.045, 0.342 + lift], [ex, 0.33], [ex + 0.05, 0.342]]);
    if (who.glasses) {
      const wire = contrastingColor(skin, [band, mark], 1.8);
      pen.ball(withAlpha(look.pale, 0.25), ex, ey, 0.05, 0.05, 0, 0);
      pen.arc(wire, 0.012, ex, ey, 0.05, 0, TAU);
      pen.line(wire, 0.012, [ex + 0.05, ey - 0.006], [ax, ay - 0.03]);
      pen.line(wire, 0.012, [ex - 0.05, ey], [ex - 0.09, ey - 0.012]);
    }

    drawHat(pen, who.hat, hat, band, face);

    // Clothes
    const top = who.collar === 'high' ? 0.862 : 0.89;
    pen.form(cloth, (c) => {
      c.moveTo(0, 1.05);
      c.lineTo(0, top + 0.01);
      c.quadraticCurveTo(0.4, top + 0.055, 0.7, top - 0.02);
      c.lineTo(0.7, 1.05);
      c.closePath();
    }, 0);
    if (roll < 0.5) for (let i = 0; i < 5; i++) pen.disc(trim, 0.24 + i * 0.095, 0.975 - (i % 2) * 0.026, 0.0135);
    else for (const y of [0.952, 0.982]) pen.line(trim, 0.011, [0, y], [0.7, y - 0.012]);
    if (who.collar === 'ruff') {
      pen.form(trim, (c) => c.ellipse(0.43, 0.888, 0.35, 0.04, -0.02, 0, TAU), 0);
      const fold = lerpColor(trim, contrastingColor(trim, [look.ink, look.pale], 1.6), 0.4);
      if (pixel > 90) for (let i = 0; i < 9; i++) pen.arc(fold, 0.009, 0.16 + i * 0.056, 0.89, 0.024, Math.PI, TAU);
    } else if (who.collar === 'high') pen.poly(trim, [[0.1, 0.84], [0.36, 0.905], [0.7, 0.86], [0.7, 0.925], [0.36, 0.955], [0.1, 0.92]], 0);
    else if (who.collar === 'scarf') {
      pen.blob(trim, [[0.1, 0.86], [0.38, 0.885], [0.62, 0.83], [0.68, 0.88], [0.4, 0.94], [0.1, 0.925]], 0);
      pen.line(lerpColor(trim, contrastingColor(trim, [look.ink, look.pale], 1.6), 0.3), 0.012, [0.22, 0.898], [0.6, 0.878]);
    } else {
      pen.curve(trim, 0.026, [[0.16, 0.89], [0.4, 0.935], [0.68, 0.875]]);
    }
  });
  // The back of the head
  ctx.strokeStyle = deep(look, hair, look.night ? 0.8 : 0.7);
  ctx.lineWidth = Math.max(0.011, 1 / pixel);
  ctx.beginPath();
  for (const dot of backs) ctx.lineTo(...dot);
  ctx.stroke();
}

function drawHat(pen: Pen, kind: Hat, hat: string, band: string, face: number) {
  const { look, pixel } = pen;
  const shade = lerpColor(hat, contrastingColor(hat, [look.ink, look.pale], 1.4), 0.25);
  const cover = (low: number, sag: number) =>
    pen.form(hat, (c) => {
      c.moveTo(-0.05, -0.05);
      c.lineTo(-0.05, low);
      c.quadraticCurveTo(0.4, low + sag, 0.75, low - 0.01);
      c.lineTo(0.75, -0.05);
      c.closePath();
    }, 0);
  const strip = (color: string, y: number, w: number, sag: number) => {
    pen.ctx.lineCap = 'butt';
    pen.curve(color, w, [[0, y], [0.4, y + sag], [0.75, y - 0.01]]);
  };
  if (kind === 'none' || kind === 'bald') return;
  if (kind === 'crown') {
    cover(0.205, 0.012);
    strip(band, 0.178, 0.05, 0.008);
    for (let i = 0; i < 5; i++) pen.disc(i % 2 ? look.pale : shade, 0.23 + i * 0.09, 0.18 + 0.006, 0.014);
    for (let i = 0; i < 5; i++) pen.ball(i % 2 ? look.pale : band, 0.24 + i * 0.1, 0.075, 0.02, 0.026, 0, 0);
    pen.line(shade, 0.012, [0.1, 0.135], [0.7, 0.13]);
  } else if (kind === 'laurel') {
    for (let i = 0; i < 9; i++) {
      const [x, y] = [face - 0.075 + i * 0.056, 0.178 + i * 0.013];
      for (const side of [-1, 1]) pen.ball(i % 2 ? band : hat, x, y + side * 0.018, 0.036, 0.015, side * 0.7 + 0.2, 0);
    }
  } else if (kind === 'turban') {
    cover(0.232, 0.03);
    for (let i = 0; i < 4; i++) pen.curve(shade, 0.012, [[0.08 + i * 0.07, 0.24 - i * 0.02], [0.26 + i * 0.08, 0.13 - i * 0.03], [0.5 + i * 0.1, -0.02]]);
    pen.ball(band, face + 0.06, 0.13, 0.034, 0.042, 0, 0.01);
    pen.disc(look.pale, face + 0.055, 0.12, 0.012);
  } else {
    const low = { topper: 0.19, cap: 0.212, sun: 0.226, witch: 0.216, bowler: 0.19, sailor: 0.21 }[kind];
    cover(low, 0.022);
    strip(shade, low + 0.004, 0.018, 0.022);
    if (kind === 'sun' || kind === 'witch' || kind === 'topper' || kind === 'bowler') strip(band, low - 0.066, 0.044, 0.012);
    if (kind === 'sun') for (let k = 0; k < 6; k++) pen.disc(k ? band : look.pale, 0.46 + (k ? Math.cos(k * 1.257) * 0.036 : 0), low - 0.07 + (k ? Math.sin(k * 1.257) * 0.036 : 0), k ? 0.022 : 0.03);
    if (kind === 'witch') pen.box(look.pale, 0.36, low - 0.09, 0.05, 0.05, 0.006, 0.01);
    if (kind === 'sailor') {
      strip(band, low - 0.05, 0.05, 0.012);
      pen.ball(look.pale, face + 0.05, 0.08, 0.026, 0.03, 0, 0);
    }
    if (kind === 'cap') {
      for (const x of [0.32, 0.48]) pen.curve(shade, 0.01, [[x, -0.03], [x + 0.03, 0.09], [x + 0.02, low - 0.02]]);
      strip(band, low - 0.02, 0.022, 0.018);
    }
    if (kind === 'topper' && pixel > 80) pen.line(light(look, hat, 0.35), 0.014, [0.27, 0.02], [0.275, 0.09]);
  }
}

// ── Vases ───────────────────────────────────────────────────────────────────

const SAG = 0.05;
const bowed = (x: number, y: number): Dot => [x, y + SAG * (1 - (x / 0.42) ** 2)];

type Motif = (pen: Pen, x: number, y: number, s: number, color: string, heart: string) => void;

const MOTIFS: readonly Motif[] = [
  // Flower
  (pen, x, y, s, color, heart) => {
    for (let k = 0; k < 8; k++) pen.ball(color, x + Math.cos((k / 8) * TAU) * s * 0.62, y + Math.sin((k / 8) * TAU) * s * 0.62, s * 0.34, s * 0.19, (k / 8) * TAU, 0);
    pen.disc(heart, x, y, s * 0.27);
  },
  // Fish
  (pen, x, y, s, color, heart) => {
    pen.blob(color, [[x - s, y], [x - s * 0.3, y - s * 0.5], [x + s * 0.5, y - s * 0.08], [x + s, y - s * 0.45], [x + s, y + s * 0.45], [x + s * 0.5, y + s * 0.08], [x - s * 0.3, y + s * 0.5]], 0);
    pen.disc(heart, x - s * 0.55, y - s * 0.08, s * 0.1);
    for (const dx of [-0.2, 0.1]) pen.arc(heart, s * 0.08, x + s * (dx - 0.2), y, s * 0.3, -0.9, 0.9);
  },
  // Sun
  (pen, x, y, s, color, heart) => {
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * TAU;
      pen.facet(color, [x + Math.cos(a - 0.17) * s * 0.55, y + Math.sin(a - 0.17) * s * 0.55], [x + Math.cos(a) * s, y + Math.sin(a) * s], [x + Math.cos(a + 0.17) * s * 0.55, y + Math.sin(a + 0.17) * s * 0.55]);
    }
    pen.disc(color, x, y, s * 0.48);
    pen.disc(heart, x, y, s * 0.24);
  },
  // Leaves on a stem
  (pen, x, y, s, color, heart) => {
    pen.line(color, s * 0.1, [x - s, y + s * 0.1], [x + s, y - s * 0.1]);
    for (let k = -2; k <= 2; k++) for (const side of [-1, 1]) pen.ball(color, x + k * s * 0.4, y - k * s * 0.04 + side * s * 0.28, s * 0.28, s * 0.12, side * 1.0, 0);
    pen.disc(heart, x, y, s * 0.12);
  },
  // Spiral waves
  (pen, x, y, s, color) => {
    for (const dx of [-0.55, 0.55]) {
      const turns = Array.from({ length: 16 }, (_, k): Dot => {
        const a = k * 0.55;
        const r = s * 0.42 * (1 - k / 18);
        return [x + dx * s + Math.cos(a) * r, y + Math.sin(a) * r];
      });
      pen.curve(color, s * 0.13, turns);
    }
    pen.line(color, s * 0.13, [x - s, y + s * 0.5], [x + s, y + s * 0.5]);
  },
  // Bird
  (pen, x, y, s, color, heart) => {
    pen.blob(color, [[x - s * 0.95, y - s * 0.3], [x - s * 0.5, y - s * 0.52], [x - s * 0.1, y - s * 0.1], [x + s, y - s * 0.35], [x + s * 0.5, y + s * 0.3], [x - s * 0.2, y + s * 0.42], [x - s * 0.62, y]], 0);
    pen.blob(heart, [[x - s * 0.15, y - s * 0.05], [x + s * 0.5, y - s * 0.08], [x + s * 0.05, y + s * 0.22]], 0);
    pen.disc(heart, x - s * 0.58, y - s * 0.28, s * 0.09);
  },
];

/** A band all around the pot, filled with small marks */
function drawBorder(pen: Pen, kind: number, y: number, tall: number, color: string) {
  const step = tall * 1.5;
  for (let k = -9; k <= 9; k++) {
    const x = k * step;
    if (Math.abs(x) > 0.42) continue;
    const [px, py] = bowed(x, y);
    const [h, w] = [tall / 2, step / 2];
    if (kind === 0) pen.line(color, tall * 0.2, bowed(x - w, y + h * 0.7), [px, py - h * 0.7], bowed(x + w, y + h * 0.7));
    else if (kind === 1) pen.disc(color, px, py, h * 0.66);
    else if (kind === 2) pen.facet(color, bowed(x - w * 0.86, y + h), [px, py - h], bowed(x + w * 0.86, y + h));
    else if (kind === 3) pen.facet(color, [px - w * 0.7, py], [px, py - h * 0.9], [px + w * 0.7, py], [px, py + h * 0.9]);
    else if (kind === 4) pen.ball(color, px, py, w * 0.85, h * 0.42, -0.6, 0);
    else if (k % 2) pen.flat(color, px - w, py - h, step, tall);
  }
}

function drawVase(pen: Pen, line: readonly Dot[], colours: { main: string; second: string; third: string; line: string }, roll: readonly number[], ornament: number) {
  const { look } = pen;
  const { main, second, third, line: thin } = colours;
  const pot = (c: Ctx) => {
    for (const [x, y] of line) c.lineTo(-x, y);
    for (let i = line.length - 1; i >= 0; i--) c.lineTo(...line[i]);
    c.closePath();
  };
  const band = (color: string, y0: number, y1: number) => {
    const { ctx } = pen;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i <= 12; i++) ctx.lineTo(...bowed(-0.48 + i * 0.08, y0));
    for (let i = 12; i >= 0; i--) ctx.lineTo(...bowed(-0.48 + i * 0.08, y1));
    ctx.fill();
  };
  const kinds = [0, 1, 2].map((i) => Math.floor(mod(roll[0] + i * 0.37, 1) * 6));
  pen.clip(pot, () => {
    pen.flat(main, -0.5, -0.02, 1, 1.04);
    band(second, -0.1, 0.035);
    band(second, 0.9, 1.1);
    if (ornament > 0.25) {
      band(third, 0.05, 0.062);
      band(third, 0.872, 0.886);
    }
    if (ornament > 0.4) {
      band(second, 0.27, 0.345);
      drawBorder(pen, kinds[0], 0.3075, 0.045, contrastingColor(second, [main, thin], 1.4));
    }
    // Turned rings where the lips are
    if (ornament > 0.3) for (const [y, w] of [[0.5, 0.012], [0.525, 0.02], [0.585, 0.012]]) band(third, y, y + w);
    if (ornament > 0.55) drawBorder(pen, kinds[1], 0.932, 0.04, contrastingColor(second, [thin, main], 1.4));
    if (ornament > 0.5) {
      const top = MOTIFS[Math.floor(roll[2] * MOTIFS.length)];
      for (const x of [-0.17, 0, 0.17]) top(pen, ...bowed(x, 0.135), 0.062, x === 0 ? third : second, main);
    }
    if (ornament > 0.7) drawBorder(pen, kinds[2], 0.415, 0.036, third);
    const belly = MOTIFS[Math.floor(roll[1] * MOTIFS.length)];
    band(lerpColor(main, second, 0.001), 0.64, 0.655);
    for (const x of [-0.225, 0, 0.225]) belly(pen, ...bowed(x, 0.735), 0.098, x === 0 ? second : third, contrastingColor(x === 0 ? second : third, [main, thin], 1.4));
    // Light from the left, shade on the right
    const { ctx } = pen;
    const calm = line.map(([, y], i): Dot => {
      const near = line.slice(Math.max(0, i - 24), i + 25);
      return [near.reduce((sum, [x]) => sum + x, 0) / near.length, y];
    });
    ctx.fillStyle = withAlpha(look.ink, look.night ? 0.26 : 0.15);
    ctx.beginPath();
    ctx.lineTo(0.6, 0);
    for (const [x, y] of calm) ctx.lineTo(x * 0.68, y);
    ctx.lineTo(0.6, 1);
    ctx.fill();
    ctx.strokeStyle = withAlpha(look.pale, 0.34);
    ctx.lineWidth = 0.024;
    ctx.lineCap = 'round';
    for (const [from, to] of [[0.1, 0.42], [0.65, 0.82]]) {
      ctx.beginPath();
      for (const [x, y] of calm) if (y > from && y < to) ctx.lineTo(-x * 0.7, y);
      ctx.stroke();
    }
  });
}

// scheme-mode: overlay — pots and hats use the strong colours, faces natural skin or tints, boards a wood tone or tint
export const vaseOrFacesShelf: PatternGenerator = {
  name: 'vase-or-faces-shelf',
  displayName: 'Vase or Faces Shelf',
  description:
    'Shelves of painted vases that are also people: the edge of every pot is the profile of two faces nose to nose, from a laughing girl and a bearded captain to a witch, a queen and a clown. Optical illusion, figure and ground, portrait.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vaseSize = getParam(options, paramDefs, 'vaseSize');
    const profiles = getParam(options, paramDefs, 'profiles');
    const ornament = getParam(options, paramDefs, 'ornament');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, single, night, warm } = look;
    const wood = warm ? lerpColor('#8a5a35', ink, night ? 0.25 : 0.1) : lerpColor(ink, pale, night ? 0.3 : 0.22);
    const place = forkPlaces(rand);
    const [shiftY, firstPerson, stepRoll, firstPot] = rolls(place(0), 4);
    const visible = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit);

    const BOARD = 0.052;
    const talls = [0.44 * vaseSize, 0.31 * vaseSize];
    const period = talls[0] + talls[1] + BOARD * 2;
    const [step, skip] = [[2, 1], [4, 2], [7, 3], [11, 2]][Math.floor(stepRoll * 4)];
    for (let j = Math.floor(-halfY / period) - 1; j * period < halfY + period; j++) {
      for (const short of [0, 1]) {
        const tall = talls[short];
        const top = (j + (shiftY - 0.5) * 0.3) * period - talls[0] * 0.55 + (short ? talls[0] + BOARD : 0);
        if (top > halfY || top + tall + BOARD < -halfY) continue;
        const row = j * 2 + short;
        const [slide] = rolls(place(1, row), 1);
        const pitch = HALF * 2 * tall;
        // Dark wall behind the heads
        ctx.fillStyle = lerpColor(ink, wood, 0.35);
        ctx.fillRect(-halfX - 0.1, top - 0.01, halfX * 2 + 0.2, tall + 0.02);
        for (let i = Math.floor(-halfX / pitch - slide) - 1; (i + slide - 1) * pitch < halfX; i++) {
          const x = (i + slide) * pitch;
          if (!visible(x, top + tall / 2, pitch * 0.75)) continue;
          const roll = rolls(place(2, row, i), 12);
          const who = PEOPLE[mod(Math.floor(firstPerson * PEOPLE.length) + i * step + row * skip, PEOPLE.length)];
          const line = profileOf(who, profiles);
          const skin = pick(look.skins, roll[0]);
          const potIndex = Math.floor(firstPot * 11) + i + row * 2;
          const main = contrastingColor(skin, [brights[mod(potIndex, brights.length)], brights[mod(potIndex + 1, brights.length)], pale, ink], 1.5);
          const others = withoutColor(brights, main);
          const second = contrastingColor(main, [others[mod(potIndex + 1, others.length)], pale, ink], 1.5);
          const third = contrastingColor(main, [pale, ink], 1.5);
          const hair = contrastingColor(skin, [who.old ? lerpColor(pale, ink, 0.12) : pick(look.hairs, roll[1]), ink, pale], 1.5);
          const cloth = contrastingColor(skin, [contrastingColor(main, [pick(others, roll[2]), pick(others, roll[3])], 1.25), ink, pale], 1.4);
          const hat = contrastingColor(main, [pick(withoutColor(others, cloth), roll[4]), ink, pale], 1.35);
          const wear: Colours = {
            skin,
            hair,
            cloth,
            trim: contrastingColor(cloth, [pale, ink], 1.5),
            hat: contrastingColor(skin, [hat, ink, pale], 1.3),
            band: contrastingColor(hat, [pick(others, roll[5]), pale, ink], 1.4),
          };
          for (const mirror of [false, true]) pen.at(x, top, tall, (p) => drawPerson(p, who, line, wear, roll[6]), 0, mirror);
          pen.at(x, top, tall, (p) => drawVase(p, line, { main, second, third: third === second ? contrastingColor(second, [pale, ink], 1.6) : third, line: single ? pale : ink }, roll.slice(7), ornament));
        }
        // Shade under the board above, and the board
        const shade = ctx.createLinearGradient(0, top, 0, top + tall * 0.1);
        shade.addColorStop(0, withAlpha(ink, 0.55));
        shade.addColorStop(1, withAlpha(ink, 0));
        ctx.fillStyle = shade;
        ctx.fillRect(-halfX - 0.1, top - 0.001, halfX * 2 + 0.2, tall * 0.1);
        const base = top + tall;
        ctx.fillStyle = wood;
        ctx.fillRect(-halfX - 0.1, base, halfX * 2 + 0.2, BOARD);
        ctx.fillStyle = lerpColor(wood, pale, 0.35);
        ctx.fillRect(-halfX - 0.1, base, halfX * 2 + 0.2, BOARD * 0.2);
        ctx.fillStyle = lerpColor(wood, ink, 0.4);
        ctx.fillRect(-halfX - 0.1, base + BOARD * 0.84, halfX * 2 + 0.2, BOARD * 0.16);
        if (unit > 150) {
          ctx.fillStyle = lerpColor(wood, pale, 0.22);
          ctx.beginPath();
          for (let i = Math.floor(-halfX / 0.05) - 1; i * 0.05 < halfX + 0.1; i++) {
            ctx.moveTo((i + 0.5) * 0.05 + 0.009, base + BOARD * 0.52);
            ctx.lineTo((i + 0.5) * 0.05, base + BOARD * 0.34);
            ctx.lineTo((i + 0.5) * 0.05 - 0.009, base + BOARD * 0.52);
            ctx.lineTo((i + 0.5) * 0.05, base + BOARD * 0.7);
            ctx.closePath();
          }
          ctx.fill();
        }
      }
    }
    ctx.restore();
  },
};
