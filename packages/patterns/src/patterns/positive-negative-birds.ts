import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'change', label: 'Change', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'flight', label: 'Flight', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const ease = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per half bird, when it is `share` of the picture's short side. Birds shrink
 * more slowly than the granularity grows and hardly below `smallest` pixels. The
 * backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

// A tile stands on its corner: top (0,-1), right (1,0), bottom (0,1), left (-1,0). Only the
// two upper edges are drawn by hand. Each lower edge is the opposite upper one, mirrored and
// moved by half a tile, so that the bird between four birds is the same bird looking back.
const BROW: readonly Dot[] = [[0, -1], [0.04, -0.83], [0.08, -0.66], [0.15, -0.5], [0.28, -0.37], [0.45, -0.33], [0.6, -0.42], [0.76, -0.41], [0.88, -0.32], [1.04, -0.24], [0.84, -0.18], [0.87, -0.07]];
const BACK: readonly Dot[] = [[-1, 0], [-0.8, -0.11], [-0.64, -0.1], [-0.52, -0.19], [-0.53, -0.38], [-0.52, -0.56], [-0.42, -0.76], [-0.24, -0.92]];
const BEAK = 9;

interface Corner {
  /** On the bird, and on the straight edge of the square */
  bird: Dot;
  square: Dot;
  sharp: boolean;
}
const EDGES: readonly Corner[] = (() => {
  const straight = (points: readonly Dot[], from: Dot, to: Dot) => points.map((bird, i): Corner => {
    const t = i / points.length;
    return { bird, square: [mix(from[0], to[0], t), mix(from[1], to[1], t)], sharp: i === 0 || (points === BROW && i === BEAK) };
  });
  const [brow, back] = [straight(BROW, [0, -1], [1, 0]), straight(BACK, [-1, 0], [0, -1])];
  const glide = (list: readonly Corner[], by: number) => list.map(({ bird, square, sharp }): Corner => ({ bird: [by - bird[0], bird[1] + 1], square: [by - square[0], square[1] + 1], sharp }));
  return [...brow, ...glide(brow, 1), ...glide(back, -1), ...back];
})();

/** The outline of one tile, where every point has changed as far as `change` says for its height */
function outline(ctx: Ctx, change: (y: number) => number) {
  const points = EDGES.map(({ bird, square, sharp }) => {
    const t = change(square[1]);
    return { x: mix(square[0], bird[0], t), y: mix(square[1], bird[1], t), sharp: sharp || t < 0.02 };
  });
  const n = points.length;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[wrapIndex(i + k, n)]);
    // No curve runs through a corner
    const [before, after] = [b.sharp ? b : a, c.sharp ? c : d];
    ctx.bezierCurveTo(b.x + (c.x - before.x) / 6, b.y + (c.y - before.y) / 6, c.x - (after.x - b.x) / 6, c.y - (after.y - b.y) / 6, c.x, c.y);
  }
  ctx.closePath();
}

// scheme-mode: semantic — a pale and a deep flat colour that take turns as ground, and one accent
export const positiveNegativeBirds: PatternGenerator = {
  name: 'positive-negative-birds',
  displayName: 'Positive Negative Birds',
  description:
    'Pale birds fly one way and dark birds the other, each cut from the space between the rest: squares at the top grow wings on the way down and scatter into two skies. One carries a twig over the border, one has forgotten its colour.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const change = getParam(options, paramDefs, 'change');
    const flight = getParam(options, paramDefs, 'flight');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.112, 27) * getParam(options, paramDefs, 'birdSize');

    const [slideX, slideY, deepRoll, accentRoll] = rolls(forkRand(rand), 4);
    const colors = [bg, ...fgColors].filter((color, i, all) => all.indexOf(color) === i).sort((a, b) => lightness(b) - lightness(a));
    let light = colors[0];
    const deeps = colors.filter((color) => contrastRatio(color, light) >= 5);
    let dark = deeps[Math.floor(deepRoll * deeps.length)] ?? colors[colors.length - 1];
    if (contrastRatio(light, dark) < 4.5) [light, dark] = [lerpColor(light, '#ffffff', 0.8), lerpColor(dark, '#000000', 0.7)];
    const stands = (color: string) => Math.min(contrastRatio(color, light), contrastRatio(color, dark));
    const accents = colors.filter((color) => stands(color) > 1.9);
    const accent = accents[Math.floor(accentRoll * accents.length)] ?? colors.find((color) => stands(color) > 1.5) ?? lerpColor(dark, light, 0.5);

    // The picture as it is framed, without the extra canvas that a backing scale adds
    const scale = getOversampleScale(options);
    const [frameX, frameY] = [width / 2 / scale, height / 2 / scale];
    const [halfX, halfY] = [width / 2 / unit + 1.6, height / 2 / unit + 1.6];
    const placeAt = forkPlaces(rand);
    ctx.fillStyle = dark;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';

    const [offX, offY] = [slideX * 2 - 1, slideY * 2 - 1];
    const down = (y: number) => (y * unit) / frameY; // -1 at the top, 1 at the bottom
    const across = (x: number) => (x * unit) / frameX;
    const first = -0.2 - change * 0.95;
    const grown = (y: number) => ease((down(y) - first) / 1.05);
    const loose = (x: number, y: number) => ease((Math.abs(across(x)) - 0.12) / 0.75) * ease((down(y) - first - 0.72) / 0.6) * flight;

    interface Tile {
      x: number;
      y: number;
      pale: boolean;
      free: number;
      own: number[];
      row: number;
      col: number;
    }
    const tiles: Tile[] = [];
    for (let row = Math.floor(-halfY - offY); row + offY < halfY; row++) for (let col = Math.floor(-halfX - offX); col + offX < halfX; col++) {
      // Birds of one tone sit in every other place, the other tone fills the rest
      if (wrapIndex(row + col, 2)) continue;
      const pale = wrapIndex(row, 2) === 0;
      const [x, y] = [col + offX, row + offY];
      // Pale birds get free over the dark side, dark birds over the pale side
      tiles.push({ x, y, pale, row, col, own: rolls(placeAt(row, col), 6), free: x > 0 === pale ? loose(x, y) : 0 });
    }

    const least = 1 / unit;
    const fill = (color: string) => {
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.fill();
      // Closes the hair line between two pieces of one ground
      ctx.lineWidth = least * 0.7;
      ctx.stroke();
    };
    const shape = ({ x, y, pale }: Tile, extra = 0) => {
      if (!pale) ctx.scale(-1, 1);
      outline(ctx, (dy) => grown(y + dy) * (1 + extra));
    };
    // The two grounds: every place first belongs to the tone that wins there
    for (const tile of tiles) {
      const winner = tile.free > 0 ? !tile.pale : tile.pale;
      if (!winner) continue;
      ctx.save();
      ctx.translate(tile.x, tile.y);
      shape(tile);
      fill(light);
      ctx.restore();
    }

    // One of each per block of birds, so that small birds do not make the joke rare
    const special = ({ row, col, pale }: Tile, r: number, c: number, tone: boolean) => pale === tone && wrapIndex(row, 14) === r && wrapIndex(col, 22) === c;
    const centerRow = (at: number) => wrapIndex(Math.round(at * frameY / unit - offY), 14);
    const twigRow = centerRow(0.52);
    const lostRow = centerRow(0.5);
    const squareRow = centerRow(-0.72);
    const near = (row: number, x: number, tone: boolean) => {
      // The nearest place in that row that holds a bird of this tone
      const r = wrapIndex(row, 2) === (tone ? 0 : 1) ? row : wrapIndex(row + 1, 14);
      let c = Math.round((x * frameX) / unit - offX);
      if (wrapIndex(r + c, 2)) c++;
      return [r, wrapIndex(c, 22)] as const;
    };
    const twig = near(twigRow, 0.1, true);
    const lost = near(lostRow, 0.55, true);
    const dreamer = near(squareRow, -0.4, true);

    const last = (tile: Tile) => Number(special(tile, ...twig, true) || special(tile, ...lost, true));
    for (const tile of [...tiles].sort((a, b) => last(a) - last(b))) {
      const { x, y, pale, free, own } = tile;
      const t = grown(y);
      const isLost = special(tile, ...lost, true) && t > 0.9 && x > 0;
      const isTwig = special(tile, ...twig, true) && t > 0.9 && !isLost;
      const isDreamer = special(tile, ...dreamer, true) && t < 0.25;
      const [tone, other] = pale ? [light, dark] : [dark, light];
      ctx.save();
      ctx.translate(x, y);
      if (free > 0) {
        ctx.translate((pale ? 1 : -1) * free * own[0] * 0.55, (own[1] - 0.5) * free * 0.9);
        ctx.rotate((own[2] - 0.55) * free * 0.75 * (pale ? 1 : -1));
        const size = 1 - free * (0.2 + own[3] * 0.24);
        ctx.scale(size, size);
      }
      shape(tile, free * 0.16);
      if (isLost) {
        ctx.fillStyle = dark;
        ctx.fill();
        ctx.strokeStyle = light;
        ctx.lineWidth = Math.max(0.03, least * 1.3);
        ctx.setLineDash([0.11, 0.085]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (free > 0) {
        ctx.fillStyle = tone;
        ctx.fill();
      } else if (isDreamer) {
        fill(accent);
      }
      // Where the other birds have left, this tone is only sky
      if (free === 0 && loose(x, y) > 0.03 && !isLost) {
        ctx.restore();
        continue;
      }
      const ink = isLost ? light : isDreamer ? dark : other;
      // An eye opens when there is a head around it
      const awake = isDreamer ? 1 : ease((t - 0.45) / 0.4);
      if (awake > 0.05) {
        ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.arc(mix(0.42, 0.75, t), mix(-0.1, -0.27, t), Math.max(0.042, least) * awake, 0, Math.PI * 2);
        ctx.fill();
      }
      if (t > 0.7) {
        ctx.strokeStyle = ink;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.028, least * 0.9) * ease((t - 0.7) / 0.3);
        // Three feathers in the wing and two in the tail
        const lines: readonly (readonly Dot[])[] = [[[-0.34, -0.62], [-0.22, -0.4], [-0.02, -0.24]], [[-0.17, -0.7], [-0.09, -0.48], [0.07, -0.33]], [[-0.4, -0.4], [-0.3, -0.22], [-0.14, -0.13]], [[-0.8, 0.0], [-0.66, 0.03], [-0.52, 0.03]], [[-0.62, 0.17], [-0.5, 0.15], [-0.38, 0.09]]];
        for (const [a, b, c] of lines) {
          ctx.beginPath();
          ctx.moveTo(...a);
          ctx.quadraticCurveTo(...b, ...c);
          ctx.stroke();
        }
      }
      if (isTwig) {
        ctx.strokeStyle = accent;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.055, least * 1.6);
        ctx.beginPath();
        ctx.moveTo(0.86, -0.52);
        ctx.quadraticCurveTo(1.0, -0.2, 1.02, 0.42);
        ctx.stroke();
        ctx.fillStyle = accent;
        for (const [lx, ly, turn] of [[0.86, -0.56, -1.9], [0.93, -0.42, -0.5], [1.0, 0.1, 0.5], [1.01, 0.22, 2.6], [1.02, 0.44, 1.5]] as const) {
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(turn);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.quadraticCurveTo(0.14, -0.13, 0.32, 0);
          ctx.quadraticCurveTo(0.14, 0.13, 0, 0);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
