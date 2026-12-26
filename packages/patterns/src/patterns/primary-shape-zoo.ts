import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'animals', label: 'Animals', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'order', label: 'Order (loose to strict)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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

// ── Circles, squares and triangles, and nothing else ─────────

class Shapes {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit */
    readonly pixel: number,
    /** How far parts slip out of place, 0 to 1 */
    readonly slack: number,
    readonly own: Rand,
  ) {}
  at(x: number, y: number, size: number, draw: (shapes: Shapes) => void, mirror = false, turn = 0) {
    const { ctx, look, pixel, slack, own } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Shapes(ctx, look, pixel * size, slack, own));
    ctx.restore();
  }
  /** Every part takes three numbers, however strict the zoo is */
  private slip(size: number): [number, number, number] {
    const { own, slack } = this;
    const [dx, dy, turn] = [own() - 0.5, own() - 0.5, own() - 0.5];
    const far = (0.05 + size * 0.22) * slack;
    return [dx * far, dy * far, turn * slack * 0.9];
  }
  circle(color: string, x: number, y: number, r: number) {
    const { ctx } = this;
    const [dx, dy] = this.slip(r);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x + dx, y + dy, r, 0, TAU);
    ctx.fill();
  }
  /** A square about its middle */
  square(color: string, x: number, y: number, side: number, turn = 0) {
    const { ctx } = this;
    const [dx, dy, tilt] = this.slip(side / 2);
    ctx.save();
    ctx.translate(x + dx, y + dy);
    ctx.rotate(turn + tilt);
    ctx.fillStyle = color;
    ctx.fillRect(-side / 2, -side / 2, side, side);
    ctx.restore();
  }
  /** Squares on top of each other, up from the ground */
  stack(color: string, x: number, y: number, side: number, count: number) {
    for (let i = 0; i < count; i++) this.square(color, x, y - side * (i + 0.5), side * 1.01);
  }
  /** A triangle that stands on `base` around x and points up, before it is turned about that point */
  triangle(color: string, x: number, y: number, base: number, height: number, turn = 0) {
    const { ctx } = this;
    const [dx, dy, tilt] = this.slip(Math.min(base, height) / 2);
    ctx.save();
    ctx.translate(x + dx, y + dy);
    ctx.rotate(turn + tilt);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-base / 2, 0);
    ctx.lineTo(0, -height);
    ctx.lineTo(base / 2, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  /** An eye is a dot, and never smaller than one can see */
  eye(x: number, y: number, on: string, r = 0.02) {
    const { ctx, look, pixel } = this;
    ctx.fillStyle = distinct(on, [look.ink, look.pale], 120);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(r, 1 / pixel), 0, TAU);
    ctx.fill();
  }
}

/** Three colours for one animal: the body, a second one, and one for beaks and other small parts */
interface Coat {
  body: string;
  second: string;
  third: string;
  /** What is behind */
  field: string;
}

// ── The animals. They stand on y = 0 and look to the left. ─────────

type Animal = (s: Shapes, coat: Coat) => void;
const RIGHT = Math.PI / 2;

/** Thirty squares, counted by the keeper every morning */
const giraffe: Animal = (s, { body, second, third }) => {
  const q = 0.1;
  const two = (i: number) => (i % 2 ? body : second);
  for (const x of [-0.12, 0.02, 0.2, 0.34]) for (let i = 0; i < 3; i++) s.square(two(i + 1), x, -q * (i + 0.5), q * 0.92);
  for (let i = 0; i < 10; i++) s.square(two(i + Math.floor(i / 5)), -0.12 + (i % 5) * 0.115, -0.355 - Math.floor(i / 5) * 0.11, 0.108);
  for (let i = 0; i < 6; i++) s.square(two(i), -0.16 - i * 0.022, -0.56 - i * 0.092, 0.092 - i * 0.003, -0.2);
  s.square(body, -0.33, -1.13, 0.14, 0.12);
  s.square(second, -0.43, -1.1, 0.085, 0.12);
  for (const x of [-0.33, -0.27]) {
    s.square(third, x, -1.225, 0.028);
    s.circle(third, x, -1.255, 0.026);
  }
  s.triangle(body, -0.25, -1.16, 0.08, 0.13, 1.15);
  s.eye(-0.355, -1.15, body);
  for (let i = 0; i < 4; i++) s.square(second, 0.42 + i * 0.012, -0.44 + i * 0.05, 0.035, 0.3);
};

const hippo: Animal = (s, { body, second, third, field }) => {
  for (const x of [-0.12, 0.02, 0.34, 0.46]) s.stack(second, x, 0, 0.11, 2);
  s.circle(body, 0.17, -0.42, 0.36);
  s.circle(second, 0.55, -0.44, 0.045);
  for (const x of [-0.4, -0.24]) s.circle(second, x, -0.7, 0.055);
  s.circle(body, -0.34, -0.46, 0.25);
  for (const x of [-0.48, -0.36]) s.circle(second, x, -0.42, 0.028);
  for (const x of [-0.5, -0.3]) s.square(third, x, -0.265, 0.05);
  s.eye(-0.36, -0.59, body, 0.024);
  s.eye(-0.24, -0.59, body, 0.024);
  // A small bird from one triangle
  s.triangle(third === field ? second : third, 0.24, -0.79, 0.16, 0.12, -0.5);
  s.circle(third, 0.15, -0.9, 0.045);
};

const elephant: Animal = (s, { body, second, third }) => {
  for (const x of [-0.12, 0.06, 0.36, 0.52]) s.stack(body, x, 0, 0.14, 3);
  s.circle(body, 0.02, -0.56, 0.24);
  s.circle(body, 0.36, -0.54, 0.26);
  s.square(body, 0.19, -0.56, 0.44);
  s.circle(body, -0.26, -0.72, 0.21);
  for (let i = 0; i < 8; i++) s.circle(body, -0.42 - Math.sin(i * 0.36) * 0.1, -0.66 + i * 0.075, 0.09 - i * 0.0055);
  s.circle(body, -0.55, -0.1, 0.045);
  s.triangle(third, -0.33, -0.56, 0.1, 0.24, -1.9);
  s.circle(second, -0.08, -0.68, 0.2);
  s.circle(body, -0.08, -0.68, 0.11);
  s.eye(-0.33, -0.78, body, 0.024);
  for (let i = 0; i < 5; i++) s.square(second, 0.63 + i * 0.012, -0.6 + i * 0.05, 0.034);
  s.triangle(second, 0.69, -0.28, 0.07, 0.09);
};

const lion: Animal = (s, { body, second, third }) => {
  for (const x of [0, 0.12, 0.4, 0.5]) s.stack(body, x, 0, 0.085, 3);
  s.square(body, 0.14, -0.38, 0.3);
  s.square(body, 0.36, -0.38, 0.3);
  for (let i = 0; i < 6; i++) s.square(body, 0.55 + Math.sin(i * 0.6) * 0.05, -0.44 - i * 0.055, 0.04, i * 0.2);
  s.triangle(second, 0.56, -0.74, 0.12, 0.14);
  for (const [count, r, long, color] of [[14, 0.2, 0.17, second], [14, 0.19, 0.1, third]] as const) for (let i = 0; i < count; i++) {
    const a = ((i + (color === third ? 0.5 : 0)) / count) * TAU;
    s.triangle(color, ...polar(r, a, -0.16, -0.54), 0.11, long, a + RIGHT);
  }
  s.circle(body, -0.16, -0.54, 0.21);
  s.triangle(second, -0.16, -0.47, 0.1, 0.075, Math.PI);
  s.eye(-0.25, -0.58, body, 0.022);
  s.eye(-0.07, -0.58, body, 0.022);
};

const crocodile: Animal = (s, { body, second, third }) => {
  for (const x of [-0.05, 0.3]) for (const dx of [0, 0.1]) s.stack(body, x + dx, 0, 0.075, 1);
  for (let i = 0; i < 5; i++) s.square(body, -0.12 + i * 0.13, -0.15, 0.16);
  for (let i = 0; i < 6; i++) s.triangle(second, -0.12 + i * 0.12, -0.225, 0.11, 0.1);
  s.triangle(body, 0.44, -0.15, 0.17, 0.52, 1.72);
  for (const [y, turn, a] of [[-0.2, -0.24, 1], [-0.12, 0.1, -1]] as const) s.at(-0.2, y, 1, (jaw) => {
    for (let i = 0; i < 4; i++) jaw.square(body, -0.03 - i * 0.1, 0, 0.1);
    for (let i = 0; i < 5; i++) jaw.triangle(third, -0.06 - i * 0.075, a * 0.045, 0.05, 0.06, a > 0 ? Math.PI : 0);
  }, false, -turn);
  s.circle(body, -0.16, -0.26, 0.075);
  s.eye(-0.17, -0.27, body, 0.022);
};

const zebra: Animal = (s, { body, second, third }) => {
  for (const x of [-0.12, 0, 0.26, 0.38]) for (let i = 0; i < 4; i++) s.square(i % 2 ? second : body, x, -0.075 * (i + 0.5), 0.076);
  for (let i = 0; i < 8; i++) {
    const x = -0.15 + i * 0.079;
    for (let k = 0; k < 3; k++) s.square(i % 2 ? second : body, x, -0.34 - k * 0.079, 0.08);
  }
  for (let i = 0; i < 5; i++) s.square(i % 2 ? second : body, -0.17 - i * 0.035, -0.54 - i * 0.073, 0.13, -0.42);
  for (let i = 0; i < 6; i++) s.triangle(second, -0.1 - i * 0.035, -0.56 - i * 0.07, 0.08, 0.1, 0.85);
  s.square(body, -0.36, -0.87, 0.16, 0.25);
  s.square(second, -0.47, -0.82, 0.1, 0.25);
  s.triangle(second, -0.3, -0.93, 0.07, 0.13, 0.2);
  s.eye(-0.37, -0.89, body, 0.022);
  s.triangle(third, 0.44, -0.46, 0.09, 0.3, 2.7);
};

const fox: Animal = (s, { body, second, third }) => {
  s.triangle(body, 0.28, -0.06, 0.26, 0.6, 0.85);
  s.triangle(second, 0.565, -0.318, 0.106, 0.22, 0.85);
  s.triangle(body, 0, 0, 0.5, 0.72);
  s.triangle(second, -0.04, 0, 0.2, 0.42);
  for (const x of [-0.15, 0.09]) s.triangle(body, x, -0.76, 0.17, 0.24);
  for (const x of [-0.15, 0.09]) s.triangle(third, x, -0.78, 0.08, 0.12);
  s.triangle(body, -0.03, -0.8, 0.5, 0.36, Math.PI);
  for (const x of [-0.19, 0.13]) s.triangle(second, x * 0.8 - 0.012, -0.76, 0.13, 0.17, Math.PI + (x < 0 ? -0.5 : 0.5));
  s.circle(third, -0.03, -0.46, 0.036);
  s.eye(-0.13, -0.7, second, 0.024);
  s.eye(0.07, -0.7, second, 0.024);
};

const flamingo: Animal = (s, { body, second, third }) => {
  s.stack(third, 0.06, 0, 0.034, 13);
  s.triangle(third, 0.02, 0, 0.13, 0.05);
  for (let i = 0; i < 5; i++) s.square(third, 0.1 - i * 0.025, -0.4 + i * 0.03, 0.034, 0.6);
  s.triangle(second, 0.32, -0.52, 0.2, 0.26, 1.9);
  s.circle(body, 0.1, -0.56, 0.19);
  s.circle(second, 0.14, -0.56, 0.1);
  for (let i = 0; i < 12; i++) {
    const t = i / 11;
    s.circle(body, -0.08 - Math.sin(t * Math.PI * 1.9) * 0.1, -0.6 - t * 0.44, 0.045 + (i === 11 ? 0.03 : 0));
  }
  s.triangle(second, -0.13, -1.03, 0.1, 0.1, -1.75);
  s.triangle(third, -0.22, -1.01, 0.06, 0.09, -2.5);
  s.eye(-0.08, -1.05, body);
};

const peacock: Animal = (s, { body, second, third }) => {
  for (let ring = 0; ring < 2; ring++) for (let i = 0; i < 11 - ring * 2; i++) {
    const a = Math.PI * (1.02 + (i / (10 - ring * 2)) * 0.96);
    const r = 0.62 - ring * 0.22;
    s.triangle(ring ? body : second, ...polar(0.06, a, 0, -0.3), 0.1, r, a + RIGHT);
    s.circle(ring ? second : third, ...polar(r + 0.04, a, 0, -0.3), 0.078);
    s.circle(ring ? third : body, ...polar(r + 0.04, a, 0, -0.3), 0.04);
  }
  for (const x of [-0.05, 0.05]) s.stack(third, x, 0, 0.03, 5);
  s.circle(body, 0, -0.26, 0.15);
  s.triangle(body, 0, -0.28, 0.2, 0.36);
  s.circle(body, 0, -0.62, 0.075);
  for (const dx of [-0.05, 0, 0.05]) s.circle(third, dx, -0.74 + Math.abs(dx) * 0.3, 0.02);
  s.triangle(third, -0.06, -0.61, 0.05, 0.08, -RIGHT);
  s.eye(-0.02, -0.64, body);
};

const penguin: Animal = (s, { body, second, third }) => {
  for (const x of [-0.1, 0.1]) s.triangle(third, x - 0.02, 0, 0.17, 0.08);
  for (const x of [-1, 1]) s.triangle(body, x * 0.17, -0.5, 0.13, 0.32, Math.PI - x * 0.5);
  s.circle(body, 0, -0.27, 0.23);
  s.triangle(body, 0, -0.18, 0.44, 0.6);
  s.circle(second, 0, -0.25, 0.155);
  s.circle(body, 0, -0.66, 0.145);
  s.triangle(third, -0.1, -0.64, 0.08, 0.15, -RIGHT);
  s.eye(-0.05, -0.69, body, 0.022);
};

const camel: Animal = (s, { body, second, third }) => {
  for (const x of [-0.16, -0.02, 0.3, 0.42]) s.stack(body, x, 0, 0.07, 5);
  for (let i = 0; i < 4; i++) s.square(body, -0.1 + i * 0.155, -0.42, 0.18);
  for (const x of [0, 0.29]) s.triangle(body, x, -0.48, 0.3, 0.27);
  s.triangle(second, 0.145, -0.46, 0.24, 0.17, Math.PI);
  for (let i = 0; i < 5; i++) s.square(body, -0.24 - i * 0.045, -0.44 - Math.max(0, i - 1) * 0.085, 0.105, 0.3);
  s.square(body, -0.46, -0.76, 0.13, 0.1);
  s.square(second, -0.55, -0.73, 0.08, 0.1);
  s.triangle(third, -0.41, -0.82, 0.06, 0.09);
  s.eye(-0.47, -0.78, body);
  s.triangle(second, 0.5, -0.24, 0.07, 0.22);
};

const snake: Animal = (s, { body, second, third }) => {
  for (let i = 13; i >= 1; i--) s.circle(i % 3 ? body : second, -0.42 + i * 0.075, -0.075 - (Math.sin(i * 0.92) + 1) * 0.095, 0.074 - i * 0.0022);
  for (let i = 0; i < 4; i++) s.circle(i % 2 ? second : body, -0.42 + Math.sin(i) * 0.02, -0.15 - i * 0.075, 0.074);
  s.triangle(body, -0.36, -0.44, 0.2, 0.25, -RIGHT);
  for (const a of [-0.2, 0.2]) s.triangle(third, -0.6, -0.44 + a * 0.1, 0.02, 0.09, -RIGHT + a);
  s.eye(-0.43, -0.47, body, 0.018);
};

const turtle: Animal = (s, { body, second, third }) => {
  for (const x of [-0.17, 0.17]) s.circle(second, x, -0.06, 0.06);
  s.circle(second, -0.34, -0.2, 0.085);
  s.triangle(second, 0.27, -0.1, 0.07, 0.1, RIGHT);
  s.circle(body, 0, -0.24, 0.22);
  s.square(third, 0, -0.27, 0.13, Math.PI / 4);
  for (const a of [0.2, 1.2, 1.94, 2.94]) s.triangle(second, ...polar(0.125, Math.PI + a, 0, -0.24), 0.075, 0.06, Math.PI + a + RIGHT);
  s.eye(-0.37, -0.22, second);
};

const owl: Animal = (s, { body, second, third }) => {
  s.stack(third, 0.02, 0, 0.09, 3);
  s.square(third, 0.02, -0.29, 0.09);
  for (const x of [-0.19, 0.19]) s.triangle(second, x, -0.58, 0.18, 0.32, Math.PI + (x < 0 ? 0.25 : -0.25));
  s.square(body, 0, -0.52, 0.34);
  for (const x of [-0.115, 0.115]) s.triangle(body, x, -0.68, 0.12, 0.15);
  for (const x of [-0.085, 0.085]) s.circle(second, x, -0.59, 0.083);
  for (const x of [-0.085, 0.085]) s.eye(x, -0.59, second, 0.026);
  s.triangle(third, 0, -0.56, 0.055, 0.08, Math.PI);
  for (let i = 0; i < 3; i++) s.triangle(second, -0.09 + i * 0.09, -0.41, 0.07, 0.055, Math.PI);
};

const monkey: Animal = (s, { body, second, third }) => {
  for (let i = 0; i < 9; i++) s.circle(body, 0.2 + Math.sin(i * 0.55) * 0.14, -0.1 - i * 0.062, 0.028);
  for (const x of [-0.15, 0.13]) s.circle(second, x, -0.05, 0.065);
  s.circle(body, 0, -0.24, 0.19);
  s.circle(second, 0, -0.22, 0.11);
  for (const [dx, up] of [[-1, 1], [1, 0]]) for (let i = 0; i < 5; i++) s.circle(body, dx * (0.15 + i * 0.042), -0.34 - (up ? i * 0.075 : -i * 0.045), 0.036);
  s.square(third, -0.36, -0.7, 0.09, 0.5);
  for (const x of [-0.16, 0.16]) s.circle(second, x, -0.54, 0.062);
  s.circle(body, 0, -0.54, 0.16);
  s.circle(second, 0, -0.49, 0.095);
  for (const x of [-0.055, 0.055]) s.eye(x, -0.58, body, 0.02);
  s.eye(0, -0.48, second, 0.016);
};

const toucan: Animal = (s, { body, second, third }) => {
  for (const x of [0, 0.07]) s.stack(third, x, 0, 0.028, 4);
  s.triangle(body, 0.2, -0.24, 0.13, 0.36, 2.3);
  s.circle(body, 0.03, -0.28, 0.17);
  s.circle(second, -0.05, -0.32, 0.1);
  s.circle(body, -0.08, -0.52, 0.12);
  s.triangle(third, -0.16, -0.52, 0.17, 0.36, -1.72);
  s.triangle(second, -0.42, -0.555, 0.055, 0.1, -1.72);
  s.circle(second, -0.08, -0.55, 0.045);
  s.eye(-0.085, -0.55, second);
};

const rabbit: Animal = (s, { body, second, third }) => {
  s.circle(second, 0.2, -0.12, 0.07);
  s.circle(body, 0.03, -0.17, 0.18);
  for (const [x, a] of [[-0.12, -0.12], [-0.02, 0.2]]) {
    s.triangle(body, x, -0.45, 0.1, 0.34, a);
    s.triangle(third, x + 0.005, -0.47, 0.045, 0.2, a);
  }
  s.circle(body, -0.08, -0.4, 0.125);
  s.circle(second, -0.12, -0.03, 0.045);
  s.triangle(third, -0.18, -0.385, 0.045, 0.035, Math.PI);
  s.eye(-0.12, -0.43, body);
};

/** One triangle too many: it lies beside the animal */
const hedgehog: Animal = (s, { body, second, third }) => {
  for (const x of [-0.12, 0.12]) s.square(third, x, -0.03, 0.06);
  for (let row = 0; row < 3; row++) for (let i = 0; i < 8; i++) {
    const a = Math.PI * (1.08 + (i / 7) * 0.88);
    s.triangle(row % 2 ? second : body, ...polar(0.2 - row * 0.05, a, 0.03, -0.12), 0.1, 0.13, a + RIGHT);
  }
  s.circle(body, 0.03, -0.14, 0.12);
  s.triangle(third, -0.12, -0.12, 0.17, 0.2, -RIGHT - 0.1);
  s.circle(second, -0.32, -0.1, 0.028);
  s.eye(-0.2, -0.14, third, 0.017);
  s.triangle(second, 0.44, 0, 0.1, 0.13, 0.12);
};

const ants: Animal = (s, { body, third }) => {
  for (let i = 0; i < 4; i++) {
    const x = -0.36 + i * 0.24;
    for (const [dx, r] of [[-0.055, 0.03], [0, 0.026], [0.06, 0.04]]) s.circle(body, x + dx, -0.06, r);
    for (const dx of [-0.03, 0, 0.03]) s.square(body, x + dx, -0.014, 0.014);
    if (i === 1) s.square(third, x, -0.14, 0.09, 0.1);
    if (i === 3) s.triangle(third, x, -0.09, 0.1, 0.1);
  }
};

// ── People and things ─────────

/** A square, a circle and a hat */
function visitor(s: Shapes, colors: readonly string[], field: string, keeper: boolean) {
  const { look, own } = s;
  const [skinRoll, topRoll, hatRoll, skirt] = rolls(own, 4);
  const skin = distinct(field, [pick(look.skins, skinRoll), ...look.skins], 40);
  const shown = [...colors, look.ink, look.pale].filter((color) => contrastRatio(color, field) > 1.35);
  const pool = shown.length > 0 ? shown : [look.ink];
  const top = distinct(skin, [pick(pool, topRoll), ...pool, look.ink], 80);
  const low = distinct(top, [look.ink, ...pool].filter((color) => contrastRatio(color, field) > 1.35).concat(pool), 60);
  const hat = distinct(skin, [pick(pool, hatRoll), ...pool, look.ink], 80);
  if (skirt < 0.45 && !keeper) {
    for (const x of [-0.055, 0.055]) s.stack(skin, x, 0, 0.045, 4);
    s.triangle(low, 0, -0.13, 0.38, 0.42);
  } else for (const x of [-0.055, 0.055]) s.stack(low, x, 0, 0.085, 4);
  for (const side of [-1, 1]) for (let i = 0; i < 4; i++) s.square(i < 3 ? top : skin, side * (0.13 + i * 0.03), -0.55 + (side < 0 && keeper ? i * 0.02 : i * 0.052), 0.058);
  s.square(top, 0, -0.46, 0.25);
  s.circle(skin, 0, -0.68, 0.1);
  if (hatRoll < 0.4 || keeper) {
    s.square(hat, 0, -0.8, 0.13);
    for (const x of [-0.09, 0, 0.09]) s.square(hat, x, -0.755, 0.05);
  } else if (hatRoll < 0.7) s.triangle(hat, 0, -0.73, 0.22, 0.19);
  else {
    s.triangle(hat, 0, -0.69, 0.2, 0.1);
    s.circle(hat, 0, -0.81, 0.055);
  }
  for (const x of [-0.035, 0.035]) s.eye(x, -0.675, skin, 0.0125);
}

/** The keeper sweeps up with a round broom */
const keeper = (s: Shapes, colors: readonly string[], field: string) => {
  const tool = distinct(field, [...colors, s.look.ink], 90);
  visitor(s, colors, field, true);
  for (let i = 0; i < 14; i++) s.square(s.look.night ? s.look.pale : s.look.ink, -0.28 - i * 0.007, -0.7 + i * 0.043, 0.032, 0.15);
  s.circle(tool, -0.38, -0.085, 0.085);
  for (const [x, size, turn] of [[-0.56, 0.05, 0.3], [-0.66, 0.035, 0.9]]) s.square(tool, x, -0.03, size, turn);
  s.triangle(tool, -0.75, 0, 0.06, 0.05);
};

/** The cage of the line. The line is out. */
const cage = (s: Shapes, bars: string, sign: string, field: string) => {
  const { look } = s;
  s.square(lerpColor(field, look.ink, 0.12), 0.06, -0.38, 0.76);
  for (let i = 0; i < 7; i++) {
    const x = -0.32 + i * 0.1267;
    if (i === 4) for (let k = 0; k < 24; k++) s.square(bars, x + Math.sin((k / 23) * Math.PI) * 0.07, -0.015 - k * 0.0318, 0.03);
    else s.stack(bars, x, 0, 0.03, 25);
  }
  for (const y of [0, -0.73]) for (let i = 0; i < 20; i++) s.square(bars, -0.32 + i * 0.04, y - 0.02, 0.042);
  s.triangle(sign, 0.06, -0.76, 0.86, 0.2);
  s.stack(bars, -0.56, 0, 0.035, 8);
  s.square(bars, -0.56, -0.42, 0.3);
  const plate = distinct(bars, [look.night ? look.ink : look.pale, look.pale, look.ink], 110);
  s.square(plate, -0.56, -0.42, 0.25);
  const portrait = distinct(plate, [sign, bars], 80);
  for (let i = 0; i < 8; i++) s.square(portrait, -0.6 + i * 0.011, -0.34 - i * 0.022, 0.026, 0.46);
  for (const x of [-0.63, -0.58]) s.square(portrait, x, -0.324, 0.018);
};

/** There it is: a line with an eye goes for a walk */
const line: Animal = (s, { body, third }) => {
  for (let i = 0; i < 18; i++) s.square(body, -0.02 + i * 0.011, -0.08 - i * 0.037, 0.04, 0.29);
  s.eye(0.165, -0.69, body, 0.012);
  for (const x of [-0.08, 0.03]) {
    s.square(body, x + 0.02, -0.05, 0.024);
    s.square(third, x, -0.018, 0.036);
  }
};

const tree = (s: Shapes, kind: number, leaf: string, trunk: string, fruit: string) => {
  s.stack(trunk, 0, 0, 0.09, 4);
  if (kind === 0) {
    s.circle(leaf, 0, -0.6, 0.3);
    for (const [x, y] of [[-0.12, -0.66], [0.1, -0.72], [0.06, -0.5]]) s.circle(fruit, x, y, 0.04);
  } else if (kind === 1) for (const [y, w] of [[-0.3, 0.56], [-0.52, 0.45], [-0.72, 0.34]]) s.triangle(leaf, 0, y, w, 0.34);
  else {
    s.square(leaf, 0, -0.56, 0.42);
    s.square(fruit, 0.1, -0.64, 0.08);
    s.square(fruit, -0.1, -0.46, 0.08);
  }
};

/** An animal and the hues it likes best: body, second colour, beak. -1 is dark, -2 is light. */
type Resident = readonly [Animal, number, number, number];
const HEROES: readonly Resident[] = [[giraffe, 42, 10, 215], [elephant, 212, 350, 42], [lion, 42, 12, 330], [hippo, 320, 12, -2], [peacock, 212, 150, 42], [zebra, -1, -2, 10], [camel, 12, 212, 42]];
const MIDDLE: readonly Resident[] = [[fox, 10, -2, -1], [flamingo, 355, 320, -1], [crocodile, 150, 42, -2], [penguin, -1, -2, 42], [owl, 320, 42, 10], [monkey, 212, 42, 10], [snake, 150, 42, 10], [toucan, -1, -2, 30]];
const SMALL: readonly Resident[] = [[hedgehog, 10, 212, 42], [rabbit, 212, -2, 10], [turtle, 150, 10, 42], [ants, -1, 10, 42], [line, 10, -1, -1]];

// scheme-mode: semantic — bg tints the open fields, the foreground colours are the shapes
export const primaryShapeZoo: PatternGenerator = {
  name: 'primary-shape-zoo',
  displayName: 'Primary Shape Zoo',
  description:
    'A zoo built only from circles, squares and triangles: a giraffe of thirty squares, a hippo of two circles, a hedgehog with one triangle too many, a keeper with a round broom, and the empty cage of a line that went for a walk.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const animals = getParam(options, paramDefs, 'animals');
    const order = getParam(options, paramDefs, 'order');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5 * shapeSize, 74);
    const colors = single ? [lerpColor(bg, night ? pale : ink, 0.96), lerpColor(bg, night ? pale : ink, 0.64), lerpColor(bg, night ? pale : ink, 0.78)] : look.brights;

    const [slideX, slideY, heroFirst, midFirst, smallFirst, hueFirst, heroStep, midStep] = rolls(forkRand(rand), 8);
    const strideHero = pick([1, 2, 3, 4], heroStep);
    const strideMid = pick([1, 3, 5, 7], midStep);
    const cellAt = forkPlaces(rand);
    const partAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.36, 1.26];
    const [offX, offY] = [(slideX - 0.5) * across, 0.3 + (slideY - 0.5) * 0.5];
    const pen = (own: Rand) => new Shapes(ctx, look, unit, (1 - order) ** 1.3, own);
    const hueOf = (i: number) => colors[wrap(i + Math.floor(hueFirst * 7), colors.length)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.22 - down;
      if (top > halfY + 0.1 || ground < -halfY - 0.5) continue;
      const shift = offX + row * across * 0.38;
      const tint = hueOf(row * 2);
      const field = lerpColor(bg, tint, single ? (wrap(row, 2) ? 0.06 : 0) : night ? 0.1 : wrap(row, 2) ? 0.16 : 0.05);
      const soil = lerpColor(bg, tint, single ? 0.26 : night ? 0.34 : 0.42);
      const reach = halfX + 0.1;
      ctx.fillStyle = field;
      ctx.fillRect(-reach, top, reach * 2, down);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // Bold shapes stand behind: a hill, a mountain, a wall
      ctx.save();
      ctx.beginPath();
      ctx.rect(-reach, top, reach * 2, down);
      ctx.clip();
      for (let col = from; col <= to; col++) {
        const own = partAt(row, col, 50);
        const strict = new Shapes(ctx, look, unit, 0, own);
        const x = shift + col * across;
        const [kind, tone, dx] = rolls(own, 3);
        const back = (k: number) => lerpColor(field, hueOf(row * 2 + 1 + k + Math.floor(tone * 3)), single ? 0.16 : night ? 0.26 : 0.3);
        const forms: readonly (() => void)[] = [
          () => strict.circle(back(0), x + 0.55 + dx * 0.2, ground - 0.1, 0.62),
          () => strict.triangle(back(0), x + 0.6 + dx * 0.2, ground, 1.5, 0.98),
          () => strict.square(back(0), x + 0.55 + dx * 0.2, ground - 0.36, 0.9),
        ];
        forms[Math.floor(kind * 3)]();
        if (kind < 0.5) strict.circle(back(1), x + 2.45, top + 0.42, 0.2);
        else strict.triangle(back(1), x + 2.3, ground, 0.9, 0.62);
      }
      ctx.restore();

      ctx.fillStyle = soil;
      ctx.fillRect(-reach, ground, reach * 2, 0.22);
      const post = lerpColor(soil, night ? pale : ink, 0.24);
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (x > halfX + 0.8 || x + across < -halfX - 0.8) continue;
        const strict = pen(partAt(row, col, 51));
        for (let i = 0; i < 10; i++) {
          if (wrap(row + col, 3) === 0) strict.triangle(post, x + 0.17 + i * 0.336, ground + 0.16, 0.12, 0.09);
          else if (wrap(row + col, 3) === 1) strict.circle(post, x + 0.17 + i * 0.336, ground + 0.11, 0.045);
          else strict.square(post, x + 0.17 + i * 0.336, ground + 0.11, 0.08);
        }

        const serial = col + row * 3;
        const clear = night ? 2.3 : 1.45;
        const coatFor = ([, ...hues]: Resident, k: number): Coat => {
          const shown = [...colors, night ? pale : ink].filter((color) => contrastRatio(color, field) >= clear);
          const pool = shown.length > 0 ? shown : [night ? pale : ink];
          const wish = (hue: number) => (hue === -1 ? (night ? lerpColor(ink, pale, single ? 0.55 : 0.3) : ink) : hue === -2 ? (night ? pale : lerpColor(pale, bg, 0.5)) : single ? colors[wrap(k + Math.floor(hue / 40), colors.length)] : nearestHue(pool, hue));
          // On the wrong field an animal wears another colour
          const body = contrastRatio(wish(hues[0]), field) >= clear ? wish(hues[0]) : pool[wrap(k, pool.length)];
          const second = distinct(body, [wish(hues[1]), ...pool, night ? ink : pale], 100);
          return { body, second, third: distinct(second, [wish(hues[2]), ...pool.filter((color) => color !== body), night ? pale : ink], 80), field };
        };
        const chance = rolls(cellAt(row, col), 10);
        const put = (k: number, dx: number, size: number, draw: (s: Shapes) => void, mirror = false) => pen(partAt(row, col, k)).at(x + dx, ground, size, draw, mirror);
        const plant = (k: number, dx: number, size: number) => put(k, dx, size, (s) => tree(s, Math.floor(chance[8] * 2.99), single ? colors[1] : lerpColor(near(look, 140, night ? 0.5 : 0.42), field, 0.1), distinct(field, [single ? colors[0] : near(look, 26, night ? 0.5 : 0.3), night ? pale : ink], 60), hueOf(k)));

        // One large animal, two of middle size, and what is left over
        const hero = HEROES[wrap(serial * strideHero + Math.floor(heroFirst * HEROES.length), HEROES.length)];
        if (chance[0] < animals + 0.2) put(0, 0.58, 0.84, (s) => hero[0](s, coatFor(hero, serial)), chance[1] < 0.5);
        else plant(0, 0.58, 1);
        const mids = [0, 1].map((k) => MIDDLE[wrap((serial * 2 + k) * strideMid + Math.floor(midFirst * MIDDLE.length), MIDDLE.length)]);
        const special = wrap(serial, 3);
        if (special === 1) put(1, 1.72, 0.78, (s) => cage(s, night ? pale : ink, hueOf(serial + 2), field));
        else if (chance[2] < animals) put(1, 1.7, 0.68, (s) => mids[0][0](s, coatFor(mids[0], serial + 0)), chance[3] < 0.5);
        else plant(1, 1.7, 0.8);
        if (special === 0) put(2, 2.52, 0.68, (s) => keeper(s, colors, field), chance[5] < 0.3);
        else if (chance[4] < animals) put(2, 2.62, 0.68, (s) => mids[1][0](s, coatFor(mids[1], serial + 1)), chance[5] < 0.5);
        else plant(2, 2.62, 0.8);
        const small = (k: number) => SMALL[wrap(serial * 2 + k + Math.floor(smallFirst * SMALL.length), SMALL.length)];
        if (chance[6] < animals) put(3, 1.15, 0.46, (s) => small(0)[0](s, coatFor(small(0), serial)));
        if (chance[7] < animals) put(4, 2.17, 0.44, (s) => visitor(s, colors, field, false));
        if (chance[8] >= 0.5 && chance[9] < animals) put(5, 3.12, 0.46, (s) => small(1)[0](s, coatFor(small(1), serial + 1)), true);
        if (chance[8] < 0.5) put(6, 3.16, 0.48, (s) => visitor(s, colors, field, false));
      }
    }
    ctx.restore();
  },
};
