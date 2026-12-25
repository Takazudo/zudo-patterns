import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, type Point, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackHeight', label: 'Track Height', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loops', label: 'Loops', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'supports', label: 'Supports', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** Ground line of a fairground below its middle, and the way down to the next fairground. */
const GROUND = 0.42;
const ROW = 1.08;

interface Sample extends Point {
  /** Distance along the track, from the start of cycle 0. */
  s: number;
}

interface Track {
  samples: Sample[];
  /** Stretches in drawing order, as index pairs; the far side of a loop comes before the near one. */
  stretches: { from: number; to: number; over: boolean }[];
  loops: { x: number; base: number; height: number; half: number }[];
  crests: { x: number; height: number; random: Rand }[];
}

interface TrackStyle {
  gauge: number;
  rail: number;
  /** Lowest and highest crest. */
  crest: readonly [number, number];
  /** Share of the loops control this track follows. */
  loopy: number;
  /** Horizontal room of a climb and a drop. */
  climb: number;
  drop: number;
}

const FRONT: TrackStyle = { gauge: 0.026, rail: 0.0085, crest: [0.4, 0.58], loopy: 1, climb: 0.3, drop: 0.21 };
const MIDDLE: TrackStyle = { gauge: 0.018, rail: 0.006, crest: [0.56, 0.76], loopy: 0.45, climb: 0.38, drop: 0.24 };
const BACK: TrackStyle = { gauge: 0.013, rail: 0.0045, crest: [0.66, 0.86], loopy: 0, climb: 0.42, drop: 0.3 };

function pick<T>(items: readonly T[], roll: number): T {
  return items[Math.min(items.length - 1, Math.floor(roll * items.length))];
}

function bezier(out: Point[], a: Point, b: Point, c: Point, d: Point, steps: number) {
  for (let i = out.length === 0 ? 0 : 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    out.push({ x: a.x * w0 + b.x * w1 + c.x * w2 + d.x * w3, y: a.y * w0 + b.y * w1 + c.y * w2 + d.y * w3 });
  }
}

/** Build the track from its middle outwards. Heights grow upwards from the ground. */
function buildTrack(streams: (cycle: number, part: number) => Rand, reach: number, style: TrackStyle, trackHeight: number, loops: number): Track {
  const cycle = (k: number) => {
    const random = streams(k, 0);
    const [valley, crest, up, down, loopRoll, doubleRoll, loopHeight, shape] = Array.from({ length: 8 }, random);
    const height = Math.min(ROW - 0.17, (style.crest[0] + (style.crest[1] - style.crest[0]) * crest) * trackHeight);
    const count = loopRoll < loops * style.loopy ? (doubleRoll < loops * 0.5 ? 2 : 1) : 0;
    const loopTop = height * (0.74 + loopHeight * 0.16);
    const half = loopTop * 0.36;
    return {
      base: 0.045 + (count > 0 ? 0 : valley * 0.13) * trackHeight,
      height,
      count,
      loopTop,
      half,
      flat: count > 0 ? count * half * 2.5 : style.climb * 0.24,
      up: style.climb * (0.8 + up * 0.5) * (0.7 + trackHeight * 0.3),
      down: style.drop * (0.8 + down * 0.5) * (0.7 + trackHeight * 0.3),
      straight: shape < 0.4,
    };
  };
  const spanOf = (c: ReturnType<typeof cycle>) => c.flat + c.up + c.down;
  const start = -spanOf(cycle(0)) * streams(0, 1)();

  const track: Track = { samples: [], stretches: [], loops: [], crests: [] };
  const addCycle = (k: number, x0: number, into: { points: Point[]; stretches: Track['stretches'] }) => {
    const own = cycle(k);
    const next = cycle(k + 1);
    const { points, stretches } = into;
    let x = x0;
    for (let i = 0; i < own.count; i++) {
      const { half: r, loopTop: h, base: b } = own;
      const scale = i === 0 ? 1 : 0.8;
      const [hr, hh] = [r * scale, (h - b) * scale];
      const mid = x + own.half * 1.25;
      const at = (px: number, py: number): Point => ({ x: mid + px * hr, y: b + py * hh });
      const from = Math.max(0, points.length - 1);
      bezier(points, { x, y: b }, at(0.1, 0), at(1, 0.16), at(1, 0.6), 22);
      bezier(points, at(1, 0.6), at(1, 0.84), at(0.58, 1), at(0, 1), 16);
      stretches.push({ from, to: points.length - 1, over: false });
      const top = points.length - 1;
      bezier(points, at(0, 1), at(-0.58, 1), at(-1, 0.84), at(-1, 0.6), 16);
      x += own.half * 2.5;
      bezier(points, at(-1, 0.6), at(-1, 0.16), at(-0.1, 0), { x, y: b }, 22);
      stretches.push({ from: top, to: points.length - 1, over: true });
      track.loops.push({ x: mid, base: b, height: hh, half: hr });
    }
    const from = Math.max(0, points.length - 1);
    if (own.count === 0) {
      x += own.flat;
      points.push(...(points.length === 0 ? [{ x: x - own.flat, y: own.base }] : []), { x, y: own.base });
    }
    const crestX = x + own.up;
    // A lift hill climbs nearly straight, the others swing up.
    const [a, b] = own.straight ? [0.22, 0.3] : [0.55, 0.52];
    bezier(points, { x, y: own.base }, { x: x + own.up * a, y: own.base }, { x: crestX - own.up * b, y: own.height }, { x: crestX, y: own.height }, 24);
    const end = crestX + own.down;
    bezier(points, { x: crestX, y: own.height }, { x: crestX + own.down * 0.6, y: own.height }, { x: end - own.down * 0.62, y: next.base }, { x: end, y: next.base }, 24);
    stretches.push({ from, to: points.length - 1, over: false });
    track.crests.push({ x: crestX, height: own.height, random: streams(k, 2) });
    return end;
  };

  const right = { points: [] as Point[], stretches: [] as Track['stretches'] };
  let x = start;
  for (let k = 0; x < reach && k < 2000; k++) x = addCycle(k, x, right);
  const left: Point[][] = [];
  const leftStretches: Track['stretches'][] = [];
  x = start;
  for (let k = -1; x > -reach && k > -2000; k--) {
    x -= spanOf(cycle(k));
    const part = { points: [] as Point[], stretches: [] as Track['stretches'] };
    addCycle(k, x, part);
    left.unshift(part.points);
    leftStretches.unshift(part.stretches);
  }
  const all: Point[] = [];
  const join = (points: Point[], stretches: Track['stretches']) => {
    const offset = all.length === 0 ? 0 : all.length - 1;
    all.push(...(all.length === 0 ? points : points.slice(1)));
    for (const { from, to, over } of stretches) track.stretches.push({ from: from + offset, to: to + offset, over });
  };
  left.forEach((points, i) => join(points, leftStretches[i]));
  const zero = all.length === 0 ? 0 : all.length - 1;
  join(right.points, right.stretches);
  let s = 0;
  track.samples = all.map((p, i) => {
    if (i > 0) s += Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y);
    return { ...p, s };
  });
  const s0 = track.samples[zero].s;
  for (const sample of track.samples) sample.s -= s0;
  return track;
}

/** Place on the track after `s`, by halving. */
function trackAt(samples: readonly Sample[], s: number): Point {
  let [low, high] = [0, samples.length - 1];
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (samples[mid].s <= s) low = mid;
    else high = mid;
  }
  const [a, b] = [samples[low], samples[high]];
  const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

interface TrackPaint {
  rail: string;
  tie: string;
  halo: string;
}

function drawTrack(ctx: Ctx, { samples, stretches }: Track, { gauge, rail }: TrackStyle, paint: TrackPaint) {
  const normal = (i: number) => {
    const [a, b] = [samples[Math.max(0, i - 1)], samples[Math.min(samples.length - 1, i + 1)]];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
  };
  ctx.lineJoin = 'round';
  for (const { from, to, over } of stretches) {
    const line = (offset: number) => {
      for (let i = from; i <= to; i++) {
        const n = normal(i);
        const [x, y] = [samples[i].x + n.x * offset, -samples[i].y - n.y * offset];
        if (i === from) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    };
    ctx.lineCap = 'butt';
    ctx.strokeStyle = paint.halo;
    ctx.lineWidth = gauge + rail * (over ? 3.4 : 2.6);
    ctx.beginPath();
    line(0);
    ctx.stroke();
    // Sleepers at even steps of the whole track, so stretches join without a seam.
    const step = gauge * 0.95;
    ctx.strokeStyle = paint.tie;
    ctx.lineWidth = rail * 0.8;
    ctx.beginPath();
    let at = from;
    for (let j = Math.ceil(samples[from].s / step); j * step < samples[to].s; j++) {
      while (at < to - 1 && samples[at + 1].s < j * step) at++;
      const [a, b] = [samples[at], samples[at + 1]];
      const t = b.s > a.s ? (j * step - a.s) / (b.s - a.s) : 0;
      const [x, y] = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
      const n = normal(at);
      const reach = gauge * 0.5;
      ctx.moveTo(x - n.x * reach, -y + n.y * reach);
      ctx.lineTo(x + n.x * reach, -y - n.y * reach);
    }
    ctx.stroke();
    ctx.lineCap = 'round';
    ctx.strokeStyle = paint.rail;
    ctx.lineWidth = rail;
    ctx.beginPath();
    line(-gauge / 2);
    line(gauge / 2);
    ctx.stroke();
  }
}

/** Posts from the track straight down to the ground, tied together by beams and crosses. */
function drawSupports(ctx: Ctx, track: Track, style: TrackStyle, reach: number, supports: number, color: string, wooden: boolean) {
  const spacing = (wooden ? 0.062 : 0.1) * (1.5 - supports * 0.6);
  const level = spacing * (wooden ? 1.1 : 1.35);
  const { samples, loops } = track;
  const inLoop = (x: number) => loops.some((loop) => Math.abs(x - loop.x) < loop.half * 1.2);
  // Outside the loops the track moves on to the right all the time.
  const outside = samples.filter((p) => !inLoop(p.x));
  let at = 0;
  const heightAt = (x: number) => {
    while (at < outside.length - 2 && outside[at + 1].x < x) at++;
    const [a, b] = [outside[at], outside[at + 1]];
    const t = b.x > a.x ? Math.min(1, Math.max(0, (x - a.x) / (b.x - a.x))) : 0;
    return a.y + (b.y - a.y) * t;
  };
  const first = Math.ceil(-reach / spacing);
  const last = Math.floor(reach / spacing);
  const posts: { x: number; height: number }[] = [];
  for (let k = first; k <= last; k++) {
    const x = k * spacing;
    posts.push({ x, height: inLoop(x) ? 0 : heightAt(x) - style.gauge / 2 });
  }
  ctx.strokeStyle = color;
  ctx.lineCap = 'butt';
  ctx.lineWidth = style.rail * (wooden ? 0.95 : 1.25);
  ctx.beginPath();
  for (const { x, height } of posts) {
    if (height <= 0) continue;
    ctx.moveTo(x, 0.03);
    ctx.lineTo(x, -height);
  }
  ctx.stroke();
  ctx.lineWidth = style.rail * 0.62;
  ctx.beginPath();
  for (let i = 0; i + 1 < posts.length; i++) {
    const [a, b] = [posts[i], posts[i + 1]];
    const low = Math.min(a.height, b.height);
    for (let j = 1; j * level < low; j++) {
      ctx.moveTo(a.x, -j * level);
      ctx.lineTo(b.x, -j * level);
      const cross = wooden || supports > 0.55;
      const back = (first + i + j) % 2 === 0;
      if (cross || back) {
        ctx.moveTo(a.x, -(j - 1) * level);
        ctx.lineTo(b.x, -j * level);
      }
      if (cross || !back) {
        ctx.moveTo(a.x, -j * level);
        ctx.lineTo(b.x, -(j - 1) * level);
      }
    }
  }
  ctx.stroke();

  // A loop hangs in a frame of two masts and a beam.
  for (const { x, base, height, half } of loops) {
    const side = half + style.gauge * 1.9;
    const top = base + height + style.gauge * 1.7;
    ctx.lineWidth = style.rail * 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const lean of [-1, 1]) {
      ctx.moveTo(x + lean * side * 1.32, 0.03);
      ctx.lineTo(x + lean * side * 0.62, -top);
    }
    ctx.moveTo(x - side * 0.62, -top);
    ctx.lineTo(x + side * 0.62, -top);
    ctx.moveTo(x, -top);
    ctx.lineTo(x, -base - height);
    ctx.stroke();
    ctx.lineWidth = style.rail * 0.8;
    ctx.beginPath();
    const steps = Math.max(2, Math.round((3 + supports * 4) * (height / 0.45)));
    for (const lean of [-1, 1]) {
      const mast = (t: number, inner: number) => [x + lean * (side * (1.32 - 0.7 * t) - inner), 0.03 - (top + 0.03) * t] as const;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        if (i < steps) {
          const [ax, ay] = mast(t, i % 2 ? 0.02 : 0);
          const [bx, by] = mast((i + 1) / steps, i % 2 ? 0 : 0.02);
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
        }
      }
      const [ix, iy] = mast(0, 0.02);
      const [jx, jy] = mast(1, 0.02);
      ctx.moveTo(ix, iy);
      ctx.lineTo(jx, jy);
    }
    ctx.stroke();
  }
}

interface CarPaint {
  body: string;
  trim: string;
  halo: string;
  riders: readonly string[];
}

/** One car standing on the origin, driving to the right. */
function drawCar(ctx: Ctx, size: number, lead: boolean, paint: CarPaint, random: Rand) {
  const rolls = Array.from({ length: 6 }, random);
  ctx.save();
  ctx.scale(size, size);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const riders = () => {
    [-0.24, 0.16].forEach((x, i) => {
      const color = pick(paint.riders, rolls[i]);
      const lift = 0.02 * rolls[i + 2];
      const wave = (rolls[i + 4] - 0.5) * 0.14;
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.075;
      ctx.beginPath();
      ctx.moveTo(x - 0.06, -0.52);
      ctx.quadraticCurveTo(x - 0.2, -0.64, x - 0.19 + wave, -0.9 - lift);
      ctx.moveTo(x + 0.06, -0.52);
      ctx.quadraticCurveTo(x + 0.18, -0.66, x + 0.13 + wave, -0.93 + lift);
      ctx.stroke();
      ctx.lineWidth = 0.17;
      ctx.beginPath();
      ctx.moveTo(x, -0.36);
      ctx.lineTo(x, -0.5);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x - 0.01, -0.72, 0.115, 0, TAU);
      ctx.fill();
    });
  };
  const body = () => {
    ctx.beginPath();
    ctx.moveTo(-0.46, -0.09);
    ctx.lineTo(-0.47, -0.52);
    ctx.quadraticCurveTo(-0.46, -0.6, -0.38, -0.56);
    ctx.quadraticCurveTo(-0.32, -0.34, -0.12, -0.34);
    ctx.lineTo(0.2, -0.34);
    if (lead) {
      ctx.quadraticCurveTo(0.3, -0.46, 0.42, -0.42);
      ctx.bezierCurveTo(0.58, -0.36, 0.72, -0.24, 0.72, -0.14);
      ctx.quadraticCurveTo(0.7, -0.08, 0.6, -0.08);
    } else {
      ctx.quadraticCurveTo(0.36, -0.44, 0.45, -0.42);
      ctx.lineTo(0.46, -0.09);
    }
    ctx.closePath();
  };
  ctx.strokeStyle = paint.halo;
  ctx.fillStyle = paint.halo;
  ctx.lineWidth = 0.14;
  body();
  ctx.stroke();
  for (const x of [-0.24, 0.16]) {
    ctx.beginPath();
    ctx.arc(x - 0.01, -0.72, 0.18, 0, TAU);
    ctx.rect(x - 0.15, -0.6, 0.3, 0.3);
    ctx.fill();
  }
  riders();
  ctx.fillStyle = paint.body;
  body();
  ctx.fill();
  ctx.strokeStyle = paint.trim;
  ctx.lineWidth = 0.06;
  ctx.beginPath();
  ctx.moveTo(-0.38, -0.2);
  ctx.lineTo(lead ? 0.54 : 0.38, -0.2);
  ctx.stroke();
  ctx.fillStyle = paint.body;
  ctx.strokeStyle = paint.halo;
  ctx.lineWidth = 0.035;
  for (const x of [-0.27, 0.27]) {
    ctx.beginPath();
    ctx.arc(x, -0.03, 0.085, 0, TAU);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawPennant(ctx: Ctx, x: number, y: number, size: number, pole: string, color: string, halo: string, wave: number) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = pole;
  ctx.lineWidth = size * 0.09;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - size);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.quadraticCurveTo(x + size * 0.4, y - size * (1.12 + wave * 0.2), x + size * 0.95, y - size * (0.72 + wave * 0.16));
  ctx.quadraticCurveTo(x + size * 0.42, y - size * (0.62 + wave * 0.1), x, y - size * 0.44);
  ctx.closePath();
  ctx.strokeStyle = halo;
  ctx.lineWidth = size * 0.12;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawTent(ctx: Ctx, x: number, y: number, size: number, color: string, stripe: string, halo: string, flag: string, wave: number) {
  ctx.save();
  ctx.translate(x, y);
  drawPennant(ctx, 0, -size * 0.95, size * 0.32, color, flag, halo, wave);
  const roof = () => {
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.quadraticCurveTo(size * 0.12, -size * 0.68, size * 0.62, -size * 0.5);
    ctx.lineTo(size * 0.62, -size * 0.42);
    ctx.lineTo(-size * 0.62, -size * 0.42);
    ctx.lineTo(-size * 0.62, -size * 0.5);
    ctx.quadraticCurveTo(-size * 0.12, -size * 0.68, 0, -size);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = size * 0.08;
  roof();
  ctx.rect(-size * 0.52, -size * 0.45, size * 1.04, size * 0.45);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillRect(-size * 0.52, -size * 0.45, size * 1.04, size * 0.45);
  ctx.fillStyle = stripe;
  for (let i = -2; i <= 2; i++) {
    if (i !== 0) ctx.fillRect(i * size * 0.208 - size * 0.05, -size * 0.45, size * 0.1, size * 0.45);
  }
  ctx.beginPath();
  ctx.moveTo(-size * 0.13, 0);
  ctx.quadraticCurveTo(-size * 0.1, -size * 0.2, 0, -size * 0.32);
  ctx.quadraticCurveTo(size * 0.1, -size * 0.2, size * 0.13, 0);
  ctx.closePath();
  ctx.fill();
  roof();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = stripe;
  for (const side of [-1, 0, 1]) {
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.lineTo((side * 0.5 - 0.09) * size, -size * 0.4);
    ctx.lineTo((side * 0.5 + 0.09) * size, -size * 0.4);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  // Scalloped valance.
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.arc((i - 2.5) * size * 0.2067, -size * 0.42, size * 0.1033, 0, Math.PI);
    ctx.closePath();
    ctx.strokeStyle = halo;
    ctx.lineWidth = size * 0.025;
    ctx.fillStyle = i % 2 ? stripe : color;
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawTree(ctx: Ctx, x: number, y: number, size: number, kind: number, color: string, trunk: string, halo: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = trunk;
  ctx.lineCap = 'round';
  ctx.lineWidth = size * 0.1;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -size * 0.5);
  ctx.stroke();
  ctx.beginPath();
  if (kind < 0.5) ctx.ellipse(0, -size * 0.66, size * 0.34, size * 0.38, 0, 0, TAU);
  else {
    ctx.moveTo(0, -size * 1.2);
    ctx.bezierCurveTo(size * 0.32, -size * 0.8, size * 0.32, -size * 0.2, 0, -size * 0.2);
    ctx.bezierCurveTo(-size * 0.32, -size * 0.2, -size * 0.32, -size * 0.8, 0, -size * 1.2);
  }
  ctx.strokeStyle = halo;
  ctx.lineWidth = size * 0.08;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawBigWheel(ctx: Ctx, x: number, r: number, turn: number, frame: string, cabins: readonly string[], halo: string) {
  const y = -r * 1.22;
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = frame;
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.055;
  ctx.beginPath();
  for (const lean of [-1, 1]) {
    ctx.moveTo(0, 0);
    ctx.lineTo(lean * r * 0.5, r * 1.3);
  }
  ctx.moveTo(r, 0);
  ctx.arc(0, 0, r, 0, TAU);
  ctx.stroke();
  ctx.lineWidth = r * 0.028;
  ctx.beginPath();
  ctx.moveTo(r * 0.82, 0);
  ctx.arc(0, 0, r * 0.82, 0, TAU);
  const count = 10;
  for (let i = 0; i < count; i++) {
    const angle = ((i + turn) / count) * TAU;
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
  }
  ctx.stroke();
  for (let i = 0; i < count; i++) {
    const angle = ((i + turn) / count) * TAU;
    const [cx, cy] = [Math.cos(angle) * r, Math.sin(angle) * r];
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.1, r * 0.125, 0, Math.PI);
    ctx.lineTo(cx - r * 0.09, cy);
    ctx.lineTo(cx + r * 0.09, cy);
    ctx.closePath();
    ctx.strokeStyle = halo;
    ctx.lineWidth = r * 0.06;
    ctx.stroke();
    ctx.fillStyle = cabins[i % cabins.length];
    ctx.fill();
  }
  ctx.restore();
}

function drawCloud(ctx: Ctx, x: number, y: number, size: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x - size, y - size * 0.18, size * 2, size * 0.36, size * 0.18);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x - size * 0.3, y - size * 0.18, size * 0.36, 0, TAU);
  ctx.arc(x + size * 0.28, y - size * 0.12, size * 0.27, 0, TAU);
  ctx.fill();
}

function drawBalloons(ctx: Ctx, x: number, y: number, size: number, colors: readonly string[], string: string, halo: string, rolls: readonly number[]) {
  const spots = [[-0.5, 0.1], [0.45, -0.05], [0, -0.55]] as const;
  ctx.strokeStyle = string;
  ctx.lineWidth = size * 0.06;
  ctx.beginPath();
  for (const [bx, by] of spots) {
    ctx.moveTo(x + bx * size, y + by * size);
    ctx.quadraticCurveTo(x + bx * size * 0.2, y + size * 0.9, x, y + size * 1.7);
  }
  ctx.stroke();
  spots.forEach(([bx, by], i) => {
    ctx.beginPath();
    ctx.ellipse(x + bx * size, y + by * size, size * 0.4, size * 0.48, 0, 0, TAU);
    ctx.strokeStyle = halo;
    ctx.lineWidth = size * 0.12;
    ctx.stroke();
    ctx.fillStyle = pick(colors, rolls[i]);
    ctx.fill();
  });
}

// scheme-mode: semantic — tints of the foreground on bg for the far tracks, full foreground colours for the near one
export const rollerCoasterLoops: PatternGenerator = {
  name: 'roller-coaster-loops',
  displayName: 'Roller Coaster Loops',
  description:
    'A fairground roller coaster: rails with loops, climbs and steep drops on lattice supports, trains full of waving riders, striped tents, balloons and a big wheel. Amusement park, summer, fun.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackHeight = getParam(options, paramDefs, 'trackHeight');
    const loops = getParam(options, paramDefs, 'loops');
    const supports = getParam(options, paramDefs, 'supports');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const places = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;
    const reachX = width / 2 / unit + 0.4;
    const reachY = height / 2 / unit;
    const fade = (color: string, amount: number) => lerpColor(bg, color, amount);

    const drawRow = (row: number) => {
      const random = places(row, 0, 0);
      const rolls = Array.from({ length: 10 }, random);
      const ground = nearestHue(pool, 120);
      const others = withoutColor(pool, ground);
      const bold = others.filter((color) => contrastRatio(color, bg) >= 2.2);
      const strong = bold.length > 0 ? bold : others;
      const frontColor = pick(strong, rolls[0]);
      const middleColor = pick(withoutColor(others, frontColor), rolls[1]);
      const backColor = pick(withoutColor(others, frontColor), rolls[2]);

      ctx.save();
      ctx.translate(0, row * ROW + GROUND);

      for (let i = Math.floor(-reachX / 0.62) - 1; i * 0.62 < reachX + 0.62; i++) {
        const own = places(row, i, 1);
        const [jx, jy, size, kind, a, b, c] = Array.from({ length: 7 }, own);
        const [x, y] = [(i + 0.2 + jx * 0.6) * 0.62, -0.62 - jy * 0.24];
        if (kind < 0.62) drawCloud(ctx, x, y, 0.075 + size * 0.06, fade(ink, 0.1));
        else drawBalloons(ctx, x, y, 0.036 + size * 0.016, others.map((color) => fade(color, 0.85)), fade(ink, 0.5), bg, [a, b, c]);
      }

      const wheelGap = 2.3;
      for (let i = Math.floor(-reachX / wheelGap) - 1; i * wheelGap < reachX + wheelGap; i++) {
        const [jx, size, turn] = Array.from({ length: 3 }, places(row, i, 2));
        drawBigWheel(ctx, (i + 0.25 + jx * 0.5) * wheelGap, 0.2 + size * 0.07, turn, fade(ink, 0.3), others.map((color) => fade(color, 0.5)), bg);
      }

      const layers = [
        { style: BACK, color: fade(backColor, 0.34), strut: fade(backColor, 0.2), wooden: true, trains: 0 },
        { style: MIDDLE, color: fade(middleColor, 0.72), strut: fade(middleColor, 0.36), wooden: true, trains: 1.9 },
        { style: FRONT, color: frontColor, strut: fade(ink, 0.62), wooden: false, trains: 1.5 },
      ];
      layers.forEach(({ style: base, color, strut, wooden, trains }, layer) => {
        const rail = Math.max(base.rail, pixel);
        const style = { ...base, rail, gauge: Math.max(base.gauge, rail * 2.6) };
        const dir = rolls[3 + layer] < 0.5 ? -1 : 1;
        const streams = (cycle: number, part: number) => places(row, cycle, 10 + layer * 4 + part);
        const track = buildTrack(streams, reachX + 0.3, style, trackHeight, loops);
        ctx.save();
        ctx.scale(dir, 1);
        drawSupports(ctx, track, style, reachX + 0.2, supports, strut, wooden);
        for (const crest of track.crests) {
          const [show, tone, wave] = Array.from({ length: 3 }, crest.random);
          if (layer === 0 || show > 0.75) continue;
          drawPennant(ctx, crest.x, -crest.height, layer === 2 ? 0.075 : 0.055, strut, fade(pick(others, tone), layer === 2 ? 1 : 0.8), bg, wave);
        }
        drawTrack(ctx, track, style, { rail: color, tie: layer === 2 ? fade(ink, 0.75) : color, halo: bg });
        if (trains > 0) {
          const car = layer === 2 ? 0.084 : 0.057;
          const { samples } = track;
          const [start, end] = [samples[0].s, samples[samples.length - 1].s];
          for (let k = Math.floor(start / trains) - 1; k * trains < end; k++) {
            const own = places(row, k, 30 + layer);
            const [shift, long, tone, second] = Array.from({ length: 4 }, own);
            const body = pick(withoutColor(strong, frontColor), tone);
            const paint: CarPaint = {
              body: layer === 2 ? body : fade(body, 0.85),
              trim: contrastingColor(body, [bg, ...withoutColor(pool, body)], 1.8),
              halo: bg,
              riders: withoutColor(others, body).map((color) => fade(color, layer === 2 ? 1 : 0.8)),
            };
            const front = (k + 0.15 + shift * 0.5 + second * 0.1) * trains;
            const { x: middle } = trackAt(samples, front - car * 2);
            const tight = track.loops.some((loop) => Math.abs(loop.x - middle) < loop.half * 1.1 && loop.half < car * 1.9);
            const count = tight ? 2 : 3 + Math.floor(long * 3);
            for (let i = 0; i < count; i++) {
              const s = front - i * car * 1.12;
              const carRandom = places(row, k * 8 + i, 40 + layer);
              if (s - car < start || s + car > end) continue;
              const [a, b] = [trackAt(samples, s - car * 0.27), trackAt(samples, s + car * 0.27)];
              ctx.save();
              ctx.translate((a.x + b.x) / 2, -(a.y + b.y) / 2);
              ctx.rotate(Math.atan2(-(b.y - a.y), b.x - a.x));
              ctx.translate(0, -style.gauge / 2 - style.rail / 2 - car * 0.04);
              drawCar(ctx, car, i === 0, paint, carRandom);
              ctx.restore();
            }
          }
        }
        ctx.restore();
      });

      // The ground hides the feet of the supports.
      const wave = (x: number) => Math.sin(x * 2.3 + rolls[6] * TAU) * 0.008 + Math.sin(x * 5.1 + rolls[7] * TAU) * 0.005;
      ctx.fillStyle = ground;
      ctx.beginPath();
      ctx.moveTo(-reachX, wave(-reachX));
      for (let i = Math.ceil(-reachX / 0.05); i * 0.05 < reachX; i++) ctx.lineTo(i * 0.05, wave(i * 0.05));
      ctx.lineTo(reachX, wave(reachX));
      for (let i = Math.floor(reachX / 0.05); i * 0.05 > -reachX; i--) ctx.lineTo(i * 0.05, 0.12 + wave(i * 0.05 + 7) * 1.6);
      ctx.lineTo(-reachX, 0.12);
      ctx.closePath();
      ctx.fill();

      const gap = 0.24;
      for (let i = Math.floor(-reachX / gap) - 1; i * gap < reachX + gap; i++) {
        const [jx, kind, size, tone, second, wave2, variant] = Array.from({ length: 7 }, places(row, i, 3));
        const x = (i + 0.1 + jx * 0.6) * gap;
        const color = pick(strong, tone);
        if (kind < 0.3) {
          drawTent(ctx, x, 0.035, 0.12 + size * 0.05, color, contrastingColor(color, [bg], 1), bg, pick(others, second), wave2);
        } else if (kind < 0.8) {
          drawTree(ctx, x, 0.03, 0.09 + size * 0.05, variant, ground, ink, bg);
          drawTree(ctx, x + 0.055, 0.045, 0.065 + second * 0.03, 1 - variant, ground, ink, bg);
        }
      }
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (let row = Math.floor((-reachY - GROUND) / ROW); row <= Math.ceil((reachY + 1.1 - GROUND) / ROW); row++) drawRow(row);
    ctx.restore();
  },
};
