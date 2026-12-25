import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peakSize', label: 'Peak Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cabins', label: 'Cabins', min: 0.6, max: 1.8, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'forest', label: 'Forest', min: 0.3, max: 1.6, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

// ── Mountains: one unit high, the summit at (0, -1) and the foot at y = 0 ───

interface RockTones {
  lit: string;
  litFacet: string;
  shade: string;
  shadeFacet: string;
  snow: string;
  snowShade: string;
}

const STEPS = [0.1, 0.24, 0.42, 0.6, 0.8, 1];

/** `sun` is the side the light comes from. */
function drawPeak(ctx: Ctx, own: readonly number[], { lit, litFacet, shade, shadeFacet, snow, snowShade }: RockTones, sun: 1 | -1, snowDepth: number) {
  const flank = (side: -1 | 1, from: number): Dot[] => {
    const spread = mix(0.62, 0.92, own[from]);
    return STEPS.map((q, i) => [side * spread * q ** 1.08 * (1 + (own[from + 1 + i] - 0.5) * 0.34), q - 1] as const);
  };
  const left = flank(-1, 0);
  const right = flank(1, 7);
  const ridge: Dot[] = STEPS.map((q, i) => [((i % 2 ? 0.16 : -0.1) + (own[14 + i] - 0.5) * 0.14) * q ** 0.7 - sun * 0.1 * q, q - 1] as const);
  const summit: Dot = [0, -1];
  const dark = sun > 0 ? left : right;
  const bright = sun > 0 ? right : left;
  const outline = [summit, ...right, ...[...left].reverse()];
  const shaded = [summit, ...ridge, ...[...dark].reverse()];
  const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

  poly(ctx, lit, outline);
  poly(ctx, litFacet, [ridge[1], between(ridge[2], bright[2], 0.42), between(ridge[4], bright[4], 0.3), ridge[3]]);
  poly(ctx, litFacet, [between(ridge[2], bright[2], 0.72), bright[3], between(ridge[5], bright[5], 0.92), between(ridge[4], bright[4], 0.62)]);
  poly(ctx, shade, shaded);
  poly(ctx, shadeFacet, [between(ridge[1], dark[1], 0.5), between(ridge[3], dark[3], 0.28), between(ridge[5], dark[5], 0.4), between(ridge[4], dark[4], 0.78), between(ridge[2], dark[2], 0.8)]);

  const teeth = 11;
  const reach = snowDepth * 1.15;
  const edge = Array.from({ length: teeth + 1 }, (_, i): Dot => {
    const long = i % 2 === 0 ? 0.6 : 1.3;
    return [mix(-reach, reach, (i + (own[20 + (i % 5)] - 0.5) * 0.5) / teeth), -1 + snowDepth * long * (0.75 + own[22 + (i % 6)] * 0.5)];
  });
  const cap: Dot[] = [[-reach, -1.2], ...edge, [reach, -1.2]];
  for (const [area, color] of [[outline, snow], [shaded, snowShade]] as const) {
    ctx.save();
    ctx.beginPath();
    area.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath();
    ctx.clip();
    poly(ctx, color, cap);
    ctx.restore();
  }
}

// ── Things on the ground: they stand on the origin and are one unit high ─────

interface PineTones {
  lit: string;
  shade: string;
  trunk: string;
  snow: string | null;
}

function drawPine(ctx: Ctx, { lit, shade, trunk, snow }: PineTones, sun: 1 | -1, slim: number) {
  ctx.fillStyle = trunk;
  ctx.fillRect(-0.035, -0.14, 0.07, 0.15);
  for (const [top, foot, half] of [[-0.62, -0.1, 0.3], [-0.82, -0.36, 0.235], [-1, -0.6, 0.165]] as const) {
    const w = half * slim;
    poly(ctx, shade, [[0, top], [w, foot], [w * 0.4, foot + 0.045], [-w * 0.4, foot + 0.045], [-w, foot]]);
    poly(ctx, lit, [[0, top], [sun * w, foot], [sun * w * 0.4, foot + 0.045], [sun * w * 0.08, foot + 0.045]]);
    if (snow) poly(ctx, snow, [[0, top], [sun * w * 0.56, mix(top, foot, 0.56)], [sun * w * 0.26, mix(top, foot, 0.46)], [sun * w * 0.06, mix(top, foot, 0.66)], [-sun * w * 0.24, mix(top, foot, 0.4)]]);
  }
}

interface ChaletTones {
  wall: string;
  plinth: string;
  roof: string;
  window: string;
  line: string;
  snow: string | null;
}

function drawChalet(ctx: Ctx, { wall, plinth, roof, window, line: seam, snow }: ChaletTones) {
  rect(ctx, plinth, -0.56, -0.27, 1.12, 0.29);
  poly(ctx, wall, [[-0.56, -0.25], [-0.56, -0.56], [0, -0.92], [0.56, -0.56], [0.56, -0.25]]);
  rect(ctx, seam, -0.62, -0.3, 1.24, 0.055);
  rect(ctx, seam, -0.1, -0.24, 0.2, 0.26);
  for (const x of [-0.4, 0.22]) rect(ctx, window, x, -0.2, 0.18, 0.13);
  for (const x of [-0.37, -0.09, 0.19]) rect(ctx, window, x, -0.53, 0.18, 0.17);
  poly(ctx, roof, [[-0.82, -0.46], [0, -1], [0.82, -0.46], [0.74, -0.36], [0, -0.85], [-0.74, -0.36]]);
  if (snow) poly(ctx, snow, [[-0.86, -0.49], [-0.78, -0.58], [0, -1.12], [0.78, -0.58], [0.86, -0.49], [0, -0.985]]);
}

interface PersonTones {
  skin: string;
  coat: string;
  legs: string;
  gear: string;
  pack: string;
}

function drawSkier(ctx: Ctx, { skin, coat, legs, gear, pack }: PersonTones) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  line(ctx, gear, 0.05, [[-0.55, 0], [0.5, 0], [0.6, -0.07]]);
  line(ctx, gear, 0.035, [[0.3, -0.5], [-0.32, -0.12]]);
  line(ctx, legs, 0.15, [[-0.04, -0.05], [0.1, -0.24], [-0.12, -0.4]]);
  line(ctx, coat, 0.24, [[-0.1, -0.44], [0.08, -0.68]]);
  line(ctx, coat, 0.1, [[0.08, -0.66], [0.2, -0.48], [0.32, -0.52]]);
  disc(ctx, skin, 0.2, -0.88, 0.115);
  ctx.fillStyle = pack;
  ctx.beginPath();
  ctx.arc(0.19, -0.9, 0.13, Math.PI * 0.92, Math.PI * 1.98);
  ctx.fill();
}

function drawHiker(ctx: Ctx, { skin, coat, legs, gear, pack }: PersonTones) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  line(ctx, gear, 0.035, [[0.3, -0.6], [0.36, 0]]);
  line(ctx, legs, 0.12, [[0.16, -0.02], [0.02, -0.38], [-0.14, -0.02]]);
  rect(ctx, pack, -0.27, -0.74, 0.2, 0.32, 0.07);
  line(ctx, coat, 0.22, [[0, -0.42], [0.03, -0.64]]);
  line(ctx, coat, 0.085, [[0.04, -0.66], [0.17, -0.52], [0.3, -0.58]]);
  disc(ctx, skin, 0.06, -0.88, 0.11);
  ctx.fillStyle = pack;
  ctx.beginPath();
  ctx.arc(0.06, -0.91, 0.12, Math.PI, TAU);
  ctx.fill();
  ctx.fillRect(-0.09, -0.92, 0.32, 0.035);
}

// ── Cabins: they hang from the wire at the origin, one unit wide ─────────────

interface CabinTones {
  body: string;
  trim: string;
  glass: string;
  line: string;
  people: string;
}

function drawCabin(ctx: Ctx, kind: number, { body, trim, glass, line: edge, people }: CabinTones, outline: number, crowd: readonly number[]) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  line(ctx, edge, Math.max(0.05, outline), [[0, 0], [0.09, 0.05], [0.09, 0.22], [0, 0.32]]);
  rect(ctx, edge, -0.13, -0.05, 0.26, 0.085, 0.04);
  const head = (x: number, y: number, r: number) => {
    disc(ctx, people, x, y, r);
    rect(ctx, people, x - r * 1.5, y + r * 0.8, r * 3, 0.3, r);
  };
  if (kind === 0) {
    // A big cabin with a flat roof and upright windows.
    rect(ctx, edge, -0.5 - outline, 0.3 - outline, 1 + outline * 2, 0.74 + outline * 2, 0.12 + outline);
    rect(ctx, body, -0.5, 0.3, 1, 0.74, 0.12);
    rect(ctx, trim, -0.5, 0.82, 1, 0.09);
    ctx.save();
    ctx.beginPath();
    for (const x of [-0.42, -0.13, 0.16]) ctx.roundRect(x, 0.4, 0.26, 0.34, 0.04);
    ctx.clip();
    ctx.fillStyle = glass;
    ctx.fillRect(-0.5, 0.3, 1, 0.6);
    [-0.3, -0.02, 0.27].forEach((x, i) => crowd[i] > 0.25 && head(x + (crowd[i] - 0.6) * 0.1, 0.55 + (crowd[i] - 0.5) * 0.06, 0.06));
    ctx.restore();
  } else if (kind === 1) {
    // A rounded gondola with one wide window.
    const shell = (grow: number) => {
      ctx.beginPath();
      ctx.moveTo(-0.3 - grow, 0.32 - grow);
      ctx.lineTo(0.3 + grow, 0.32 - grow);
      ctx.bezierCurveTo(0.54 + grow, 0.44, 0.5 + grow, 0.86, 0.3 + grow, 1.06 + grow);
      ctx.lineTo(-0.3 - grow, 1.06 + grow);
      ctx.bezierCurveTo(-0.5 - grow, 0.86, -0.54 - grow, 0.44, -0.3 - grow, 0.32 - grow);
      ctx.closePath();
    };
    ctx.fillStyle = edge;
    shell(outline);
    ctx.fill();
    ctx.save();
    shell(0);
    ctx.clip();
    ctx.fillStyle = body;
    ctx.fillRect(-0.6, 0.3, 1.2, 0.8);
    ctx.fillStyle = glass;
    ctx.fillRect(-0.6, 0.42, 1.2, 0.3);
    [-0.2, 0.17].forEach((x, i) => crowd[i] > 0.25 && head(x, 0.58, 0.065));
    ctx.fillStyle = body;
    ctx.fillRect(-0.6, 0.72, 1.2, 0.4);
    ctx.fillRect(-0.03, 0.4, 0.06, 0.35);
    ctx.fillStyle = trim;
    ctx.fillRect(-0.6, 0.8, 1.2, 0.08);
    ctx.restore();
  } else {
    // An old cabin with a curved roof and a two-tone body.
    rect(ctx, edge, -0.44 - outline, 0.36 - outline, 0.88 + outline * 2, 0.68 + outline * 2, 0.06 + outline);
    rect(ctx, trim, -0.44, 0.36, 0.88, 0.68, 0.06);
    rect(ctx, body, -0.44, 0.74, 0.88, 0.3, 0.06);
    ctx.save();
    ctx.beginPath();
    for (const x of [-0.37, 0.04]) ctx.roundRect(x, 0.44, 0.33, 0.27, 0.03);
    ctx.clip();
    ctx.fillStyle = glass;
    ctx.fillRect(-0.5, 0.4, 1, 0.4);
    [-0.2, 0.2].forEach((x, i) => crowd[i] > 0.25 && head(x, 0.57, 0.065));
    ctx.restore();
    ctx.fillStyle = edge;
    ctx.beginPath();
    ctx.moveTo(-0.54 - outline, 0.4);
    ctx.quadraticCurveTo(0, 0.12, 0.54 + outline, 0.4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(-0.52, 0.385);
    ctx.quadraticCurveTo(0, 0.17, 0.52, 0.385);
    ctx.closePath();
    ctx.fill();
  }
}

interface Support {
  x: number;
  /** Where the wire rests. */
  y: number;
  foot: number;
}

// scheme-mode: semantic — sky and haze as tints on bg, rock and cabins in foreground colours, snow in the lightest colour
export const cableCarPeaks: PatternGenerator = {
  name: 'cable-car-peaks',
  displayName: 'Cable Car Peaks',
  description:
    'Mountain cable cars on sagging wires between steel pylons, in front of faceted alpine peaks with snow caps, pine forests, chalets, skiers, hikers and small clouds. Alps, winter, travel.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peakSize = getParam(options, paramDefs, 'peakSize');
    const cabins = getParam(options, paramDefs, 'cabins');
    const forest = getParam(options, paramDefs, 'forest');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);

    const short = Math.min(width, height);
    const unit = short / granularity ** 0.82;
    const place = forkPlaces(rand);
    const scene = rolls(forkRand(rand), 16);
    const winter = scene[0] < 0.62;
    const sun = scene[1] < 0.5 ? -1 : 1;
    const side = scene[2] < 0.5 ? -1 : 1;

    // ── Colours ──
    const all = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [all[0], all[all.length - 1]];
    const pool = fgColors.filter((color) => contrastRatio(color, pale) >= 1.25 && contrastRatio(color, ink) >= 1.25);
    const colors = pool.length > 0 ? pool : [lerpColor(ink, pale, 0.42)];
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const night = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const blue = nearestHue(colors, 215);
    const leaf = nearestHue(colors, 135);
    const warm = nearestHue(colors, 42);
    const evening = scene[5] < 0.4 && colors.length > 2;
    const glow = nearestHue(colors, scene[6] < 0.5 ? 12 : 42);
    const sky = night
      ? lerpColor(bg, blue, colors.length > 1 ? 0.24 : 0.12)
      : evening
        ? lerpColor(bg, glow, 0.42)
        : lerpColor(bg, lerpColor(blue, '#ffffff', 0.62), 0.8);
    const stones = withoutColor(withoutColor(withoutColor(colors, leaf), warm), night || !evening ? leaf : glow);
    const clear = stones.filter((color) => contrastRatio(color, sky) >= 2);
    const rocks = clear.length > 0 ? clear : stones;
    const rockAt = Math.floor(scene[3] * rocks.length);
    const tonesFor = (index: number, haze: number): RockTones => {
      const rock = rocks[(rockAt + index) % rocks.length];
      const mid = contrastRatio(rock, pale) > 5 ? lerpColor(rock, pale, 0.22) : rock;
      const far = (color: string) => lerpColor(color, sky, haze);
      return {
        lit: far(lerpColor(mid, pale, 0.3)),
        litFacet: far(lerpColor(mid, pale, 0.14)),
        shade: far(lerpColor(mid, ink, 0.42)),
        shadeFacet: far(lerpColor(mid, ink, 0.58)),
        snow: far(pale),
        snowShade: far(lerpColor(pale, lerpColor(mid, blue, 0.5), 0.34)),
      };
    };
    const steel = contrastingColor(sky, [ink, pale], 3);
    const casing = steel === ink ? pale : ink;
    const lamp = lerpColor(warm, pale, 0.35);
    const pineFor = (haze: number, roll: number): PineTones => {
      const green = lerpColor(lerpColor(leaf, blue, roll * 0.25), ink, 0.14);
      return {
        lit: lerpColor(green, sky, haze),
        shade: lerpColor(lerpColor(green, ink, 0.4), sky, haze),
        trunk: lerpColor(lerpColor(ink, warm, 0.25), sky, haze),
        snow: winter ? lerpColor(pale, sky, haze) : null,
      };
    };
    const groundFor = (depth: number, haze: number) => {
      const base = winter ? lerpColor(pale, blue, mix(0.26, 0.06, depth)) : lerpColor(leaf, pale, mix(0.2, 0.42, depth));
      return {
        top: lerpColor(base, sky, haze * 0.7),
        dip: lerpColor(winter ? lerpColor(pale, blue, mix(0.4, 0.2, depth)) : lerpColor(leaf, pale, mix(0.05, 0.22, depth)), sky, haze * 0.7),
      };
    };
    const skin = hasWarmth([bg, ...fgColors]) ? ['#f0c39c', '#c98e62', '#8a5a3c'] : [night ? pale : ink];
    const strong = [...colors].sort((p, q) => chroma(q) - chroma(p));

    // ── Sky ──
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const sunX = width / 2 + sun * Math.min(width * 0.34, unit * mix(0.5, 0.8, scene[4]));
    const sunY = Math.min(height * 0.2, unit * 0.2);
    disc(ctx, lerpColor(sky, warm, 0.22), sunX, sunY, unit * 0.15);
    disc(ctx, night ? lerpColor(warm, pale, 0.4) : warm, sunX, sunY, unit * 0.105);
    const cloud = (x: number, y: number, s: number, color: string, own: readonly number[]) => {
      if (x < -s || x > width + s) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x - s, y - s * 0.16, s * 2, s * 0.32, s * 0.16);
      ctx.roundRect(x - s * mix(0.3, 0.7, own[0]), y - s * 0.42, s * 1, s * 0.5, s * 0.25);
      ctx.roundRect(x - s * mix(0.1, 0.4, own[1]), y - s * 0.6, s * 0.62, s * 0.6, s * 0.3);
      ctx.fill();
    };
    const cloudTone = night ? lerpColor(sky, pale, 0.3) : lerpColor(pale, sky, 0.12);

    // ── Ranges from far to near ──
    const horizon = Math.min(height * 0.5, unit * 0.8);
    const lowest = height * 0.86;
    const rangeCount = Math.max(3, Math.round((lowest - horizon) / (unit * mix(0.24, 0.36, Math.min(1, Math.max(0, granularity - 1))))) + 1);
    const ranges = Array.from({ length: rangeCount }, (_, k) => {
      const depth = k / (rangeCount - 1);
      return { depth, own: rolls(place(1, k), 8), u: unit * mix(0.62, 1, depth), y: mix(horizon, lowest, depth), haze: 0.62 * (1 - depth) ** 1.3 };
    });

    ranges.forEach(({ depth, own, u, y: level, haze }, k) => {
      const nearest = k === rangeCount - 1;
      const main = k === rangeCount - 2;
      const ground = (x: number) => {
        const t = (x - width / 2) / u;
        return level + u * (0.05 * Math.sin(t * 1.7 + own[0] * TAU) + 0.025 * Math.sin(t * 4.3 + own[1] * TAU) - (nearest ? side * 0.1 * Math.sin(t * 0.9) : 0));
      };
      const inView = (x: number, reach: number) => x > -reach && x < width + reach;

      // Peaks.
      const summits: { x: number; h: number; foot: number; roll: number }[] = [];
      if (!nearest) {
        const pitch = u * (k === 0 ? 0.6 : 0.8);
        const reach = Math.ceil(width / 2 / pitch) + 2;
        const center = width / 2 + (main ? side * 0.26 * unit : (own[2] - 0.5) * pitch);
        const order = Array.from({ length: reach * 2 + 1 }, (_, i) => i - reach).sort((p, q) => Math.abs(q) - Math.abs(p) || p - q);
        for (const i of order) {
          const peak = rolls(place(2, k, i), 32);
          const hero = main && i === 0;
          const x = center + (i + (hero ? 0 : (peak[28] - 0.5) * 0.4)) * pitch;
          const h = hero ? Math.min(unit * 0.66 * peakSize, height * 0.72) : u * mix(0.36, 0.74, peak[29] ** 1.4) * peakSize;
          if (!hero && peak[30] < 0.12) continue;
          if (!inView(x, h * 1.2)) continue;
          const foot = level + u * 0.12;
          ctx.save();
          ctx.translate(x, foot);
          ctx.scale(h, h);
          drawPeak(ctx, peak, tonesFor(hero ? 0 : 1 + Math.floor(peak[31] * 2), haze), sun, mix(0.3, 0.46, peak[27]));
          ctx.restore();
          summits.push({ x, h, foot, roll: peak[26] });
        }
      }
      if (k <= rangeCount - 2) {
        const pitch = u * 1.5;
        const reach = Math.ceil(width / 2 / pitch) + 1;
        for (let i = -reach; i <= reach; i++) {
          const mine = rolls(place(3, k, i), 6);
          if (mine[2] < 0.3) continue;
          cloud(width / 2 + (i + mine[3]) * pitch, level - u * mix(0.12, 0.42, mine[4]), u * mix(0.09, 0.15, mine[5]), lerpColor(cloudTone, sky, haze * 0.5), mine);
        }
      }

      // The ground of this range.
      const tones = groundFor(depth, haze);
      const step = Math.max(3, u * 0.05);
      const slope = (color: string, drop: (x: number) => number) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(-step, height + step);
        for (let x = -step; x <= width + step; x += step) ctx.lineTo(x, ground(x) + drop(x));
        ctx.lineTo(width + step, height + step);
        ctx.closePath();
        ctx.fill();
      };
      slope(tones.top, () => 0);
      slope(tones.dip, (x) => u * (0.1 + 0.055 * Math.sin((x / u) * 2.6 + own[3] * TAU) + 0.03 * Math.sin((x / u) * 6.1 + own[4] * TAU)));

      const items: { y: number; draw: () => void }[] = [];
      const kept: { x: number; r: number }[] = [];
      const stand = (x: number, y: number, s: number, draw: (flip: 1 | -1) => void, flip: 1 | -1 = 1) =>
        items.push({
          y,
          draw: () => {
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(s * flip, s);
            draw(flip);
            ctx.restore();
          },
        });

      // Pylons and wires.
      const wire = Math.max(1, u * 0.0065);
      const wires: { supports: Support[]; size: number; gap: number; shift: number; index: number }[] = [];
      const mast = (x: number, top: number, foot: number, s: number) => {
        const color = lerpColor(steel, sky, haze * 0.6);
        items.push({
          y: foot,
          draw: () => {
            const thick = Math.max(1, s * 0.03);
            const [wideFoot, wideTop] = [s * 0.13, s * 0.035];
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            const legs = [-1, 1].map((sign): Dot[] => [[x + sign * wideFoot, foot], [x + sign * wideTop, top]]);
            for (const leg of legs) line(ctx, casing, thick * 2.2, leg);
            for (const leg of legs) line(ctx, color, thick, leg);
            const braces = Math.max(3, Math.min(8, Math.round((foot - top) / (s * 0.17))));
            const zigzag = Array.from({ length: braces + 1 }, (_, i): Dot => [x + (i % 2 ? 1 : -1) * mix(wideFoot, wideTop, i / braces), mix(foot, top, i / braces)]);
            if (s > 40) line(ctx, color, thick * 0.6, zigzag);
            line(ctx, casing, thick * 3, [[x - s * 0.15, top], [x + s * 0.15, top]]);
            line(ctx, color, thick * 1.7, [[x - s * 0.15, top], [x + s * 0.15, top]]);
          },
        });
      };
      // Long lines run across the near range and every second one behind it.
      if ((rangeCount - 1 - k) % 3 === 0 && k > 0) {
        const pitch = u * 0.92;
        const reach = Math.ceil(width / 2 / pitch) + 1;
        const lead = nearest ? -side * 0.38 : own[5] - 0.5;
        const supports = Array.from({ length: reach * 2 + 1 }, (_, n): Support => {
          const i = n - reach;
          const x = width / 2 + (i + lead) * pitch;
          const foot = ground(x) + u * 0.02;
          return { x, foot, y: foot - u * (0.44 + 0.07 * Math.sin(i * 1.9 + own[6] * TAU)) };
        });
        supports.forEach(({ x, y, foot }) => {
          kept.push({ x, r: u * 0.1 });
          if (inView(x, u * 0.2)) mast(x, y, foot, u * 0.44);
        });
        wires.push({ supports, size: u * 0.19, gap: (u * 0.66) / cabins, shift: nearest ? 0.12 * side : own[7], index: k });
      }
      // A short line climbs to the shoulder of some summits.
      for (const { x, h, foot, roll } of summits) {
        const hero = main && Math.abs(x - width / 2 - side * 0.26 * unit) < 1;
        if (!hero && (k === 0 || roll > 0.3 || h < u * 0.5)) continue;
        const way = hero ? -side : roll < 0.15 ? -1 : 1;
        const top: Support = { x: x + way * h * 0.1, y: foot - h * 0.86, foot: foot - h * 0.8 };
        const span = h * 1.35;
        const end = x + way * span;
        const stops = [1, 0.68, 0.36].map((t): Support => {
          const at = mix(top.x, end, t);
          const rest = mix(top.y, ground(end) - h * 0.12, t) - Math.sin(t * Math.PI) * h * 0.02;
          return { x: at, y: rest, foot: rest + h * 0.14 };
        });
        stops.slice(1).forEach((stop) => mast(stop.x, stop.y, stop.foot, h * 0.16));
        kept.push({ x: end, r: h * 0.12 });
        const hut = (at: number, y: number, s: number) =>
          stand(at, y, s, () => drawChalet(ctx, { wall: lerpColor(lerpColor(warm, pale, 0.35), sky, haze), plinth: lerpColor(pale, sky, haze), roof: lerpColor(ink, sky, haze), window: lerpColor(ink, sky, haze), line: lerpColor(ink, sky, haze), snow: winter ? pale : null }));
        hut(top.x, top.y + h * 0.055, h * 0.085);
        hut(end, ground(end) + h * 0.015, h * 0.15);
        const supports = [top, ...[...stops].reverse()].sort((p, q) => p.x - q.x);
        wires.push({ supports, size: h * 0.105, gap: (h * 0.36) / cabins, shift: roll, index: k + 100 + Math.round(x) });
      }

      // Chalets, people and trees.
      const homes = Math.ceil(width / 2 / (u * 0.8)) + 1;
      for (let i = -homes; i <= homes; i++) {
        const mine = rolls(place(4, k, i), 14);
        const x = width / 2 + (i + mix(0.2, 0.8, mine[0])) * u * 0.8;
        if (k === 0 || !inView(x, u * 0.3)) continue;
        const count = 1 + Math.floor(mine[1] * 3);
        for (let j = 0; j < count; j++) {
          if (mine[2] > (nearest ? 0.6 : 0.42)) break;
          const at = x + (j - (count - 1) / 2) * u * mix(0.17, 0.21, mine[12]);
          const s = u * mix(0.075, 0.12, mine[3 + j]);
          if (kept.some((other) => Math.abs(other.x - at) < other.r + s * 0.4)) continue;
          kept.push({ x: at, r: s * 0.95 });
          const roof = pick(withoutColor(colors, leaf), mine[6 + j]);
          stand(at, ground(at) + u * (0.03 + 0.055 * mine[9 + j]), s, () =>
            drawChalet(ctx, {
              wall: lerpColor(lerpColor(warm, ink, 0.3 + 0.25 * mine[9 + j]), sky, haze),
              plinth: lerpColor(pale, sky, haze),
              roof: lerpColor(roof, sky, haze),
              window: lerpColor(lamp, sky, haze),
              line: lerpColor(ink, sky, haze),
              snow: winter ? lerpColor(pale, sky, haze) : null,
            }),
          );
        }
      }
      const walkers = Math.ceil(width / 2 / (u * 0.42)) + 1;
      for (let i = -walkers; i <= walkers; i++) {
        const mine = rolls(place(5, k, i), 8);
        const x = width / 2 + (i + mine[0]) * u * 0.42;
        const s = u * 0.1;
        if (!nearest && depth < 0.55) continue;
        if (mine[1] > 0.62 || !inView(x, u * 0.4) || s < 8 || kept.some((other) => Math.abs(other.x - x) < other.r + s * 0.6)) continue;
        kept.push({ x, r: s * 0.9 });
        const y = ground(x) + u * mix(0.055, 0.1, mine[2]);
        const coat = pick(strong, mine[3]);
        const person: PersonTones = { skin: pick(skin, mine[4]), coat, legs: contrastingColor(winter ? pale : leaf, [ink, pale], 2), gear: contrastingColor(tones.top, [ink, pale], 3), pack: pick(withoutColor(strong, coat), mine[5]) };
        const flip = mine[6] < 0.5 ? -1 : 1;
        if (winter) {
          const trail = tones.dip;
          items.push({
            y: y - 0.01,
            draw: () => {
              ctx.lineCap = 'round';
              for (const off of [0, s * 0.12]) {
                const track = Array.from({ length: 12 }, (_, n): Dot => [x - flip * n * s * 0.32, y + off - Math.sin(n * 0.55) * s * 0.16 - n * s * 0.035]);
                line(ctx, lerpColor(trail, blue, 0.18), Math.max(1, s * 0.045), track);
              }
            },
          });
        }
        stand(x, y, s, () => (winter ? drawSkier : drawHiker)(ctx, person), flip);
      }
      const treePitch = u * 0.085;
      const trees = Math.ceil(width / 2 / treePitch) + 2;
      const rows = nearest ? [0.012, 0.07, 0.15, 0.25] : [0.008, 0.05, 0.1];
      rows.forEach((drop, row) => {
        for (let i = -trees; i <= trees; i++) {
          const mine = rolls(place(6, k, row, i), 5);
          const x = width / 2 + (i + (mine[0] - 0.5) * 0.9 + row * 0.5) * treePitch;
          if (!inView(x, u * 0.2)) continue;
          // Trees gather in woods and leave clearings.
          const t = (x - width / 2) / u;
          const wood = 0.5 + 0.34 * Math.sin(t * 2.3 + own[4] * TAU) + 0.24 * Math.sin(t * 5.2 + own[5] * TAU + row * 0.6);
          if (mine[1] > forest * wood * 0.95) continue;
          const s = u * mix(0.075, 0.15, mine[2]) * (nearest ? 1 + row * 0.42 : 1);
          const y = ground(x) + u * drop;
          if (kept.some((other) => Math.abs(other.x - x) < other.r + s * 0.12)) continue;
          stand(x, y, s, () => drawPine(ctx, pineFor(haze, mine[3]), sun, mix(0.85, 1.2, mine[4])));
        }
      });
      items.sort((p, q) => p.y - q.y).forEach(({ draw }) => draw());

      for (const { supports, size, gap, shift, index } of wires) {
        const wireColor = lerpColor(steel, sky, haze * 0.6);
        const sagOf = (a: Support, b: Support) => (b.x - a.x) * 0.075;
        const onWire = (x: number) => {
          const next = Math.min(supports.length - 1, Math.max(1, supports.findIndex((support) => support.x >= x)));
          const [a, b] = [supports[next - 1], supports[next]];
          const t = (x - a.x) / (b.x - a.x);
          return mix(a.y, b.y, t) + 4 * sagOf(a, b) * t * (1 - t);
        };
        const rope: Dot[] = [];
        for (let n = 1; n < supports.length; n++) {
          const [a, b] = [supports[n - 1], supports[n]];
          if (b.x < -u || a.x > width + u) continue;
          for (let q = 0; q <= 12; q++) rope.push([mix(a.x, b.x, q / 12), onWire(mix(a.x, b.x, q / 12) + (q === 0 ? 1e-6 : 0))]);
        }
        ctx.lineJoin = 'round';
        line(ctx, casing, wire * 2.6, rope);
        line(ctx, wireColor, wire, rope);
        const [from, to] = [supports[0].x, supports[supports.length - 1].x];
        const origin = index < 100 ? width / 2 : from + size;
        const first = Math.ceil((Math.max(from + size * 0.7, -size) - origin) / gap - shift);
        const last = Math.floor((Math.min(to - size * 0.7, width + size) - origin) / gap - shift);
        for (let i = first; i <= last; i++) {
          const mine = rolls(place(7, index, i), 8);
          let x = origin + (i + shift) * gap;
          const close = supports.find((support) => Math.abs(support.x - x) < size * 0.66);
          if (close) x = close.x + (x < close.x ? -1 : 1) * size * 0.72;
          const body = pick(withoutColor(strong, rocks[rockAt]), mine[0]);
          const glass = night ? lamp : contrastingColor(body, [lerpColor(pale, blue, 0.2), lerpColor(ink, blue, 0.3)], 1.5);
          ctx.save();
          ctx.translate(x, onWire(x));
          ctx.scale(size, size);
          drawCabin(
            ctx,
            Math.floor(mine[1] * 3),
            { body, trim: contrastingColor(body, [pale, ink], 1.6), glass, line: ink, people: contrastingColor(glass, [lerpColor(ink, blue, night ? 0 : 0.3), lamp], 2.5) },
            Math.max(0.028, 1.2 / size),
            mine.slice(2),
          );
          ctx.restore();
        }
      }
    });
    ctx.restore();
  },
};
