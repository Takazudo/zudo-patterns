import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'monsterSize', label: 'Monster Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'balloonMix', label: 'Balloon Mix (kinds of voices)', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'slime', label: 'Slime', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** Path text with absolute numbers: M, L, Q, C, Z as in SVG, E x y rx ry [turn] for an ellipse, R x y w h [r] for a box. */
function trace(ctx: Ctx, text: string) {
  for (const [, name, rest] of text.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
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

/** Width of the dark outline, in the units of the drawing */
const EDGE = 3.2;

class Pen {
  constructor(readonly ctx: Ctx, readonly ink: string) {}
  fill(color: string, path: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = width;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.stroke();
  }
  /** Several shapes and round limbs as one body with one outline around them all */
  whole(color: string, shapes: string, limbs = '', thick = 0) {
    this.line(this.ink, EDGE * 2, shapes);
    if (limbs) this.line(this.ink, thick + EDGE * 2, limbs);
    // One by one: overlapping parts that run in opposite directions would cancel out.
    for (const shape of shapes.split(/(?=[MER])/)) this.fill(color, shape);
    if (limbs) this.line(color, thick, limbs);
  }
  inside(path: string, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

/** Points around an oval; `reach` gives the radius for each */
const around = (x: number, y: number, rx: number, ry: number, count: number, reach: (i: number) => number, from = 0): Dot[] =>
  Array.from({ length: count }, (_, i) => {
    const angle = ((i + from) / count) * TAU - TAU / 4;
    return [x + Math.cos(angle) * rx * reach(i), y + Math.sin(angle) * ry * reach(i)];
  });
const say = (value: number) => value.toFixed(2);
const jagged = (dots: Dot[]) => `${dots.map(([x, y], i) => `${i ? 'L' : 'M'}${say(x)} ${say(y)}`).join('')}Z`;
/** A round curve through the middle of each side */
const soft = (dots: Dot[]) => {
  const half = (i: number): Dot => {
    const [a, b] = [dots[(i + dots.length) % dots.length], dots[(i + 1) % dots.length]];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  };
  const [x, y] = half(-1);
  return `M${say(x)} ${say(y)}${dots.map(([cx, cy], i) => `Q${say(cx)} ${say(cy)} ${half(i).map(say).join(' ')}`).join('')}Z`;
};

const fur = (x: number, y: number, rx: number, ry: number, tufts: number) => jagged(around(x, y, rx, ry, tufts * 2, (i) => (i % 2 ? 0.93 : 1.08 + (i % 6 === 0 ? 0.06 : 0))));

// ── Monsters. They stand on y = 50, are about 100 tall and shout to the right. ──

interface Mouth {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Teeth grow from below too */
  under?: boolean;
}
interface Beast {
  skin: string;
  limbs?: string;
  thick?: number;
  /** Horns, wings, ears and spikes behind the body */
  behind?: string;
  belly?: string;
  eyes: Array<readonly [number, number, number]>;
  mouth: Mouth;
}

const FEET = 'E-15 47 12 7E15 47 12 7';
const BEASTS: Beast[] = [
  // Gumdrop with one eye
  {
    skin: 'M-36 42C-42 4 -34 -42 0 -44C34 -42 42 4 36 42Q30 52 24 43Q18 37 12 46Q4 54 -4 46Q-12 37 -20 46Q-28 54 -36 42Z',
    limbs: 'M-34 10Q-50 8 -55 -10M34 14Q48 18 54 6', thick: 9,
    behind: 'M-24 -32C-36 -40 -38 -54 -31 -63C-27 -51 -17 -47 -10 -41ZM24 -32C36 -40 38 -54 31 -63C27 -51 17 -47 10 -41Z',
    eyes: [[2, -19, 15]], mouth: { x: 6, y: 9, w: 40, h: 22 },
  },
  // Shaggy one with raised arms
  {
    skin: `${fur(0, 0, 37, 47, 17)}${FEET}`, limbs: 'M-30 -4Q-52 -10 -53 -36M30 0Q50 -4 56 -26', thick: 13,
    behind: 'M-18 -38L-28 -60L-6 -46ZM18 -38L28 -60L6 -46Z',
    eyes: [[-10, -20, 10], [13, -20, 10]], mouth: { x: 2, y: 5, w: 42, h: 26, under: true },
  },
  // Ball with eyes on stalks
  {
    skin: `E0 15 41 34${FEET}`, limbs: 'M-20 -10Q-28 -26 -30 -38M1 -16L2 -46M20 -10Q30 -24 34 -34', thick: 7,
    belly: 'E0 32 26 14', eyes: [[-31, -42, 10.5], [2, -51, 11.5], [35, -38, 10.5]], mouth: { x: 2, y: 8, w: 56, h: 25 },
  },
  // Dragon from the side
  {
    skin: 'M-16 50L-18 32C-36 36 -54 26 -62 2C-46 12 -36 6 -29 -7C-22 -22 -11 -31 -5 -37C4 -52 30 -54 43 -44C54 -40 59 -32 56 -24L28 -15L27 -9L53 -5C49 7 35 11 25 10C28 21 25 33 21 37L23 50L7 50L5 42L-1 42L1 50Z',
    limbs: 'M15 17Q27 21 31 13', thick: 7,
    behind: 'M-6 -36L-22 -47L-18 -26ZM-17 -26L-37 -30L-29 -8ZM-28 -8L-50 -8L-38 8Z',
    belly: 'M20 12C24 22 22 30 16 36C8 34 6 18 20 12Z', eyes: [[17, -38, 9]], mouth: { x: 42, y: -15, w: 28, h: 9 },
  },
  // Eight-armed one
  {
    skin: 'M-36 12C-44 -48 44 -48 36 12C34 24 -34 24 -36 12Z',
    limbs: 'M-28 14Q-40 36 -53 32Q-59 26 -52 20M-14 18Q-17 42 -33 47M4 18Q5 40 -5 49M19 18Q23 40 38 45M29 12Q42 30 55 25Q59 18 52 15', thick: 10,
    eyes: [[-16, -13, 9], [6, -21, 11], [24, -10, 7]], mouth: { x: 4, y: 4, w: 32, h: 15 },
  },
  // Box with an underbite
  {
    skin: 'R-37 -36 74 78 13R-28 36 17 14 5R11 36 17 14 5', limbs: 'M-35 8Q-50 20 -54 34M35 8Q52 2 56 -12', thick: 10,
    behind: 'M-34 -16L-58 -40L-22 -37ZM34 -16L58 -40L22 -37Z',
    eyes: [[-15, -16, 9], [15, -17, 13]], mouth: { x: 1, y: 11, w: 56, h: 21, under: true },
  },
  // Caterpillar
  {
    skin: 'E-44 37 14 13E-25 35 17 16E-4 28 19 19E11 7 20 20E16 -20 29 27', limbs: 'M6 -42Q2 -54 -7 -57M28 -40Q34 -52 44 -53M-44 46L-46 51M-26 48L-26 52M-4 44L-2 51', thick: 5,
    behind: 'M-52 28L-52 14L-40 24ZM-34 22L-30 8L-20 20ZM-18 12L-22 -3L-6 4Z',
    eyes: [[7, -29, 9], [27, -29, 10]], mouth: { x: 18, y: -13, w: 34, h: 16 },
  },
  // Bat-winged one
  {
    skin: 'E0 6 30 29M-20 -14L-26 -38L-6 -21ZM20 -14L26 -38L6 -21Z', limbs: 'M-10 34L-12 45M10 34L12 45', thick: 6,
    behind: 'M-20 0C-32 -32 -56 -34 -68 -14C-58 -17 -53 -10 -52 0C-45 -7 -38 -4 -35 8C-31 3 -26 4 -20 12ZM20 0C32 -32 56 -34 68 -14C58 -17 53 -10 52 0C45 -7 38 -4 35 8C31 3 26 4 20 12Z',
    eyes: [[1, -4, 14]], mouth: { x: 2, y: 17, w: 32, h: 13 },
  },
  // Puddle of goo
  {
    skin: 'M-58 46C-62 33 -42 36 -38 25C-35 -2 -23 -26 2 -28C29 -28 35 0 38 21C42 35 64 33 60 46C42 55 -42 55 -58 46Z', limbs: 'M-10 -24Q-14 -42 -24 -46M14 -25Q20 -42 30 -44', thick: 5,
    eyes: [[-13, -8, 10], [14, -10, 12]], mouth: { x: 4, y: 12, w: 42, h: 20 },
  },
  // Long-necked one with a mane
  {
    skin: `E-14 26 34 22R-38 34 13 16 4R0 34 13 16 4M-2 24C2 4 4 -10 2 -24L30 -20C28 0 26 16 18 30Z${fur(18, -28, 30, 24, 11)}`, limbs: 'M-44 20Q-58 14 -58 0', thick: 7,
    behind: 'M8 -46L2 -64L20 -51ZM28 -46L38 -62L40 -44Z',
    eyes: [[10, -36, 8], [28, -36, 9]], mouth: { x: 21, y: -22, w: 32, h: 15 },
  },
];

// ── Voices: a balloon is a monster too, with the skin of whoever makes the noise. ──

interface Voice {
  /** Outline of the balloon around 0,0, about 60 wide and 48 high from its middle */
  shape: string;
  behind?: string;
  tail: 'bolt' | 'wave' | 'bend';
  eyes: 'angry' | 'sleepy' | 'happy' | 'squeezed' | 'round' | 'many';
  mouth: Mouth;
  mark: (pen: Pen, color: string) => void;
}

const VOICES: Voice[] = [
  // Roar
  {
    shape: jagged(around(0, 0, 63, 50, 26, (i) => (i % 2 ? 0.75 : 1 + (i % 4 ? 0.09 : -0.06)))),
    tail: 'bolt', eyes: 'angry', mouth: { x: 0, y: 4, w: 62, h: 25, under: true },
    mark: (pen, color) => pen.fill(color, 'M-66 -40L-58 -56L-54 -42L-40 -44L-50 -34L-46 -20L-56 -29L-68 -24L-63 -36ZM62 28L68 18L71 28L80 28L73 35L75 44L67 39L59 43L62 35Z'),
  },
  // Burp
  {
    shape: soft(around(0, 0, 62, 47, 14, (i) => 1.02 + [0, 0.09, -0.05, 0.05][i % 4])),
    behind: 'M-34 -34C-46 -40 -48 -54 -40 -60C-37 -50 -28 -48 -20 -43ZM34 -34C46 -40 48 -54 40 -60C37 -50 28 -48 20 -43Z',
    tail: 'bend', eyes: 'sleepy', mouth: { x: 2, y: 8, w: 42, h: 23 },
    mark: (pen, color) => {
      pen.line(color, 3.4, 'E70 -22 8 8E60 -44 5 5E76 2 4 4E-68 -20 6 6');
      pen.line(color, 2.4, 'M66 -25Q67 -28 70 -28');
    },
  },
  // Song
  {
    shape: soft(around(0, 0, 66, 51, 18, (i) => (i % 2 ? 0.74 : 1.12))),
    tail: 'wave', eyes: 'happy', mouth: { x: 0, y: 5, w: 38, h: 26 },
    mark: (pen, color) => {
      pen.fill(color, 'E-70 -14 6 4.6 -0.4E70 26 6 4.6 -0.4E88 20 6 4.6 -0.4');
      pen.line(color, 3, 'M-64.6 -16L-64.6 -40Q-54 -38 -54 -28M75.4 24L75.4 0L93.4 -6L93.4 18');
    },
  },
  // Sneeze
  {
    shape: soft(around(0, 0, 66, 50, 22, (i) => (i % 2 ? 0.76 : [1.16, 0.96, 1.22, 1.02][(i / 2) % 4]))),
    tail: 'bend', eyes: 'squeezed', mouth: { x: 0, y: 8, w: 34, h: 18 },
    mark: (pen, color) => pen.fill(color, 'M70 -30C78 -36 86 -36 88 -32C88 -27 79 -26 70 -30ZM74 -8C82 -10 90 -8 90 -3C88 1 80 -2 74 -8ZM62 -48C66 -56 73 -60 77 -57C78 -52 70 -48 62 -48ZM-68 -28C-77 -34 -84 -32 -84 -28C-83 -24 -75 -25 -68 -28Z'),
  },
  // Growl
  {
    shape: fur(0, 0, 60, 46, 26),
    behind: 'M-40 -28L-56 -56L-22 -42ZM40 -28L56 -56L22 -42Z',
    tail: 'bolt', eyes: 'round', mouth: { x: 0, y: 6, w: 56, h: 20, under: true },
    mark: (pen, color) => pen.line(color, 3.6, 'M66 -26Q74 -18 68 -8M76 -32Q88 -18 78 -2M-66 -26Q-74 -18 -68 -8M-76 -32Q-88 -18 -78 -2'),
  },
  // Giggle
  {
    shape: 'R-58 -40 116 80 26',
    behind: 'M-30 -36L-30 -58L-16 -38ZM-8 -38L0 -64L8 -38ZM30 -36L30 -58L16 -38Z',
    tail: 'wave', eyes: 'many', mouth: { x: 0, y: 7, w: 64, h: 21 },
    mark: (pen, color) => pen.fill(color, 'M74 -18C62 -28 66 -40 74 -33C82 -40 86 -28 74 -18ZM-72 -20C-82 -28 -79 -38 -72 -32C-65 -38 -62 -28 -72 -20ZM74 18C66 11 69 3 74 8C79 3 82 11 74 18Z'),
  },
];

interface Coat {
  skin: string;
  /** The same skin, lighter, for the voice */
  voice: string;
  mark: string;
  horn: string;
  iris: string;
  pale: string;
  ink: string;
  maw: string;
  tongue: string;
  slime: string;
}

function eye(pen: Pen, { pale, ink, iris }: Coat, x: number, y: number, r: number, look = 0.26) {
  pen.fill(ink, `E${x} ${y} ${r + EDGE * 0.8} ${r + EDGE * 0.8}`);
  pen.fill(pale, `E${x} ${y} ${r} ${r}`);
  pen.fill(iris, `E${x + r * look} ${y - r * 0.12} ${r * 0.6} ${r * 0.6}`);
  pen.fill(ink, `E${x + r * (look + 0.06)} ${y - r * 0.12} ${r * 0.34} ${r * 0.34}`);
  pen.fill(pale, `E${x + r * (look - 0.12)} ${y - r * 0.36} ${r * 0.17} ${r * 0.17}`);
}

function maw(pen: Pen, { maw: dark, tongue, ink }: Coat, { x, y, w, h }: Mouth) {
  const l = x - w / 2;
  const path = `M${l} ${y}Q${x} ${y - h * 0.3} ${l + w} ${y}C${l + w} ${y + h * 1.25} ${l} ${y + h * 1.25} ${l} ${y}Z`;
  pen.line(ink, EDGE * 1.7, path);
  pen.fill(dark, path);
  pen.fill(tongue, `M${x - w * 0.27} ${y + h * 0.74}C${x - w * 0.2} ${y + h * 0.36} ${x + w * 0.2} ${y + h * 0.36} ${x + w * 0.27} ${y + h * 0.74}Q${x} ${y + h * 0.98} ${x - w * 0.27} ${y + h * 0.74}Z`);
}
function teeth(pen: Pen, { pale }: Coat, { x, y, w, h, under }: Mouth) {
  const count = Math.max(3, Math.round(w / 9));
  let path = '';
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const step = (w * 0.94) / count;
    const cx = x + (t - 0.5) * w * 0.94;
    const top = (at: number) => y - h * 0.3 * 2 * at * (1 - at);
    path += `M${cx - step / 2} ${top(t - 0.5 / count) + 0.4}L${cx} ${top(t) + h * (i % 2 ? 0.26 : 0.36)}L${cx + step / 2} ${top(t + 0.5 / count) + 0.4}Z`;
  }
  if (under) for (const side of [-1, 1]) path += `M${x + side * w * 0.34 - w * 0.05} ${y + h * 0.7}L${x + side * w * 0.31} ${y + h * 0.18}L${x + side * w * 0.31 + w * 0.05} ${y + h * 0.78}Z`;
  pen.fill(pale, path);
}

/** Spots, stripes, scales or hairs, the same on a monster and on its balloon */
function skinMarks(pen: Pen, coat: Coat, kind: number, shape: string, rx: number, ry: number, y: number) {
  pen.inside(shape, () => {
    let path = '';
    if (kind === 0) {
      for (const [sx, sy, r] of [[-0.78, -0.42, 0.2], [0.8, -0.5, 0.17], [-0.86, 0.36, 0.15], [0.84, 0.34, 0.2], [-0.42, -0.92, 0.15], [0.46, -0.9, 0.12], [-0.5, 0.86, 0.17], [0.42, 0.9, 0.14]]) path += `E${sx * rx} ${y + sy * ry} ${r * rx} ${r * rx * 0.86}`;
      pen.fill(coat.mark, path);
    } else if (kind === 1) {
      for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
        const sy = y + (-0.72 + i * 0.44) * ry;
        path += `M${side * rx * 1.2} ${sy - ry * 0.12}L${side * rx * 0.52} ${sy + ry * 0.03}L${side * rx * 1.2} ${sy + ry * 0.13}Z`;
      }
      pen.fill(coat.mark, path);
    } else if (kind === 2) {
      const step = rx * 0.32;
      for (let row = -4; row <= 4; row++) for (let col = -4; col <= 4; col++) {
        const [cx, cy] = [(col + (row % 2 ? 0.5 : 0)) * step, y + row * step * 0.72];
        if ((cx / rx) ** 2 + ((cy - y) / ry) ** 2 > 0.42) path += `M${say(cx - step * 0.42)} ${say(cy)}Q${say(cx)} ${say(cy + step * 0.66)} ${say(cx + step * 0.42)} ${say(cy)}`;
      }
      pen.line(coat.mark, 2.2, path);
    } else {
      for (let i = 0; i < 22; i++) {
        const angle = i * 2.4;
        const reach = 0.66 + ((i * 7) % 5) * 0.075;
        const [cx, cy] = [Math.cos(angle) * rx * reach, y + Math.sin(angle) * ry * reach];
        path += `M${say(cx)} ${say(cy)}l`.replace('l', '') + `L${say(cx + 2)} ${say(cy + ry * 0.16)}`;
      }
      pen.line(coat.mark, 2.4, path);
    }
  });
}

/** Slime that runs down from a line, in long and short drops */
function drip(pen: Pen, color: string, x: number, y: number, w: number, bulge: number, long: number, own: readonly number[]) {
  const count = Math.max(3, Math.round(w / 15));
  const step = w / count;
  let edge = `M${say(x - w / 2)} ${say(y)}Q${say(x)} ${say(y - bulge)} ${say(x + w / 2)} ${say(y)}`;
  for (let i = count - 1; i >= 0; i--) {
    const left = x - w / 2 + i * step;
    const reach = long * mix(0.3, 1, own[i % own.length]) * (i % 2 ? 0.7 : 1);
    const lift = bulge * 2 * ((i + 0.5) / count) * (1 - (i + 0.5) / count);
    edge += `L${say(left + step * 0.86)} ${say(y - lift * 0.4 + reach)}Q${say(left + step * 0.5)} ${say(y - lift * 0.4 + reach + step * 0.62)} ${say(left + step * 0.14)} ${say(y - lift * 0.4 + reach)}L${say(left)} ${say(y - lift * 0.4 + 2)}`;
  }
  edge += 'Z';
  pen.line(pen.ink, EDGE * 1.4, edge);
  pen.fill(color, edge);
  return `E${say(x - w * 0.24)} ${say(y - bulge * 0.26)} ${say(w * 0.07)} 2.2 -0.2`;
}

function monster(pen: Pen, coat: Coat, beast: Beast, skin: number, slimy: number, own: readonly number[]) {
  if (beast.behind) pen.whole(coat.horn, beast.behind);
  pen.whole(coat.skin, beast.skin, beast.limbs, beast.thick);
  skinMarks(pen, coat, skin, beast.skin, 40, 46, 4);
  if (beast.belly) pen.fill(lerpColor(coat.skin, coat.pale, 0.42), beast.belly);
  for (const [x, y, r] of beast.eyes) eye(pen, coat, x, y, r);
  maw(pen, coat, beast.mouth);
  if (slimy > 0) {
    const { x, y, w, h } = beast.mouth;
    const long = 9 + slimy * 14;
    const drop = `M${say(x - w * 0.36)} ${say(y + h * 0.56)}L${say(x - w * 0.34)} ${say(y + h * 0.7 + long)}Q${say(x - w * 0.24)} ${say(y + h * 0.7 + long + 7)} ${say(x - w * 0.15)} ${say(y + h * 0.7 + long)}L${say(x - w * 0.12)} ${say(y + h * 0.84)}Q${say(x - w * 0.02)} ${say(y + h + long * 0.34)} ${say(x + w * 0.06)} ${say(y + h * 0.84)}Z`;
    if (own[0] < 0.75) {
      pen.line(pen.ink, EDGE, drop);
      pen.fill(coat.slime, drop);
    }
  }
}

/** A band along a curve from 0.1 to its end, with a half width and a sideways sway */
function ribbon(at: (t: number, side: number) => Dot, half: (t: number) => number, sway: (t: number) => number): string {
  const steps = Array.from({ length: 13 }, (_, i) => 0.1 + (i / 12) * 0.9);
  return jagged([...steps.map((t) => at(t, sway(t) + half(t))), ...steps.reverse().map((t) => at(t, sway(t) - half(t)))]);
}

function balloon(pen: Pen, coat: Coat, voice: Voice, tip: Dot, skin: number, slimy: number, own: readonly number[]) {
  const [tx, ty] = tip;
  // The tail is part of the body, so both have one outline. It leaves the mouth
  // sideways and then turns up, which keeps it off the eyes.
  const [kx, ky] = [Math.min(tx + 58, 22), ty + 2];
  const at = (t: number, side: number): Dot => {
    const u = 1 - t;
    const [dx, dy] = [u * kx + t * (tx - kx), u * ky + t * (ty - ky)];
    const long = Math.hypot(dx, dy) || 1;
    return [2 * u * t * kx + t * t * tx - (dy / long) * side, 2 * u * t * ky + t * t * ty + (dx / long) * side];
  };
  const point = (dot: Dot) => dot.map(say).join(' ');
  let tail: string;
  if (voice.tail === 'bolt') tail = `M${point(at(0.12, 17))}L${point(at(0.36, 14))}L${point(at(0.56, 15))}L${point(at(0.52, 5))}L${point(at(0.76, 6))}L${point(at(1, 0))}L${point(at(0.8, -7))}L${point(at(0.62, -10))}L${point(at(0.64, -3))}L${point(at(0.36, -13))}L${point(at(0.12, -16))}Z`;
  else if (voice.tail === 'wave') tail = ribbon(at, (t) => 17 * (1 - t) + 2, (t) => Math.sin(t * TAU * 1.25) * 6 * t);
  else tail = ribbon(at, (t) => 18 * (1 - t) ** 0.8 + 1, () => 0);
  if (voice.behind) pen.whole(coat.horn, voice.behind);
  pen.whole(coat.voice, voice.shape + tail);
  skinMarks(pen, coat, skin, voice.shape, 54, 41, 0);
  if (slimy > 0) {
    const shine = drip(pen, coat.slime, mix(-10, 10, own[1]), -30, 72, 34, 6 + slimy * 20, own);
    pen.fill(coat.pale, shine);
  }
  // Face
  const { eyes, mouth } = voice;
  const brow = contrastingColor(coat.voice, [coat.ink, coat.pale], 2.4);
  if (eyes === 'happy') pen.line(brow, 4.4, 'M-31 -9Q-22 -21 -13 -9M13 -9Q22 -21 31 -9');
  else if (eyes === 'squeezed') pen.line(brow, 4.4, 'M-30 -19L-15 -11L-30 -4M30 -19L15 -11L30 -4');
  else if (eyes === 'many') for (const [x, y, r] of [[-31, -10, 8], [0, -17, 11], [31, -10, 8]]) eye(pen, coat, x, y, r, 0);
  else {
    for (const side of [-1, 1]) eye(pen, coat, side * 20, -13, eyes === 'round' ? 11 : 10, side * -0.2);
    if (eyes === 'sleepy') for (const side of [-1, 1]) {
      pen.fill(coat.voice, `M${side * 20 - 12} -13C${side * 20 - 12} -30 ${side * 20 + 12} -30 ${side * 20 + 12} -13Z`);
      pen.line(coat.ink, 3, `M${side * 20 - 11.6} -13L${side * 20 + 11.6} -13`);
    }
    if (eyes === 'angry') pen.line(coat.ink, 5, 'M-34 -28L-10 -21M34 -28L10 -21');
  }
  maw(pen, coat, mouth);
  teeth(pen, coat, mouth);
}

/** Loose drops, stars and tiny one-eyed creatures between the big ones; about 50 from the middle to the edge */
function crumb(pen: Pen, coat: Coat, kind: number, slime: number) {
  if (kind < 0.42 * slime + 0.12) {
    pen.whole(coat.slime, 'M0 -44C12 -20 30 -6 30 12C30 32 14 42 0 42C-14 42 -30 32 -30 12C-30 -6 -12 -20 0 -44Z');
    pen.fill(coat.pale, 'E-12 14 5 9 0.3');
    if (kind < 0.2) eye(pen, coat, 4, 10, 12);
  } else if (kind < 0.8) {
    pen.whole(coat.skin, 'E0 0 28 27', 'M-12 22L-16 40M12 22L16 40M0 -24Q2 -38 12 -42', 7);
    eye(pen, coat, 0, -4, 13);
    pen.line(coat.ink, 3.4, 'M-9 15Q0 21 9 15');
  } else {
    pen.whole(coat.horn, jagged(around(0, 0, 40, 40, 12, (i) => (i % 2 ? 0.52 : 1))));
  }
}

// scheme-mode: semantic — every monster takes a palette colour and lends it to its voice, green for the slime, darkest for outlines
export const monsterRoarBalloons: PatternGenerator = {
  name: 'monster-roar-balloons',
  displayName: 'Monster Roar Balloons',
  description:
    'Friendly monsters of all shapes roar, burp, sing, sneeze and giggle, and their speech balloons are monsters too: spiky, furry or slimy, in the skin of the speaker, with teeth, horns and eyes of their own.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { width, height } = options;
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const monsterSize = getParam(options, paramDefs, 'monsterSize');
    const balloonMix = getParam(options, paramDefs, 'balloonMix');
    const slime = getParam(options, paramDefs, 'slime');
    const granularity = getParam(options, paramDefs, 'granularity');
    const layout = forkRand(rand);
    const [firstVoice, wallRoll] = rolls(rand, 2);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.15 && contrastRatio(color, ink) >= 1.3);
    const poor = found.length < 2;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const colors = poor ? [tint(0.3), tint(0.62), tint(0.46)] : found;
    const red = poor ? tint(0.5) : nearestHue(found, 355);
    const goo = poor ? tint(0.86) : lerpColor(nearestHue(withoutColor(found, red), 110), pale, 0.42);
    const wall = poor ? (wallRoll < 0.5 ? tint(0.94) : tint(0.8)) : wallRoll < 0.6 ? lerpColor(pale, pick(found, wallRoll / 0.6), 0.16) : lerpColor(pick(found, (wallRoll - 0.6) / 0.4), pale, 0.72);

    // ── Wall with big soft dots, on the same endless plane as the monsters ──
    const unit = (Math.min(width, height) / granularity) * monsterSize;
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    const cell = unit * 0.075;
    const [across, down] = [Math.ceil(width / 2 / cell) + 1, Math.ceil(height / 2 / (cell * 0.86)) + 1];
    ctx.fillStyle = lerpColor(wall, contrastingColor(wall, [ink, pale], 2), 0.09);
    ctx.beginPath();
    for (let row = -down; row <= down; row++) for (let col = -across; col <= across; col++) {
      const [x, y] = [width / 2 + (col + (row % 2 ? 0.5 : 0)) * cell, height / 2 + row * cell * 0.86];
      ctx.moveTo(x + cell * 0.22, y);
      ctx.arc(x, y, cell * 0.22, 0, TAU);
    }
    ctx.fill();

    const pen = new Pen(ctx, ink);
    const items = tossLayout(layout, {
      width,
      height,
      granularity: granularity / monsterSize,
      gap: 0,
      tiers: [
        { radius: 0.27, jitter: 0.06 },
        { radius: 0.17, jitter: 0.1 },
        { radius: 0.105, jitter: 0.12 },
        { radius: 0.036, jitter: 0.25, fill: 0.8 },
      ],
    });
    // Small loose things lie at the back; then large monsters, with the smaller ones in front.
    for (const { x, y, r, rotation, tier, rand: own } of [...items.filter((item) => item.tier === 3), ...items.filter((item) => item.tier < 3)]) {
      const [kindRoll, toneRoll, hornRoll, skinRoll, voiceRoll, flip, slimeRoll, lift] = rolls(own, 8);
      const wet = rolls(own, 8);
      const reach = r * 1.35;
      if (Math.abs(x - width / 2) > width / 2 + reach || Math.abs(y - height / 2) > height / 2 + reach) continue;
      const skin = pick(colors, toneRoll);
      const others = withoutColor(colors, skin);
      const horn = contrastingColor(skin, [pick(others, hornRoll), ...others, pale], 1.25);
      const coat: Coat = {
        skin,
        voice: lerpColor(skin, pale, poor ? 0.3 : 0.24),
        mark: contrastingColor(skin, [lerpColor(skin, ink, 0.34), lerpColor(skin, pale, 0.5)], 1.35),
        horn,
        iris: pick(others, 1 - hornRoll),
        pale,
        ink,
        maw: lerpColor(red, ink, 0.72),
        tongue: lerpColor(red, pale, 0.2),
        slime: contrastingColor(skin, [goo, lerpColor(goo, pale, 0.5)], 1.12),
      };
      ctx.save();
      ctx.translate(x, y);
      if (tier === 3) {
        ctx.rotate((rotation - Math.PI) * 0.14);
        ctx.scale(r / 50, r / 50);
        crumb(pen, coat, kindRoll, slime);
      } else {
        const size = r / 88;
        ctx.scale(size * (flip < 0.5 ? 1 : -1), size);
        const beast = pick(BEASTS, kindRoll);
        const kinds = Math.round(balloonMix);
        const voice = VOICES[(Math.floor(firstVoice * VOICES.length) + Math.floor(voiceRoll * kinds)) % VOICES.length];
        const marks = Math.floor(skinRoll * 4);
        const slimy = Math.max(0, Math.min(1, (slime * 1.25 - slimeRoll) * 1.6));
        ctx.fillStyle = withAlpha(ink, 0.2);
        ctx.beginPath();
        ctx.ellipse(-34, 88, 48, 8, 0, 0, TAU);
        ctx.fill();
        ctx.translate(-36, 40);
        monster(pen, coat, beast, marks, slimy, wet);
        const [bx, by] = [66, -78 - lift * 8];
        const grow = 0.98;
        ctx.save();
        ctx.translate(bx, by);
        ctx.scale(grow, grow);
        voice.mark(pen, contrastingColor(wall, [horn, skin, ink], 1.8));
        const { mouth } = beast;
        balloon(pen, coat, voice, [(mouth.x - bx) / grow, (mouth.y + mouth.h * 0.3 - by) / grow], marks, slimy, wet);
        ctx.restore();
        teeth(pen, coat, mouth);
      }
      ctx.restore();
    }
  },
};
