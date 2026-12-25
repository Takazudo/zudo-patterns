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
  forkRand,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
  type TossItem,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'islandSize', label: 'Island Size', min: 18, max: 38, step: 1, defaultValue: 28 },
  { type: 'slider', key: 'lagoonSteps', label: 'Depth Steps', min: 3, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'boats', label: 'Boats', min: 0.3, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Colors {
  /** Open sea first, brightest shallows last. */
  water: string[];
  lagoon: string;
  foam: string;
  reef: string;
  sand: string;
  leaf: string;
  leafLight: string;
  leafDark: string;
  roof: string;
  hulls: string[];
  shadow: string;
}

/** The sea's hue moved a little towards green and lightened with its strength kept, as sunlit shallows are. */
function shallows(sea: string, green: string): string {
  const [from, to] = [rgbToHsl(...hexToRgb(sea)), rgbToHsl(...hexToRgb(green))];
  const turn = ((to.h - from.h + 540) % 360) - 180;
  const hue = from.h + (Math.abs(turn) < 100 ? turn * 0.45 : 0);
  return rgbToHex(...hslToRgb((hue + 360) % 360, from.s < 8 ? from.s : Math.max(42, from.s * 0.85), 60));
}

type Kind = 'atoll' | 'crescent' | 'peak' | 'cay';

interface Island {
  x: number;
  y: number;
  r: number;
  kind: Kind;
  waves: [number, number, number][];
  lee: number;
  rand: Rand;
}

function makeIsland(item: TossItem, share: number, wind: number): Island {
  const { rand } = item;
  const roll = rand();
  const kind: Kind =
    item.tier === 0 ? (roll < 0.62 ? 'atoll' : roll < 0.8 ? 'peak' : 'crescent') : item.tier === 1 ? (roll < 0.3 ? 'atoll' : roll < 0.55 ? 'crescent' : roll < 0.75 ? 'peak' : 'cay') : 'cay';
  const waves = ([[2, 0.2], [3, 0.12], [4, 0.06], [5, 0.045]] as const).map(
    ([k, amount]): [number, number, number] => [k, amount * (0.4 + rand() * 0.8), rand() * TAU],
  );
  return { x: item.x, y: item.y, r: item.r * share, kind, waves, lee: wind + (rand() - 0.5), rand };
}

/** The reef crest, moved out by `add` pixels and with its bays smoothed by `calm` (0 to 1). */
function crest(island: Island, angle: number, scale: number, add: number, calm = 0): Point {
  let bend = 0;
  for (const [k, amount, turn] of island.waves) bend += amount * Math.cos(k * angle + turn) * (1 - calm * (0.2 * k - 0.2));
  const away = island.r * scale * (1 + bend) + add;
  return { x: island.x + Math.cos(angle) * away, y: island.y + Math.sin(angle) * away };
}

/** `lee` widens the shape on the side away from the swell. */
function traceCrest(ctx: Ctx, island: Island, scale: number, add: number, calm = 0, lee = 0) {
  traceClosedPath(
    ctx,
    Array.from({ length: 36 }, (_, i) => {
      const angle = (i / 36) * TAU;
      return crest(island, angle, scale, add * (1 + lee * Math.cos(angle - island.lee)), calm);
    }),
  );
}

/** A strip along the crest between two angles that tapers to both ends. */
function stripPoints(island: Island, from: number, to: number, outer: number, inner: number, bump: number, phase: number): Point[] {
  const steps = Math.max(8, Math.ceil((to - from) / 0.12));
  const side = (sign: 1 | -1, width: number) =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      const angle = from + (to - from) * t;
      const swell = Math.pow(Math.sin(Math.PI * Math.min(0.985, Math.max(0.015, t))), 0.55);
      const wobble = 1 + bump * Math.sin(phase + t * (to - from) * 7 + sign);
      return crest(island, angle, 1, sign * width * swell * wobble);
    });
  return [...side(1, outer), ...side(-1, inner).reverse()];
}

/** A palm crown from above, with its shadow thrown to the lower right. */
function drawPalm(ctx: Ctx, x: number, y: number, r: number, turn: number, color: string, vein: string, shadow: string) {
  const fronds = 7;
  const crown = (dx: number, dy: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let i = 0; i < fronds; i++) {
      const angle = turn + (i / fronds) * TAU + (i % 2) * 0.16;
      const long = r * (i % 2 === 0 ? 1 : 0.84);
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const at = (along: number, across: number): [number, number] => [
        x + dx + cos * along * long - sin * across * long,
        y + dy + sin * along * long + cos * across * long,
      ];
      ctx.moveTo(...at(0, 0));
      ctx.quadraticCurveTo(...at(0.45, -0.34), ...at(1, 0.12));
      ctx.quadraticCurveTo(...at(0.5, 0.14), ...at(0, 0));
    }
    ctx.fill();
  };
  crown(r * 0.42, r * 0.5, shadow);
  crown(0, 0, color);
  ctx.fillStyle = vein;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.15, 0, TAU);
  ctx.fill();
}

function drawGrove(ctx: Ctx, points: readonly Point[], palmSize: number, colors: Colors, rand: Rand) {
  for (const point of points) {
    const [dx, dy, size, turn, tone] = Array.from({ length: 5 }, rand);
    drawPalm(
      ctx,
      point.x + (dx - 0.5) * palmSize * 0.9,
      point.y + (dy - 0.5) * palmSize * 0.9,
      palmSize * (0.8 + size * 0.45),
      turn * TAU,
      tone < 0.5 ? colors.leafLight : colors.leaf,
      colors.sand,
      withAlpha(colors.shadow, 0.34),
    );
  }
}

/** Sand, a green core and palms on one stretch of the ring. */
function drawMotu(ctx: Ctx, island: Island, from: number, to: number, width: number, palm: number, colors: Colors) {
  const phase = island.rand() * TAU;
  const wet = stripPoints(island, from - 0.05, to + 0.05, width * 0.82, width * 1.12, 0.1, phase);
  const sand = stripPoints(island, from, to, width * 0.62, width * 0.82, 0.12, phase);
  const green = stripPoints(island, from + (to - from) * 0.1, to - (to - from) * 0.1, width * 0.36, width * 0.42, 0.24, phase + 1);
  for (const [points, color] of [[wet, lerpColor(colors.lagoon, colors.foam, 0.62)], [sand, colors.sand], [green, colors.leafDark]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    traceClosedPath(ctx, points);
    ctx.fill();
  }
  const length = (to - from) * island.r;
  const count = Math.max(1, Math.min(24, Math.round((length * 0.86) / (palm * 1.15))));
  drawGrove(
    ctx,
    Array.from({ length: count }, (_, i) => crest(island, from + (to - from) * (0.09 + ((i + 0.5) / count) * 0.82), 1, (i % 2 === 0 ? 0.16 : -0.2) * width)),
    palm,
    colors,
    island.rand,
  );
}

/** A jetty with a row of huts on stilts, reaching from the ring into the lagoon. */
function drawJetty(ctx: Ctx, island: Island, angle: number, size: number, colors: Colors) {
  const start = crest(island, angle, 1, 0);
  const turn = angle + Math.PI + 0.25;
  ctx.save();
  ctx.translate(start.x, start.y);
  ctx.rotate(turn);
  const long = Math.min(island.r * 0.72, size * 7);
  ctx.strokeStyle = withAlpha(colors.shadow, 0.3);
  ctx.lineWidth = size * 0.22;
  ctx.lineCap = 'round';
  const path = (dy: number) => {
    ctx.beginPath();
    ctx.moveTo(0, dy);
    ctx.quadraticCurveTo(long * 0.55, dy, long, dy + size * 1.5);
    ctx.stroke();
  };
  path(size * 0.28);
  ctx.strokeStyle = colors.foam;
  path(0);
  const huts = Math.max(2, Math.floor(long / (size * 1.25)));
  for (let i = 0; i < huts; i++) {
    const t = 0.4 + ((i + 0.4) / huts) * 0.6;
    const [x, y] = [long * (2 * t * (1 - t) * 0.55 + t * t), size * 1.5 * t * t];
    for (const side of i === huts - 1 ? [-1, 1] : [i % 2 === 0 ? -1 : 1]) {
      const cy = y + side * size * 0.62;
      const w = size * 0.42;
      ctx.fillStyle = withAlpha(colors.shadow, 0.34);
      ctx.fillRect(x - w + size * 0.16, cy - w + size * 0.2, w * 2, w * 2);
      // A pyramid roof: four sides, lit from the upper left.
      for (let k = 0; k < 4; k++) {
        ctx.fillStyle = lerpColor(colors.roof, k < 2 ? colors.foam : colors.shadow, k < 2 ? 0.12 + k * 0.1 : 0.14 + (k - 2) * 0.1);
        ctx.beginPath();
        ctx.moveTo(x, cy);
        for (const step of [0, 1]) {
          const corner = Math.PI + Math.PI / 4 + ((k + step) * Math.PI) / 2;
          ctx.lineTo(x + Math.cos(corner) * w * Math.SQRT2, cy + Math.sin(corner) * w * Math.SQRT2);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

/** Surf breaks on the outer reef edge, in strokes of uneven length. */
function drawSurf(ctx: Ctx, island: Island, turn: number, palm: number, colors: Colors) {
  const { r, rand } = island;
  ctx.strokeStyle = colors.foam;
  ctx.lineCap = 'round';
  let angle = turn;
  for (let i = 0; i < 16; i++) {
    const [long, gap, thick] = Array.from({ length: 3 }, rand);
    const end = angle + 0.16 + long * 0.42;
    if (end < turn + TAU - 0.05) {
      ctx.lineWidth = Math.min(r * 0.036, palm * 0.32) * (0.5 + thick * 0.8);
      ctx.beginPath();
      for (let k = 0; k <= 8; k++) {
        const p = crest(island, angle + ((end - angle) * k) / 8, 1, r * 0.1);
        if (k === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    angle = end + 0.07 + gap * 0.1;
  }
}

function drawIsland(ctx: Ctx, island: Island, palm: number, colors: Colors) {
  const { r, kind, rand } = island;
  const [turn, countRoll, jettyRoll, passRoll] = Array.from({ length: 4 }, rand);
  const small = r < palm * 3.2;
  const { water, lagoon, foam } = colors;
  const shallow = water[water.length - 1];
  const fill = (color: string, scale: number, add: number, calm: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    traceCrest(ctx, island, scale, add, calm);
    ctx.fill();
  };

  if (kind === 'atoll' || kind === 'crescent') {
    // Reef flat, then a lagoon that gets deeper towards its middle.
    fill(colors.reef, 1, r * 0.075, 0);
    fill(lagoon, 1, -r * 0.05, 0.1);
    const inner = Math.max(1, water.length - 2);
    for (let i = 1; i <= inner; i++) {
      fill(lerpColor(lagoon, shallow, 0.3 + 0.7 * (i / inner)), 0.9 - (i / (inner + 1)) * 0.56, 0, 0.5);
    }
    drawSurf(ctx, island, turn, palm, colors);
    // Coral heads scattered in the lagoon.
    ctx.fillStyle = lerpColor(colors.reef, water[0], 0.35);
    ctx.beginPath();
    for (let i = 0; i < 11; i++) {
      const [a, away, size] = [rand() * TAU, 0.25 + rand() * 0.5, rand()];
      const p = crest(island, a, away, 0, 0.5);
      const dot = r * (0.012 + size * 0.02);
      ctx.moveTo(p.x + dot * 1.3, p.y);
      ctx.ellipse(p.x, p.y, dot * 1.3, dot, 0, 0, TAU);
    }
    ctx.fill();
    // A pass breaks the ring, so boats can get in.
    const passAt = turn + TAU * (0.1 + passRoll * 0.8);
    ctx.fillStyle = shallow;
    ctx.beginPath();
    traceClosedPath(ctx, [
      crest(island, passAt - 0.17, 1, r * 0.13),
      crest(island, passAt - 0.06, 1, r * 0.02),
      crest(island, passAt - 0.08, 0.9, 0),
      crest(island, passAt, 0.8, 0),
      crest(island, passAt + 0.09, 0.9, 0),
      crest(island, passAt + 0.07, 1, r * 0.02),
      crest(island, passAt + 0.17, 1, r * 0.13),
      crest(island, passAt, 1, r * 0.17),
    ]);
    ctx.fill();
    const count = kind === 'crescent' ? 1 + Math.floor(countRoll * 2) : small ? 2 + Math.floor(countRoll * 2) : 4 + Math.floor(countRoll * 3);
    const span = kind === 'crescent' ? TAU * 0.56 : TAU - 0.5;
    const width = kind === 'crescent' ? r * 0.27 : r * 0.17;
    const parts = Array.from({ length: 6 }, () => 0.45 + rand()).slice(0, count);
    const total = parts.reduce((sum, part) => sum + part, 0);
    let at = passAt + 0.25 + (kind === 'crescent' ? 0.6 : 0);
    let longest = { share: 0, middle: at };
    for (const part of parts) {
      const share = (part / total) * span;
      const [from, to] = [at + 0.07, at + share - 0.1];
      if (to - from > 0.12) drawMotu(ctx, island, from, to, width * (0.75 + 0.35 * Math.min(1, share)), palm, colors);
      if (share > longest.share) longest = { share, middle: (from + to) / 2 };
      at += share;
    }
    if (!small && jettyRoll < 0.6) drawJetty(ctx, island, longest.middle, palm * 0.72, colors);
    return;
  }

  if (kind === 'peak') {
    // A green mountain in a wide lagoon, with beach on its shore and reef around it.
    fill(colors.reef, 1, r * 0.055, 0);
    fill(lagoon, 1, -r * 0.01, 0.1);
    fill(lerpColor(lagoon, shallow, 0.45), 0.9, 0, 0.3);
    drawSurf(ctx, island, turn, palm, colors);
    drawMotu(ctx, island, turn, turn + 0.9, r * 0.13, palm, colors);
    drawMotu(ctx, island, turn + 1.5, turn + 2.0, r * 0.1, palm, colors);
    fill(lerpColor(lagoon, foam, 0.55), 0.68, r * 0.02, 0.1);
    fill(colors.sand, 0.64, 0, 0);
    fill(colors.leafDark, 0.56, 0, 0);
    // Ridges run down from the summit; each slope is lit or shaded by the way it faces.
    const ridges = 6;
    const [topShift, topTurn] = [rand() * 0.12, rand() * TAU];
    const top = { x: island.x + Math.cos(topTurn) * r * topShift, y: island.y + Math.sin(topTurn) * r * topShift };
    const foot = Array.from({ length: ridges * 2 }, (_, i) => {
      const [turnRoll, longRoll] = [rand(), rand()];
      const angle = turn + ((i + (turnRoll - 0.5) * 0.5) / (ridges * 2)) * TAU;
      return crest(island, angle, i % 2 === 0 ? 0.44 + longRoll * 0.08 : 0.24 + longRoll * 0.1, 0);
    });
    foot.forEach((a, i) => {
      const b = foot[(i + 1) % foot.length];
      const facing = Math.atan2((a.y + b.y) / 2 - top.y, (a.x + b.x) / 2 - top.x) + (i % 2 === 0 ? 0.75 : -0.75);
      const light = Math.cos(facing + Math.PI * 0.75);
      ctx.fillStyle = light > 0.35 ? colors.leafLight : light > -0.4 ? colors.leaf : lerpColor(colors.leafDark, colors.shadow, 0.3);
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.closePath();
      ctx.fill();
    });
    drawGrove(ctx, Array.from({ length: small ? 4 : 9 }, (_, i) => crest(island, turn + (i / (small ? 4 : 9)) * TAU, 0.59, 0)), palm * 0.82, colors, rand);
    return;
  }

  // A sandbank with a few palms.
  fill(lagoon, 0.86, 0, 0.2);
  fill(lerpColor(lagoon, foam, 0.62), 0.64, 0, 0);
  fill(colors.sand, 0.54, 0, 0);
  if (r > palm * 1.5) fill(colors.leafDark, 0.26, 0, 0.3);
  const palms = r > palm * 2.4 ? 5 : r > palm * 1.4 ? 3 : 1;
  drawGrove(ctx, Array.from({ length: palms }, (_, i) => (palms === 1 ? { x: island.x, y: island.y } : crest(island, turn + (i / palms) * TAU, 0.26, 0))), palm, colors, rand);
}

/** A boat heading to the right with a foaming wake. */
function drawBoat(ctx: Ctx, size: number, colors: Colors, rand: Rand) {
  const [kind, hullRoll, trimRoll, long] = Array.from({ length: 4 }, rand);
  const hull = colors.hulls[Math.floor(hullRoll * colors.hulls.length)];
  const trim = contrastingColor(hull, [...colors.hulls.slice(Math.floor(trimRoll * colors.hulls.length)), colors.foam], 1.5);
  ctx.fillStyle = withAlpha(colors.foam, 0.85);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(size * 0.7, side * size * 0.12);
    ctx.quadraticCurveTo(-size * 0.8, side * size * 0.45, -size * (2.2 + long), side * size * (0.95 + long * 0.3));
    ctx.quadraticCurveTo(-size * 0.8, side * size * 0.62, size * 0.7, side * size * 0.12);
    ctx.fill();
  }
  const shape = (scale: number, dy: number) => {
    ctx.beginPath();
    ctx.moveTo(size * 1.05 * scale, dy);
    ctx.quadraticCurveTo(size * 0.3 * scale, dy - size * 0.42 * scale, -size * 0.85 * scale, dy - size * 0.26 * scale);
    ctx.lineTo(-size * 0.85 * scale, dy + size * 0.26 * scale);
    ctx.quadraticCurveTo(size * 0.3 * scale, dy + size * 0.42 * scale, size * 1.05 * scale, dy);
    ctx.closePath();
    ctx.fill();
  };
  ctx.fillStyle = withAlpha(colors.shadow, 0.35);
  shape(1, size * 0.18);
  ctx.fillStyle = kind < 0.62 ? colors.foam : hull;
  shape(1, 0);
  if (kind < 0.62) {
    // Under sail: a full mainsail and a jib.
    ctx.fillStyle = hull;
    ctx.beginPath();
    ctx.moveTo(size * 0.3, 0);
    ctx.quadraticCurveTo(-size * 0.35, -size * 0.95, -size * 1.05, -size * 0.8);
    ctx.quadraticCurveTo(-size * 0.45, -size * 0.35, size * 0.3, 0);
    ctx.fill();
    ctx.fillStyle = trim;
    ctx.beginPath();
    ctx.moveTo(size * 1.1, 0);
    ctx.quadraticCurveTo(size * 0.7, -size * 0.6, size * 0.22, -size * 0.5);
    ctx.quadraticCurveTo(size * 0.6, -size * 0.2, size * 1.1, 0);
    ctx.fill();
  } else {
    ctx.fillStyle = trim;
    shape(0.55, 0);
    ctx.fillStyle = hull;
    ctx.fillRect(-size * 0.3, -size * 0.12, size * 0.3, size * 0.24);
  }
}

// scheme-mode: semantic — water from the bluest foreground, bg for foam and sand, the rest for palms, roofs and boats
export const coralAtollIslands: PatternGenerator = {
  name: 'coral-atoll-islands',
  displayName: 'Coral Atoll Islands',
  description:
    'Tropical atolls from the air: broken rings of palm-covered sand around pale turquoise lagoons, reef edges with white surf, a green island peak, huts on a jetty and tiny boats with wakes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const islandSize = getParam(options, paramDefs, 'islandSize') / 100;
    const steps = Math.round(getParam(options, paramDefs, 'lagoonSteps'));
    const boats = getParam(options, paramDefs, 'boats');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const brightness = (color: string) => contrastRatio(color, '#000000');
    const palest = [bg, ...pool].reduce((best, color) => (brightness(color) > brightness(best) ? color : best));
    const darkest = [bg, ...pool].reduce((best, color) => (brightness(color) < brightness(best) ? color : best));
    const sea = nearestHue(pool, 208);
    const land = pool.length > 1 ? withoutColor(pool, sea) : pool;
    const leaf = pool.length > 2 ? nearestHue(land, 135) : pool[0];
    const warm = pool.length > 2 ? nearestHue(land, 40) : palest;
    // Water is dark where it is deep, on any paper.
    const deep = darkest === bg ? lerpColor(sea, bg, 0.58) : brightness(sea) > 7 ? lerpColor(sea, darkest, 0.62) : sea;
    const turquoise = pool.length > 2 ? shallows(sea, nearestHue(land, 165)) : shallows(sea, sea);
    const lagoon = lerpColor(turquoise, palest, 0.42);
    const leafTone = brightness(leaf) > 9 ? lerpColor(leaf, darkest, 0.4) : leaf;
    const bright = land.filter((color) => color !== leaf && contrastRatio(color, deep) >= 1.6);
    const sand = lerpColor(palest, warm, 0.34);
    const colors: Colors = {
      water: Array.from({ length: steps }, (_, i) => lerpColor(deep, turquoise, Math.pow(i / (steps - 1), 1.1))),
      lagoon,
      foam: lerpColor(palest, '#ffffff', 0.4),
      reef: pool.length > 3 ? lerpColor(sand, nearestHue(land, 15), 0.42) : lerpColor(lagoon, deep, 0.34),
      sand,
      leaf: leafTone,
      leafLight: lerpColor(leafTone, palest, 0.3),
      leafDark: lerpColor(leafTone, darkest, 0.36),
      roof: pool.length > 3 ? nearestHue(withoutColor(land, leaf), 25) : leafTone,
      hulls: bright.length > 0 ? bright : [palest],
      shadow: lerpColor(darkest, '#000000', 0.3),
    };

    const wind = forkRand(rand)() * TAU;
    const unit = Math.min(width, height) / granularity;
    ctx.fillStyle = colors.water[0];
    ctx.fillRect(0, 0, width, height);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: islandSize * 1.12, jitter: 0.12, fill: 0.88 },
        { radius: islandSize * 0.52, jitter: 0.2, fill: 0.9 },
        { radius: islandSize * 0.24, jitter: 0.25, fill: 0.55 },
        { radius: 0.07, jitter: 0.12, fill: boats },
        { radius: 0.046, jitter: 0.15, fill: boats },
        { radius: 0.022, jitter: 0.3, fill: 0.42 },
      ],
    });
    const islands = items.filter((item) => item.tier < 3).map((item) => makeIsland(item, 0.72, wind));

    ctx.lineCap = 'round';
    for (const item of items) {
      if (item.tier !== 5) continue;
      const [long, count] = [item.rand(), item.rand()];
      ctx.strokeStyle = lerpColor(colors.water[0], colors.water[1], 0.75);
      ctx.lineWidth = item.r * 0.16;
      ctx.beginPath();
      for (let i = 0; i < (count < 0.5 ? 1 : 2); i++) {
        const [x, y, w] = [item.x + i * item.r * 0.5, item.y + i * item.r * 0.55, item.r * (0.7 + long * 0.5)];
        ctx.moveTo(x - w, y);
        ctx.quadraticCurveTo(x - w * 0.5, y - item.r * 0.36, x, y);
        ctx.quadraticCurveTo(x + w * 0.5, y + item.r * 0.36, x + w, y);
      }
      ctx.stroke();
    }

    // Every step is drawn for all islands before the next, so shelves of neighbours flow together.
    const spread = islandSize * unit;
    for (let i = 1; i < steps; i++) {
      const away = 1 - (i - 1) / (steps - 1);
      ctx.fillStyle = colors.water[i];
      ctx.beginPath();
      for (const island of islands) {
        const reach = Math.min(spread * 0.5, island.r * 0.95);
        traceCrest(ctx, island, 1, island.r * 0.1 + reach * 0.62 * Math.pow(away, 1.25), 0.25 + away * 0.5, 0.42);
      }
      ctx.fill('nonzero');
    }

    const palm = unit * (0.016 + islandSize * 0.055);
    for (const island of islands) drawIsland(ctx, island, palm, colors);
    for (const item of items) {
      if (item.tier !== 3 && item.tier !== 4) continue;
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate(item.rotation);
      ctx.translate(item.r * 0.45, 0);
      drawBoat(ctx, item.r * (0.32 + boats * 0.24), colors, item.rand);
      ctx.restore();
    }
  },
};
