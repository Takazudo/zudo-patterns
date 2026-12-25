import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'morphSpan', label: 'Morph Span', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'detail', label: 'Detail', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Width of one figure from beak to tail, as a share of the picture's short side. */
const WIDTH = 0.3;
/** Height of the tile that a bird and a fish share, in tile widths. */
const TALL = 0.74;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const ease = (value: number) => {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
};
const STEPS = 28;

/** Points on a smooth curve through `knots`; a knot with `true` as its third value keeps a sharp corner. */
type Knot = readonly [number, number, boolean?];
function curve(knots: readonly Knot[]): Point[] {
  const last = knots.length - 1;
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const at = Math.min(last - 1e-6, (i / STEPS) * last);
    const k = Math.floor(at);
    const t = at - k;
    const b = knots[k];
    const c = knots[k + 1];
    const a = k === 0 || b[2] ? b : knots[k - 1];
    const d = k + 2 > last || c[2] ? c : knots[k + 2];
    const spline = (axis: 0 | 1) =>
      0.5 *
      (2 * b[axis] +
        (c[axis] - a[axis]) * t +
        (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t +
        (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
    return { x: spline(0), y: spline(1) };
  });
}

/*
 * Birds and fish share one net of kites, in turn like the fields of a chessboard on its corner. A
 * bird flies to the right: beak at the right corner, tail at the left, wing tips at the top and the
 * bottom. A fish swims to the left. Every edge of a bird is the opposite edge of a fish, so the four
 * curves below draw both animals. The wing tips lie behind the middle, the fish's fins do too.
 */
const T = TALL / 2;
const TIP = -0.1;
/** Wing tip, front edge of the wing, neck, head, beak. For the fish: mouth, belly, tip of the lower fin. */
const FRONT: Knot[] = [[TIP, -T], [-0.02, -0.31], [0.07, -0.205], [0.12, -0.11], [0.21, -0.06], [0.31, -0.048], [0.385, -0.074], [0.45, -0.052], [0.5, 0]];
/** Tail, rear edge of the wing, wing tip. For the fish: rear of the lower fin, root and lobe of the tail. */
const REAR: Knot[] = [[-0.5, 0], [-0.475, -0.08], [-0.38, -0.055], [-0.3, -0.062, true], [-0.315, -0.15], [-0.285, -0.228], [-0.2, -0.236], [-0.09, -0.178, true], [-0.078, -0.27], [TIP, -T]];
const below = (knots: readonly Knot[]): Knot[] => knots.map(([x, y, corner]) => [x, -y, corner] as const).reverse();

const TILE = [FRONT, below(FRONT), below(REAR), REAR].map(curve);
/** Clockwise from the upper wing tip: front, front below, rear below, rear. */
const BIRD_TILE = TILE.flat();
const shifted = (points: readonly Point[], x: number, y: number) => points.map((point) => ({ x: point.x + x, y: point.y + y }));
/** From the tail over the back to the mouth, then along the belly to the tail. */
const FISH_TILE = [
  shifted(TILE[2], 0.5 - TIP, -T),
  shifted(TILE[1], -0.5 - TIP, -T),
  shifted(TILE[0], -0.5 - TIP, T),
  shifted(TILE[3], 0.5 - TIP, T),
].flat();

const FREE_FRONT: Knot[] = [[-0.2, -0.47], [-0.06, -0.38], [0.05, -0.235], [0.1, -0.1], [0.2, -0.05], [0.31, -0.034], [0.385, -0.056], [0.44, -0.036], [0.52, 0]];
const FREE_REAR: Knot[] = [[-0.42, 0], [-0.52, -0.1], [-0.36, -0.045], [-0.22, -0.05, true], [-0.215, -0.15], [-0.19, -0.24], [-0.17, -0.31], [-0.165, -0.37, true], [-0.18, -0.42], [-0.2, -0.47]];
const BIRD_FREE = [FREE_FRONT, below(FREE_FRONT), below(FREE_REAR), FREE_REAR].map(curve).flat();
/** The fish on its own, in the order of `FISH_TILE`. */
const FISH_FREE = [
  [[0.42, 0], [0.47, -0.1], [0.54, -0.2, true], [0.4, -0.13], [0.3, -0.055], [0.2, -0.1], [0.19, -0.16, true], [0.17, -0.18], [0.2, -0.26], [0.17, -0.32]],
  [[0.17, -0.32], [0.05, -0.31], [-0.06, -0.255], [-0.12, -0.22, true], [-0.2, -0.205], [-0.3, -0.165], [-0.4, -0.1], [-0.47, -0.04], [-0.5, 0]],
  [[-0.5, 0], [-0.46, 0.045], [-0.39, 0.105], [-0.3, 0.16], [-0.2, 0.2], [-0.1, 0.215], [-0.02, 0.21, true], [0.05, 0.25], [0.12, 0.31]],
  [[0.12, 0.31], [0.13, 0.24], [0.11, 0.18], [0.14, 0.15, true], [0.2, 0.11], [0.3, 0.055], [0.4, 0.13], [0.54, 0.2, true], [0.47, 0.1], [0.42, 0]],
].map((knots) => curve(knots as unknown as Knot[])).flat();

type Outline = readonly Point[];
const blend = (from: Outline, to: Outline, t: number): Point[] => from.map((point, i) => ({ x: mix(point.x, to[i].x, t), y: mix(point.y, to[i].y, t) }));
/** One of the four curves of an outline, `u` from 0 to 1. */
const onEdge = (outline: Outline, edge: number, u: number): Point => {
  const at = clamp01(u) * STEPS;
  const i = Math.min(STEPS - 1, Math.floor(at));
  const [a, b] = [outline[edge * (STEPS + 1) + i], outline[edge * (STEPS + 1) + i + 1]];
  return { x: mix(a.x, b.x, at - i), y: mix(a.y, b.y, at - i) };
};

type Warp = (point: Point) => Point;

function trace(ctx: Ctx, points: readonly Point[], warp: Warp, close = true) {
  points.forEach((point, i) => {
    const { x, y } = warp(point);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  if (close) ctx.closePath();
}

const segment = (a: Point, b: Point, bend = 0, steps = 8): Point[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const lift = Math.sin(t * Math.PI) * bend;
    return { x: mix(a.x, b.x, t) - (b.y - a.y) * lift, y: mix(a.y, b.y, t) + (b.x - a.x) * lift };
  });
const disc = (x: number, y: number, r: number): Point[] =>
  Array.from({ length: 16 }, (_, i) => ({ x: x + Math.cos((i / 16) * TAU) * r, y: y + Math.sin((i / 16) * TAU) * r }));

interface Marks {
  /** Colour of lines and patches on the body */
  line: string;
  patch: string;
  eye: string;
  pupil: string;
  /** Line width in pixels */
  width: number;
  /** 0 to 1, how much of the marking shows */
  show: number;
  detail: number;
}

function strokeLines(ctx: Ctx, lines: readonly Point[][], warp: Warp, color: string, width: number) {
  if (width < 0.3) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const line of lines) trace(ctx, line, warp, false);
  ctx.stroke();
}

function markBird(ctx: Ctx, outline: Outline, warp: Warp, { line, patch, eye, pupil, width, show, detail }: Marks) {
  // Each wing lies between its front edge and its rear edge.
  const across = (side: 0 | 1, u: number, v: number): Point => {
    const front = side === 0 ? onEdge(outline, 0, u * 0.42) : onEdge(outline, 1, 1 - u * 0.42);
    const rear = side === 0 ? onEdge(outline, 3, 1 - u * 0.62) : onEdge(outline, 2, u * 0.62);
    return { x: mix(front.x, rear.x, v), y: mix(front.y, rear.y, v) };
  };
  const feathers = Math.round(mix(3, 7, detail));
  const lines: Point[][] = [];
  for (const side of [0, 1] as const) {
    // A coloured band behind the front edge
    const reach = show * 0.36;
    const band = Array.from({ length: 13 }, (_, i) => across(side, 0.16 + (i / 12) * 0.84, 0.1));
    const back = Array.from({ length: 13 }, (_, i) => across(side, 1 - (i / 12) * 0.84, 0.1 + reach * (1 + 0.12 * Math.cos(i * Math.PI))));
    ctx.fillStyle = patch;
    ctx.beginPath();
    trace(ctx, [...band, ...back], warp);
    ctx.fill();
    for (let i = 1; i <= feathers; i++) {
      const u = 0.2 + (i / (feathers + 0.6)) * 0.8;
      lines.push(segment(across(side, u, 0.52), across(side, u + 0.02, mix(0.6, 0.97, show)), 0.06));
    }
  }
  const tail = onEdge(outline, 3, 0);
  for (const y of [-0.5, 0, 0.5]) lines.push(segment({ x: tail.x + 0.19, y: y * 0.03 }, { x: tail.x + mix(0.16, 0.035, show), y: y * 0.1 }));
  strokeLines(ctx, lines, warp, line, width * show);
  ctx.fillStyle = patch;
  ctx.beginPath();
  const beak = onEdge(outline, 0, 1);
  const lip = mix(0.02, 0.07, show);
  trace(ctx, [{ x: beak.x - lip, y: -0.026 }, beak, { x: beak.x - lip, y: 0.026 }], warp);
  ctx.fill();
  for (const y of [-0.026, 0.026]) {
    ctx.fillStyle = eye;
    ctx.beginPath();
    trace(ctx, disc(0.395, y, 0.02 * show), warp);
    ctx.fill();
    ctx.fillStyle = pupil;
    ctx.beginPath();
    trace(ctx, disc(0.399, y, 0.011 * show), warp);
    ctx.fill();
  }
}

function markFish(ctx: Ctx, outline: Outline, warp: Warp, { line, patch, eye, pupil, width, show, detail }: Marks) {
  /** Between the back (v = 0) and the belly (v = 1); u runs from the mouth to the fins. */
  const inside = (u: number, v: number): Point => {
    const [top, bottom] = [onEdge(outline, 1, 1 - u), onEdge(outline, 2, u)];
    return { x: mix(top.x, bottom.x, v), y: mix(top.y, bottom.y, v) };
  };
  const behind = (u: number, v: number): Point => {
    const [top, bottom] = [onEdge(outline, 0, 1 - u), onEdge(outline, 3, u)];
    return { x: mix(top.x, bottom.x, v), y: mix(top.y, bottom.y, v) };
  };
  const column = (at: (v: number) => Point, from: number, to: number) => Array.from({ length: 13 }, (_, i) => at(mix(from, to, i / 12)));
  ctx.fillStyle = patch;
  // Two broad bands over the body
  for (const [u, w] of [[0.6, 0.13], [0.84, 0.09]]) {
    const half = (w / 2) * mix(0.3, 1, show);
    ctx.beginPath();
    trace(ctx, [...column((v) => inside(u - half + Math.sin(v * Math.PI) * 0.05, v), 0.02, 0.98), ...column((v) => inside(u + half + Math.sin(v * Math.PI) * 0.06, v), 0.98, 0.02)], warp);
    ctx.fill();
  }
  const lines: Point[][] = [column((v) => inside(0.42 + Math.sin(v * Math.PI) * 0.09, v), 0.12, 0.88)];
  // Rays in the fins and in the tail
  const rays = Math.round(mix(2, 5, detail));
  for (let i = 0; i < rays; i++) {
    const u = mix(0.05, 0.3, i / rays);
    lines.push(segment(behind(u + 0.05, 0.16), behind(u, mix(0.12, 0.04, show))));
    lines.push(segment(behind(u + 0.05, 0.84), behind(u, mix(0.88, 0.96, show))));
    const v = (i + 0.5) / rays;
    lines.push(segment(behind(0.7, mix(0.5, v, 0.7)), behind(mix(0.75, 0.9, show), v)));
  }
  // Scales
  const rows = Math.round(mix(1, 4, detail));
  for (let k = 0; k < rows; k++) {
    for (let j = 0; j < 4; j++) {
      const [u, v] = [0.69 + k * 0.055 + (k > 1 ? 0.1 : 0), 0.24 + (j + (k % 2) * 0.5) * 0.15];
      const at = inside(u, v);
      lines.push(segment({ x: at.x, y: at.y - 0.022 }, { x: at.x, y: at.y + 0.022 }, -0.5, 5));
    }
  }
  const mouth = onEdge(outline, 1, 1);
  lines.push(segment({ x: mouth.x + 0.004, y: 0.006 }, { x: mouth.x + 0.05, y: 0.022 }, 0.15));
  strokeLines(ctx, lines, warp, line, width * show);
  const [ex, ey] = [mouth.x + 0.125, -0.035];
  ctx.fillStyle = eye;
  ctx.beginPath();
  trace(ctx, disc(ex, ey, mix(0.012, 0.034, show)), warp);
  ctx.fill();
  ctx.fillStyle = pupil;
  ctx.beginPath();
  trace(ctx, disc(ex - 0.004, ey, mix(0.006, 0.018, show)), warp);
  ctx.fill();
}

// scheme-mode: semantic — bg for the sky, a cool foreground for the water, strong foregrounds for birds, soft ones for fish
export const birdToFishMorph: PatternGenerator = {
  name: 'bird-to-fish-morph',
  displayName: 'Bird to Fish Morph',
  description:
    'Rows of birds change step by step into fish: the gaps between the wings close up and become the fish below, with sky at the top and water at the bottom. Interlocking tessellation, metamorphosis, optical puzzle.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const morphSpan = getParam(options, paramDefs, 'morphSpan');
    const detail = getParam(options, paramDefs, 'detail');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    const strength = (color: string) => contrastRatio(color, bg);
    const visible = fgColors.filter((color) => strength(color) >= 1.4);
    const pool = [...new Set(visible.length > 0 ? visible : fgColors)].sort((a, b) => strength(b) - strength(a));
    const ink = pool[0];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const deep = pool.filter((color) => strength(color) >= 2.6);
    const water = nearestHue(deep.length > 0 ? deep : pool, 212);
    const others = withoutColor(pool, water);
    const birds = others.slice(0, Math.max(1, Math.ceil(others.length / 2)));
    const soft = [...others.slice(birds.length), bg].filter(
      (color) => contrastRatio(color, water) >= 1.35 && birds.every((bird) => contrastRatio(color, bird) >= 1.35),
    );
    const fishes = soft.length > 0 ? soft : [bg];

    const { width, height } = enterVisibleFrame(ctx, options);
    const marginX = ((oversample - 1) * width) / 2;
    const marginY = ((oversample - 1) * height) / 2;
    const short = Math.min(width, height);
    // Less than one to one, so the figures stay recognisable when many rows fit in.
    const size = (WIDTH * figureSize * short) / granularity ** 0.75;
    const middle = height * (0.42 + whole() * 0.15);
    const span = morphSpan * Math.max(height * 0.5, size * 0.8);

    // ── Sky with a sun, water with light bands
    const [tilt, wave, phase, flip] = [((whole() - 0.5) * 0.46 * short) / width, 0.05 + whole() * 0.1, whole() * TAU, whole() < 0.5];
    // Half of the seeds send the birds to the left.
    if (flip) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    const bendAt = (x: number, y: number): Point => ({
      x: x + Math.sin((y / short) * 3 + phase) * wave * 0.5 * size,
      y: y + (x - width / 2) * tilt + Math.sin((x / short) * 2.6 + phase) * wave * size,
    });
    const waterline = segment({ x: -marginX - size, y: middle }, { x: width + marginX + size, y: middle }, 0, 60);
    ctx.fillStyle = water;
    ctx.beginPath();
    trace(ctx, waterline, ({ x, y }) => bendAt(x, y), false);
    ctx.lineTo(width + marginX + size, height + marginY);
    ctx.lineTo(-marginX - size, height + marginY);
    ctx.fill();
    const sunColor = nearestHue(pool, 45);
    const sunX = width * (0.1 + whole() * 0.8);
    const sunR = short * (0.14 + whole() * 0.11);
    ctx.fillStyle = lerpColor(bg, sunColor, night ? 0.4 : 0.45);
    ctx.beginPath();
    ctx.arc(sunX, middle * (0.3 + whole() * 0.3), sunR, 0, TAU);
    ctx.fill();
    ctx.lineCap = 'round';
    for (let i = 0; i < 9; i++) {
      const y = mix(height * 0.72, height * 1.0, (i % 3) / 2.4) + whole() * height * 0.05;
      const x = width * ((Math.floor(i / 3) + whole()) / 3);
      const long = short * (0.18 + whole() * 0.22);
      ctx.strokeStyle = lerpColor(water, bg, night ? 0.3 : 0.2);
      ctx.lineWidth = short * 0.018;
      ctx.beginPath();
      for (let k = 0; k <= 24; k++) ctx.lineTo(x + (k / 24 - 0.5) * long, y + Math.sin(k * 0.8) * short * 0.008);
      ctx.stroke();
    }

    // ── The net of figures, bent into slow waves
    const slide = whole();
    const stepY = TALL * size;
    const cols = Math.ceil(width * oversample / size / 2) + 2;
    const rows = Math.ceil((height + Math.abs(tilt) * width) * oversample / stepY / 2) + 2;
    const each = (visit: (x: number, y: number, col: number, row: number) => void) => {
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) visit(width / 2 + (col + slide) * size, middle + row * stepY, col, row);
      }
    };
    const lineWidth = Math.max(1, 0.009 * size);
    const plain = size < 26;

    /** `away` is 0 where the figures lock and 1 where one of them stands alone. */
    const warpFor = (x: number, y: number, row: number, away: number, rolls: readonly number[]): Warp => {
      const loose = away * away;
      const turn = (rolls[0] - 0.5) * 0.5 * loose;
      const scale = size * (1 + (rolls[1] - 0.6) * 0.3 * loose);
      const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
      const [ox, oy] = [x + ((row % 2) * 0.45 + (rolls[2] - 0.5) * 0.3) * size * loose, y + (rolls[3] - 0.5) * 0.2 * size * loose];
      return (point) => bendAt(ox + point.x * cos - point.y * sin, oy + point.x * sin + point.y * cos);
    };
    const seen = (x: number, y: number) => {
      const at = bendAt(x, y);
      return at.x > -marginX - size && at.x < width + marginX + size && at.y > -marginY - size && at.y < height + marginY + size;
    };

    const drawFigure = (kind: 'bird' | 'fish', x: number, y: number, col: number, row: number) => {
      if (!seen(x, y)) return;
      const isBird = kind === 'bird';
      // Birds stand alone above the middle, fish below it. On the other side they fade into the ground.
      const depth = ((isBird ? middle - y : y - middle) - stepY * 0.1) / span;
      const away = ease(depth);
      const gone = ease(-depth * 1.15 - 0.12);
      if (gone >= 1) return;
      const random = placeOf(isBird ? 1 : 2, row, col);
      const rolls = Array.from({ length: 6 }, random);
      const colors = isBird ? birds : fishes;
      const body = colors[Math.floor(rolls[4] * colors.length)];
      const outline = isBird ? blend(BIRD_TILE, BIRD_FREE, away) : blend(FISH_TILE, FISH_FREE, away);
      const warp = warpFor(x, y, row, away, rolls);
      ctx.globalAlpha = 1 - gone;
      ctx.fillStyle = body;
      ctx.beginPath();
      trace(ctx, outline, warp);
      if (away > 0) {
        ctx.strokeStyle = isBird ? bg : water;
        ctx.lineWidth = 0.03 * size * away;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      ctx.fill();
      if (gone <= 0) {
        const ground = isBird ? bg : water;
        const rest = withoutColor([...pool.filter((color) => color !== water || isBird), bg], body);
        const patch = contrastingColor(body, [rest[Math.floor(rolls[5] * rest.length)], ...rest, ground], 1.5);
        const show = mix(0.5, 1, away);
        (isBird ? markBird : markFish)(ctx, outline, warp, {
          line: lerpColor(body, contrastingColor(body, [ground, bg, ink], 1.6), mix(0.75, 1, away)),
          patch: lerpColor(body, patch, mix(0.55, 1, away)),
          eye: contrastingColor(body, [bg, ink], 1.6),
          pupil: contrastingColor(contrastingColor(body, [bg, ink], 1.6), [ink, bg], 1.6),
          width: lineWidth,
          show: plain ? 0 : show,
          detail,
        });
      }
      ctx.globalAlpha = 1;
    };
    // The figure that fades lies below the one that stands alone.
    each((x, y, col, row) => y <= middle && drawFigure('fish', x + (0.5 + TIP) * size, y - stepY / 2, col, row));
    each((x, y, col, row) => y > middle && drawFigure('bird', x, y, col, row));
    each((x, y, col, row) => y <= middle && drawFigure('bird', x, y, col, row));
    each((x, y, col, row) => y > middle && drawFigure('fish', x + (0.5 + TIP) * size, y - stepY / 2, col, row));
    ctx.restore();
  },
};
