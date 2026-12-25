import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

/**
 * Domino orientation labels. The label is also the slide direction, which is what
 * drives the whole shuffle: N/S are horizontal dominoes moving up/down, W/E are
 * vertical dominoes moving left/right. Screen axes (y grows downward).
 */
const N = 0;
const S = 1;
const W = 2;
const E = 3;

type Label = typeof N | typeof S | typeof W | typeof E;
/** A domino, addressed by the cell at its top-left. N/S cover (x,y)+(x+1,y); W/E cover (x,y)+(x,y+1). */
type Domino = { x: number; y: number; label: Label };

const isHorizontal = (label: Label): boolean => label === N || label === S;

/** Order is capped here — order n carries 2n(n+1) cells, so the cost is quadratic. */
const MAX_ORDER = 64;
/** Below roughly this order the arctic circle has too few dominoes to resolve as a boundary. */
const MIN_ORDER = 24;
/** Order at granularity 1; the granularity range spans it out to both limits above. */
const BASE_ORDER = 44;

/** Cell (i,j) spans [i,i+1]x[j,j+1]; the Aztec diamond of order n holds it iff this is within n. */
const inDiamond = (i: number, j: number, n: number): boolean =>
  Math.abs(i + 0.5) + Math.abs(j + 0.5) <= n;

/** Pack a cell coordinate into one integer key. Coordinates stay within +/-(MAX_ORDER+2). */
const cellKey = (i: number, j: number): number => (i + 128) * 512 + (j + 128);

/**
 * One step of domino shuffling, carrying a tiling of the order-k diamond to a uniformly
 * random tiling of the order-(k+1) diamond.
 */
function shuffleStep(dominoes: Domino[], k: number, rand: () => number): Domino[] {
  // (1) DESTRUCTION — drop pairs that are about to move into each other. Only two
  // arrangements can collide: an S with an N directly below it, and an E with a W
  // directly right of it. Every other adjacency moves apart.
  const anchored = new Map<number, Domino>();
  for (const d of dominoes) anchored.set(cellKey(d.x, d.y), d);
  const doomed = new Set<Domino>();
  for (const d of dominoes) {
    if (d.label === S) {
      const other = anchored.get(cellKey(d.x, d.y + 1));
      if (other && other.label === N) {
        doomed.add(d);
        doomed.add(other);
      }
    } else if (d.label === E) {
      const other = anchored.get(cellKey(d.x + 1, d.y));
      if (other && other.label === W) {
        doomed.add(d);
        doomed.add(other);
      }
    }
  }
  const out = dominoes.filter((d) => !doomed.has(d));

  // (2) SLIDING — every survivor advances one cell along its own label.
  for (const d of out) {
    if (d.label === N) d.y -= 1;
    else if (d.label === S) d.y += 1;
    else if (d.label === W) d.x -= 1;
    else d.x += 1;
  }

  // (3) CREATION — the vacancies left in the order-(k+1) diamond are exactly a disjoint
  // union of 2x2 blocks, so a row-major scan meets each block at its top-left corner
  // first. Each block takes a fresh fair coin: heads lays N above S, tails W beside E.
  const n = k + 1;
  const filled = new Set<number>();
  for (const d of out) {
    filled.add(cellKey(d.x, d.y));
    if (isHorizontal(d.label)) filled.add(cellKey(d.x + 1, d.y));
    else filled.add(cellKey(d.x, d.y + 1));
  }
  for (let j = -n; j < n; j++) {
    for (let i = -n; i < n; i++) {
      if (!inDiamond(i, j, n) || filled.has(cellKey(i, j))) continue;
      const blockFree =
        inDiamond(i + 1, j, n) &&
        inDiamond(i, j + 1, n) &&
        inDiamond(i + 1, j + 1, n) &&
        !filled.has(cellKey(i + 1, j)) &&
        !filled.has(cellKey(i, j + 1)) &&
        !filled.has(cellKey(i + 1, j + 1));
      if (!blockFree) continue;
      if (rand() < 0.5) {
        out.push({ x: i, y: j, label: N }, { x: i, y: j + 1, label: S });
      } else {
        out.push({ x: i, y: j, label: W }, { x: i + 1, y: j, label: E });
      }
      filled.add(cellKey(i, j));
      filled.add(cellKey(i + 1, j));
      filled.add(cellKey(i, j + 1));
      filled.add(cellKey(i + 1, j + 1));
    }
  }
  return out;
}

/** Builds a uniformly random domino tiling of the Aztec diamond of the given order. */
export function buildAztecTiling(order: number, rand: () => number): Domino[] {
  // Order 1 is the central 2x2, taking one fair coin.
  let dominoes: Domino[] =
    rand() < 0.5
      ? [
          { x: -1, y: -1, label: N },
          { x: -1, y: 0, label: S },
        ]
      : [
          { x: -1, y: -1, label: W },
          { x: 0, y: -1, label: E },
        ];
  for (let k = 1; k < order; k++) dominoes = shuffleStep(dominoes, k, rand);
  return dominoes;
}

const paramDefs: ParamDef[] = [
  {
    type: 'select',
    key: 'toneMode',
    label: 'Colouring',
    options: [
      { value: 0, label: '4-tone (one per orientation)' },
      { value: 1, label: '2-tone (horizontal / vertical)' },
    ],
    defaultValue: 0,
  },
  {
    type: 'select',
    key: 'framing',
    label: 'Framing',
    options: [
      { value: 0, label: 'Diamond (axis-aligned)' },
      { value: 1, label: 'Square (rotated 45°)' },
    ],
    defaultValue: 1,
  },
  {
    // Fraction of a cell, not pixels — the joint has to shrink with the domino or it
    // swamps the fill at high order (at 64 the dominoes are only a few pixels wide).
    // Capped where it still reads as a joint: past ~0.15 the stroke eats enough of every
    // domino to wash the four regions toward the background.
    type: 'slider',
    key: 'jointWidth',
    label: 'Joint Width',
    min: 0,
    max: 0.14,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    // Kept low on purpose: the four frozen regions have to read as SOLID single tones for
    // the phase transition to be legible, and jitter mottles them.
    type: 'slider',
    key: 'tintJitter',
    label: 'Tint Jitter',
    min: 0,
    max: 0.12,
    step: 0.01,
    defaultValue: 0.06,
  },
  colorOffsetParam(),
  // Granularity sets the diamond order (order = BASE_ORDER / granularity), this pattern's
  // only scale knob. Range is deliberately narrower than the canonical 0.2–5 and chosen to
  // span exactly MIN_ORDER..MAX_ORDER: above the cap the cost is quadratic for detail no
  // longer resolvable, and the arctic circle is an asymptotic effect that stops reading as
  // a boundary below ~24 — which is the entire subject of the pattern.
  granularityParam({ label: 'Domino Scale', min: 0.7, max: 1.8, step: 0.05 }),
];

/**
 * Aztec Diamond Domino Shuffle — a uniformly random domino tiling of an Aztec diamond,
 * each domino coloured by its orientation.
 *
 * Sampled by the Elkies–Kuperberg–Larsen–Propp shuffling algorithm: the tiling is grown
 * one order at a time by destroying colliding pairs, sliding every survivor along its own
 * orientation, and dealing a fresh fair coin into each 2x2 vacancy. The result is a draw
 * from the uniform measure on an exponentially large set of tilings (order 64 has 2^2080).
 *
 * The picture that emerges is the arctic-circle phase transition: four solid
 * single-orientation brick regions freeze into the corners while an inscribed disc stays
 * disordered, mixing all four orientations. The circle is never drawn — it is only where
 * the order stops.
 */
// scheme-mode: indexed — one fg colour per orientation label, bg for the joints
export const aztecDiamondShuffle: PatternGenerator = {
  name: 'aztec-diamond-shuffle',
  displayName: 'Aztec Diamond Domino Shuffle',
  description: 'Random domino tiling coloured by orientation — frozen corners ring a churning arctic disc',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const toneMode = Math.round(getParam(options, paramDefs, 'toneMode'));
    const rotated = Math.round(getParam(options, paramDefs, 'framing')) === 1;
    const jointWidth = getParam(options, paramDefs, 'jointWidth');
    const tintJitter = getParam(options, paramDefs, 'tintJitter');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const order = Math.max(MIN_ORDER, Math.min(MAX_ORDER, Math.round(BASE_ORDER / granularity)));
    const dominoes = buildAztecTiling(order, rand);

    // Diamond coordinates run [-order, order] on both axes and the tiling is centred on
    // the origin. Axis-aligned, the rhombus spans the full 2*order box; rotated 45° its
    // tips swing to the corners of an order*sqrt(2) square, which frames much tighter.
    const minDim = Math.min(width, height);
    const scale = rotated ? minDim / (order * Math.SQRT2) : minDim / (2 * order);

    // The orientation colouring IS the subject — the frozen corners only read as four
    // distinct regions if the four labels paint four distinct tones. When the palette has
    // enough hues, spread across them; when it collapses (e.g. a 2-colour scheme leaves a
    // single fg entry, under which every `fgColors[i % 1]` returns the same colour and the
    // arctic circle would vanish into one solid block), synthesize a luminance ramp from
    // the one base colour so the regions still separate against bg.
    const toneCount = toneMode === 1 ? 2 : 4;
    const toneIndex = (label: Label): number =>
      toneMode === 1 ? (isHorizontal(label) ? 0 : 1) : label;
    const paint = (label: Label): string => {
      const k = toneIndex(label);
      if (fgColors.length >= toneCount) {
        const step = toneMode === 1 ? 3 : 2;
        return fgColors[(colorOffset + k * step) % fgColors.length];
      }
      const base = fgColors[colorOffset % fgColors.length];
      // toneCount is 2 or 4, so k / (toneCount - 1) spreads k across [0, 1].
      return lerpColor(darken(base, 0.5), lighten(base, 0.5), k / (toneCount - 1));
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    if (rotated) ctx.rotate(Math.PI / 4);
    ctx.scale(scale, scale);
    // lineWidth rides the context scale, so quoting it in cell units is what keeps the
    // joint a constant fraction of a domino at every order.
    ctx.lineWidth = jointWidth;
    ctx.strokeStyle = bg;

    for (const d of dominoes) {
      const w = isHorizontal(d.label) ? 2 : 1;
      const h = isHorizontal(d.label) ? 1 : 2;
      // Drawn unconditionally so the stream does not shift when tintJitter is 0.
      const jitter = rand() * tintJitter;
      ctx.fillStyle = lerpColor(paint(d.label), bg, jitter);
      ctx.fillRect(d.x, d.y, w, h);
      if (jointWidth > 0) ctx.strokeRect(d.x, d.y, w, h);
    }

    ctx.restore();
  },
};
