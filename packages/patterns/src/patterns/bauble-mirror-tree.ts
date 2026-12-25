import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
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
  withoutColor,
  type Rand,
  type TossItem,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ballSize', label: 'Ball Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament (plain to rich)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'twigs', label: 'Twigs (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Space = readonly [number, number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

interface Paint {
  ink: string;
  pale: string;
  white: string;
  gold: string;
  leaf: string;
  colors: string[];
  /** Ball colours: they stand out from the twigs. */
  glass: string[];
  wood: string;
  red: string;
  skin: string;
  shadow: string;
  /** Pixels in one unit. */
  px: number;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function trace(ctx: Ctx, points: readonly Dot[], close = false) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points, true);
  ctx.fill();
}

/** A smooth closed shape through the points. */
function soft(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

const starPoints = (r: number, tips: number, inner: number): Dot[] =>
  Array.from({ length: tips * 2 }, (_, i): Dot => {
    const a = -Math.PI / 2 + (i / (tips * 2)) * TAU;
    const d = i % 2 ? r * inner : r;
    return [Math.cos(a) * d, Math.sin(a) * d];
  });

// ── The room in the mirror ──────────────────────────────────────────────────

/** Where a mirror ball shows what lies in a direction. The viewer stands far away on +z, y points down. */
function mirror([x, y, z]: Space): Dot {
  const far = Math.hypot(x, y, z);
  const s = Math.sqrt(Math.max(1e-6, 2 * far * (far + z)));
  return [x / s, y / s];
}

/** A flat face of the room. Its straight edges come back bent. */
function reflected(corners: readonly Space[], steps: number): Dot[] {
  return corners.flatMap((from, i) => {
    const to = corners[(i + 1) % corners.length];
    return Array.from({ length: steps }, (_, k) => mirror([0, 1, 2].map((axis) => lerp(from[axis], to[axis], k / steps)) as unknown as Space));
  });
}

type Tone = (light: number) => string;

/** A glass colour from the deep dark over the colour itself to a glaring white. */
function glassTone(tint: string, paint: Paint): Tone {
  const dark = lerpColor(tint, paint.ink, 0.78);
  const bright = lerpColor(tint, paint.white, 0.93);
  return (light) => (light < 0.5 ? lerpColor(dark, tint, light * 2) : lerpColor(tint, bright, light * 2 - 1));
}

interface Room {
  arched: boolean;
  pendant: boolean;
  piano: boolean;
  /** -1 mirrors the whole room. */
  side: 1 | -1;
}

const WALL = 2.1;
const FLOOR = 1.55;
const CEILING = -2.2;

function windowPanes(room: Room, sx: number, sy: number): Space[][] {
  const [x0, x1, y0, y1] = [-2.35, -0.35, -1.75, 0.55];
  const panes: Space[][] = [];
  const [cols, rows, bar] = [2, 3, 0.09];
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const [a, b] = [lerp(x0, x1, i / cols) + bar, lerp(x0, x1, (i + 1) / cols) - bar];
      const [c, d] = [lerp(y0, y1, j / rows) + bar, lerp(y0, y1, (j + 1) / rows) - bar];
      const cut = room.arched && j === 0 ? 0.42 : 0;
      const corners: Dot[] = i === 0 ? [[a, c + cut], [a + cut * 0.9, c], [b, c], [b, d], [a, d]] : [[a, c], [b - cut * 0.9, c], [b, c + cut], [b, d], [a, d]];
      panes.push(corners.map(([x, y]): Space => [(x + sx) * room.side, y + sy, WALL]));
    }
  }
  return panes;
}

function paintRoom(ctx: Ctx, tone: Tone, room: Room, [sx, sy]: Dot, px: number) {
  const steps = px > 60 ? 7 : 4;
  const at = (x: number, y: number, z: number): Space => [(x + sx) * room.side, y + sy, z];
  const face = (light: number, corners: Space[], n = steps) => poly(ctx, tone(light), reflected(corners, n));
  const flat = (light: number, z: number, points: readonly Dot[], n = 2) => face(light, points.map(([x, y]) => at(x, y, z)), n);

  disc(ctx, 0, 0, 1, 1, tone(0.5));
  face(0.66, [at(-3, CEILING, WALL), at(3, CEILING, WALL), at(3, CEILING, -2), at(-3, CEILING, -2)]);
  face(0.4, [at(-3, CEILING, WALL), at(-3, FLOOR, WALL), at(-3, FLOOR, -2), at(-3, CEILING, -2)]);
  face(0.34, [at(3, CEILING, WALL), at(3, FLOOR, WALL), at(3, FLOOR, -2), at(3, CEILING, -2)]);
  face(0.27, [at(-3, FLOOR, WALL), at(3, FLOOR, WALL), at(3, FLOOR, -2), at(-3, FLOOR, -2)]);
  if (px > 40) {
    face(0.6, [at(-3, FLOOR, WALL), at(3, FLOOR, WALL), at(3, FLOOR - 0.13, WALL), at(-3, FLOOR - 0.13, WALL)]);
    // Rug
    for (const [size, light] of [[1, 0.6], [0.8, 0.36], [0.62, 0.7]]) {
      poly(ctx, tone(light), Array.from({ length: 26 }, (_, i) => {
        const a = (i / 26) * TAU;
        return mirror(at(-0.2 + Math.cos(a) * 1.35 * size, FLOOR, 1.05 + Math.sin(a) * 0.62 * size));
      }));
    }
    // Curtains and a door
    flat(0.2, WALL, [[-2.75, -1.95], [-2.2, -1.95], [-2.42, 0.75], [-2.8, 0.75]], 4);
    flat(0.2, WALL, [[-0.5, -1.95], [0.05, -1.95], [0.1, 0.75], [-0.28, 0.75]], 4);
    flat(0.17, WALL, [[1.75, -1.2], [2.75, -1.2], [2.75, FLOOR], [1.75, FLOOR]], 4);
    flat(0.44, WALL, [[1.9, -1.02], [2.6, -1.02], [2.6, 0], [1.9, 0]], 3);
  }
  for (const pane of windowPanes(room, sx, sy)) poly(ctx, tone(1), reflected(pane, steps));

  // ── Lamp with its light
  const [lx, ly] = room.pendant ? [0.95, -1.15] : [1.1, -0.42];
  const [cx, cy] = mirror(at(lx, ly, 1.3));
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 0.42);
  glow.addColorStop(0, withAlpha(tone(0.96), 0.85));
  glow.addColorStop(1, withAlpha(tone(0.96), 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-1, -1, 2, 2);
  flat(0.12, 1.3, room.pendant ? [[0.93, CEILING], [0.97, CEILING], [0.97, -1.3], [0.93, -1.3]] : [[1.07, -0.2], [1.13, -0.2], [1.13, FLOOR], [1.07, FLOOR]], 5);
  flat(0.98, 1.3, room.pendant ? [[0.8, -1.4], [1.1, -1.4], [1.42, -0.95], [0.48, -0.95]] : [[0.88, -0.75], [1.32, -0.75], [1.52, -0.15], [0.68, -0.15]], 3);

  if (px > 40) {
    if (room.piano) {
      flat(0.1, 1.5, [[0.35, 0.45], [1.75, 0.45], [1.75, FLOOR], [0.35, FLOOR]], 4);
      flat(0.9, 1.5, [[0.45, 0.82], [1.65, 0.82], [1.65, 0.95], [0.45, 0.95]], 4);
    } else {
      flat(0.12, 1.4, [[0.45, 0.95], [0.6, 0.35], [1.3, 0.3], [1.45, 0.95], [1.5, 1.4], [0.4, 1.4]], 3);
      flat(0.32, 1.35, [[0.66, 0.95], [1.26, 0.95], [1.26, 1.2], [0.66, 1.2]], 3);
    }
    // A cat that looks at the tree
    flat(0.04, 1, [[-0.95, FLOOR], [-0.98, 1.2], [-0.82, 0.95], [-0.86, 0.62], [-0.74, 0.72], [-0.6, 0.72], [-0.48, 0.62], [-0.52, 0.95], [-0.36, 1.2], [-0.32, FLOOR]], 2);
  }
}

interface Near {
  angle: number;
  /** Half the angle that the other ball takes up in the view of this one. */
  half: number;
  tint: string;
}

/** The tree behind the ball shows around the rim, with the balls beside it. */
function paintSurroundings(ctx: Ctx, tone: Tone, near: readonly Near[], paint: Paint, px: number, rand: Rand) {
  const count = px > 60 ? 46 : 22;
  const spikes = rolls(rand, count);
  ctx.fillStyle = lerpColor(tone(0.14), lerpColor(paint.leaf, paint.ink, 0.5), 0.45);
  ctx.beginPath();
  ctx.arc(0, 0, 1.03, 0, TAU);
  spikes.forEach((spike, i) => {
    const [a, b] = [(i / count) * TAU, ((i + 0.5) / count) * TAU];
    const [near1, far] = [0.8 - spike * 0.16, 0.88];
    if (i === 0) ctx.moveTo(Math.cos(a) * far, Math.sin(a) * far);
    else ctx.lineTo(Math.cos(a) * far, Math.sin(a) * far);
    ctx.lineTo(Math.cos(b) * near1, Math.sin(b) * near1);
  });
  ctx.closePath();
  ctx.fill('evenodd');
  for (const { angle, half, tint } of near) {
    const other = glassTone(tint, paint);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const ring = (size: number, dx = 0, dz = 0): Dot[] => Array.from({ length: 18 }, (_, i) => {
      const a = (i / 18) * TAU;
      const [t, z] = [Math.sin(half) * (Math.cos(a) * size + dx), Math.sin(half) * (Math.sin(a) * size + dz)];
      return mirror([Math.cos(half) * cos - t * sin, Math.cos(half) * sin + t * cos, z]);
    });
    poly(ctx, other(0.1), ring(1.08));
    poly(ctx, other(0.42), ring(0.98));
    poly(ctx, other(0.62), ring(0.62, -0.12, 0.12));
    poly(ctx, other(1), ring(0.24, -0.25, 0.3));
  }
}

// ── What is painted on the glass ────────────────────────────────────────────

const TILT = 0.2;

/** A place on the ball seen from the front: latitude counts downwards, both in radians. */
function onBall(lat: number, lon: number): Dot {
  const [y, z] = [Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
  return [Math.cos(lat) * Math.sin(lon), y * Math.cos(TILT) + z * Math.sin(TILT)];
}

function belt(top: number, low: number, wave = 0, waves = 9): Dot[] {
  const steps = 40;
  const edge = (lat: number) => Array.from({ length: steps + 1 }, (_, i): Dot => {
    const lon = lerp(-1.75, 1.75, i / steps);
    return onBall(lat + wave * Math.sin(lon * waves), lon);
  });
  return [...edge(top), ...edge(low).reverse()];
}

/** A small flat drawing that bends around the ball. */
const wrapped = (lat: number, lon: number, size: number, points: readonly Dot[]) =>
  points.map(([x, y]) => onBall(lat + y * size, lon + (x * size) / Math.cos(lat)));

interface Coat {
  tone: Tone;
  tint: string;
  /** Second colour and a colour for fine lines, both stand out from the glass. */
  second: string;
  trim: string;
  px: number;
}

type Decor = (ctx: Ctx, coat: Coat, paint: Paint, rand: Rand) => void;

const hair = (coat: Coat, width: number) => Math.max(width, 0.9 / coat.px);

const striped: Decor = (ctx, c, paint, rand) => {
  const [style, turn] = rolls(rand, 2);
  const second = glassTone(c.second, paint);
  poly(ctx, second(0.42), belt(-0.3, 0.3));
  poly(ctx, second(0.62), belt(-0.3, -0.02));
  for (const [a, b] of [[-0.62, -0.5], [0.5, 0.62], [-0.38, -0.33], [0.33, 0.38], [0.8, 0.86], [-0.86, -0.8]]) poly(ctx, c.trim, belt(a, b));
  const mark = contrastingColor(c.second, [c.trim, paint.pale, paint.ink], 1.8);
  if (style < 0.34) {
    line(ctx, mark, hair(c, 0.055), Array.from({ length: 61 }, (_, i): Dot => {
      const t = i / 60;
      const saw = Math.abs((((t * 12 + turn) % 1) + 1) % 1 - 0.5) * 2;
      return onBall(lerp(-0.2, 0.2, saw), lerp(-1.6, 1.6, t));
    }));
  } else {
    for (let i = -3; i <= 3; i++) poly(ctx, mark, wrapped(0, (i + turn - 0.5) * 0.46, 0.19, style < 0.67 ? starPoints(1, 6, 0.45) : starPoints(0.8, 4, 0.62)));
  }
};

/** Pressed inwards like a small reflector. Its light falls on the lower side. */
const dented: Decor = (ctx, c, paint, rand) => {
  const [turn, count] = rolls(rand, 2);
  const second = glassTone(c.second, paint);
  const tips = 8 + Math.floor(count * 3) * 2;
  const [x, y] = [0.02, 0.08];
  const at = (a: number, d: number): Dot => [x + Math.cos(a) * d, y + Math.sin(a) * d];
  disc(ctx, x, y, 0.76, 0.76, c.tone(0.8));
  disc(ctx, x + 0.012, y + 0.014, 0.72, 0.72, c.tone(0.16));
  for (const [ring, [outer, inner, tone, base]] of ([[0.7, 0.4, second, 0.22], [0.46, 0.2, c.tone, 0.3], [0.24, 0, second, 0.5]] as const).entries()) {
    for (let i = 0; i < tips; i++) {
      const [a, m, b] = [0, 0.5, 1].map((k) => ((i + k + turn + ring * 0.5) / tips) * TAU);
      const light = base + 0.3 * (0.5 + 0.5 * Math.sin(m + 0.5));
      poly(ctx, tone(light + 0.26), [at(a, outer * 0.86), at(m, outer), at(m, inner)]);
      poly(ctx, tone(light - 0.12), [at(b, outer * 0.86), at(m, outer), at(m, inner)]);
      poly(ctx, tone(light + 0.02), [at(a, outer * 0.86), at(m, inner), at((i - 0.5 + turn + ring * 0.5) / tips * TAU, inner)]);
    }
  }
  disc(ctx, x, y, 0.07, 0.07, c.trim);
};

const ribbed: Decor = (ctx, c, _paint, rand) => {
  const turn = rand();
  const count = 13;
  const seam = (lon: number): Dot[] => Array.from({ length: 17 }, (_, i) => onBall(lerp(-1.5, 1.5, i / 16), Math.max(-1.7, Math.min(1.7, lon))));
  for (let i = -5; i <= 5; i++) {
    const [a, m, n, b] = [0, 0.34, 0.6, 1].map((k) => ((i + k + turn - 0.5) / count) * TAU);
    if (b < -1.65 || a > 1.65) continue;
    poly(ctx, withAlpha(c.tone(0.95), 0.34), [...seam(a + 0.03), ...seam(m).reverse()]);
    poly(ctx, withAlpha(c.tone(0), 0.36), [...seam(n), ...seam(b).reverse()]);
    line(ctx, c.tone(0.04), hair(c, 0.03), seam(b));
  }
};

const sugared: Decor = (ctx, c, paint, rand) => {
  disc(ctx, 0, 0, 1, 1, withAlpha(c.tone(0.4), 0.5));
  const grain = lerpColor(paint.white, c.tint, 0.06);
  const count = Math.round(Math.min(330, c.px * 4));
  ctx.fillStyle = grain;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const [a, b, s] = rolls(rand, 3);
    const lat = -1.45 + a ** 1.55 * 2.7;
    const [x, y] = onBall(lat, (b - 0.5) * 3.1);
    const r = hair(c, 0.011 + s * s * 0.026);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
  const drips = 15;
  const deep = rolls(rand, drips);
  soft(ctx, grain, [
    ...deep.map((d, i) => onBall(-0.92 + (i % 2 ? 0.1 + d * 0.42 : d * 0.1), lerp(-1.5, 1.5, i / (drips - 1)))),
    [0.72, -0.9], [0, -1.2], [-0.72, -0.9],
  ]);
};

const starry: Decor = (ctx, c, _paint, rand) => {
  const [kind, turn] = rolls(rand, 2);
  for (let j = -2; j <= 2; j++) {
    const lat = j * 0.46;
    for (let i = -3; i <= 3; i++) {
      const lon = ((i + (j % 2 ? 0.5 : 0) + turn - 0.5) * 0.66) / Math.max(0.55, Math.cos(lat));
      if (Math.abs(lon) > 1.5) continue;
      if (kind < 0.5) poly(ctx, c.trim, wrapped(lat, lon, 0.17, starPoints(1, 5, 0.42)));
      else {
        for (let k = 0; k < 3; k++) {
          const [cos, sin] = [Math.cos((k / 3) * Math.PI), Math.sin((k / 3) * Math.PI)];
          line(ctx, c.trim, hair(c, 0.034), wrapped(lat, lon, 0.18, [[-cos, -sin], [cos, sin]]));
          for (const s of [-1, 1]) {
            const barb = (side: number): Dot => [s * (cos * 0.9 - side * sin * 0.36), s * (sin * 0.9 + side * cos * 0.36)];
            line(ctx, c.trim, hair(c, 0.026), wrapped(lat, lon, 0.18, [barb(1), [s * cos * 0.52, s * sin * 0.52], barb(-1)]));
          }
        }
      }
    }
  }
};

const swirled: Decor = (ctx, c, paint, rand) => {
  const [turn, way] = rolls(rand, 2);
  const second = glassTone(c.second, paint);
  const lean = way < 0.5 ? 1.25 : -1.25;
  const edge = (from: number): Dot[] => Array.from({ length: 25 }, (_, i) => {
    const lat = lerp(-1.5, 1.5, i / 24);
    return onBall(lat, Math.max(-1.75, Math.min(1.75, from + lat * lean)));
  });
  for (let i = -5; i <= 5; i++) {
    const from = (i + turn) * 0.9;
    poly(ctx, second(0.45), [...edge(from), ...edge(from + 0.42).reverse()]);
    poly(ctx, second(0.7), [...edge(from + 0.05), ...edge(from + 0.17).reverse()]);
    line(ctx, c.trim, hair(c, 0.03), edge(from + 0.5));
  }
};

const mirrored: Decor = (ctx, c, _paint, rand) => {
  disc(ctx, 0, 0, 1, 1, c.tone(0.08));
  const rows = c.px > 45 ? 12 : 8;
  for (let j = 0; j < rows; j++) {
    const [a, b] = [lerp(-1.5, 1.5, j / rows), lerp(-1.5, 1.5, (j + 0.88) / rows)];
    const wide = 0.27 / Math.max(0.2, Math.cos((a + b) / 2)) * (12 / rows);
    const shift = rand();
    for (let i = -7; i <= 7; i++) {
      const roll = rand();
      const lon = (i + shift - 0.5) * wide;
      if (Math.abs(lon) > 1.62) continue;
      const [x, y] = onBall((a + b) / 2, lon);
      const near = Math.max(0, 1 - Math.hypot(x + 0.3, y + 0.32) * 1.35);
      poly(ctx, c.tone(Math.min(1, 0.16 + roll * 0.52 + near * 0.75)), [onBall(a, lon), onBall(a, lon + wide * 0.87), onBall(b, lon + wide * 0.87), onBall(b, lon)]);
    }
  }
};

const netted: Decor = (ctx, c, paint, rand) => {
  const turn = rand();
  const second = glassTone(c.second, paint);
  for (let i = -6; i <= 6; i++) {
    for (const way of [-1, 1]) {
      line(ctx, c.trim, hair(c, 0.028), Array.from({ length: 21 }, (_, k) => {
        const lat = lerp(-1.4, 1.4, k / 20);
        return onBall(lat, Math.max(-1.7, Math.min(1.7, (i + turn) * 0.52 + way * lat * 1.3)));
      }));
    }
  }
  for (let j = -5; j <= 5; j++) {
    const lat = (j * 0.26) / 1.3;
    for (let i = -6; i <= 6; i++) {
      const lon = (i + turn + (j % 2 ? 0.5 : 0)) * 0.52;
      if (Math.abs(lon) > 1.45) continue;
      const [x, y] = onBall(lat, lon);
      const r = 0.045 * Math.cos(lon * 0.8);
      disc(ctx, x, y, r, 0.045, second(0.3));
      disc(ctx, x - r * 0.25, y - 0.012, r * 0.5, 0.022, second(0.95));
    }
  }
};

/** Clear glass with a tiny winter day inside. */
const filled: Decor = (ctx, c, paint, rand) => {
  const [a, b] = rolls(rand, 2);
  const sky = ctx.createLinearGradient(0, -1, 0, 0.6);
  sky.addColorStop(0, c.tone(0.3));
  sky.addColorStop(1, c.tone(0.72));
  ctx.fillStyle = sky;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, TAU);
  ctx.fill();
  const snow = lerpColor(paint.white, c.tint, 0.08);
  soft(ctx, lerpColor(snow, c.tint, 0.3), [[-1.1, 0.3], [-0.4, 0.12], [0.3, 0.34], [1.1, 0.16], [1, 1.1], [-1, 1.1]]);
  const green = contrastingColor(c.tone(0.6), [lerpColor(paint.leaf, paint.ink, 0.25), paint.ink, paint.pale], 1.8);
  const flip = a < 0.5 ? 1 : -1;
  for (const [x, y, s] of [[-0.62, 0.34, 0.5], [-0.28, 0.46, 0.72], [0.74, 0.32, 0.42]]) {
    for (const [k, w] of [[0, 0.26], [0.3, 0.2], [0.58, 0.13]]) {
      poly(ctx, green, [[(x - w * s) * flip, y - k * s], [(x + w * s) * flip, y - k * s], [x * flip, y - (k + 0.46) * s]]);
      poly(ctx, snow, [[(x - w * s * 0.45) * flip, y - (k + 0.26) * s], [(x + w * s * 0.45) * flip, y - (k + 0.26) * s], [x * flip, y - (k + 0.46) * s]]);
    }
  }
  const wall = contrastingColor(c.tone(0.65), [paint.red, paint.wood, paint.ink], 1.5);
  const hx = 0.26 * flip;
  poly(ctx, wall, [[hx - 0.2, 0.1], [hx + 0.2, 0.1], [hx + 0.2, 0.46], [hx - 0.2, 0.46]]);
  poly(ctx, snow, [[hx - 0.3, 0.14], [hx, -0.2], [hx + 0.3, 0.14]]);
  poly(ctx, contrastingColor(wall, [paint.gold, paint.pale], 1.4), [[hx - 0.08, 0.2], [hx + 0.08, 0.2], [hx + 0.08, 0.36], [hx - 0.08, 0.36]]);
  soft(ctx, snow, [[-1.1, 0.5], [-0.3, 0.42], [0.4, 0.5], [1.1, 0.4], [1, 1.1], [-1, 1.1]]);
  ctx.fillStyle = snow;
  ctx.beginPath();
  for (let i = 0; i < 26; i++) {
    const [x, y] = [Math.sin(i * 2.4 + b * 6) * 0.86 * Math.sqrt(((i * 7) % 26) / 26), -0.78 + (((i * 11) % 26) / 26) * 1.1];
    ctx.moveTo(x + 0.026, y);
    ctx.arc(x, y, 0.026, 0, TAU);
  }
  ctx.fill();
};

/** A painted belt of hills with firs, houses and a moon. */
const village: Decor = (ctx, c, paint, rand) => {
  const turn = (rand() - 0.5) * 0.9;
  const dusk = lerpColor(c.second, paint.ink, 0.35);
  const snow = lerpColor(paint.white, c.second, 0.1);
  poly(ctx, c.trim, belt(-0.58, 0.72));
  poly(ctx, dusk, belt(-0.52, 0.66));
  const hills = Array.from({ length: 41 }, (_, i): Dot => {
    const lon = lerp(-1.75, 1.75, i / 40);
    return onBall(0.3 + 0.1 * Math.sin((lon + turn) * 3.1), lon);
  });
  poly(ctx, snow, [...hills, ...Array.from({ length: 21 }, (_, i) => onBall(0.66, lerp(1.75, -1.75, i / 20)))]);
  const bright = contrastingColor(dusk, [paint.gold, paint.pale], 1.8);
  poly(ctx, bright, wrapped(-0.24, turn * 0.6 + 0.12, 0.17, Array.from({ length: 14 }, (_, i): Dot => [Math.cos((i / 14) * TAU), Math.sin((i / 14) * TAU)])));
  for (let i = -4; i <= 4; i++) {
    const lon = i * 0.36 + turn;
    const lat = 0.33 + 0.1 * Math.sin((lon + turn) * 3.1);
    if (Math.abs(lon) > 1.45) continue;
    poly(ctx, bright, wrapped(-0.36 + ((i * i) % 3) * 0.1, lon + 0.16, 0.04, starPoints(1, 4, 0.4)));
    if (i % 3 === 0) {
      poly(ctx, contrastingColor(dusk, [paint.red, c.tint, paint.pale], 1.5), wrapped(lat, lon, 0.13, [[-0.8, 0.5], [-0.8, -0.6], [0.8, -0.6], [0.8, 0.5]]));
      poly(ctx, snow, wrapped(lat, lon, 0.13, [[-1.15, -0.5], [0, -1.6], [1.15, -0.5]]));
      poly(ctx, bright, wrapped(lat, lon, 0.13, [[-0.3, 0.1], [-0.3, -0.4], [0.3, -0.4], [0.3, 0.1]]));
    } else {
      const green = contrastingColor(dusk, [lerpColor(paint.leaf, paint.pale, 0.2), paint.pale], 1.6);
      poly(ctx, green, wrapped(lat, lon, 0.15, [[-0.75, 0.6], [0, -1.7], [0.75, 0.6]]));
      poly(ctx, snow, wrapped(lat, lon, 0.15, [[-0.34, -0.66], [0, -1.7], [0.34, -0.66]]));
    }
  }
};

const dipped: Decor = (ctx, c, paint, rand) => {
  const turn = rand() * TAU;
  const second = glassTone(c.second, paint);
  const rim = (lift: number) => Array.from({ length: 41 }, (_, i): Dot => {
    const lon = lerp(-1.75, 1.75, i / 40);
    return onBall(0.06 + lift + 0.13 * Math.sin(lon * 4 + turn), lon);
  });
  poly(ctx, c.trim, [...rim(-0.07), [1.3, 1.3], [-1.3, 1.3]]);
  poly(ctx, second(0.4), [...rim(0), [1.3, 1.3], [-1.3, 1.3]]);
  ctx.fillStyle = second(0.86);
  ctx.beginPath();
  for (let i = 0; i < Math.min(130, c.px * 1.6); i++) {
    const [a, b, s] = rolls(rand, 3);
    const [x, y] = onBall(0.32 + a * a * 1.1, (b - 0.5) * 3);
    const r = hair(c, 0.01 + s * 0.016);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
};

const DECORS: readonly Decor[] = [striped, dented, swirled, sugared, village, ribbed, starry, mirrored, netted, filled, dipped];
/** These cover the mirror picture, so the window comes back on top as a faint glare. */
const COVERING: readonly Decor[] = [dented, sugared, mirrored, filled, village];

// ── A ball with its cap ─────────────────────────────────────────────────────

interface Ball {
  tint: string;
  second: string;
  decor: Decor | undefined;
  near: Near[];
  view: Dot;
  /** 0 is round, 1 is a drop that ends in a point. */
  drop: number;
}

function drawCap(ctx: Ctx, paint: Paint, px: number) {
  const metal = glassTone(paint.gold, paint);
  const width = Math.max(0.03, 1 / px);
  ctx.strokeStyle = metal(0.3);
  ctx.lineWidth = width * 1.2;
  ctx.beginPath();
  ctx.arc(0, -1.2, 0.085, 0, TAU);
  ctx.stroke();
  poly(ctx, metal(0.4), [[-0.15, -1.14], [0.15, -1.14], [0.18, -0.95], [-0.18, -0.95]]);
  if (px < 26) return;
  poly(ctx, metal(0.85), [[-0.1, -1.14], [-0.02, -1.14], [-0.03, -0.95], [-0.12, -0.95]]);
  poly(ctx, metal(0.16), [[0.08, -1.14], [0.15, -1.14], [0.18, -0.95], [0.1, -0.95]]);
  for (let i = 0; i < 6; i++) disc(ctx, -0.15 + i * 0.06, -0.945, 0.031, 0.035, metal(i === 1 ? 0.8 : i > 3 ? 0.2 : 0.45));
}

/** The ball has the radius 1 and hangs from (0, -1.28). */
function drawBall(ctx: Ctx, ball: Ball, room: Room, paint: Paint, px: number, rand: Rand) {
  const tone = glassTone(ball.tint, paint);
  const outline = () => {
    ctx.beginPath();
    if (ball.drop === 0) {
      ctx.arc(0, 0, 1, 0, TAU);
      return;
    }
    ctx.arc(0, -0.18, 0.82, Math.PI * 0.93, Math.PI * 0.07);
    ctx.bezierCurveTo(0.66, 0.42, 0.16, 0.62, 0, 1.18);
    ctx.bezierCurveTo(-0.16, 0.62, -0.66, 0.42, -0.8, 0);
    ctx.closePath();
  };
  ctx.save();
  if (ball.drop > 0) ctx.translate(0, 0.1);
  outline();
  ctx.save();
  ctx.clip();
  if (ball.drop > 0) {
    ctx.translate(0, -0.05);
    ctx.scale(0.84, 1.05);
  }
  if (px < 13) {
    disc(ctx, 0, 0, 1.3, 1.3, tone(0.3));
    disc(ctx, -0.1, -0.1, 0.85, 0.85, tone(0.5));
    disc(ctx, -0.32, -0.34, 0.3, 0.3, tone(0.95));
  } else {
    paintRoom(ctx, tone, room, ball.view, px);
    paintSurroundings(ctx, tone, ball.near, paint, px, rand);
    if (ball.drop > 0) disc(ctx, 0, 1.1, 0.7, 0.45, tone(0.34));
    if (ball.decor) {
      const trim = contrastingColor(ball.tint, [paint.gold, paint.pale, paint.ink], 1.7);
      ball.decor(ctx, { tone, tint: ball.tint, second: ball.second, trim, px }, paint, rand);
      if (!COVERING.includes(ball.decor)) {
        for (const pane of windowPanes(room, ...ball.view)) poly(ctx, withAlpha(tone(1), 0.62), reflected(pane, 4));
      } else if (ball.decor !== mirrored) {
        for (const pane of windowPanes(room, ...ball.view)) poly(ctx, withAlpha(tone(1), 0.4), reflected(pane, 4).map(([x, y]) => [x * 0.9 - 0.16, y * 0.9 - 0.14]));
      }
    }
    // Round shading, and light that comes through from behind along the lower rim
    const shade = ctx.createRadialGradient(-0.28, -0.34, 0.35, -0.05, -0.05, 1.12);
    shade.addColorStop(0, withAlpha(tone(0), 0));
    shade.addColorStop(0.6, withAlpha(tone(0), 0.1));
    shade.addColorStop(1, withAlpha(tone(0), 0.72));
    ctx.fillStyle = shade;
    ctx.fillRect(-1.2, -1.2, 2.4, 2.4);
    ctx.lineCap = 'round';
    for (const [r, width, from, to, alpha] of [[0.93, 0.05, 0.15, 1.75, 0.5], [0.95, 0.03, 3.5, 4.4, 0.6]]) {
      ctx.strokeStyle = withAlpha(tone(0.86), alpha);
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(0, 0, r, from, to);
      ctx.stroke();
    }
  }
  ctx.restore();
  outline();
  ctx.strokeStyle = tone(0.03);
  ctx.lineWidth = Math.max(0.022, 1 / px);
  ctx.stroke();
  ctx.restore();
  drawCap(ctx, paint, px);
}

// ── Other things on the tree: they fit in a circle of radius 1 ──────────────

type Thing = (ctx: Ctx, paint: Paint, color: string, other: string) => void;

const bow: Thing = (ctx, paint, color) => {
  const [dark, light] = [lerpColor(color, paint.ink, 0.42), lerpColor(color, paint.white, 0.35)];
  for (const s of [-1, 1]) {
    poly(ctx, lerpColor(color, paint.ink, 0.14), [[s * 0.02, -0.22], [s * 0.2, -0.24], [s * 0.66, 0.78], [s * 0.42, 0.72], [s * 0.3, 0.94]]);
    poly(ctx, dark, [[s * 0.03, -0.1], [s * 0.1, -0.12], [s * 0.36, 0.78], [s * 0.3, 0.94]]);
    soft(ctx, dark, [[s * 0.04, -0.34], [s * 0.4, -0.62], [s * 0.8, -0.72], [s * 0.94, -0.4], [s * 0.82, -0.06], [s * 0.42, -0.12]]);
    soft(ctx, color, [[s * 0.02, -0.4], [s * 0.34, -0.76], [s * 0.78, -0.86], [s * 0.88, -0.6], [s * 0.7, -0.4], [s * 0.4, -0.28]]);
    soft(ctx, light, [[s * 0.28, -0.6], [s * 0.6, -0.78], [s * 0.76, -0.74], [s * 0.6, -0.62], [s * 0.36, -0.52]]);
    soft(ctx, color, [[s * 0.04, -0.28], [s * 0.4, -0.2], [s * 0.82, -0.2], [s * 0.72, -0.02], [s * 0.36, -0.04]]);
    line(ctx, dark, 0.03, [[s * 0.12, -0.36], [s * 0.4, -0.46]]);
  }
  soft(ctx, dark, [[-0.17, -0.44], [0.17, -0.44], [0.2, -0.28], [0.15, -0.1], [-0.15, -0.1], [-0.2, -0.28]]);
  soft(ctx, color, [[-0.15, -0.43], [0.13, -0.43], [0.15, -0.28], [0.1, -0.13], [-0.14, -0.13], [-0.17, -0.28]]);
  soft(ctx, light, [[-0.1, -0.38], [0, -0.38], [-0.02, -0.2], [-0.1, -0.2]]);
};

const bells: Thing = (ctx, paint, color) => {
  const metal = glassTone(paint.gold, paint);
  for (const [x, turn, s] of [[0.36, -0.34, 0.8], [-0.3, 0.3, 0.92]]) {
    ctx.save();
    ctx.translate(x * 0.3, -0.56);
    ctx.rotate(turn);
    ctx.scale(s, s);
    disc(ctx, 0.02, 1.22, 0.13, 0.13, metal(0.2));
    disc(ctx, -0.02, 1.19, 0.05, 0.05, metal(0.8));
    ctx.fillStyle = metal(0.42);
    ctx.beginPath();
    ctx.moveTo(-0.56, 1.06);
    ctx.bezierCurveTo(-0.34, 0.82, -0.44, 0.16, 0, 0.14);
    ctx.bezierCurveTo(0.44, 0.16, 0.34, 0.82, 0.56, 1.06);
    ctx.closePath();
    ctx.fill();
    soft(ctx, metal(0.18), [[0.12, 0.2], [0.3, 0.4], [0.34, 0.8], [0.52, 1.05], [0.3, 1.05], [0.2, 0.7]]);
    soft(ctx, metal(0.95), [[-0.2, 0.3], [-0.12, 0.28], [-0.2, 0.7], [-0.32, 0.92], [-0.34, 0.86], [-0.28, 0.6]]);
    ctx.fillStyle = metal(0.24);
    ctx.beginPath();
    ctx.ellipse(0, 1.06, 0.57, 0.1, 0, 0, TAU);
    ctx.fill();
    line(ctx, metal(0.8), 0.04, [[-0.56, 1.05], [-0.3, 1.13], [0, 1.155], [0.3, 1.13], [0.56, 1.05]]);
    line(ctx, metal(0.75), 0.035, [[-0.37, 0.76], [0, 0.82], [0.37, 0.76]]);
    ctx.restore();
  }
  ctx.save();
  ctx.translate(0, -0.42);
  ctx.scale(0.72, 0.62);
  bow(ctx, paint, color, color);
  ctx.restore();
};

const horse: Thing = (ctx, paint, color, other) => {
  const { wood, ink } = paint;
  const dark = lerpColor(wood, ink, 0.3);
  ctx.strokeStyle = other;
  ctx.lineWidth = 0.13;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, -0.6, 1.36, Math.PI * 0.27, Math.PI * 0.73);
  ctx.stroke();
  for (const [a, b] of [[-0.42, -0.6], [0.34, 0.52]]) poly(ctx, dark, [[a + 0.02, 0.1], [a + 0.22, 0.1], [b + 0.18, 0.66], [b + 0.04, 0.66]]);
  soft(ctx, lerpColor(color, paint.white, 0.2), [[-0.52, -0.02], [-0.78, -0.1], [-0.86, 0.34], [-0.72, 0.24], [-0.62, 0.42], [-0.5, 0.16]]);
  soft(ctx, wood, [[-0.58, 0.12], [-0.5, -0.12], [-0.1, -0.06], [0.16, -0.18], [0.3, -0.62], [0.44, -0.78], [0.78, -0.52], [0.8, -0.38], [0.66, -0.34], [0.5, -0.42], [0.5, 0.06], [0.36, 0.28], [-0.1, 0.26], [-0.44, 0.3]]);
  poly(ctx, wood, [[0.36, -0.7], [0.4, -0.94], [0.52, -0.74]]);
  for (const [a, b] of [[-0.5, -0.5], [0.24, 0.42]]) poly(ctx, wood, [[a, 0.12], [a + 0.24, 0.12], [b + 0.18, 0.7], [b + 0.03, 0.7]]);
  soft(ctx, color, [[0.4, -0.86], [0.26, -0.7], [0.12, -0.44], [0.04, -0.14], [0.2, -0.2], [0.34, -0.5]]);
  soft(ctx, color, [[-0.32, -0.16], [0.06, -0.14], [0.08, 0.14], [-0.12, 0.2], [-0.3, 0.12]]);
  line(ctx, contrastingColor(color, [paint.gold, paint.pale, ink], 1.6), 0.045, [[-0.27, 0.06], [-0.1, 0.12], [0.04, 0.06]]);
  line(ctx, other, 0.05, [[0.58, -0.68], [0.56, -0.42], [0.76, -0.44]]);
  disc(ctx, 0.52, -0.6, 0.045, 0.05, ink);
};

const soldier: Thing = (ctx, paint, color, other) => {
  const { ink, pale, skin } = paint;
  const coat = contrastingColor(skin, [color, other, ink], 1.9);
  const legs = contrastingColor(coat, [pale, other, ink], 1.6);
  const metal = contrastingColor(coat, [paint.gold, pale, ink], 1.6);
  for (const s of [-1, 1]) {
    poly(ctx, legs, [[s * 0.02, 0.3], [s * 0.24, 0.3], [s * 0.22, 0.74], [s * 0.03, 0.74]]);
    poly(ctx, ink, [[s * 0.02, 0.7], [s * 0.24, 0.7], [s * 0.3, 0.96], [s * 0.02, 0.96]]);
    poly(ctx, lerpColor(coat, ink, 0.25), [[s * 0.26, -0.2], [s * 0.42, -0.12], [s * 0.42, 0.26], [s * 0.28, 0.26]]);
    disc(ctx, s * 0.35, 0.3, 0.075, 0.075, skin);
    disc(ctx, s * 0.3, -0.16, 0.14, 0.09, metal);
  }
  poly(ctx, coat, [[-0.28, -0.24], [0.28, -0.24], [0.3, 0.4], [-0.3, 0.4]]);
  poly(ctx, metal, [[-0.3, 0.14], [0.3, 0.14], [0.3, 0.22], [-0.3, 0.22]]);
  line(ctx, metal, 0.04, [[-0.16, -0.12], [0.16, -0.12]]);
  line(ctx, metal, 0.04, [[-0.16, 0], [0.16, 0]]);
  disc(ctx, 0, -0.39, 0.23, 0.2, skin);
  poly(ctx, ink, [[-0.25, -0.46], [-0.24, -0.98], [0.24, -0.98], [0.25, -0.46]]);
  poly(ctx, contrastingColor(ink, [paint.gold, pale], 1.8), [[-0.27, -0.54], [0.27, -0.54], [0.27, -0.46], [-0.27, -0.46]]);
  poly(ctx, contrastingColor(ink, [color, pale], 1.6), starPoints(0.12, 5, 0.45).map(([x, y]) => [x, y - 0.76]));
  for (const s of [-1, 1]) disc(ctx, s * 0.09, -0.39, 0.032, 0.038, ink);
  line(ctx, ink, 0.05, [[-0.11, -0.28], [0, -0.31], [0.11, -0.28]]);
};

const bird: Thing = (ctx, paint, color, other) => {
  const { ink, pale } = paint;
  const bright = contrastingColor(color, [paint.gold, pale, ink], 1.6);
  for (const [t, tint] of [[-0.24, other], [0, bright], [0.24, other]] as const) {
    ctx.save();
    ctx.translate(-0.42, -0.06);
    ctx.rotate(t + 0.42);
    disc(ctx, -0.34, 0, 0.36, 0.075, tint);
    ctx.restore();
  }
  soft(ctx, color, [[-0.6, -0.08], [-0.2, -0.16], [0.1, -0.44], [0.4, -0.66], [0.68, -0.5], [0.66, -0.22], [0.5, 0.24], [0.1, 0.46], [-0.32, 0.26]]);
  soft(ctx, lerpColor(color, pale, 0.6), [[0.62, -0.18], [0.5, 0.22], [0.12, 0.42], [-0.1, 0.36], [0.24, 0.16], [0.44, -0.12]]);
  poly(ctx, bright, [[0.66, -0.5], [0.96, -0.38], [0.66, -0.3]]);
  disc(ctx, 0.5, -0.44, 0.055, 0.055, contrastingColor(color, [ink, pale], 2.5));
  soft(ctx, other, [[-0.5, -0.06], [0, -0.14], [0.22, -0.02], [0.08, 0.2], [-0.2, 0.14]]);
  for (const [x, y] of [[-0.18, 0], [0, 0.02], [0.1, 0.06]]) disc(ctx, x, y, 0.045, 0.045, contrastingColor(other, [bright, pale, ink], 1.5));
  line(ctx, bright, 0.06, [[0.1, 0.46], [0.1, 0.78]], 'butt');
  line(ctx, paint.wood, 0.1, [[-0.3, 0.82], [0.5, 0.82]]);
};

const strawStar: Thing = (ctx, paint, color) => {
  const straw = lerpColor(paint.gold, paint.pale, 0.35);
  const dark = lerpColor(paint.gold, paint.ink, 0.35);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    ctx.save();
    ctx.rotate(a);
    const long = i % 2 ? 0.68 : 0.96;
    for (const s of [-1, 1]) {
      line(ctx, dark, 0.075, [[0, 0], [s * 0.05, -0.4], [s * 0.13, -long]], 'butt');
      line(ctx, straw, 0.05, [[0, 0], [s * 0.05, -0.4], [s * 0.13, -long]], 'butt');
    }
    line(ctx, dark, 0.075, [[0, 0], [0, -long * 1.02]], 'butt');
    line(ctx, straw, 0.05, [[0, 0], [0, -long * 1.02]], 'butt');
    line(ctx, color, 0.07, [[-0.1, -0.5], [0.1, -0.5]], 'butt');
    ctx.restore();
  }
  disc(ctx, 0, 0, 0.17, 0.17, color);
  disc(ctx, 0, 0, 0.08, 0.08, straw);
};

const toadstool: Thing = (ctx, paint) => {
  const { ink, pale, red } = paint;
  soft(ctx, lerpColor(pale, ink, 0.12), [[-0.2, -0.1], [0.2, -0.1], [0.22, 0.5], [0.32, 0.88], [0, 0.98], [-0.32, 0.88], [-0.22, 0.5]]);
  soft(ctx, lerpColor(pale, ink, 0.34), [[0.06, 0], [0.2, 0], [0.22, 0.5], [0.3, 0.86], [0.12, 0.92]]);
  soft(ctx, lerpColor(pale, ink, 0.2), [[-0.62, 0.02], [0, -0.12], [0.62, 0.02], [0.3, 0.16], [-0.3, 0.16]]);
  ctx.fillStyle = red;
  ctx.beginPath();
  ctx.moveTo(-0.86, 0.1);
  ctx.bezierCurveTo(-0.86, -1.24, 0.86, -1.24, 0.86, 0.1);
  ctx.quadraticCurveTo(0, -0.16, -0.86, 0.1);
  ctx.fill();
  soft(ctx, lerpColor(red, ink, 0.32), [[0.5, -0.66], [0.8, -0.3], [0.85, 0.08], [0.5, -0.04], [0.58, -0.3]]);
  const spot = contrastingColor(red, [lerpColor(pale, paint.white, 0.4), ink], 1.6);
  for (const [x, y, r] of [[-0.42, -0.42, 0.14], [0.02, -0.68, 0.13], [0.06, -0.26, 0.11], [0.48, -0.4, 0.11], [-0.66, -0.1, 0.07], [-0.26, -0.12, 0.06], [0.4, -0.1, 0.06]]) disc(ctx, x, y, r, r * 0.8, spot);
};

const cone: Thing = (ctx, paint) => {
  const base = lerpColor(paint.wood, paint.ink, 0.42);
  const wide = (y: number) => 0.6 * Math.sin(Math.PI * Math.min(1, (0.99 - y) / 2.3)) ** 0.75;
  soft(ctx, lerpColor(base, paint.ink, 0.55), [[-0.26, -0.8], [0.26, -0.8], [0.52, -0.2], [0.4, 0.5], [0, 0.96], [-0.4, 0.5], [-0.52, -0.2]]);
  for (let j = 0; j < 11; j++) {
    const y = 0.82 - j * 0.155;
    const count = j === 0 ? 1 : j % 2 ? 2 + (j > 1 ? 2 : 0) : 3 + (j > 3 ? 2 : 0);
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count - 0.5;
      const [x, half] = [t * 2 * wide(y), (wide(y) / count) * 1.12];
      soft(ctx, lerpColor(base, paint.pale, 0.05 + 0.2 * (0.5 - t)), [[x - half * 0.8, y - 0.16], [x + half * 0.8, y - 0.16], [x + half, y - 0.02], [x + t * 0.12, y + 0.11], [x - half, y - 0.02]]);
      line(ctx, lerpColor(paint.wood, paint.pale, 0.55), 0.035, [[x - half * 0.8, y + 0.015], [x + t * 0.12, y + 0.095], [x + half * 0.8, y + 0.015]]);
    }
  }
};

const THINGS: readonly Thing[] = [bow, bells, horse, soldier, strawStar, bird, cone, toadstool];

// ── Twigs ───────────────────────────────────────────────────────────────────

/** A fir twig that starts at (0, 0) and grows along +x. The needles stand in tufts. */
function drawTwig(ctx: Ctx, length: number, tones: readonly [string, string, string], px: number, rand: Rand, shoots = true) {
  const [bendRoll, sag] = rolls(rand, 2);
  const bend = (bendRoll - 0.5) * 0.5;
  const at = (t: number): Dot => [length * t, length * (bend * t * t + (sag - 0.5) * 0.12 * t)];
  const fine = px > 300;
  const gap = fine ? 0.0135 : px > 170 ? 0.021 : px > 90 ? 0.033 : px > 60 ? 0.05 : 0.075;
  const spines: { from: Dot; angle: number; length: number }[] = [];
  if (shoots) {
    for (const [t, s] of [[0.26, 1], [0.34, -1], [0.56, 1], [0.64, -1]] as const) {
      spines.push({ from: at(t), angle: bend * t * 1.6 + s * (0.62 + (bendRoll - 0.5) * 0.2), length: length * (0.56 - t * 0.4) });
    }
  }
  const paths: Dot[][][] = [[], [], []];
  const wood: Dot[][] = [Array.from({ length: 7 }, (_, i) => at(i / 6))];
  const tuft = ([x, y]: Dot, angle: number, along: number, i: number) => {
    const size = 0.052 * (0.72 + 0.4 * Math.sin(Math.min(1, along * 1.15 + 0.2) * Math.PI));
    for (const s of [-1, 1]) {
      const roll = rand();
      for (let k = 0; k < (fine ? 3 : px > 80 ? 2 : 1); k++) {
        const lean = s * (0.42 + k * 0.33 + roll * 0.22);
        const d = size * (1 - k * 0.12) * (0.85 + roll * 0.3);
        const dir = angle + lean;
        // The light comes from above, so needles that point down stay dark.
        const layer = Math.sin(dir) > 0.5 ? 0 : (k + i) % 3 === 0 || Math.sin(dir) < -0.8 ? 2 : 1;
        paths[layer].push([[x, y], [x + Math.cos(dir) * d, y + Math.sin(dir) * d]]);
      }
    }
  };
  const count = Math.round(length / gap);
  for (let i = 1; i <= count; i++) {
    const t = i / count;
    tuft(at(t), bend * 2 * t, t, i);
  }
  for (const spine of spines) {
    const n = Math.round(spine.length / gap);
    const end: Dot = [spine.from[0] + Math.cos(spine.angle) * spine.length, spine.from[1] + Math.sin(spine.angle) * spine.length];
    wood.push([spine.from, end]);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      tuft([lerp(spine.from[0], end[0], t), lerp(spine.from[1], end[1], t)], spine.angle, t, i);
    }
  }
  ctx.lineCap = fine ? 'round' : 'butt';
  ctx.lineWidth = Math.max(fine ? 0.0044 : 0.0075, 1.1 / px);
  paths.forEach((needles, layer) => {
    ctx.strokeStyle = tones[layer];
    ctx.beginPath();
    for (const needle of needles) trace(ctx, needle);
    ctx.stroke();
    if (layer !== 0) return;
    ctx.save();
    ctx.lineWidth = Math.max(0.009, 1.2 / px);
    ctx.beginPath();
    for (const stem of wood) trace(ctx, stem);
    ctx.stroke();
    ctx.restore();
  });
}

interface Hung {
  item: TossItem;
  x: number;
  y: number;
  r: number;
  /** Index into `THINGS`, or -1 for a ball. */
  thing: number;
  tint: string;
  second: string;
  decor: Decor | undefined;
  swing: number;
  drop: number;
  /** Stream of the twig that hides the cap. */
  twig: Rand;
}

// scheme-mode: semantic — nearest green for the twigs, the other colours for the glass
export const baubleMirrorTree: PatternGenerator = {
  name: 'bauble-mirror-tree',
  displayName: 'Bauble Mirror Tree',
  description:
    'Shiny glass baubles close together between fir twigs. Every ball mirrors the bent room with its window, lamp and cat, and the balls beside it. Bows, bells, straw stars and wooden toys hang between. Christmas tree, ornaments.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const twigs = getParam(options, paramDefs, 'twigs');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const green = nearestHue(colors, 140);
    // With one colour the twigs take a middle tone, so light and dark balls both stand out.
    const leaf = new Set(colors).size === 1 ? lerpColor(pale, ink, night ? 0.4 : 0.52) : green;
    const gold = nearestHue(colors, 45);
    const warm = hasWarmth(colors);
    const unit = Math.min(width, height) / granularity;
    const wood = warm ? lerpColor(nearestHue(colors, 28), '#b07a45', 0.6) : lerpColor(nearestHue(colors, 28), pale, 0.45);
    const paint: Paint = {
      ink,
      pale,
      white: lerpColor(pale, '#ffffff', 0.6),
      gold,
      leaf,
      colors,
      glass: [...withoutColor(colors, green), lerpColor(pale, ink, 0.16)],
      wood,
      red: nearestHue(withoutColor(colors, green), 2),
      skin: warm ? '#efc5a0' : lerpColor(pale, wood, 0.2),
      shadow: withAlpha(lerpColor(ink, '#000000', 0.3), 0.5),
      px: unit,
    };
    const depth = night ? lerpColor(bg, leaf, 0.13) : lerpColor(bg, leaf, 0.34);
    const far: [string, string, string] = night
      ? [lerpColor(bg, leaf, 0.17), lerpColor(bg, leaf, 0.22), lerpColor(bg, leaf, 0.27)]
      : [lerpColor(bg, leaf, 0.72), lerpColor(bg, leaf, 0.6), lerpColor(bg, leaf, 0.5)];
    const back: [string, string, string] = night
      ? [lerpColor(bg, leaf, 0.26), lerpColor(bg, leaf, 0.4), lerpColor(bg, leaf, 0.52)]
      : [lerpColor(leaf, ink, 0.42), lerpColor(leaf, ink, 0.22), lerpColor(leaf, ink, 0.05)];
    const front: [string, string, string] = [lerpColor(leaf, ink, 0.55), lerpColor(leaf, ink, night ? 0.24 : 0.12), lerpColor(leaf, pale, 0.22)];

    ctx.fillStyle = depth;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [a, b, c, d, tintRoll, decorRoll, thingRoll] = rolls(place(0), 7);
    const room: Room = { arched: a < 0.5, pendant: b < 0.5, piano: c < 0.5, side: d < 0.5 ? 1 : -1 };

    // ── Twigs in the depth, with small lights between
    const pitch = 0.17;
    const reach = 0.42;
    const lights: Dot[] = [];
    const wide = 0.3;
    for (let j = Math.floor((-halfY - reach) / wide); j <= Math.ceil((halfY + reach) / wide); j++) {
      for (let i = Math.floor((-halfX - reach) / wide); i <= Math.ceil((halfX + reach) / wide); i++) {
        const cell = place(4, i, j);
        const [dx, dy, turn] = rolls(cell, 3);
        ctx.save();
        ctx.translate((i + dx) * wide, (j + dy) * wide);
        ctx.rotate(Math.PI / 2 + (turn - 0.5) * 2.4);
        ctx.scale(1.25, 1.25);
        drawTwig(ctx, 0.3, far, unit * 0.35, cell);
        ctx.restore();
      }
    }
    for (let j = Math.floor((-halfY - reach) / pitch); j <= Math.ceil((halfY + reach) / pitch); j++) {
      for (let i = Math.floor((-halfX - reach) / pitch); i <= Math.ceil((halfX + reach) / pitch); i++) {
        const cell = place(1, i, j);
        const [there, dx, dy, turn, long, lamp] = rolls(cell, 6);
        const [x, y] = [(i + dx) * pitch, (j + dy) * pitch];
        if (lamp < 0.12) lights.push([x, y]);
        if (there > twigs * 1.05) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 2 + Math.sin(i * 0.5 + j * 0.23) * 0.8 + (turn - 0.5) * 1.1);
        drawTwig(ctx, 0.24 + long * 0.14, there < twigs * 0.4 ? front : back, unit, cell);
        ctx.restore();
      }
    }
    for (const [x, y] of lights) {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, 0.075);
      glow.addColorStop(0, withAlpha(lerpColor(gold, paint.white, 0.6), 0.85));
      glow.addColorStop(0.3, withAlpha(lerpColor(gold, paint.white, 0.3), 0.4));
      glow.addColorStop(1, withAlpha(gold, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(x - 0.08, y - 0.08, 0.16, 0.16);
      disc(ctx, x, y, 0.0105, 0.016, lerpColor(gold, paint.white, 0.75));
    }

    // ── Everything that hangs
    const items = tossLayout(place(2), {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.176 * ballSize, jitter: 0.12, fill: 0.9 },
        { radius: 0.108 * ballSize, jitter: 0.12 },
        { radius: 0.052 * ballSize, jitter: 0.2, fill: 0.85 },
      ],
    });
    const hung = items.map((item): Hung => {
      const [x, y, r] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      const [thing, tint, second, rich, decor, swing, drop] = rolls(item.rand, 7);
      const glass = pick(paint.glass, (tint + tintRoll) % 1);
      const others = withoutColor(paint.glass, glass);
      return {
        item, x, y, r,
        thing: item.tier === 1 && thing < 0.56 ? Math.floor(((thing / 0.56 + thingRoll) % 1) * THINGS.length) : -1,
        tint: glass,
        second: contrastingColor(glass, [pick(others, second), ...others, pale, ink], 1.35),
        decor: rich < ornament && item.tier < 2 ? pick(DECORS, (decor + decorRoll) % 1) : undefined,
        swing: (swing - 0.5) * 0.3,
        drop: item.tier === 1 && drop < 0.3 ? 1 : 0,
        twig: forkRand(item.rand),
      };
    });

    const hang = (it: Hung) => {
      const { item, x, y, r } = it;
      const px = r * unit;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      const under = ctx.createRadialGradient(0.12, 0.2, 0.5, 0.12, 0.2, 1.28);
      under.addColorStop(0, paint.shadow);
      under.addColorStop(0.62, withAlpha(ink, 0.3));
      under.addColorStop(1, withAlpha(ink, 0));
      ctx.fillStyle = under;
      ctx.fillRect(-1.3, -1.2, 2.8, 2.8);
      ctx.rotate(it.swing);
      if (it.thing >= 0) {
        line(ctx, lerpColor(gold, pale, 0.3), Math.max(0.03, 1 / px), [[0, -0.9], [0, -1.5]]);
        const [color, other] = [it.tint, it.second];
        THINGS[it.thing](ctx, paint, color, other);
      } else {
        const s = item.tier === 2 ? 0.94 : 0.9;
        ctx.translate(0, 0.08);
        ctx.scale(s, s);
        line(ctx, lerpColor(gold, pale, 0.3), Math.max(0.025, 1 / px), [[0, -1.27], [0.02, -1.5]]);
        const near = hung
          .filter((other) => other !== it && other.thing < 0 && Math.hypot(other.x - x, other.y - y) < r * 2.1 + other.r * 1.5)
          .map((other): Near => {
            const far = Math.hypot(other.x - x, other.y - y);
            return { angle: Math.atan2(other.y - y, other.x - x) - it.swing, half: Math.asin(Math.min(0.85, other.r / far)), tint: other.tint };
          });
        const view: Dot = [0.45 * Math.sin(x * 1.7), 0.22 * Math.sin(y * 2.1)];
        drawBall(ctx, { tint: it.tint, second: it.second, decor: it.decor, near, view, drop: it.drop }, room, paint, px * s, item.rand);
      }
      ctx.restore();
    };
    for (const it of hung) if (it.thing < 0) hang(it);

    // ── A few twigs in front, over the caps
    for (const { item, x, y, r, thing, twig } of hung) {
      const [there, way, turn, long] = rolls(twig, 4);
      if (item.tier === 2 || thing >= 0 || there > twigs * 0.95) continue;
      const s = way < 0.5 ? 1 : -1;
      ctx.save();
      ctx.translate(x - s * 0.12, y - r * 1.12 - 0.03);
      ctx.scale(s, 1);
      ctx.rotate(0.12 + turn * 0.4);
      drawTwig(ctx, 0.2 + long * 0.1, front, unit, twig, long > 0.4);
      ctx.restore();
    }
    for (const it of hung) if (it.thing >= 0) hang(it);
    ctx.restore();
  },
};
