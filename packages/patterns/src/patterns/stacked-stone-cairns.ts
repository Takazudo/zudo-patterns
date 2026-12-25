import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  nearestHue,
  pictureTest,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'towers', label: 'Towers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'veins', label: 'Veins', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/**
 * One stretch of shore from its sky to its lowest sand, as a share of the
 * canvas's short side. One fills the picture at granularity 1; more of them
 * stand above each other when zoomed out.
 */
const SHORE = 1.06;
/** Heights inside a shore, measured from its middle. */
const HORIZON = 0.125;
const TIDE_LINE = 0.198;
const FRONT = 0.33;
const TOP_LIMIT = -0.46;

type Ctx = CanvasRenderingContext2D;

interface Point {
  x: number;
  y: number;
}

interface Stone {
  x: number;
  y: number;
  /** Half width and half height before it is tilted */
  rx: number;
  ry: number;
  tilt: number;
  /** Outline around the centre, already tilted */
  outline: Point[];
  picks: number[];
  /** Point where it rests on whatever is below */
  foot: Point;
}

function pebble(rx: number, ry: number, tilt: number, picks: number[]): Omit<Stone, 'x' | 'y' | 'foot'> {
  const power = 2 / (2.15 + picks[0] * 0.55);
  const [a, b] = [picks[1] * TAU, picks[2] * TAU];
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  const count = 22;
  const outline = Array.from({ length: count }, (_, i) => {
    const t = (i / count) * TAU;
    const swell = 1 + 0.035 * Math.sin(t * 2 + a) + 0.022 * Math.sin(t * 3 + b);
    const px = Math.sign(Math.cos(t)) * Math.abs(Math.cos(t)) ** power * rx * swell;
    const py = Math.sign(Math.sin(t)) * Math.abs(Math.sin(t)) ** power * ry * swell;
    return { x: px * cos - py * sin, y: px * sin + py * cos };
  });
  return { rx, ry, tilt, outline, picks };
}

/** The outermost point of an outline in one direction. */
function furthest(outline: readonly Point[], dx: number, dy: number) {
  return outline.reduce((best, p) => (p.x * dx + p.y * dy > best.x * dx + best.y * dy ? p : best));
}

/**
 * Pile stones up from the ground at (0, 0). Each one touches the stone below in
 * a single point where both surfaces have the same slope.
 */
function pileUp(count: number, width: number, random: Rand): Stone[] {
  const stones: Stone[] = [];
  const surprise = 1 + Math.floor(random() * Math.max(1, count - 2.4));
  const upright = random() < 0.4 ? count - 2 : -1;
  let half = width;
  let lean = 0;
  for (let i = 0; i < count; i++) {
    const picks = Array.from({ length: 10 }, random);
    const [flat, tiltPick, shrink, drift] = Array.from({ length: 4 }, random);
    if (i > 0) half *= 0.76 + shrink * 0.12;
    const isBig = i === surprise && count > 3;
    const isUpright = i === upright && i > 1 && !isBig;
    const rx = half * (isBig ? 1.42 : isUpright ? 0.52 : 1);
    const ry = rx * (isBig ? 0.52 + flat * 0.12 : isUpright ? 1.5 : i === count - 1 ? 0.66 + flat * 0.2 : 0.36 + flat * 0.2);
    const shape = pebble(rx, ry, (tiltPick - 0.5) * (i === 0 ? 0.08 : 0.3), picks);
    const below = stones[i - 1];
    if (!below) {
      const foot = furthest(shape.outline, 0, 1);
      stones.push({ ...shape, x: 0, y: -foot.y, foot: { x: foot.x, y: 0 } });
      continue;
    }
    lean = lean * 0.4 + (drift - 0.5) * 0.3 * half;
    let best: Stone | undefined;
    for (let k = -6; k <= 6; k++) {
      const slope = k * 0.055;
      const [nx, ny] = [Math.sin(slope), -Math.cos(slope)];
      const top = furthest(below.outline, nx, ny);
      const bottom = furthest(shape.outline, -nx, -ny);
      const foot = { x: below.x + top.x, y: below.y + top.y };
      const x = foot.x - bottom.x;
      if (!best || Math.abs(x - lean) < Math.abs(best.x - lean)) best = { ...shape, x, y: foot.y - bottom.y + ry * 0.03, foot };
    }
    stones.push(best!);
  }
  return stones;
}

interface StonePaint {
  main: string;
  second: string;
  vein: string;
  shade: string;
  light: string;
  /** 0 to 1: how many stones have a ring, and how strong it is */
  veins: number;
  /** One pixel, in the units the stone is drawn in */
  pixel: number;
}

function drawStone(ctx: Ctx, stone: Stone, paint: StonePaint) {
  const { rx, ry, tilt, outline, picks } = stone;
  const { pixel } = paint;
  ctx.save();
  ctx.translate(stone.x, stone.y);
  ctx.beginPath();
  traceClosedPath(ctx, outline);
  ctx.fillStyle = paint.main;
  ctx.fill();
  if (rx < 3.5 * pixel) {
    ctx.restore();
    return;
  }
  ctx.clip();
  ctx.save();
  ctx.rotate(tilt);
  const kind = Math.floor(picks[3] * 6);
  const turn = (picks[4] - 0.5) * 0.9;
  const own = (i: number) => (picks[5] * 97.3 + i * 0.618034) % 1;
  ctx.fillStyle = paint.second;
  ctx.strokeStyle = paint.second;
  ctx.lineCap = 'round';
  if (kind === 0 || kind === 5) {
    // Bands of sediment, bent the same way
    ctx.rotate(turn * 0.5);
    const bands = 3 + Math.floor(picks[6] * 3);
    for (let i = 0; i < bands; i++) {
      const y = ((i + 0.5) / bands - 0.5) * ry * 2.1;
      const w = (ry / bands) * (0.45 + own(i) * 0.65);
      const bend = ry * (0.25 + picks[7] * 0.3);
      ctx.beginPath();
      ctx.moveTo(-rx * 1.2, y + bend);
      ctx.quadraticCurveTo(0, y - bend, rx * 1.2, y + bend * 0.6);
      ctx.lineTo(rx * 1.2, y + bend * 0.6 + w);
      ctx.quadraticCurveTo(0, y - bend + w * 1.3, -rx * 1.2, y + bend + w);
      ctx.fill();
    }
  } else if (kind === 1) {
    // Speckles in two sizes
    ctx.beginPath();
    const count = 34;
    for (let i = 0; i < count; i++) {
      const [px, py] = [(own(i) * 2 - 1) * rx, (((i + 0.5) / count) * 2 - 1) * ry];
      const r = Math.min(rx, ry) * (i % 4 === 0 ? 0.1 : 0.05) * (0.8 + own(i * 3) * 0.5);
      if (r < 0.45 * pixel) continue;
      ctx.moveTo(px + r, py);
      ctx.ellipse(px, py, r * 1.2, r, own(i) * 3, 0, TAU);
    }
    ctx.fill();
  } else if (kind === 2) {
    // Two kinds of rock in one stone
    const edge = (picks[6] - 0.5) * 0.7 * rx;
    ctx.beginPath();
    ctx.moveTo(edge + turn * rx * 0.4, -ry * 1.3);
    ctx.bezierCurveTo(edge + rx * 0.3, -ry * 0.4, edge - rx * 0.32, ry * 0.3, edge - turn * rx * 0.4, ry * 1.3);
    ctx.lineTo(rx * 1.4, ry * 1.3);
    ctx.lineTo(rx * 1.4, -ry * 1.3);
    ctx.fill();
  } else if (kind === 3) {
    // Rings around an off-centre eye
    const [ex, ey] = [(picks[6] - 0.5) * rx * 0.9, (picks[7] - 0.5) * ry * 0.5];
    ctx.lineWidth = Math.max(ry * 0.13, 0.8 * pixel);
    ctx.beginPath();
    for (const r of [0.24, 0.52, 0.84, 1.18]) {
      ctx.moveTo(ex + rx * r, ey);
      ctx.ellipse(ex, ey, rx * r, ry * r * 1.06, 0, 0, TAU);
    }
    ctx.stroke();
  } else {
    // Large soft patches
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const [px, py] = [(own(i) * 2 - 1) * rx * 0.8, (own(i + 7) * 2 - 1) * ry * 0.8];
      const r = ry * (0.18 + own(i + 3) * 0.24);
      ctx.moveTo(px + r * 1.7, py);
      ctx.ellipse(px, py, r * 1.7, r, own(i) * 0.8 - 0.4, 0, TAU);
    }
    ctx.fill();
  }
  // A quartz vein that runs all the way round
  if (picks[8] < 0.12 + paint.veins * 0.72) {
    const w = Math.max(Math.min(rx, ry) * (0.1 + paint.veins * 0.1), 0.9 * pixel);
    const at = (picks[9] - 0.5) * rx * 0.9;
    const slant = (picks[7] - 0.5) * rx * 0.9;
    ctx.strokeStyle = paint.vein;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(at - slant, -ry * 1.25);
    ctx.quadraticCurveTo(at + rx * 0.26, 0, at + slant, ry * 1.25);
    ctx.stroke();
    if (picks[6] < paint.veins * 0.75) {
      ctx.lineWidth = Math.max(w * 0.42, 0.8 * pixel);
      ctx.beginPath();
      ctx.moveTo(at - slant - w * 1.7, -ry * 1.25);
      ctx.quadraticCurveTo(at + rx * 0.26 - w * 1.9, 0, at + slant - w * 1.4, ry * 1.25);
      if (picks[4] < 0.45) {
        ctx.moveTo(-rx * 1.1, ry * (0.6 - picks[5]));
        ctx.quadraticCurveTo(0, -ry * 0.25 * picks[5], rx * 1.1, ry * (picks[5] - 0.2));
      }
      ctx.stroke();
    }
  }
  ctx.restore();
  // Shaded underside, always away from the light at the upper left
  ctx.fillStyle = paint.shade;
  ctx.beginPath();
  ctx.rect(-rx * 2 - ry * 2, -rx * 2 - ry * 2, (rx + ry) * 4, (rx + ry) * 4);
  traceClosedPath(ctx, outline.map(({ x, y }) => ({ x: x - rx * 0.07, y: y - ry * 0.26 })));
  ctx.fill('evenodd');
  ctx.strokeStyle = paint.light;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(Math.min(rx, ry) * 0.09, 0.8 * pixel);
  ctx.beginPath();
  const lit = outline.filter((_, i) => i >= 12 && i <= 15);
  lit.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x * 0.8, y * 0.78) : ctx.lineTo(x * 0.8, y * 0.78)));
  ctx.stroke();
  ctx.restore();
}

/** Tuft of beach grass, about 1 high, rooted at the origin. */
function drawGrass(ctx: Ctx, colors: readonly [string, string], random: Rand) {
  for (let i = 0; i < 9; i++) {
    const lean = (i / 8 - 0.5) * 1.7 + (random() - 0.5) * 0.2;
    const long = (0.72 + random() * 0.34) * (1 - Math.abs(lean) * 0.2);
    const [tx, ty] = [Math.sin(lean) * long + lean * 0.12, -Math.cos(lean) * long];
    const x = (i / 8 - 0.5) * 0.22;
    ctx.fillStyle = colors[i % 2];
    ctx.beginPath();
    ctx.moveTo(x - 0.035, 0.04);
    ctx.quadraticCurveTo(x + tx * 0.24 - 0.03, ty * 0.62, tx, ty);
    ctx.quadraticCurveTo(x + tx * 0.34 + 0.05, ty * 0.56, x + 0.045, 0.04);
    ctx.fill();
  }
}

function drawGull(ctx: Ctx, color: string, lineWidth: number) {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(-1, -0.1);
  ctx.bezierCurveTo(-0.7, -0.56, -0.3, -0.44, 0, 0.08);
  ctx.bezierCurveTo(0.24, -0.5, 0.66, -0.62, 1, -0.24);
  ctx.stroke();
}

// scheme-mode: semantic — bg sky, blue sea, sand from the warmest foreground, stones in softened palette colours
export const stackedStoneCairns: PatternGenerator = {
  name: 'stacked-stone-cairns',
  displayName: 'Stacked Stone Cairns',
  description:
    'Smooth beach stones balanced in small towers above a low sea horizon, each one banded, speckled or ringed by a white quartz vein. Calm zen pebbles, cairn, balance and seaside.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const towers = getParam(options, paramDefs, 'towers');
    const veins = getParam(options, paramDefs, 'veins');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const single = new Set(bright).size < 2;
    const deep = night ? bg : ink;
    const pale = night ? ink : bg;
    const blue = nearestHue(bright, 210);
    const warm = nearestHue(bright, 40);
    const sand = single ? lerpColor(bg, ink, night ? 0.2 : 0.14) : lerpColor(warm, bg, night ? 0.72 : 0.66);
    const wetSand = lerpColor(sand, deep, night ? 0.3 : 0.12);
    const sea = single ? lerpColor(bg, ink, night ? 0.36 : 0.36) : lerpColor(blue, bg, night ? 0.52 : 0.46);
    const seaLight = lerpColor(sea, pale, night ? 0.3 : 0.6);
    const sun = single ? lerpColor(bg, ink, 0.18) : lerpColor(nearestHue(bright, night ? 50 : 14), bg, night ? 0.25 : 0.42);
    const cloud = lerpColor(bg, single ? ink : blue, night ? 0.16 : 0.13);
    const hills = lerpColor(bg, single ? ink : lerpColor(blue, nearestHue(bright, 140), 0.4), night ? 0.32 : 0.4);
    const grass = nearestHue(bright, 120);
    const stoneTones = single
      ? [ink, lerpColor(ink, bg, 0.22), lerpColor(ink, bg, 0.42), lerpColor(ink, bg, 0.58)]
      : [
          ...bright.map((color) => lerpColor(color, night ? bg : pale, 0.12)),
          lerpColor(ink, bg, 0.14),
          lerpColor(ink, bg, 0.36),
          lerpColor(ink, warm, 0.5),
          lerpColor(ink, bg, 0.6),
        ];

    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    /** Colours for a stone, never the same as the one below it. */
    const paintFor = (stone: Stone, below: string | undefined, haze: number): StonePaint => {
      const start = Math.floor(stone.picks[5] * stoneTones.length);
      const order = stoneTones.map((_, i) => stoneTones[(start + i * 3) % stoneTones.length]);
      const main = contrastingColor(below ?? sand, order.filter((color) => contrastRatio(color, bg) >= 1.3).concat(order), 1.35);
      const soften = (color: string) => (haze > 0 ? lerpColor(color, bg, haze) : color);
      return {
        main: soften(main),
        second: soften(lerpColor(main, contrastingColor(main, [pale, deep], 1.8), 0.24 + stone.picks[6] * 0.14)),
        vein: soften(contrastingColor(main, [pale, lerpColor(pale, bg, 0.2), deep], 1.5)),
        shade: withAlpha(night ? '#000000' : deep, 0.2),
        light: withAlpha(pale, night ? 0.5 : 0.62),
        veins,
        pixel,
      };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const shores = Math.ceil(halfH / SHORE) + 1;
    for (let shore = -shores; shore <= shores; shore++) {
      const base = shore * SHORE;
      if (Math.abs(base) - SHORE * 0.62 > halfH) continue;
      const plan = place(0, shore);
      const [a, b, side, sunX, sunY, slideNear, slideMid, slideFar] = Array.from({ length: 8 }, plan);
      const slice = 0.03;
      const slices = Math.ceil(halfW / slice) + 1;
      const band = (line: (x: number) => number, bottom: (x: number) => number, fill: string) => {
        ctx.fillStyle = fill;
        ctx.beginPath();
        for (let k = -slices; k <= slices; k++) ctx.lineTo(k * slice, line(k * slice));
        for (let k = slices; k >= -slices; k--) ctx.lineTo(k * slice, bottom(k * slice));
        ctx.fill();
      };

      // ── Sky: one sun, long clouds, a few gulls
      const [sx, sy, sr] = [(side < 0.5 ? -1 : 1) * (0.12 + sunX * 0.34), base - 0.1 - sunY * 0.14, 0.17 + sunY * 0.03];
      if (seen(sx, sy, sr)) {
        ctx.fillStyle = sun;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, TAU);
        ctx.fill();
      }
      const lane = 0.62;
      const lanes = Math.ceil(halfW / lane) + 1;
      for (let i = -lanes; i <= lanes; i++) {
        const random = place(1, shore, i);
        const [dx, dy, chance, size] = Array.from({ length: 4 }, random);
        const [x, y] = [(i + (dx - 0.5) * 0.6) * lane, base - 0.43 + dy * 0.34];
        if (chance < 0.6 && seen(x, y, 0.3)) {
          ctx.fillStyle = cloud;
          ctx.beginPath();
          for (const [ox, oy, w] of [[0, 0, 0.13], [0.03, -0.021, 0.07], [-0.02, 0.021, 0.085]]) {
            const long = w * (0.8 + size * 0.5);
            ctx.roundRect(x + ox - long, y + oy - 0.0115, long * 2, 0.023, 0.0115);
          }
          ctx.fill();
        }
        if (chance > 0.45) {
          for (let k = 0; k < 3; k++) {
            const [gx, gy, s] = [x + 0.24 + (random() - 0.5) * 0.24, y + (random() - 0.4) * 0.12, 0.016 + random() * 0.012];
            if (s * unit < 2.5 || !seen(gx, gy, s) || gy > base + 0.04) continue;
            ctx.save();
            ctx.translate(gx, gy);
            ctx.scale(s, s);
            drawGull(ctx, lerpColor(ink, bg, 0.25), Math.max(0.17, (1 * pixel) / s));
            ctx.restore();
          }
        }
      }

      // ── Far hills, sea and sand
      const horizon = base + HORIZON;
      band((x) => horizon - Math.max(0, Math.sin(x * 2.3 + a * TAU) * 0.034 + Math.sin(x * 5.1 + b * TAU) * 0.014), () => horizon + 0.01, hills);
      const tide = (x: number) => base + TIDE_LINE + Math.sin(x * 3.1 + b * TAU) * 0.01 + Math.sin(x * 7.3 + a * TAU) * 0.004;
      band(() => horizon, () => base + SHORE / 2 - 0.02, sea);
      ctx.strokeStyle = seaLight;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.0034, 0.7 * pixel);
      ctx.beginPath();
      const dashes = Math.ceil(halfW / 0.11) + 1;
      for (let row = 0; row < 4; row++) {
        for (let i = -dashes; i <= dashes; i++) {
          const random = place(2, shore, row, i);
          const [dx, long, chance] = [random(), random(), random()];
          if (chance > 0.5) continue;
          const [x, y] = [(i + dx) * 0.11, horizon + 0.012 + row * 0.014];
          ctx.moveTo(x, y);
          ctx.lineTo(x + 0.02 + long * 0.05, y);
        }
      }
      ctx.stroke();
      ctx.strokeStyle = sun;
      ctx.lineWidth = Math.max(0.006, 0.8 * pixel);
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const half = sr * (0.75 - i * 0.12);
        ctx.moveTo(sx - half, horizon + 0.008 + i * 0.012);
        ctx.lineTo(sx + half, horizon + 0.008 + i * 0.012);
      }
      ctx.stroke();
      const lower = (x: number) => base + SHORE / 2 + Math.sin(x * 2.7 + a * 9) * 0.008;
      band((x) => tide(x) - 0.011, lower, lerpColor(bg, pale, 0.6));
      band(tide, lower, wetSand);
      band((x) => tide(x) + 0.03 + Math.sin(x * 4.4 + a * 5) * 0.007, lower, sand);
      // Wind lines in the sand
      ctx.strokeStyle = wetSand;
      ctx.lineWidth = Math.max(0.0045, 0.8 * pixel);
      ctx.beginPath();
      const combs = Math.ceil(halfW / 0.3) + 1;
      for (let row = 0; row < 5; row++) {
        for (let i = -combs; i <= combs; i++) {
          const random = place(3, shore, row, i);
          const [dx, long, chance] = [random(), random(), random()];
          if (chance > 0.6) continue;
          const [x, y] = [(i + dx) * 0.3, base + 0.265 + row * 0.052 + long * 0.02];
          const w = 0.06 + long * 0.1;
          ctx.moveTo(x - w, y);
          ctx.quadraticCurveTo(x - w * 0.4, y - 0.012, x, y);
          ctx.quadraticCurveTo(x + w * 0.4, y + 0.012, x + w, y);
        }
      }
      ctx.stroke();

      // ── Towers in three distances, with loose stones and grass between them
      const things: { y: number; draw: () => void }[] = [];
      const tower = (x: number, y: number, count: number, size: number, haze: number, random: Rand) => {
        const stones = pileUp(count, 0.15 * size, random);
        const highest = Math.min(...stones.map((stone) => stone.y - stone.ry));
        const fit = Math.min(1, (y - (base + TOP_LIMIT)) / -highest);
        const reach = 0.24 * size;
        if (!seen(x, y + (highest * fit) / 2, Math.max(reach, -highest * fit * 0.55))) return;
        things.push({
          y,
          draw: () => {
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(fit, fit);
            const ground = stones[0];
            ctx.fillStyle = withAlpha(night ? '#000000' : deep, 0.2 * (1 - haze));
            ctx.beginPath();
            ctx.ellipse(ground.rx * 0.34, -ground.ry * 0.06, ground.rx * 1.3, ground.ry * 0.3, 0, 0, TAU);
            ctx.fill();
            let below: string | undefined;
            stones.forEach((stone, i) => {
              const paint = paintFor(stone, below, haze);
              drawStone(ctx, stone, paint);
              below = paint.main;
              const next = stones[i + 1];
              if (!next) return;
              // Soft shadow of the next stone around the point where it rests
              ctx.save();
              ctx.beginPath();
              traceClosedPath(ctx, stone.outline.map((p) => ({ x: p.x + stone.x, y: p.y + stone.y })));
              ctx.clip();
              ctx.fillStyle = withAlpha(night ? '#000000' : deep, 0.2);
              for (const spread of [0.72, 0.42]) {
                ctx.beginPath();
                ctx.ellipse(next.foot.x + next.rx * 0.08, next.foot.y, next.rx * spread, stone.ry * spread * 0.5, 0, 0, TAU);
                ctx.fill();
              }
              ctx.restore();
            });
            // Sand drifts against the lowest stone
            ctx.fillStyle = haze > 0 ? sand : lerpColor(sand, pale, 0.12);
            ctx.beginPath();
            ctx.moveTo(-ground.rx * 0.95, 0.004);
            ctx.quadraticCurveTo(-ground.rx * 0.3, -ground.ry * 0.3, ground.rx * 0.2, 0);
            ctx.quadraticCurveTo(ground.rx * 0.5, -ground.ry * 0.14, ground.rx * 0.8, 0.004);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          },
        });
      };

      const pitch = (0.94 - towers * 0.5) * (0.75 + stoneSize * 0.25);
      const near: number[] = [];
      const slots = Math.ceil(halfW / pitch) + 2;
      for (let i = -slots; i <= slots; i++) {
        const random = place(4, shore, i);
        const [dx, dy, extra] = [random(), random(), random()];
        const x = (i + slideNear - 0.5 + (dx - 0.5) * 0.34) * pitch;
        near.push(x);
        const rank = (((i + Math.floor(slideNear * 7)) % 3) + 3) % 3;
        const count = [7, 4, 5][rank] + (extra < 0.4 ? 1 : 0);
        tower(x, base + FRONT + (dy - 0.5) * 0.05 + (rank === 1 ? 0.03 : 0), count, [1, 0.78, 0.9][rank] * stoneSize, 0, random);
      }
      const free = (x: number, room: number) => near.every((other) => Math.abs(other - x) > room);
      const middle = 0.36;
      for (let i = -Math.ceil(halfW / middle) - 1; i <= Math.ceil(halfW / middle) + 1; i++) {
        const random = place(5, shore, i);
        const [dx, dy, chance, extra] = [random(), random(), random(), random()];
        const x = (i + slideMid + (dx - 0.5) * 0.5) * middle;
        if (chance > 0.25 + towers * 0.7 || !free(x, 0.13 * stoneSize)) continue;
        tower(x, base + 0.248 + dy * 0.018, 3 + Math.floor(extra * 3), 0.4 * stoneSize, 0.16, random);
      }
      const distant = 0.19;
      for (let i = -Math.ceil(halfW / distant) - 1; i <= Math.ceil(halfW / distant) + 1; i++) {
        const random = place(6, shore, i);
        const [dx, dy, chance, extra] = [random(), random(), random(), random()];
        const x = (i + slideFar + (dx - 0.5) * 0.6) * distant;
        if (chance > 0.1 + towers * 0.5 || !free(x, 0.1 * stoneSize)) continue;
        tower(x, base + 0.216 + dy * 0.008, 3 + Math.floor(extra * 2), 0.17 * stoneSize, 0.34, random);
      }

      const cell = 0.092;
      const across = Math.ceil(halfW / cell) + 1;
      for (let row = 0; row < 3; row++) {
        for (let i = -across; i <= across; i++) {
          const random = place(7, shore, row, i);
          const [dx, dy, chance, size, tilt] = Array.from({ length: 5 }, random);
          const picks = Array.from({ length: 10 }, random);
          const x = (i + dx * 0.8) * cell;
          const y = base + 0.375 + (row + dy * 0.7) * 0.05;
          if (chance > 0.42 || !seen(x, y, 0.06)) continue;
          const rx = (0.014 + size ** 2 * 0.034) * stoneSize;
          if (rx < 1.6 * pixel) continue;
          const shape = pebble(rx, rx * (0.5 + picks[6] * 0.2), (tilt - 0.5) * 0.4, picks);
          const stone: Stone = { ...shape, x, y: y - shape.ry * 0.7, foot: { x, y } };
          things.push({
            y,
            draw: () => {
              ctx.fillStyle = withAlpha(night ? '#000000' : deep, 0.18);
              ctx.beginPath();
              ctx.ellipse(x + rx * 0.25, y, rx * 1.15, shape.ry * 0.5, 0, 0, TAU);
              ctx.fill();
              drawStone(ctx, stone, paintFor(stone, undefined, 0));
            },
          });
        }
      }
      const tufts = 0.44;
      for (let i = -Math.ceil(halfW / tufts) - 1; i <= Math.ceil(halfW / tufts) + 1; i++) {
        const random = place(8, shore, i);
        const [dx, dy, chance, size] = [random(), random(), random(), random()];
        const x = (i + dx) * tufts;
        const y = base + 0.27 + dy * 0.14;
        if (chance > 0.62 || !free(x, 0.12) || !seen(x, y, 0.12)) continue;
        const s = 0.07 + size * 0.05 + dy * 0.02;
        const own = place(9, shore, i);
        things.push({
          y,
          draw: () => {
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(s, s);
            drawGrass(ctx, [lerpColor(grass, deep, 0.2), lerpColor(grass, bg, 0.25)], own);
            ctx.restore();
          },
        });
      }
      things.sort((one, other) => one.y - other.y);
      for (const thing of things) thing.draw();
    }
    ctx.restore();
  },
};
