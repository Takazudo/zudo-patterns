import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  nearestHue,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frostGrowth', label: 'Frost Growth', min: 0.45, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'feather', label: 'Feather Width', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paneSize', label: 'Pane Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function disc(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function glow(ctx: Ctx, color: string, x: number, y: number, r: number, strength: number) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, withAlpha(color, strength));
  light.addColorStop(0.35, withAlpha(color, strength * 0.4));
  light.addColorStop(1, withAlpha(color, 0));
  disc(ctx, light, x, y, r);
}

// ── The street outside ──────────────────────────────────────────────────────

interface Night {
  sky: string;
  horizon: string;
  snow: string;
  shade: string;
  dark: string;
  lamp: string;
  walls: string[];
  fir: string;
}

/** One house with its base line at y = 0, about 1 high. */
function drawHouse(ctx: Ctx, night: Night, wall: string, w: number, rand: Rand) {
  const [roofRoll, tall, chimney, doorRoll, smoke] = rolls(rand, 5);
  const wallHeight = mix(0.52, 0.78, tall);
  const peak = wallHeight + mix(0.26, 0.42, roofRoll);
  const dark = lerpColor(wall, night.dark, 0.45);
  if (chimney < 0.8) {
    const cx = w * (chimney < 0.4 ? 0.2 : -0.24);
    ctx.fillStyle = dark;
    ctx.fillRect(cx - 0.045, -peak - 0.02, 0.09, 0.3);
    ctx.fillStyle = night.snow;
    ctx.fillRect(cx - 0.055, -peak - 0.045, 0.11, 0.035);
    ctx.strokeStyle = withAlpha(night.snow, 0.28);
    ctx.lineWidth = 0.05;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, -peak - 0.09);
    ctx.bezierCurveTo(cx + 0.08, -peak - 0.18, cx - 0.06, -peak - 0.24, cx + 0.05 + smoke * 0.08, -peak - 0.36);
    ctx.stroke();
  }
  ctx.fillStyle = wall;
  ctx.fillRect(-w / 2, -wallHeight, w, wallHeight);
  poly(ctx, wall, [[-w / 2, -wallHeight + 0.01], [0, -peak], [w / 2, -wallHeight + 0.01]]);
  // Snow on the roof hangs over the eaves.
  const eave = w / 2 + 0.05;
  ctx.fillStyle = night.snow;
  ctx.beginPath();
  ctx.moveTo(-eave, -wallHeight + 0.045);
  ctx.quadraticCurveTo(-w * 0.2, -peak + 0.02, 0, -peak - 0.055);
  ctx.quadraticCurveTo(w * 0.2, -peak + 0.02, eave, -wallHeight + 0.045);
  ctx.quadraticCurveTo(eave + 0.01, -wallHeight + 0.0, eave - 0.05, -wallHeight + 0.005);
  ctx.quadraticCurveTo(w * 0.18, -peak + 0.13, 0, -peak + 0.05);
  ctx.quadraticCurveTo(-w * 0.18, -peak + 0.13, -eave + 0.05, -wallHeight + 0.005);
  ctx.quadraticCurveTo(-eave - 0.01, -wallHeight + 0.0, -eave, -wallHeight + 0.045);
  ctx.fill();
  const window = (x: number, y: number, size: number, lit: boolean) => {
    if (lit) glow(ctx, night.lamp, x, y, size * 2.1, 0.34);
    ctx.fillStyle = lit ? night.lamp : dark;
    ctx.fillRect(x - size * 0.42, y - size * 0.55, size * 0.84, size * 1.1);
    ctx.fillStyle = lit ? lerpColor(wall, night.dark, 0.3) : lerpColor(wall, night.snow, 0.12);
    ctx.fillRect(x - size * 0.04, y - size * 0.55, size * 0.08, size * 1.1);
    ctx.fillRect(x - size * 0.42, y - size * 0.06, size * 0.84, size * 0.08);
    ctx.fillStyle = night.snow;
    ctx.fillRect(x - size * 0.5, y + size * 0.52, size, size * 0.14);
  };
  const columns = w > 0.72 ? 3 : 2;
  const doorAt = Math.floor(doorRoll * columns);
  const levels = wallHeight > 0.6 ? 2 : 1;
  for (let level = 0; level < 2; level++) {
    for (let c = 0; c < 3; c++) {
      const lit = rand() < 0.68;
      if (c >= columns || level >= levels) continue;
      const x = ((c + 0.5) / columns - 0.5) * w * 0.94;
      if (level === 0 && c === doorAt) {
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.roundRect(x - 0.065, -0.24, 0.13, 0.24, [0.065, 0.065, 0, 0]);
        ctx.fill();
        disc(ctx, night.lamp, x, -0.3, 0.02);
        glow(ctx, night.lamp, x, -0.3, 0.16, 0.5);
      } else window(x, -0.21 - level * 0.3, 0.16, lit);
    }
  }
  window(0, -wallHeight - (peak - wallHeight) * 0.24, 0.12, rand() < 0.6);
}

function drawFir(ctx: Ctx, night: Night, x: number, y: number, h: number) {
  for (let i = 0; i < 4; i++) {
    const [top, half] = [y - h * (1 - i * 0.2), h * (0.13 + i * 0.075)];
    const base = top + h * 0.36;
    poly(ctx, night.fir, [[x, top], [x + half, base], [x - half, base]]);
    ctx.fillStyle = night.snow;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x + half * 0.72, top + (base - top) * 0.72);
    ctx.quadraticCurveTo(x + half * 0.2, top + (base - top) * 0.5, x - half * 0.1, top + (base - top) * 0.72);
    ctx.quadraticCurveTo(x - half * 0.25, top + (base - top) * 0.4, x, top);
    ctx.fill();
  }
}

function drawLamp(ctx: Ctx, night: Night, x: number, y: number, h: number) {
  glow(ctx, night.lamp, x, y - h, h * 0.85, 0.75);
  ctx.strokeStyle = night.dark;
  ctx.lineCap = 'round';
  ctx.lineWidth = h * 0.045;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - h * 0.86);
  ctx.stroke();
  poly(ctx, night.lamp, [[x - h * 0.05, y - h * 0.87], [x + h * 0.05, y - h * 0.87], [x + h * 0.075, y - h * 1.03], [x - h * 0.075, y - h * 1.03]]);
  poly(ctx, night.snow, [[x - h * 0.11, y - h * 1.02], [x + h * 0.11, y - h * 1.02], [x, y - h * 1.13]]);
}

/** Someone on the way home in a long coat, with a hat and a lantern. */
function drawWalker(ctx: Ctx, night: Night, coat: string, x: number, y: number, h: number, face: 1 | -1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(h * face, h);
  glow(ctx, night.lamp, 0.36, -0.42, 0.7, 0.7);
  ctx.strokeStyle = night.dark;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.moveTo(-0.05, -0.25);
  ctx.lineTo(-0.13, -0.02);
  ctx.moveTo(0.05, -0.25);
  ctx.lineTo(0.12, -0.02);
  ctx.stroke();
  poly(ctx, coat, [[-0.1, -0.76], [0.1, -0.76], [0.2, -0.17], [-0.21, -0.17]]);
  ctx.strokeStyle = coat;
  ctx.beginPath();
  ctx.moveTo(0.05, -0.68);
  ctx.lineTo(0.32, -0.56);
  ctx.stroke();
  disc(ctx, night.snow, 0.02, -0.86, 0.1);
  poly(ctx, night.dark, [[-0.15, -0.9], [0.18, -0.9], [0.1, -1.06], [-0.08, -1.06]]);
  ctx.fillStyle = night.lamp;
  ctx.fillRect(0.31, -0.52, 0.1, 0.15);
  ctx.restore();
}

function drawStreet(ctx: Ctx, night: Night, width: number, height: number, unit: number, rand: Rand) {
  const sky = ctx.createLinearGradient(0, 0, 0, height * 0.8);
  sky.addColorStop(0, night.sky);
  sky.addColorStop(1, night.horizon);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  const [moonX, moonY] = rolls(rand, 2);
  const [mx, my, mr] = [width * mix(0.15, 0.85, moonX), height * mix(0.12, 0.26, moonY), unit * 0.09];
  glow(ctx, night.lamp, mx, my, mr * 4.5, 0.5);
  disc(ctx, lerpColor(night.snow, night.lamp, 0.25), mx, my, mr);

  // The town climbs a hill, so there are houses behind houses at any scale.
  const horizon = 0.5;
  const rows = Math.max(2, Math.min(9, Math.round((height * 0.52) / (unit * 0.24))));
  for (let row = 0; row < rows; row++) {
    const near = rows === 1 ? 1 : row / (rows - 1);
    const line = height * mix(horizon, 0.93, near);
    const size = unit * mix(0.24, 0.42, near);
    const own = forkRand(rand);
    const haze = (color: string) => lerpColor(color, night.horizon, 0.5 * (1 - near));
    const tones: Night = { ...night, snow: haze(night.snow), dark: haze(night.dark), fir: haze(night.fir), lamp: lerpColor(night.lamp, night.horizon, 0.2 * (1 - near)) };
    const [phase, slope] = rolls(own, 2);
    const ground = (x: number) => line + Math.sin(x / (unit * 0.9) + phase * TAU) * unit * 0.022 + (slope - 0.5) * unit * 0.06;
    ctx.fillStyle = lerpColor(tones.snow, night.shade, mix(0.55, 0.3, near));
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let i = 0; i <= 24; i++) ctx.lineTo((i / 24) * width, ground((i / 24) * width) - size * 0.04);
    ctx.lineTo(width, height);
    ctx.fill();
    for (let x = -size * own(); x < width + size; ) {
      const [kind, wide, color, gap] = rolls(own, 4);
      const inner = forkRand(own);
      const w = mix(0.56, 0.86, wide);
      const at = x + (w * size) / 2;
      if (kind < 0.72) {
        ctx.save();
        ctx.translate(at, ground(at));
        ctx.scale(size, size);
        drawHouse(ctx, tones, haze(pick(night.walls, color)), w, inner);
        ctx.restore();
        x += (w + 0.1 + gap * 0.3) * size;
      } else {
        drawFir(ctx, tones, at - size * 0.1, ground(at) + size * 0.02, size * mix(0.7, 1.05, wide));
        x += (0.55 + gap * 0.15) * size;
      }
    }
    const [lampAt, walkAt, coat, face] = rolls(own, 4);
    const lamps = Math.max(1, Math.round(width / (unit * 1.4)));
    for (let i = 0; i < lamps; i++) {
      const x = ((i + mix(0.2, 0.8, lampAt)) / lamps) * width;
      if (row % 2 === rows % 2 || row === rows - 1) drawLamp(ctx, tones, x, ground(x) + size * 0.08, size * 0.62);
    }
    if (near > 0.45) {
      const x = width * mix(0.12, 0.88, walkAt);
      drawWalker(ctx, tones, haze(pick(night.walls, (coat + 0.37) % 1)), x, ground(x) + size * 0.13, size * 0.26, face < 0.5 ? 1 : -1);
    }
  }
  const flakes = Math.min(900, Math.round((width * height) / (unit * unit * 0.008)));
  ctx.fillStyle = withAlpha(night.snow, 0.75);
  ctx.beginPath();
  for (let i = 0; i < flakes; i++) {
    const [x, y, r] = rolls(rand, 3);
    const radius = unit * mix(0.0018, 0.0052, r * r);
    if (radius < 0.45) continue;
    ctx.moveTo(x * width + radius, y * height);
    ctx.arc(x * width, y * height, radius, 0, TAU);
  }
  ctx.fill();
}

// ── Ice ─────────────────────────────────────────────────────────────────────

interface Ice {
  bright: string;
  body: string;
  cool: string;
  deep: string;
}

/**
 * One ice feather: a spine that curls tighter towards its tip, with a blade on
 * either side at every step. The two rows of blades catch the light differently.
 */
function drawFeather(ctx: Ctx, ice: Ice, x: number, y: number, heading: number, length: number, curl: number, wide: number, bent: number) {
  const steps = Math.round(Math.max(7, Math.min(26, length / 6)));
  const step = length / steps;
  const spine: { x: number; y: number; a: number; t: number }[] = [];
  let [px, py] = [x, y];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = heading + curl * t ** 1.9;
    spine.push({ x: px, y: py, a, t });
    px += Math.cos(a) * step;
    py += Math.sin(a) * step;
  }
  const blade = (i: number, side: 1 | -1) => {
    const { x: bx, y: by, a, t } = spine[i];
    const inner = side * Math.sign(curl) > 0 ? 1 - 0.3 * Math.min(1, Math.abs(curl) * 0.5) * t : 1;
    const long = length * 0.235 * wide * inner * Math.sin(Math.PI * Math.min(1, 0.16 + t * 0.84) ** 0.8) ** 0.85 + step * 0.5;
    const angle = a + side * mix(1.12, 0.72, t);
    const tip: Dot = [bx + Math.cos(angle) * long, by + Math.sin(angle) * long];
    // Blades bend forward, like barbs in the wind.
    const bow: Dot = [bx + Math.cos(angle + side * bent) * long * 0.55, by + Math.sin(angle + side * bent) * long * 0.55];
    return { bx, by, a, long, angle, tip, bow };
  };
  // A cool shadow round the feather sets it apart from the ones below.
  ctx.fillStyle = withAlpha(ice.deep, 0.5);
  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 0; i <= steps; i++) ctx.lineTo(...blade(i, 1).tip);
  for (let i = steps; i >= 0; i--) ctx.lineTo(...blade(i, -1).tip);
  ctx.closePath();
  ctx.fill();
  for (const side of [1, -1] as const) {
    ctx.fillStyle = side === 1 ? ice.body : ice.cool;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const { bx, by, a, tip, bow } = blade(i, side);
      const half = step * 0.42;
      const [ux, uy] = [Math.cos(a) * half, Math.sin(a) * half];
      ctx.moveTo(bx - ux, by - uy);
      ctx.quadraticCurveTo(bow[0] - ux * 0.9, bow[1] - uy * 0.9, tip[0], tip[1]);
      ctx.quadraticCurveTo(bow[0] + ux * 0.9, bow[1] + uy * 0.9, bx + ux, by + uy);
      ctx.closePath();
    }
    ctx.fill();
  }
  ctx.strokeStyle = ice.bright;
  ctx.lineCap = 'round';
  const barbs = length * 0.235 * wide > 22;
  ctx.lineWidth = Math.max(0.8, Math.min(1.6, length * 0.006));
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    for (const side of [1, -1] as const) {
      const { bx, by, long, angle, tip, bow } = blade(i, side);
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bow[0], bow[1], tip[0], tip[1]);
      if (!barbs) continue;
      for (const [k, lean] of [[0.4, 0.75], [0.62, -0.75], [0.78, 0.7]] as const) {
        const [qx, qy] = [mix(mix(bx, bow[0], k), mix(bow[0], tip[0], k), k), mix(mix(by, bow[1], k), mix(bow[1], tip[1], k), k)];
        ctx.moveTo(qx, qy);
        ctx.lineTo(qx + Math.cos(angle + side * lean) * long * 0.17, qy + Math.sin(angle + side * lean) * long * 0.17);
      }
    }
  }
  ctx.stroke();
  ctx.lineWidth = Math.max(1.2, length * 0.014);
  ctx.beginPath();
  spine.forEach((point, i) => (i === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
  ctx.stroke();
}

/** Where the ice starts: weights for the top, right, bottom and left edge. */
const GROWTH: readonly (readonly [number, number, number, number])[] = [
  [0.35, 0.8, 1, 0.8],
  [0.3, 0.3, 1, 1],
  [0.3, 1, 1, 0.3],
  [1, 0.45, 0.6, 1],
  [0.9, 1, 0.5, 0.4],
  [0.75, 0.75, 0.85, 0.75],
];

function frostPane(ctx: Ctx, ice: Ice, w: number, h: number, growth: number, wide: number, rand: Rand) {
  const [kind, handed, lean] = rolls(rand, 3);
  const weights = pick(GROWTH, kind);
  const turn = handed < 0.5 ? 1 : -1;
  const small = Math.min(w, h);
  const [hazeRand, longRand, shortRand, dustRand] = [forkRand(rand), forkRand(rand), forkRand(rand), forkRand(rand)];
  const [cx, cy] = [w * (0.5 + (weights[3] - weights[1]) * 0.16), h * (0.5 + (weights[0] - weights[2]) * 0.16)];
  for (const [size, alpha] of [[1.08, 0.2], [0.86, 0.24]] as const) {
    const open = mix(0.6, 0.27, growth) * size;
    ctx.fillStyle = withAlpha(ice.body, alpha);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    traceClosedPath(ctx, blobPoints(hazeRand, { x: cx, y: cy, rx: w * open, ry: h * open, points: 13, irregularity: 0.22 }));
    ctx.fill('evenodd');
  }

  const edges = [
    { from: [0, 0], to: [w, 0], inward: Math.PI / 2, weight: weights[0] },
    { from: [w, 0], to: [w, h], inward: Math.PI, weight: weights[1] },
    { from: [w, h], to: [0, h], inward: -Math.PI / 2, weight: weights[2] },
    { from: [0, h], to: [0, 0], inward: 0, weight: weights[3] },
  ] as const;
  const plant = (random: Rand, count: number, shortest: number, longest: number, spread: number, curls: readonly [number, number]) => {
    const list: { at: Dot; heading: number; length: number; curl: number; wide: number; bent: number }[] = [];
    for (const { from, to, inward, weight } of edges) {
      for (let i = 0; i < count; i++) {
        const [where, long, tilt, curl, width, bent] = rolls(random, 6);
        const t = (i + mix(0.1, 0.9, where)) / count;
        const length = small * mix(shortest, longest, long) * weight * growth;
        const way = turn * (long < 0.82 ? 1 : -1);
        list.push({
          at: [mix(from[0], to[0], t), mix(from[1], to[1], t)],
          heading: inward - way * mix(0.15, spread, tilt),
          length,
          curl: way * mix(curls[0], curls[1], curl),
          wide: wide * mix(0.8, 1.2, width),
          bent: mix(0.12, 0.4, bent),
        });
      }
    }
    // Long feathers lie below short ones.
    for (const f of list.sort((p, q) => q.length - p.length)) {
      if (f.length > 9) drawFeather(ctx, ice, f.at[0], f.at[1], f.heading, f.length, f.curl, f.wide, f.bent);
    }
  };
  plant(longRand, 3, 0.62, 1.12, 0.45 + lean * 0.35, [1.7, 3.6]);
  plant(shortRand, 7, 0.16, 0.42, 0.7, [0.8, 2.6]);

  // Single crystals that have settled further in.
  ctx.fillStyle = ice.bright;
  ctx.beginPath();
  for (let i = 0; i < 26; i++) {
    const [px, py, r] = rolls(dustRand, 3);
    const radius = small * mix(0.003, 0.008, r * r);
    if (radius < 0.6) continue;
    ctx.moveTo(px * w + radius, py * h);
    ctx.arc(px * w, py * h, radius, 0, TAU);
  }
  ctx.fill();
}

// scheme-mode: semantic — the bluest foreground paints the evening, the lightest colour the ice, the warmest the lamps
export const frostFernPanes: PatternGenerator = {
  name: 'frost-fern-panes',
  displayName: 'Frost Fern Panes',
  description:
    'Ice flowers curl like feathers and ferns from the edges of old window panes in a wooden frame, with a round hole wiped clear and a snowy evening street behind. Winter, frost, window, cozy, Christmas.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frostGrowth = getParam(options, paramDefs, 'frostGrowth');
    const feather = getParam(options, paramDefs, 'feather');
    const paneSize = getParam(options, paramDefs, 'paneSize');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const place = forkPlaces(rand);
    const streetRand = forkRand(rand);
    const [phaseX, phaseY, holeX, holeY, postRoll] = rolls(rand, 5);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.3, 0.45, 0.6].map((t) => lerpColor(ink, pale, t));
    const blue = nearestHue(colors, 215);
    const warm = nearestHue(colors, 42);
    const wood = lerpColor(nearestHue(colors, 25), ink, 0.42);
    const sky = lerpColor(blue, ink, 0.72);
    const night: Night = {
      sky,
      horizon: lerpColor(lerpColor(blue, ink, 0.3), pale, 0.1),
      snow: lerpColor(pale, blue, 0.34),
      shade: lerpColor(blue, ink, 0.35),
      dark: lerpColor(blue, ink, 0.82),
      lamp: lerpColor(warm, pale, 0.3),
      walls: colors.map((color) => lerpColor(color, sky, 0.5)),
      fir: lerpColor(lerpColor(nearestHue(colors, 150), ink, 0.55), blue, 0.2),
    };
    // A strong yellow or pink as the lightest colour would not look like ice.
    const channels = hexToRgb(pale);
    const frost = Math.max(...channels) - Math.min(...channels) > 100 ? lighten(blue, 0.72) : pale;
    const ice: Ice = {
      bright: frost,
      body: lerpColor(frost, blue, 0.1),
      cool: lerpColor(frost, blue, 0.36),
      deep: lerpColor(blue, ink, 0.25),
    };

    drawStreet(ctx, night, width, height, (short * 0.72) / granularity ** 0.55, streetRand);

    // ── Panes ──
    const paneHeight = (short * 0.62 * paneSize) / granularity ** 0.55;
    const paneWidth = paneHeight * 0.86;
    const bar = Math.max(3, paneHeight * 0.05);
    const post = bar * 2.3;
    const originX = width / 2 + (phaseX < 0.5 ? 0 : 0.5) * paneWidth;
    const originY = height / 2 + mix(-0.42, 0.42, phaseY) * paneHeight;
    // Every second or third bar is the heavy post between two casements.
    const every = postRoll < 0.5 ? 2 : 3;
    const isPost = (i: number) => ((i % every) + every) % every === 0;
    const lineX = (i: number) => originX + i * paneWidth;
    const lineY = (i: number) => originY + i * paneHeight;
    const [firstX, lastX] = [Math.floor(-originX / paneWidth) - 1, Math.ceil((width - originX) / paneWidth) + 1];
    const [firstY, lastY] = [Math.floor(-originY / paneHeight) - 1, Math.ceil((height - originY) / paneHeight) + 1];
    // The pane with the clear hole lies near the middle.
    const heroCol = Math.floor((width * mix(0.3, 0.7, holeX) - originX) / paneWidth);
    const heroRow = Math.floor((height * 0.5 - originY) / paneHeight);

    for (let row = firstY; row < lastY; row++) {
      for (let col = firstX; col < lastX; col++) {
        const own = place(col, row);
        const [size, hx, hy, extra] = rolls(own, 4);
        const [x, y] = [lineX(col), lineY(row)];
        if (x > width || y > height || x + paneWidth < 0 || y + paneHeight < 0) continue;
        const hero = col === heroCol && row === heroRow;
        const far = Math.max(Math.abs(col - heroCol), Math.abs(row - heroRow));
        const wiped = hero || (extra < 0.1 && far > 1);
        const inset = bar * 0.35;
        const [w, h] = [Math.max(1, paneWidth - inset * 2), Math.max(1, paneHeight - inset * 2)];
        const hole = wiped ? { x: w * mix(0.42, 0.58, hx), y: h * mix(0.4, 0.54, hero ? holeY : hy), r: Math.min(w, h) * mix(0.25, 0.31, size) } : null;
        ctx.save();
        ctx.translate(x + inset, y + inset);
        ctx.beginPath();
        ctx.rect(0, 0, w, h);
        ctx.clip();
        ctx.save();
        if (hole) {
          ctx.beginPath();
          ctx.rect(0, 0, w, h);
          traceClosedPath(ctx, blobPoints(forkRand(own), { x: hole.x, y: hole.y, rx: hole.r, points: 16, irregularity: 0.07 }));
          ctx.clip('evenodd');
          ctx.fillStyle = withAlpha(ice.cool, 0.62);
          ctx.fillRect(0, 0, w, h);
        }
        frostPane(ctx, ice, w, h, hole ? Math.max(frostGrowth, 0.85) : frostGrowth, feather, forkRand(own));
        ctx.restore();
        if (hole) {
          // Meltwater runs down from the rim of the hole.
          const drops = forkRand(own);
          ctx.lineCap = 'round';
          for (let i = 0; i < 4; i++) {
            const [at, long, thick] = rolls(drops, 3);
            const angle = mix(0.2, 0.8, (i + at) / 4) * Math.PI;
            const [dx, dy] = [hole.x + Math.cos(angle) * hole.r * 0.98, hole.y + Math.sin(angle) * hole.r * 0.97];
            const run = hole.r * mix(0.12, 0.5, long);
            ctx.strokeStyle = withAlpha(ice.deep, 0.6);
            ctx.lineWidth = Math.max(1, hole.r * mix(0.025, 0.045, thick));
            ctx.beginPath();
            ctx.moveTo(dx, dy);
            ctx.lineTo(dx, dy + run);
            ctx.stroke();
            disc(ctx, ice.bright, dx, dy + run, ctx.lineWidth * 0.7);
          }
          ctx.strokeStyle = withAlpha(ice.bright, 0.55);
          ctx.lineWidth = Math.max(1, hole.r * 0.03);
          ctx.beginPath();
          ctx.arc(hole.x, hole.y, hole.r * 0.8, Math.PI * 1.08, Math.PI * 1.42);
          ctx.stroke();
        }
        // The bars throw a thin shadow on the glass.
        ctx.fillStyle = withAlpha(night.dark, 0.35);
        ctx.fillRect(0, 0, w, bar * 0.5);
        ctx.fillRect(0, 0, bar * 0.5, h);
        ctx.restore();
      }
    }

    // ── Wood ──
    const light = lerpColor(wood, pale, 0.3);
    const dark = lerpColor(wood, ink, 0.55);
    const grainRand = forkRand(rand);
    const timber = (x: number, y: number, w: number, h: number, thick: number) => {
      const upright = h > w;
      ctx.fillStyle = wood;
      ctx.fillRect(x, y, w, h);
      const edge = Math.max(1, thick * 0.14);
      ctx.fillStyle = light;
      if (upright) ctx.fillRect(x, y, edge, h);
      else ctx.fillRect(x, y, w, edge);
      ctx.fillStyle = dark;
      if (upright) ctx.fillRect(x + w - edge, y, edge, h);
      else ctx.fillRect(x, y + h - edge, w, edge);
      const own = forkRand(grainRand);
      if (thick < 9) return;
      ctx.strokeStyle = withAlpha(dark, 0.55);
      ctx.lineWidth = Math.max(0.8, thick * 0.035);
      ctx.lineCap = 'round';
      ctx.beginPath();
      const long = upright ? h : w;
      for (let at = 0; at < long; at += thick * 2.2) {
        const [offset, length, bend, across] = rolls(own, 4);
        const from = at + offset * thick * 2;
        const to = from + thick * mix(1.4, 4, length);
        const lane = thick * mix(0.26, 0.74, across);
        const bow = lane + (bend - 0.5) * thick * 0.24;
        if (upright) {
          ctx.moveTo(x + lane, y + from);
          ctx.quadraticCurveTo(x + bow, y + (from + to) / 2, x + lane, y + to);
        } else {
          ctx.moveTo(x + from, y + lane);
          ctx.quadraticCurveTo(x + (from + to) / 2, y + bow, x + to, y + lane);
        }
      }
      ctx.stroke();
    };
    for (let row = firstY; row <= lastY; row++) timber(0, lineY(row) - bar / 2, width, bar, bar);
    for (let col = firstX; col <= lastX; col++) {
      const thick = isPost(col) ? post : bar;
      timber(lineX(col) - thick / 2, 0, thick, height, thick);
      if (!isPost(col)) continue;
      ctx.fillStyle = withAlpha(dark, 0.9);
      ctx.fillRect(lineX(col) - Math.max(0.6, thick * 0.03), 0, Math.max(1.2, thick * 0.06), height);
      // A brass catch holds the two casements together.
      for (let row = firstY; row < lastY; row += 2) {
        const y = lineY(row) + paneHeight * 0.5;
        ctx.fillStyle = lerpColor(warm, ink, 0.18);
        ctx.beginPath();
        ctx.roundRect(lineX(col) - thick * 0.27, y - thick * 0.5, thick * 0.54, thick, thick * 0.2);
        ctx.fill();
        ctx.fillStyle = lerpColor(warm, pale, 0.3);
        ctx.beginPath();
        ctx.roundRect(lineX(col) - thick * 0.12, y - thick * 0.14, thick * 0.95, thick * 0.26, thick * 0.13);
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
