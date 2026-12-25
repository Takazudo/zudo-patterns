import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beams', label: 'Beam Width', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swell', label: 'Swell', min: 0.3, max: 1.4, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

/** The colours of everything a beam can cross. There is one set for the dark and one for the light. */
interface Tones {
  sky: string;
  star: string;
  moon: string;
  halo: string;
  cloud: string;
  sea: (depth: number) => string;
  foam: (depth: number) => string;
  rock: string;
  rockLit: string;
  grass: string;
  walls: readonly string[];
  roofs: readonly string[];
  window: string;
  hull: string;
  sail: string;
}

interface Livery {
  stripe: string;
  base: string;
  cap: string;
  glass: string;
  line: string;
  shade: string;
  design: number;
}

interface Station {
  x: number;
  /** Waterline of the rock. */
  y: number;
  /** Height of the tower. */
  size: number;
  /** 0 far away, 1 near. */
  depth: number;
  own: readonly number[];
  livery: Livery;
  face: 1 | -1;
}

// ── Lighthouse: the tower stands on the origin and is one unit high ─────────

const LAMP = 0.885;
const FOOT = 0.125;
const NECK = 0.078;

function drawTower(ctx: Ctx, { stripe, base, cap, glass, line, shade, design }: Livery, outline: number) {
  const half = (h: number) => mix(FOOT, NECK, h / 0.78) + 0.03 * Math.max(0, 1 - h / 0.1) ** 2;
  const trace = () => {
    ctx.beginPath();
    for (let i = 0; i <= 10; i++) ctx.lineTo(-half((i / 10) * 0.78), (-i / 10) * 0.78);
    for (let i = 10; i >= 0; i--) ctx.lineTo(half((i / 10) * 0.78), (-i / 10) * 0.78);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.strokeStyle = line;
  ctx.lineWidth = outline * 2;
  trace();
  ctx.stroke();
  for (const [x, y, w, h] of [[-0.115, -0.822, 0.23, 0.045], [-0.066, -0.945, 0.132, 0.13]] as const) ctx.strokeRect(x, y, w, h);
  ctx.beginPath();
  ctx.moveTo(-0.086, -0.94);
  ctx.quadraticCurveTo(-0.05, -1.01, 0, -1.025);
  ctx.quadraticCurveTo(0.05, -1.01, 0.086, -0.94);
  ctx.stroke();

  ctx.save();
  trace();
  ctx.clip();
  ctx.fillStyle = base;
  ctx.fillRect(-0.3, -0.8, 0.6, 0.82);
  ctx.fillStyle = stripe;
  if (design === 0) {
    for (const from of [0.08, 0.36, 0.64]) ctx.fillRect(-0.3, -from - 0.14, 0.6, 0.14);
  } else if (design === 1) {
    for (let i = -1; i < 5; i++) poly(ctx, stripe, [[-0.2, -i * 0.24], [0.2, -i * 0.24 - 0.17], [0.2, -i * 0.24 - 0.29], [-0.2, -i * 0.24 - 0.12]]);
  } else if (design === 2) {
    ctx.fillRect(-0.3, -0.8, 0.6, 0.24);
    ctx.fillRect(-0.3, -0.3, 0.6, 0.31);
  } else {
    for (let row = 0; row < 6; row++) {
      const [y, h] = [-0.06 - row * 0.12, 0.12];
      for (let col = -2; col < 2; col++) {
        if ((row + col) % 2 === 0) {
          const w = half(row * 0.12 + 0.06) * 0.66;
          ctx.fillRect(col * w, y - h, w, h);
        }
      }
    }
  }
  ctx.fillStyle = shade;
  poly(ctx, shade, [[0.035, 0.02], [0.02, -0.8], [0.3, -0.8], [0.3, 0.02]]);
  ctx.restore();

  // Door and windows.
  ctx.fillStyle = line;
  ctx.beginPath();
  ctx.moveTo(-0.034, 0);
  ctx.lineTo(-0.034, -0.055);
  ctx.arc(0, -0.055, 0.034, Math.PI, TAU);
  ctx.lineTo(0.034, 0);
  ctx.fill();
  for (const [x, y] of [[-0.012, 0.29], [0.012, 0.5], [-0.008, 0.69]]) {
    rect(ctx, line, x - 0.019, -y - 0.028, 0.038, 0.062, 0.018);
    rect(ctx, glass, x - 0.011, -y - 0.02, 0.022, 0.046, 0.01);
  }
  // Gallery with its railing, lantern room, dome.
  rect(ctx, cap, -0.115, -0.805, 0.23, 0.03, 0.008);
  poly(ctx, cap, [[-0.08, -0.77], [0.08, -0.77], [0.1, -0.785], [-0.1, -0.785]]);
  ctx.fillStyle = glass;
  ctx.fillRect(-0.058, -0.94, 0.116, 0.135);
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.009;
  ctx.beginPath();
  for (const x of [-0.058, -0.02, 0.02, 0.058]) {
    ctx.moveTo(x, -0.94);
    ctx.lineTo(x, -0.805);
  }
  ctx.stroke();
  ctx.strokeStyle = cap;
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  ctx.moveTo(-0.112, -0.848);
  ctx.lineTo(0.112, -0.848);
  for (let i = 0; i <= 6; i++) {
    ctx.moveTo(-0.112 + i * 0.0373, -0.848);
    ctx.lineTo(-0.112 + i * 0.0373, -0.8);
  }
  ctx.stroke();
  ctx.fillStyle = cap;
  ctx.beginPath();
  ctx.moveTo(-0.084, -0.935);
  ctx.quadraticCurveTo(-0.06, -1.0, 0, -1.012);
  ctx.quadraticCurveTo(0.06, -1.0, 0.084, -0.935);
  ctx.closePath();
  ctx.fill();
  disc(ctx, cap, 0, -1.025, 0.016);
  ctx.fillRect(-0.005, -1.09, 0.01, 0.07);
}

function drawCottage(ctx: Ctx, x: number, y: number, s: number, wall: string, roof: string, window: string, line: string, flip: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s * flip, s);
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.1;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [px, py] of [[-0.5, 0.2], [-0.5, -0.46], [-0.6, -0.46], [-0.36, -0.92], [0.36, -0.92], [0.6, -0.46], [0.5, -0.46], [0.5, 0.2]]) ctx.lineTo(px, py);
  ctx.closePath();
  ctx.stroke();
  rect(ctx, roof, 0.12, -1.08, 0.14, 0.3);
  rect(ctx, wall, -0.5, -0.5, 1, 0.75);
  poly(ctx, roof, [[-0.6, -0.46], [-0.36, -0.92], [0.36, -0.92], [0.6, -0.46]]);
  rect(ctx, window, -0.34, -0.34, 0.22, 0.24);
  rect(ctx, window, 0.18, -0.34, 0.22, 0.24);
  rect(ctx, line, -0.06, -0.32, 0.18, 0.6);
  ctx.restore();
}

/** A rock in the sea with a lighthouse, a few cottages and surf around its foot. One unit is the tower's height. */
function drawStation(ctx: Ctx, { x, y, size, own, livery, face, depth }: Station, tones: Tones, detail: boolean) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size * face, size);
  const [r1, r2, r3, r4, r5, r6, r7] = own;
  const plateau = -0.15 - r1 * 0.05;
  const left = -0.3 - r2 * 0.12;
  const right = 0.62 + r3 * 0.26;
  const ridge: Dot[] = [
    [left - 0.1, 0.12],
    [left, -0.03],
    [left + 0.09, -0.05],
    [left + 0.14, plateau + 0.02],
    [-0.14, plateau],
    [0.18, plateau],
    [0.27, plateau + 0.045],
    [0.4 + r4 * 0.05, plateau + 0.05],
    [0.5 + r4 * 0.06, plateau + 0.085],
    [right - 0.06, -0.05],
    [right, -0.03],
    [right + 0.12, 0.12],
  ];
  poly(ctx, tones.rock, ridge);
  // Facets that catch the moonlight.
  poly(ctx, tones.rockLit, [ridge[3], ridge[4], [-0.17, -0.02], [left + 0.13, 0.12], [left + 0.08, -0.03]]);
  poly(ctx, tones.rockLit, [[0.02, plateau + 0.03], [0.13, plateau + 0.03], [0.17, -0.03], [0.09, 0.12], [-0.02, 0.12], [0.04, -0.04]]);
  poly(ctx, tones.rockLit, [[0.36, plateau + 0.08], [0.47, plateau + 0.09], [0.55, 0.12], [0.4, 0.12]]);
  poly(ctx, tones.grass, [[left + 0.13, plateau + 0.025], [-0.15, plateau - 0.004], [0.18, plateau - 0.004], [0.27, plateau + 0.04], [0.45, plateau + 0.045], [0.52, plateau + 0.085], [0.4, plateau + 0.07], [0.28, plateau + 0.075], [0.2, plateau + 0.03], [0, plateau + 0.035], [-0.12, plateau + 0.022]]);

  const line = livery.line;
  if (detail) {
    const spots: Dot[] = [[0.215, plateau + 0.022], [0.335, plateau + 0.05], [0.445, plateau + 0.07]];
    spots.forEach(([px, py], i) => {
      if (i === 2 && r5 < 0.45) return;
      drawCottage(ctx, px, py, 0.1 + ((r6 + i * 0.37) % 1) * 0.03, pick(tones.walls, (r7 + i * 0.41) % 1), pick(tones.roofs, (r5 + i * 0.57) % 1), tones.window, line, 1);
    });
  }
  ctx.save();
  ctx.translate(-0.03, plateau + 0.008);
  drawTower(ctx, livery, detail ? 0.012 : 0.02);
  ctx.restore();
  // Surf.
  ctx.fillStyle = tones.foam(depth);
  ctx.beginPath();
  const bumps = 9;
  for (let i = 0; i < bumps; i++) {
    const px = mix(left - 0.1, right + 0.12, (i + 0.5) / bumps);
    const r = 0.036 + ((own[i % 7] * 7.3) % 1) * 0.03;
    ctx.moveTo(px + r * 1.5, 0.045);
    ctx.ellipse(px, 0.045, r * 1.5, r, 0, 0, TAU);
  }
  ctx.fill();
  ctx.restore();
}

function drawBoat(ctx: Ctx, x: number, y: number, s: number, tones: Tones, kind: number, face: number, lamp: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s * face, s);
  if (kind < 0.55) {
    poly(ctx, tones.sail, [[0.02, -1.55], [0.02, -0.3], [0.86, -0.3]]);
    poly(ctx, tones.sail, [[-0.08, -1.3], [-0.08, -0.3], [-0.62, -0.3]]);
    rect(ctx, tones.hull, -0.05, -1.62, 0.05, 1.5);
  } else {
    rect(ctx, tones.sail, -0.36, -0.68, 0.5, 0.5, 0.05);
    rect(ctx, tones.window, -0.24, -0.56, 0.2, 0.18);
    rect(ctx, tones.hull, -0.42, -0.76, 0.64, 0.1, 0.03);
    rect(ctx, tones.hull, 0.42, -1.1, 0.05, 0.95);
    disc(ctx, lamp, 0.445, -1.12, 0.11);
  }
  poly(ctx, tones.hull, [[-0.92, -0.22], [1.08, -0.26], [0.78, 0.22], [-0.7, 0.22]]);
  ctx.restore();
}

// scheme-mode: semantic — the darkest colour makes the night, the lightest and warmest make the light
export const lighthouseBeamCoast: PatternGenerator = {
  name: 'lighthouse-beam-coast',
  displayName: 'Lighthouse Beam Coast',
  description:
    'A night coast with striped lighthouses on rocks, wide light beams that recolour the dark sky and sea, layered waves, small cottages with lit windows and boats under the moon. Nautical, ocean, travel.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerSize = getParam(options, paramDefs, 'towerSize');
    const beams = getParam(options, paramDefs, 'beams');
    const swell = getParam(options, paramDefs, 'swell');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);

    const short = Math.min(width, height);
    const unit = short / granularity;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 10);

    // ── Colours ──
    const all = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [all[0], all[all.length - 1]];
    const bright = all.filter((color) => color === pale || contrastRatio(color, ink) >= 1.9);
    const colors = withoutColor(bright, pale);
    const vivid = withoutColor(fgColors, pale).filter((color) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color)) >= 40);
    const blue = nearestHue(vivid.length > 0 ? vivid : withoutColor([...fgColors, bg], pale), 215);
    const warm = nearestHue(colors, 45);
    const single = colors.length === 1 && colors[0] === pale;
    const sky = lerpColor(ink, blue, single ? 0 : 0.28);
    const water = contrastRatio(blue, sky) > 1.25 && !single ? blue : lerpColor(ink, pale, 0.34);
    const beam = single ? lerpColor(pale, ink, 0.06) : lerpColor(warm, pale, 0.42);
    const lamp = contrastingColor(beam, [pale, warm], 1.05);
    const dusk = (color: string, t: number) => lerpColor(color, sky, t);
    const glow = (color: string, t: number) => lerpColor(color, beam, t);
    const seaAt = (depth: number) => lerpColor(sky, water, mix(0.3, 0.95, depth));
    const leaf = nearestHue(colors, 130);
    const stone = lerpColor(ink, lerpColor(nearestHue(colors, 300), pale, 0.25), single ? 0.2 : 0.42);
    const night: Tones = {
      sky,
      star: pale,
      moon: lerpColor(pale, warm, 0.15),
      halo: lerpColor(sky, water, 0.3),
      cloud: lerpColor(sky, water, 0.55),
      sea: seaAt,
      foam: (depth) => lerpColor(seaAt(depth), pale, 0.62),
      rock: dusk(stone, 0.15),
      rockLit: lerpColor(stone, pale, 0.2),
      grass: dusk(leaf, 0.4),
      walls: [dusk(pale, 0.3), ...colors.map((color) => dusk(color, 0.4))],
      roofs: colors.map((color) => dusk(color, 0.3)),
      window: lamp,
      hull: contrastingColor(water, [dusk(nearestHue(colors, 5), 0.15), ink, pale], 1.3),
      sail: dusk(pale, 0.12),
    };
    const lit: Tones = {
      sky: beam,
      star: lerpColor(beam, pale, 0.8),
      moon: pale,
      halo: lerpColor(beam, pale, 0.35),
      cloud: lerpColor(beam, pale, 0.6),
      sea: (depth) => lerpColor(beam, water, mix(0.16, 0.5, depth)),
      foam: () => pale,
      rock: glow(stone, 0.28),
      rockLit: glow(stone, 0.52),
      grass: glow(leaf, 0.15),
      walls: [pale, ...colors.map((color) => glow(color, 0.1))],
      roofs: colors,
      window: ink,
      hull: nearestHue(colors, 5) === beam ? ink : nearestHue(colors, 5),
      sail: pale,
    };
    // The middle of a beam is brighter still.
    const brighter = (color: string, t = 0.42) => lerpColor(color, pale, single ? t * 0.5 : t);
    const core: Tones = {
      ...lit,
      sky: brighter(lit.sky, 0.55),
      halo: brighter(lit.halo, 0.7),
      cloud: brighter(lit.cloud, 0.8),
      sea: (depth) => brighter(lit.sea(depth), 0.4),
      rock: brighter(lit.rock, 0.2),
      rockLit: brighter(lit.rockLit, 0.3),
    };

    // ── Layout ──
    const horizon = (height * mix(0.44, 0.54, scene[0])) / Math.max(1, granularity) ** 0.45;
    const deep = height - horizon;
    const side = scene[1] < 0.5 ? -1 : 1;
    const bandCount = Math.max(5, Math.min(26, Math.round(6.4 * granularity ** 0.75 * Math.max(1, deep / short / 0.7))));
    const bands = Array.from({ length: bandCount }, (_, i) => {
      const depth = i / (bandCount - 1);
      return { depth, y: horizon + deep * (0.02 + 0.93 * depth ** 1.25), scale: mix(0.3, 1, depth), shift: rolls(place(1, i), 3) };
    });

    const liveryFor = (own: readonly number[]): Livery => {
      const stripe = pick(colors, own[7]);
      return {
        stripe: single ? ink : stripe,
        base: pale,
        cap: single ? lerpColor(pale, ink, 0.3) : contrastingColor(sky, [pick(withoutColor(colors, stripe), own[8]), stripe, pale], 2),
        glass: lamp,
        line: lerpColor(ink, sky, 0.5),
        shade: withAlpha(ink, 0.16),
        design: Math.floor(own[9] * 4),
      };
    };
    // Lighthouses stand on a few of the bands: far ones small, the last one big and near.
    const stationRows = Math.max(3, Math.round(3 * granularity ** 0.6));
    const stations: (Station & { band: number })[] = [];
    const lowest = mix(0.8, 0.94, Math.min(1, (granularity - 1) / 2));
    for (let row = stationRows - 1; row >= 0; row--) {
      const nearest = row === stationRows - 1;
      const depth = nearest ? 1 : (row / (stationRows - 1)) * 1.06;
      const band = Math.round(Math.min(1, depth) * lowest * (bandCount - 1));
      const size = (short / granularity ** 0.85) * mix(0.17, 0.62, (depth * 0.8) ** 1.2) * towerSize;
      const pitch = Math.max(size * 2.7, unit * mix(1.15, 1.75, depth));
      const [shiftRoll] = rolls(place(2, row), 1);
      const lead =
        row >= stationRows - 2
          ? (nearest ? side : -side) * Math.min(width * mix(0.2, 0.32, shiftRoll), pitch * 0.5)
          : (shiftRoll - 0.5) * Math.min(width * 0.8, pitch);
      const reach = Math.ceil(width / 2 / pitch) + 1;
      for (let i = -reach; i <= reach; i++) {
        const own = rolls(place(3, row, i), 14);
        const x = width / 2 + lead + (i + (i === 0 ? 0 : (own[10] - 0.5) * 0.3)) * pitch;
        if (i !== 0 && own[11] < 0.18) continue;
        // Nearer towers keep a clear outline: nothing stands right behind them.
        if (stations.some((other) => other.band !== band && Math.abs(other.x - x) < other.size * 0.2 + size * 0.42 && other.y - other.size * 1.25 < bands[band].y)) continue;
        stations.push({ x, y: bands[band].y - size * 0.02, size, depth: bands[band].depth, band, own, livery: liveryFor(own), face: x < width / 2 ? -1 : 1 });
      }
    }
    const boats = bands.flatMap((band, i) => {
      if (i === 0) return [];
      const size = unit * mix(0.02, 0.052, band.depth);
      const pitch = unit * mix(0.5, 0.95, band.depth);
      const reach = Math.ceil(width / 2 / pitch) + 1;
      return Array.from({ length: reach * 2 + 1 }, (_, k) => {
        const own = rolls(place(4, i, k - reach), 5);
        return { band: i, x: width / 2 + (k - reach + own[0] * 0.8) * pitch, y: band.y, size, kind: own[1], face: own[2] < 0.5 ? -1 : 1, there: own[3] < 0.36 };
      }).filter(({ x, y, there }) => there && !stations.some((station) => Math.abs(station.x - x) < station.size * 0.95 && y > station.y - station.size * 0.35 && y < station.y + station.size * 0.4));
    });

    const moonR = (short * mix(0.075, 0.11, scene[2])) / granularity ** 0.35;
    const moon = { x: width / 2 - side * width * mix(0.02, 0.2, scene[3]), y: Math.max(moonR * 1.5, horizon * mix(0.24, 0.5, scene[4])) };
    const stars = tossLayout(rand, {
      width,
      height,
      granularity: Math.min(granularity, 2),
      gap: 0.03,
      tiers: [{ radius: 0.014, jitter: 0.3, fill: 0.12 }, { radius: 0.0055, jitter: 0.4, fill: 0.16 }],
    }).filter(({ x, y }) => y < horizon - 4 && Math.hypot(x - moon.x, y - moon.y) > moonR * 1.7);
    const clouds = tossLayout(rand, { width, height, granularity: Math.min(granularity, 2.5), gap: 0.08, tiers: [{ radius: 0.17, jitter: 0.35, fill: 0.62 }] })
      .filter(({ y, r }) => y < horizon - r * 0.3)
      .map(({ x, y, r, rand: random }) => ({ x, y, r, own: rolls(random, 4) }));

    // ── Painting, once in the dark and once in the light ──
    const paint = (tones: Tones) => {
      ctx.fillStyle = tones.sky;
      ctx.fillRect(-1, -1, width + 2, height + 2);
      disc(ctx, tones.halo, moon.x, moon.y, moonR * 1.5);
      disc(ctx, tones.moon, moon.x, moon.y, moonR);
      for (const [px, py, pr] of [[-0.32, -0.2, 0.2], [0.3, 0.3, 0.26], [0.22, -0.42, 0.12]]) {
        disc(ctx, lerpColor(tones.moon, tones.halo, 0.28), moon.x + px * moonR, moon.y + py * moonR, pr * moonR);
      }
      for (const { x, y, r, tier } of stars) {
        ctx.fillStyle = tones.star;
        ctx.beginPath();
        if (tier === 1) ctx.arc(x, y, Math.max(0.8, r * 0.6), 0, TAU);
        else {
          for (let i = 0; i < 8; i++) {
            const reach = i % 2 ? r * 0.28 : r * 1.25;
            ctx.lineTo(x + Math.cos((i / 8) * TAU) * reach, y + Math.sin((i / 8) * TAU) * reach);
          }
        }
        ctx.fill();
      }
      for (const { x, y, r, own } of clouds) {
        const thick = r * 0.13;
        rect(ctx, tones.cloud, x - r, y, r * 2, thick, thick / 2);
        rect(ctx, tones.cloud, x - r * mix(0.7, 0.3, own[0]), y - thick * 0.9, r * mix(0.9, 1.2, own[1]), thick, thick / 2);
        rect(ctx, tones.cloud, x - r * mix(0.4, -0.1, own[2]), y + thick * 0.9, r * mix(0.7, 1, own[3]), thick, thick / 2);
      }
      bands.forEach((band, i) => {
        const { y, depth, scale, shift } = band;
        const wavelength = unit * 0.3 * scale;
        const rise = unit * 0.052 * scale * swell;
        const offset = shift[0] * wavelength;
        // Stand behind this band's crest: rocks and boats rest in the water.
        for (const boat of boats) if (boat.band === i) drawBoat(ctx, boat.x, boat.y - rise * 0.2, boat.size, tones, boat.kind, boat.face, lamp);
        for (const station of stations) if (station.band === i) drawStation(ctx, station, tones, station.size > 70);
        const count = Math.ceil(width / wavelength) + 3;
        const crest = (drop: number, begin: boolean) => {
          for (let k = -1; k < count; k++) {
            const x0 = (k - 0.5) * wavelength + offset - wavelength / 2;
            const top = (n: number) => y + drop - rise * (0.55 + 0.45 * Math.sin(n * 1.7 + shift[1] * TAU));
            const low = y + drop + rise * 0.75;
            if (k === -1 && begin) ctx.moveTo(x0, top(k));
            // Round troughs meet in crests that lean forward a little.
            ctx.bezierCurveTo(x0 + wavelength * 0.1, low, x0 + wavelength * 0.64, low + rise * 0.3, x0 + wavelength, top(k + 1));
          }
        };
        ctx.fillStyle = tones.sea(depth);
        ctx.beginPath();
        crest(0, true);
        ctx.lineTo(width + wavelength * 2, height + 2);
        ctx.lineTo(-wavelength * 2, height + 2);
        ctx.closePath();
        ctx.fill();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = tones.foam(depth);
        ctx.lineWidth = Math.max(1, unit * 0.0062 * scale);
        ctx.beginPath();
        crest(0, true);
        ctx.stroke();
        ctx.strokeStyle = lerpColor(tones.sea(depth), tones.foam(depth), 0.32);
        ctx.beginPath();
        crest(rise * 0.5 + unit * 0.014 * scale, true);
        ctx.stroke();
        // The moon's path on the water.
        const next = bands[i + 1]?.y ?? height;
        const [w1, w2] = [moonR * mix(0.75, 1.5, depth) * mix(0.6, 1, shift[1]), moonR * mix(0.4, 1, shift[2])];
        const thick = Math.max(1.5, unit * 0.011 * scale);
        rect(ctx, withAlpha(tones.moon, 0.8), moon.x - w1 + (shift[2] - 0.5) * moonR * 0.5, mix(y + rise * 0.5, next, 0.42), w1 * 2, thick, thick / 2);
        rect(ctx, withAlpha(tones.moon, 0.55), moon.x - w2 + (shift[1] - 0.5) * moonR * 1.2, mix(y + rise * 0.5, next, 0.42) + thick * 2.2, w2 * 2, thick, thick / 2);
      });
    };

    const nearBand = Math.max(...stations.map((station) => station.band));
    const shortBeams = granularity >= 1.6;
    const wedges = stations.flatMap(({ x, y, size, own, face, band }) => {
      if (x < -size * 0.2 || x > width + size * 0.2) return [];
      const plateau = -0.15 - own[0] * 0.05 + 0.008;
      const from = { x: x - 0.03 * size * face, y: y + (plateau - LAMP + 0.012) * size };
      const near = band === nearBand;
      if (!near && own[13] > (granularity > 1.3 ? 0.42 : 0.7)) return [];
      // Beams rise a little on one side, so they sweep over the sky more than over the sea.
      const inward = x < width / 2 ? 1 : -1;
      const tilt = mix(0.03, 0.2, own[12]) * inward * (near ? -1 : own[13] < 0.25 ? -1 : 0.6);
      const long = shortBeams ? (near ? 2.1 : 2.6) * size : width * 1.4;
      const half = (near ? 0.07 : 0.045) * beams;
      const main = { from, long, half, angle: (inward > 0 ? 0 : Math.PI) + tilt };
      return near ? [main, { ...main, angle: main.angle + Math.PI }] : [main];
    });
    const inBeams = (share: number, tones: Tones) => {
      ctx.save();
      ctx.beginPath();
      for (const { from, long, half, angle } of wedges) {
        ctx.moveTo(from.x, from.y);
        ctx.arc(from.x, from.y, long, angle - half * share, angle + half * share);
        ctx.closePath();
      }
      ctx.clip();
      paint(tones);
      ctx.restore();
    };

    paint(night);
    // A beam that stops inside the picture fades out in flat steps.
    if (shortBeams) {
      for (const { from, long, half, angle } of wedges) {
        for (const [start, end, alpha] of [[1, 1.22, 0.5], [1.22, 1.48, 0.32], [1.48, 1.78, 0.17], [1.78, 2.12, 0.08]]) {
          ctx.fillStyle = withAlpha(beam, alpha);
          ctx.beginPath();
          ctx.arc(from.x, from.y, long * end, angle - half, angle + half);
          ctx.arc(from.x, from.y, long * start, angle + half, angle - half, true);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
    inBeams(1, lit);
    inBeams(0.42, core);
    for (const { from } of wedges) disc(ctx, withAlpha(pale, 0.55), from.x, from.y, unit * 0.022);
    ctx.restore();
  },
};
