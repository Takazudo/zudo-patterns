import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stackHeight', label: 'Stack Height', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'cranes', label: 'Cranes', min: 0.6, max: 1.8, step: 0.1, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// ── The slanted view: `a` runs to the lower right, `b` to the lower left, `z` up

const SLANT = Math.cos(Math.PI / 6);
const at = (a: number, b: number, z = 0): Dot => [(a - b) * SLANT, (a + b) / 2 - z];

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, ...points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function strokes(ctx: Ctx, color: string, width: number, segments: readonly (readonly [Dot, Dot])[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (const [from, to] of segments) {
    ctx.moveTo(from[0], from[1]);
    ctx.lineTo(to[0], to[1]);
  }
  ctx.stroke();
}

/** The upright side that faces the lower left: `b` is fixed. */
const wallB = (ctx: Ctx, color: string, b: number, a0: number, a1: number, z0: number, z1: number) => poly(ctx, color, [at(a0, b, z0), at(a1, b, z0), at(a1, b, z1), at(a0, b, z1)]);
/** The upright side that faces the lower right: `a` is fixed. */
const wallA = (ctx: Ctx, color: string, a: number, b0: number, b1: number, z0: number, z1: number) => poly(ctx, color, [at(a, b0, z0), at(a, b1, z0), at(a, b1, z1), at(a, b0, z1)]);
const floor = (ctx: Ctx, color: string, a0: number, a1: number, b0: number, b1: number, z = 0) => poly(ctx, color, [at(a0, b0, z), at(a1, b0, z), at(a1, b1, z), at(a0, b1, z)]);

interface Faces {
  top: string;
  /** Faces the lower left. */
  side: string;
  /** Faces the lower right. */
  end: string;
}

function block(ctx: Ctx, { top, side, end }: Faces, a0: number, a1: number, b0: number, b1: number, z0: number, z1: number) {
  wallB(ctx, side, b1, a0, a1, z0, z1);
  wallA(ctx, end, a1, b0, b1, z0, z1);
  floor(ctx, top, a0, a1, b0, b1, z1);
}

interface Paint extends Faces {
  rib: string;
  mark: string;
  seam: string;
}

interface BoxSize {
  long: number;
  wide: number;
  high: number;
}

/** One ribbed box with doors at the end that faces the lower right. */
function drawBox(ctx: Ctx, a: number, b: number, z: number, { long, wide, high }: BoxSize, paint: Paint, style: number, show: { side: boolean; end: boolean; top: boolean }, px: number) {
  const { top, side, end, rib, mark, seam } = paint;
  const [a1, b1, z1] = [a + long, b + wide, z + high];
  wallB(ctx, side, b1, a, a1, z, z1);
  wallA(ctx, end, a1, b, b1, z, z1);
  floor(ctx, top, a, a1, b, b1, z1);
  const hair = Math.max(0.7 * px, 0.0028);
  if (show.side) {
    const ribs = Math.max(5, Math.min(13, Math.round(long / Math.max(0.026, 3.6 * px))));
    const lines: [Dot, Dot][] = [];
    for (let i = 1; i < ribs; i++) lines.push([at(a + (i / ribs) * long, b1, z + high * 0.1), at(a + (i / ribs) * long, b1, z + high * 0.9)]);
    strokes(ctx, rib, Math.max(0.9 * px, 0.006), lines);
    const on = (u: number, v: number) => at(a + u * long, b1, z + v * high);
    if (style < 0.26) poly(ctx, mark, [on(0.34, 0.3), on(0.66, 0.3), on(0.66, 0.72), on(0.34, 0.72)]);
    else if (style < 0.44) {
      for (const u of [0.08, 0.17]) poly(ctx, mark, [on(u, 0.12), on(u + 0.05, 0.12), on(u + 0.13, 0.88), on(u + 0.08, 0.88)]);
    } else if (style < 0.6) {
      poly(ctx, mark, Array.from({ length: 14 }, (_, i) => on(0.5 + (Math.cos((i / 14) * TAU) * 0.36 * high) / long, 0.5 + Math.sin((i / 14) * TAU) * 0.34)));
    } else if (style < 0.72) poly(ctx, mark, [on(0, 0.4), on(1, 0.4), on(1, 0.6), on(0, 0.6)]);
  }
  if (show.end) {
    const on = (u: number, v: number) => at(a1, b + u * wide, z + v * high);
    if (style > 0.9) {
      poly(ctx, mark, [on(0.16, 0.42), on(0.84, 0.42), on(0.84, 0.86), on(0.16, 0.86)]);
      strokes(ctx, end, hair * 1.3, [0.52, 0.64, 0.76].map((v) => [on(0.2, v), on(0.8, v)]));
    } else {
      strokes(ctx, mark, Math.max(0.7 * px, 0.0042), [0.2, 0.36, 0.64, 0.8].map((u) => [on(u, 0.12), on(u, 0.88)]));
      strokes(ctx, seam, hair * 1.4, [[on(0.5, 0.06), on(0.5, 0.94)]]);
      strokes(ctx, mark, Math.max(0.7 * px, 0.005), [[on(0.2, 0.42), on(0.32, 0.42)], [on(0.68, 0.42), on(0.8, 0.42)]]);
    }
  }
  if (show.top && long / px > 26) {
    const lines: [Dot, Dot][] = [];
    for (let i = 1; i < 8; i++) lines.push([at(a + (i / 8) * long, b + wide * 0.14, z1), at(a + (i / 8) * long, b + wide * 0.86, z1)]);
    strokes(ctx, side, Math.max(0.7 * px, 0.003), lines);
  }
  ctx.lineJoin = 'round';
  strokes(ctx, seam, hair, [[at(a, b1, z), at(a1, b1, z)], [at(a1, b1, z), at(a1, b, z)], [at(a1, b, z), at(a1, b, z1)], [at(a1, b, z1), at(a, b, z1)], [at(a, b, z1), at(a, b1, z1)], [at(a, b1, z1), at(a, b1, z)], [at(a1, b1, z), at(a1, b1, z1)], [at(a, b1, z1), at(a1, b1, z1)], [at(a1, b1, z1), at(a1, b, z1)]]);
}

interface CraneTones {
  main: string;
  shade: string;
  light: string;
  casing: string;
  rope: string;
  glass: string;
}

/** Lattice of a quay crane. `b` is the middle between its rails and `reach` is how far the boom goes out. */
function quayCrane(a: number, b: number, girder: number, reach: number) {
  const [wide, gauge] = [0.115, 0.14];
  const [sea, land] = [b - gauge, b + gauge];
  const peak = girder + 0.25;
  return { wide, sea, land, peak, girder, tip: sea - reach, back: land + 0.15, a };
}

function drawCraneLegs(ctx: Ctx, crane: ReturnType<typeof quayCrane>, row: 'sea' | 'land', { main, shade, casing }: CraneTones) {
  const { a, wide, girder } = crane;
  const b = crane[row];
  const w = 0.026;
  const feet: Dot[] = [];
  ctx.lineCap = 'butt';
  for (const way of [-1, 1]) line(ctx, casing, w * 1.8, at(a + way * wide, b), at(a + way * wide, b, girder));
  line(ctx, casing, w * 1.7, at(a - wide * 1.2, b, 0.035), at(a + wide * 1.2, b, 0.035));
  for (const way of [-1, 1]) {
    const [x, y] = at(a + way * wide, b);
    feet.push([x, y]);
    line(ctx, main, w, [x, y], [x, y - girder]);
    line(ctx, shade, w * 0.42, [x + w * 0.29, y], [x + w * 0.29, y - girder]);
  }
  for (const z of [0.035, girder * 0.52]) line(ctx, main, w * 0.86, at(a - wide * (z < 0.1 ? 1.2 : 1), b, z), at(a + wide * (z < 0.1 ? 1.2 : 1), b, z));
  strokes(ctx, shade, w * 0.42, [[at(a - wide, b, girder * 0.52), at(a + wide, b, girder)], [at(a + wide, b, girder * 0.52), at(a - wide, b, girder)]]);
  for (const [x, y] of feet) {
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.ellipse(x, y, 0.022, 0.014, 0, 0, TAU);
    ctx.fill();
  }
}

function drawCraneTop(ctx: Ctx, crane: ReturnType<typeof quayCrane>, tones: CraneTones, trolley: number, hang: number, drawLoad: (a: number, b: number, z: number) => void, px: number) {
  const { a, wide, sea, land, peak, girder, tip, back } = crane;
  const { main, shade, light, casing, rope, glass } = tones;
  const w = 0.028;
  const rail = wide * 0.52;
  const spot = mix(sea - 0.1, tip + 0.08, trolley);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  // Ties between the two pairs of legs.
  for (const way of [-1, 1]) {
    line(ctx, casing, w * 1.4, at(a + way * wide, sea, girder * 0.52), at(a + way * wide, land, girder * 0.52));
    line(ctx, main, w * 0.8, at(a + way * wide, sea, girder * 0.52), at(a + way * wide, land, girder * 0.52));
  }
  // The load hangs below the boom.
  strokes(ctx, rope, Math.max(px, 0.0042), [-1, 1].flatMap((way): [Dot, Dot][] => [[at(a + way * rail, spot, girder), at(a + way * rail * 1.6, spot, hang + 0.012)]]));
  drawLoad(a, spot, hang);
  // The boom: two beams with rungs.
  for (const way of [-1, 1]) line(ctx, casing, w * 1.75, at(a + way * rail, back, girder + 0.012), at(a + way * rail, tip, girder + 0.012));
  const rungs = 11;
  strokes(ctx, shade, w * 0.42, Array.from({ length: rungs + 1 }, (_, i) => [at(a - rail, mix(back, tip, i / rungs), girder + 0.012), at(a + rail, mix(back, tip, i / rungs), girder + 0.012)]));
  for (const way of [-1, 1]) {
    line(ctx, main, w, at(a + way * rail, back, girder + 0.012), at(a + way * rail, tip, girder + 0.012));
    line(ctx, light, w * 0.32, at(a + way * rail, back, girder + 0.02), at(a + way * rail, tip, girder + 0.02));
  }
  block(ctx, { top: light, side: main, end: shade }, a - rail * 0.8, a + rail * 0.8, spot - 0.03, spot + 0.03, girder + 0.016, girder + 0.036);
  // The cabin of the driver.
  block(ctx, { top: light, side: glass, end: glass }, a + rail * 0.4, a + rail * 1.4, spot + 0.05, spot + 0.095, girder - 0.05, girder - 0.004);
  // The peak and its stays.
  const top = at(a, sea, peak);
  const stays: Dot[] = [at(a, mix(sea, tip, 0.52), girder + 0.02), at(a, mix(sea, tip, 0.96), girder + 0.02), at(a, back - 0.02, girder + 0.02)];
  for (const end of stays) line(ctx, casing, w * 0.95, top, end);
  for (const end of stays) line(ctx, main, w * 0.4, top, end);
  for (const way of [-1, 1]) line(ctx, casing, w * 1.6, at(a + way * wide, sea, girder), top);
  for (const way of [-1, 1]) line(ctx, main, w * 0.85, at(a + way * wide, sea, girder), top);
  for (const b of [sea, land]) {
    line(ctx, casing, w * 1.6, at(a - wide, b, girder), at(a + wide, b, girder));
    line(ctx, main, w, at(a - wide, b, girder), at(a + wide, b, girder));
  }
  block(ctx, { top: light, side: glass, end: shade }, a - rail, a + rail, land - 0.03, land + 0.1, girder + 0.02, girder + 0.09);
}

/** A person with a helmet, standing on the origin. */
function drawWorker(ctx: Ctx, coat: string, helmet: string, legs: string) {
  ctx.lineCap = 'round';
  line(ctx, legs, 0.012, [-0.006, -0.002], [-0.004, -0.026]);
  line(ctx, legs, 0.012, [0.007, -0.001], [0.004, -0.026]);
  line(ctx, coat, 0.021, [0, -0.031], [0, -0.045]);
  ctx.fillStyle = helmet;
  ctx.beginPath();
  ctx.arc(0, -0.063, 0.0105, 0, TAU);
  ctx.fill();
}

// scheme-mode: semantic — boxes and cranes in foreground colours, ground and water as tints on bg
export const containerPortStacks: PatternGenerator = {
  name: 'container-port-stacks',
  displayName: 'Container Port Stacks',
  description:
    'A cargo port in a slanted isometric view: stacks of ribbed shipping containers with door ends, tall quay cranes, a loaded container ship, trucks and painted lines on the ground. Freight, logistics, harbour.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const stackHeight = getParam(options, paramDefs, 'stackHeight');
    const cranes = getParam(options, paramDefs, 'cranes');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity / 1.42;
    const px = 1 / unit;
    const place = forkPlaces(rand);
    const scene = rolls(forkRand(rand), 12);

    // ── Colours ──
    const all = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [all[0], all[all.length - 1]];
    const night = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const pool = fgColors.filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.3);
    const single = pool.length < 2;
    const base = pool.length > 0 ? pool : [lerpColor(ink, pale, 0.4)];
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const blue = nearestHue(base, 210);
    const ground = night ? lerpColor(bg, pale, 0.13) : lerpColor(bg, ink, 0.1);
    const groundLine = night ? lerpColor(ground, pale, 0.55) : lerpColor(bg, pale, 0.6);
    const roadway = night ? lerpColor(bg, pale, 0.07) : lerpColor(bg, ink, 0.2);
    const water = single ? lerpColor(bg, night ? pale : ink, night ? 0.22 : 0.34) : lerpColor(bg, blue, night ? 0.42 : 0.5);
    const ripple = lerpColor(water, pale, night ? 0.22 : 0.42);
    const yellow = single ? groundLine : nearestHue(base, 45);
    const paintOf = (color: string): Paint => ({
      top: lerpColor(color, pale, 0.34),
      side: color,
      end: lerpColor(color, ink, 0.26),
      rib: lerpColor(color, ink, 0.2),
      mark: contrastRatio(color, pale) > 1.7 ? lerpColor(color, pale, 0.8) : lerpColor(color, ink, 0.6),
      seam: lerpColor(color, ink, 0.55),
    });
    const tints = single ? [base[0], lerpColor(base[0], pale, 0.3), lerpColor(base[0], pale, 0.58), lerpColor(base[0], ink, 0.35)] : [...base, lerpColor(pale, ink, 0.06)];
    const paints = tints.map(paintOf);
    const strong = [...base].sort((p, q) => chroma(q) - chroma(p)).slice(0, 4);
    const craneColor = single ? (night ? pale : ink) : contrastingColor(water, [pick(strong, scene[0]), ...strong], 1.45);
    const craneTones: CraneTones = {
      main: craneColor,
      shade: lerpColor(craneColor, ink, 0.34),
      light: lerpColor(craneColor, pale, 0.5),
      casing: ground,
      rope: night ? pale : ink,
      glass: contrastingColor(craneColor, [pale, ink], 1.8),
    };
    const dark = night ? lerpColor(ink, pale, 0.06) : ink;

    // ── View ──
    const flip = scene[1] < 0.5 ? -1 : 1;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * flip, unit);
    const TALL = 1.2;
    const seen = (a: number, b: number, reach: number, tall = 0) => {
      const [x, y] = at(a, b);
      return Math.abs(x) < halfW + reach && y > -halfH - reach && y < halfH + reach + tall;
    };
    /** The stretch of a line along `a` that can touch the picture. */
    const stretch = (b: number, tall: number): readonly [number, number] => [Math.max(b - halfW / SLANT, -2 * halfH - b) - 0.1, Math.min(b + halfW / SLANT, 2 * (halfH + tall) - b) + 0.1];
    const along = (b: number, pitch: number, reach: number, tall: number, draw: (i: number) => void) => {
      const [from, to] = stretch(b, tall);
      for (let i = Math.floor((from - reach) / pitch); i <= Math.ceil((to + reach) / pitch); i++) draw(i);
    };

    // ── Strips of one stretch of the port, from the sea to the back of the yard ──
    const box: BoxSize = { long: 0.33 * boxSize, wide: 0.098 * boxSize, high: 0.102 * boxSize };
    const PERIOD = 2.06;
    const shift = 0.4 + (scene[2] - 0.5) * 0.16;
    const lead = (scene[3] - 0.5) * 0.24;
    const extent = halfH + halfW * 0.578;
    const hair = Math.max(px, 0.005);

    const stackAt = (a: number, b: number, z: number, levels: number, front: number, next: number, roll: readonly number[]) => {
      for (let level = 0; level < levels; level++) {
        const paint = paints[Math.floor(roll[level % 6] * 997 + level * 3) % paints.length];
        const style = (roll[(level + 3) % 6] * 7.13) % 1;
        drawBox(ctx, a, b, z + level * box.high, box, paint, style, { side: level >= front, end: level >= next, top: level === levels - 1 }, px);
      }
    };

    for (let p = Math.floor((-extent - TALL * 2 - shift) / PERIOD); p <= Math.ceil((extent + TALL * 2 - shift) / PERIOD); p++) {
      const origin = p * PERIOD + shift;
      const [sea, quay, road, yard, end] = [origin - 1.03, origin - 0.42, origin + 0.04, origin + 0.26, origin + 1.03];
      const own = rolls(place(1, p), 8);

      // Water and ground.
      const bandOf = (color: string, b0: number, b1: number, z = 0) => {
        const [from] = stretch(b0, 1);
        const [, to] = stretch(b1, 1);
        const [low] = stretch(b1, 1);
        const [, high] = stretch(b0, 1);
        const [lo, hi] = [Math.min(from, low) - 1, Math.max(to, high) + 1];
        if (hi > lo) floor(ctx, color, lo, hi, b0, b1, z);
      };
      bandOf(water, sea, quay);
      bandOf(ground, quay, end);
      bandOf(lerpColor(ground, ink, night ? 0.5 : 0.32), end, end + 0.05);
      along(sea + 0.3, 0.17, 0.2, 0, (i) => {
        const mine = rolls(place(2, p, i), 4);
        const b = mix(sea + 0.06, quay - 0.02, mine[0]);
        const a = (i + mine[1]) * 0.17;
        if (seen(a, b, 0.2)) line(ctx, ripple, hair, at(a, b), at(a + mix(0.05, 0.15, mine[2]), b));
      });
      bandOf(roadway, road, road + 0.2);
      for (const b of [road + 0.008, road + 0.192]) bandOf(groundLine, b - 0.004, b + 0.004);
      along(road + 0.1, 0.12, 0.1, 0, (i) => seen(i * 0.12, road + 0.1, 0.1) && floor(ctx, groundLine, i * 0.12, i * 0.12 + 0.06, road + 0.096, road + 0.104));
      // A striped edge and crane rails on the quay.
      along(quay + 0.02, 0.045, 0.1, 0, (i) => {
        const a = i * 0.045;
        if (seen(a, quay, 0.1)) poly(ctx, i % 2 ? yellow : dark, [at(a, quay), at(a + 0.045, quay), at(a + 0.045, quay + 0.026), at(a, quay + 0.026)]);
      });
      const craneB = quay + 0.2;
      for (const b of [craneB - 0.14, craneB + 0.14]) bandOf(lerpColor(ground, ink, night ? 0.6 : 0.4), b - 0.006, b + 0.006);

      // ── Ship ──
      const berth = 2.75;
      const shipB = quay - 0.235;
      along(shipB, berth, 1.4, TALL, (i) => {
        const mine = rolls(place(3, p, i), 8);
        const long = mix(1.75, 2.15, mine[0]);
        const start = i * berth - long / 2 + lead - 0.12 + (mine[1] - 0.5) * 0.3;
        const beam = 0.185;
        const bow = mine[2] < 0.5 ? 1 : -1;
        const along01 = (t: number) => start + (bow > 0 ? t : 1 - t) * long;
        if (!seen(start + long / 2, shipB, long * 0.62, 0.8)) return;
        const hull = single ? dark : contrastingColor(water, [pick(withoutColor(strong, craneColor), mine[3]), dark, ...strong], 1.4);
        const boot = contrastingColor(hull, [pick(withoutColor(strong, hull), mine[4]), pale, dark], 1.35);
        const plan: Dot[] = [[0, -0.8], [0.03, -1], [0.82, -1], [0.93, -0.62], [1, 0], [0.93, 0.62], [0.82, 1], [0.03, 1], [0, 0.8]];
        const deckZ = 0.13;
        const ring = (z: number, grow: number) => plan.map(([t, s]) => at(along01(t), shipB + s * beam * grow, z));
        const wrap = (from: number, to: number, color: string, tuck = 1) => {
          const [low, high] = [ring(from, tuck), ring(to, 1)];
          for (let n = 0; n < plan.length; n++) {
            const m = (n + 1) % plan.length;
            const [da, db] = [(plan[m][0] - plan[n][0]) * long * bow, (plan[m][1] - plan[n][1]) * beam];
            const facing = bow > 0 ? db - da : da - db;
            if (facing <= 0) continue;
            const slope = Math.abs(db) / (Math.abs(da) + Math.abs(db));
            poly(ctx, lerpColor(color, ink, slope * 0.34), [low[n], low[m], high[m], high[n]]);
          }
        };
        poly(ctx, lerpColor(water, pale, 0.5), ring(-0.012, 1.13));
        wrap(0, 0.035, boot);
        wrap(0.035, deckZ, hull);
        poly(ctx, lerpColor(hull, pale, 0.55), ring(deckZ, 1));
        poly(ctx, lerpColor(hull, pale, 0.28), plan.map(([t, s]) => at(along01(mix(0.5, t, 0.985)), shipB + s * beam * 0.92, deckZ)));

        const rows = Math.max(2, Math.floor((beam * 1.86) / (box.wide * 1.06)));
        const pitch = box.long * 1.12;
        const house = [0.07, 0.17].map(along01).sort((x, y) => x - y);
        const drawHouse = () => {
          const white = single && !night ? lerpColor(pale, ink, 0.05) : pale;
          const faces: Faces = { top: white, side: lerpColor(white, ink, 0.08), end: lerpColor(white, ink, 0.24) };
          const [a0, a1] = house;
          const [b0, b1] = [shipB - beam * 0.72, shipB + beam * 0.72];
          block(ctx, faces, a0, a1, b0, b1, deckZ, deckZ + 0.27);
          for (let level = 0; level < 4; level++) {
            const z = deckZ + 0.045 + level * 0.056;
            for (let n = 0; n < 4; n++) wallA(ctx, dark, a1, mix(b0, b1, 0.1 + n * 0.215), mix(b0, b1, 0.1 + n * 0.215 + 0.13), z, z + 0.026);
            for (let n = 0; n < 3; n++) wallB(ctx, dark, b1, mix(a0, a1, 0.12 + n * 0.29), mix(a0, a1, 0.12 + n * 0.29 + 0.17), z, z + 0.026);
          }
          block(ctx, faces, a0 + 0.02, a1 + 0.02, b0 - 0.05, b1 + 0.05, deckZ + 0.27, deckZ + 0.32);
          wallA(ctx, dark, a1 + 0.02, b0 - 0.04, b1 + 0.04, deckZ + 0.285, deckZ + 0.308);
          const funnel = paintOf(boot);
          block(ctx, funnel, a0 + 0.04, a0 + 0.1, shipB - 0.03, shipB + 0.04, deckZ + 0.32, deckZ + 0.42);
          block(ctx, { top: dark, side: dark, end: dark }, a0 + 0.04, a0 + 0.1, shipB - 0.03, shipB + 0.04, deckZ + 0.4, deckZ + 0.425);
        };
        const holds: { from: number; rows: number; key: number }[] = [];
        const [free0, free1] = [0.2, 0.9].map(along01).sort((x, y) => x - y);
        const bays = Math.floor((free1 - free0) / pitch);
        for (let n = 0; n < bays; n++) holds.push({ from: free0 + (free1 - free0 - bays * pitch) / 2 + n * pitch, rows: n === (bow > 0 ? bays - 1 : 0) ? Math.max(1, rows - 1) : rows, key: n });
        if (bow > 0) drawHouse();
        const loads = holds.map(({ rows: count, key }) => {
          const level = Math.min(4, stackHeight) * mix(0.55, 1, rolls(place(4, p, i, key), 1)[0]);
          return Array.from({ length: count }, (_, r) => Math.max(1, Math.round(level - rolls(place(5, p, i, key, r), 1)[0] * 1.3)));
        });
        // Rows first: a row nearer to the quay covers the rows behind it.
        for (let r = 0; r < rows; r++) {
          holds.forEach(({ from, rows: count, key }, n) => {
            if (r >= count) return;
            const b = shipB - (count * box.wide * 1.06) / 2 + r * box.wide * 1.06;
            stackAt(from, b, deckZ, loads[n][r], loads[n][r + 1] ?? 0, 0, rolls(place(6, p, i, key, r), 6));
          });
        }
        if (bow < 0) drawHouse();
      });

      // Tugs in the open water between two ships.
      along(shipB, berth, 0.6, 0.4, (i) => {
        const mine = rolls(place(13, p, i), 6);
        const a = (i + 0.5) * berth + lead - 0.12 + (mine[0] - 0.5) * 0.24;
        if (mine[1] < 0.2 || !seen(a, shipB, 0.4, 0.3)) return;
        const hull = paintOf(contrastingColor(water, [pick(strong, mine[2]), dark], 1.4));
        const b = shipB + (mine[3] - 0.5) * 0.16;
        const outline = (z: number, grow: number) => [[-0.13, -0.045], [0.07, -0.05], [0.15, 0], [0.07, 0.05], [-0.13, 0.045]].map(([da, db]) => at(a + da * grow, b + db * grow, z));
        poly(ctx, lerpColor(water, pale, 0.5), outline(-0.008, 1.18));
        poly(ctx, hull.side, [...outline(0, 0.94).slice(2), ...outline(0.05, 1).slice(2).reverse()]);
        poly(ctx, hull.top, outline(0.05, 1));
        block(ctx, { top: pale, side: lerpColor(pale, ink, 0.08), end: lerpColor(pale, ink, 0.24) }, a - 0.07, a + 0.03, b - 0.03, b + 0.03, 0.05, 0.11);
        wallB(ctx, dark, b + 0.03, a - 0.06, a + 0.02, 0.078, 0.1);
        wallA(ctx, dark, a + 0.03, b - 0.024, b + 0.024, 0.078, 0.1);
        block(ctx, hull, a - 0.045, a - 0.01, b - 0.014, b + 0.014, 0.11, 0.165);
      });

      // ── Quay cranes with trucks below them ──
      const cranePitch = 1.12 / cranes;
      const reach = 0.64;
      const girder = Math.max(0.58, 0.13 + Math.min(4, stackHeight) * box.high + 0.14);
      const craneList: { crane: ReturnType<typeof quayCrane>; mine: number[] }[] = [];
      along(craneB, cranePitch, 0.4, TALL, (i) => {
        const mine = rolls(place(7, p, i), 10);
        const a = shift - 0.12 + lead + (i + (i === 0 && p === 0 ? 0 : (mine[0] - 0.5) * 0.24)) * cranePitch;
        if (seen(a, craneB, 0.8, 0.9)) craneList.push({ crane: quayCrane(a, craneB, girder, reach), mine });
      });
      const truck = (a: number, b: number, way: 1 | -1, mine: readonly number[]) => {
        if (!seen(a, b, 0.5, 0.3)) return;
        const paint = paints[Math.floor(mine[1] * paints.length)];
        const cab = paintOf(pick(withoutColor(base, paint.side), mine[2]));
        const wide = Math.min(0.088, box.wide * 0.94);
        const size: BoxSize = { long: Math.min(0.31, box.long * 0.92), wide, high: Math.min(0.1, box.high) };
        const wheel = (x: number) => {
          const [cx, cy] = at(x, b + wide, 0.014);
          ctx.fillStyle = dark;
          ctx.beginPath();
          ctx.ellipse(cx, cy, 0.0135, 0.0165, 0, 0, TAU);
          ctx.fill();
        };
        const front = a + way * (size.long / 2 + 0.012);
        const drawCab = () => {
          const [a0, a1] = way > 0 ? [front, front + 0.066] : [front - 0.066, front];
          block(ctx, cab, a0, a1, b, b + wide, 0.02, 0.105);
          wallB(ctx, contrastingColor(cab.side, [pale, ink], 1.8), b + wide, mix(a0, a1, way > 0 ? 0.4 : 0.16), mix(a0, a1, way > 0 ? 0.88 : 0.6), 0.062, 0.093);
          if (way > 0) wallA(ctx, contrastingColor(cab.end, [pale, ink], 1.8), a1, b + wide * 0.1, b + wide * 0.9, 0.06, 0.093);
          for (const t of [0.5]) wheel(mix(a0, a1, t));
        };
        if (way < 0) drawCab();
        const bed = night ? lerpColor(bg, pale, 0.4) : dark;
        block(ctx, { top: bed, side: lerpColor(bed, ink, 0.3), end: lerpColor(bed, ink, 0.4) }, a - size.long / 2, a + size.long / 2 + (way > 0 ? 0.02 : 0), b + 0.01, b + wide - 0.01, 0.014, 0.03);
        if (mine[3] < 0.84) drawBox(ctx, a - size.long / 2, b, 0.03, size, paint, mine[4], { side: true, end: true, top: true }, px);
        for (const t of [-0.4, -0.28, 0.3]) wheel(a - way * t * -size.long);
        if (way > 0) drawCab();
      };
      for (const { crane } of craneList) drawCraneLegs(ctx, crane, 'sea', craneTones);
      along(craneB, 0.78, 0.3, 0.3, (i) => {
        const mine = rolls(place(8, p, i), 6);
        if (mine[0] < 0.6) truck((i + mine[5] * 0.4) * 0.78, craneB - 0.05, 1, mine);
      });
      for (const { crane } of craneList) drawCraneLegs(ctx, crane, 'land', craneTones);
      for (const { crane, mine } of craneList) {
        const paint = paints[Math.floor(mine[1] * paints.length)];
        const hang = girder - mix(0.13, 0.2, mine[2]) - box.high * 0.4;
        drawCraneTop(ctx, crane, craneTones, mine[3], hang, (a, b, z) => drawBox(ctx, a - box.long / 2, b - box.wide / 2, z - box.high, box, paint, mine[4], { side: true, end: true, top: true }, px), px);
      }

      if (0.06 / px > 6) {
        along(quay + 0.4, 0.21, 0.1, 0.1, (i) => {
          const mine = rolls(place(14, p, i), 5);
          const [a, b] = [(i + mine[1]) * 0.21, quay + mix(0.385, 0.435, mine[2])];
          if (mine[0] > 0.42 || !seen(a, b, 0.05, 0.1)) return;
          const [x, y] = at(a, b);
          ctx.save();
          ctx.translate(x, y);
          const coat = contrastingColor(ground, [pick(strong, mine[3]), ...strong, dark], 1.8);
          drawWorker(ctx, coat, single ? dark : contrastingColor(ground, [yellow, dark], 1.35), night ? groundLine : dark);
          ctx.restore();
        });
      }

      // ── Road ──
      for (const [lane, way] of [[0.008, -1], [0.108, 1]] as const) {
        along(road + lane, 0.72, 0.4, 0.3, (i) => {
          const mine = rolls(place(9, p, i, way + 1), 6);
          if (mine[0] < 0.55) truck((i + mine[5] * 0.34) * 0.72, road + lane, way, mine);
        });
      }

      // ── Yard: blocks of stacks with aisles between them ──
      const step = box.wide * 1.07;
      const rowsPerBlock = Math.max(2, Math.floor(0.31 / step));
      const depthOfBlock = rowsPerBlock * step;
      const bays = 3;
      const bayPitch = box.long * 1.09;
      const blockPitch = bays * bayPitch + 0.15;
      const blockCount = Math.max(1, Math.floor((end - yard - 0.04) / (depthOfBlock + 0.1)));
      const aisle = (end - yard - blockCount * depthOfBlock) / (blockCount + 0.5);
      for (let n = 0; n < blockCount; n++) {
        const b0 = yard + aisle * 0.5 + n * (depthOfBlock + aisle);
        const heightAt = (i: number, bay: number, row: number) => {
          if (row >= rowsPerBlock) return 0;
          const [level, dip] = rolls(place(10, p, n, i), 2);
          const [mineA, mineB] = rolls(place(11, p, n, i, bay * 16 + row), 2);
          const full = mix(0.45, 1, level) * stackHeight;
          return Math.max(0, Math.min(stackHeight, Math.round(full - mineA * 1.9 - (mineB < 0.12 + dip * 0.1 ? stackHeight : 0))));
        };
        const blocks: number[] = [];
        along(b0 + depthOfBlock / 2, blockPitch, blockPitch, stackHeight * box.high + 0.1, (i) => blocks.push(i));
        const startOf = (i: number) => i * blockPitch + (n % 2) * blockPitch * 0.5 + (own[n] - 0.5) * 0.3;
        for (const i of blocks) {
          const a0 = startOf(i);
          if (!seen(a0 + blockPitch / 2, b0 + depthOfBlock / 2, blockPitch * 0.8, 0.2)) continue;
          // Painted slots, a hatched aisle and an arrow.
          const slots: [Dot, Dot][] = [];
          for (let r = 0; r <= rowsPerBlock; r++) slots.push([at(a0 - 0.012, b0 + r * step - 0.004), at(a0 + bays * bayPitch - 0.01, b0 + r * step - 0.004)]);
          for (let bay = 0; bay <= bays; bay++) slots.push([at(a0 + bay * bayPitch - 0.012, b0 - 0.004), at(a0 + bay * bayPitch - 0.012, b0 + depthOfBlock)]);
          strokes(ctx, groundLine, hair, slots);
          const gate = a0 + bays * bayPitch + 0.028;
          for (let r = 0; r < 5; r++) floor(ctx, yellow, gate, gate + 0.07, b0 + depthOfBlock * (0.06 + r * 0.19), b0 + depthOfBlock * (0.15 + r * 0.19));
        }
        for (let r = 0; r < rowsPerBlock; r++) {
          for (const i of blocks) {
            for (let bay = 0; bay < bays; bay++) {
              const [a, b] = [startOf(i) + bay * bayPitch, b0 + r * step];
              if (!seen(a + box.long / 2, b + box.wide / 2, box.long, stackHeight * box.high)) continue;
              const levels = heightAt(i, bay, r);
              stackAt(a, b, 0, levels, heightAt(i, bay, r + 1), bay + 1 < bays ? heightAt(i, bay + 1, r) : 0, rolls(place(12, p, n, i, bay * 16 + r), 6));
            }
          }
        }
      }
    }
    ctx.restore();
  },
};
