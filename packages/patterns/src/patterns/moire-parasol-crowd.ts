import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'parasolSize', label: 'Parasol Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fineness', label: 'Fineness', min: 0.6, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'overlap', label: 'Overlap', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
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
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  /** The rim of a colour. See-through colours get a see-through rim. */
  dark(color: string) {
    return color.startsWith('#') ? lerpColor(color, this.ink, 0.76) : withAlpha(this.ink, 0.5);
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

interface Cast {
  skin: string;
  hair: string;
  top: string;
  low: string;
}
interface Look extends PaletteReading {
  red: string;
  gold: string;
  green: string;
  blue: string;
  wood: string;
}

// ── People from above. They face +x and are about half a unit wide. ─────────

type Arm = readonly [Dot, Dot];
interface Stance {
  arms?: readonly [Arm, Arm];
  /** Places of the two shoes */
  feet?: readonly [Dot, Dot];
  hat?: number;
}
const HANG: NonNullable<Stance['arms']> = [[[-0.02, -0.29], [0.1, -0.3]], [[-0.02, 0.29], [0.1, 0.3]]];

function drawShoe(pen: Pen, color: string, x: number, y: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    p.blob(color, [[-0.12, -0.045], [0, -0.055], [0.1, -0.05], [0.14, 0], [0.1, 0.05], [0, 0.05], [-0.12, 0.045]]);
    p.disc(p.dark(color), -0.055, 0, 0.045, 0.032);
  }, turn);
}

function drawTop(pen: Pen, cast: Cast, { arms = HANG, feet = [[0.17, -0.09], [-0.1, 0.09]], hat = 0 }: Stance = {}) {
  const { skin, hair, top, low } = cast;
  for (const [x, y] of feet) drawShoe(pen, low, x, y);
  for (const [i, [elbow, hand]] of arms.entries()) {
    const shoulder: Dot = [0, i ? 0.19 : -0.19];
    pen.ball(skin, ...hand, 0.045);
    pen.limb(top, 0.085, shoulder, elbow, [mix(elbow[0], hand[0], 0.75), mix(elbow[1], hand[1], 0.75)]);
  }
  pen.blob(top, [[-0.11, -0.1], [-0.06, -0.24], [0.05, -0.23], [0.1, -0.1], [0.11, 0], [0.1, 0.1], [0.05, 0.23], [-0.06, 0.24], [-0.11, 0.1]]);
  pen.blob(skin, [[0.1, -0.05], [0.165, 0], [0.1, 0.05]]);
  if (hat < 0.22) {
    pen.ball(lerpColor(top, pen.ink, 0.3), 0.02, 0, 0.19);
    pen.ball(top, 0.01, 0, 0.1);
  } else if (hat < 0.4) {
    pen.blob(low, [[0.06, -0.1], [0.2, -0.06], [0.2, 0.06], [0.06, 0.1]]);
    pen.ball(low, 0.02, 0, 0.11);
  } else {
    pen.ball(hair, 0.015, 0, 0.115);
    if (hat < 0.6) pen.ball(hair, -0.1, 0, 0.06);
    else if (hat < 0.8) for (const s of [-1, 1]) pen.ball(hair, -0.03, s * 0.14, 0.055);
    else pen.line(pen.dark(hair), 0.012, [0.1, 0.03], [0.02, 0.025], [-0.07, 0.01]);
  }
}

type Scene = (pen: Pen, look: Look, casts: readonly Cast[], roll: number) => void;

const swirl = (pen: Pen, color: string, r: number, count = 3) => {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    pen.line(color, 0.024, ...Array.from({ length: 6 }, (_, k): Dot => [Math.cos(a + k * 0.17) * (r - k * 0.014), Math.sin(a + k * 0.17) * (r - k * 0.014)]));
  }
};
const note = (pen: Pen, color: string, x: number, y: number) => {
  pen.disc(color, x, y, 0.036, 0.026, -0.4);
  pen.line(color, 0.014, [x + 0.032, y], [x + 0.032, y - 0.12], [x + 0.08, y - 0.09]);
};

const dance: Scene = (pen, look, [a, b]) => {
  swirl(pen, look.wood, 0.62);
  const reach: Stance['arms'] = [[[0.08, -0.3], [0.24, -0.24]], [[0.08, 0.3], [0.24, 0.24]]];
  pen.at(-0.24, 0, 1, (p) => drawTop(p, a, { arms: reach, hat: 0.7 }));
  pen.at(0.24, 0, 1, (p) => drawTop(p, b, { arms: reach, hat: 0.9 }), Math.PI);
  note(pen, look.wood, 0.05, -0.52);
  note(pen, look.wood, -0.14, 0.6);
};
const secret: Scene = (pen, look, [a, b]) => {
  pen.at(0, -0.17, 1, (p) => drawTop(p, a, { arms: [[[-0.02, -0.29], [0.1, -0.28]], [[0.14, 0.24], [0.16, 0.12]]], hat: 0.5 }), 0.7);
  pen.at(0.07, 0.2, 1, (p) => drawTop(p, b, { hat: 0.95 }), -0.35);
  for (const [x, y, r] of [[0.3, 0.02, 0.022], [0.38, 0.0, 0.03], [0.48, -0.03, 0.04]]) pen.ball(look.pale, x, y, r);
};
const flowers: Scene = (pen, look, [a, b]) => {
  pen.at(-0.32, 0, 1, (p) => drawTop(p, a, { arms: [[[0.02, -0.28], [0.14, -0.2]], [[0.14, 0.2], [0.28, 0.06]]], hat: 0.3 }));
  pen.at(0.36, 0.02, 1, (p) => drawTop(p, b, { arms: [[[0.1, -0.24], [0.08, -0.1]], [[0.12, 0.22], [0.24, 0.1]]], hat: 0.1 }), Math.PI);
  for (const [x, y, c] of [[0.02, -0.04, look.red], [0.07, 0.04, look.gold], [-0.03, 0.05, look.red], [0.02, 0.02, look.pale]] as const) pen.ball(c, x, y, 0.045);
};
const drawDog = (pen: Pen, color: string, dark: string) => {
  pen.limb(color, 0.045, [-0.22, 0], [-0.32, 0.05], [-0.4, -0.02]);
  for (const [x, y] of [[0.14, -0.11], [0.14, 0.11], [-0.14, -0.11], [-0.14, 0.11]]) pen.ball(color, x, y, 0.055, 0.035);
  pen.blob(color, [[-0.24, 0], [-0.18, -0.1], [0.02, -0.09], [0.18, -0.09], [0.24, 0], [0.18, 0.09], [0.02, 0.09], [-0.18, 0.1]]);
  pen.disc(dark, -0.06, 0.02, 0.07, 0.055);
  pen.blob(color, [[0.2, -0.08], [0.3, -0.09], [0.44, -0.035], [0.46, 0], [0.44, 0.035], [0.3, 0.09], [0.2, 0.08]]);
  for (const s of [-1, 1]) pen.blob(dark, [[0.26, s * 0.075], [0.19, s * 0.16], [0.13, s * 0.11]]);
  pen.disc(dark, 0.445, 0, 0.024);
};
const dogWalk: Scene = (pen, look, [a], roll) => {
  pen.line(look.ink, 0.014, [-0.12, 0.13], [0.02, 0.17], [0.16, 0.09]);
  pen.at(-0.34, 0, 1, (p) => drawTop(p, a, { arms: [HANG[0], [[0.1, 0.24], [0.22, 0.14]]], hat: roll }));
  pen.at(0.34, 0.08, 0.95, (p) => drawDog(p, look.wood, p.dark(look.wood)), -0.15);
};
const iceCream: Scene = (pen, look, [a], roll) => {
  pen.at(-0.12, 0, 0.9, (p) => drawTop(p, a, { arms: [HANG[0], [[0.12, 0.24], [0.26, 0.12]]], hat: roll }));
  pen.poly(look.gold, [[0.08, 0.08], [0.28, 0.02], [0.28, 0.18]]);
  pen.ball(look.red, 0.32, 0.06, 0.075);
  pen.ball(look.pale, 0.33, 0.16, 0.07);
  for (const [x, y] of [[0.5, -0.2], [0.42, -0.36]]) pen.ball(look.pale, x, y, 0.03, 0.022);
};
const chalk: Scene = (pen, look, [a]) => {
  // A sun, a boat and somebody on their knees
  pen.line(look.gold, 0.03, ...Array.from({ length: 13 }, (_, i): Dot => [0.3 + Math.cos((i / 12) * TAU) * 0.12, -0.12 + Math.sin((i / 12) * TAU) * 0.12]));
  for (let i = 0; i < 8; i++) {
    const [c, s] = [Math.cos((i / 8) * TAU), Math.sin((i / 8) * TAU)];
    pen.line(look.gold, 0.024, [0.3 + c * 0.17, -0.12 + s * 0.17], [0.3 + c * 0.23, -0.12 + s * 0.23]);
  }
  pen.line(look.blue, 0.03, [0.08, 0.24], [0.2, 0.19], [0.32, 0.25], [0.44, 0.19], [0.56, 0.25]);
  pen.line(look.red, 0.03, [0.2, 0.36], [0.28, 0.44], [0.44, 0.44], [0.52, 0.36], [0.2, 0.36]);
  pen.at(-0.24, 0.06, 0.95, (p) => drawTop(p, a, { arms: [[[0.08, -0.26], [0.18, -0.2]], [[0.14, 0.22], [0.3, 0.12]]], feet: [[-0.26, -0.09], [-0.26, 0.09]], hat: 0.7 }));
  pen.limb(look.pale, 0.026, [0.06, 0.18], [0.12, 0.2]);
};
const busker: Scene = (pen, look, [a]) => {
  pen.at(-0.16, 0, 1, (p) => {
    drawTop(p, a, { arms: [[[0.1, -0.28], [0.18, -0.16]], [[0.1, 0.28], [0.2, 0.26]]], hat: 0.15 });
    p.limb(look.gold, 0.034, [0.2, 0.05], [0.22, 0.4]);
    p.blob(look.wood, [[0.12, -0.24], [0.26, -0.26], [0.3, -0.12], [0.26, -0.02], [0.28, 0.08], [0.2, 0.12], [0.12, 0.06], [0.14, -0.04], [0.09, -0.12]]);
    p.disc(p.dark(look.wood), 0.2, -0.04, 0.03);
  });
  pen.ball(look.blue, 0.42, 0.02, 0.15);
  pen.ball(pen.dark(look.blue), 0.42, 0.02, 0.085);
  for (const [x, y] of [[0.39, 0.0], [0.45, 0.05], [0.44, -0.03]]) pen.ball(look.gold, x, y, 0.026);
  note(pen, look.red, 0.22, -0.42);
  note(pen, look.red, 0.4, -0.3);
};
const pram: Scene = (pen, look, [a], roll) => {
  pen.at(-0.36, 0, 1, (p) => drawTop(p, a, { arms: [[[0.1, -0.24], [0.24, -0.14]], [[0.1, 0.24], [0.24, 0.14]]], hat: roll }));
  for (const [x, y] of [[0.12, -0.17], [0.44, -0.17], [0.12, 0.17], [0.44, 0.17]]) pen.ball(look.ink, x, y, 0.07, 0.028);
  pen.line(look.ink, 0.022, [-0.1, -0.14], [0.02, -0.12]);
  pen.line(look.ink, 0.022, [-0.1, 0.14], [0.02, 0.12]);
  pen.box(look.pale, 0.0, -0.14, 0.52, 0.28, 0.1);
  pen.ball(a.skin, 0.38, 0, 0.065);
  pen.blob(look.red, [[0.02, -0.11], [0.26, -0.12], [0.3, 0], [0.26, 0.12], [0.02, 0.11]]);
  pen.blob(look.blue, [[0.4, -0.16], [0.52, -0.13], [0.56, 0], [0.52, 0.13], [0.4, 0.16], [0.45, 0]]);
};
const map: Scene = (pen, look, [a, b], roll) => {
  pen.box(look.red, -0.52, -0.22, 0.2, 0.3, 0.04);
  for (const y of [-0.16, -0.08, 0]) pen.line(pen.dark(look.red), 0.016, [-0.5, y], [-0.34, y]);
  pen.at(-0.1, -0.2, 1, (p) => drawTop(p, a, { arms: [HANG[0], [[0.16, 0.2], [0.28, 0.12]]], hat: 0.1 }), 0.25);
  pen.at(-0.1, 0.24, 1, (p) => drawTop(p, b, { arms: [[[0.16, -0.2], [0.28, -0.1]], HANG[1]], hat: roll }), -0.25);
  pen.poly(look.pale, [[0.16, -0.2], [0.27, -0.23], [0.38, -0.19], [0.49, -0.22], [0.49, 0.2], [0.38, 0.23], [0.27, 0.19], [0.16, 0.22]]);
  pen.line(look.green, 0.03, [0.2, -0.12], [0.3, -0.05], [0.29, 0.08], [0.45, 0.14]);
  pen.line(look.blue, 0.024, [0.2, 0.12], [0.36, 0.02], [0.45, -0.1]);
  pen.disc(look.red, 0.4, 0.1, 0.03);
};
const SCENES: readonly Scene[] = [dance, secret, dogWalk, flowers, busker, iceCream, map, chalk, pram];

// ── What looks out from under a rim. The rim is at x = 0, outside is +x. ────

type Peek = (pen: Pen, look: Look, cast: Cast, roll: number) => void;

const armOut = (pen: Pen, cast: Cast, ...points: Dot[]) => {
  const hand = points[points.length - 1];
  pen.ball(cast.skin, ...hand, 0.05);
  pen.limb(cast.top, 0.09, ...points.slice(0, -1), [mix(points[points.length - 2][0], hand[0], 0.7), mix(points[points.length - 2][1], hand[1], 0.7)]);
};
const PEEKS: readonly Peek[] = [
  // One foot in front of the other
  (pen, _, cast) => {
    pen.limb(cast.low, 0.1, [-0.3, -0.1], [0.1, -0.1]);
    drawShoe(pen, pen.ink, 0.16, -0.1, -0.08);
    drawShoe(pen, pen.ink, 0.0, 0.1, 0.08);
  },
  (pen, look, _, roll) => {
    pen.line(look.ink, 0.015, [-0.3, 0], [-0.05, 0.05], [0.16, 0]);
    pen.at(0.3, 0, 0.95, (p) => drawDog(p, roll < 0.5 ? look.wood : look.pale, roll < 0.5 ? p.dark(look.wood) : look.wood), (roll - 0.5) * 0.9);
  },
  // Handbag
  (pen, look, cast, roll) => {
    pen.line(look.ink, 0.022, [0.1, -0.09], [0.24, -0.1], [0.24, 0.1], [0.1, 0.09]);
    pen.box(roll < 0.5 ? look.gold : look.red, 0.17, -0.17, 0.17, 0.34, 0.05);
    pen.box(look.pale, 0.22, -0.03, 0.05, 0.06, 0.01);
    armOut(pen, cast, [-0.3, 0], [-0.1, 0.02], [0.12, 0]);
  },
  // Twirling skirt with the tips of two shoes
  (pen, look, cast) => {
    drawShoe(pen, look.ink, 0.22, -0.13, -0.3);
    drawShoe(pen, look.ink, 0.22, 0.13, 0.3);
    pen.form(cast.top, (c) => {
      for (let i = 0; i <= 28; i++) {
        const a = (i / 28) * TAU;
        const r = 0.34 + 0.028 * Math.cos(a * 9);
        c.lineTo(-0.16 + Math.cos(a) * r, Math.sin(a) * r);
      }
    });
    for (let i = -3; i <= 3; i++) pen.line(pen.dark(cast.top), 0.014, [-0.16 + Math.cos(i * 0.35) * 0.2, Math.sin(i * 0.35) * 0.2], [-0.16 + Math.cos(i * 0.35) * 0.3, Math.sin(i * 0.35) * 0.3]);
    pen.line(look.pale, 0.022, ...[-1, -0.5, 0, 0.5, 1].map((a): Dot => [-0.16 + Math.cos(a) * 0.32, Math.sin(a) * 0.32]));
  },
  // Suitcase on wheels
  (pen, look, cast, roll) => {
    for (const y of [-0.12, 0.12]) pen.ball(look.ink, 0.42, y, 0.034);
    pen.line(look.ink, 0.024, [0.04, 0], [0.16, 0]);
    pen.box(roll < 0.5 ? look.blue : look.green, 0.13, -0.16, 0.28, 0.32, 0.05);
    for (const x of [0.2, 0.27, 0.34]) pen.line(look.pale, 0.014, [x, -0.12], [x, 0.12]);
    armOut(pen, cast, [-0.3, 0.02], [-0.1, 0.02], [0.05, 0]);
  },
  // Ice cream for somebody
  (pen, look, cast, roll) => {
    pen.poly(look.gold, [[0.06, 0], [0.24, -0.075], [0.24, 0.075]]);
    pen.ball(roll < 0.5 ? look.red : look.pale, 0.29, 0, 0.09);
    armOut(pen, cast, [-0.3, 0], [-0.1, 0], [0.1, 0]);
  },
  // A small secret, folded twice
  (pen, look, cast) => {
    pen.box(look.pale, 0.12, -0.1, 0.24, 0.2, 0.01);
    pen.line(pen.dark(look.pale), 0.012, [0.12, -0.1], [0.25, 0.02], [0.36, -0.1]);
    pen.ball(look.red, 0.245, 0.01, 0.032);
    armOut(pen, cast, [-0.3, 0], [-0.08, 0.03], [0.12, 0.02]);
  },
];

// ── Parasols ────────────────────────────────────────────────────────────────

/** Cloth between ribs hangs in, so rings of it are scalloped. */
function ring(ctx: Ctx, ribs: number, r: number, sag: number) {
  const reach = r * sag;
  for (let i = 0; i <= ribs; i++) {
    const a = (i / ribs) * TAU;
    if (i === 0) ctx.moveTo(r, 0);
    else {
      const half = a - Math.PI / ribs;
      ctx.quadraticCurveTo(Math.cos(half) * reach, Math.sin(half) * reach, Math.cos(a) * r, Math.sin(a) * r);
    }
  }
}

type Weave = (ctx: Ctx, gap: number, ribs: number, roll: number) => void;

/** Fine lines from the middle to the rim. Every second one ends early, so they never get closer than the gap. */
const rays = (ctx: Ctx, gap: number, twist: number) => {
  const count = 32 * Math.max(1, Math.round(TAU / gap / 32));
  for (let i = 0; i < count; i++) {
    let every = 1;
    while (every < 32 && i % (every * 2) === 0) every *= 2;
    const from = Math.min(1, (gap * 0.82 * count) / TAU / every);
    if (from > 0.96) continue;
    const a = (i / count) * TAU;
    const steps = twist ? 7 : 1;
    for (let k = 0; k <= steps; k++) {
      const r = mix(from, 1.02, k / steps);
      const at = a + twist * (r * r - 0.2);
      if (k) ctx.lineTo(Math.cos(at) * r, Math.sin(at) * r);
      else ctx.moveTo(Math.cos(at) * r, Math.sin(at) * r);
    }
  }
};
const WEAVES: readonly Weave[] = [
  (ctx, gap, ribs) => {
    for (let r = 1 - gap; r > gap * 2; r -= gap) ring(ctx, ribs, r, 0.9);
  },
  (ctx, gap) => rays(ctx, gap * 1.08, 0),
  (ctx, gap) => {
    // Rings that all lean to one side
    for (let r = 1; r > gap * 2; r -= gap * 1.22) {
      ctx.moveTo((1 - r) * 0.2 + r, 0);
      ctx.arc((1 - r) * 0.2, 0, r, 0, TAU);
    }
  },
  (ctx, gap, _, roll) => rays(ctx, gap * 1.12, roll < 0.5 ? 0.9 : -0.9),
  (ctx, gap, ribs) => {
    // Zigzag from rib to rib
    for (let r = 1.12; r > 0.24; r -= gap * 1.1) for (let i = 0; i <= ribs * 2; i++) {
      const a = (i / ribs) * Math.PI;
      const by = i % 2 ? r - 0.15 : r;
      if (i) ctx.lineTo(Math.cos(a) * by, Math.sin(a) * by);
      else ctx.moveTo(by, 0);
    }
  },
  (ctx, gap) => {
    for (let y = -1 + gap / 2; y < 1; y += gap) {
      ctx.moveTo(-1, y);
      ctx.lineTo(1, y);
    }
  },
];

/** Cloth of all parasols first, then all threads, then all frames: so the threads of two canopies are equally strong. */
function drawParasol(pen: Pen, look: Look, layer: 'cloth' | 'threads' | 'frame', color: string, partner: string, order: number, roll: number, gap: number) {
  const { ctx } = pen;
  const { night, pale, ink } = look;
  const ribs = [8, 10, 12, 9][Math.floor(roll * 4) % 4];
  const rim = (c: Ctx) => ring(c, ribs, 1, 0.9);
  if (layer === 'cloth') {
    ctx.fillStyle = withAlpha(color, night ? 0.38 : 0.34);
    ctx.beginPath();
    rim(ctx);
    ctx.fill();
    if (ribs % 2 === 0) pen.clip(rim, () => {
      ctx.fillStyle = withAlpha(partner, 0.26);
      ctx.beginPath();
      for (let i = 0; i < ribs; i += 2) {
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, 1.05, (i / ribs) * TAU, ((i + 1) / ribs) * TAU);
      }
      ctx.fill();
    });
    return;
  }
  if (layer === 'threads') {
    pen.clip(rim, () => {
      ctx.strokeStyle = night ? lerpColor(color, pale, 0.5) : lerpColor(color, ink, 0.4);
      ctx.lineJoin = 'round';
      ctx.lineWidth = gap * 0.48;
      ctx.beginPath();
      WEAVES[mod(order, WEAVES.length)](ctx, gap, ribs, mod(roll * 7, 1));
      ctx.stroke();
    });
    return;
  }
  const frame = night ? pale : lerpColor(color, ink, 0.62);
  ctx.strokeStyle = frame;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.014, 1 / pen.pixel);
  ctx.beginPath();
  for (let i = 0; i < ribs; i++) {
    const a = (i / ribs) * TAU;
    ctx.moveTo(Math.cos(a) * 0.08, Math.sin(a) * 0.08);
    ctx.lineTo(Math.cos(a) * 1.03, Math.sin(a) * 1.03);
  }
  ctx.stroke();
  ctx.beginPath();
  rim(ctx);
  ctx.lineWidth = Math.max(0.05, 2.4 / pen.pixel);
  ctx.strokeStyle = frame;
  ctx.stroke();
  ctx.lineWidth = Math.max(0.026, 1.2 / pen.pixel);
  ctx.strokeStyle = color;
  ctx.stroke();
  for (let i = 0; i < ribs; i++) pen.disc(frame, Math.cos((i / ribs) * TAU) * 1.035, Math.sin((i / ribs) * TAU) * 1.035, 0.027);
  pen.ball(partner, 0, 0, 0.105);
  pen.ball(pale, 0, 0, 0.045);
}

// scheme-mode: semantic — cloth and clothes in the strong colours, half clear over a square paved in the background colour
export const moireParasolCrowd: PatternGenerator = {
  name: 'moire-parasol-crowd',
  displayName: 'Moiré Parasol Crowd',
  description:
    'A summer crowd under half-clear parasols, seen from above: fine rings, rays and spirals add up to flickering moiré waves wherever two canopies overlap, while people dance, whisper and walk their dogs below. Optical illusion, umbrellas.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const parasolSize = getParam(options, paramDefs, 'parasolSize');
    const fineness = getParam(options, paramDefs, 'fineness');
    const overlap = getParam(options, paramDefs, 'overlap');
    const short = Math.min(width, height);
    // A parasol needs room for its lines, so there is a smallest one.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), short / 130);
    const place = forkPlaces(rand);
    const layoutRand = forkRand(rand);
    const unit = short / granularity;

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, brights, paint } = palette;
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const look: Look = { ...palette, red, gold, green, blue, wood: single ? lerpColor(ink, pale, 0.45) : lerpColor(lerpColor(red, gold, 0.55), ink, 0.42) };

    // Square with big flagstones
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [tileTurn, orderRoll] = rolls(place(0), 2);
    ctx.rotate(tileTurn * TAU);
    const reach = Math.hypot(width, height) / 2 / unit + 0.2;
    const stone = 0.19;
    const joint = lerpColor(bg, night ? pale : ink, 0.14);
    for (let row = Math.floor(-reach / stone); row * stone < reach; row++) for (let column = Math.floor(-reach / stone) - 1; column * stone < reach; column++) {
      const x = (column + mod(row, 2) / 2) * stone;
      if (Math.hypot(x, row * stone) > reach + stone) continue;
      const [tone, speck] = rolls(place(1, row, column), 2);
      ctx.fillStyle = lerpColor(bg, tone < 0.5 ? gold : night ? pale : blue, 0.03 + tone * 0.1);
      ctx.fillRect(x, row * stone, stone, stone);
      ctx.strokeStyle = joint;
      ctx.lineWidth = 0.004;
      ctx.strokeRect(x, row * stone, stone, stone);
      ctx.fillStyle = joint;
      ctx.beginPath();
      ctx.arc(x + speck * stone, (row + mod(speck * 7, 1)) * stone, 0.0035, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // Canopies that meet reach far out of their own place, so the crowd goes on past the canvas.
    const past = unit * parasolSize;
    const items = tossLayout(layoutRand, {
      width: width + past * 2,
      height: height + past * 2,
      granularity: (short + past * 2) / unit,
      gap: 0.006,
      tiers: [
        { radius: 0.172 * parasolSize, jitter: 0.1, fill: 0.94 },
        { radius: 0.078, jitter: 0.08, fill: 0.85 },
        { radius: 0.02, jitter: 0.3, fill: 0.5 },
      ],
    }).map((item) => ({ ...item, x: item.x - past, y: item.y - past }));
    const seen = (x: number, y: number, r: number) => x > -r && x < width + r && y > -r && y < height + r;
    const root = new Pen(ctx, ink, 1);
    const castOf = (own: Rand): Cast => {
      const [s, h, t, l] = rolls(own, 4);
      const top = pick(brights, t);
      const skin = contrastingColor(top, [pick(palette.skins, s), ...palette.skins], 1.35);
      return { skin, hair: contrastingColor(skin, [pick(palette.hairs, h), ink, pale], 1.6), top, low: contrastingColor(top, [pick([ink, lerpColor(blue, ink, 0.4), pale], l), ink, pale], 1.4) };
    };
    // Most of them meet somebody: two or three canopies then share a good part of their cloth.
    interface Parasol { x: number; y: number; r: number; turn: number; weave: number; ribs: number; rand: Rand }
    const parasols: Parasol[] = [];
    for (const { x, y, r, rotation, tier, rand: own } of items) {
      if (tier) continue;
      const [meet, scale, weaveRoll, same, ribs] = rolls(own, 5);
      const party = meet < 0.1 + overlap * 0.16 ? 3 : meet < 0.25 + overlap * 0.6 ? 2 : 1;
      const weave = Math.floor(weaveRoll * 6 + orderRoll * 6);
      const size = r * (party === 1 ? 1.12 + scale * 0.16 : 1.02 - party * 0.04 + overlap * 0.2);
      const apart = party === 1 ? 0 : r * (party === 3 ? 0.62 : 0.66 - overlap * 0.2);
      for (let i = 0; i < party; i++) {
        const a = rotation + (i / party) * TAU;
        parasols.push({ x: x + Math.cos(a) * apart, y: y + Math.sin(a) * apart, r: size * (i ? 0.93 : 1), turn: rotation + i * 0.17, weave: weave + (i && same > 0.7 ? i : 0), ribs, rand: forkRand(own) });
      }
    }
    const others = items.filter(({ tier }) => tier > 0);
    const body = unit * 0.2;
    ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.16);
    for (const { x, y, r } of parasols) {
      ctx.beginPath();
      ctx.arc(x + r * 0.13, y + r * 0.19, r * 0.97, 0, TAU);
      ctx.fill();
    }

    // Everybody on the ground, first those without a parasol
    for (const { x, y, r, rotation, tier, rand: own } of others) {
      if (!seen(x, y, r * 1.5)) continue;
      const [kind, roll, tone] = rolls(own, 3);
      if (tier === 2) {
        const color = pick([look.wood, pale, blue], tone);
        root.at(x, y, r, (p) => {
          // Pigeons and petals
          if (kind < 0.55) {
            p.blob(color, [[-0.9, 0], [-0.5, -0.16], [0, -0.42], [0.42, -0.24], [0.42, 0.24], [0, 0.42], [-0.5, 0.16]], 0.07);
            p.ball(color, 0.56, 0, 0.23, 0.23, 0, 0.07);
            p.poly(gold, [[0.74, -0.08], [0.98, 0], [0.74, 0.08]], 0.04);
          } else for (const [dx, dy] of [[-0.4, -0.2], [0.3, 0.3], [0.1, -0.5]]) p.ball(red, dx, dy, 0.24, 0.14, roll * 6 + dx, 0.05);
        }, rotation);
        continue;
      }
      const casts = [castOf(own), castOf(own)];
      const scene = SCENES[mod(Math.floor(kind * SCENES.length) + Math.floor(orderRoll * 9), SCENES.length)];
      root.at(x, y, r / 0.5, (p) => scene(p, look, casts, roll), rotation, false, 0.013);
    }
    const nearest = (item: Parasol) => parasols.reduce<Parasol | undefined>((best, other) => {
      const far = Math.hypot(other.x - item.x, other.y - item.y);
      return far > 1 && far < unit * 0.45 && (!best || far < Math.hypot(best.x - item.x, best.y - item.y) - body * 0.02) ? other : best;
    }, undefined);
    const canopies = parasols.filter(({ x, y, r }) => seen(x, y, r + body));
    for (const parasol of canopies) {
      const { x, y, r, turn, rand: own } = parasol;
      const cast = castOf(own);
      const [hat, roll, first, second] = rolls(own, 4);
      const friend = nearest(parasol);
      const face = friend ? Math.atan2(friend.y - y, friend.x - x) : turn;
      root.at(x, y, body, (p) => drawTop(p, cast, { arms: [[[0.14, -0.16], [0.08, -0.02]], [[0.2, 0.26], [0.44, 0.2]]], hat }), face, false, 0.013);
      // Two things look out where there is the most room
      const close = (other: { x: number; y: number }) => Math.max(Math.abs(other.x - x), Math.abs(other.y - y)) < unit * 0.8;
      const [cloth, crowd] = [parasols.filter((other) => other !== parasol && close(other)), others.filter((other) => other.tier === 1 && close(other))];
      const room = Array.from({ length: 14 }, (_, i) => {
        const a = turn + (i / 14) * TAU;
        const [px, py] = [x + Math.cos(a) * (r + body * 0.3), y + Math.sin(a) * (r + body * 0.3)];
        return { a, free: i * body * -0.002 + Math.min(r, ...cloth.map((other) => Math.hypot(other.x - px, other.y - py) - other.r), ...crowd.map((other) => Math.hypot(other.x - px, other.y - py) - other.r * 0.9)) };
      }).sort((p, q) => q.free - p.free);
      const one = room[0];
      const two = room.find(({ a }) => Math.cos(a - one.a) < 0.3) ?? one;
      for (const [{ a, free }, choice] of [[one, first], [two, second]] as const) {
        if (free < body * -0.05 || (two === one && choice === second)) continue;
        root.at(x + Math.cos(a) * r * 0.96, y + Math.sin(a) * r * 0.96, body, (p) => PEEKS[Math.min(PEEKS.length - 1, Math.floor(choice * PEEKS.length))](p, look, cast, roll), a, false, 0.013);
      }
    }

    // The canopies. Their threads are as wide as the space between them, so two of them make waves.
    const gap = Math.max(3, Math.max(3.4, unit * 0.0072) / fineness);
    const cloths = canopies.map(({ rand: own, ...parasol }) => {
      const [tone, second] = rolls(own, 2);
      return { ...parasol, color: pick(brights, tone), partner: second < 0.5 ? pale : pick(brights, mod(tone + 0.4, 1)) };
    });
    for (const layer of ['cloth', 'threads', 'frame'] as const) for (const { x, y, r, turn, weave, ribs, color, partner } of cloths) {
      root.at(x, y, r, (p) => drawParasol(p, look, layer, color, partner, weave, ribs, gap / r), turn);
    }
  },
};
