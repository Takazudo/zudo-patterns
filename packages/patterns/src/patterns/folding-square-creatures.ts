import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folds', label: 'Folds (at most)', min: 2, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'creatures', label: 'Creatures', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

// ── Paper. Every creature is one square of side 1, and every fold carries one point exactly onto another. ─────────

/** From where to where, and whether the paper goes round the back */
type Fold = readonly [from: Dot, to: Dot, behind?: 1];
/** A point of the folded paper, and the place it had in the flat square */
interface Spot {
  now: Dot;
  flat: Dot;
}
interface Layer {
  spots: Spot[];
  front: boolean;
}

interface Creature {
  /** Lies on a corner */
  diamond?: true;
  /** Begins with the back of the paper up */
  turned?: true;
  folds: readonly Fold[];
  dots?: readonly Dot[];
}

const HALF_DIAGONAL = Math.SQRT1_2;
const [TOP, RIGHT, BOTTOM, LEFT]: Dot[] = [[0, -HALF_DIAGONAL], [HALF_DIAGONAL, 0], [0, HALF_DIAGONAL], [-HALF_DIAGONAL, 0]];
const [TOP_LEFT, TOP_RIGHT]: Dot[] = [[-0.5, -0.5], [0.5, -0.5]];
/** Where a corner lands when a side comes to lie on the diagonal */
const KITE = 1 - HALF_DIAGONAL;

const CREATURES: readonly Creature[] = [
  // Fox
  { diamond: true, turned: true, folds: [[TOP, [0, 0.48]], [LEFT, [-0.42, -0.2]], [RIGHT, [0.42, -0.2]]], dots: [[-0.13, 0.12], [0.13, 0.12], [0, 0.63]] },
  // Swan
  { diamond: true, turned: true, folds: [[TOP, [KITE, 0]], [BOTTOM, [KITE, 0]], [LEFT, [-0.2, -0.5], 1]], dots: [[-0.235, -0.39]] },
  // Tent
  { diamond: true, folds: [[BOTTOM, [0, -0.45]]] },
  // Whale
  { diamond: true, turned: true, folds: [[TOP, [KITE, 0.1]], [BOTTOM, [KITE, -0.1]], [LEFT, [-0.42, -0.36], 1]], dots: [[0.42, 0.05]] },
  // Owl
  { folds: [[TOP_LEFT, [-0.12, 0]], [TOP_RIGHT, [0.12, 0]]], dots: [[-0.18, -0.1], [0.18, -0.1]] },
  // Squirrel
  { diamond: true, turned: true, folds: [[BOTTOM, [0, -0.6]], [RIGHT, [0.3, -0.7]], [LEFT, [-0.45, -0.32]]], dots: [[-0.43, -0.23]] },
  // Dog
  { diamond: true, turned: true, folds: [[TOP, [0, 0.62]], [LEFT, [-0.42, 0.42]], [RIGHT, [0.42, 0.42]]], dots: [[-0.12, 0.2], [0.12, 0.2], [0, 0.61]] },
  // Duck
  { diamond: true, turned: true, folds: [[BOTTOM, [0, -0.5]], [LEFT, [-0.36, -0.48]]], dots: [[-0.35, -0.36]] },
  // Penguin
  { diamond: true, turned: true, folds: [[LEFT, [0, 0.12]], [RIGHT, [0, 0.12]], [TOP, [0.12, -0.34]]], dots: [[0.03, -0.4]] },
  // Bear
  { turned: true, folds: [[TOP_LEFT, [-0.28, -0.28]], [TOP_RIGHT, [0.28, -0.28]], [[0, 0.5], [0, 0.2]]], dots: [[-0.15, -0.04], [0.15, -0.04], [0, 0.13]] },
  // Bird
  { diamond: true, turned: true, folds: [[TOP, [0, 0.62]], [LEFT, [-0.5, -0.3]], [RIGHT, [-0.1, -0.5]]], dots: [[-0.44, -0.14]] },
  // House with its window
  { folds: [[TOP_LEFT, [0, 0]], [TOP_RIGHT, [0, 0]]], dots: [[0, 0.22]] },
  // Turtle
  { diamond: true, turned: true, folds: [[BOTTOM, [0, -0.42]], [LEFT, [-0.62, -0.26]], [RIGHT, [0.3, -0.05]]], dots: [[-0.57, -0.17]] },
  // Moth
  { diamond: true, turned: true, folds: [[BOTTOM, [0, -0.42]], [LEFT, [-0.3, 0.26]], [RIGHT, [0.3, 0.26]]], dots: [[0, -0.6]] },
  // Cat
  { diamond: true, folds: [[TOP, [0, 0.62]], [LEFT, [-0.48, -0.26], 1], [RIGHT, [0.48, -0.26], 1]], dots: [[-0.14, 0.09], [0.14, 0.09], [0, 0.26]] },
  // Mouse
  { diamond: true, turned: true, folds: [[BOTTOM, [0, -0.62]], [TOP, [-0.3, -0.12]]], dots: [[-0.46, -0.08]] },
  // Pig
  { turned: true, folds: [[TOP_LEFT, [-0.22, -0.16]], [TOP_RIGHT, [0.22, -0.16]], [[0, 0.5], [0, 0.1]]], dots: [[-0.17, -0.03], [0.17, -0.03]] },
  // Fish
  { diamond: true, turned: true, folds: [[LEFT, [0.05, 0]], [TOP, [-0.45, 0.1], 1], [BOTTOM, [-0.45, -0.1], 1]], dots: [[0.2, -0.04]] },
  // Ray
  { diamond: true, folds: [[BOTTOM, [0, 0.35]], [TOP, [0, -0.3]]], dots: [[-0.1, -0.34], [0.1, -0.34]] },
  // Swan with a beak
  { diamond: true, turned: true, folds: [[TOP, [KITE, 0]], [BOTTOM, [KITE, 0]], [LEFT, [-0.2, -0.5], 1], [[-0.2, -0.5], [-0.42, -0.36], 1]], dots: [[-0.262, -0.375]] },
  // Elephant with a trunk that swings
  { diamond: true, turned: true, folds: [[TOP, [0, 0.55]], [LEFT, [-0.26, 0.34]], [RIGHT, [0.26, 0.34]], [BOTTOM, [0.22, 0.44]]], dots: [[-0.12, 0.08], [0.12, 0.08]] },
];

function foldUp({ diamond, turned, folds }: Creature): Layer[] {
  const corners: Dot[] = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  let layers: Layer[] = [{ front: !turned, spots: corners.map((flat, i) => ({ now: diamond ? [TOP, RIGHT, BOTTOM, LEFT][i] : flat, flat })) }];
  for (const [from, to, behind] of folds) {
    const crease = between(from, to, 0.5);
    const far = Math.hypot(from[0] - to[0], from[1] - to[1]);
    const [nx, ny] = [(from[0] - to[0]) / far, (from[1] - to[1]) / far];
    // How far a point lies beyond the crease
    const beyond = ({ now }: Spot) => (now[0] - crease[0]) * nx + (now[1] - crease[1]) * ny;
    const [stay, move]: Layer[][] = [[], []];
    for (const { spots, front } of layers) {
      const [here, there]: Spot[][] = [[], []];
      spots.forEach((spot, i) => {
        const next = spots[(i + 1) % spots.length];
        const [a, b] = [beyond(spot), beyond(next)];
        (a > 1e-9 ? there : here).push(spot);
        if (a > 1e-9 === b > 1e-9) return;
        const cut: Spot = { now: between(spot.now, next.now, a / (a - b)), flat: between(spot.flat, next.flat, a / (a - b)) };
        here.push(cut);
        there.push(cut);
      });
      if (here.length > 2) stay.push({ spots: here, front });
      if (there.length > 2) move.unshift({ front: !front, spots: there.map((spot) => ({ flat: spot.flat, now: [spot.now[0] - 2 * beyond(spot) * nx, spot.now[1] - 2 * beyond(spot) * ny] })) });
    }
    layers = behind ? [...move, ...stay] : [...stay, ...move];
  }
  return layers;
}

// ── The table on which the squares lie ─────────

/** Left, top and side of the places in a block of 6 × 4: one giant, two large ones and small ones */
const PLACES: readonly (readonly [number, number, number])[] = [[0, 0, 3], [3, 0, 2], [4, 2, 2], [5, 0, 1], [5, 1, 1], [3, 2, 1], [3, 3, 1], [0, 3, 1], [1, 3, 1], [2, 3, 1]];
const [BLOCK_W, BLOCK_H] = [6, 4];

// scheme-mode: semantic — every square has one colour of the palette in two tones, front and back, on the background
export const foldingSquareCreatures: PatternGenerator = {
  name: 'folding-square-creatures',
  displayName: 'Folding Square Creatures',
  description:
    'One square of paper, folded once, twice or three times: a tent, an owl, a fox, a whale, a bird that thinks. Some have been unfolded and only the lines remember, and one square does not want to be anything.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const folds = getParam(options, paramDefs, 'folds');
    const share = getParam(options, paramDefs, 'creatures');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.215, 44);
    const [slideX, slideY, firstKind, firstHue, kindStep] = rolls(forkRand(rand), 5);
    const blockAt = forkPlaces(rand);

    const pool = CREATURES.map((creature) => ({ creature, layers: foldUp(creature) })).filter(({ creature }) => creature.folds.length <= folds);
    const stride = pick([1, 5, 11, 13], kindStep);
    const papers = (single ? (night ? [0.62, 0.86, 0.46] : [0.46, 0.24, 0.6]).map((by) => lerpColor(ink, pale, by)) : look.brights.filter((color) => contrastRatio(color, bg) > 1.45)).concat(night ? [] : [lerpColor(ink, bg, 0.12)]);
    const paperAt = (k: number) => papers[wrap(k + Math.floor(firstHue * papers.length), papers.length)];
    const dark = (color: string) => lightness(color) < Math.sqrt(lightness(ink) * lightness(pale));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // The giant stands beside the middle and never quite outside
    const [offX, offY] = [-1.5 + (slideX - 0.5) * 3.4, -1.5 + (slideY - 0.5) * 1.3];

    for (let row = Math.floor((-halfY - offY) / BLOCK_H); row <= Math.floor((halfY - offY) / BLOCK_H); row++) {
      const shift = offX + wrap(row, 2) * 3;
      for (let col = Math.floor((-halfX - shift) / BLOCK_W); col <= Math.floor((halfX - shift) / BLOCK_W); col++) {
        const own = blockAt(row, col);
        const refuses = 3 + Math.floor(own() * 7);
        const block = col + row * 3;
        PLACES.forEach(([left, top, side], i) => {
          const [roll, turn, lean, memory] = rolls(own, 4);
          const x = shift + col * BLOCK_W + left + side / 2;
          const y = offY + row * BLOCK_H + (wrap(col + row, 2) ? BLOCK_H - top - side : top) + side / 2;
          if (Math.abs(x) - side / 2 > halfX || Math.abs(y) - side / 2 > halfY) return;
          const color = paperAt(block * 3 + i * 2 + (i > 6 ? 1 : 0));
          const back = dark(color) ? lerpColor(color, pale, 0.58) : contrastRatio(lerpColor(color, pale, 0.6), color) > 1.45 && night ? lerpColor(color, pale, 0.6) : lerpColor(color, ink, 0.42);
          const { creature, layers } = pool[wrap((block * PLACES.length + i) * stride + Math.floor(firstKind * pool.length), pool.length)];
          const plain = i === refuses;
          const folded = i < 3 || (!plain && roll < share);

          ctx.save();
          ctx.translate(x, y);
          const size = side * squareSize * (creature.diamond && !plain ? 0.66 : 0.76);
          ctx.scale(turn < 0.5 ? -size : size, size);
          const hair = Math.max(0.011, 0.9 / (unit * size));
          const trace = (spots: readonly Dot[]) => {
            ctx.beginPath();
            for (const spot of spots) ctx.lineTo(...spot);
            ctx.closePath();
          };
          if (plain) {
            // Not a creature, and not going to be one
            ctx.rotate((lean - 0.5) * 0.5);
            ctx.fillStyle = color;
            ctx.fillRect(-0.42, -0.42, 0.84, 0.84);
          } else {
            const spread = (spot: Spot): Dot => (creature.diamond ? [(spot.flat[0] - spot.flat[1]) * HALF_DIAGONAL, (spot.flat[0] + spot.flat[1]) * HALF_DIAGONAL] : spot.flat);
            if (folded) {
              // The place that the whole square had taken
              ctx.fillStyle = lerpColor(bg, color, night ? 0.17 : 0.13);
              trace(creature.diamond ? [TOP, RIGHT, BOTTOM, LEFT] : [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]);
              ctx.fill();
            }
            ctx.lineJoin = 'round';
            for (const { spots, front } of layers) {
              const tone = folded ? (front ? color : back) : front === !creature.turned ? color : lerpColor(color, back, 0.2);
              trace(spots.map(folded ? ({ now }) => now : spread));
              ctx.fillStyle = tone;
              ctx.fill();
              ctx.lineWidth = hair;
              ctx.strokeStyle = folded ? lerpColor(tone, dark(tone) ? pale : ink, 0.28) : lerpColor(color, dark(color) ? pale : night ? bg : ink, 0.55 + memory * 0.2);
              ctx.stroke();
            }
            if (folded) {
              for (const [dx, dy] of creature.dots ?? []) {
                // A dot has the opposite tone of the paper under it
                const under = layers.filter(({ spots }) => inside(spots, dx, dy)).pop();
                const tone = under?.front ? color : back;
                ctx.fillStyle = contrastingColor(tone, [ink, pale]);
                ctx.beginPath();
                ctx.arc(dx, dy, Math.max(0.03, 1.1 / (unit * size)), 0, TAU);
                ctx.fill();
              }
            }
          }
          ctx.restore();
        });
      }
    }
    ctx.restore();
  },
};

function inside(spots: readonly Spot[], x: number, y: number): boolean {
  let within = false;
  spots.forEach(({ now: [ax, ay] }, i) => {
    const [bx, by] = spots[(i + 1) % spots.length].now;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) within = !within;
  });
  return within;
}
