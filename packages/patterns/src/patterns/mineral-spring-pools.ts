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
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'poolSize', label: 'Pool Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ringCount', label: 'Colour Rings', min: 4, max: 9, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'steam', label: 'Steam', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const glow = (color: string) => contrastRatio(color, '#000000');

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (r === 0) ctx.rect(x, y, w, h);
  else ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.stroke();
}

/** Smooth open path through all points. */
function traceCurve(ctx: Ctx, points: readonly Dot[]) {
  const last = points.length - 1;
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < last; i++) {
    const [before, from, to, after] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(last, i + 2)]];
    ctx.bezierCurveTo(
      from[0] + (to[0] - before[0]) / 6,
      from[1] + (to[1] - before[1]) / 6,
      to[0] - (after[0] - from[0]) / 6,
      to[1] - (after[1] - from[1]) / 6,
      to[0],
      to[1],
    );
  }
}

function curve(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  traceCurve(ctx, points);
  ctx.stroke();
}

/** Closed smooth shape through all points. */
function shape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
  ctx.fill();
}

interface Tones {
  bg: string;
  /** Foregrounds that can be told apart from the background. */
  pool: string[];
  /** More than two usable foregrounds. */
  rich: boolean;
  night: boolean;
  ink: string;
  pale: string;
  /** Colours for clothes and things: with one foreground, its tints. */
  brights: string[];
  skins: string[];
  hairs: string[];
  /** The palette's colour closest to a hue. */
  hue: (degrees: number) => string;
}

function toneSet(bg: string, fgColors: readonly string[]): Tones {
  const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
  const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
  const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
  const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
  const rich = pool.length > 2;
  const ink = lerpColor(darkest, '#000000', 0.2);
  const pale = lerpColor(palest, '#ffffff', 0.35);
  const natural = rich && hasWarmth([bg, ...fgColors]);
  return {
    bg,
    pool,
    rich,
    night: glow(bg) < 4.6,
    ink,
    pale,
    brights: rich ? pool : [pool[0], lerpColor(bg, pool[0], 0.55), pale],
    skins: natural
      ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 34]] as const).map(([h, s, l]) => rgbToHex(...hslToRgb(h, s, l)))
      : rich
        ? [0.08, 0.26, 0.46, 0.66].map((share) => lerpColor(palest, darkest, share))
        : [pale, lerpColor(pale, ink, 0.8)],
    hairs: natural ? [ink, lerpColor(ink, nearestHue(pool, 25), 0.38), lerpColor(nearestHue(pool, 32), ink, 0.12), lerpColor(pale, ink, 0.25)] : [ink, lerpColor(ink, pale, 0.22)],
    hue: (degrees) => (rich ? nearestHue(pool, degrees) : pool[0]),
  };
}

interface Look {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  ink: string;
  /** 0 to 1: haircut, skirt or trousers. */
  style: number;
}

/** Clothes that stand out from the backdrop, and skin that stands out from the clothes. */
function dress(tones: Tones, backdrop: string, rand: Rand): Look {
  const [skinRoll, hairRoll, topRoll, lowRoll, style] = [rand(), rand(), rand(), rand(), rand()];
  const { brights, pale, ink, skins, hairs } = tones;
  const top = contrastingColor(backdrop, [pick(brights, topRoll), pick(brights, (topRoll + 0.37) % 1), pale, ink], 1.6);
  const first = Math.floor(skinRoll * skins.length);
  const order = skins.map((_, i) => skins[(first + i) % skins.length]);
  const apart = order.filter((skin) => contrastRatio(skin, top) >= 1.4);
  const skin = contrastingColor(backdrop, apart.length > 0 ? apart : order, 1.3);
  return {
    skin,
    hair: contrastingColor(skin, [pick(hairs, hairRoll), ink, pale], 1.5),
    top,
    low: contrastingColor(top, [pick(brights, lowRoll), ink, pale], 1.4),
    shoe: contrastingColor(backdrop, [ink, pale], 1.5),
    ink,
    style,
  };
}

/** Distance between two wooden walkways. */
const WALKS = 1.3;
const WALK = 0.034;
/** Towards the lower right, away from the light. */
const SHADE: Dot = [0.55, 0.83];

/** Uneven round outline: a radius for every angle. */
type Rim = (angle: number) => number;

/** `rough` 1 gives the uneven shore of a pool, 0 a circle. */
function rimOf(rand: Rand): (rough: number) => Rim {
  const waves = Array.from({ length: 6 }, (_, i) => {
    const [size, phase] = rolls(rand, 2);
    return { k: i + 2, size: ((0.4 + size) * [0.13, 0.085, 0.055, 0.04, 0.028, 0.022][i]), phase: phase * TAU };
  });
  return (rough) => (angle) => waves.reduce((sum, { k, size, phase }) => sum + size * rough * Math.cos(k * angle + phase), 1);
}

function traceRim(ctx: Ctx, rim: Rim, x: number, y: number, r: number, count: number) {
  const at = (i: number) => {
    const angle = (i / count) * TAU;
    const reach = r * rim(angle);
    return { x: x + Math.cos(angle) * reach, y: y + Math.sin(angle) * reach };
  };
  traceClosedPath(ctx, Array.from({ length: count }, (_, i) => at(i)));
}

/** Visitor from above, shoulders about 1 wide, looking along +x. */
function walker(ctx: Ctx, look: Look, step: number, extra: string, kind: number) {
  const s = step < 0.5 ? 1 : -1;
  disc(ctx, look.shoe, 0.3, 0.17 * s, 0.17, 0.085);
  disc(ctx, look.shoe, -0.26, -0.17 * s, 0.17, 0.085);
  if (kind > 0.72) {
    // Arms up with a camera
    for (const side of [-1, 1]) line(ctx, look.top, 0.17, [[0, side * 0.36], [0.36, side * 0.2]]);
    rect(ctx, look.ink, 0.36, -0.14, 0.17, 0.28, 0.04);
  } else {
    line(ctx, look.top, 0.17, [[0, -0.4], [0.22 * s, -0.46]]);
    line(ctx, look.top, 0.17, [[0, 0.4], [-0.22 * s, 0.46]]);
    disc(ctx, look.skin, 0.27 * s, -0.47, 0.085);
    disc(ctx, look.skin, -0.27 * s, 0.47, 0.085);
  }
  disc(ctx, look.top, 0, 0, 0.23, 0.47);
  if (kind < 0.25) {
    ctx.fillStyle = extra;
    ctx.beginPath();
    ctx.roundRect(-0.42, -0.25, 0.32, 0.5, 0.1);
    ctx.fill();
  }
  if (kind > 0.45 && kind < 0.72) {
    disc(ctx, extra, 0.02, 0, 0.36);
    disc(ctx, lerpColor(extra, look.ink, 0.25), 0.02, 0, 0.2);
  } else {
    disc(ctx, look.skin, 0.06, 0, 0.2);
    disc(ctx, look.hair, 0, 0, 0.21);
  }
}

/** Pine from above, radius 1. */
function pine(ctx: Ctx, color: string, lit: string, turn: number) {
  for (const [r, tone, points, off] of [[1, color, 9, 0], [0.68, lerpColor(color, lit, 0.35), 8, -0.08], [0.36, lit, 7, -0.16]] as const) {
    ctx.fillStyle = tone;
    ctx.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const angle = turn + (i / points / 2) * TAU;
      const reach = i % 2 ? r * 0.66 : r;
      ctx.lineTo(off + Math.cos(angle) * reach, off + Math.sin(angle) * reach);
    }
    ctx.closePath();
    ctx.fill();
  }
}

/** Bird from above, wings about 2 wide, flying along +x. */
function traceBird(ctx: Ctx) {
  ctx.moveTo(0.42, 0);
  ctx.quadraticCurveTo(0.2, -0.12, 0.12, -0.12);
  ctx.quadraticCurveTo(0.24, -0.6, -0.24, -1);
  ctx.quadraticCurveTo(-0.06, -0.5, -0.14, -0.1);
  ctx.lineTo(-0.44, -0.12);
  ctx.lineTo(-0.36, 0);
  ctx.lineTo(-0.44, 0.12);
  ctx.lineTo(-0.14, 0.1);
  ctx.quadraticCurveTo(-0.06, 0.5, -0.24, 1);
  ctx.quadraticCurveTo(0.24, 0.6, 0.12, 0.12);
  ctx.quadraticCurveTo(0.2, 0.12, 0.42, 0);
}

// scheme-mode: tonal
export const mineralSpringPools: PatternGenerator = {
  name: 'mineral-spring-pools',
  displayName: 'Mineral Spring Pools',
  description:
    'Hot mineral springs from above: rings of colour run from a deep blue middle to a crusted rim, orange runoff branches like veins, steam drifts with the wind, and tiny visitors cross on wooden walkways.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const poolSize = getParam(options, paramDefs, 'poolSize');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const steam = getParam(options, paramDefs, 'steam');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const groundAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const birdAt = forkPlaces(rand);
    const layout = forkRand(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const unit = Math.min(width, height) / granularity;
    const [tilt, lift, blow, wave1, wave2] = rolls(whole, 5);
    const thin = (w: number) => Math.max(w, 0.8 / unit);

    const crust = rich ? night ? lerpColor(lerpColor(bg, relight(hue(28), 46), 0.42), pale, 0.1) : lerpColor(pale, hue(30), 0.16) : night ? lerpColor(bg, pool[0], 0.22) : lerpColor(bg, pool[0], 0.1);
    const crustLit = lerpColor(crust, pale, night ? 0.22 : 0.6);
    const crustDark = lerpColor(crust, rich ? hue(20) : pool[0], night ? 0.22 : 0.3);
    const shadow = withAlpha(ink, night ? 0.45 : 0.22);
    const gold = rich ? relight(hue(44), 52) : pool[0];
    // From the deep, hot middle to the cool shore
    const ramp = rich
      ? [
          lerpColor(relight(hue(225), 24), ink, 0.2),
          relight(hue(218), 38),
          relight(hue(198), night ? 54 : 50),
          relight(hue(178), night ? 66 : 62),
          relight(hue(130), night ? 60 : 52),
          relight(hue(62), night ? 66 : 62),
          relight(hue(42), night ? 60 : 56),
          lerpColor(relight(hue(26), night ? 56 : 52), gold, 0.2),
          lerpColor(relight(hue(16), night ? 46 : 42), gold, 0.3),
        ]
      : (night ? [0.98, 0.75, 0.88, 0.6, 0.72, 0.45, 0.58, 0.32, 0.42] : [1, 0.78, 0.6, 0.72, 0.44, 0.56, 0.3, 0.42, 0.22]).map((share) => lerpColor(bg, pool[0], share));
    const rampAt = (t: number) => {
      const place = clamp(t, 0, 0.9999) * (ramp.length - 1);
      return lerpColor(ramp[Math.floor(place)], ramp[Math.floor(place) + 1], place % 1);
    };
    const orange = rich ? lerpColor(relight(hue(26), 56), gold, 0.45) : lerpColor(crust, pool[0], 0.35);
    // The water in the middle of a runoff is clear again
    const clear = rich ? lerpColor(relight(hue(180), 74), pale, 0.25) : lerpColor(crust, pale, 0.8);
    const wood = rich ? lerpColor(relight(hue(30), 52), crust, 0.3) : lerpColor(bg, pool[0], night ? 0.62 : 0.5);
    const woodDark = lerpColor(wood, ink, 0.45);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const far = Math.hypot(halfW, halfH) + 0.2;
    const wind = -0.55 + (blow - 0.5) * 0.9 + (tilt < 0.5 ? 0 : Math.PI);
    const slant = (0.18 + lift * 0.3) * (tilt < 0.5 ? 1 : -1);
    const [cs, sn] = [Math.cos(slant), Math.sin(slant)];

    // Walkways: long winding lines, all in about one direction
    const bend = (along: number, lane: number) =>
      (lane + (wave1 - 0.5) * 0.36 + 0.33) * WALKS + 0.11 * Math.sin(along * 2.1 + lane * 2.3 + wave1 * TAU) + 0.05 * Math.sin(along * 4.7 + lane + wave2 * TAU);
    const walkAt = (along: number, lane: number): Dot => {
      const side = bend(along, lane);
      return [along * cs - side * sn, along * sn + side * cs];
    };
    const walkGap = (x: number, y: number) => {
      const [along, side] = [x * cs + y * sn, -x * sn + y * cs];
      const lane = Math.round((side - (wave1 - 0.5) * 0.36 * WALKS - 0.33 * WALKS) / WALKS);
      return Math.min(...[lane - 1, lane, lane + 1].map((l) => Math.abs(bend(along, l) - side)));
    };
    const [laneMin, laneMax] = [Math.floor(-far / WALKS) - 1, Math.ceil(far / WALKS) + 1];

    // Steam and runoff of pools far outside still reach into the picture
    const [roomW, roomH] = [width + 1.6 * unit, height + 1.6 * unit];
    const items = tossLayout(layout, {
      width: roomW,
      height: roomH,
      granularity: Math.min(roomW, roomH) / unit,
      gap: 0.035,
      tiers: [
        { radius: 0.31 * poolSize, fill: 1, jitter: 0.18 },
        { radius: 0.155 * poolSize, fill: 0.85, jitter: 0.3 },
        { radius: 0.066 * poolSize, fill: 0.7, jitter: 0.35 },
        { radius: 0.027, fill: 0.55, jitter: 0.4 },
      ],
      accept: (x, y, r) => walkGap((x - roomW / 2) / unit, (y - roomH / 2) / unit) > r / unit + WALK * 1.3,
    });

    // Ground: patches, cracks and pebbles
    ctx.fillStyle = crust;
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);
    const PATCH = 0.3;
    for (let row = Math.floor(-halfH / PATCH) - 1; row <= Math.ceil(halfH / PATCH); row++) {
      for (let col = Math.floor(-halfW / PATCH) - 1; col <= Math.ceil(halfW / PATCH); col++) {
        const own = groundAt(col, row);
        const [a, b, c, d] = rolls(own, 4);
        const [x, y] = [(col + a) * PATCH, (row + b) * PATCH];
        ctx.fillStyle = withAlpha(c < 0.5 ? crustLit : crustDark, c < 0.5 ? 0.5 : 0.28);
        ctx.beginPath();
        traceRim(ctx, rimOf(own)(1.6), x, y, 0.07 + d * 0.13, 14);
        ctx.fill();
        for (let i = 0; i < 4; i++) {
          const [e, f, g] = rolls(own, 3);
          disc(ctx, g < 0.5 ? crustDark : crustLit, x + (e - 0.5) * PATCH, y + (f - 0.5) * PATCH, 0.0025 + g * 0.004);
        }
      }
    }

    interface Pool {
      x: number;
      y: number;
      r: number;
      tier: number;
      rim: (rough: number) => Rim;
      kind: number;
      /** Stream of the steam. */
      drift: Rand;
      own: Rand;
    }
    const pools: Pool[] = items
      .filter(({ tier }) => tier < 3)
      .map(({ x, y, r, tier, rand: own }) => {
        const kind = own();
        return { x: (x - roomW / 2) / unit, y: (y - roomH / 2) / unit, r: (r / unit) * 0.86, tier, rim: rimOf(forkRand(own)), kind, drift: forkRand(own), own };
      });

    // Runoff that branches over the crust, away from the shore
    const veins: { width: number; path: Dot[] }[] = [];
    for (const { x, y, r, tier, own } of pools) {
      const flows = forkRand(own);
      const count = tier === 0 ? 4 : tier === 1 ? 3 : 1;
      for (let i = 0; i < count; i++) {
        const [turn, long] = rolls(flows, 2);
        const start = ((i + turn * 0.7) / count) * TAU;
        const grow = (px: number, py: number, heading: number, left: number, w: number, depth: number) => {
          const path: Dot[] = [[px, py]];
          const steps = Math.max(3, Math.ceil(left / 0.035));
          for (let n = 0; n < steps; n++) {
            const [sway, fork, side] = rolls(flows, 3);
            heading += (sway - 0.5) * 0.75;
            px += Math.cos(heading) * 0.035;
            py += Math.sin(heading) * 0.035;
            path.push([px, py]);
            if (depth < 3 && n > 0 && fork < 0.42) grow(px, py, heading + (side < 0.5 ? -1 : 1) * (0.45 + sway * 0.5), (left * (steps - n)) / steps * 0.75, w * 0.62, depth + 1);
          }
          veins.push({ width: w, path });
        };
        grow(x + Math.cos(start) * r * 0.9, y + Math.sin(start) * r * 0.9, start, r * (0.75 + long * 0.75), 0.016 + r * 0.055, 0);
      }
    }
    const shown = veins.filter(({ path }) => path.some(([px, py]) => Math.abs(px) < halfW + 0.05 && Math.abs(py) < halfH + 0.05));
    for (const [color, share, plus] of [[lerpColor(crust, orange, 0.45), 2.3, 0.01], [orange, 1.25, 0.002], [clear, 0.42, 0]] as const) {
      for (const { width: w, path } of shown) if (w * share * unit > 0.5) curve(ctx, color, w * share + plus, path);
    }

    // Crust steps first, for all pools, so that neighbours share them
    const near = pools.filter(({ x, y, r }) => Math.abs(x) < halfW + r * 1.6 && Math.abs(y) < halfH + r * 1.6);
    const corners = (r: number) => Math.round(clamp(r * unit * 0.4, 14, 44));
    for (const [size, tone] of [[1.34, lerpColor(crust, crustDark, 0.35)], [1.21, crustLit], [1.09, lerpColor(crust, crustLit, 0.4)]] as const) {
      for (const [color, dx, dy] of [[shadow, 0.007, 0.01], [tone, 0, 0]] as const) {
        ctx.fillStyle = color;
        for (const { x, y, r, rim } of near) {
          const base = rim(1);
          const step: Rim = (angle) => base(angle) + (size - 1) * (1 + 0.25 * Math.sin(angle * 9 + size * 40) + 0.35 * Math.sin(angle * 4 + size * 90));
          ctx.beginPath();
          traceRim(ctx, step, x + dx, y + dy, r, corners(r) + 10);
          ctx.fill();
        }
      }
    }

    for (const { x, y, r, tier, rim, kind, own } of near) {
      const inner = forkRand(own);
      const count = corners(r);
      const shore = rim(1);
      const fill = (color: string, outline: Rim, size: number, dx = 0, dy = 0) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        traceRim(ctx, outline, x + dx, y + dy, r * size, count);
        ctx.fill();
      };
      const muddy = tier > 0 && kind < 0.2;
      if (muddy) {
        // Bubbling mud
        const mud = rich ? lerpColor(lerpColor(crust, relight(hue(255), 48), 0.32), ink, night ? 0 : 0.12) : lerpColor(crust, pool[0], 0.4);
        const wet = lerpColor(mud, ink, 0.28);
        fill(wet, shore, 1);
        fill(mud, rim(0.9), 0.95, 0.006, 0.008);
        const bubbles = tier === 1 ? 7 : 3;
        for (let i = 0; i < bubbles; i++) {
          const [a, b, c] = rolls(inner, 3);
          const angle = (i / bubbles + a * 0.1) * TAU;
          const reach = r * (0.2 + b * 0.42);
          const [bx, by, br] = [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach, r * (0.07 + c * 0.13)];
          for (const [k, tone] of [[1.9, lerpColor(mud, wet, 0.4)], [1.55, mud], [1.25, wet]] as const) disc(ctx, tone, bx, by, br * k);
          disc(ctx, lerpColor(mud, crustLit, 0.3), bx, by, br);
          disc(ctx, lerpColor(mud, pale, 0.8), bx - br * 0.32, by - br * 0.36, br * 0.24, br * 0.16, -0.7);
        }
        continue;
      }
      // Some pools go through all colours, others only through a part of them
      const [first, last] = tier === 0 ? [0, 1] : ([[0, 1], [0.12, 0.62], [0, 0.45], [0.32, 1], [0.24, 0.86]] as const)[Math.floor(clamp((kind - 0.2) / 0.8, 0, 0.999) * 5)];
      const rings = Math.max(3, tier === 0 ? ringCount : tier === 1 ? Math.min(ringCount, Math.ceil(ringCount * 0.75) + 1) : Math.min(ringCount, 4));
      fill(lerpColor(rampAt(last), ink, 0.45), shore, 1);
      const [ax, ay] = [(inner() - 0.5) * 0.16, (inner() - 0.5) * 0.16];
      for (let i = 0; i < rings; i++) {
        const t = i / (rings - 1);
        const size = 0.965 * (1 - t) ** 0.82 * 0.72 + 0.965 * 0.28 * (1 - t * 0.12);
        const base = rim(mix(1.05, 0.15, t));
        const [f1, f2, p1, p2] = rolls(inner, 4);
        const rough = 0.03 * (1 - t * 0.7);
        const edge: Rim = (angle) => base(angle) + rough * (Math.sin(angle * (5 + Math.floor(f1 * 5)) + p1 * TAU) + 0.8 * Math.sin(angle * (11 + Math.floor(f2 * 6)) + p2 * TAU));
        fill(rampAt(mix(last, first, t)), edge, size, 0.004 * (1 - t) + ax * r * t, 0.006 * (1 - t) + ay * r * t);
        if (i === 1 && r * unit > 26) {
          // Mats of colour comb outwards over the shallow edge
          ctx.strokeStyle = withAlpha(rampAt(mix(last, first, 0)), 0.6);
          ctx.lineWidth = thin(r * 0.012);
          ctx.beginPath();
          const spokes = Math.round(clamp(r * 170, 16, 54));
          for (let s = 0; s < spokes; s++) {
            const [a, b, c] = rolls(inner, 3);
            const angle = ((s + a * 0.8) / spokes) * TAU;
            const reach = r * shore(angle);
            const [r0, r1] = [reach * (0.94 - b * 0.05), reach * (0.74 - c * 0.12)];
            ctx.moveTo(x + Math.cos(angle) * r0, y + Math.sin(angle) * r0);
            ctx.lineTo(x + Math.cos(angle + (b - 0.5) * 0.08) * r1, y + Math.sin(angle + (b - 0.5) * 0.08) * r1);
          }
          ctx.stroke();
        }
      }
      // Glints of the sky and a few bubbles
      const [cx, cy] = [x + ax * r, y + ay * r];
      ctx.strokeStyle = withAlpha(pale, 0.55);
      ctx.lineCap = 'round';
      for (const [reach, from, to, w] of [[0.2, 3.5, 4.5, 0.02], [0.13, 3.7, 4.25, 0.014], [0.44, 3.35, 3.8, 0.014]]) {
        ctx.lineWidth = thin(w * r);
        ctx.beginPath();
        ctx.arc(cx, cy, reach * r, from, to);
        ctx.stroke();
      }
      if (r * unit > 20) {
        for (let i = 0; i < 6; i++) {
          const [a, b, c] = rolls(inner, 3);
          disc(ctx, withAlpha(pale, 0.7), cx + Math.cos(a * TAU) * r * 0.26 * b, cy + Math.sin(a * TAU) * r * 0.26 * b, r * (0.006 + c * 0.012));
        }
      }
    }

    // Pines and boulders give the scale
    const pineTone = rich ? lerpColor(relight(hue(140), night ? 40 : 28), ink, 0.12) : lerpColor(bg, pool[0], night ? 0.75 : 0.9);
    const rock = lerpColor(crustDark, ink, 0.3);
    for (const { x, y, r, tier, rand: own } of items) {
      if (tier !== 3) continue;
      const [px, py, s] = [(x - roomW / 2) / unit, (y - roomH / 2) / unit, r / unit];
      const [what, turn] = rolls(own, 2);
      if (what < 0.62) {
        poly(ctx, shadow, [[px - s * 0.7, py + s * 0.45], [px + s * 0.7, py - s * 0.45], [px + SHADE[0] * s * 3.4, py + SHADE[1] * s * 3.4]]);
        ctx.save();
        ctx.translate(px, py);
        ctx.scale(s * 1.15, s * 1.15);
        pine(ctx, pineTone, lerpColor(pineTone, rich ? hue(80) : pale, night ? 0.45 : 0.35), turn * TAU);
        ctx.restore();
      } else {
        disc(ctx, shadow, px + s * 0.3, py + s * 0.4, s * 0.8, s * 0.6, turn * 3);
        disc(ctx, rock, px, py, s * 0.75, s * 0.55, turn * 3);
        disc(ctx, lerpColor(rock, crustLit, 0.45), px - s * 0.12, py - s * 0.14, s * 0.5, s * 0.34, turn * 3);
      }
    }

    // Walkways with planks, and the people on them
    const PLANK = 0.017;
    const PLACE = 0.13;
    for (let lane = laneMin; lane <= laneMax; lane++) {
      const inside = ([px, py]: Dot, room: number) => Math.abs(px) < halfW + room && Math.abs(py) < halfH + room;
      const run: Dot[] = [];
      const [from, to] = [Math.floor(-far / PLANK), Math.ceil(far / PLANK)];
      for (let i = from; i <= to; i++) {
        const at = walkAt(i * PLANK, lane);
        if (inside(at, 0.12)) run.push(at);
      }
      if (run.length < 2) continue;
      const wide = (i: number) => WALK * (1 + 0.9 * Math.exp(-(((((i * PLANK) % 1.7) + 1.7) % 1.7 - 0.85) ** 2) / 0.008));
      const boards = (color: string, dx: number, dy: number, extra: number, only: (i: number) => boolean) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = from; i <= to; i++) {
          if (!only(i)) continue;
          const [ax, ay] = walkAt((i + 0.06) * PLANK, lane);
          if (!inside([ax, ay], 0.12)) continue;
          const [bx, by] = walkAt((i + (extra ? 1.1 : 0.94)) * PLANK, lane);
          const long = Math.hypot(bx - ax, by - ay) || 1;
          const w = wide(i) + extra;
          const [nx, ny] = [(-(by - ay) / long) * w, ((bx - ax) / long) * w];
          ctx.moveTo(ax + nx + dx, ay + ny + dy);
          ctx.lineTo(bx + nx + dx, by + ny + dy);
          ctx.lineTo(bx - nx + dx, by - ny + dy);
          ctx.lineTo(ax - nx + dx, ay - ny + dy);
          ctx.closePath();
        }
        ctx.fill();
      };
      const all = () => true;
      boards(shadow, 0.012, 0.018, 0.003, all);
      boards(woodDark, 0, 0, 0.004, all);
      boards(wood, 0, 0, 0, all);
      boards(lerpColor(wood, pale, 0.25), 0, 0, 0, (i) => (((i * 7) % 11) + 11) % 11 < 4);
      for (let i = Math.floor(-far / PLACE); i <= Math.ceil(far / PLACE); i++) {
        const own = guestAt(i, lane);
        const [come, off, way, kind, stepRoll, tint] = rolls(own, 6);
        if (come > 0.72) continue;
        const along = (i + 0.2 + off * 0.6) * PLACE;
        const [x, y] = walkAt(along, lane);
        if (!inside([x, y], 0.08)) continue;
        const [nx, ny] = walkAt(along + 0.01, lane);
        const looking = kind > 0.72;
        const angle = Math.atan2(ny - y, nx - x) + (looking ? (way < 0.5 ? -1 : 1) * (Math.PI / 2) : way < 0.5 ? Math.PI : 0) + (stepRoll - 0.5) * 0.4;
        const side = (stepRoll - 0.5) * WALK * 0.7;
        const [px, py] = [x - Math.sin(angle) * side, y + Math.cos(angle) * side];
        const size = 0.044 * (come < 0.12 ? 0.72 : 1);
        const look = dress(tones, wood, forkRand(own));
        ctx.fillStyle = shadow;
        ctx.beginPath();
        ctx.ellipse(px + SHADE[0] * size * 0.75, py + SHADE[1] * size * 0.75, size * 0.85, size * 0.27, Math.atan2(SHADE[1], SHADE[0]), 0, TAU);
        ctx.fill();
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(angle);
        ctx.scale(size, size);
        walker(ctx, look, stepRoll, contrastingColor(look.top, [pick(tones.brights, tint), pale, ink], 1.4), kind);
        ctx.restore();
      }
    }

    // Steam: every wisp drifts with the same wind
    const [wx, wy] = [Math.cos(wind), Math.sin(wind)];
    for (const { x, y, r, tier, drift } of pools) {
      const wisps = tier === 0 ? 5 : tier === 1 ? 3 : 1;
      for (let i = 0; i < wisps; i++) {
        const [come, off, long, swing, thick, along] = rolls(drift, 6);
        if (come > 0.25 + steam * 0.75) continue;
        const reach = (0.2 + r * 1.1 + long * 0.26) * (0.5 + steam * 0.6);
        const [sx, sy] = [x - wy * (off - 0.5) * r * 1.2 + wx * (along - 0.6) * r * 0.7, y + wx * (off - 0.5) * r * 1.2 + wy * (along - 0.6) * r * 0.7];
        if (Math.abs(sx) > halfW + reach + 0.1 || Math.abs(sy) > halfH + reach + 0.1) continue;
        // A chain of puffs that swells and thins out
        const full = (0.024 + thick * 0.034) * (0.6 + Math.min(1, r * 3.4) * 0.8) * (0.6 + steam * 0.6);
        ctx.fillStyle = withAlpha(lerpColor(pale, crustLit, 0.2), (night ? 0.2 : 0.42) + steam * 0.16);
        ctx.beginPath();
        for (let t = 0, k = 0; t <= 1; k++) {
          const wave = Math.sin(t * 5.2 + swing * TAU) * 0.05 * (0.3 + t) * (0.5 + r * 2);
          const [mx, my] = [sx + wx * reach * t - wy * wave, sy + wy * reach * t + wx * wave];
          const w = full * (t < 0.4 ? 0.55 + t * 1.12 : 1 - ((t - 0.4) / 0.6) ** 1.3 * 0.82) * (0.85 + 0.3 * ((k * 0.618 + swing) % 1));
          ctx.moveTo(mx + w, my);
          ctx.arc(mx, my, w, 0, TAU);
          t += (w * 0.55) / reach;
        }
        ctx.fill();
      }
    }

    // Birds high above, with their shadows on the ground
    const SKY = 1.5;
    for (let row = Math.floor(-halfH / SKY) - 1; row <= Math.ceil(halfH / SKY); row++) {
      for (let col = Math.floor(-halfW / SKY) - 1; col <= Math.ceil(halfW / SKY); col++) {
        const own = birdAt(col, row);
        const [a, b, way] = rolls(own, 3);
        for (let i = 0; i < 3; i++) {
          const [c, d] = rolls(own, 2);
          const [x, y] = [(col + a) * SKY + (i ? (i === 1 ? -0.1 : 0.03) : 0) + c * 0.03, (row + b) * SKY + (i ? (i === 1 ? 0.03 : 0.11) : 0) + d * 0.03];
          for (const [color, dx, dy] of [[shadow, 0.05, 0.075], [night ? pale : lerpColor(ink, crust, 0.04), 0, 0]] as const) {
            ctx.save();
            ctx.translate(x + dx, y + dy);
            ctx.rotate(way * TAU + (c - 0.5) * 0.4);
            ctx.scale(0.036, 0.036);
            ctx.fillStyle = color;
            ctx.beginPath();
            traceBird(ctx);
            ctx.fill();
            ctx.restore();
          }
        }
      }
    }
    ctx.restore();
  },
};

/** The same hue at another lightness. */
function relight(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, 72), lightness));
}
