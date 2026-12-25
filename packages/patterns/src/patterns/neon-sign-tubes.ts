import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, pictureTest, tossLayout, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'signSize', label: 'Sign Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.35, max: 1, step: 0.05, defaultValue: 0.7 },
  {
    type: 'select',
    key: 'wall',
    label: 'Wall',
    options: [
      { value: 0, label: 'Bricks' },
      { value: 1, label: 'Wooden panels' },
      { value: 2, label: 'Glazed tiles' },
    ],
    defaultValue: 0,
  },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;

// ── Glass tubes ─────────────────────────────────────────────────────────────

/**
 * Path of one tube in a box from -50 to 50. Commands: M, L (corners are bent like
 * heated glass), Q, C, and A for an arc: centre, two radii, start and end in degrees.
 */
interface Tube {
  /** Which of the sign's three colours this tube glows in. */
  tint: 0 | 1 | 2;
  path: string;
}

const PATHS = new Map<string, Point[]>();
const BEND = 3.4;

function tubePoints(path: string): Point[] {
  const known = PATHS.get(path);
  if (known) return known;
  const points: (Point & { corner?: boolean })[] = [];
  const at = () => points[points.length - 1];
  for (const [, command, rest] of path.matchAll(/([MLQCA])([^MLQCA]*)/g)) {
    const n = (rest.match(/-?[\d.]+/g) ?? []).map(Number);
    if (command === 'M' || command === 'L') {
      for (let i = 0; i < n.length; i += 2) points.push({ x: n[i], y: n[i + 1], corner: true });
    } else if (command === 'A') {
      const [cx, cy, rx, ry, from, to] = n;
      const steps = Math.max(6, Math.ceil(Math.abs(to - from) / 8));
      for (let i = 0; i <= steps; i++) {
        const angle = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
        points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
      }
    } else {
      for (let k = 0; k < n.length; k += command === 'Q' ? 4 : 6) {
        const p = at();
        const c = n.slice(k, k + 6);
        for (let i = 1; i <= 9; i++) {
          const [t, s] = [i / 9, 1 - i / 9];
          points.push(
            command === 'Q'
              ? { x: s * s * p.x + 2 * s * t * c[0] + t * t * c[2], y: s * s * p.y + 2 * s * t * c[1] + t * t * c[3] }
              : {
                  x: s ** 3 * p.x + 3 * s * s * t * c[0] + 3 * s * t * t * c[2] + t ** 3 * c[4],
                  y: s ** 3 * p.y + 3 * s * s * t * c[1] + 3 * s * t * t * c[3] + t ** 3 * c[5],
                },
          );
        }
      }
    }
  }
  const bent = points.flatMap((point, i): Point[] => {
    const [before, after] = [points[i - 1], points[i + 1]];
    if (!point.corner || !before || !after) return [point];
    const [a, b] = [Math.hypot(before.x - point.x, before.y - point.y), Math.hypot(after.x - point.x, after.y - point.y)];
    const cut = Math.min(BEND, a / 2, b / 2);
    if (cut < 0.2) return [point];
    const from = { x: point.x + ((before.x - point.x) / a) * cut, y: point.y + ((before.y - point.y) / a) * cut };
    const to = { x: point.x + ((after.x - point.x) / b) * cut, y: point.y + ((after.y - point.y) / b) * cut };
    return [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      x: (1 - t) ** 2 * from.x + 2 * t * (1 - t) * point.x + t * t * to.x,
      y: (1 - t) ** 2 * from.y + 2 * t * (1 - t) * point.y + t * t * to.y,
    }));
  });
  PATHS.set(path, bent);
  return bent;
}

function starPath(cx: number, cy: number, outer: number, inner: number, turn = 0): string {
  const corners = Array.from({ length: 11 }, (_, i) => {
    // Starts and ends beside a notch, so the two tube ends sit next to each other.
    const angle = ((-54 + i * 36 + turn) * Math.PI) / 180;
    const r = i % 2 === 0 ? inner : outer;
    return `${(cx + Math.cos(angle) * r + (i === 10 ? -1.6 : i === 0 ? 1.6 : 0)).toFixed(2)} ${(cy + Math.sin(angle) * r).toFixed(2)}`;
  });
  return `M${corners[0]} L${corners.slice(1).join(' ')}`;
}

const t = (tint: 0 | 1 | 2, ...paths: string[]): Tube[] => paths.map((path) => ({ tint, path }));

interface Sign {
  /** Hues for the three tints. Without one the colour is free. */
  hues: readonly (number | undefined)[];
  tubes: readonly Tube[];
}

const SIGNS: readonly Sign[] = [
  {
    // Arrow with running chevrons
    hues: [undefined, undefined, undefined],
    tubes: [
      ...t(0, 'M-47 9 L-47 -14 L8 -14 L8 -35 L48 0 L8 35 L8 14 L-43 14'),
      ...t(1, 'M-37 -5.5 L-30 0 L-37 5.5', 'M-24 -5.5 L-17 0 L-24 5.5', 'M-11 -5.5 L-4 0 L-11 5.5', 'M2 -5.5 L9 0 L2 5.5'),
      ...t(2, 'M17 -16 L35 0 L17 16'),
    ],
  },
  {
    // Cocktail with a cherry on a stick
    hues: [undefined, undefined, 352],
    tubes: [
      ...t(0, 'M-3 9 L-37 -28 L37 -28 L3 9', 'M0 14 L0 40', 'M-20 46 Q-14 41 0 41 Q14 41 20 46'),
      ...t(1, 'M-25 -19 Q-17 -24 -9 -19 Q-1 -14 7 -19', 'M-12 -8 Q-5 -12 2 -8'),
      ...t(2, 'A15 -14 6.5 6.5 -60 270', 'M19 -21 L31 -46'),
      ...t(1, 'A-14 -39 3.4 3.4 100 430', 'A1 -45 2.6 2.6 100 430'),
    ],
  },
  {
    // Cactus in bloom
    hues: [135, 40, 340],
    tubes: [
      ...t(
        0,
        'M-10 41 L-10 15 L-22 15 Q-34 15 -34 3 L-34 -8 Q-34 -15 -28 -15 Q-22 -15 -22 -8 L-22 3 L-10 3 L-10 -26 Q-10 -38 0 -38 Q10 -38 10 -26 L10 9 L22 9 L22 -4 Q22 -11 28 -11 Q34 -11 34 -4 L34 9 Q34 21 22 21 L10 21 L10 41',
      ),
      ...t(1, 'M0 -26 L0 -14', 'M0 -4 L0 8', 'M0 18 L0 30', 'M-38 47 L38 47'),
      ...t(2, 'M0 -41 Q-13 -43 -11 -52 Q-5 -51 0 -45 Q5 -51 11 -52 Q13 -43 2 -41'),
    ],
  },
  {
    // Moon and stars
    hues: [50, 200, undefined],
    tubes: [
      ...t(0, 'A0 0 45 45 -58 -300 A19 0 38 38 92 266'),
      ...t(1, starPath(20, -5, 17, 7.4)),
      ...t(2, starPath(37, 25, 9, 4)),
    ],
  },
  {
    // Lips
    hues: [352, 330, undefined],
    tubes: [
      ...t(0, 'M-47 -3 C-32 -14 -20 -31 -10 -29 Q-2 -27 0 -22 Q2 -27 10 -29 C20 -31 32 -14 47 -3', 'M46 3 C32 27 16 34 0 34 C-16 34 -32 27 -46 3'),
      ...t(1, 'M-35 -2 Q-15 -11 0 -6 Q15 -11 35 -2', 'M35 3 Q0 21 -35 3'),
      ...t(2, 'M-20 24 Q-10 28 0 27.5', 'M-17 -19 Q-12 -23 -8 -22'),
    ],
  },
  {
    // Bowling pin and ball
    hues: [undefined, 352, 215],
    tubes: [
      ...t(0, 'M-15 46 L-22 46 C-34 24 -33 8 -25 -8 C-19 -20 -26 -26 -24 -37 C-22 -49 -4 -49 -2 -37 C0 -26 -7 -20 -1 -8 C7 8 8 24 -4 46 L-10 46'),
      ...t(1, 'M-20 -20 L-6 -20', 'M-21 -13 L-5 -13'),
      ...t(2, 'A28 27 18 18 -70 280'),
      ...t(1, 'A24 19 2.2 2.2 0 300', 'A32 18 2.2 2.2 0 300', 'A29 26 2.2 2.2 0 300'),
      ...t(2, 'M16 -26 L24 -36', 'M20 -15 L34 -20', 'M18 -4 L30 -3'),
    ],
  },
  {
    // Double star with rays
    hues: [48, undefined, undefined],
    tubes: [
      ...t(0, starPath(0, 3, 46, 20)),
      ...t(1, starPath(0, 3, 28, 12)),
      ...t(2, 'M23 -29 L30 -38', 'M-23 -29 L-30 -38', 'M34 22 L45 26', 'M-34 22 L-45 26', 'M0 36 L0 47'),
    ],
  },
  {
    // Cherries
    hues: [352, 130, undefined],
    tubes: [
      ...t(0, 'A-22 25 18 18 -60 280', 'A21 30 16 16 -80 260'),
      ...t(1, 'M-19 3 C-15 -14 -4 -26 8 -40', 'M20 10 C21 -8 17 -24 11 -38', 'M8 -44 C-6 -58 -30 -48 -36 -32 C-20 -26 -2 -30 5 -42'),
      ...t(2, 'A-22 25 10.5 10.5 170 250', 'A21 30 9 9 170 250', 'M-1 -41 Q-14 -42 -24 -36'),
    ],
  },
  {
    // Coffee cup
    hues: [undefined, undefined, 28],
    tubes: [
      ...t(0, 'M-32 -8 L-28 20 Q-26 30 -16 30 L10 30 Q20 30 22 20 L26 -8 L-27 -8', 'M28 0 Q43 -2 42 9 Q41 20 25 19'),
      ...t(1, 'M-40 40 Q-3 48 36 40'),
      ...t(2, 'M-18 -17 C-26 -26 -10 -32 -18 -43', 'M-3 -17 C-11 -27 5 -34 -3 -46', 'M12 -17 C4 -26 20 -32 12 -43'),
      ...t(1, 'M-17 6 Q-3 12 12 6'),
    ],
  },
  {
    // Heart with a bolt
    hues: [340, 48, undefined],
    tubes: [
      ...t(0, 'M-3 42 C-26 24 -46 6 -44 -15 C-42 -36 -14 -42 0 -21 C14 -42 42 -36 44 -15 C46 6 26 24 3 42'),
      ...t(1, 'M6 -17 L-10 5 L4 5 L-5 24'),
      ...t(2, 'M-34 -11 C-33 -23 -23 -27 -14 -23', 'M34 -8 C32 6 24 14 15 22'),
    ],
  },
];

/** Little pieces between the signs. */
const PIECES: readonly Tube[][] = [
  t(0, starPath(0, 2, 44, 19)),
  t(0, 'M-6 38 C-34 16 -46 2 -40 -20 C-32 -40 -8 -34 0 -14 C8 -34 32 -40 40 -20 C46 2 34 16 6 38'),
  t(0, 'M12 -46 L-22 6 L4 6 L-12 46'),
  t(0, 'M-46 -10 Q-34 -34 -23 -10 Q-12 14 0 -10 Q12 -34 23 -10 Q34 14 46 -10', 'M-46 18 Q-34 -6 -23 18 Q-12 42 0 18 Q12 -6 23 18 Q34 42 46 18'),
  t(0, 'M-34 -34 L0 0 L-34 34', 'M2 -34 L36 0 L2 34'),
  t(0, 'M0 -46 L0 -16', 'M0 16 L0 46', 'M-46 0 L-16 0', 'M16 0 L46 0'),
];

/** Glass keeps the palette's hue but has to shine. Greys stay grey. */
function glassColor(color: string): string {
  const { h, s, l } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s < 18 ? s : Math.max(s, 74), Math.max(60, Math.min(80, l))));
}

function trace(ctx: Ctx, points: readonly Point[]) {
  points.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

/** Widths, in tube widths, and strengths of the strokes that make up the light around a tube. */
const SOFT_LIGHT = [[15, 0.017], [12.6, 0.02], [10.5, 0.023], [8.7, 0.027], [7.1, 0.032], [5.7, 0.038], [4.5, 0.046], [3.5, 0.056], [2.6, 0.068], [1.9, 0.08]];
const QUICK_LIGHT = [[9, 0.06], [5.5, 0.09], [3, 0.15]];

const WALL_TILE = 0.074;
const BRICK = { w: 0.128, h: 0.047 };
const PANEL = 0.15;

// scheme-mode: semantic — darkest palette colour is the wall, all other colours are gas in the tubes
export const neonSignTubes: PatternGenerator = {
  name: 'neon-sign-tubes',
  displayName: 'Neon Sign Tubes',
  description:
    'Bent glass neon signs on a dark bar wall: arrow, cocktail, cactus, moon, lips, bowling pin, cherries, coffee and star. Black tube ends, clips, a broken unlit piece and light on the bricks. Retro diner, nightlife.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const signSize = getParam(options, paramDefs, 'signSize');
    const glow = getParam(options, paramDefs, 'glow');
    const wallKind = getParam(options, paramDefs, 'wall');
    const granularity = getParam(options, paramDefs, 'granularity');
    const places = forkPlaces(rand);

    const all = [bg, ...fgColors];
    const brightness = (color: string) => contrastRatio(color, '#000000');
    const darkest = all.reduce((best, color) => (brightness(color) < brightness(best) ? color : best));
    const wall = lerpColor(darkest, '#000000', Math.max(0.12, Math.min(0.8, (brightness(darkest) - 1) * 0.28)));
    const gases = withoutColor(all, darkest).map(glassColor);
    const hot = gases.reduce((best, color) => (brightness(color) > brightness(best) ? color : best));

    const unit = Math.min(width, height) / granularity;
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.035,
      tiers: [
        { radius: 0.255 * signSize, jitter: 0.1 },
        { radius: 0.135 * signSize, jitter: 0.12 },
        { radius: 0.05 * signSize, jitter: 0.2, fill: 0.55 },
      ],
    });

    // Pieces of a few pixels would only be specks.
    const signs = items.filter(({ r, tier }) => tier < 2 || r >= 4).map(({ x, y, r, tier, rand: own }) => {
      const [kindRoll, tilt, broken, brokenAt, a, b, c] = Array.from({ length: 7 }, own);
      const kind = Math.floor(kindRoll * SIGNS.length);
      const sign = SIGNS[kind];
      const tubes = tier === 2 ? PIECES[Math.floor(kindRoll * PIECES.length)] : sign.tubes;
      const free = gases[Math.floor(a * gases.length)];
      const second = withoutColor(gases, free);
      const other = second[Math.floor(b * second.length)];
      const third = withoutColor(second, other);
      const picks = [free, other, third[Math.floor(c * third.length)]];
      const hues = tier === 2 ? [undefined, undefined, undefined] : sign.hues;
      const colors = picks.map((color, i) => (hues[i] === undefined ? color : nearestHue(gases, hues[i])));
      if (colors[1] === colors[0]) colors[1] = withoutColor(picks, colors[0])[0];
      const flat = colors[0] === colors[1];
      if (flat) colors[1] = lerpColor(colors[0], hot, 0.5);
      const off = tier === 2 ? (broken < 0.12 ? 0 : -1) : broken < 0.72 ? 1 + Math.floor(brokenAt * (tubes.length - 1)) : -1;
      return { x, y, tier, scale: r / 50, angle: (tilt - 0.5) * (tier === 2 ? 1.1 : 0.3), tubes, colors, off };
    });
    const tubeWidth = (tier: number) => Math.max([0.0165, 0.0125, 0.0105][tier] * unit * Math.sqrt(signSize), 2.1);

    const enter = (sign: (typeof signs)[number]) => {
      ctx.save();
      ctx.translate(sign.x, sign.y);
      ctx.rotate(sign.angle);
      ctx.scale(sign.scale, sign.scale);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    };

    const inPicture = pictureTest({ width, height }, { unit: 1 });

    // ── Wall and the light that falls on it
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';
    for (const sign of signs) {
      const reach = sign.scale * 50 * 1.75;
      if (!inPicture(sign.x - width / 2, sign.y - height / 2, reach)) continue;
      const pool = ctx.createRadialGradient(sign.x, sign.y, 0, sign.x, sign.y, reach);
      const lamp = lerpColor(sign.colors[0], sign.colors[1], 0.3);
      pool.addColorStop(0, withAlpha(lamp, 0.27 * glow));
      pool.addColorStop(0.5, withAlpha(lamp, 0.12 * glow));
      pool.addColorStop(1, withAlpha(lamp, 0));
      ctx.fillStyle = pool;
      ctx.fillRect(sign.x - reach, sign.y - reach, reach * 2, reach * 2);
      enter(sign);
      const w = tubeWidth(sign.tier) / sign.scale;
      for (const [wide, alpha] of tubeWidth(sign.tier) >= 4 ? SOFT_LIGHT : QUICK_LIGHT) {
        ctx.lineWidth = w * wide;
        for (const tint of [0, 1, 2]) {
          ctx.strokeStyle = withAlpha(sign.colors[tint], alpha * glow);
          ctx.beginPath();
          sign.tubes.forEach((tube, i) => {
            if (tube.tint === tint && i !== sign.off) trace(ctx, tubePoints(tube.path));
          });
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'source-over';

    // The wall's relief lies over the light, so the light seems to fall on it.
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    const joint = withAlpha(lerpColor(wall, '#000000', 0.7), 0.62);
    const rim = withAlpha(hot, 0.055);
    const shades = [0, 0.09, 0.18, 0.3].map((alpha) => withAlpha(lerpColor(wall, '#000000', 0.6), alpha));
    const rects = (w: number, h: number, offset: (row: number) => number, gap: number, draw: (x: number, y: number, random: Rand) => void) => {
      const rows = Math.ceil(reachY / h) + 1;
      const cols = Math.ceil(reachX / w) + 2;
      const line = Math.max(gap, 0.7 / unit);
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) draw(col * w + offset(row), row * h, places(wallKind, row, col));
        ctx.fillStyle = joint;
        ctx.fillRect(-reachX, row * h - line / 2, reachX * 2, line);
        for (let col = -cols; col <= cols; col++) ctx.fillRect(col * w + offset(row) - line / 2, row * h, line, h);
      }
    };
    // Bricks and tiles too small to see become larger.
    const coarse = unit < 80 ? 4 : unit < 200 ? 2 : 1;
    if (wallKind === 1) {
      const count = Math.ceil(reachX / PANEL) + 1;
      for (let i = -count; i <= count; i++) {
        const random = places(1, i);
        ctx.fillStyle = shades[Math.floor(random() * shades.length)];
        ctx.fillRect(i * PANEL, -reachY, PANEL, reachY * 2);
        ctx.strokeStyle = withAlpha(lerpColor(wall, '#000000', 0.6), 0.3);
        ctx.lineWidth = Math.max(0.0028, 0.6 / unit);
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          const x = (i + 0.14 + k * 0.23 + random() * 0.06) * PANEL;
          const bend = (random() - 0.5) * 0.05;
          const step = 0.5;
          const first = Math.floor(-reachY / step) - 1;
          ctx.moveTo(x, first * step);
          for (let y = first; y * step < reachY + step; y++) ctx.quadraticCurveTo(x + bend * (y % 2 ? 1 : -1), (y + 0.5) * step, x, (y + 1) * step);
        }
        ctx.stroke();
        ctx.fillStyle = joint;
        ctx.fillRect(i * PANEL - 0.004, -reachY, 0.008, reachY * 2);
        ctx.fillStyle = rim;
        ctx.fillRect(i * PANEL + 0.004, -reachY, 0.004, reachY * 2);
      }
    } else if (wallKind === 2) {
      const side = WALL_TILE * coarse;
      rects(side, side, () => 0, 0.005, (x, y, random) => {
        ctx.fillStyle = shades[Math.floor(random() * 3)];
        ctx.fillRect(x, y, side, side);
        ctx.fillStyle = withAlpha(hot, 0.05 + random() * 0.06);
        ctx.beginPath();
        ctx.moveTo(x + side * 0.14, y + side * 0.14);
        ctx.lineTo(x + side * 0.52, y + side * 0.14);
        ctx.lineTo(x + side * 0.14, y + side * 0.52);
        ctx.fill();
      });
    } else {
      const [w, h] = [BRICK.w * coarse, BRICK.h * coarse];
      rects(w, h, (row) => ((row % 2) * w) / 2, 0.0062, (x, y, random) => {
        ctx.fillStyle = shades[Math.floor(random() ** 1.6 * shades.length)];
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = rim;
        ctx.fillRect(x + 0.005, y + 0.003, w - 0.01, 0.0045);
      });
    }
    ctx.restore();

    // ── Tubes
    const black = lerpColor(wall, '#000000', 0.55);
    const metal = lerpColor(wall, hot, 0.42);
    for (const sign of signs) {
      if (!inPicture(sign.x - width / 2, sign.y - height / 2, sign.scale * 62)) continue;
      enter(sign);
      const w = tubeWidth(sign.tier) / sign.scale;
      const fine = tubeWidth(sign.tier) >= 4;
      const lines = sign.tubes.map((tube) => tubePoints(tube.path));
      if (fine && sign.tier < 2) {
        // Cable from each piece to the next one.
        ctx.strokeStyle = black;
        ctx.lineWidth = w * 0.36;
        ctx.beginPath();
        for (let i = 0; i + 1 < lines.length; i++) {
          const [from, to] = [lines[i][lines[i].length - 1], lines[i + 1][0]];
          const reach = Math.hypot(to.x - from.x, to.y - from.y);
          if (reach > 34) continue;
          const sag = 3 + reach * 0.16;
          ctx.moveTo(from.x, from.y);
          ctx.quadraticCurveTo((from.x + to.x) / 2, (from.y + to.y) / 2 + sag, to.x, to.y);
        }
        ctx.stroke();
      }
      lines.forEach((line, i) => {
        const lit = i !== sign.off;
        const color = sign.colors[sign.tubes[i].tint];
        const layers: [string, number][] = lit
          ? [[lerpColor(color, wall, 0.25), 1.16], [color, 0.92], [lerpColor(color, '#ffffff', 0.72), 0.4]]
          : [[black, 1.2], [lerpColor(wall, color, 0.34), 0.86], [lerpColor(wall, color, 0.6), 0.16]];
        for (const [stroke, share] of layers) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = w * share;
          ctx.beginPath();
          trace(ctx, line);
          ctx.stroke();
        }
        if (!fine) return;
        const lengths = [0];
        for (let k = 1; k < line.length; k++) lengths.push(lengths[k - 1] + Math.hypot(line[k].x - line[k - 1].x, line[k].y - line[k - 1].y));
        const total = lengths[line.length - 1];
        // Painted ends with a metal ferrule, and clips that hold the glass.
        const cap = Math.min(w * 0.75, total * 0.045);
        const ferrule = cap + Math.min(w * 0.27, total * 0.02);
        for (const [end, next] of [[line[0], line[1]], [line[line.length - 1], line[line.length - 2]]]) {
          const d = Math.hypot(next.x - end.x, next.y - end.y) || 1;
          const [ux, uy] = [(next.x - end.x) / d, (next.y - end.y) / d];
          ctx.lineCap = 'butt';
          ctx.strokeStyle = black;
          ctx.lineWidth = w * 1.34;
          ctx.beginPath();
          ctx.moveTo(end.x - ux * w * 0.62, end.y - uy * w * 0.62);
          ctx.lineTo(end.x + ux * cap, end.y + uy * cap);
          ctx.stroke();
          ctx.strokeStyle = metal;
          ctx.lineWidth = w * 1.34;
          ctx.beginPath();
          ctx.moveTo(end.x + ux * cap, end.y + uy * cap);
          ctx.lineTo(end.x + ux * ferrule, end.y + uy * ferrule);
          ctx.stroke();
          ctx.lineCap = 'round';
        }
        const clips = sign.tier === 2 ? 0 : Math.min(5, Math.floor(total / 34));
        ctx.lineCap = 'butt';
        for (let c = 0; c < clips; c++) {
          const want = ((c + 0.5) / clips) * total;
          const k = Math.max(1, lengths.findIndex((length) => length >= want));
          const [p, q] = [line[k - 1], line[k]];
          const d = lengths[k] - lengths[k - 1] || 1;
          const share = (want - lengths[k - 1]) / d;
          const [ux, uy] = [(q.x - p.x) / d, (q.y - p.y) / d];
          const [x, y] = [p.x + (q.x - p.x) * share, p.y + (q.y - p.y) * share];
          for (const [color2, thick, long] of [[black, 0.62, 1.15], [metal, 0.3, 1.02]] as const) {
            ctx.strokeStyle = color2;
            ctx.lineWidth = w * thick;
            ctx.beginPath();
            ctx.moveTo(x + uy * w * long, y - ux * w * long);
            ctx.lineTo(x - uy * w * long, y + ux * w * long);
            ctx.stroke();
          }
        }
        ctx.lineCap = 'round';
      });
      ctx.restore();
    }
  },
};
