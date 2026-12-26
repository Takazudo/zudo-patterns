import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'theatreSize', label: 'Theatre Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depth', label: 'Depth', min: 2, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'play', label: 'Play', min: 0, max: 5, step: 1, defaultValue: 0 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Height of a triangle with sides of one unit */
const TALL = Math.sqrt(3) / 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const lightness = (color: string) => contrastRatio(color, '#000000');
const redness = (color: string) => {
  const [r, g, b] = hexToRgb(color);
  return r - g * 0.7 - b * 0.7;
};

/**
 * Pixels per side of the largest triangle, which is `share` of the picture's short side.
 * Theatres shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels. The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

interface Look {
  dark: string;
  light: string;
  /** Frames, crowns and the moon */
  gold: string;
  goldShade: string;
  curtains: readonly string[];
  walls: readonly string[];
  gown: string;
  fox: string;
  dragon: string;
  steel: string;
  skins: readonly string[];
  red: string;
}

class Brush {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
  ) {}
  at(x: number, y: number, size: number, draw: (brush: Brush) => void, mirror = false, turn = 0) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Brush(ctx, this.look, this.pixel * size));
    ctx.restore();
  }
  poly(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [i, [x, y]] of points.entries()) if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    ctx.fill();
  }
  soft(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    const n = points.length;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const i of span(n)) {
      const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[wrapIndex(i + k, n)]);
      ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
    ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  }
  line(color: string, points: readonly Dot[], width: number) {
    const { ctx, pixel } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length - 1; i++) ctx.quadraticCurveTo(...points[i], (points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2);
    ctx.lineTo(...points[points.length - 1]);
    ctx.stroke();
  }
}

// ── The cast. One unit is the height of an actor, who stands on y = 0. ─────────

/** Arms go to where the hands are */
type Hands = readonly [Dot, Dot];

function face(b: Brush, x: number, y: number, skin: string, hair: string) {
  b.at(x, y, 0.1, (h) => {
    h.disc(hair, -0.18, -0.12, 1.04, 1.06);
    h.soft(skin, [[-0.55, -0.5], [0.1, -0.85], [0.75, -0.6], [0.9, 0], [1.12, 0.22], [0.86, 0.36], [0.6, 0.86], [0, 0.9], [-0.5, 0.5]]);
    if (h.pixel < 5) return;
    h.line(h.look.dark, [[0.34, -0.06], [0.52, 0.06], [0.7, -0.06]], 0.13);
    h.line(h.look.dark, [[0.4, 0.52], [0.6, 0.58], [0.76, 0.46]], 0.12);
    h.disc(withAlpha(h.look.red, 0.55), 0.2, 0.34, 0.17);
  });
}

function queen(b: Brush, hands: Hands, skin: string, lean = 0) {
  const { gown, gold, light, dark } = b.look;
  b.at(0, 0, 1, (q) => {
    const arm = (from: Dot, to: Dot) => {
      q.line(lerpColor(gown, light, 0.25), [from, [(from[0] + to[0]) / 2 + 0.05, (from[1] + to[1]) / 2 + 0.06], to], 0.09);
      q.disc(skin, to[0], to[1], 0.042);
    };
    arm([-0.08, -0.68], hands[0]);
    q.soft(gown, [[-0.07, -0.74], [0.08, -0.74], [0.09, -0.52], [0.26, -0.24], [0.36, 0], [0, 0.015], [-0.36, 0], [-0.26, -0.24], [-0.08, -0.52]]);
    q.poly(lerpColor(gown, dark, 0.28), [[0.05, -0.5], [0.1, -0.5], [0.34, 0], [0.16, 0.01]]);
    q.poly(light, [[-0.02, -0.5], [0.03, -0.5], [0.07, 0.01], [-0.09, 0.01]]);
    face(q, 0.01, -0.86, skin, dark);
    q.soft(light, [[-0.15, -0.75], [-0.08, -0.79], [0.02, -0.775], [0.13, -0.79], [0.17, -0.74], [0.08, -0.71], [-0.08, -0.7]]);
    q.poly(gold, [[-0.12, -0.93], [-0.15, -1.09], [-0.07, -1.01], [-0.01, -1.12], [0.05, -1.01], [0.13, -1.08], [0.1, -0.93]]);
    arm([0.08, -0.68], hands[1]);
  }, false, lean);
}

function knight(b: Brush, hands: Hands, skin: string, prop: 'sword' | 'lantern' | 'none', lean = 0) {
  const { steel, dark, light, gold, red } = b.look;
  const shade = lerpColor(steel, dark, 0.3);
  b.at(0, 0, 1, (k) => {
    k.line(shade, [[-0.08, -0.6], [(hands[0][0] - 0.08) / 2 - 0.04, (hands[0][1] - 0.6) / 2 + 0.05], hands[0]], 0.08);
    for (const x of [-0.085, 0.075]) {
      k.line(x < 0 ? shade : steel, [[x * 0.6, -0.4], [x, -0.05]], 0.1);
      k.poly(x < 0 ? shade : steel, [[x - 0.05, 0], [x - 0.05, -0.08], [x + 0.05, -0.08], [x + 0.13, 0]]);
    }
    k.soft(steel, [[-0.13, -0.7], [0.12, -0.7], [0.15, -0.55], [0.11, -0.34], [-0.11, -0.34], [-0.15, -0.55]]);
    k.poly(red, [[-0.12, -0.4], [0.12, -0.4], [0.14, -0.27], [0.07, -0.31], [0, -0.26], [-0.07, -0.31], [-0.14, -0.27]]);
    face(k, 0.02, -0.83, skin, dark);
    // The helmet is a cooking pot, as in every good theatre
    k.soft(steel, [[-0.13, -0.8], [-0.13, -0.96], [0, -1.0], [0.12, -0.95], [0.13, -0.87], [-0.02, -0.88], [-0.06, -0.76]]);
    k.line(red, [[-0.02, -0.99], [-0.06, -1.14], [-0.22, -1.1]], 0.07);
    k.line(steel, [[0.1, -0.62], [(hands[1][0] + 0.1) / 2 + 0.02, (hands[1][1] - 0.62) / 2 + 0.07], hands[1]], 0.08);
    const [x, y] = hands[1];
    if (prop === 'sword') {
      k.line(light, [[x, y], [x + 0.26, y - 0.36]], 0.045);
      k.line(gold, [[x - 0.02, y - 0.1], [x + 0.12, y + 0.0]], 0.035);
    } else if (prop === 'lantern') {
      k.disc(withAlpha(gold, 0.35), x + 0.02, y + 0.15, 0.2);
      k.line(dark, [[x, y], [x + 0.02, y + 0.07]], 0.02);
      k.poly(gold, [[x - 0.05, y + 0.07], [x + 0.09, y + 0.07], [x + 0.11, y + 0.23], [x - 0.07, y + 0.23]]);
    }
    k.disc(skin, x, y, 0.042);
  }, false, lean);
}

function fox(b: Brush, hands: Hands, lean = 0, sack = false) {
  const { fox: fur, dark, light, gold } = b.look;
  const cloak = lerpColor(dark, fur, 0.24);
  b.at(0, 0, 1, (f) => {
    f.soft(fur, [[-0.1, -0.24], [-0.32, -0.16], [-0.46, -0.32], [-0.5, -0.52], [-0.34, -0.42], [-0.2, -0.36]]);
    f.disc(light, -0.48, -0.48, 0.055, 0.075);
    f.line(fur, [[-0.06, -0.6], [(hands[0][0] - 0.06) / 2, (hands[0][1] - 0.6) / 2 + 0.06], hands[0]], 0.075);
    for (const x of [-0.07, 0.08]) {
      f.line(dark, [[x * 0.7, -0.3], [x, -0.03]], 0.075);
      f.disc(dark, x + 0.04, -0.02, 0.065, 0.026);
    }
    f.soft(fur, [[-0.1, -0.7], [0.1, -0.7], [0.13, -0.4], [0.08, -0.24], [-0.1, -0.24], [-0.14, -0.4]]);
    f.soft(cloak, [[-0.08, -0.74], [0.06, -0.73], [-0.04, -0.5], [-0.06, -0.2], [-0.26, -0.14], [-0.2, -0.46]]);
    if (sack) {
      f.disc(gold, 0.1, -0.44, 0.15);
      f.disc(lerpColor(gold, dark, 0.25), 0.14, -0.41, 0.03);
      f.soft(cloak, [[-0.1, -0.6], [0.02, -0.56], [0.04, -0.4], [0.02, -0.26], [-0.12, -0.24]]);
    }
    // Head with a mask, so that nobody knows who it is
    f.poly(fur, [[-0.12, -0.88], [-0.14, -1.08], [-0.01, -0.96]]);
    f.poly(fur, [[0.02, -0.96], [0.1, -1.09], [0.13, -0.88]]);
    f.soft(fur, [[-0.13, -0.88], [0, -0.98], [0.14, -0.88], [0.3, -0.76], [0.28, -0.72], [0.1, -0.7], [-0.09, -0.74]]);
    f.soft(light, [[0.05, -0.75], [0.28, -0.75], [0.26, -0.72], [0.08, -0.69]]);
    f.poly(dark, [[-0.12, -0.9], [0.17, -0.88], [0.16, -0.81], [-0.13, -0.81]]);
    f.disc(light, 0.08, -0.85, 0.024);
    f.disc(dark, 0.295, -0.745, 0.026);
    f.line(fur, [[0.08, -0.6], [(hands[1][0] + 0.08) / 2 + 0.02, (hands[1][1] - 0.6) / 2 + 0.06], hands[1]], 0.075);
  }, false, lean);
}

/** Two people live in it, which is seen best from below */
function dragon(b: Brush, mouth: 'moon' | 'open' | 'smile') {
  const { dragon: green, dark, gold, light, skins, red } = b.look;
  const shade = lerpColor(green, dark, 0.3);
  for (const [i, x] of [-0.42, -0.26, 0.1, 0.27].entries()) {
    b.line(i < 2 ? red : skins[wrapIndex(1, skins.length)], [[x, -0.32], [x + 0.02, -0.04]], 0.075);
    b.poly(dark, [[x - 0.04, 0], [x - 0.03, -0.05], [x + 0.05, -0.05], [x + 0.12, 0]]);
  }
  b.line(green, [[-0.5, -0.45], [-0.74, -0.34], [-0.9, -0.52], [-0.98, -0.4]], 0.13);
  for (const i of span(5)) b.poly(gold, [[-0.5 + i * 0.17, -0.64 - Math.sin(i * 0.8) * 0.06], [-0.42 + i * 0.17, -0.8 - Math.sin(i * 0.8) * 0.06], [-0.34 + i * 0.17, -0.64 - Math.sin(i * 0.8) * 0.06]]);
  b.soft(green, [[-0.58, -0.32], [-0.6, -0.58], [-0.3, -0.72], [0.1, -0.7], [0.26, -0.86], [0.34, -1.08], [0.56, -1.12], [0.56, -0.8], [0.44, -0.44], [0.38, -0.26], [0.2, -0.32], [0, -0.24], [-0.2, -0.32], [-0.4, -0.24]]);
  b.soft(shade, [[-0.56, -0.36], [-0.2, -0.42], [0.36, -0.42], [0.38, -0.26], [0.2, -0.32], [0, -0.24], [-0.2, -0.32], [-0.4, -0.24]]);
  // Head
  b.poly(gold, [[0.34, -1.12], [0.28, -1.34], [0.44, -1.18]]);
  b.poly(gold, [[0.46, -1.18], [0.5, -1.36], [0.58, -1.16]]);
  const open = mouth === 'smile' ? 0 : 0.11;
  b.soft(shade, [[0.42, -0.98], [0.7, -0.93 + open], [0.94, -0.92 + open], [0.92, -0.86 + open], [0.66, -0.82 + open], [0.42, -0.84]]);
  b.soft(green, [[0.32, -1.02], [0.38, -1.2], [0.58, -1.22], [0.78, -1.12], [1.0, -1.1], [1.02, -0.98], [0.8, -0.95], [0.5, -0.93]]);
  if (open) b.poly(light, [[0.72, -0.97], [0.78, -0.88], [0.82, -0.97], [0.88, -0.89], [0.92, -0.98]]);
  b.disc(light, 0.58, -1.13, 0.058);
  b.disc(dark, 0.6, -1.12, 0.03);
  b.disc(dark, 0.96, -1.05, 0.017);
  if (mouth === 'moon') moon(b, 0.95, -0.92, 0.17);
}

function moon(b: Brush, x: number, y: number, r: number) {
  const { gold, goldShade, dark } = b.look;
  b.disc(gold, x, y, r);
  for (const [dx, dy, s] of [[0.45, -0.4, 0.16], [-0.5, 0.45, 0.13], [0.5, 0.4, 0.1]]) b.disc(goldShade, x + dx * r, y + dy * r, s * r);
  if (r * b.pixel < 5) return;
  for (const s of [-1, 1]) b.line(dark, [[x + (s * 0.3 - 0.14) * r, y - 0.12 * r], [x + s * 0.3 * r, y + 0.02 * r], [x + (s * 0.3 + 0.14) * r, y - 0.12 * r]], r * 0.09);
  b.line(dark, [[x - 0.2 * r, y + 0.36 * r], [x, y + 0.5 * r], [x + 0.2 * r, y + 0.36 * r]], r * 0.09);
}

/** The stolen moon, in six scenes. One unit is the side of the stage, the floor is y = 0. */
const PLAY: readonly ((b: Brush, skins: Dot) => void)[] = (() => {
  const skinOf = (b: Brush, i: number) => b.look.skins[wrapIndex(i, b.look.skins.length)];
  const string = (b: Brush, to: Dot) => b.line(b.look.light, [[to[0], -0.7], to], 0.004);
  const rung = (b: Brush, x: number, top: number) => {
    for (const s of [-1, 1]) b.line(b.look.goldShade, [[x + s * 0.045, 0], [x + s * 0.02, top]], 0.011);
    for (const i of span(7)) b.line(b.look.goldShade, [[x - 0.041 + i * 0.003, (top * (i + 0.7)) / 7.4], [x + 0.041 - i * 0.003, (top * (i + 0.7)) / 7.4]], 0.008);
  };
  return [
    // The queen loves the moon
    (b, [q, k]) => {
      string(b, [0.02, -0.47]);
      moon(b, 0.02, -0.4, 0.075);
      b.at(-0.17, 0, 0.29, (a) => queen(a, [[-0.2, -0.45], [0.34, -0.98]], skinOf(b, q)));
      b.at(0.2, 0, 0.28, (a) => knight(a, [[-0.16, -0.36], [0.2, -0.6]], skinOf(b, k), 'none', 0.2), true);
    },
    // The fox loves it too
    (b, [q]) => {
      string(b, [-0.045, -0.5]);
      rung(b, 0.1, -0.36);
      moon(b, -0.045, -0.43, 0.07);
      b.at(0.1, -0.13, 0.27, (a) => fox(a, [[0.34, -0.92], [0.36, -1.0]]), true);
      b.at(-0.2, 0, 0.28, (a) => {
        queen(a, [[0.14, -0.44], [0.18, -0.46]], skinOf(b, q), -0.14);
        for (const [x, y, s] of [[0.0, -1.24, 0.03], [0.1, -1.36, 0.042], [0.24, -1.5, 0.056]]) a.disc(b.look.light, x, y, s);
      });
      b.poly(b.look.red, [[0.22, 0], [0.24, -0.05], [0.32, -0.05], [0.34, 0]]);
    },
    // Gone
    (b, [q, k]) => {
      string(b, [0.0, -0.38]);
      b.line(b.look.light, [[0, -0.38], [0.02, -0.36], [0, -0.35]], 0.005);
      b.at(-0.02, 0, 0.29, (a) => queen(a, [[-0.3, -0.98], [0.32, -1.0]], skinOf(b, q)));
      b.at(-0.25, 0, 0.27, (a) => knight(a, [[-0.12, -0.4], [0.28, -0.62]], skinOf(b, k), 'lantern'));
      b.at(0.24, 0, 0.27, (a) => fox(a, [[0.0, -0.4], [0.2, -0.38]], 0.12, true));
    },
    // The dragon has not seen anything
    (b, [, k]) => {
      b.at(0.08, 0, 0.3, (a) => dragon(a, 'moon'), true);
      b.at(-0.31, 0, 0.23, (a) => knight(a, [[-0.18, -0.4], [0.22, -0.66]], skinOf(b, k), 'sword', -0.06));
    },
    // It sneezes
    (b, [q, k]) => {
      b.at(0.13, 0, 0.29, (a) => dragon(a, 'open'), true);
      for (const [x, y] of [[-0.19, -0.33], [-0.21, -0.27], [-0.17, -0.23]]) b.line(b.look.light, [[x, y], [x - 0.05, y - (y + 0.28) * -0.4]], 0.006);
      moon(b, -0.09, -0.46, 0.06);
      b.at(-0.28, 0, 0.26, (a) => queen(a, [[0.14, -1.08], [0.36, -1.0]], skinOf(b, q)));
    },
    // All bow, the dragon as well
    (b, [q, k]) => {
      string(b, [0, -0.52]);
      moon(b, 0, -0.45, 0.075);
      b.at(-0.22, 0, 0.26, (a) => queen(a, [[-0.26, -0.42], [0.32, -0.62]], skinOf(b, q), 0.12));
      b.at(0.0, 0, 0.27, (a) => knight(a, [[-0.3, -0.62], [0.32, -0.62]], skinOf(b, k), 'none', 0.08));
      b.at(0.21, 0, 0.26, (a) => fox(a, [[-0.22, -0.6], [0.28, -0.44]], 0.12));
      for (const [i, x] of [-0.3, -0.13, 0.1, 0.32].entries()) {
        b.line(b.look.dragon, [[x, 0.012], [x + 0.03, -0.012]], 0.007);
        b.disc(i % 2 ? b.look.red : b.look.light, x + 0.035, -0.016, 0.013);
      }
    },
  ];
})();

/** Only ladybirds fit in here */
function ladybird(b: Brush, bow: boolean) {
  const { red, dark, light } = b.look;
  b.disc(dark, 0.2, -0.2, 0.1);
  b.ctx.fillStyle = red;
  b.ctx.beginPath();
  b.ctx.arc(0, -0.1, 0.22, Math.PI, TAU);
  b.ctx.fill();
  if (b.pixel > 24) for (const [x, y] of [[-0.1, -0.16], [0.03, -0.23], [0.1, -0.14]]) b.disc(dark, x, y, 0.036);
  if (bow && b.pixel > 24) b.disc(light, 0.23, -0.22, 0.025);
}

/** An upright triangle with a stage in it. The corners of the unit triangle are on y = 0. */
function stage(b: Brush, level: number, scene: number, own: readonly number[]) {
  const { look, ctx } = b;
  const { gold, goldShade, dark, light, curtains, walls } = look;
  const curtain = curtains[wrapIndex(level + Math.floor(own[0] * 2), curtains.length)];
  const [fold, shine] = [lerpColor(curtain, dark, 0.34), lerpColor(curtain, light, 0.16)];
  const corners = (inset: number): Dot[] => [[0, -TALL + inset * 2], [0.5 - inset * Math.sqrt(3), -inset], [-0.5 + inset * Math.sqrt(3), -inset]];
  // Smaller theatres have simpler frames
  const rim = Math.max(0.022, 1.6 / b.pixel);
  b.poly(dark, corners(0));
  b.poly(gold, corners(rim * 0.35));
  if (level < 3) b.poly(goldShade, corners(rim * 0.85));
  const hole = corners(rim * 1.25);
  b.poly(walls[wrapIndex(scene, walls.length)], hole);
  ctx.save();
  ctx.beginPath();
  for (const [x, y] of hole) ctx.lineTo(x, y);
  ctx.clip();
  const base = -rim * 1.25;
  if (level < 3) {
    const wall = walls[wrapIndex(scene, walls.length)];
    const back = contrastRatio(wall, dark) > contrastRatio(wall, light) ? dark : light;
    // Scenery: hills or towers from painted board
    if (scene % 2) for (const [x, w, h] of [[-0.28, 0.13, 0.3], [0.3, 0.12, 0.26], [0.02, 0.16, 0.22]]) {
      b.poly(lerpColor(wall, back, 0.16), [[x - w / 2, 0], [x - w / 2, -h], [x - w / 4, -h], [x - w / 4, -h + 0.025], [x + w / 4, -h + 0.025], [x + w / 4, -h], [x + w / 2, -h], [x + w / 2, 0]]);
      b.poly(lerpColor(wall, back, 0.34), [[x - 0.02, -h + 0.1], [x, -h + 0.075], [x + 0.02, -h + 0.1], [x + 0.02, -h + 0.13], [x - 0.02, -h + 0.13]]);
    } else {
      b.disc(lerpColor(wall, back, 0.13), -0.26, 0, 0.3, 0.25);
      b.disc(lerpColor(wall, back, 0.24), 0.24, 0, 0.34, 0.19);
    }
    const floor = -0.075;
    b.poly(lerpColor(goldShade, dark, 0.25), [[-0.5, floor], [0.5, floor], [0.5, 0], [-0.5, 0]]);
    if (level < 2) for (const i of span(9)) b.line(lerpColor(goldShade, dark, 0.5), [[(i - 4) * 0.09, floor], [(i - 4) * 0.12, 0]], 0.004);
    b.at(0, floor + 0.018, 0.93, (s) => PLAY[scene](s, [Math.floor(own[1] * 6), Math.floor(own[2] * 6)]));
    // Front row, seen from behind
    if (level < 2) for (const i of span(11)) {
      const x = (i - 5) * 0.082 + own[3] * 0.02;
      const y = base + 0.012;
      b.disc(dark, x, y - 0.02, 0.021, 0.024);
      b.disc(dark, x, y + 0.012, 0.035, 0.022);
      if (i % 4 === 1) b.poly(dark, [[x - 0.02, y - 0.03], [x - 0.018, y - 0.06], [x + 0.018, y - 0.06], [x + 0.02, y - 0.03]]);
      if (i % 4 === 3) b.disc(dark, x + 0.004, y - 0.05, 0.012);
    }
  } else if (level === 3) {
    b.poly(goldShade, [[-0.5, -0.13], [0.5, -0.13], [0.5, 0], [-0.5, 0]]);
    // The same cast from further away: a gown, a pot and two ears
    for (const [i, x] of [-0.16, 0.02, 0.19].entries()) {
      const color = [look.gown, look.steel, look.fox][i];
      b.poly(color, [[x - 0.07, -0.12], [x, -0.36], [x + 0.07, -0.12]]);
      b.disc(i === 2 ? color : look.skins[Math.floor(own[1 + i] * 6)], x, -0.36, 0.042);
      b.poly(i ? color : gold, [[x - 0.04, -0.38], [x - 0.03, -0.43], [x, -0.4], [x + 0.03, -0.43], [x + 0.04, -0.38]]);
    }
    if (scene !== 2) b.disc(gold, 0.02, -0.5, 0.045);
  } else b.at(-0.03, base, 0.85, (l) => ladybird(l, scene % 2 === 0), own[4] < 0.5);

  // Curtains hang down the two slopes and are caught at the side
  for (const s of [-1, 1]) {
    const edge = (y: number) => s * ((TALL + y) / TALL) * 0.5;
    const inner = level > 3 ? 0.55 : 0.4;
    b.soft(curtain, [[s * -0.02, -TALL], [edge(-0.6) + s * 0.05, -0.6], [edge(-0.25) + s * 0.05, -0.25], [edge(-0.05) + s * 0.05, 0.02], [edge(-0.03) - s * 0.09, 0.02], [edge(-0.18) - s * 0.05, -0.18], [edge(-0.36) * (1 - inner * 0.5), -0.36], [s * 0.04, -0.58]]);
    if (level < 3) for (const [k, t] of [0.3, 0.58, 0.82].entries()) b.line(k % 2 ? shine : fold, [[s * 0.012 * k, -0.76], [edge(-0.45) * mix(0.55, 1, t), -0.45], [edge(-0.2) - s * mix(0.05, 0, t), -0.2], [edge(-0.03) - s * mix(0.07, 0, t), 0]], 0.009);
    if (level < 3) b.line(gold, [[edge(-0.19) - s * 0.05, -0.195], [edge(-0.19), -0.18]], 0.013);
  }
  // Pelmet
  if (level < 4) {
    const n = level > 2 ? 2 : 4;
    const [y, half] = [-0.6, 0.2];
    b.poly(fold, [[0, -TALL], [half, y], [-half, y]]);
    for (const i of span(n)) {
      const w = half / n;
      b.disc(fold, -half + w * (2 * i + 1), y, w * 1.02, w * 0.9);
      if (level < 2) b.disc(gold, -half + w * (2 * i + 1), y + w * 0.92, 0.009);
    }
    if (level < 3) b.line(gold, [[-half, y - 0.012], [half, y - 0.012]], 0.01);
  }
  ctx.restore();
  if (level < 2) {
    // Bulbs on the frame, and two masks that never agree
    const [top, right, left] = corners(rim * 0.62);
    for (const [from, to] of [[top, right], [top, left], [left, right]] as const) for (const i of span(17)) b.disc(i % 2 ? light : gold, mix(from[0], to[0], (i + 0.5) / 17), mix(from[1], to[1], (i + 0.5) / 17), 0.006);
    b.at(0, -TALL + 0.095, 0.052, (m) => {
      m.soft(light, [[-0.8, -0.7], [0, -0.55], [0.8, -0.7], [0.66, 0.4], [0, 1], [-0.66, 0.4]]);
      for (const s of [-1, 1]) m.line(dark, [[s * 0.5, -0.2], [s * 0.32, -0.34], [s * 0.16, -0.2]], 0.16);
      m.line(dark, scene === 2 || scene === 3 ? [[-0.34, 0.5], [0, 0.2], [0.34, 0.5]] : [[-0.36, 0.2], [0, 0.6], [0.36, 0.2]], 0.16);
    });
  }
}

/** A triangle on its tip: eyes of the audience, as far as there is room for them */
function audience(b: Brush, own: readonly number[]) {
  const { dark, light, gold } = b.look;
  b.poly(dark, [[-0.5, 0], [0.5, 0], [0, TALL]]);
  if (b.pixel < 20) return;
  const crowd = lerpColor(dark, light, 0.1);
  const r = Math.max(0.03, 1 / b.pixel);
  for (const [i, [x, y]] of ([[-0.24, 0.16], [0.02, 0.13], [0.26, 0.17], [-0.1, 0.38], [0.13, 0.4], [0.0, 0.62]] as const).entries()) {
    b.disc(crowd, x, y, 0.1, 0.105);
    b.disc(crowd, x, y + 0.13, 0.13, 0.07);
    if (own[wrapIndex(i, own.length)] < 0.45) for (const s of [-1, 1]) b.disc(i % 3 === 1 ? gold : light, x + s * 0.04, y - 0.01, r);
  }
}

// scheme-mode: semantic — the darkest colour for the audience, a light warm one for gold frames, the others for curtains and backdrops
export const triangleGasketTheatre: PatternGenerator = {
  name: 'triangle-gasket-theatre',
  displayName: 'Triangle Gasket Theatre',
  description:
    'A theatre built as a triangle of triangles: beside each big stage hang three smaller ones, each with three more, and all give the play of the stolen moon a little later. An actor climbs to be in time, ladybirds have the smallest stage.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const depth = getParam(options, paramDefs, 'depth');
    const play = getParam(options, paramDefs, 'play');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.84, 190) * getParam(options, paramDefs, 'theatreSize');

    const all = [bg, ...fgColors].filter((color, i, list) => list.indexOf(color) === i).sort((a, b) => lightness(b) - lightness(a));
    let [light, dark] = [all[0], all[all.length - 1]];
    if (contrastRatio(light, dark) < 6) [light, dark] = [lerpColor(light, '#ffffff', 0.75), lerpColor(dark, '#000000', 0.75)];
    const hues = all.filter((color) => contrastRatio(color, light) > 1.35 && contrastRatio(color, dark) > 1.5);
    const single = hues.length < 2;
    for (const t of [0.35, 0.6, 0.2, 0.75]) if (hues.length < 4) hues.push(lerpColor(light, dark, t));
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const yellow = [...hues].sort((a, b) => {
      const value = (color: string) => {
        const [r, g, blue] = hexToRgb(color);
        return Math.min(r, g) - blue + lightness(color) * 4;
      };
      return value(b) - value(a);
    })[0];
    const rest = hues.filter((color) => color !== yellow);
    const red = [...rest].sort((a, b) => redness(b) - redness(a))[0];
    const hue = (i: number) => rest[wrapIndex(i + Math.floor(hueRoll * rest.length), rest.length)];
    const others = rest.filter((color) => color !== red);
    const other = (i: number) => others[wrapIndex(i + Math.floor(hueRoll * others.length), others.length)] ?? red;
    const look: Look = {
      dark, light, red,
      gold: single ? lerpColor(light, dark, 0.08) : lerpColor(yellow, light, 0.12),
      goldShade: lerpColor(yellow, dark, 0.32),
      curtains: [red, hue(0), hue(1), hue(2)],
      walls: [lerpColor(other(0), dark, 0.42), lerpColor(other(1), light, 0.62), lerpColor(other(1), dark, 0.55), lerpColor(other(2), light, 0.5), lerpColor(other(0), light, 0.68), lerpColor(other(2), dark, 0.36)],
      gown: single ? light : lerpColor(red, light, 0.12),
      fox: single ? hues[0] : lerpColor(yellow, red, 0.5),
      dragon: other(1),
      steel: lerpColor(light, dark, 0.32),
      skins: hasWarmth([bg, ...fgColors]) ? ['#f0c9a8', '#8d5a3b', '#d9a577', '#5f3a28', '#b87b52', '#75472f'] : [0.12, 0.6, 0.3, 0.72, 0.44, 0.66].map((t) => lerpColor(light, dark, t)),
    };

    const placeAt = forkPlaces(rand);
    ctx.fillStyle = dark;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const page = new Brush(ctx, look, unit);
    const [offX, offY] = [slideX - 0.5, (slideY - 0.5) * 0.5 + 0.36];
    const seen = (x: number, y: number, size: number) => x + size / 2 > -halfX && x - size / 2 < halfX && y + size * TALL > -halfY && y - size * TALL < halfY;

    /** An empty triangle on its tip: a stage in the middle, and three empty triangles round it */
    const fill = (x: number, top: number, size: number, level: number, scene: number, own: readonly number[]) => {
      if (!seen(x, top, size)) return;
      const turned = own.map((_, i) => own[(i + level + 1) % own.length]);
      // Smaller than this no stage can be made out
      if (level > depth || size * unit < 14) {
        page.at(x, top, size, (b) => audience(b, turned));
        return;
      }
      const half = size / 2;
      page.at(x, top + half * TALL, half, (b) => stage(b, level, wrapIndex(scene, PLAY.length), turned));
      fill(x - half / 2, top, half, level + 1, scene + 1, turned);
      fill(x + half / 2, top, half, level + 1, scene + 2, turned);
      fill(x, top + half * TALL, half, level + 1, scene + 3, turned);
    };
    const climbers: (() => void)[] = [];
    for (let row = Math.floor((-halfY - offY) / TALL); (row - 1) * TALL + offY < halfY; row++) for (let col = Math.floor(-halfX - offX - row / 2) - 1; col + row / 2 + offX < halfX + 1; col++) {
      const own = rolls(placeAt(row, col), 7);
      const [x, y] = [col + row / 2 + offX, row * TALL + offY];
      const scene = play + col + row * 2;
      if (seen(x, y, 1)) page.at(x, y, 1, (b) => stage(b, 0, wrapIndex(scene, PLAY.length), own));
      fill(x + 0.5, y - TALL, 1, 1, scene + 1, own);
      // On the way to the next stage, where the same part begins in a minute
      const steep = Math.PI / 6;
      if (wrapIndex(col + row, 2) === 0) climbers.push(() => page.at(x + 0.25, y - TALL / 2, 1, (b) => {
        for (const s of [-1, 1]) b.line(look.light, [[s * 0.026, 0.0], [s * 0.026, 0.47]], 0.008);
        for (const i of span(10)) b.line(look.light, [[-0.026, 0.02 + i * 0.047], [0.026, 0.02 + i * 0.047]], 0.007);
        b.at(-0.004, 0.32, 0.23, (a) => {
          if (own[6] < 0.5) knight(a, [[-0.08, -0.98], [0.14, -0.9]], look.skins[Math.floor(own[5] * 6)], 'none');
          else fox(a, [[-0.08, -0.98], [0.14, -0.9]]);
        });
      }, false, -steep));
    }
    for (const climb of climbers) climb();
    ctx.restore();
  },
};
