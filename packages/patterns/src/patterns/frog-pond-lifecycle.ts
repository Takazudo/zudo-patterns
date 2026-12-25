import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pondSize', label: 'Pond Size', min: 0.8, max: 1.08, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'stages', label: 'Stages of Life', min: 4, max: 8, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'plants', label: 'Plants', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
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

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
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
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.76);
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
    this.line(lerpColor(color, this.ink, 0.76), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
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

interface Look {
  ink: string;
  pale: string;
  gold: string;
  red: string;
  green: string;
  water: string;
  /** The light that falls into the water */
  shine: string;
  species: Species[];
  brights: string[];
}

interface Species {
  skin: string;
  mark: string;
  belly: string;
  iris: string;
  /** 0 spots, 1 side stripes, 2 blotches, 3 one stripe down the back, 4 fine dots, 5 bars, 6 rings */
  coat: number;
}

// ── Frogs ───────────────────────────────────────────────────────────────────

/** Paint the markings into the box of a body. The pen is clipped to the body. */
function drawCoat(pen: Pen, frog: Species, x: number, y: number, w: number, h: number) {
  const { mark, coat } = frog;
  const at = (u: number, v: number): Dot => [x + u * w, y + v * h];
  if (coat === 0 || coat === 2) {
    for (const [u, v, r] of [[0.12, 0.62, 0.1], [0.26, 0.3, 0.12], [0.34, 0.72, 0.08], [0.48, 0.18, 0.11], [0.54, 0.52, 0.12], [0.7, 0.26, 0.09], [0.74, 0.66, 0.08], [0.88, 0.42, 0.07]]) {
      const size = r * (coat === 2 ? 1.5 : 1) * w;
      pen.disc(mark, ...at(u, v), size, size * (coat === 2 ? 0.62 : 0.82), u * 9);
    }
  } else if (coat === 1) {
    pen.line(mark, 0.075 * w, at(-0.05, 0.85), at(0.25, 0.28), at(0.6, 0.06), at(1, 0.2));
    pen.line(mark, 0.045 * w, at(0.05, 1), at(0.36, 0.5), at(0.68, 0.32), at(1, 0.44));
  } else if (coat === 3) {
    pen.line(mark, 0.13 * w, at(-0.05, 0.5), at(0.3, 0.44), at(0.7, 0.46), at(1.05, 0.5));
  } else if (coat === 4) {
    for (let i = 0; i < 26; i++) pen.disc(mark, ...at(((i * 0.382) % 1) * 1.02, ((i * 0.618) % 1) * 1.02), 0.036 * w);
  } else if (coat === 5) {
    for (const u of [0.05, 0.25, 0.45, 0.65, 0.85]) pen.line(mark, 0.075 * w, at(u, -0.05), at(u + 0.07, 0.45), at(u, 1.05));
  } else {
    for (const [u, v, r] of [[0.2, 0.55, 0.13], [0.46, 0.25, 0.13], [0.56, 0.72, 0.1], [0.78, 0.36, 0.12]]) {
      pen.disc(mark, ...at(u, v), r * w);
      pen.disc(frog.skin, ...at(u, v), r * w * 0.55);
    }
  }
}

function drawEye(pen: Pen, look: Look, frog: Species, x: number, y: number, r: number, gaze = 0.2) {
  pen.ball(frog.skin, x, y, r * 1.3);
  pen.disc(frog.iris, x + r * 0.05, y, r);
  pen.disc(look.ink, x + r * gaze, y, r * 0.62, r * 0.5);
  pen.disc(look.pale, x + r * (gaze + 0.25), y - r * 0.32, r * 0.24);
}

const toes = (pen: Pen, color: string, x: number, y: number, way: number, long = 0.12, web = false) => {
  const tips = [-0.55, 0, 0.55].map((k): Dot => [x + Math.cos(way + k) * long, y + Math.sin(way + k) * long]);
  if (web) pen.poly(lerpColor(color, pen.ink, 0.12), [[x, y], ...tips]);
  for (const tip of tips) {
    pen.limb(color, 0.04, [x, y], tip);
    pen.disc(color, ...tip, 0.034);
  }
};

/** Sits on y = 0 and looks to the right; about 1.2 wide. A singer blows up its throat. */
function drawSitting(pen: Pen, look: Look, frog: Species, sings = false) {
  const { skin, belly } = frog;
  const shade = lerpColor(skin, look.ink, 0.25);
  pen.limb(shade, 0.13, [0.36, -0.42], [0.48, -0.2], [0.44, -0.04]);
  toes(pen, shade, 0.46, -0.03, 0.05);
  if (sings) pen.ball(lerpColor(belly, look.pale, 0.3), 0.56, -0.4, 0.26, 0.24);
  const body: readonly Dot[] = [[-0.58, -0.16], [-0.52, -0.42], [-0.24, -0.68], [0.08, -0.86], [0.42, -0.86], [0.66, -0.68], [0.62, -0.52], [0.42, -0.36], [0.3, -0.12], [-0.1, -0.05], [-0.44, -0.05]];
  pen.blob(skin, body);
  pen.clip((c) => through(c, body, true), () => {
    drawCoat(pen, frog, -0.6, -0.86, 1.1, 0.7);
    pen.blob(belly, [[0.7, -0.56], [0.42, -0.5], [0.22, -0.34], [0.06, -0.12], [0.1, 0.1], [0.6, 0]], 0);
  });
  // Folded hind leg
  pen.limb(shade, 0.12, [-0.02, -0.26], [-0.4, -0.08], [-0.02, -0.035]);
  toes(pen, shade, 0, -0.035, 0.02, 0.14);
  const thigh = (c: Ctx) => c.ellipse(-0.25, -0.25, 0.33, 0.2, -0.38, 0, TAU);
  pen.form(skin, thigh);
  pen.clip(thigh, () => drawCoat(pen, frog, -0.6, -0.5, 0.7, 0.5));
  pen.limb(skin, 0.13, [0.24, -0.4], [0.16, -0.2], [0.28, -0.03]);
  toes(pen, skin, 0.29, -0.025, 0.05);
  drawEye(pen, look, frog, 0.32, -0.88, 0.125);
  pen.line(lerpColor(skin, look.ink, 0.72), 0.028, [0.65, -0.62], [0.46, -0.58], [0.2, -0.66]);
  pen.disc(lerpColor(skin, look.ink, 0.72), 0.59, -0.74, 0.018);
}

/** Looks at us from its seat on y = 0 */
function drawFront(pen: Pen, look: Look, frog: Species) {
  const { skin, belly } = frog;
  const shade = lerpColor(skin, look.ink, 0.2);
  const body: Dot[] = [[0, -0.8], [0.36, -0.74], [0.52, -0.5], [0.4, -0.2], [0.24, -0.03], [-0.24, -0.03], [-0.4, -0.2], [-0.52, -0.5], [-0.36, -0.74]];
  for (const side of [-1, 1]) {
    pen.ball(shade, side * 0.42, -0.2, 0.2, 0.2);
    toes(pen, shade, side * 0.46, -0.03, side > 0 ? 0.1 : Math.PI - 0.1, 0.16);
  }
  pen.blob(skin, body);
  pen.clip((c) => through(c, body, true), () => {
    drawCoat(pen, frog, -0.5, -0.82, 1, 0.34);
    pen.ball(belly, 0, -0.18, 0.32, 0.3, 0, 0);
  });
  for (const side of [-1, 1]) {
    pen.limb(skin, 0.12, [side * 0.26, -0.34], [side * 0.3, -0.16], [side * 0.18, -0.02]);
    toes(pen, skin, side * 0.18, -0.02, Math.PI / 2 - side * 0.7, 0.1);
    drawEye(pen, look, frog, side * 0.28, -0.84, 0.13, 0);
    pen.disc(lerpColor(look.red, skin, 0.5), side * 0.38, -0.54, 0.06, 0.04);
  }
  pen.line(lerpColor(skin, look.ink, 0.72), 0.03, [-0.32, -0.6], [-0.14, -0.5], [0.14, -0.5], [0.32, -0.6]);
  for (const side of [-1, 1]) pen.disc(lerpColor(skin, look.ink, 0.72), side * 0.06, -0.68, 0.016);
}

/** Swims to the right, seen from above; two units long with its legs. `kick`: 0 drawn up, 1 stretched */
function drawSwimmer(pen: Pen, look: Look, frog: Species, kick: number, grip = false) {
  const { skin } = frog;
  const web = !grip;
  for (const side of [-1, 1]) {
    const knee: Dot = [mix(-0.18, -0.52, kick), side * mix(0.5, 0.34, kick)];
    const heel: Dot = [mix(-0.52, -0.92, kick), side * mix(0.28, 0.2, kick)];
    const foot: Dot = [mix(-0.6, -1.12, kick), side * mix(0.5, 0.3, kick)];
    pen.limb(skin, 0.17, [-0.26, side * 0.12], knee);
    pen.limb(skin, 0.13, knee, heel);
    pen.limb(skin, 0.09, heel, foot);
    toes(pen, skin, ...foot, Math.PI - side * (web ? 0.5 : 1), 0.2, web);
    const hand: Dot = grip ? [0.62, side * 0.3] : [mix(0.52, 0.02, kick), side * 0.5];
    pen.limb(skin, 0.1, [0.22, side * 0.16], [0.3, side * 0.42], hand);
    toes(pen, skin, ...hand, grip ? side * 0.4 : side * mix(0.4, 2.4, kick), 0.11);
  }
  const body: Dot[] = [[0.58, 0], [0.48, -0.19], [0.2, -0.27], [-0.1, -0.26], [-0.36, -0.15], [-0.44, 0], [-0.36, 0.15], [-0.1, 0.26], [0.2, 0.27], [0.48, 0.19]];
  pen.blob(skin, body);
  pen.clip((c) => through(c, body, true), () => drawCoat(pen, frog, -0.44, -0.27, 0.86, 0.54));
  for (const side of [-1, 1]) drawEye(pen, look, frog, 0.35, side * 0.19, 0.082, 0.3);
  for (const side of [-1, 1]) pen.disc(lerpColor(skin, look.ink, 0.72), 0.53, side * 0.045, 0.016);
}

/** In the air, to the right, seen from the side */
function drawLeaper(pen: Pen, look: Look, frog: Species) {
  const { skin, belly } = frog;
  const shade = lerpColor(skin, look.ink, 0.25);
  for (const [color, dy] of [[shade, 0.05], [skin, 0]] as const) {
    pen.limb(color, 0.16, [-0.3, 0.08 + dy], [-0.68, 0.24 + dy]);
    pen.limb(color, 0.11, [-0.68, 0.24 + dy], [-0.98, 0.12 + dy], [-1.24, 0.34 + dy]);
    toes(pen, color, -1.25, 0.34 + dy, 2.5, 0.17, true);
  }
  pen.limb(shade, 0.1, [0.3, 0.12], [0.56, 0.24], [0.82, 0.14]);
  toes(pen, shade, 0.82, 0.14, -0.1);
  const body: Dot[] = [[0.62, -0.14], [0.42, -0.32], [0.1, -0.28], [-0.24, -0.1], [-0.46, 0.1], [-0.36, 0.2], [0, 0.18], [0.36, 0.08], [0.58, -0.02]];
  pen.blob(skin, body);
  pen.clip((c) => through(c, body, true), () => {
    drawCoat(pen, frog, -0.46, -0.32, 0.95, 0.4);
    pen.blob(belly, [[0.64, -0.03], [0.2, 0.04], [-0.3, 0.16], [0, 0.4], [0.6, 0.2]], 0);
  });
  pen.limb(skin, 0.1, [0.24, 0.08], [0.46, 0.3], [0.74, 0.28]);
  toes(pen, skin, 0.74, 0.28, 0.1);
  drawEye(pen, look, frog, 0.34, -0.3, 0.11);
  pen.line(lerpColor(skin, look.ink, 0.72), 0.026, [0.6, -0.08], [0.42, -0.06], [0.22, -0.12]);
}

// ── The young ones ──────────────────────────────────────────────────────────

/** Glass beads with a dark heart. Older eggs hold a small comma. */
function drawSpawn(pen: Pen, look: Look, rand: Rand) {
  const beads: [number, number, number, number][] = [];
  for (let i = 0; i < 19; i++) {
    const [a, b] = rolls(rand, 2);
    const far = Math.sqrt((i + 0.5) / 19);
    const angle = i * 2.4 + a * 0.4;
    beads.push([Math.cos(angle) * far * 0.94, Math.sin(angle) * far * 0.72, 0.235 + b * 0.05, a]);
  }
  beads.sort((p, q) => p[1] - q[1]);
  pen.blob(withAlpha(look.pale, 0.3), Array.from({ length: 12 }, (_, i): Dot => {
    const angle = (i / 12) * TAU;
    const r = i % 2 ? 1.2 : 1.06;
    return [Math.cos(angle) * r, Math.sin(angle) * r * 0.76];
  }), 0);
  const { ctx } = pen;
  for (const [x, y, r, roll] of beads) {
    pen.disc(withAlpha(lerpColor(look.pale, look.water, 0.25), 0.78), x, y, r);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.lineWidth = Math.max(0.028, 0.8 / pen.pixel);
    ctx.strokeStyle = lerpColor(look.water, look.ink, 0.42);
    ctx.stroke();
    const dark = lerpColor(look.ink, look.water, 0.1);
    pen.disc(dark, x, y, r * 0.4);
    if (roll > 0.45) pen.line(dark, r * 0.3, [x, y], [x + r * 0.42, y + r * 0.3], [x + r * 0.2, y + r * 0.58]);
    pen.disc(look.pale, x - r * 0.48, y - r * 0.48, r * 0.2);
  }
}

/** `age` runs from 0, just hatched with feathery gills, over hind legs at 0.5 and four legs at 0.8, to 1. Head right, two units long. */
function drawTadpole(pen: Pen, look: Look, frog: Species, age: number, sway: number) {
  const color = lerpColor(lerpColor(frog.skin, look.ink, 0.55), frog.skin, clamp(age * 1.25));
  const fin = lerpColor(color, look.water, 0.45);
  const tail = mix(1.36, 0.62, clamp((age - 0.6) / 0.4));
  const wave = (t: number): Dot => [-0.2 - t * tail, Math.sin(t * 4.4 + sway * 3) * 0.17 * t];
  const upper: Dot[] = [];
  const lower: Dot[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const [x, y] = wave(t);
    const h = 0.3 * Math.sin(Math.PI * Math.min(1, t * 0.86 + 0.14)) ** 0.8;
    upper.push([x, y - h]);
    lower.push([x, y + h]);
  }
  pen.form(fin, (c) => through(c, [...upper, ...lower.reverse()], true));
  pen.line(color, 0.17, wave(0), wave(0.3), wave(0.6));
  pen.line(color, 0.08, wave(0.55), wave(0.8), wave(0.96));
  if (age < 0.2) {
    for (const side of [-1, 1]) for (const k of [0, 1, 2]) pen.line(lerpColor(look.red, look.pale, 0.2), 0.055, [0.16 - k * 0.1, side * 0.24], [0.08 - k * 0.14, side * 0.44], [-0.04 - k * 0.14, side * 0.52]);
  }
  if (age > 0.42) {
    const grown = clamp((age - 0.35) / 0.4, 0.5);
    for (const side of [-1, 1]) {
      pen.limb(color, 0.11, [-0.14, side * 0.18], [-0.26 - 0.1 * grown, side * (0.26 + 0.24 * grown)], [-0.5 - 0.12 * grown, side * (0.2 + 0.2 * grown)]);
      toes(pen, color, -0.52 - 0.12 * grown, side * (0.2 + 0.2 * grown), Math.PI - side * 0.4, 0.15, true);
    }
  }
  if (age > 0.7) {
    for (const side of [-1, 1]) {
      pen.limb(color, 0.09, [0.28, side * 0.2], [0.34, side * 0.46], [0.54, side * 0.5]);
      toes(pen, color, 0.54, side * 0.5, side * 0.3, 0.1);
    }
  }
  const body: Dot[] = age > 0.7 ? [[0.62, 0], [0.48, -0.21], [0.16, -0.27], [-0.2, -0.2], [-0.32, 0], [-0.2, 0.2], [0.16, 0.27], [0.48, 0.21]] : [[0.54, 0], [0.42, -0.24], [0.12, -0.33], [-0.2, -0.22], [-0.32, 0], [-0.2, 0.22], [0.12, 0.33], [0.42, 0.24]];
  pen.blob(color, body);
  if (age > 0.4) pen.clip((c) => through(c, body, true), () => drawCoat(pen, frog, -0.3, -0.3, 0.8, 0.6));
  pen.disc(lerpColor(color, look.pale, 0.3), 0.06, -0.14, 0.17, 0.06, -0.2);
  for (const side of [-1, 1]) {
    pen.disc(look.pale, 0.36, side * 0.17, 0.1);
    pen.disc(look.ink, 0.385, side * 0.17, 0.06);
  }
}

// ── Plants and neighbours ───────────────────────────────────────────────────

/** Lily pad seen at a slant, one unit from the middle to the rim */
function drawPad(pen: Pen, look: Look, color: string, flower?: string) {
  pen.at(0, 0, 1, (p) => {
    p.ctx.scale(1, 0.34);
    p.disc(withAlpha(look.ink, 0.18), 0.04, 0.24, 1.02);
    const shape = (c: Ctx) => {
      c.moveTo(0.1, 0);
      c.arc(0, 0, 1, -0.32, TAU - 0.62);
      c.closePath();
    };
    p.form(lerpColor(color, look.ink, 0.3), (c) => {
      c.save();
      c.translate(0, 0.13);
      shape(c);
      c.restore();
    });
    p.form(color, shape);
    for (let k = 0; k < 8; k++) {
      const angle = 0.1 + (k / 8) * (TAU - 0.9);
      p.line(lerpColor(color, look.ink, 0.26), 0.03, [0.05, 0], [Math.cos(angle) * 0.84, Math.sin(angle) * 0.84]);
    }
  });
  if (!flower) return;
  const lit = lerpColor(flower, look.pale, 0.42);
  pen.at(-0.5, -0.04, 0.62, (p) => {
    for (const [angle, long, tone] of [[-2.75, 0.6, flower], [-0.4, 0.6, flower], [-2.35, 0.66, lit], [-0.8, 0.66, lit], [-1.95, 0.7, flower], [-1.2, 0.7, flower], [-1.57, 0.68, lit]] as const) {
      const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
      p.blob(tone, [[0, 0.04], [dx * long * 0.5 - dy * 0.14, dy * long * 0.5 + dx * 0.14], [dx * long, dy * long], [dx * long * 0.5 + dy * 0.14, dy * long * 0.5 - dx * 0.14]], 0.035);
    }
    p.ball(look.gold, 0, -0.02, 0.14, 0.09, 0, 0.03);
  });
}

function drawReed(pen: Pen, look: Look, color: string, foot: Dot, tip: Dot, kind: number) {
  const bend = (tip[0] - foot[0]) * 0.25;
  const middle: Dot = [mix(foot[0], tip[0], 0.5) - bend * 0.5, mix(foot[1], tip[1], 0.5)];
  pen.limb(color, 0.011, foot, middle, tip);
  for (const [t, side, long] of [[0.24, 1, 0.24], [0.4, -1, 0.28], [0.56, 1, 0.2]]) {
    const [x, y] = [mix(foot[0], tip[0], t), mix(foot[1], tip[1], t)];
    pen.blob(lerpColor(color, side > 0 ? look.pale : look.ink, 0.16), [[x - 0.006, y], [x + side * long * 0.16, y - long * 0.6], [x + side * long * 0.46, y - long * 1.05], [x + side * long * 0.24, y - long * 0.5], [x + 0.006, y + 0.01]]);
  }
  if (kind < 0.62) {
    const brown = lerpColor(lerpColor(look.red, look.gold, 0.5), look.ink, 0.42);
    pen.line(color, 0.006, tip, [tip[0], tip[1] - 0.075]);
    pen.box(brown, tip[0] - 0.014, tip[1] - 0.055, 0.028, 0.095, 0.014);
    pen.line(lerpColor(brown, look.pale, 0.35), 0.004, [tip[0] - 0.006, tip[1] - 0.042], [tip[0] - 0.006, tip[1] + 0.022]);
  } else {
    const petal = pick(look.brights, kind * 3 - 1.86);
    for (const [dx, dy, turn] of [[-0.024, 0.004, 0.5], [0.024, 0.004, -0.5], [0, -0.026, 0]]) pen.ball(petal, tip[0] + dx, tip[1] + dy, 0.016, 0.03, turn, 0.003);
    pen.disc(look.gold, tip[0], tip[1], 0.01);
  }
}

/** Feathery weed that waves from the bottom of the pond */
function drawWeed(pen: Pen, color: string, tall: number, sway: number, leafy: boolean) {
  const at = (t: number): Dot => [Math.sin(t * 3 + sway * TAU) * 0.035 * t * 2, -tall * t];
  pen.line(color, 0.009, at(0), at(0.33), at(0.66), at(1));
  const steps = Math.round(tall / 0.03);
  for (let i = 1; i <= steps; i++) {
    const [x, y] = at(i / steps);
    const long = 0.055 * (1 - (i / steps) * 0.6);
    for (const side of [-1, 1]) {
      if (leafy) pen.ball(color, x + side * long * 0.5, y - long * 0.24, long * 0.52, long * 0.2, side * -0.5, 0);
      else pen.line(color, 0.0055, [x, y], [x + side * long * 0.6, y - long * 0.3], [x + side * long, y - long * 0.8]);
    }
  }
}

function drawDragonfly(pen: Pen, look: Look, color: string) {
  const wing = withAlpha(look.pale, 0.8);
  const { ctx } = pen;
  for (const [turn, long] of [[-2.5, 0.8], [-0.62, 0.8], [2.72, 0.66], [0.42, 0.66]]) {
    ctx.beginPath();
    ctx.ellipse(Math.cos(turn) * long * 0.5, Math.sin(turn) * long * 0.5 - 0.1, long * 0.52, 0.12, turn, 0, TAU);
    ctx.fillStyle = wing;
    ctx.fill();
    ctx.lineWidth = Math.max(0.03, 0.8 / pen.pixel);
    ctx.strokeStyle = lerpColor(color, look.ink, 0.5);
    ctx.stroke();
  }
  pen.limb(color, 0.1, [0, -0.1], [0.06, 0.4], [0.02, 0.9]);
  pen.ball(color, 0, -0.14, 0.13, 0.17);
  for (const side of [-1, 1]) pen.disc(lerpColor(color, look.pale, 0.4), side * 0.09, -0.32, 0.09);
}

function drawSnail(pen: Pen, look: Look, shell: string) {
  const foot = lerpColor(shell, look.pale, 0.6);
  pen.blob(foot, [[-0.6, 0], [-0.2, -0.14], [0.5, -0.16], [0.66, -0.42], [0.84, -0.36], [0.8, -0.04], [0.4, 0.02]]);
  for (const x of [0.68, 0.82]) pen.line(foot, 0.05, [x, -0.38], [x + 0.06, -0.62]);
  pen.ball(shell, 0.02, -0.4, 0.42);
  pen.ctx.beginPath();
  for (let i = 0; i <= 30; i++) {
    const angle = i * 0.42;
    pen.ctx.lineTo(0.02 + Math.cos(angle) * 0.36 * (1 - i / 32), -0.4 + Math.sin(angle) * 0.36 * (1 - i / 32));
  }
  pen.ctx.lineWidth = 0.055;
  pen.ctx.strokeStyle = lerpColor(shell, look.ink, 0.5);
  pen.ctx.stroke();
}

/** Bubbles in the shape of an arrow head that points along `way` */
function drawBubbleArrow(pen: Pen, look: Look, x: number, y: number, way: number, size: number) {
  const { ctx } = pen;
  const spots: Dot[] = [[0.9, 0], [0.32, -0.4], [0.32, 0.4], [-0.26, -0.8], [-0.26, 0.8], [0.22, 0], [-0.44, 0], [-1.04, 0]];
  const [cos, sin] = [Math.cos(way), Math.sin(way)];
  spots.forEach(([u, v], i) => {
    const r = size * (i === 0 ? 0.3 : i < 5 ? 0.25 : 0.2);
    const [px, py] = [x + (u * cos - v * sin) * size, y + (u * sin + v * cos) * size];
    pen.disc(lerpColor(look.water, look.pale, 0.74), px, py, r);
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.lineWidth = Math.max(size * 0.07, 0.8 / pen.pixel);
    ctx.strokeStyle = look.pale;
    ctx.stroke();
    pen.disc(look.pale, px - r * 0.3, py - r * 0.35, r * 0.3);
  });
}

// scheme-mode: semantic — sky from the background, water, plants and soil by hue, one frog species per strong colour
export const frogPondLifecycle: PatternGenerator = {
  name: 'frog-pond-lifecycle',
  displayName: 'Frog Pond Lifecycle',
  description:
    'The life of a frog as a round trip through one pond: spawn like glass beads, tadpoles, legs that grow, small frogs that climb out and seven species on lilies and reeds, linked by currents and arrows of bubbles. Metamorphosis, nature diagram.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pondSize = getParam(options, paramDefs, 'pondSize');
    const stages = getParam(options, paramDefs, 'stages');
    const plants = getParam(options, paramDefs, 'plants');
    // Ponds shrink more slowly than the slider grows, so the young ones stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.72;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.9, 0.6, 0.74] : [0.14, 0.5, 0.32]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const paint = paintBox(brights, bg);
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.4), paint(212, 0.8)];
    const water = lerpColor(bg, blue, single ? (night ? 0.16 : 0.3) : night ? 0.32 : 0.46);
    const earth = lerpColor(lerpColor(lerpColor(red, gold, 0.55), ink, 0.42), bg, single ? 0.3 : 0.12);
    const [firstSpecies, mirrorRoll] = rolls(place(0), 2);
    const species = Array.from({ length: 7 }, (_, i): Species => {
      const base = brights[i % brights.length];
      const skin = contrastRatio(base, water) < 1.5 ? lerpColor(base, contrastRatio(pale, water) > contrastRatio(ink, water) ? pale : ink, 0.42) : base;
      const other = brights[(i + 2 + Math.floor(i / brights.length)) % brights.length];
      return {
        skin,
        mark: contrastingColor(skin, [i % 2 ? ink : other, lerpColor(skin, ink, 0.6), pale], 1.7),
        belly: lerpColor(skin, pale, 0.68),
        iris: contrastingColor(skin, [i % 3 ? gold : red, pale, gold], 1.4),
        coat: i,
      };
    });
    const look: Look = { ink, pale, gold, red, green, water, shine: lerpColor(water, pale, night ? 0.22 : 0.4), species, brights };
    const leaf = lerpColor(green, night ? ink : bg, 0.12);

    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, ink, unit, 0.0042);
    // A pond is one short side high, and its width is chosen so that whole ponds fit across the plain picture.
    const aspect = Math.max(1, width / height);
    const across = Math.max(1, Math.round(aspect / 1.75));
    const cellX = aspect / across;
    const shiftX = across % 2 ? 0 : 0.5;
    const rows = Math.ceil(halfY - 0.5);
    const cols = Math.ceil(halfX / cellX) + 1;
    const small = unit < 260;

    const sky = lerpColor(bg, gold, night ? 0.07 : 0.14);
    const meadow = lerpColor(lerpColor(bg, green, night ? 0.4 : 0.56), ink, 0.04);
    ctx.fillStyle = sky;
    ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);

    for (let row = -rows; row <= rows; row++) {
      const base = row - 0.17;
      const [hill, bump] = rolls(place(1, row), 2);
      // Sky, a far wood and the meadow, then the soil under it
      ctx.fillStyle = sky;
      ctx.fillRect(-halfX, row - 0.5, halfX * 2, 1);
      const wood = lerpColor(sky, green, night ? 0.24 : 0.34);
      ctx.fillStyle = wood;
      ctx.beginPath();
      ctx.moveTo(-halfX, base);
      for (let x = -halfX; x < halfX + 0.05; x += 0.02) ctx.lineTo(x, base - 0.13 - 0.05 * Math.sin(x * 2.3 + hill * TAU) - 0.018 * Math.abs(Math.sin(x * 19 + bump * 9)));
      ctx.lineTo(halfX, base);
      ctx.fill();
      ctx.fillStyle = meadow;
      ctx.beginPath();
      ctx.moveTo(-halfX, base + 0.1);
      for (let x = -halfX; x < halfX + 0.05; x += 0.03) ctx.lineTo(x, base - 0.055 - 0.02 * Math.sin(x * 3.1 + bump * TAU));
      ctx.lineTo(halfX, base + 0.1);
      ctx.fill();
      for (const [from, tone] of [[0.02, 0], [0.2, 0.12], [0.44, 0.24]]) {
        ctx.fillStyle = lerpColor(earth, ink, tone);
        ctx.beginPath();
        ctx.moveTo(-halfX, row + 0.5);
        for (let x = -halfX; x < halfX + 0.05; x += 0.03) ctx.lineTo(x, base + from + 0.012 * Math.sin(x * 5 + from * 20 + bump * 5));
        ctx.lineTo(halfX, row + 0.5);
        ctx.fill();
      }
      // Stones and worms in the soil
      const stone = 0.13;
      for (let i = Math.floor(-halfX / stone) - 1; i * stone < halfX; i++) {
        const [u, v, r, kind, turn] = rolls(place(2, row, i), 5);
        const [x, y] = [(i + u) * stone, base + 0.12 + v * 0.52];
        if (kind < 0.84) pen.ball(lerpColor(earth, kind < 0.45 ? pale : ink, 0.26), x, y, 0.01 + r * 0.02, 0.008 + r * 0.013, turn * 3, 0);
        else if (!small) pen.limb(lerpColor(red, pale, 0.4), 0.012, [x, y], [x + 0.025, y - 0.02], [x + 0.05, y + 0.012], [x + 0.08, y - 0.006]);
      }

      for (let col = -cols; col <= cols; col++) {
        const cx = (col + shiftX) * cellX;
        if (Math.abs(cx) > halfX + cellX * 0.6) continue;
        const at = place(3, row, col);
        const [kindRoll, tilt, kick, gate, flowerRoll, weedRoll, flyRoll, flyTone] = rolls(at, 8);
        const flip = (mirrorRoll < 0.5) === (mod(col + row, 2) === 0);
        const kind = mod(Math.floor(firstSpecies * 7) + col * 2 + row * 3 + Math.floor(kindRoll * 2), 7);
        const frog = (step: number) => species[mod(kind + step, 7)];
        const half = (cellX / 2) * 0.93 * pondSize;
        const depth = 0.6 * pondSize;

        pen.at(cx, base, 1, (p) => {
          // The basin
          const bowl = (c: Ctx, grow = 0) => {
            const w = half + grow;
            c.moveTo(-w, 0);
            c.bezierCurveTo(-w * 0.99, depth * 0.62, -w * 0.78, depth * 0.94 + grow, -w * 0.42, depth * 0.97 + grow);
            c.bezierCurveTo(-w * 0.12, depth + grow, w * 0.2, depth * 1.04 + grow, w * 0.46, depth * 0.96 + grow);
            c.bezierCurveTo(w * 0.82, depth * 0.9 + grow, w * 0.98, depth * 0.55, w, 0);
            c.closePath();
          };
          p.form(lerpColor(earth, ink, 0.34), (c) => bowl(c, 0.018), 0);
          p.form(water, bowl, 0);
          p.clip(bowl, () => {
            for (const [y, by] of [[0.17, 0.07], [0.33, 0.14], [0.47, 0.21]]) {
              ctx.fillStyle = lerpColor(water, ink, by * (night ? 1.2 : 1));
              ctx.beginPath();
              ctx.moveTo(-half, depth + 0.1);
              for (let x = -half; x < half + 0.04; x += 0.04) ctx.lineTo(x, y * pondSize + 0.012 * Math.sin(x * 7 + y * 30));
              ctx.lineTo(half, depth + 0.1);
              ctx.fill();
            }
            // Sunbeams
            for (const [x, w] of [[-0.55, 0.13], [-0.12, 0.2], [0.42, 0.15]]) {
              ctx.fillStyle = withAlpha(look.shine, 0.2);
              ctx.beginPath();
              ctx.moveTo(x * half, 0);
              ctx.lineTo((x + w) * half, 0);
              ctx.lineTo((x + w) * half - 0.16, depth);
              ctx.lineTo(x * half - 0.26, depth);
              ctx.fill();
            }
          });
          const floorAt = (x: number) => {
            const t = Math.abs(x) / half;
            return depth * (t < 0.45 ? 0.98 : 0.98 - ((t - 0.45) / 0.55) ** 2.2 * 0.95);
          };

          // Far reeds stand on both banks, the weed grows from the ground.
          const stems = 9;
          for (let i = 0; i < stems; i++) {
            const [u, tall, tone, bend] = rolls(at, 4);
            if ((i + 0.5) / stems > plants) continue;
            const side = i % 2 ? 1 : -1;
            const x = side * half * (0.76 + ((i * 0.37 + u * 0.3) % 1) * 0.26);
            const color = lerpColor(leaf, i % 3 ? ink : pale, 0.12);
            drawReed(p, look, color, [x, Math.max(0.01, floorAt(x) - 0.03)], [x + (bend - 0.5) * 0.08, -0.13 - tall * 0.13], tone);
          }
          for (let i = 0; i < 12; i++) {
            const [u, tall, sway, tone] = rolls(at, 4);
            if ((i + 0.5) / 12 > plants) continue;
            const x = (((i * 0.382 + weedRoll) % 1) * 1.7 - 0.85 + (u - 0.5) * 0.08) * half;
            const y = floorAt(x);
            p.at(x, y + 0.01, 1, (q) => drawWeed(q, lerpColor(lerpColor(leaf, water, 0.32), tone < 0.5 ? ink : pale, 0.14), Math.min(y * 0.62, 0.1 + tall * 0.16), sway, tone < 0.6));
          }
          for (let i = 0; i < 9; i++) {
            const [u, r, tone] = rolls(at, 3);
            const x = (i / 8 - 0.5) * 1.6 * half + (u - 0.5) * 0.08;
            p.ball(lerpColor(lerpColor(earth, water, 0.25), tone < 0.5 ? pale : ink, 0.2), x, floorAt(x) + 0.006, 0.026 + r * 0.03, 0.016 + r * 0.02, 0, 0.003);
          }

          p.at(0, 0, 1, (q) => {
            // The round trip: along the water from the spawn under the surface to the bank
            const wet = stages - 2;
            const mid = depth * 0.47;
            const [rx, ry] = [half * 0.74, depth * 0.33];
            const ring = (t: number): Dot => {
              const angle = mix(3.5, -0.5, t);
              return [Math.cos(angle) * rx, mid + Math.sin(angle) * ry];
            };
            for (const [w, by] of [[0.075, 0.16], [0.045, 0.2]]) {
              ctx.beginPath();
              for (let i = 0; i <= 60; i++) ctx.lineTo(...ring(i / 60));
              ctx.lineCap = 'round';
              ctx.lineWidth = w;
              ctx.strokeStyle = withAlpha(look.shine, by * 2);
              ctx.stroke();
            }
            for (const shift of [-0.022, 0.024]) {
              ctx.beginPath();
              for (let i = 0; i <= 60; i++) {
                const [x, y] = ring(i / 60);
                const grow = 1 + shift * 2 + 0.018 * Math.sin(i * 0.6 + shift * 90);
                ctx.lineTo(x * grow, mid + (y - mid) * grow);
              }
              ctx.lineWidth = Math.max(0.0035, 0.8 / unit);
              ctx.strokeStyle = withAlpha(pale, 0.5);
              ctx.stroke();
            }
            for (let i = 0; i < wet - 1; i++) {
              const t = (i + 0.54) / (wet - 1);
              const [a, b] = [ring(t - 0.01), ring(t + 0.01)];
              drawBubbleArrow(q, look, ...ring(t), Math.atan2(b[1] - a[1], b[0] - a[0]), 0.034);
            }
            const [ex, ey] = ring(1);
            for (const [dx, dy, r] of [[0.03, -0.04, 0.012], [0.05, -0.075, 0.009], [0.035, -0.1, 0.007]]) q.disc(lerpColor(water, pale, 0.7), ex + dx, ey + dy, r);

            // The grown frog swims through the middle.
            const lean = (tilt - 0.5) * 0.5 - 0.12;
            q.at(0.015, mid, 0.205 * (cellX > 1.3 ? 1 : 0.8), (w) => drawSwimmer(w, look, frog(0), 0.35 + kick * 0.65), lean, false, 0.02);

            for (let i = 0; i < wet; i++) {
              const t = i / (wet - 1);
              const [x, y] = ring(t);
              const [a, b] = [ring(t - 0.02), ring(t + 0.02)];
              const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
              if (i === 0) {
                q.at(x, y, 0.094, (w) => drawSpawn(w, look, place(4, row, col)), 0.1, false, 0.03);
                continue;
              }
              // Hatched, then growing: a shoal first, then fewer and larger ones.
              const age = wet === 2 ? 0.3 : (i - 1) / (wet - 2) * 0.95;
              const shoal = age < 0.3 ? (small ? 4 : 6) : age < 0.55 ? 3 : age < 0.8 ? 2 : 1;
              const size = mix(0.034, 0.074, age ** 0.8) * (small ? 1.15 : 1);
              const own = place(5, row, col, i);
              for (let k = 0; k < shoal; k++) {
                const [u, sway, roll] = rolls(own, 3);
                const angle = k * 2.4 + 0.5;
                const far = shoal === 1 ? 0 : (0.034 + 0.02 * Math.sqrt(k)) * (1 + age * 0.9);
                q.at(x + Math.cos(angle) * far * 1.5, y + Math.sin(angle) * far * 0.95, size * (0.88 + u * 0.24), (w) => drawTadpole(w, look, frog(0), age, sway), way + (roll - 0.5) * 0.7, false, 0.035);
              }
            }
          }, 0, flip);

          // Surface: a bright skin of water with lilies on it
          p.form(look.shine, (c) => {
            c.moveTo(-half, 0);
            c.quadraticCurveTo(0, -0.064, half, 0);
            c.quadraticCurveTo(0, 0.036, -half, 0);
          }, 0);
          for (const [x, y, w] of [[-0.6, -0.014, 0.14], [-0.2, 0.004, 0.2], [0.3, -0.018, 0.18], [0.64, 0.002, 0.1]]) p.line(lerpColor(look.shine, pale, 0.6), 0.004, [x * half - w / 2, y], [x * half, y - 0.003], [x * half + w / 2, y]);
          p.line(lerpColor(water, pale, 0.8), 0.006, [-half, 0], [-half * 0.5, 0.014], [0, 0.018], [half * 0.5, 0.014], [half, 0]);
          // Grass hangs over both banks
          for (const side of [-1, 1]) {
            for (let k = 0; k < 9; k++) {
              const x = side * (half + 0.012 + k * 0.016);
              p.line(lerpColor(leaf, k % 2 ? ink : pale, 0.16), 0.0065, [x, 0.018], [x - side * 0.008, -0.026], [x - side * (0.03 - k * 0.004), -0.05 - (k % 3) * 0.016]);
            }
          }

          p.at(0, 0, 1, (q) => {
            const wide = cellX > 1.3;
            // Out of the water and up the bank
            q.ball(lerpColor(lerpColor(earth, pale, 0.3), bg, 0.12), half * 0.93, 0.02, 0.085, 0.042, 0, 0.0042);
            q.at(half * 0.92, -0.014, 0.088, (w) => drawSitting(w, look, frog(0)), -0.32, false, 0.035);
            // Grown up, on a lily, and back with one jump
            const seats: [number, number, number, number][] = wide ? [[0.36, -0.008, 0.115, 0], [-0.06, 0.004, 0.09, 3], [0.66, 0.008, 0.062, 5], [-0.7, 0.004, 0.075, 1]] : [[0.4, -0.004, 0.105, 0], [-0.3, 0.008, 0.09, 3]];
            seats.forEach(([x, y, size, who], i) => {
              const flower = i === 1 || (i === 3 && plants > 0.5) ? contrastingColor(leaf, [pick(withoutColor(brights, green), flowerRoll), pale], 1.5) : undefined;
              const stem: Dot[] = [[x * half, y], [x * half * 0.96 + 0.02, 0.2], [x * half * 0.9, floorAt(x * half) - 0.02]];
              q.ctx.globalAlpha = 0.5;
              q.line(lerpColor(leaf, water, 0.4), 0.006, ...stem);
              q.ctx.globalAlpha = 1;
              q.at(x * half, y, size, (w) => drawPad(w, look, lerpColor(leaf, i % 2 ? gold : pale, 0.18), flower), 0, false, 0.035);
              if (i === 2 && gate > plants + 0.2) return;
              if (i === 0) q.at(x * half, y - 0.004, 0.158, (w) => drawSitting(w, look, frog(0), true), 0, false, 0.026);
              else q.at(x * half + size * 0.32, y - 0.002, i === 1 ? 0.1 : 0.075, (w) => (i === 2 ? drawSitting : drawFront)(w, look, frog(who)), 0, false, 0.03);
            });
            const jump = (t: number): Dot => [mix(wide ? -0.12 : 0.1, wide ? -0.56 : -0.72, t) * half, -0.13 - Math.sin(t * Math.PI) * 0.1 + t * 0.09];
            for (let k = 0; k < 12; k++) {
              if (k > 4 && k < 9) continue;
              q.disc(lerpColor(meadow, pale, 0.75), ...jump(k / 11), 0.0052);
            }
            q.at(...jump(0.62), 0.105, (w) => drawLeaper(w, look, frog(2)), -0.12, true, 0.03);
            // A climber on its own reed
            const rx = -half * (wide ? 0.9 : 0.94);
            drawReed(q, look, lerpColor(leaf, pale, 0.1), [rx + 0.02, 0.05], [rx - 0.012, -0.29], 0.2);
            q.at(rx + 0.002, -0.13, 0.078, (w) => drawSwimmer(w, look, frog(4), 0.1, true), -Math.PI / 2 - 0.05, false, 0.035);
            q.at(half * 0.72, -0.2 + flyRoll * 0.05, 0.062, (w) => drawDragonfly(w, look, contrastingColor(sky, [pick(brights, flyTone), ink], 1.6)), 0.5, false, 0.04);
            const [sx, sy] = [-half * 0.3, floorAt(half * 0.3) - 0.002];
            q.at(sx, sy, 0.045, (w) => drawSnail(w, look, pick(brights, flowerRoll)), 0, false, 0.045);
          }, 0, flip);
        });
      }
    }
    ctx.restore();
  },
};
