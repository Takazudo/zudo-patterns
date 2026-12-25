import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'brickSize', label: 'Brick Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bend', label: 'Bend of the Glass', min: 0.35, max: 1, step: 0.05, defaultValue: 0.65 },
  {
    type: 'select',
    key: 'scene',
    label: 'Scene Behind the Wall',
    options: [
      { value: 0, label: 'Garden in the sun' },
      { value: 1, label: 'Lamps in the evening' },
      { value: 2, label: 'Umbrellas in the rain' },
    ],
    defaultValue: 0,
  },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

interface Step {
  name: string;
  n: number[];
}

/** Path text with absolute numbers: M, L, Q, C, Z as in SVG, E x y rx ry [turn] for an ellipse, R x y w h [r] for a box. */
function parsePath(text: string): Step[] {
  return Array.from(text.matchAll(/([A-Z])([^A-Z]*)/g), ([, name, rest]) => ({ name, n: (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number) }));
}

function trace(ctx: Ctx, steps: readonly Step[]) {
  for (const { name, n } of steps) {
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    }
  }
}

// ── The picture behind the wall ─────────────────────────────────────────────

/** One shape of the picture. Shapes are kept as data, because every brick draws its own part again. */
interface Mark {
  color: string;
  path: Step[];
  /** Line width, or 0 for a filled shape */
  width: number;
}
/** Things stand on their origin and are drawn in hundredths of the picture's height. */
interface Thing {
  x: number;
  y: number;
  scale: number;
  flip: number;
  /** Half width and height, for skipping what a brick cannot show */
  reach: number;
  tall: number;
  marks: Mark[];
}

interface Look {
  ink: string;
  pale: string;
  sky: string;
  skyLow: string;
  hills: string;
  ground: string;
  way: string;
  leaf: string;
  leafLight: string;
  leafDark: string;
  trunk: string;
  lamp: string;
  iron: string;
  skins: string[];
  brights: string[];
}

const fill = (color: string, path: string): Mark => ({ color, path: parsePath(path), width: 0 });
const line = (color: string, width: number, path: string): Mark => ({ color, path: parsePath(path), width });

type Kind = { reach: number; tall: number; marks: (look: Look, rand: Rand) => Mark[] };

const roundTree: Kind = {
  reach: 27,
  tall: 78,
  marks: (look, rand) => {
    const [fruitRoll, tone] = rolls(rand, 2);
    const crown = tone < 0.6 ? look.leaf : lerpColor(look.leaf, look.lamp, 0.4);
    const fruit = pick(look.brights, fruitRoll);
    return [
      fill(look.trunk, 'M-4.6 0C-2.6 -10 -3 -22 -2.4 -36L2.4 -36C3 -22 2.6 -10 4.6 0Z'),
      line(look.trunk, 2.4, 'M0 -26L-10 -40M0 -30L9 -44'),
      fill(lerpColor(crown, look.ink, 0.22), 'E0 -44 24 16E-13 -54 14 14E14 -53 13 14'),
      fill(crown, 'E-2 -56 21 19E-14 -47 11 10E13 -47 11 10'),
      fill(lerpColor(crown, look.pale, 0.3), 'E-7 -63 11 8E9 -54 7 5E-15 -49 5 3.6'),
      fill(fruit, 'E-12 -58 2.6 2.6E4 -48 2.6 2.6E13 -62 2.6 2.6E-4 -70 2.6 2.6E16 -46 2.6 2.6E-17 -44 2.6 2.6E2 -60 2.6 2.6'),
    ];
  },
};

const cypress: Kind = {
  reach: 10,
  tall: 84,
  marks: (look) => [
    fill(look.trunk, 'R-1.8 -8 3.6 8'),
    fill(look.leafDark, 'M0 -84C8 -60 11 -36 8 -14C6 -4 -6 -4 -8 -14C-11 -36 -8 -60 0 -84Z'),
    line(look.leaf, 1.6, 'M-1 -70C3 -54 4 -36 3 -14M-4 -44C-5 -30 -4 -20 -3 -10'),
  ],
};

const flowerBush: Kind = {
  reach: 20,
  tall: 26,
  marks: (look, rand) => {
    const [a, b] = rolls(rand, 2);
    return [
      fill(look.leafDark, 'E0 -9 19 10E-9 -14 9 9E9 -15 10 9'),
      fill(look.leaf, 'E-2 -13 12 9E-11 -8 7 6E11 -9 7 6'),
      fill(pick(look.brights, a), 'E-11 -13 3.4 3.4E1 -19 3.4 3.4E11 -9 3.4 3.4'),
      fill(pick(look.brights, b), 'E-4 -8 3.2 3.2E10 -18 3.2 3.2E-15 -5 2.6 2.6'),
    ];
  },
};

const streetLamp: Kind = {
  reach: 26,
  tall: 92,
  marks: (look) => [
    fill(withAlpha(look.lamp, 0.2), 'E0 -76 25 25'),
    fill(withAlpha(look.lamp, 0.34), 'E0 -76 15 15'),
    line(look.iron, 2.6, 'M0 0L0 -64'),
    fill(look.iron, 'M-5 0L-3 -9L3 -9L5 0ZM-3.4 -64L3.4 -64L2.4 -58L-2.4 -58Z'),
    line(look.iron, 1.6, 'M-8 -54L8 -54'),
    fill(look.lamp, 'M-5 -64L-7.6 -82L7.6 -82L5 -64Z'),
    fill(lerpColor(look.lamp, look.pale, 0.7), 'E0 -72 2.6 6'),
    fill(look.iron, 'M-9.6 -81L9.6 -81L4 -88L-4 -88ZE0 -89.6 2.2 2.2'),
  ],
};

const bench: Kind = {
  reach: 20,
  tall: 22,
  marks: (look) => [
    line(look.iron, 2, 'M-14 0L-13 -10L-15 -21M14 0L13 -10L15 -21'),
    line(look.trunk, 2.8, 'M-18 -11L18 -11M-18 -16L18 -16M-18 -20.6L18 -20.6'),
  ],
};

function complexion(look: Look, rand: Rand) {
  const [skinRoll, hairRoll] = rolls(rand, 2);
  const skin = pick(look.skins, skinRoll);
  return { skin, hair: contrastingColor(skin, hairRoll < 0.5 ? [look.ink, look.trunk] : [look.trunk, look.ink, look.pale], 1.6) };
}

const umbrellaWalker: Kind = {
  reach: 23,
  tall: 80,
  marks: (look, rand) => {
    const { skin, hair } = complexion(look, rand);
    const [coatRoll, brollyRoll] = rolls(rand, 2);
    const coat = contrastingColor(skin, [pick(look.brights, coatRoll), ...look.brights], 1.5);
    const brolly = contrastingColor(coat, [pick(look.brights, brollyRoll), ...look.brights, look.pale], 1.4);
    const other = contrastingColor(brolly, [look.pale, look.ink], 1.6);
    return [
      line(look.ink, 5, 'M-3 -26L-7 -12L-12 -3M3 -26L7 -13L7 -2'),
      fill(look.ink, 'M-16 -1L-14 -6L-8 -4L-9 0ZM4 0L4 -5L10 -4L13 0Z'),
      fill(coat, 'M-7 -47C-10 -36 -13 -24 -14 -17Q0 -13 13 -18C11 -28 9 -38 7 -47Q0 -51 -7 -47Z'),
      line(lerpColor(coat, look.ink, 0.35), 1.2, 'M2 -46L4 -17'),
      fill(hair, 'E-1.4 -56 6.6 7'),
      fill(skin, 'E1 -55 5 6'),
      fill(hair, 'M-7 -56C-7 -66 7 -65 6 -57C2 -61 -2 -58 -3 -49L-7 -49Z'),
      line(other, 4, 'M-5 -47.6Q0 -45 6 -48'),
      line(look.iron, 1.5, 'M9 -34L9 -72'),
      line(coat, 5, 'M4 -44L9 -34'),
      fill(skin, 'E9.4 -34 2.4 2.4'),
      fill(brolly, 'M-15 -62C-13 -84 31 -84 33 -62Q29 -66 25 -62Q21 -66 17 -62Q13 -66 9 -62Q5 -66 1 -62Q-3 -66 -7 -62Q-11 -66 -15 -62Z'),
      fill(other, 'M1 -62C1 -72 5 -77 9 -78.4C13 -77 17 -72 17 -62Q13 -66 9 -62Q5 -66 1 -62Z'),
      line(look.iron, 1.5, 'M9 -78L9 -82'),
    ];
  },
};

const dogWalker: Kind = {
  reach: 32,
  tall: 66,
  marks: (look, rand) => {
    const { skin, hair } = complexion(look, rand);
    const [coatRoll, lowRoll, dogRoll] = rolls(rand, 3);
    const coat = contrastingColor(skin, [pick(look.brights, coatRoll), ...look.brights], 1.5);
    const low = contrastingColor(coat, [pick(look.brights, lowRoll), look.ink, look.pale], 1.4);
    const dog = contrastingColor(look.way, [dogRoll < 0.5 ? look.trunk : look.pale, look.ink], 1.6);
    return [
      line(low, 5.4, 'M-2 -28L-7 -14L-13 -4M2 -28L6 -14L6 -3'),
      fill(look.ink, 'M-17 -1L-15 -6L-9 -5L-10 0ZM3 0L3 -5L9 -4L12 0Z'),
      fill(coat, 'M-7 -48C-9 -40 -9 -30 -9 -24L9 -24C9 -32 9 -40 7 -48Q0 -51 -7 -48Z'),
      line(coat, 5, 'M5 -45L12 -34'),
      line(look.iron, 0.9, 'M13 -34Q18 -20 23 -15'),
      fill(skin, 'E13 -33.6 2.4 2.4E1 -55 5 6'),
      fill(hair, 'M-5.4 -54C-6 -62 6 -62 6 -57L-2 -56L-3 -50Z'),
      fill(low, 'M-10 -58L11 -58L7 -60.4C6 -68 -6 -68 -6.4 -60.4Z'),
      fill(dog, 'M14 -14C15 -17 20 -16 24 -15L27 -20L29 -17L33 -15.6L31 -12L27 -11L26 -7L26 0L23.6 0L23 -7L17 -7L16.6 0L14 0L14 -8L10 -16Z'),
    ];
  },
};

const balloonChild: Kind = {
  reach: 18,
  tall: 84,
  marks: (look, rand) => {
    const { skin, hair } = complexion(look, rand);
    const [coatRoll, balloonRoll] = rolls(rand, 2);
    const coat = contrastingColor(skin, [pick(look.brights, coatRoll), ...look.brights], 1.5);
    const balloon = contrastingColor(look.sky, [pick(look.brights, balloonRoll), ...look.brights], 1.5);
    return [
      line(look.ink, 4, 'M-3 -16L-6 -2M3 -16L6 -2'),
      fill(coat, 'M-5 -33C-8 -26 -10 -18 -11 -12L11 -12C10 -18 8 -26 5 -33Q0 -36 -5 -33Z'),
      line(coat, 4, 'M4 -31L11 -36'),
      fill(skin, 'E11.6 -37 2.2 2.2E0 -40 5.4 5.8'),
      fill(hair, 'M-6 -38C-8 -50 8 -50 6 -40C2 -44 -3 -42 -4 -36ZE-7 -44 3 3'),
      line(look.iron, 0.8, 'M11.6 -38Q9 -50 12 -62'),
      fill(balloon, 'M12 -62C2 -66 2 -84 12 -84C22 -84 22 -66 12 -62Z'),
      fill(lerpColor(balloon, look.pale, 0.6), 'E8.6 -77 1.8 3.2 0.4'),
    ];
  },
};

const PEOPLE: Kind[][] = [
  [umbrellaWalker, dogWalker, balloonChild],
  [dogWalker, umbrellaWalker, balloonChild],
  [umbrellaWalker, umbrellaWalker, dogWalker],
];

/** Everything behind the glass, from back to front, in hundredths of the picture's height. */
class Picture {
  readonly things: Thing[] = [];

  constructor(
    readonly look: Look,
    readonly scene: number,
    readonly halfWidth: number,
    readonly sunX: number,
    readonly grain: number,
    rand: Rand,
  ) {
    const place = forkPlaces(rand);
    const [first, heroSide] = rolls(rand, 2);
    const add = (kind: Kind, x: number, y: number, scale: number, flip: number, own: Rand) =>
      this.things.push({ x, y, scale, flip, reach: kind.reach * scale, tall: kind.tall * scale, marks: kind.marks(look, own) });
    const rows = Math.max(1, Math.round(1 / grain));
    for (let row = 0; row < rows; row++) {
      const near = rows === 1 ? 1 : row / (rows - 1);
      const scale = grain * mix(0.94, 1.06, near) * (rows === 1 ? 1 : 1.12);
      const y = mix(rows === 1 ? 97 : 60, 97, near);
      const step = 34 * scale;
      const count = Math.ceil(halfWidth / step) + 2;
      const people: (() => void)[] = [];
      for (let i = -count; i <= count; i++) {
        const own = place(i, row);
        const [kindRoll, dx, dy, flipRoll, size, bushRoll] = rolls(own, 6);
        const x = (i + (row % 2 ? 0.5 : 0) + (dx - 0.5) * 0.3) * step;
        const slot = (((i + row * 2 + Math.floor(first * 4)) % 4) + 4) % 4;
        const flip = flipRoll < 0.5 ? -1 : 1;
        if (slot % 2 === 0) add(slot === 0 && kindRoll < 0.72 ? roundTree : cypress, x, y - (8 + dy * 5) * scale, scale * mix(0.94, 1.12, size), flip, forkRand(own));
        if (bushRoll < 0.6) add(flowerBush, x + 15 * scale, y - 5 * scale, scale * mix(0.8, 1.1, size), flip, forkRand(own));
        const isLamp = slot === (heroSide < 0.5 ? 1 : 3);
        if (isLamp) add(streetLamp, x, y - 3 * scale, scale, 1, forkRand(own));
        else if (slot % 2 === 1) people.push(() => add(kindRoll < 0.84 || row === rows - 1 ? pick(PEOPLE[scene], (kindRoll * 7) % 1) : bench, x, y + dy * 3 * scale, scale * mix(0.98, 1.08, size), flip, forkRand(own)));
      }
      for (const person of people) person();
    }
  }

  /** Draw the part of the picture that lies in a box. */
  paint(ctx: Ctx, left: number, top: number, right: number, bottom: number) {
    const { look, scene, sunX, grain } = this;
    const [w, h] = [right - left, bottom - top];
    const horizon = 57;
    const band = (from: number, to: number, color: string) => {
      const [y0, y1] = [Math.max(top, from), Math.min(bottom, to)];
      if (y1 <= y0) return;
      ctx.fillStyle = color;
      ctx.fillRect(left, y0, w, y1 - y0 + 0.2);
    };
    band(-1000, 24, look.sky);
    band(24, 42, lerpColor(look.sky, look.skyLow, 0.5));
    band(42, horizon, look.skyLow);
    band(horizon, 80, look.ground);
    band(80, 1000, look.way);
    if (top < 34 && left < sunX + 16 && right > sunX - 16) {
      ctx.fillStyle = scene === 2 ? look.skyLow : look.lamp;
      ctx.beginPath();
      ctx.arc(sunX, 17, scene === 1 ? 8 : 12, 0, TAU);
      ctx.fill();
      if (scene === 1) {
        ctx.fillStyle = look.sky;
        ctx.beginPath();
        ctx.arc(sunX + 3.6, 15, 7, 0, TAU);
        ctx.fill();
      }
    }
    if (bottom > 36 && top < horizon + 1) {
      ctx.fillStyle = look.hills;
      ctx.beginPath();
      ctx.moveTo(left, horizon + 1);
      for (let i = 0; i <= 8; i++) {
        const x = left + (w * i) / 8;
        ctx.lineTo(x, 48 + Math.sin(x * 0.055 + sunX) * 5 + Math.sin(x * 0.021 - sunX) * 5);
      }
      ctx.lineTo(right, horizon + 1);
      ctx.fill();
    }
    for (const { x, y, scale, flip, reach, tall, marks } of this.things) {
      if (x + reach < left || x - reach > right || y < top || y - tall > bottom) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale * flip, scale);
      for (const { color, path, width } of marks) {
        ctx.beginPath();
        trace(ctx, path);
        if (width > 0) {
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.fill();
        }
      }
      ctx.restore();
    }
    if (scene === 2) {
      ctx.strokeStyle = withAlpha(look.pale, 0.55);
      ctx.lineWidth = 0.7 * Math.sqrt(grain);
      ctx.beginPath();
      const step = 6.5 * Math.sqrt(grain);
      for (let i = Math.floor(left / step); i <= Math.ceil((right + h * 0.2) / step); i++) {
        for (let j = Math.floor(top / (step * 2)); j <= Math.ceil(bottom / (step * 2)); j++) {
          const x = (i + ((j * 0.37 + i * 0.61) % 1)) * step;
          const y = (j + ((i * 0.73) % 1)) * step * 2;
          ctx.moveTo(x, y);
          ctx.lineTo(x - step * 0.22, y + step);
        }
      }
      ctx.stroke();
    }
  }
}

// ── Glass ───────────────────────────────────────────────────────────────────

/** Shows the picture inside the current clip: the spot (sx, sy) appears at (x, y), enlarged and turned. */
type Peek = (x: number, y: number, half: number, sx: number, sy: number, zoom: number, turn?: number) => void;

interface Pane {
  ctx: Ctx;
  peek: Peek;
  /** Middle of the brick and half the width of its clear part */
  x: number;
  y: number;
  r: number;
  bend: number;
  light: string;
  dark: string;
  /** Pixels in one unit */
  unit: number;
  roll: number;
}

function cell(ctx: Ctx, outline: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

/** Upright or level ripples: every strip looks a little further to the side. */
function ripples({ ctx, peek, x, y, r, bend, light, dark, unit, roll }: Pane) {
  peek(x, y, r, x, y, 1.05);
  const count = Math.max(4, Math.min(9, Math.round((r * 2 * unit) / 9)));
  const upright = roll < 0.6;
  const wide = (r * 2) / count;
  for (let i = 0; i < count; i++) {
    const at = -r + (i + 0.5) * wide;
    const push = Math.sin((i / count) * TAU * 1.5 + roll * 20) * r * 0.42 * bend;
    const [cx, cy] = upright ? [x + at, y] : [x, y + at];
    cell(ctx, () => ctx.rect(upright ? cx - wide / 2 : x - r, upright ? y - r : cy - wide / 2, upright ? wide + 0.02 : r * 2, upright ? r * 2 : wide + 0.02), () =>
      peek(cx, cy, r, upright ? cx + push * 0.35 : cx + push, upright ? cy + push : cy + push * 0.35, upright ? 1.04 : 1.04),
    );
    ctx.fillStyle = withAlpha(i % 2 ? light : dark, i % 2 ? 0.2 : 0.09);
    if (upright) ctx.fillRect(cx - wide / 2, y - r, wide * 0.42, r * 2);
    else ctx.fillRect(x - r, cy - wide / 2, r * 2, wide * 0.42);
  }
}

/** Small round lenses, each with the whole view in it */
function dimples({ ctx, peek, x, y, r, bend, light, dark, unit }: Pane) {
  peek(x, y, r, x, y, 1.12);
  const count = r * unit < 22 ? 2 : 3;
  const step = (r * 2) / count;
  for (let i = 0; i < count * count; i++) {
    const [cx, cy] = [x - r + ((i % count) + 0.5) * step, y - r + (Math.floor(i / count) + 0.5) * step];
    const radius = step * 0.45;
    cell(ctx, () => ctx.arc(cx, cy, radius, 0, TAU), () => peek(cx, cy, radius, mix(cx, x, 0.3 * bend), mix(cy, y, 0.3 * bend), mix(0.86, 0.5, bend)));
    ctx.lineWidth = Math.max(step * 0.05, 0.9 / unit);
    ctx.strokeStyle = withAlpha(dark, 0.32);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, -0.2, Math.PI * 0.75);
    ctx.stroke();
    ctx.strokeStyle = withAlpha(light, 0.85);
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.86, Math.PI * 1.02, Math.PI * 1.45);
    ctx.stroke();
  }
}

/** Pressed diamonds: neighbours look in four different directions. */
function diamonds({ ctx, peek, x, y, r, bend, light, dark, unit }: Pane) {
  peek(x, y, r, x, y, 1);
  const count = r * unit < 22 ? 2 : 3;
  const step = (r * 2) / count;
  for (let i = -count; i <= count; i++) {
    for (let j = -count; j <= count; j++) {
      const [cx, cy] = [x + ((i + j) * step) / 2, y + ((i - j) * step) / 2];
      if (Math.abs(cx - x) > r + step / 2 || Math.abs(cy - y) > r + step / 2) continue;
      const turn = (((i * 2 + j) % 4) + 4) % 4;
      const [dx, dy] = [[1, 0.4], [-0.4, 1], [-1, -0.4], [0.4, -1]][turn];
      const half = step / 2;
      cell(ctx, () => [[0, -half], [half, 0], [0, half], [-half, 0]].forEach(([px, py]) => ctx.lineTo(cx + px, cy + py)), () => {
        peek(cx, cy, half, cx + dx * r * 0.36 * bend, cy + dy * r * 0.36 * bend, 1.02);
        ctx.fillStyle = turn === 1 ? withAlpha(dark, 0.12) : withAlpha(light, turn === 3 ? 0.26 : 0.06);
        ctx.fillRect(cx - half, cy - half, step, step);
      });
      ctx.strokeStyle = withAlpha(light, 0.55);
      ctx.lineWidth = Math.max(step * 0.03, 0.7 / unit);
      ctx.beginPath();
      ctx.moveTo(cx - half, cy);
      ctx.lineTo(cx, cy - half);
      ctx.lineTo(cx + half, cy);
      ctx.stroke();
    }
  }
}

/** Nested rings that enlarge step by step, like a thick lens */
function lens({ ctx, peek, x, y, r, bend, light, dark, unit, roll }: Pane) {
  const lean = (roll - 0.5) * 0.7 * bend;
  peek(x, y, r, x, y, mix(1, 0.8, bend), 0);
  const count = r * unit < 16 ? 2 : 4;
  for (let i = 0; i < count; i++) {
    const t = (i + 1) / (count + 0.6);
    const radius = r * mix(0.98, 0.2, t);
    cell(ctx, () => ctx.arc(x, y, radius, 0, TAU), () => peek(x, y, radius, x, y, 1 + t * 0.85 * bend, lean * t));
  }
  ctx.lineWidth = Math.max(r * 0.03, 0.9 / unit);
  ctx.strokeStyle = withAlpha(dark, 0.22);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.83, 0, Math.PI * 0.6);
  ctx.stroke();
  ctx.strokeStyle = withAlpha(light, 0.7);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.83, Math.PI, Math.PI * 1.5);
  ctx.stroke();
}

/** Plain glass that only shifts and turns what is behind it */
function clear({ ctx, peek, x, y, r, bend, light, roll }: Pane) {
  const angle = roll * TAU;
  peek(x, y, r, x + Math.cos(angle) * r * 0.3 * bend, y + Math.sin(angle) * r * 0.3 * bend, 1 + 0.16 * bend, (roll - 0.5) * 0.36 * bend);
  ctx.fillStyle = withAlpha(light, 0.18);
  ctx.beginPath();
  for (const [px, py] of [[-1, 0.3], [0.3, -1], [0.72, -1], [-1, 0.72]]) ctx.lineTo(x + px * r, y + py * r);
  ctx.fill();
}

const GLASS = [clear, ripples, lens, dimples, clear, diamonds, ripples, lens];

/** The palette's own tints, or natural skin where a warm palette allows it */
const skinTones = (palette: readonly string[], pale: string, ink: string, warm: string): string[] =>
  palette.length > 1 && hasWarmth(palette) ? ['#f1c7a3', '#c98d62', '#8a5638', '#e3ab80'] : [lerpColor(warm, pale, 0.66), lerpColor(warm, pale, 0.4), lerpColor(warm, ink, 0.4)];

// scheme-mode: semantic — palette hues for sky, leaves and clothes, the lightest colour for joints and glints
export const glassBrickRefraction: PatternGenerator = {
  name: 'glass-brick-refraction',
  displayName: 'Glass Brick Refraction',
  description:
    'A wall of thick glass bricks with a garden, street lamps and a passer-by with an umbrella behind it. Every block bends the view in its own way: ripples, round lenses, dimples, pressed diamonds or clear glass between pale joints.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const brickSize = getParam(options, paramDefs, 'brickSize');
    const bend = getParam(options, paramDefs, 'bend');
    const scene = getParam(options, paramDefs, 'scene');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const [sunRoll, phaseX, phaseY, typeShift] = rolls(rand, 4);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.25);
    const poor = found.length < 2;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const colors = poor ? [tint(0), tint(0.32), tint(0.86), tint(0.16)] : found;
    // Different things get different colours, also where a palette has a single hue.
    const blue = poor ? tint(0.66) : nearestHue(colors, 212);
    const leaf = poor ? tint(0.28) : nearestHue(withoutColor(colors, blue), 135);
    const warm = poor ? tint(0.88) : nearestHue(withoutColor(withoutColor(colors, blue), leaf), 42);
    const earth = poor ? tint(0.12) : nearestHue(withoutColor(colors, blue), 26);
    const [day, evening] = [scene === 0, scene === 1];
    const sky = day ? lerpColor(blue, pale, 0.5) : evening ? lerpColor(blue, ink, 0.55) : lerpColor(lerpColor(blue, ink, 0.12), pale, 0.4);
    const look: Look = {
      ink,
      pale,
      sky,
      skyLow: day ? lerpColor(blue, pale, 0.78) : evening ? lerpColor(nearestHue(colors, 12), sky, 0.35) : lerpColor(blue, pale, 0.66),
      hills: day ? lerpColor(leaf, blue, 0.35) : evening ? lerpColor(blue, ink, 0.72) : lerpColor(lerpColor(leaf, blue, 0.5), pale, 0.2),
      ground: day ? lerpColor(leaf, pale, 0.28) : evening ? lerpColor(leaf, ink, 0.5) : lerpColor(leaf, blue, 0.3),
      way: day ? lerpColor(warm, pale, 0.52) : evening ? lerpColor(blue, ink, 0.4) : lerpColor(blue, ink, 0.26),
      leaf: evening ? lerpColor(leaf, ink, 0.24) : leaf,
      leafLight: lerpColor(leaf, pale, 0.3),
      leafDark: lerpColor(leaf, ink, 0.45),
      trunk: lerpColor(earth, ink, 0.5),
      lamp: lerpColor(warm, pale, day ? 0.12 : 0.24),
      iron: evening ? lerpColor(ink, pale, 0.08) : ink,
      skins: skinTones(found, pale, ink, warm),
      brights: colors,
    };

    // ── Sizes: the picture is 100 units high and keeps its horizon at every granularity ──
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = height / 100;
    const halfWidth = width / unit / 2;
    const aspect = Math.min(1, width / height / 1.05);
    const grain = Math.max(0.3, aspect / Math.pow(granularity, 0.62));
    const picture = new Picture(look, scene, halfWidth, mix(-0.32, 0.32, sunRoll) * Math.min(halfWidth * 2, 190), grain, rand);
    const brick = Math.max((14.6 * brickSize * aspect) / Math.pow(granularity, 0.7), 24 / unit);
    const joint = brick * 0.07;

    ctx.scale(unit, unit);
    ctx.translate(halfWidth, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const mortar = lerpColor(pale, ink, 0.07);
    ctx.fillStyle = mortar;
    ctx.fillRect(-halfWidth, 0, halfWidth * 2, 100);
    const originX = (phaseX < 0.5 ? 0 : 0.5) * brick;
    const originY = 50 + (phaseY - 0.5) * brick * 0.7;
    const [firstRow, lastRow] = [Math.floor(-originY / brick) - 1, Math.ceil((100 - originY) / brick) + 1];
    const cols = Math.ceil(halfWidth / brick) + 1;

    const peek: Peek = (x, y, half, sx, sy, zoom, turn = 0) => {
      const reach = (half / zoom) * (1 + Math.abs(Math.sin(turn)));
      ctx.save();
      ctx.translate(x, y);
      if (turn) ctx.rotate(turn);
      ctx.scale(zoom, zoom);
      ctx.translate(-sx, -sy);
      picture.paint(ctx, sx - reach, sy - reach, sx + reach, sy + reach);
      ctx.restore();
    };

    for (let row = firstRow; row <= lastRow; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [roll, tintRoll, colorRoll, mixRoll] = rolls(place(col, row), 4);
        const [x, y] = [originX + (col + 0.5) * brick, originY + (row + 0.5) * brick];
        const outer = brick / 2 - joint / 2;
        if (Math.abs(x) > halfWidth + outer || y < -outer || y > 100 + outer) continue;
        const rim = brick * 0.09;
        const inner = outer - rim;
        const kind = GLASS[(((col * 3 + row * 5 + Math.floor(mixRoll * 3) + Math.floor(typeShift * 8)) % GLASS.length) + GLASS.length) % GLASS.length];
        ctx.fillStyle = withAlpha(ink, 0.2);
        ctx.beginPath();
        ctx.roundRect(x - outer, y - outer + joint * 0.25, outer * 2, outer * 2, brick * 0.09);
        ctx.fill();
        cell(ctx, () => ctx.roundRect(x - outer, y - outer, outer * 2, outer * 2, brick * 0.09), () => {
          // The rim squeezes a wide view into a narrow frame.
          peek(x, y, outer, x, y, 0.88);
          const side = (points: number[][], color: string, strength: number) => {
            ctx.fillStyle = withAlpha(color, strength);
            ctx.beginPath();
            for (const [px, py] of points) ctx.lineTo(x + px, y + py);
            ctx.fill();
          };
          side([[-outer, -outer], [outer, -outer], [inner, -inner], [-inner, -inner]], pale, 0.42);
          side([[-outer, -outer], [-inner, -inner], [-inner, inner], [-outer, outer]], pale, 0.26);
          side([[outer, -outer], [inner, -inner], [inner, inner], [outer, outer]], ink, 0.2);
          side([[-outer, outer], [outer, outer], [inner, inner], [-inner, inner]], ink, 0.34);
        });
        cell(ctx, () => ctx.roundRect(x - inner, y - inner, inner * 2, inner * 2, brick * 0.06), () => {
          kind({ ctx, peek, x, y, r: inner, bend, light: pale, dark: ink, unit, roll });
          if (tintRoll < 0.13) {
            ctx.fillStyle = withAlpha(pick(colors, colorRoll), 0.42);
            ctx.fillRect(x - inner, y - inner, inner * 2, inner * 2);
          }
        });
        // Light gathers along the inner edge and in two corners.
        ctx.lineWidth = Math.max(brick * 0.014, 0.7 / unit);
        ctx.strokeStyle = withAlpha(pale, 0.55);
        ctx.beginPath();
        ctx.roundRect(x - inner, y - inner, inner * 2, inner * 2, brick * 0.06);
        ctx.stroke();
        ctx.lineWidth = Math.max(brick * 0.026, 1 / unit);
        ctx.strokeStyle = withAlpha(pale, 0.85);
        const glint = outer - rim * 0.5;
        ctx.beginPath();
        ctx.moveTo(x - glint, y - glint * mix(0.1, 0.5, roll));
        ctx.lineTo(x - glint, y - glint * 0.86);
        ctx.quadraticCurveTo(x - glint, y - glint, x - glint * 0.86, y - glint);
        ctx.lineTo(x - glint * mix(-0.1, 0.4, tintRoll), y - glint);
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
