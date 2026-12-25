import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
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
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, traceClosedPath, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bayAngle', label: 'Bay Angle', min: 50, max: 90, step: 5, defaultValue: 65 },
  { type: 'slider', key: 'occupancy', label: 'Occupancy', min: 0.35, max: 0.95, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'carMix', label: 'Car Mix', min: 0.2, max: 1, step: 0.1, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** Sizes in canvas short sides. Cars are drawn in car widths. */
const CAR = 0.108;
const BAY = 0.146;
const BAY_LENGTH = 0.27;
const LANE = 0.23;
const STRIP = 0.085;

interface Colors {
  asphalt: string;
  patch: string;
  paint: string;
  curb: string;
  grass: string;
  leaves: string[];
  glass: string;
  ink: string;
  pale: string;
  lamp: string;
  brake: string;
  bodies: string[];
  bays: string[];
  skin: string;
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function slab(ctx: Ctx, x: number, y: number, w: number, h: number, r: number | number[], color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function shape(ctx: Ctx, color: string, points: readonly (readonly [number, number])[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

type Kind = 'saloon' | 'hatch' | 'estate' | 'mini' | 'offroad' | 'open' | 'pickup' | 'van' | 'camper' | 'scooter';
/** Length in car widths. */
const LENGTHS: Record<Kind, number> = {
  saloon: 2.2,
  hatch: 1.85,
  estate: 2.25,
  mini: 1.45,
  offroad: 2.15,
  open: 2,
  pickup: 2.4,
  van: 2.42,
  camper: 2.42,
  scooter: 1.1,
};
/** The everyday ones first; `carMix` lets in the rest. */
const KINDS: Kind[] = ['saloon', 'hatch', 'saloon', 'estate', 'mini', 'van', 'offroad', 'open', 'pickup', 'scooter', 'camper'];

interface Car {
  kind: Kind;
  color: string;
  rand: Rand;
}

/** Outline of the body with the nose at +x. */
function traceBody(ctx: Ctx, l: number, nose: number, tail: number) {
  const [x, y] = [l / 2, 0.5];
  ctx.beginPath();
  ctx.moveTo(-x + tail, -y);
  ctx.lineTo(x - nose * 1.6, -y);
  ctx.quadraticCurveTo(x - nose * 0.2, -y * 0.94, x - nose * 0.12, -y * 0.55);
  ctx.quadraticCurveTo(x + 0.02, 0, x - nose * 0.12, y * 0.55);
  ctx.quadraticCurveTo(x - nose * 0.2, y * 0.94, x - nose * 1.6, y);
  ctx.lineTo(-x + tail, y);
  ctx.quadraticCurveTo(-x, y * 0.96, -x, y * 0.6);
  ctx.lineTo(-x, -y * 0.6);
  ctx.quadraticCurveTo(-x, -y * 0.96, -x + tail, -y);
  ctx.closePath();
}

function drawCar(ctx: Ctx, car: Car, colors: Colors) {
  const { kind, color, rand } = car;
  const [extra, second, load] = rolls(rand, 3);
  const l = LENGTHS[kind];
  const x = l / 2;
  const dark = lerpColor(color, colors.ink, 0.28);
  const light = lerpColor(color, colors.pale, 0.24);
  const accent = contrastingColor(color, [pick(withoutColor(colors.bodies, color), second), colors.pale, colors.ink], 1.5);
  if (kind === 'scooter') {
    ctx.lineCap = 'round';
    slab(ctx, -0.55, -0.075, 1.1, 0.15, 0.07, colors.ink);
    slab(ctx, -0.42, -0.16, 0.5, 0.32, 0.14, color);
    slab(ctx, -0.34, -0.11, 0.36, 0.22, 0.1, colors.ink);
    slab(ctx, 0.2, -0.15, 0.22, 0.3, 0.1, color);
    slab(ctx, 0.25, -0.31, 0.08, 0.62, 0.04, colors.ink);
    disc(ctx, 0.42, 0, 0.06, 0.08, colors.lamp);
    slab(ctx, -0.64, -0.14, 0.24, 0.28, 0.05, accent);
    return;
  }
  const boxy = kind === 'van' || kind === 'camper';
  // Mirrors and wheels peep out at the sides.
  for (const side of [-1, 1]) {
    slab(ctx, -x * 0.68, side * 0.5 - 0.035, 0.32, 0.07, 0.03, colors.ink);
    slab(ctx, x * 0.5, side * 0.5 - 0.035, 0.32, 0.07, 0.03, colors.ink);
    slab(ctx, boxy ? x * 0.62 : x * 0.27, side * 0.555 - 0.05, 0.1, 0.1, 0.04, dark);
  }
  ctx.fillStyle = color;
  traceBody(ctx, l, boxy ? 0.16 : 0.26, 0.16);
  ctx.fill();
  ctx.save();
  ctx.clip();
  for (const side of [-1, 1]) {
    slab(ctx, x - 0.17, side * 0.34 - 0.11, 0.2, 0.22, 0.07, colors.lamp);
    slab(ctx, -x - 0.02, side * 0.36 - 0.12, 0.08, 0.24, 0.03, colors.brake);
  }
  ctx.restore();

  const cabin = (front: number, back: number, rearGlass = true) => {
    // Windscreen, side windows and rear window as one dark band, then the roof on top.
    ctx.fillStyle = colors.glass;
    ctx.beginPath();
    ctx.moveTo(front + 0.17, -0.27);
    ctx.quadraticCurveTo(front + 0.25, 0, front + 0.17, 0.27);
    ctx.lineTo(front - 0.02, 0.44);
    ctx.lineTo(back + 0.06, 0.44);
    ctx.lineTo(rearGlass ? back - 0.17 : back, 0.31);
    ctx.lineTo(rearGlass ? back - 0.17 : back, -0.31);
    ctx.lineTo(back + 0.06, -0.44);
    ctx.lineTo(front - 0.02, -0.44);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.055;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(front - 0.05, side * 0.36);
      ctx.lineTo(front + 0.2, side * 0.27);
      ctx.moveTo((front + back) / 2 - 0.02, side * 0.36);
      ctx.lineTo((front + back) / 2 - 0.02, side * 0.46);
      if (rearGlass) {
        ctx.moveTo(back + 0.05, side * 0.36);
        ctx.lineTo(back - 0.2, side * 0.31);
      }
    }
    ctx.stroke();
    slab(ctx, back + 0.02, -0.365, front - back - 0.06, 0.73, 0.1, light);
    shape(ctx, withAlpha(colors.pale, 0.35), [[front + 0.06, -0.3], [front + 0.17, -0.25], [front + 0.2, -0.1], [front + 0.05, -0.16]]);
  };
  const crease = (from: number, to: number, spread = 0.3) => {
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.035;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(from, side * spread);
      ctx.lineTo(to, side * spread * 0.72);
    }
    ctx.stroke();
  };

  if (kind === 'saloon') {
    cabin(x * 0.36, -x * 0.52);
    crease(x * 0.6, x * 0.86);
    if (extra < 0.22) slab(ctx, -0.12, -0.13, 0.12, 0.26, 0.04, colors.lamp);
  } else if (kind === 'hatch' || kind === 'mini') {
    cabin(x * 0.34, -x * 0.74);
    crease(x * 0.62, x * 0.84);
    if (kind === 'mini' || extra < 0.3) {
      for (const y of [-0.12, 0.12]) slab(ctx, -x * 0.68, y - 0.055, x * 0.95, 0.11, 0, accent);
      for (const y of [-0.12, 0.12]) slab(ctx, x * 0.62, y - 0.055, x * 0.3, 0.11, 0, accent);
    } else if (extra < 0.65) {
      slab(ctx, -x * 0.3, -0.2, x * 0.42, 0.4, 0.07, colors.glass);
    }
  } else if (kind === 'estate' || kind === 'offroad') {
    cabin(x * 0.36, -x * 0.78);
    crease(x * 0.6, x * 0.86);
    ctx.strokeStyle = colors.ink;
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    for (const side of [-0.29, 0.29]) {
      ctx.moveTo(-x * 0.68, side);
      ctx.lineTo(x * 0.24, side);
    }
    for (const at of [-0.55, -0.2, 0.12]) {
      ctx.moveTo(x * at, -0.33);
      ctx.lineTo(x * at, 0.33);
    }
    ctx.stroke();
    if (load < 0.34) {
      slab(ctx, -x * 0.64, -0.24, x * 0.8, 0.48, 0.12, accent);
      slab(ctx, -x * 0.5, -0.03, x * 0.52, 0.06, 0.03, lerpColor(accent, colors.ink, 0.35));
    } else if (load < 0.66) {
      for (const [y, board] of [[-0.14, accent], [0.14, colors.pale]] as const) {
        ctx.fillStyle = board;
        ctx.beginPath();
        ctx.ellipse(-x * 0.2, y, x * 0.72, 0.115, 0, 0, TAU);
        ctx.fill();
        slab(ctx, -x * 0.86, y - 0.015, x * 1.3, 0.03, 0, colors.ink);
      }
    }
    if (kind === 'offroad') {
      disc(ctx, -x - 0.05, 0, 0.09, 0.24, colors.ink);
      slab(ctx, x * 0.62, -0.14, x * 0.2, 0.28, 0.04, dark);
    }
  } else if (kind === 'open') {
    slab(ctx, -x * 0.46, -0.38, x * 0.84, 0.76, 0.14, colors.ink);
    shape(ctx, colors.glass, [[x * 0.34, -0.36], [x * 0.46, -0.28], [x * 0.5, 0], [x * 0.46, 0.28], [x * 0.34, 0.36], [x * 0.38, 0]]);
    for (const y of [-0.19, 0.19]) {
      slab(ctx, -x * 0.2, y - 0.14, 0.32, 0.28, 0.08, accent);
      slab(ctx, -x * 0.28, y - 0.13, 0.13, 0.26, 0.05, lerpColor(accent, colors.ink, 0.2));
    }
    ctx.strokeStyle = colors.pale;
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.arc(x * 0.26, -0.19, 0.09, 0, TAU);
    ctx.stroke();
    slab(ctx, -x * 0.7, -0.38, x * 0.2, 0.76, 0.08, accent);
    crease(x * 0.6, x * 0.86);
  } else if (kind === 'pickup') {
    cabin(x * 0.42, -x * 0.1);
    crease(x * 0.62, x * 0.86);
    slab(ctx, -x * 0.92, -0.4, x * 0.74, 0.8, 0.05, lerpColor(color, colors.ink, 0.5));
    for (let i = 0; i < 3; i++) slab(ctx, -x * 0.88, -0.29 + i * 0.24, x * 0.66, 0.09, 0, dark);
    if (load < 0.65) {
      slab(ctx, -x * 0.84, -0.3, 0.4, 0.34, 0.03, accent);
      slab(ctx, -x * 0.5, -0.02, 0.28, 0.32, 0.03, colors.pale);
      disc(ctx, -x * 0.7, 0.23, 0.13, 0.13, colors.leaves[0]);
    }
  } else {
    // Van: a short nose, the windscreen right behind it, then a long roof.
    shape(ctx, colors.glass, [[x * 0.66, -0.42], [x * 0.84, -0.32], [x * 0.88, 0], [x * 0.84, 0.32], [x * 0.66, 0.42]]);
    shape(ctx, withAlpha(colors.pale, 0.35), [[x * 0.72, -0.34], [x * 0.81, -0.29], [x * 0.84, -0.08], [x * 0.73, -0.12]]);
    slab(ctx, -x * 0.95, -0.42, x * 1.62, 0.84, 0.07, light);
    if (kind === 'van') {
      ctx.strokeStyle = lerpColor(light, colors.ink, 0.16);
      ctx.lineWidth = 0.035;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        ctx.moveTo(-x * 0.8 + i * x * 0.25, -0.34);
        ctx.lineTo(-x * 0.8 + i * x * 0.25, 0.34);
      }
      ctx.stroke();
      if (extra < 0.5) {
        for (const y of [-0.16, 0.16]) slab(ctx, -x * 0.88, y - 0.025, x * 1.35, 0.05, 0, colors.ink);
        for (let i = 0; i < 9; i++) slab(ctx, -x * 0.82 + i * x * 0.145, -0.16, 0.04, 0.32, 0, colors.ink);
      }
    } else {
      slab(ctx, -x * 0.95, -0.12, x * 1.62, 0.24, 0, accent);
      slab(ctx, -x * 0.5, -0.24, x * 0.56, 0.48, 0.05, colors.pale);
      slab(ctx, -x * 0.44, -0.18, x * 0.44, 0.36, 0.03, colors.glass);
      disc(ctx, x * 0.36, 0, 0.12, 0.12, colors.pale);
    }
  }
}

function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

function drawTree(ctx: Ctx, r: number, color: string, rand: Rand, sun: number, colors: Colors) {
  const [turn, blossom, uneven] = rolls(rand, 3);
  const lobes = 9;
  const crown = (scale: number, x: number, y: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.72 * scale, 0, TAU);
    for (let i = 0; i < lobes; i++) {
      const a = turn * TAU + (i / lobes) * TAU;
      const d = r * scale * (0.68 + 0.07 * Math.sin(i * 2.4 + uneven * TAU));
      ctx.moveTo(x + Math.cos(a) * d + r * 0.31 * scale, y + Math.sin(a) * d);
      ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.31 * scale, 0, TAU);
    }
    ctx.fill();
  };
  const [sx, sy] = [Math.cos(sun) * r * 0.13, Math.sin(sun) * r * 0.13];
  crown(1, 0, 0, lerpColor(color, colors.ink, 0.3));
  crown(0.82, sx, sy, color);
  const light = lerpColor(color, colors.pale, 0.28);
  for (let i = 0; i < 6; i++) {
    const a = turn * TAU + (i / 6) * TAU;
    const d = r * (i % 2 === 0 ? 0.5 : 0.36);
    disc(ctx, Math.cos(a) * d + sx * 1.6, Math.sin(a) * d + sy * 1.6, r * 0.17, r * 0.14, light);
  }
  disc(ctx, sx * 2, sy * 2, r * 0.16, r * 0.16, light);
  if (blossom < 0.35) {
    for (let i = 0; i < 9; i++) {
      const a = turn * 9 + i * 2.4;
      disc(ctx, Math.cos(a) * r * 0.24 * Math.sqrt(i), Math.sin(a) * r * 0.24 * Math.sqrt(i), r * 0.065, r * 0.065, colors.pale);
    }
  }
}

/** Direction arrow of one unit length, pointing at +x; `bend` turns its head left or right. */
function traceArrow(ctx: Ctx, bend: number) {
  ctx.beginPath();
  const straight = [[-0.5, -0.06], [0.1, -0.06], [0.1, -0.2], [0.5, 0], [0.1, 0.2], [0.1, 0.06], [-0.5, 0.06]];
  const turning = [[-0.5, -0.06], [0.18, -0.06], [0.18, 0.16], [0.32, 0.16], [0.12, 0.46], [-0.08, 0.16], [0.06, 0.16], [0.06, 0.06], [-0.5, 0.06]];
  for (const [x, y] of bend === 0 ? straight : turning) ctx.lineTo(x, bend === 0 ? y : y * bend);
  ctx.closePath();
}

// scheme-mode: semantic — asphalt from the darkest colour, bg or the palest for paint, greens for trees, the rest for cars
export const parkingLotOverhead: PatternGenerator = {
  name: 'parking-lot-overhead',
  displayName: 'Parking Lot Overhead',
  description:
    'Car park from above: rows of angled parking bays with small cars, vans, a pickup, scooters and one badly parked car, painted arrows, empty spaces, trees on grass islands and long shadows.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');
    const slope = (getParam(options, paramDefs, 'bayAngle') * Math.PI) / 180;
    const occupancy = getParam(options, paramDefs, 'occupancy');
    const carMix = getParam(options, paramDefs, 'carMix');

    const plan = forkRand(rand);
    const bayAt = forkPlaces(rand);
    const laneAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const glow = (color: string) => contrastRatio(color, '#000000');
    const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
    const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
    const rich = pool.length > 2;
    const day = glow(bg) > 6;
    const ink = lerpColor(darkest, '#000000', 0.25);
    const pale = lerpColor(palest, '#ffffff', 0.4);
    const { h, s } = rgbToHsl(...hexToRgb(nearestHue(pool, 215)));
    const asphalt = rich ? rgbToHex(...hslToRgb(h, Math.min(s, 17), day ? 42 : 25)) : lerpColor(bg, pool[0], day ? 0.5 : 0.24);
    const leaf = rich ? nearestHue(pool, 135) : day ? pool[0] : lerpColor(bg, pool[0], 0.62);
    const bodies = [...pool, pale].filter((color) => contrastRatio(color, asphalt) >= 1.3);
    const colors: Colors = {
      asphalt,
      patch: lerpColor(asphalt, day ? ink : pale, 0.07),
      paint: lerpColor(pale, asphalt, 0.08),
      curb: lerpColor(pale, asphalt, 0.24),
      grass: rich ? lerpColor(leaf, asphalt, 0.32) : lerpColor(asphalt, day ? bg : pool[0], 0.32),
      leaves: rich ? [leaf, lerpColor(leaf, nearestHue(pool, 55), 0.42), leaf] : [leaf],
      glass: lerpColor(ink, rich ? nearestHue(pool, 215) : asphalt, 0.22),
      ink,
      pale,
      lamp: rich ? lerpColor(pale, nearestHue(pool, 50), 0.35) : pale,
      brake: rich ? nearestHue(pool, 5) : ink,
      bodies: bodies.length > 1 ? bodies : [pale, ink],
      bays: rich ? withoutColor(pool, leaf).filter((color) => rgbToHsl(...hexToRgb(color)).s > 20) : [lerpColor(asphalt, pool[0], 0.4)],
      skin: !rich
        ? pale
        : hasWarmth([bg, ...fgColors])
          ? '#d9a27c'
          : contrastingColor(asphalt, [lerpColor(palest, darkest, 0.24), palest], 1.6),
    };
    if (colors.bays.length === 0) colors.bays.push(lerpColor(asphalt, pool[0], 0.4));

    const depth = BAY_LENGTH * Math.sin(slope) + BAY * Math.cos(slope) * 0.55;
    const shift = depth / Math.tan(slope);
    const pitch = BAY / Math.sin(slope);
    const module = depth * 2 + LANE + STRIP;
    const angle = (plan() < 0.5 ? -1 : 1) * (0.1 + plan() * 0.2);
    const phaseY = (plan() - 0.5) * module;
    const sun = plan() * TAU;
    const way = plan() < 0.5 ? 1 : -1;
    const [castX, castY] = [Math.cos(sun + Math.PI), Math.sin(sun + Math.PI)];
    const reach = Math.hypot(width, height) / 2 / unit;
    const firstRow = Math.floor((-reach - phaseY) / module) - 1;
    const lastRow = Math.ceil((reach - phaseY) / module) + 1;
    const span = Math.ceil(reach / pitch) + 3;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    ctx.fillStyle = colors.asphalt;
    ctx.fillRect(-reach, -reach, reach * 2, reach * 2);

    interface Bay {
      x: number;
      y: number;
      /** Direction from the strip to the driving lane. */
      out: number;
      island: boolean;
      row: number;
      side: 1 | -1;
      index: number;
      base: number;
      lean: number;
    }
    const bays: Bay[] = [];
    const flow = (lane: number) => (lane % 2 === 0 ? 1 : -1) * way;
    for (let row = firstRow; row <= lastRow; row++) {
      for (const side of [-1, 1] as const) {
        const base = phaseY + row * module + (side * STRIP) / 2;
        if (Math.abs(base) > reach + depth) continue;
        // Bays on both sides of a one-way lane open against its traffic.
        const lean = -flow(side < 0 ? row - 1 : row) * shift;
        const [slide, every, first] = rolls(bayAt(row, side, 7001), 3);
        const gap = 6 + Math.floor(every * 3);
        for (let index = -span; index <= span; index++) {
          const x = (index + slide) * pitch;
          bays.push({
            x: x + pitch / 2 + lean / 2,
            y: base + (side * depth) / 2,
            out: Math.atan2(side * depth, lean),
            island: (((index + Math.floor(first * gap)) % gap) + gap) % gap === 0,
            row,
            side,
            index,
            base,
            lean,
          });
        }
      }
    }
    const corner = (bay: Bay, u: number, v: number) => ({
      x: bay.x - pitch / 2 - bay.lean / 2 + u * pitch + v * bay.lean,
      y: bay.base + bay.side * depth * v,
    });
    const outline = (bay: Bay, inset: number, from = 0, to = 1) => {
      const points = [corner(bay, inset, from), corner(bay, 1 - inset, from), corner(bay, 1 - inset, to), corner(bay, inset, to)];
      points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
    };

    // Coloured bays: charging points and reserved places.
    for (const bay of bays) {
      const [paint, color] = rolls(bayAt(bay.row, bay.side, bay.index, 11), 2);
      if (bay.island || paint > 0.1) continue;
      const fill = pick(colors.bays, color);
      ctx.fillStyle = lerpColor(colors.asphalt, fill, 0.72);
      ctx.beginPath();
      outline(bay, 0);
      ctx.fill();
      ctx.save();
      ctx.translate(bay.x, bay.y);
      ctx.rotate(bay.out + Math.PI / 2);
      ctx.scale(0.05, 0.05);
      ctx.fillStyle = colors.paint;
      ctx.beginPath();
      if (paint < 0.06) {
        for (const [x, y] of [[0.3, -1.2], [-0.7, 0.2], [-0.05, 0.2], [-0.3, 1.2], [0.7, -0.25], [0.05, -0.25]]) ctx.lineTo(x, y);
      } else {
        ctx.moveTo(0, 0.95);
        ctx.bezierCurveTo(-1.5, -0.2, -0.75, -1.15, 0, -0.45);
        ctx.bezierCurveTo(0.75, -1.15, 1.5, -0.2, 0, 0.95);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = colors.paint;
    ctx.lineWidth = 0.0095;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    for (const bay of bays) {
      const [from, to] = [corner(bay, 0, 0), corner(bay, 0, 1)];
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();

    // Paint in the driving lanes: arrows, crossings and the traffic that uses them.
    interface Parked {
      x: number;
      y: number;
      turn: number;
      car: Car;
    }
    const cars: Parked[] = [];
    const walkers: { x: number; y: number; turn: number; rand: Rand }[] = [];
    const slot = 0.56;
    const chooseCar = (own: Rand): Car => {
      const [kind, mixed, color] = rolls(own, 3);
      const choice = KINDS.slice(0, Math.max(2, Math.round(carMix * KINDS.length)));
      // A low mix keeps mostly to the everyday models.
      return { kind: mixed < carMix ? pick(choice, kind) : pick(KINDS.slice(0, 2), kind), color: pick(colors.bodies, color), rand: own };
    };
    for (let lane = firstRow; lane <= lastRow; lane++) {
      const y = phaseY + (lane + 0.5) * module;
      if (Math.abs(y) > reach + LANE) continue;
      const start = laneAt(lane, 9001)();
      for (let i = Math.floor(-reach / slot) - 1; i * slot < reach + slot; i++) {
        const own = laneAt(lane, i);
        const [kind, dx, bend, person] = rolls(own, 4);
        const x = (i + start + (dx - 0.5) * 0.2) * slot;
        const heading = flow(lane) > 0 ? 0 : Math.PI;
        if (kind < 0.52) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(heading);
          ctx.scale(0.24, 0.24);
          ctx.fillStyle = colors.paint;
          traceArrow(ctx, bend < 0.6 ? 0 : bend < 0.8 ? -1 : 1);
          ctx.fill();
          ctx.restore();
        } else if (kind < 0.66) {
          ctx.fillStyle = colors.paint;
          for (let s = 0; s < 6; s++) ctx.fillRect(x - 0.075, y - LANE / 2 + 0.014 + (s * LANE) / 6, 0.15, LANE / 12);
          if (person < 0.75) walkers.push({ x: x + (bend - 0.5) * 0.06, y: y + (person - 0.38) * 0.2, turn: bend < 0.5 ? Math.PI / 2 : -Math.PI / 2, rand: own });
        } else if (kind < 0.66 + occupancy * 0.3) {
          const car = chooseCar(own);
          cars.push({ x, y, turn: heading + (bend - 0.5) * 0.12, car: car.kind === 'scooter' ? { ...car, kind: 'hatch' } : car });
        } else if (person < 0.5) {
          walkers.push({ x, y: y + (person - 0.25) * 0.2, turn: heading + (bend - 0.5) * 1.6, rand: own });
        }
      }
    }

    // Strips between two rows: planted ones and paved footpaths.
    const trees: { x: number; y: number; r: number; rand: Rand }[] = [];
    for (let row = firstRow; row <= lastRow; row++) {
      const y = phaseY + row * module;
      if (Math.abs(y) > reach + STRIP) continue;
      const planted = ((row % 2) + 2) % 2 === 0;
      ctx.fillStyle = colors.curb;
      ctx.fillRect(-reach, y - STRIP / 2, reach * 2, STRIP);
      ctx.fillStyle = planted ? colors.grass : lerpColor(colors.curb, colors.asphalt, 0.35);
      ctx.fillRect(-reach, y - STRIP / 2 + 0.011, reach * 2, STRIP - 0.022);
      const step = planted ? 0.36 : 0.075;
      for (let i = Math.floor(-reach / step); i * step < reach + step; i++) {
        const own = treeAt(row, i);
        const [there, dx, size] = rolls(own, 3);
        if (planted) {
          if (there < 0.62) trees.push({ x: (i + dx * 0.5) * step, y: y + (size - 0.5) * 0.02, r: 0.07 + size * 0.042, rand: own });
          else for (let b = 0; b < 3; b++) disc(ctx, (i + dx * 0.4 + b * 0.2) * step, y, 0.026, 0.022, colors.leaves[0]);
        } else {
          ctx.fillStyle = colors.curb;
          ctx.fillRect(i * step, y - STRIP / 2, 0.006, STRIP);
          if (there < 0.05) walkers.push({ x: i * step, y, turn: dx < 0.5 ? 0 : Math.PI, rand: own });
        }
      }
    }
    for (const bay of bays) {
      if (!bay.island) continue;
      const own = treeAt(bay.row, bay.index, bay.side, 3);
      const size = own();
      ctx.lineJoin = 'round';
      ctx.fillStyle = colors.curb;
      ctx.strokeStyle = colors.curb;
      ctx.lineWidth = 0.024;
      ctx.beginPath();
      outline(bay, 0.1, -0.02, 0.93);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = colors.grass;
      ctx.beginPath();
      outline(bay, 0.13, 0.01, 0.9);
      ctx.fill();
      trees.push({ ...corner(bay, 0.5, 0.52), r: 0.082 + size * 0.035, rand: own });
    }

    // Cars. Now and then somebody takes two bays.
    const ODD_EVERY = 9;
    const taken = new Set<string>();
    const oddAt = (row: number, side: number, index: number) => {
      const block = Math.floor(index / ODD_EVERY);
      const [there, where] = rolls(bayAt(row, block, 5005), 2);
      return there < 0.5 && side === (where < 0.5 ? -1 : 1) && index === block * ODD_EVERY + 2 + Math.floor(((where * 2) % 1) * 5);
    };
    const free = new Map(bays.map((bay) => [`${bay.row}/${bay.side}/${bay.index}`, !bay.island]));
    for (const bay of bays) {
      const next = `${bay.row}/${bay.side}/${bay.index + 1}`;
      if (oddAt(bay.row, bay.side, bay.index) && !bay.island && free.get(next)) taken.add(next);
    }
    for (const bay of bays) {
      const key = `${bay.row}/${bay.side}/${bay.index}`;
      const own = bayAt(bay.row, bay.side, bay.index);
      const [there, nose, slip, twist] = rolls(own, 4);
      if (bay.island || taken.has(key)) continue;
      const odd = taken.has(`${bay.row}/${bay.side}/${bay.index + 1}`);
      if (!odd && there > occupancy) continue;
      const car = chooseCar(own);
      const facing = bay.out + (nose < 0.7 ? Math.PI : 0);
      if (odd) {
        cars.push({
          x: bay.x + pitch * 0.55,
          y: bay.y + bay.side * 0.02,
          turn: facing + (twist < 0.5 ? -1 : 1) * 0.42,
          car: car.kind === 'scooter' || car.kind === 'van' || car.kind === 'camper' ? { ...car, kind: 'saloon' } : car,
        });
      } else if (car.kind === 'scooter') {
        const pair = own() < 0.6;
        const [ax, ay] = [Math.cos(bay.out + Math.PI / 2), Math.sin(bay.out + Math.PI / 2)];
        for (const lane of pair ? [-0.032, 0.032] : [0]) {
          cars.push({
            x: bay.x + ax * lane - Math.cos(bay.out) * 0.05,
            y: bay.y + ay * lane - Math.sin(bay.out) * 0.05,
            turn: bay.out + Math.PI + (twist - 0.5) * 0.4,
            car: { ...car, color: lane > 0 ? car.color : pick(colors.bodies, slip), rand: forkRand(own) },
          });
        }
      } else {
        const push = (slip - 0.5) * 0.03 - 0.004;
        cars.push({
          x: bay.x + Math.cos(bay.out) * push,
          y: bay.y + Math.sin(bay.out) * push,
          turn: facing + (twist - 0.5) * 0.09,
          car,
        });
      }
    }

    // One path for all shadows, so they never darken each other.
    ctx.fillStyle = withAlpha(ink, day ? 0.36 : 0.5);
    ctx.beginPath();
    const cast = (points: Point[], length: number) => {
      traceClosedPath(ctx, hull([...points, ...points.map((p) => ({ x: p.x + castX * length, y: p.y + castY * length }))]), false);
    };
    const visibleAt = (x: number, y: number) => Math.hypot(x, y) < reach + 0.35;
    const shown = cars.filter(({ x, y }) => visibleAt(x, y));
    for (const { x, y, turn, car } of shown) {
      const [l, w] = [(LENGTHS[car.kind] / 2) * CAR, (car.kind === 'scooter' ? 0.16 : 0.5) * CAR];
      const tall = car.kind === 'van' || car.kind === 'camper' ? 0.082 : car.kind === 'scooter' ? 0.03 : 0.056;
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const corners = [[l, w * 0.6], [l * 0.88, w], [-l * 0.92, w], [-l, w * 0.7], [-l, -w * 0.7], [-l * 0.92, -w], [l * 0.88, -w], [l, -w * 0.6]];
      cast(corners.map(([u, v]) => ({ x: x + u * c - v * s, y: y + u * s + v * c })), tall);
    }
    const around = (x: number, y: number, r: number) =>
      Array.from({ length: 14 }, (_, i) => ({ x: x + Math.cos((i / 14) * TAU) * r, y: y + Math.sin((i / 14) * TAU) * r }));
    const standing = trees.filter(({ x, y }) => visibleAt(x, y));
    for (const { x, y, r } of standing) cast(around(x, y, r * 0.96), r * 1.25);
    for (const { x, y } of walkers) cast(around(x, y, 0.014), 0.075);
    ctx.fill();

    for (const { x, y, turn, car } of shown) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(CAR, CAR);
      drawCar(ctx, car, colors);
      ctx.restore();
    }
    for (const walker of walkers) {
      const [shirt, hair, trolley] = rolls(walker.rand, 3);
      const color = pick(colors.bodies, shirt);
      ctx.save();
      ctx.translate(walker.x, walker.y);
      ctx.rotate(walker.turn);
      ctx.scale(0.036, 0.036);
      if (trolley < 0.55) {
        ctx.strokeStyle = colors.pale;
        ctx.lineWidth = 0.13;
        ctx.strokeRect(0.95, -0.5, 1.4, 1);
        ctx.beginPath();
        for (const at of [1.3, 1.65, 2]) {
          ctx.moveTo(at, -0.5);
          ctx.lineTo(at, 0.5);
        }
        ctx.stroke();
        slab(ctx, 1.1, -0.35, 0.6, 0.6, 0.1, pick(colors.bodies, hair));
        slab(ctx, 1.65, -0.1, 0.55, 0.45, 0.1, pick(colors.bodies, trolley));
        for (const side of [-1, 1]) slab(ctx, 0.1, side * 0.5 - 0.11, 0.85, 0.22, 0.1, colors.skin);
      }
      disc(ctx, 0, 0, 0.36, 0.72, color);
      disc(ctx, 0.06, 0, 0.36, 0.34, hair < 0.5 ? colors.ink : contrastingColor(color, [colors.brake, colors.ink], 1.4));
      ctx.restore();
    }
    for (const tree of standing) {
      const color = pick(colors.leaves, tree.rand());
      ctx.save();
      ctx.translate(tree.x, tree.y);
      drawTree(ctx, tree.r, color, tree.rand, sun, colors);
      ctx.restore();
    }
    ctx.restore();
  },
};
