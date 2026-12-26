import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chefSize', label: 'Chef Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dishes', label: 'Dishes', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'chalkColours', label: 'Chalk Colours', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];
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
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── Chalk ─────────

const WIDE = 1.9;
const HIGH = 1.98;
const LINE = 0.042;

type Trace = (ctx: Ctx) => void;
const through = (points: readonly Dot[], closed = true): Trace => (c) => traceSmooth(c, points, closed);
const cornered = (points: readonly Dot[], closed = true): Trace => (c) => {
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  if (closed) c.closePath();
};
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};

/** Draws with a broken line, as chalk does on a rough board */
class Chalk {
  constructor(
    readonly pen: Pen,
    readonly board: string,
    readonly white: string,
    readonly tones: readonly string[],
    readonly grey: string,
    /** Chalk for faces and hands, and for what is drawn on them */
    readonly skins: readonly string[],
  ) {}
  at(x: number, y: number, size: number, draw: (chalk: Chalk) => void, turn = 0, mirror = false) {
    this.pen.at(x, y, size, (p) => draw(new Chalk(p, this.board, this.white, this.tones, this.grey, this.skins)), turn, mirror);
  }
  line(trace: Trace, color = this.white, width = LINE) {
    const { ctx, pixel } = this.pen;
    const run = (tone: string, w: number, dash: number[], shift: number) => {
      ctx.setLineDash(dash);
      ctx.lineDashOffset = shift;
      ctx.lineCap = dash.length ? 'butt' : 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = tone;
      ctx.lineWidth = Math.max(w, 1.1 / pixel);
      ctx.beginPath();
      trace(ctx);
      ctx.stroke();
    };
    if (pixel < 48) run(color, width, [], 0);
    else {
      run(color, width, [0.31, 0.016, 0.13, 0.022, 0.52, 0.014, 0.07, 0.02], width * 7);
      // The hand was not quite steady: a second, dusty line beside the first
      ctx.save();
      ctx.translate(width * 0.3, width * 0.34);
      run(withAlpha(color, 0.5), width * 0.8, [0.2, 0.05, 0.42, 0.09, 0.09, 0.03], 0.1);
      ctx.restore();
    }
    ctx.setLineDash([]);
  }
  /** Hides what is behind it. A tint is rubbed in with strokes of the flat chalk. */
  shape(trace: Trace, tint?: string, width = LINE, edge = this.white, lean = 1) {
    const { pen } = this;
    const { ctx, pixel } = pen;
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = tint ? lerpColor(this.board, tint, 0.62) : this.board;
    ctx.fill();
    if (tint && pixel > 34) pen.clip(trace, () => {
      ctx.lineCap = 'butt';
      ctx.lineWidth = 0.042;
      ctx.strokeStyle = withAlpha(tint, 0.88);
      ctx.beginPath();
      for (let k = -30; k < 30; k++) {
        const x = k * 0.066;
        ctx.moveTo(x - lean * 0.9, -2);
        ctx.lineTo(x + lean * 0.6, 0.5);
      }
      ctx.stroke();
    });
    else if (tint) {
      ctx.fillStyle = withAlpha(tint, 0.75);
      ctx.fill();
    }
    this.line(trace, edge, width);
  }
  dot(x: number, y: number, r: number, color = this.white) {
    this.pen.disc(color, x, y, r);
  }
  tone(k: number) {
    return this.tones[wrap(k, this.tones.length)];
  }
}

// ── Cooks. They stand on y = 0. ─────────

type Mouth = 'smile' | 'talk' | 'fear' | 'proud';

interface Cook {
  hands: readonly [Dot, Dot];
  tint: number;
  /** 0 curled moustache, 1 plaits, 2 full beard, 3 pencil moustache, 4 bun, 5 none */
  hair: number;
  /** 0 a tall hat, 1 a wide one, 2 leaning */
  hat: number;
  mouth?: Mouth;
  /** Half the width of the belly */
  belly?: number;
  feet?: readonly [Dot, Dot] | null;
  look?: number;
  lean?: number;
  /** Only so much of it is drawn yet: no colour */
  bare?: boolean;
}

function face(chalk: Chalk, x: number, y: number, r: number, mouth: Mouth, look = 0, cheeks = true, mark = chalk.board) {
  const wide = mouth === 'fear' ? 1.5 : 1;
  for (const s of [-1, 1]) {
    if (mouth === 'proud') chalk.line((c) => c.arc(x + s * r * 0.4 + look * r * 0.2, y, r * 0.17, Math.PI + 0.2, TAU - 0.2), mark, 0.03);
    else chalk.dot(x + s * r * 0.38 + look * r * 0.24, y - r * 0.06, r * 0.15 * wide, mark);
    if (cheeks) chalk.dot(x + s * r * 0.62 + look * r * 0.12, y + r * 0.34, r * 0.17, withAlpha(chalk.tone(0), 0.7));
  }
  const [mx, my] = [x + look * r * 0.24, y + r * 0.42];
  if (mouth === 'talk') chalk.shape(oval(mx, my + r * 0.12, r * 0.24, r * 0.2), mark, 0.02, mark);
  else if (mouth === 'fear') chalk.line(through([[mx - r * 0.3, my + r * 0.14], [mx - r * 0.1, my], [mx + r * 0.08, my + r * 0.14], [mx + r * 0.3, my]], false), mark, 0.03);
  else chalk.line((c) => c.arc(mx, my - r * 0.12, r * 0.3, 0.25, Math.PI - 0.25), mark, 0.032);
}

function hatOf(chalk: Chalk, kind: number, x: number, y: number, bare = false) {
  const puffs: Dot[] = kind === 1
    ? [[-0.2, -0.1], [-0.36, -0.22], [-0.3, -0.4], [-0.1, -0.42], [0.08, -0.46], [0.28, -0.4], [0.36, -0.22], [0.2, -0.1]]
    : kind === 2 ? [[-0.18, -0.1], [-0.22, -0.3], [-0.12, -0.5], [0.1, -0.56], [0.36, -0.5], [0.42, -0.32], [0.24, -0.26], [0.18, -0.1]]
      : [[-0.18, -0.1], [-0.27, -0.34], [-0.28, -0.52], [-0.1, -0.58], [0.04, -0.62], [0.24, -0.56], [0.28, -0.36], [0.18, -0.1]];
  chalk.at(x, y, 1, (k) => {
    k.shape(through(puffs), bare ? undefined : k.white, LINE, k.white, -1);
    for (const dx of [-0.08, 0.08]) k.line(through([[dx, -0.14], [dx * 1.3, -0.24], [dx * 1.2, -0.34]], false), bare ? k.white : k.board, 0.026);
    k.shape(cornered([[-0.2, -0.13], [0.2, -0.13], [0.19, 0.02], [-0.19, 0.02]]), bare ? undefined : k.white, 0.034);
  });
}

function drawCook(chalk: Chalk, cook: Cook) {
  const { hands, hair, hat, mouth = 'smile', belly = 0.28, look = 0, lean = 0, bare = false } = cook;
  const feet = cook.feet === undefined ? [[-0.14, 0], [0.14, 0]] as const : cook.feet;
  const tint = bare ? undefined : chalk.tone(cook.tint);
  const dark = bare ? undefined : chalk.tone(cook.tint + 1);
  if (feet) for (const [i, [x, y]] of feet.entries()) {
    const s = i ? 1 : -1;
    chalk.line(cornered([[s * 0.1, -0.2], [x, y - 0.03]], false), dark ?? chalk.white, 0.1);
    chalk.shape(oval(x + (look ? Math.sign(look) : s) * 0.055, y - 0.03, 0.105, 0.05), chalk.white, 0.026);
  }
  const skin = chalk.skins[wrap(cook.tint + hair, chalk.skins.length)];
  const top = -0.76;
  const coat = through([[lean - 0.12, top], [-0.2, -0.62], [-belly, -0.38], [-belly * 0.9, -0.17], [0, -0.12], [belly * 0.9, -0.17], [belly, -0.38], [0.2, -0.62], [lean + 0.12, top]]);
  chalk.shape(coat, tint);
  // Apron with a pocket, two rows of buttons
  if (!bare) chalk.pen.clip(coat, () => chalk.shape(cornered([[-belly * 0.72, -0.42], [belly * 0.72, -0.42], [belly * 0.8, 0], [-belly * 0.8, 0]]), chalk.white, 0.03, chalk.white, -1));
  for (const [x, y] of [[-0.06, -0.66], [0.06, -0.66], [-0.06, -0.54], [0.06, -0.54]]) chalk.dot(x + lean * 0.6, y, 0.024);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.18 + lean * 0.7, -0.64];
    const joint = bent(from, hands[i], 0.24, 0.22, s);
    chalk.line(cornered([from, joint, hands[i]], false), chalk.board, 0.19);
    chalk.line(cornered([from, joint, hands[i]], false), tint ?? chalk.white, tint ? 0.115 : 0.05);
    chalk.pen.disc(skin, hands[i][0], hands[i][1], 0.062);
    chalk.line(oval(hands[i][0], hands[i][1], 0.062), chalk.white, 0.026);
  }
  const [hx, hy] = [lean * 1.5, -0.93];
  if (hair === 1) for (const s of [-1, 1]) chalk.shape(through([[hx + s * 0.16, hy], [hx + s * 0.3, hy + 0.1], [hx + s * 0.28, hy + 0.3], [hx + s * 0.2, hy + 0.12]]), dark, 0.03);
  if (hair === 4) for (const s of [-1, 1]) chalk.shape(oval(hx + s * 0.22, hy - 0.02, 0.085), dark, 0.03);
  chalk.pen.disc(skin, hx, hy, 0.21, 0.2);
  chalk.line(oval(hx, hy, 0.21, 0.2));
  if (hair === 2) chalk.shape(through([[hx - 0.2, hy + 0.02], [hx - 0.1, hy + 0.07], [hx, hy + 0.05], [hx + 0.1, hy + 0.07], [hx + 0.2, hy + 0.02], [hx + 0.15, hy + 0.25], [hx, hy + 0.35], [hx - 0.15, hy + 0.25]]), dark, 0.032);
  face(chalk, hx, hy, 0.2, mouth, look, hair !== 2);
  if (hair === 0 || hair === 3) for (const s of [-1, 1]) chalk.line(through(hair ? [[hx + look * 0.05, hy + 0.05], [hx + s * 0.1, hy + 0.05], [hx + s * 0.19, hy + 0.01]] : [[hx + look * 0.05, hy + 0.05], [hx + s * 0.1, hy + 0.1], [hx + s * 0.2, hy + 0.07], [hx + s * 0.25, hy - 0.01], [hx + s * 0.19, hy - 0.02]], false), chalk.board, hair ? 0.05 : 0.075);
  if (hair === 0 && dark) for (const s of [-1, 1]) chalk.line(through([[hx + look * 0.05, hy + 0.05], [hx + s * 0.1, hy + 0.1], [hx + s * 0.2, hy + 0.07], [hx + s * 0.25, hy - 0.01], [hx + s * 0.19, hy - 0.02]], false), dark, 0.036);
  chalk.shape(oval(hx + look * 0.06, hy + 0.02, 0.042, 0.036), chalk.tone(0), 0.02, chalk.board);
  hatOf(chalk, hat, hx, hy - 0.14, bare);
}

/** Steam in curls */
const steam = (chalk: Chalk, x: number, y: number, size = 1, mirror = false) => {
  const s = mirror ? -size : size;
  chalk.line(through([[0, 0], [0.09, -0.1], [-0.05, -0.22], [0.05, -0.36], [0.19, -0.36], [0.19, -0.24], [0.1, -0.25]].map(([a, b]): Dot => [x + a * s, y + b * size]), false), chalk.white, 0.036);
};

/** Where the sponge has been */
function wiped(chalk: Chalk, points: readonly Dot[]) {
  chalk.pen.blob(chalk.grey, points, 0);
  chalk.pen.clip(through(points), () => {
    for (let k = 0; k < 9; k++) chalk.pen.line(withAlpha(chalk.white, 0.13), 0.05, [-1.4, -1.6 + k * 0.2], [0, -1.72 + k * 0.2], [1.4, -1.58 + k * 0.2]);
  });
}

function sponge(chalk: Chalk, x: number, y: number, size: number, turn: number) {
  chalk.at(x, y, size, (k) => {
    const yellow = k.tone(1);
    const body = through([[-0.5, -0.3], [0, -0.34], [0.5, -0.3], [0.54, 0], [0.5, 0.3], [0, 0.33], [-0.5, 0.3], [-0.54, 0]]);
    k.pen.form(lerpColor(yellow, k.white, 0.1), body, 0);
    k.pen.clip(body, () => k.pen.flat(lerpColor(yellow, k.board, 0.32), -0.6, 0.14, 1.2, 0.3));
    k.line(body, k.white, 0.05);
    for (const [a, b, r] of [[-0.4, -0.16, 0.045], [0.4, -0.18, 0.04], [0.05, -0.24, 0.035], [-0.42, 0.06, 0.03], [0.43, 0.04, 0.045], [-0.12, 0.2, 0.05], [0.24, 0.24, 0.035], [-0.34, 0.24, 0.035]]) k.dot(a, b, r, lerpColor(yellow, k.board, 0.55));
    for (const s of [-1, 1]) {
      k.dot(s * 0.17, -0.04, 0.05, k.board);
      k.pen.line(k.board, 0.045, [s * 0.28, -0.19], [s * 0.08, -0.12]);
    }
    k.pen.curve(k.board, 0.045, [[-0.12, 0.12], [0, 0.06], [0.12, 0.12]]);
  }, turn);
}

/** A piece of chalk with arms and legs */
function stick(chalk: Chalk, x: number, y: number, tint: number, hand: Dot, mirror = false) {
  chalk.at(x, y, 1, (k) => {
    for (const s of [-1, 1]) k.line(cornered([[s * 0.07, -0.16], [s * 0.1, 0], [s * 0.17, 0]], false));
    k.line(cornered([[0.1, -0.44], hand], false));
    k.line(cornered([[-0.1, -0.44], [-0.24, -0.3], [-0.12, -0.24]], false));
    const body: Trace = (c) => c.roundRect(-0.13, -0.8, 0.26, 0.66, [0.03, 0.07, 0.03, 0.03]);
    k.pen.form(k.tone(tint), body, 0);
    k.line(body);
    for (const s of [-1, 1]) k.dot(s * 0.05 + 0.02, -0.58, 0.026, k.board);
    k.pen.arc(k.board, 0.028, 0.02, -0.52, 0.06, 0.3, Math.PI - 0.3);
  }, 0, mirror);
}
const plate = (chalk: Chalk, x: number, y: number, r: number) => {
  chalk.shape(oval(x, y, r, r * 0.26), chalk.white);
  chalk.line(oval(x, y - 0.01, r * 0.68, r * 0.15), chalk.board, 0.026);
};

type Act = (chalk: Chalk, tint: number, hat: number) => void;
const COOKS: readonly Act[] = [
  (k, tint, hat) => { // Stirs a soup that is only drawn
    drawCook(k, { hands: [[-0.52, -0.86], [0.2, -0.86]], tint, hair: 0, hat, lean: -0.05, look: 0.8, mouth: 'smile' });
    k.line(cornered([[0.14, -0.98], [0.42, -0.42]], false), k.tone(tint + 2), 0.07);
    const pot: Trace = (c) => {
      c.moveTo(0.14, -0.5);
      c.bezierCurveTo(0.12, 0.08, 0.86, 0.08, 0.84, -0.5);
    };
    k.shape(pot, undefined, 0.06, k.tone(1));
    k.shape(oval(0.49, -0.5, 0.35, 0.085), k.tone(3));
    for (const s of [-1, 1]) k.line((c) => c.arc(0.49 + s * 0.39, -0.36, 0.07, s < 0 ? 1.57 : -1.57, s < 0 ? 4.71 : 1.57), k.tone(1), 0.045);
    face(k, 0.49, -0.24, 0.17, 'proud', 0, true, k.white);
    for (const [x, m] of [[0.36, false], [0.68, true]] as const) steam(k, x, -0.62, 1, m);
  },
  (k, tint, hat) => { // Wiped away to the waist, goes on talking
    wiped(k, [[-0.8, -0.4], [-0.3, -0.5], [0.3, -0.46], [0.8, -0.52], [0.9, -0.16], [0.6, 0.1], [0, 0.04], [-0.6, 0.12], [-0.9, -0.1]]);
    drawCook(k, { hands: [[-0.52, -0.76], [0.42, -0.98]], tint, hair: 3, hat, mouth: 'talk', look: 0.6, feet: null });
    wiped(k, [[-0.42, -0.4], [-0.16, -0.46], [0.1, -0.4], [0.42, -0.46], [0.46, -0.1], [0, -0.02], [-0.46, -0.08]]);
    for (const [x, y] of [[-0.2, -0.3], [0.02, -0.24], [0.2, -0.33]]) k.line(cornered([[x, y], [x + 0.02, y + 0.12]], false), lerpColor(k.grey, k.white, 0.35), 0.03);
    k.shape(through([[0.42, -1.2], [0.3, -1.36], [0.42, -1.58], [0.7, -1.62], [0.94, -1.5], [0.92, -1.28], [0.7, -1.18], [0.52, -1.18], [0.32, -1.06]]), undefined, 0.036);
    k.line(through([[0.46, -1.42], [0.54, -1.48], [0.6, -1.4], [0.68, -1.48], [0.76, -1.4], [0.82, -1.46]], false), k.tone(tint), 0.036);
    k.line(through([[0.5, -1.3], [0.58, -1.34], [0.66, -1.28], [0.74, -1.33]], false), k.tone(tint), 0.036);
  },
  (k, tint, hat) => { // The end of the world
    wiped(k, [[-1.0, -1.3], [-0.5, -1.36], [0, -1.2], [0.16, -0.9], [0, -0.6], [-0.5, -0.5], [-1.0, -0.62], [-0.9, -0.95]]);
    sponge(k, -0.24, -1.0, 0.98, 0.2);
    k.at(0.64, -0.02, 0.62, (p) => drawCook(p, { hands: [[-0.42, -1.2], [0.42, -1.22]], tint, hair: 5, hat, mouth: 'fear', look: 0.8, feet: [[-0.32, -0.12], [0.26, 0]], lean: 0.06 }));
    k.at(-0.02, 0.02, 0.5, (p) => drawCook(p, { hands: [[-0.42, -1.2], [0.42, -1.2]], tint: tint + 1, hair: 1, hat: hat + 1, mouth: 'fear', feet: [[-0.3, 0], [0.26, -0.14]], lean: 0.06 }));
    k.at(-0.56, 0.04, 0.4, (p) => drawCook(p, { hands: [[-0.44, -1.1], [0.44, -1.2]], tint: tint + 2, hair: 2, hat: hat + 2, mouth: 'fear', feet: [[-0.3, -0.1], [0.26, 0]], lean: 0.06 }));
  },
  (k, tint, hat) => { // Is just being drawn, and offers advice
    drawCook(k, { hands: [[-0.44, -0.5], [0.4, -0.92]], tint, hair: 4, hat, mouth: 'smile', look: 0.8, bare: true });
    stick(k, 0.68, 0, tint, [-0.2, -0.86]);
    k.line(through([[0.36, -1.12], [0.46, -1.2], [0.4, -1.3], [0.52, -1.34]], false), k.tone(tint), 0.045);
  },
  (k, tint, hat) => { // The pizza flies
    drawCook(k, { hands: [[-0.36, -1.16], [0.36, -1.16]], tint, hair: 2, hat: 1, mouth: 'proud', belly: 0.34 });
    k.at(0.04, -1.55, 1, (p) => {
      p.shape(through([[-0.52, 0.02], [-0.3, -0.12], [0.1, -0.13], [0.5, -0.04], [0.54, 0.05], [0.2, 0.12], [-0.2, 0.14]]), p.tone(1));
      for (const [x, y] of [[-0.26, 0], [0.02, -0.04], [0.26, 0.02], [-0.04, 0.07]]) p.dot(x, y, 0.045, p.tone(0));
    }, hat % 2 ? 0.14 : -0.12);
    for (const s of [-1, 1]) k.line(through([[s * 0.62, -1.36], [s * 0.72, -1.24], [s * 0.66, -1.12]], false), k.tone(tint + 2), 0.036);
  },
  (k, tint, hat) => { // Serves under a cover, and the cover smiles
    drawCook(k, { hands: [[-0.14, -0.4], [0.4, -0.74]], tint, hair: 0, hat, mouth: 'proud', lean: -0.04 });
    plate(k, 0.5, -0.78, 0.38);
    k.shape((c) => {
      c.moveTo(0.2, -0.82);
      c.bezierCurveTo(0.2, -1.3, 0.8, -1.3, 0.8, -0.82);
      c.closePath();
    }, k.tone(2));
    k.shape(oval(0.5, -1.21, 0.045), k.white, 0.026);
    face(k, 0.5, -0.99, 0.16, 'smile', 0, false);
    k.line(cornered([[-0.3, -0.4], [-0.32, -0.18], [-0.1, -0.2], [-0.12, -0.4]]), k.white, 0.036);
  },
  (k, tint, hat) => { // The carrot is quicker
    k.at(-0.34, 0, 0.94, (p) => drawCook(p, { hands: [[-0.5, -0.92], [0.42, -0.72]], tint, hair: 3, hat: 2, mouth: 'talk', look: 0.9, feet: [[-0.38, -0.14], [0.3, 0]], lean: 0.08 }));
    k.line(cornered([[0.02, -0.7], [0.2, -0.98]], false), k.white, 0.06);
    k.shape(oval(0.24, -1.04, 0.09, 0.12, 0.5), k.tone(tint + 1), 0.034);
    k.at(0.66, -0.02, 1, (p) => {
      for (const [x, y] of [[-0.17, -0.06], [0.18, 0]]) p.line(cornered([[x * 0.4, -0.2], [x, y], [x + 0.08, y]], false));
      p.shape(through([[-0.17, -0.62], [0, -0.67], [0.17, -0.62], [0.14, -0.34], [0.02, -0.1], [-0.04, -0.12], [-0.14, -0.36]]), p.tone(0));
      for (const x of [-0.12, 0, 0.12]) p.line(through([[x * 0.4, -0.66], [x, -0.8], [x * 1.7, -0.86 - (x ? 0 : 0.06)]], false), p.tone(3), 0.055);
      face(p, 0, -0.5, 0.14, hat % 2 ? 'smile' : 'fear', 0.5, false);
    }, 0.12);
  },
  (k, tint, hat) => { // Holds the board up for himself
    drawCook(k, { hands: [[-0.34, -0.42], [0.56, -0.6]], tint, hair: 1, hat, mouth: 'talk', look: 0.5 });
    k.shape(through([[0.36, -0.94], [0.52, -1.02], [0.68, -0.94], [0.72, -0.74], [0.52, -0.62], [0.32, -0.74]]), k.tone(tint + 2));
    k.line(cornered([[0.55, -0.6], [0.6, -0.36]], false), k.white, 0.06);
    face(k, 0.52, -0.84, 0.15, 'smile', 0, false);
    for (let i = 0; i < 3; i++) k.shape(oval(-0.52, -0.1 - i * 0.12, 0.21 - i * 0.03, 0.07), k.tone(tint + 1 + i), 0.034);
    steam(k, -0.54, -0.46, 0.9);
  },
];
const DISHES: readonly Act[] = [
  (k, tint) => { // A fish that knows its worth
    plate(k, 0, -0.22, 0.8);
    k.shape(through([[-0.56, -0.46], [-0.3, -0.72], [0.1, -0.7], [0.4, -0.44], [0.72, -0.72], [0.68, -0.44], [0.74, -0.2], [0.4, -0.38], [0.06, -0.2], [-0.34, -0.22]]), k.tone(tint + 2));
    k.line(through([[-0.2, -0.64], [-0.1, -0.46], [-0.2, -0.28]], false));
    face(k, -0.38, -0.47, 0.15, 'proud', 0, false);
    for (const x of [0.02, 0.18]) k.line(through([[x, -0.58], [x + 0.08, -0.46], [x, -0.34]], false), k.white, 0.034);
    for (const [x, m] of [[-0.24, false], [0.14, true]] as const) steam(k, x, -0.84, 1.05, m);
  },
  (k, tint) => { // The cake, with a cherry that stands watch
    plate(k, 0, -0.12, 0.72);
    k.shape(cornered([[-0.5, -0.56], [0.5, -0.56], [0.48, -0.14], [-0.48, -0.14]]), k.tone(tint));
    k.shape(cornered([[-0.32, -0.9], [0.32, -0.9], [0.32, -0.6], [-0.32, -0.6]]), k.tone(tint + 1), LINE, k.white, -1);
    const icing = (y: number, w: number) => k.shape((c) => {
      c.moveTo(-w, y - 0.08);
      for (let i = 0; i < 5; i++) c.arc(-w + (i + 0.5) * w * 0.4, y, w * 0.2, Math.PI, 0, true);
      c.lineTo(w, y - 0.08);
      c.closePath();
    }, k.white, 0.034);
    icing(-0.52, 0.52);
    icing(-0.88, 0.34);
    k.shape(oval(0, -1.08, 0.12), k.tone(0));
    k.line(through([[0.02, -1.18], [0.06, -1.32], [0.18, -1.38]], false), k.tone(3), 0.04);
    face(k, 0, -0.3, 0.18, 'smile');
  },
  (k, tint) => { // Teapot and cup, an old couple
    k.line((c) => c.arc(-0.66, -0.46, 0.18, 1.2, 5), k.white, 0.06);
    k.shape(through([[0.02, -0.42], [0.2, -0.52], [0.24, -0.76], [0.36, -0.74], [0.3, -0.42], [0.04, -0.2]]), k.tone(tint + 2));
    k.shape(through([[-0.5, -0.74], [-0.24, -0.78], [0.02, -0.74], [0.14, -0.4], [-0.02, -0.08], [-0.46, -0.08], [-0.62, -0.4]]), k.tone(tint + 2));
    k.shape(through([[-0.46, -0.76], [-0.24, -0.9], [-0.02, -0.76], [-0.24, -0.72]]), k.white, 0.034);
    k.shape(oval(-0.24, -0.94, 0.05), k.white, 0.026);
    face(k, -0.24, -0.44, 0.2, 'smile', 0.5);
    k.line((c) => c.arc(0.88, -0.24, 0.1, -1.6, 1.6), k.white, 0.05);
    k.shape((c) => {
      c.moveTo(0.44, -0.4);
      c.bezierCurveTo(0.46, 0.06, 0.86, 0.06, 0.88, -0.4);
      c.closePath();
    }, k.tone(tint));
    face(k, 0.66, -0.24, 0.13, 'proud', 0, false);
    steam(k, 0.62, -0.5, 1.1);
    steam(k, 0.36, -0.86, 0.9, true);
  },
  (k, tint) => { // Spaghetti that comb their hair
    k.shape((c) => {
      c.moveTo(-0.62, -0.46);
      c.bezierCurveTo(-0.56, 0.08, 0.56, 0.08, 0.62, -0.46);
      c.closePath();
    }, k.tone(tint + 3));
    k.shape(through([[-0.56, -0.46], [-0.52, -0.76], [-0.2, -0.94], [0.2, -0.92], [0.5, -0.76], [0.56, -0.46]]), k.tone(1));
    for (const [x, y, r] of [[-0.3, -0.66, 0.14], [0.06, -0.76, 0.15], [0.34, -0.62, 0.13], [-0.02, -0.56, 0.1]]) k.line((c) => {
      for (let i = 0; i < 18; i++) c.lineTo(...polar(r * (0.25 + i * 0.043), i * 0.62, x, y));
    }, k.white, 0.03);
    for (const [x, y] of [[-0.14, -0.9], [0.24, -0.88]]) k.shape(oval(x, y, 0.1), k.tone(0), 0.034);
    face(k, 0, -0.26, 0.18, 'smile');
    k.line(cornered([[0.4, -0.7], [0.62, -1.3]], false), k.white, 0.05);
    for (const x of [-0.07, 0, 0.07]) k.line(cornered([[0.62 + x, -1.3], [0.67 + x, -1.46]], false), k.white, 0.034);
  },
  (k, tint) => { // Three scoops, and the lowest one has to carry it all
    k.shape(cornered([[-0.27, -0.6], [0.27, -0.6], [0, 0]]), k.tone(1));
    for (const [a, b] of [[-0.14, 0.12], [0.02, 0.19]]) k.line(cornered([[a, -0.58], [b, -0.26]], false), k.white, 0.026);
    for (const [i, [x, y]] of ([[0, -0.72], [0.03, -1.02], [-0.01, -1.3]] as const).entries()) {
      const r = 0.29 - i * 0.045;
      k.shape(oval(x, y, r, r * 0.86), k.tone(tint + i * 2), LINE, k.white, i % 2 ? -1 : 1);
      face(k, x, y, r * 0.7, (['fear', 'smile', 'proud'] as const)[i], 0, i > 0);
    }
    for (const s of [-1, 1]) k.at(s * 0.62, -0.36, 1, (p) => {
      p.line(cornered([[0, 0.34], [0, -0.1]], false), p.white, 0.06);
      if (s < 0) for (const x of [-0.09, 0, 0.09]) p.line(cornered([[x, -0.1], [x, -0.36]], false), p.white, 0.036);
      if (s < 0) p.line(cornered([[-0.09, -0.1], [0.09, -0.1]], false));
      else p.shape(through([[-0.06, -0.06], [-0.05, -0.36], [0.08, -0.4], [0.07, -0.06]]), p.white, 0.034);
    });
  },
];

/** Between the cooks: curls, stars, dots, as under every good menu */
function flourish(k: Chalk, kind: number, tint: number) {
  const color = k.tone(tint);
  if (kind === 0) for (const s of [-1, 1]) k.line(through([[0, 0.04], [s * 0.16, -0.04], [s * 0.32, 0.04], [s * 0.44, -0.02], [s * 0.38, -0.1], [s * 0.32, -0.03]], false), color, 0.04);
  else if (kind === 1) for (const x of [-0.34, 0, 0.34]) k.shape(cornered(starDots(x, x ? 0 : -0.04, x ? 0.09 : 0.14)), color, 0.028);
  else if (kind === 2) for (let i = -3; i < 4; i++) k.dot(i * 0.14, 0, i ? 0.03 : 0.055, i % 2 ? k.white : color);
  else {
    k.line(through([[-0.46, 0], [-0.3, -0.06], [-0.14, 0.02], [0.02, -0.06], [0.18, 0.02], [0.34, -0.05], [0.46, 0]], false), color, 0.04);
    k.line(cornered([[-0.3, 0.09], [0.3, 0.07]], false), k.white, 0.03);
  }
}

// scheme-mode: semantic — a dark board, white chalk and soft tones of the palette
export const chalkMenuChefs: PatternGenerator = {
  name: 'chalk-menu-chefs',
  displayName: 'Chalk Menu Chefs',
  description:
    'The cooks on the menu board have come to life. One stirs a soup that is only drawn, one was wiped away to the waist and goes on talking, a piece of chalk is still at work on a third, and the sponge comes as the end of the world.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chefSize = getParam(options, paramDefs, 'chefSize');
    const dishes = getParam(options, paramDefs, 'dishes');
    const chalkColours = getParam(options, paramDefs, 'chalkColours');
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.186, 33) * chefSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const cookDeck = deckOf(rand, COOKS.length);
    const dishDeck = deckOf(rand, DISHES.length);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const board = lerpColor(tone(160, 0.17, 0.12), ink, 0.5);
    const white = lerpColor(pale, board, 0.03);
    const soft = [tone(355, 0.68, 0.6), tone(46, 0.82, 0.86), tone(200, 0.68, 0.7), tone(130, 0.66, 0.5)];

    const skins = [0, 3, 1].map((k) => lerpColor(look.skins[k % look.skins.length], white, 0.22));

    ctx.fillStyle = board;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.8 + 0.4];
    const cells: { x: number; y: number; row: number; col: number; own: number[] }[] = [];
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.3)) for (const col of repeats(offX, WIDE, hx, WIDE * 1.2)) {
      const [x, y] = [offX + (col + wrap(row, 2) / 2) * WIDE, offY + row * HIGH];
      if (see(x, y - 0.75, 1.5)) cells.push({ x, y, row, col, own: rolls(place(row, col), 9) });
    }
    // Yesterday's menu, never quite gone
    for (const { x, y, own } of cells) pen.at(x + (own[0] - 0.5) * 0.8, y - 0.8 + own[1] * 0.6, 1, (p) => {
      const [w, h] = [0.7 + own[2] * 0.4, 0.36 + own[3] * 0.2];
      p.blob(withAlpha(lerpColor(board, pale, 0.5), 0.17), [[-w, 0], [-w * 0.6, -h], [0, -h * 0.7], [w * 0.7, -h * 1.1], [w, -h * 0.1], [w * 0.6, h * 0.8], [-w * 0.1, h * 0.7], [-w * 0.7, h]], 0);
      p.blob(withAlpha(lerpColor(board, pale, 0.5), 0.13), [[-w * 0.6, 0.1], [-w * 0.2, -h * 0.5], [w * 0.5, -h * 0.4], [w * 0.7, h * 0.3], [0, h * 0.5]], 0);
    }, (own[4] - 0.5) * 0.6);
    const start = Math.floor(order * 40);
    for (const { x, y, row, col, own } of cells) {
      const tones = soft.map((color, i) => (own[5] < chalkColours || (i + col) % 4 < chalkColours * 3 ? color : lerpColor(white, board, 0.22 + (i % 2) * 0.16)));
      const chalk = new Chalk(pen, board, white, tones, lerpColor(board, pale, 0.3), skins);
      const dish = wrap(col + row * 2, 5) < 5 * dishes * (0.5 + own[6] * 0.5) - 0.3 && wrap(col + row, 2) === 0;
      const act = dish ? DISHES[dealt(dishDeck, col + row * 2 + start)] : COOKS[dealt(cookDeck, col * 3 + row * 2 + start)];
      const tint = Math.floor(own[7] * 4);
      chalk.at(x, y, 1, (k) => act(k, tint, Math.floor(own[8] * 3)));
      chalk.at(x, y + 0.15, 0.62, (k) => flourish(k, Math.floor(own[4] * 4), tint + 1));
    }
    ctx.restore();
  },
};
