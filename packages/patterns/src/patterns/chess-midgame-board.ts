import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding (endgame to opening)', min: 0.5, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'shadows', label: 'Shadows (short to long)', min: 0.3, max: 1.6, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Side of a square on the table plane. */
const SQUARE = 0.2;
const RIM = 0.42;
/** From one board to the next, in squares: eight squares, two rims and the table between them. */
const PITCH = 12.2;
/** The view from above at a slant squashes the table plane and shortens upright things. */
const SQUASH = 0.62;
const UPRIGHT = 0.8;
/** Steps of a rounded edge. */
const ARC = 18;

type Ctx = CanvasRenderingContext2D;
type Kind = 'p' | 'r' | 'n' | 'b' | 'q' | 'k';
/** Height and radius of a turned profile, in squares. */
type Ring = readonly [number, number];

/** Middle games: letters are pieces, digits are runs of empty squares. */
const POSITIONS = [
  'r2q1rk1/ppp2ppp/2np1n2/2b1p1B1/2B1P1b1/2NP1N2/PPP2PPP/R2Q1RK1',
  'r1bq1rk1/pp3ppp/2n1pn2/3p4/1bPP4/2NBPN2/PP3PPP/R1BQ1RK1',
  '2rq1rk1/pb1nbppp/1p2pn2/2pp4/3P1B2/2PBPN2/PP1NQPPP/R4RK1',
  'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1',
];

interface Wood {
  base: string;
  lit: string;
  shade: string;
  ink: string;
  /** Felt or a second colour for slits and hollows. */
  hollow: string;
  lw: number;
  fine: boolean;
}

const at = (z: number, r: number, angle: number): [number, number] => [r * Math.cos(angle), -z * UPRIGHT + SQUASH * r * Math.sin(angle)];

function fillStroke(ctx: Ctx, w: Wood, color: string, outline = true) {
  ctx.fillStyle = color;
  ctx.fill();
  if (!outline) return;
  ctx.strokeStyle = w.ink;
  ctx.lineWidth = w.lw;
  ctx.stroke();
}

/** One turned part, lit from the left. `cap` shows its upper face. */
function turned(ctx: Ctx, w: Wood, rings: readonly Ring[], cap = true) {
  const [first, last] = [rings[0], rings[rings.length - 1]];
  /** The strip of the surface between two angles, 0 is the right edge and π the left one. */
  const strip = (from: number, to: number) => {
    ctx.beginPath();
    rings.forEach(([z, r]) => ctx.lineTo(...at(z, r, from)));
    for (let i = 0; i <= ARC; i++) ctx.lineTo(...at(last[0], last[1], from + ((to - from) * i) / ARC));
    for (let i = rings.length - 1; i >= 0; i--) ctx.lineTo(...at(rings[i][0], rings[i][1], to));
    for (let i = ARC; i >= 0; i--) ctx.lineTo(...at(first[0], first[1], from + ((to - from) * i) / ARC));
    ctx.closePath();
  };
  strip(0, Math.PI);
  fillStroke(ctx, w, w.base);
  strip(0, 1.2);
  fillStroke(ctx, w, w.shade, false);
  if (w.fine) {
    strip(2.15, 2.5);
    fillStroke(ctx, w, w.lit, false);
  }
  strip(0, Math.PI);
  ctx.strokeStyle = w.ink;
  ctx.lineWidth = w.lw;
  ctx.stroke();
  if (cap) {
    ctx.beginPath();
    ctx.ellipse(0, -last[0] * UPRIGHT, last[1], last[1] * SQUASH, 0, 0, TAU);
    fillStroke(ctx, w, lerpColor(w.base, w.lit, 0.55));
  }
}

function ball(ctx: Ctx, w: Wood, z: number, r: number, tall = 1) {
  const y = -z * UPRIGHT;
  ctx.beginPath();
  ctx.ellipse(0, y, r, r * tall, 0, 0, TAU);
  fillStroke(ctx, w, w.base, false);
  ctx.beginPath();
  ctx.ellipse(0, y, r, r * tall, 0, -1.25, 1.75);
  ctx.bezierCurveTo(r * 0.55, y + r * tall * 0.5, r * 0.62, y - r * tall * 0.4, r * 0.31, y - r * tall * 0.95);
  fillStroke(ctx, w, w.shade, false);
  if (w.fine) {
    ctx.beginPath();
    ctx.ellipse(-r * 0.38, y - r * tall * 0.4, r * 0.24, r * tall * 0.17, -0.7, 0, TAU);
    fillStroke(ctx, w, w.lit, false);
  }
  ctx.beginPath();
  ctx.ellipse(0, y, r, r * tall, 0, 0, TAU);
  ctx.strokeStyle = w.ink;
  ctx.lineWidth = w.lw;
  ctx.stroke();
}

/** The foot, stem and collar that all pieces but the knight share. */
function stem(ctx: Ctx, w: Wood, top: number, neck: number) {
  turned(ctx, w, [[0, 0.355], [0.05, 0.37], [0.1, 0.35]]);
  turned(ctx, w, [[0.1, 0.3], [0.15, 0.3], [0.21, 0.255], [0.3, 0.195], [top * 0.68, neck * 1.08], [top, neck]], false);
  turned(ctx, w, [[top, neck * 1.45], [top + 0.045, neck * 1.55], [top + 0.075, neck * 1.4]]);
}

const HORSE: readonly [number, number][] = [
  [0.27, 0.1], [0.315, 0.34], [0.32, 0.6], [0.25, 0.84], [0.12, 1.02], [0.07, 1.22], [-0.02, 1.07], [-0.12, 1.0], [-0.22, 0.85], [-0.34, 0.7], [-0.41, 0.6], [-0.41, 0.5], [-0.34, 0.45], [-0.25, 0.49], [-0.14, 0.56], [-0.05, 0.53], [-0.07, 0.42], [-0.18, 0.3], [-0.24, 0.1],
];
/** The mane: outer edge down the neck, then back up in locks. */
const MANE: readonly [number, number][] = [
  [0.07, 1.1], [0.2, 0.96], [0.29, 0.78], [0.33, 0.55], [0.32, 0.28], [0.2, 0.3], [0.245, 0.44], [0.17, 0.48], [0.215, 0.62], [0.13, 0.66], [0.17, 0.79], [0.07, 0.82], [0.09, 0.95], [-0.01, 0.96],
];

function traceSmooth(ctx: Ctx, points: readonly (readonly [number, number])[], sharp: readonly number[] = []) {
  const count = points.length;
  points.forEach((p, i) => {
    if (i === 0) ctx.moveTo(...p);
    const [a, b, c, d] = [points[wrapIndex(i - 1, count)], p, points[(i + 1) % count], points[(i + 2) % count]];
    const [s, e] = [sharp.includes(i) ? 0 : 1 / 6, sharp.includes((i + 1) % count) ? 0 : 1 / 6];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) * s, b[1] + (c[1] - a[1]) * s, c[0] - (d[0] - b[0]) * e, c[1] - (d[1] - b[1]) * e, c[0], c[1]);
  });
  ctx.closePath();
}

function knight(ctx: Ctx, w: Wood, face: number) {
  turned(ctx, w, [[0, 0.355], [0.05, 0.37], [0.1, 0.35]]);
  turned(ctx, w, [[0.1, 0.31], [0.17, 0.3], [0.2, 0.27]]);
  const lift = 0.1;
  const horse = HORSE.map(([x, z]) => [x, -(z + lift) * 0.88] as const);
  ctx.save();
  ctx.scale(face, 1);
  const outline = () => {
    ctx.beginPath();
    traceSmooth(ctx, horse, [0, 5, 18]);
  };
  outline();
  fillStroke(ctx, w, w.base, false);
  ctx.save();
  ctx.clip();
  // Shade lies under the jaw and on the side away from the light
  ctx.beginPath();
  if (face > 0) {
    ctx.moveTo(0.12, 0);
    ctx.bezierCurveTo(0.14, -0.4, 0.1, -0.7, 0.16, -1.2);
    ctx.lineTo(0.6, -1.2);
    ctx.lineTo(0.6, 0);
  } else {
    ctx.moveTo(-0.6, 0);
    ctx.lineTo(-0.6, -0.54);
    ctx.lineTo(-0.3, -0.5);
    ctx.quadraticCurveTo(-0.12, -0.72, 0.0, -0.6);
    ctx.bezierCurveTo(0.02, -0.45, -0.08, -0.38, -0.06, 0);
  }
  ctx.closePath();
  fillStroke(ctx, w, w.shade, false);
  ctx.restore();
  const y = (z: number) => -(z + lift) * 0.88;
  ctx.beginPath();
  MANE.forEach(([x, z], i) => (i ? ctx.lineTo(x, y(z)) : ctx.moveTo(x, y(z))));
  ctx.closePath();
  fillStroke(ctx, { ...w, lw: w.lw * 0.8 }, face > 0 ? lerpColor(w.shade, w.ink, 0.25) : w.shade, w.fine);
  if (w.fine) {
    ctx.beginPath();
    ctx.moveTo(-0.4, y(0.52));
    ctx.quadraticCurveTo(-0.34, y(0.55), -0.29, y(0.52));
    ctx.moveTo(-0.03, y(0.72));
    ctx.quadraticCurveTo(-0.02, y(0.58), -0.14, y(0.56));
    ctx.moveTo(-0.2, y(0.89));
    ctx.quadraticCurveTo(-0.13, y(0.92), -0.08, y(0.85));
    ctx.strokeStyle = w.ink;
    ctx.lineWidth = w.lw * 0.9;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(-0.14, y(0.84), Math.max(0.033, w.lw), 0, TAU);
  ctx.arc(-0.355, y(0.61), Math.max(0.018, w.lw * 0.6), 0, TAU);
  ctx.fillStyle = w.ink;
  ctx.fill();
  outline();
  ctx.strokeStyle = w.ink;
  ctx.lineWidth = w.lw;
  ctx.stroke();
  ctx.restore();
}

function crown(ctx: Ctx, w: Wood, from: number, to: number, narrow: number, wide: number, points: number) {
  turned(ctx, w, [[from, narrow], [(from + to) / 2, narrow * 1.15], [to, wide]], false);
  ctx.beginPath();
  ctx.ellipse(0, -to * UPRIGHT, wide, wide * SQUASH, 0, 0, TAU);
  fillStroke(ctx, w, w.hollow);
  ctx.beginPath();
  for (let i = 0; i < points; i++) {
    const a = (i * TAU) / points + 0.3;
    const [x, y] = at(to + 0.02, wide * 0.94, a);
    ctx.moveTo(x + wide * 0.2, y);
    ctx.arc(x, y, wide * 0.2, 0, TAU);
  }
  fillStroke(ctx, w, w.base);
}

const DRAW: Record<Kind, (ctx: Ctx, w: Wood, face: number) => void> = {
  p: (ctx, w) => {
    stem(ctx, w, 0.52, 0.125);
    ball(ctx, w, 0.79, 0.185);
  },
  r: (ctx, w) => {
    stem(ctx, w, 0.56, 0.17);
    turned(ctx, w, [[0.62, 0.19], [0.68, 0.26], [0.94, 0.27]], false);
    const y = -0.94 * UPRIGHT;
    ctx.beginPath();
    ctx.ellipse(0, y, 0.27, 0.27 * SQUASH, 0, 0, TAU);
    fillStroke(ctx, w, w.hollow);
    // Battlements, the back ones first
    const blocks = Array.from({ length: 6 }, (_, i) => (i * TAU) / 6 + 0.52).sort((a, b) => Math.sin(a) - Math.sin(b));
    for (const a of blocks) {
      const arc = (r: number, z: number, from: number, to: number) => Array.from({ length: 5 }, (_, i) => at(z, r, from + ((to - from) * i) / 4));
      ctx.beginPath();
      for (const p of [...arc(0.27, 0.93, a - 0.34, a + 0.34), ...arc(0.27, 1.08, a + 0.34, a - 0.34)]) ctx.lineTo(...p);
      ctx.closePath();
      fillStroke(ctx, w, Math.cos(a) > 0.3 ? w.shade : w.base);
      ctx.beginPath();
      for (const p of [...arc(0.27, 1.08, a - 0.34, a + 0.34), ...arc(0.18, 1.08, a + 0.34, a - 0.34)]) ctx.lineTo(...p);
      ctx.closePath();
      fillStroke(ctx, w, lerpColor(w.base, w.lit, 0.55));
    }
  },
  n: knight,
  b: (ctx, w) => {
    stem(ctx, w, 0.72, 0.12);
    ball(ctx, w, 1.06, 0.18, 1.3);
    ctx.beginPath();
    ctx.moveTo(0.02, -1.0 * UPRIGHT);
    ctx.lineTo(0.15, -1.2 * UPRIGHT);
    ctx.strokeStyle = w.ink;
    ctx.lineWidth = Math.max(0.035, w.lw * 1.4);
    ctx.stroke();
    ball(ctx, w, 1.4, 0.06);
  },
  q: (ctx, w) => {
    stem(ctx, w, 0.98, 0.13);
    crown(ctx, w, 1.06, 1.32, 0.13, 0.235, 9);
    ball(ctx, w, 1.4, 0.085);
  },
  k: (ctx, w) => {
    stem(ctx, w, 1.06, 0.14);
    turned(ctx, w, [[1.14, 0.14], [1.24, 0.16], [1.42, 0.24]]);
    turned(ctx, w, [[1.42, 0.17], [1.48, 0.12], [1.51, 0.06]]);
    const y = -1.51 * UPRIGHT;
    ctx.beginPath();
    for (const [x, dy] of [[-0.035, 0], [-0.045, -0.09], [-0.12, -0.085], [-0.12, -0.175], [-0.045, -0.17], [-0.055, -0.26], [0.055, -0.26], [0.045, -0.17], [0.12, -0.175], [0.12, -0.085], [0.045, -0.09], [0.035, 0]]) {
      ctx.lineTo(x, y + dy);
    }
    ctx.closePath();
    fillStroke(ctx, w, w.base);
  },
};

/** What a piece throws on the board: height and half width from the foot up. */
const OUTLINE: Record<Kind, readonly Ring[]> = {
  p: [[0, 0.36], [0.12, 0.33], [0.3, 0.19], [0.52, 0.14], [0.6, 0.19], [0.66, 0.13], [0.79, 0.19], [0.92, 0.13], [0.98, 0.02]],
  r: [[0, 0.36], [0.12, 0.33], [0.3, 0.2], [0.56, 0.18], [0.66, 0.26], [1.08, 0.28], [1.09, 0.2]],
  n: [[0, 0.36], [0.2, 0.29], [0.4, 0.24], [0.6, 0.34], [0.8, 0.27], [1.0, 0.16], [1.25, 0.03]],
  b: [[0, 0.36], [0.12, 0.33], [0.3, 0.19], [0.72, 0.13], [0.78, 0.19], [0.86, 0.12], [1.06, 0.18], [1.28, 0.1], [1.4, 0.06], [1.46, 0.01]],
  q: [[0, 0.36], [0.12, 0.33], [0.3, 0.19], [0.98, 0.14], [1.04, 0.2], [1.12, 0.14], [1.34, 0.25], [1.4, 0.1], [1.5, 0.02]],
  k: [[0, 0.36], [0.12, 0.33], [0.3, 0.2], [1.06, 0.15], [1.12, 0.21], [1.2, 0.15], [1.42, 0.25], [1.5, 0.07], [1.6, 0.05], [1.62, 0.12], [1.72, 0.12], [1.74, 0.05], [1.84, 0.04]],
};

/** The same profiles with rounded steps in between. */
const PROFILE = Object.fromEntries(
  Object.entries(OUTLINE).map(([kind, rings]) => {
    const dense: Ring[] = [];
    rings.slice(0, -1).forEach((ring, i) => {
      const [a, b, c, d] = [rings[Math.max(0, i - 1)], ring, rings[i + 1], rings[Math.min(rings.length - 1, i + 2)]];
      for (let step = 0; step < 4; step++) {
        const t = step / 4;
        const curve = 0.5 * (2 * b[1] + (c[1] - a[1]) * t + (2 * a[1] - 5 * b[1] + 4 * c[1] - d[1]) * t * t + (3 * b[1] - a[1] - 3 * c[1] + d[1]) * t ** 3);
        dense.push([b[0] + (c[0] - b[0]) * t, Math.max(0.01, curve)]);
      }
    });
    return [kind, [...dense, rings[rings.length - 1]]];
  }),
) as Record<Kind, Ring[]>;

/** A piece on its side: the profile runs along `angle` on the screen and the felt of the foot shows. */
function lying(ctx: Ctx, w: Wood, kind: Kind, angle: number) {
  if (kind === 'n') {
    // A knight falls flat on its cheek
    ctx.save();
    ctx.translate(Math.cos(angle) < 0 ? 0.5 : -0.5, 0.05);
    ctx.rotate((Math.cos(angle) < 0 ? -1 : 1) * (1.25 + Math.sin(angle) * 0.25));
    knight(ctx, w, Math.cos(angle) < 0 ? 1 : -1);
    ctx.restore();
    return;
  }
  const rings = PROFILE[kind];
  const length = rings[rings.length - 1][0];
  const k = 0.72 + 0.28 * Math.abs(Math.cos(angle));
  ctx.save();
  ctx.translate(0, -0.2);
  ctx.rotate(angle);
  ctx.translate((-length * k) / 2, 0);
  const side = (from: number, to: number) => {
    ctx.beginPath();
    rings.forEach(([z, r]) => ctx.lineTo(z * k, r * from));
    for (let i = rings.length - 1; i >= 0; i--) ctx.lineTo(rings[i][0] * k, rings[i][1] * to);
    ctx.closePath();
  };
  side(-1, 1);
  fillStroke(ctx, w, w.base);
  // Light comes from the upper left, whichever way the piece fell
  const down = Math.cos(angle) >= 0 ? 1 : -1;
  side(0.35 * down, down);
  fillStroke(ctx, w, w.shade, false);
  if (w.fine) {
    side(-0.62 * down, -0.4 * down);
    fillStroke(ctx, w, w.lit, false);
    ctx.beginPath();
    for (const i of [4, 14, 18]) {
      const [z, r] = rings[i];
      ctx.moveTo(z * k, -r);
      ctx.quadraticCurveTo(z * k + 0.05, 0, z * k, r);
    }
    ctx.strokeStyle = w.ink;
    ctx.lineWidth = w.lw * 0.8;
    ctx.stroke();
  }
  side(-1, 1);
  ctx.strokeStyle = w.ink;
  ctx.lineWidth = w.lw;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.13, 0.36, 0, 0, TAU);
  fillStroke(ctx, w, w.hollow);
  ctx.restore();
}

interface Placed {
  kind: Kind;
  white: boolean;
  /** Foot in squares on the table plane, before the board's turn. */
  u: number;
  v: number;
  lift: number;
  face: number;
  fallen?: number;
}

// scheme-mode: semantic — two contrasting colours as the sides, two more as squares, darkest as outline, bg as the table
export const chessMidgameBoard: PatternGenerator = {
  name: 'chess-midgame-board',
  displayName: 'Chess Midgame Board',
  description:
    'A chess game in full swing seen from above at a slant: turned wooden kings, queens, bishops, rooks and pawns with long shadows, captured pieces lying beside the chessboard, and a knight about to jump',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const shadows = getParam(options, paramDefs, 'shadows');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const [colorPick, turnPick, moveX, moveY, sidePick] = Array.from({ length: 5 }, (_, i) => place(0, i)());

    // ── Colours ──
    const onWhite = (color: string) => contrastRatio(color, '#ffffff');
    const tones = [...new Set([bg, ...fgColors])].sort((a, b) => onWhite(a) - onWhite(b));
    const [light, dark] = [tones[0], tones[tones.length - 1]];
    const night = onWhite(bg) > contrastRatio(bg, '#000000');
    const ink = lerpColor(dark, '#000000', onWhite(dark) < 9 ? 0.45 : 0.1);
    const pale = lerpColor(light, '#ffffff', onWhite(light) > 1.5 ? 0.4 : 0.5);
    const clear = tones.filter((color) => color !== light && contrastRatio(color, ink) > 1.35);
    const paints = clear.length > 2 ? clear : [...clear, ...[0.22, 0.42, 0.62].map((t) => lerpColor(dark, light, t))];
    /** Paints that can be told from the pale side at a glance. */
    const against = (ratio: number, t: number) => {
      const list = paints.filter((color) => contrastRatio(color, pale) >= ratio);
      return list.length > 0 ? list : [lerpColor(dark, light, t)];
    };
    // The second side is a deep, clear colour; the squares take another one, softened
    const sides = against(2, 0.35).sort((a, b) => onWhite(b) - onWhite(a));
    const second = night && clear.length > 2 ? nearestHue(sides, colorPick < 0.5 ? 8 : 215) : sides[Math.floor(colorPick * Math.min(3, sides.length))];
    const others = withoutColor(against(1.45, 0.5), second);
    const field = nearestHue(others, colorPick < 0.5 ? 150 : 40);
    const squareLight = lerpColor(lerpColor(pale, field, 0.24), dark, night ? 0.12 : 0.02);
    const squareDark = lerpColor(field, contrastRatio(field, second) < 2.2 ? light : dark, 0.3);
    const rim = lerpColor(nearestHue(withoutColor(others, field), 20), dark, 0.35);
    const mark = contrastingColor(squareDark, [nearestHue(paints, 45), pale, ink], 1.15);
    const wood = (base: string, lw: number, fine: boolean): Wood => ({
      base,
      lit: lerpColor(base, '#ffffff', 0.5),
      shade: lerpColor(base, ink, base === pale ? 0.24 : 0.36),
      ink,
      hollow: lerpColor(base, ink, 0.55),
      lw,
      fine,
    });

    // ── The table plane ──
    const turn = 0.42 + turnPick * 0.24;
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const shiftU = (sidePick < 0.5 ? 1 : -1) * (0.9 + moveX * 0.9);
    const shiftV = (moveY - 0.5) * 1.6;
    /** From squares on the table to the picture. */
    const flat = (u: number, v: number): [number, number] => {
      const [x, y] = [(u + shiftU) * SQUARE, (v + shiftV) * SQUARE];
      return [x * c - y * s, (x * s + y * c) * SQUASH];
    };
    const quad = (u0: number, v0: number, u1: number, v1: number, down = 0) => {
      const corners = [flat(u0, v0), flat(u1, v0), flat(u1, v1), flat(u0, v1)];
      corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y + down) : ctx.moveTo(x, y + down)));
      ctx.closePath();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const reach = Math.hypot(width / unit / 2, height / unit / 2 / SQUASH) / SQUARE + 3;
    const boards = Math.ceil(reach / PITCH) + 1;
    const thin = 1 / unit;

    // Planks with a little grain
    const plank = 2.03;
    const planks = Math.ceil(reach / plank) + 1;
    ctx.beginPath();
    for (let i = -planks; i <= planks; i++) {
      const v = i * plank - shiftV;
      const [a, b] = [flat(-reach - shiftU, v), flat(reach - shiftU, v)];
      ctx.moveTo(...a);
      ctx.lineTo(...b);
    }
    ctx.strokeStyle = lerpColor(bg, night ? light : dark, 0.2);
    ctx.lineWidth = Math.max(0.004, thin);
    ctx.stroke();
    ctx.beginPath();
    for (let i = -planks; i <= planks; i++) {
      for (let k = Math.floor(-reach / 5) - 1; k <= reach / 5; k++) {
        const random = place(1, i, k);
        for (let n = 0; n < 3; n++) {
          const [u, v, l] = [(k + random()) * 5 - shiftU, (i + 0.12 + random() * 0.76) * plank - shiftV, 0.8 + random() * 2.2];
          const [x, y] = flat(u, v);
          if (!seen(x, y, l * SQUARE)) continue;
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(...flat(u + l / 2, v + 0.12), ...flat(u + l, v));
        }
      }
    }
    ctx.strokeStyle = lerpColor(bg, night ? light : dark, 0.11);
    ctx.stroke();

    const onTable: Placed[] = [];
    const targets: { u: number; v: number; from: Placed }[] = [];
    const frames: [number, number][] = [];
    for (let m = -boards; m <= boards; m++) {
      for (let n = -boards; n <= boards; n++) {
        const [cu, cv] = [m * PITCH, n * PITCH];
        if (!seen(...flat(cu, cv), 9 * SQUARE)) continue;
        frames.push([cu, cv]);
        const random = place(2, m, n);
        const rows = POSITIONS[Math.floor(random() * POSITIONS.length)].split('/');
        const [flipU, flipV] = [random() < 0.5, random() < 0.5];
        const placed: (Placed & { rank: number })[] = [];
        rows.forEach((row, y) => {
          let x = 0;
          for (const letter of row) {
            if (/\d/.test(letter)) {
              x += Number(letter);
              continue;
            }
            const kind = letter.toLowerCase() as Kind;
            const own = place(3, m * 64 + x, n * 64 + y);
            placed.push({
              kind,
              white: letter !== kind,
              u: cu + (flipU ? 7 - x : x) - 3.5 + (own() - 0.5) * 0.12,
              v: cv + (flipV ? 7 - y : y) - 3.5 + (own() - 0.5) * 0.12,
              lift: 0,
              face: own() < 0.5 ? 1 : -1,
              // Pawns leave first, kings and queens never do
              rank: 'kq'.includes(kind) ? 0 : own() * (kind === 'p' ? 1 : 0.8),
            });
            x++;
          }
        });
        // The knight nearest to the middle of the picture side of the board jumps
        const middle = [cu - shiftU * 0.6, cv - shiftV * 0.6];
        const jumper = placed.filter((piece) => piece.kind === 'n').sort((a, b) => Math.hypot(a.u - middle[0], a.v - middle[1]) - Math.hypot(b.u - middle[0], b.v - middle[1]))[0];
        jumper.rank = 0;
        const taken = placed.filter((piece) => piece.rank >= crowding);
        const standing = placed.filter((piece) => piece.rank < crowding);
        const moves = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]
          .map(([du, dv]) => ({ u: jumper.u + du, v: jumper.v + dv }))
          .filter(({ u, v }) => Math.abs(u - cu) < 3.8 && Math.abs(v - cv) < 3.8 && !placed.some((piece) => piece !== jumper && Math.hypot(piece.u - u, piece.v - v) < 0.6))
          .sort((a, b) => Math.abs(flat(b.u, b.v)[0] - flat(jumper.u, jumper.v)[0]) - Math.abs(flat(a.u, a.v)[0] - flat(jumper.u, jumper.v)[0]));
        if (moves.length > 0) {
          const target = moves[0];
          const [fromX, toX] = [flat(jumper.u, jumper.v)[0], flat(target.u, target.v)[0]];
          jumper.face = toX < fromX ? 1 : -1;
          jumper.lift = 0.42;
          targets.push({ u: Math.round(target.u - cu - 0.5) + 0.5 + cu, v: Math.round(target.v - cv - 0.5) + 0.5 + cv, from: jumper });
        }
        onTable.push(...standing);
        // Taken pieces wait on both sides of the board
        const captured: { kind: Kind; white: boolean }[] = [
          ...taken,
          ...(['p', 'n', 'p', 'b', 'p', 'r'] as Kind[]).map((kind, i) => ({ kind, white: i % 2 === 0 })),
        ];
        captured.slice(0, 20).forEach(({ kind, white }, i) => {
          const own = place(4, m * 64 + i, n);
          const edge = i % 4;
          const along = -3.4 + Math.floor(i / 4) * 1.75 + (edge % 2) * 0.6 + (own() - 0.5) * 0.4;
          // The next board's pieces share the table, so only two sides get a second row
          const out = edge < 2 ? 5.25 + (Math.floor(i / 4) % 2) * 0.86 : -5.25;
          const falls = own() < 0.72;
          onTable.push({
            kind,
            white,
            u: cu + (edge % 2 ? along : out),
            v: cv + (edge % 2 ? out : along),
            lift: 0,
            face: own() < 0.5 ? 1 : -1,
            fallen: falls ? own() * TAU : undefined,
          });
        });
      }
    }

    // ── Boards ──
    const half = 4 + RIM;
    const [sunX, sunY] = [0.93, 0.36];
    ctx.beginPath();
    for (const [cu, cv] of frames) {
      ctx.save();
      ctx.translate(0.03, 0.055);
      quad(cu - half, cv - half, cu + half, cv + half);
      ctx.restore();
    }
    ctx.globalAlpha = night ? 0.55 : 0.28;
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.globalAlpha = 1;
    const layer = (color: string, trace: (cu: number, cv: number) => void, outline = 0) => {
      ctx.beginPath();
      for (const [cu, cv] of frames) trace(cu, cv);
      ctx.fillStyle = color;
      ctx.fill();
      if (!outline) return;
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.max(outline, thin);
      ctx.stroke();
    };
    const thick = 0.034;
    layer(lerpColor(rim, ink, 0.45), (cu, cv) => {
      quad(cu - half, cv - half, cu + half, cv + half, thick);
      const [a, b, d] = [flat(cu + half, cv - half), flat(cu + half, cv + half), flat(cu - half, cv + half)];
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.lineTo(...d);
      ctx.lineTo(d[0], d[1] + thick);
      ctx.lineTo(b[0], b[1] + thick);
      ctx.lineTo(a[0], a[1] + thick);
      ctx.closePath();
    }, 0.005);
    layer(rim, (cu, cv) => quad(cu - half, cv - half, cu + half, cv + half), 0.005);
    layer(lerpColor(rim, pale, 0.45), (cu, cv) => quad(cu - 4.12, cv - 4.12, cu + 4.12, cv + 4.12));
    layer(squareLight, (cu, cv) => quad(cu - 4, cv - 4, cu + 4, cv + 4));
    layer(squareDark, (cu, cv) => {
      for (let x = 0; x < 8; x++) for (let y = (x + 1) % 2; y < 8; y += 2) quad(cu + x - 4, cv + y - 4, cu + x - 3, cv + y - 3);
    });
    for (const { u, v } of targets) {
      ctx.beginPath();
      const [x, y] = flat(u, v);
      ctx.ellipse(x, y, SQUARE * 0.38, SQUARE * 0.38 * SQUASH, 0, 0, TAU);
      ctx.strokeStyle = mark;
      ctx.lineWidth = Math.max(0.011, thin * 1.4);
      ctx.stroke();
    }

    // ── Shadows, all in one path so that they do not add up ──
    const size = SQUARE * pieceSize;
    const visible = onTable
      .map((piece) => {
        const [x, y] = flat(piece.u, piece.v);
        return { ...piece, x, y };
      })
      .filter(({ x, y }) => seen(x, y, size * 3.4));
    ctx.beginPath();
    for (const { kind, x, y, lift, fallen } of visible) {
      const start = lift * shadows;
      if (fallen !== undefined) {
        ctx.moveTo(x + size * 0.75, y + size * 0.1);
        ctx.ellipse(x + size * 0.12, y + size * 0.1, size * 0.62, size * 0.28, Math.sin(fallen * 2) * 0.3, 0, TAU);
        continue;
      }
      // Seen from the sun a turned piece is a stack of discs, and so is its shadow
      for (const [z, r] of PROFILE[kind]) {
        const far = (z + start) * shadows * 1.05 * size;
        const [px, py, rx] = [x + sunX * far, y + sunY * far * SQUASH, Math.max(r, 0.08) * size];
        ctx.moveTo(px + rx, py);
        ctx.ellipse(px, py, rx, rx * SQUASH, 0, 0, TAU);
      }
    }
    ctx.globalAlpha = night ? 0.5 : 0.34;
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.globalAlpha = 1;

    // ── Pieces, back to front ──
    visible.sort((a, b) => a.y - b.y);
    const lw = Math.max(0.026, (thin * 0.9) / size);
    const woods = [wood(second, lw, size * unit > 26), wood(pale, lw, size * unit > 26)];
    for (const { kind, white, x, y, lift, face, fallen } of visible) {
      ctx.save();
      ctx.translate(x, y - lift * size * UPRIGHT);
      ctx.scale(size, size);
      if (fallen === undefined) DRAW[kind](ctx, woods[white ? 1 : 0], face);
      else lying(ctx, woods[white ? 1 : 0], kind, fallen);
      ctx.restore();
    }

    // The way of the jump
    ctx.beginPath();
    for (const { u, v, from } of targets) {
      const [ax, ay] = flat(from.u, from.v);
      const [bx, by] = flat(u, v);
      const top = Math.min(ay, by) - size * 2.3;
      for (let i = 0; i <= 11; i++) {
        const t = 0.1 + (i / 11) * 0.88;
        const start = ay - (from.lift + 1.5) * size * UPRIGHT;
        const [px, py] = [(1 - t) ** 2 * ax + 2 * t * (1 - t) * (ax + (bx - ax) * 0.75) + t * t * bx, (1 - t) ** 2 * start + 2 * t * (1 - t) * Math.min(top, start - size * 0.7) + t * t * by];
        const r = Math.max(0.0095, thin * 1.1);
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, TAU);
      }
    }
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(0.006, thin);
    ctx.stroke();
    ctx.fillStyle = mark;
    ctx.fill();
    ctx.restore();
  },
};
