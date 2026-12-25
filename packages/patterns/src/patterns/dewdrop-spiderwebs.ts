import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  nearestHue,
  pictureTest,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'webSize', label: 'Web Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dew', label: 'Dewdrops', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'wear', label: 'Wear (whole to torn)', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two twigs, as a share of the canvas's short side. A large web fills it. */
const SPAN = 0.92;

type Ctx = CanvasRenderingContext2D;

interface Web {
  hub: Point;
  corners: Point[];
  radius: number;
  spokes: number;
  rings: number;
  random: Rand;
  tone: number;
  /** Ends of the threads that tie the corners to the twigs */
  ties: Point[];
  spider: boolean;
  front: boolean;
}

interface WebLook {
  pane: string;
  thread: string;
  frame: string;
  drops: readonly string[];
  /** Drops at the edge, seen against the background */
  rimDrops: readonly string[];
  shine: string;
  thin: number;
}

/** Points of the outer frame: threads between the corners sag towards the hub. */
function frameLine({ hub, corners }: Web): Point[] {
  return corners.flatMap((from, i) => {
    const to = corners[(i + 1) % corners.length];
    const span = Math.hypot(to.x - from.x, to.y - from.y);
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const reach = Math.hypot(hub.x - mid.x, hub.y - mid.y) || 1;
    const pull = Math.min(0.42, (span * 0.3) / reach);
    const bend = { x: mid.x + (hub.x - mid.x) * pull, y: mid.y + (hub.y - mid.y) * pull };
    return Array.from({ length: 8 }, (_, s) => {
      const t = s / 8;
      const [a, b, c] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
      return { x: a * from.x + b * bend.x + c * to.x, y: a * from.y + b * bend.y + c * to.y };
    });
  });
}

/** Distance from the hub to the frame in direction `angle`. */
function reachOf(hub: Point, frame: readonly Point[], angle: number): number {
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  let best = 0;
  for (let i = 0; i < frame.length; i++) {
    const a = frame[i];
    const b = frame[(i + 1) % frame.length];
    const [ex, ey] = [b.x - a.x, b.y - a.y];
    const cross = dx * ey - dy * ex;
    if (Math.abs(cross) < 1e-9) continue;
    const [ax, ay] = [a.x - hub.x, a.y - hub.y];
    const t = (ax * ey - ay * ex) / cross;
    const s = (ax * dy - ay * dx) / cross;
    if (t > 0 && s >= -0.001 && s <= 1.001) best = best === 0 ? t : Math.min(best, t);
  }
  return best;
}

function drawDrop(ctx: Ctx, x: number, y: number, r: number, look: WebLook, color: string, px: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  if (r * px < 2.2) return;
  ctx.fillStyle = lerpColor(color, look.pane, 0.4);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.8, 0.12 * Math.PI, 0.88 * Math.PI);
  ctx.quadraticCurveTo(x, y + r * 0.45, x + r * 0.74, y + r * 0.3);
  ctx.fill();
  ctx.fillStyle = look.shine;
  ctx.beginPath();
  ctx.arc(x - r * 0.32, y - r * 0.34, r * 0.27, 0, TAU);
  ctx.fill();
}

/** Round garden spider, head down. Its body fits radius 1. */
function drawSpider(ctx: Ctx, body: string, mark: string, gap: string) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [stroke, w] of [[gap, 0.36], [body, 0.17]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      for (const [knee, kneeY, foot, footY] of [[0.95, 1.5, 0.75, 2.35], [1.35, 0.95, 1.75, 1.7], [1.35, 0.0, 1.95, 0.1], [1.05, -0.75, 1.4, -1.7]]) {
        ctx.moveTo(side * 0.25, 0.62);
        ctx.quadraticCurveTo(side * knee, kneeY * 0.7 + 0.1, side * knee, kneeY);
        ctx.lineTo(side * foot, footY);
      }
    }
    ctx.stroke();
  }
  ctx.fillStyle = body;
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.18;
  ctx.beginPath();
  ctx.ellipse(0, 0.78, 0.42, 0.44, 0, 0, TAU);
  ctx.stroke();
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, -0.28, 0.82, 0.94, 0, 0, TAU);
  ctx.stroke();
  ctx.fill();
  ctx.fillStyle = mark;
  ctx.beginPath();
  for (const [x, y, rx, ry] of [[0, -0.78, 0.14, 0.24], [0, -0.22, 0.15, 0.2], [-0.32, -0.42, 0.17, 0.1], [0.32, -0.42, 0.17, 0.1], [-0.26, 0.06, 0.13, 0.08], [0.26, 0.06, 0.13, 0.08], [-0.16, 0.95, 0.09, 0.09], [0.16, 0.95, 0.09, 0.09]]) {
    ctx.moveTo(x + rx, y);
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  }
  ctx.fill();
}

function drawWeb(ctx: Ctx, web: Web, look: WebLook, dew: number, wear: number, px: number) {
  const { hub, corners, spokes, rings, radius, random } = web;
  const frame = frameLine(web);
  const start = random() * TAU;
  const angles = Array.from({ length: spokes }, (_, i) => start + ((i + (random() - 0.5) * 0.62) / spokes) * TAU);
  const reach = angles.map((angle) => reachOf(hub, frame, angle));
  const at = (i: number, share: number): Point => {
    const k = ((i % spokes) + spokes) % spokes;
    return { x: hub.x + Math.cos(angles[k]) * reach[k] * share, y: hub.y + Math.sin(angles[k]) * reach[k] * share };
  };
  // Uneven ring distances, a little different on every spoke
  const wobble = Array.from({ length: spokes * (rings + 1) }, () => (random() - 0.5) * 0.3);
  const shareOf = (i: number, ring: number) => {
    const k = ((i % spokes) + spokes) % spokes;
    return 0.2 + ((ring + wobble[k * (rings + 1) + ring]) / rings) * 0.72;
  };
  const sag = (a: Point, b: Point): Point => {
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return { x: mid.x + (hub.x - mid.x) * 0.17, y: mid.y + (hub.y - mid.y) * 0.17 };
  };

  // Holes: a few places where the threads between two or three spokes are gone
  const holes = Array.from({ length: 3 }, () => ({
    spoke: Math.floor(random() * spokes),
    ring: Math.floor((0.45 + random() * 0.55) * rings),
    chance: random(),
    wide: 1 + Math.floor(random() * 2.4),
  }));
  const isTorn = (i: number, ring: number) =>
    holes.some((hole, index) => {
      if (hole.chance > wear * 1.25 - index * 0.2) return false;
      const away = Math.min((i - hole.spoke + spokes) % spokes, (hole.spoke - i + spokes) % spokes);
      return away < hole.wide && ring >= hole.ring - (hole.wide - away) * rings * 0.2 * (0.5 + wear);
    });

  // Ties to the twigs
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = look.frame;
  ctx.lineWidth = look.thin * 1.3;
  ctx.beginPath();
  corners.forEach((corner, i) => {
    ctx.moveTo(corner.x, corner.y);
    ctx.lineTo(web.ties[i].x, web.ties[i].y);
  });
  ctx.stroke();

  // The pane, cell by cell, so tears open it up
  const cell = (i: number, ring: number) => {
    const inner = ring === 0 ? 0 : shareOf(i, ring - 1);
    const innerNext = ring === 0 ? 0 : shareOf(i + 1, ring - 1);
    const [a, b] = [at(i, inner), at(i + 1, innerNext)];
    const [c, d] = [at(i + 1, shareOf(i + 1, ring)), at(i, shareOf(i, ring))];
    ctx.moveTo(a.x, a.y);
    const low = sag(a, b);
    ctx.quadraticCurveTo(low.x, low.y, b.x, b.y);
    ctx.lineTo(c.x, c.y);
    const high = sag(c, d);
    ctx.quadraticCurveTo(high.x, high.y, d.x, d.y);
    ctx.closePath();
  };
  ctx.fillStyle = look.pane;
  ctx.globalAlpha = web.front ? 0.93 : 1;
  ctx.beginPath();
  for (let i = 0; i < spokes; i++) for (let ring = 0; ring <= rings; ring++) if (!isTorn(i, ring)) cell(i, ring);
  ctx.fill();
  ctx.globalAlpha = 1;

  // Frame and spokes outside the pane, then threads on it
  ctx.beginPath();
  frame.forEach((point, i) => (i === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
  ctx.closePath();
  for (let i = 0; i < spokes; i++) {
    const torn = isTorn(i, rings) && isTorn(i - 1, rings);
    const [from, to] = [at(i, torn ? 0.2 : shareOf(i, rings)), at(i, torn && wear > 0.6 ? 0.66 : 1)];
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
  }
  ctx.stroke();
  ctx.strokeStyle = look.thread;
  ctx.lineWidth = look.thin;
  ctx.beginPath();
  for (let i = 0; i < spokes; i++) {
    let last = rings;
    while (last > 0 && isTorn(i, last) && isTorn(i - 1, last)) last--;
    const end = at(i, shareOf(i, last));
    ctx.moveTo(hub.x, hub.y);
    ctx.lineTo(end.x, end.y);
    for (let ring = 0; ring <= rings; ring++) {
      if (isTorn(i, ring)) continue;
      const [a, b] = [at(i, shareOf(i, ring)), at(i + 1, shareOf(i + 1, ring))];
      const low = sag(a, b);
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(low.x, low.y, b.x, b.y);
    }
    // Hub mesh
    for (const share of [0.06, 0.11]) {
      const [a, b] = [at(i, share), at(i + 1, share + 0.01)];
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
  }
  ctx.stroke();
  // Loose ends that hang from the edge of a hole
  ctx.strokeStyle = look.frame;
  ctx.beginPath();
  for (let i = 0; i < spokes; i++) {
    for (let ring = 1; ring <= rings; ring++) {
      if (!isTorn(i, ring) || isTorn(i - 1, ring)) continue;
      const from = at(i, shareOf(i, ring));
      const curl = wobble[i * (rings + 1) + ring] / 0.15;
      ctx.moveTo(from.x, from.y);
      ctx.quadraticCurveTo(from.x + curl * radius * 0.05, from.y + radius * 0.04, from.x + curl * radius * 0.02, from.y + radius * (0.07 + Math.abs(curl) * 0.05));
    }
  }
  ctx.stroke();

  // Dew: rows of drops on the threads, larger where they cross
  const size = Math.min(radius * 0.032, 0.0118) * (0.7 + dew * 0.5);
  const outer: WebLook = { ...look, pane: look.frame };
  const rimDrops = look.rimDrops;
  for (let i = 0; i < spokes; i++) {
    for (let ring = 0; ring <= rings; ring++) {
      const [chance, big, pick, mid] = [random(), random(), random(), random()];
      const colors = ring === rings ? rimDrops : look.drops;
      const color = colors[Math.floor(pick * pick * colors.length)];
      if (chance < 0.12 + dew * 0.72 && !(isTorn(i, ring) && isTorn(i - 1, ring))) {
        const { x, y } = at(i, shareOf(i, ring));
        const next = at(i + 1, shareOf(i + 1, ring));
        const room = Math.max(size * 0.45, Math.min(Math.hypot(next.x - x, next.y - y), (reach[i] * 0.72) / rings) * 0.44);
        const r = Math.min(room, size * (0.55 + big * big * 1.2) * (0.7 + 0.5 * (ring / rings)));
        drawDrop(ctx, x, y, r, ring === rings ? outer : look, color, px);
      }
      if (isTorn(i, ring) || ring < 2 || size * px < 1.6) continue;
      const [a, b] = [at(i, shareOf(i, ring)), at(i + 1, shareOf(i + 1, ring))];
      const low = sag(a, b);
      const span = Math.hypot(b.x - a.x, b.y - a.y);
      const count = Math.min(5, Math.floor((span / size) * 0.32 * (0.3 + dew * 0.7)));
      ctx.fillStyle = look.drops[0];
      ctx.beginPath();
      for (let k = 1; k <= count; k++) {
        const t = k / (count + 1);
        const x = (1 - t) ** 2 * a.x + 2 * t * (1 - t) * low.x + t * t * b.x;
        const y = (1 - t) ** 2 * a.y + 2 * t * (1 - t) * low.y + t * t * b.y;
        const r = size * (0.24 + 0.2 * Math.abs(Math.sin(mid * 9 + k * 2)));
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    }
  }
  // Large drops hang from the frame
  frame.forEach((point, i) => {
    if (i % 8 !== 0 && i % 4 === 0 && dew > 0.3) drawDrop(ctx, point.x, point.y + size * 0.9, size * 1.35, outer, rimDrops[rimDrops.length - 1], px);
  });
}

// scheme-mode: semantic — bg and strongest foreground for threads and dew, cool foregrounds for the panes, warm ones for twigs and leaves
export const dewdropSpiderwebs: PatternGenerator = {
  name: 'dewdrop-spiderwebs',
  displayName: 'Dewdrop Spiderwebs',
  description:
    'Large orb webs hang between leafy twigs after a damp night, with rows of shining dewdrops on sagging threads, a few torn holes and a small garden spider. Autumn morning, cobweb, Halloween.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const webSize = getParam(options, paramDefs, 'webSize');
    const dew = getParam(options, paramDefs, 'dew');
    const wear = getParam(options, paramDefs, 'wear');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const cool = [nearestHue(bright, 215), nearestHue(bright, 285), nearestHue(bright, 165)];
    const panes = cool.map((color) => (night ? lerpColor(color, bg, 0.52) : color));
    const thread = night ? ink : bg;
    const warm = nearestHue(bright, 45);
    const twig = lerpColor(nearestHue(bright, 14), night ? bg : ink, night ? 0.35 : 0.5);
    const leaves = [nearestHue(bright, 14), warm, nearestHue(bright, 130)];

    const unit = Math.min(width, height) / granularity;
    const angle = (whole() - 0.5) * 0.7;
    const seen = pictureTest(options, { unit, angle });
    const thin = Math.max(0.0036, 0.85 / unit);
    const span = SPAN * webSize;
    const reachPlane = Math.hypot(width, height) / 2 / unit;
    const cols = Math.ceil(reachPlane / span) + 2;

    /** Twig `j` runs from edge to edge; this is its place across at height `v`. */
    const twigs = new Map<number, (v: number) => number>();
    const twigAt = (j: number) => {
      const known = twigs.get(j);
      if (known) return known;
      const random = place(0, j);
      const [shift, a, b] = [(random() - 0.5) * 0.26, random() * TAU, random() * TAU];
      const line = (v: number) => (j + 0.5 + shift) * span + Math.sin(v * 2.3 + a) * 0.05 + Math.sin(v * 5.7 + b) * 0.016;
      twigs.set(j, line);
      return line;
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);

    // ── Twigs with leaves and buds
    const step = 0.06;
    const steps = Math.ceil(reachPlane / step) + 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let j = -cols; j <= cols; j++) {
      const line = twigAt(j);
      ctx.strokeStyle = twig;
      ctx.lineWidth = 0.024;
      ctx.beginPath();
      let drawing = false;
      for (let i = -steps; i <= steps; i++) {
        const v = i * step;
        if (!seen(line(v), v, 0.15)) {
          drawing = false;
          continue;
        }
        if (drawing) ctx.lineTo(line(v), v);
        else ctx.moveTo(line(v), v);
        drawing = true;
      }
      ctx.stroke();
      const every = 0.18;
      const count = Math.ceil(reachPlane / every) + 1;
      for (let i = -count; i <= count; i++) {
        const random = place(1, j, i);
        const [dv, long, lift, tone, kind, fork] = Array.from({ length: 6 }, random);
        const v = (i + dv * 0.5) * every;
        const u = line(v);
        if (!seen(u, v, 0.35)) continue;
        const side = i % 2 ? 1 : -1;
        const length = 0.1 + long * 0.13;
        const end = { x: u + side * length, y: v - length * (0.55 + lift * 0.6) };
        ctx.strokeStyle = twig;
        ctx.lineWidth = 0.0115;
        ctx.beginPath();
        ctx.moveTo(u, v);
        ctx.quadraticCurveTo(u + side * length * 0.5, v - length * 0.2, end.x, end.y);
        ctx.stroke();
        const color = leaves[Math.floor(tone * leaves.length)];
        const heads = kind < 0.6 ? 3 : 4;
        for (let k = 0; k < heads; k++) {
          const share = 0.45 + (k / (heads - 1)) * 0.55;
          const x = u + side * length * (share * 0.9 + share * share * 0.1);
          const y = v + (end.y - v) * share ** 1.5;
          ctx.save();
          ctx.translate(x, y);
          if (kind < 0.6) {
            const turn = Math.atan2(end.y - v, side * length) + (k === heads - 1 ? 0 : (k % 2 ? 1 : -1) * (0.75 + fork * 0.3));
            ctx.rotate(turn);
            const l = 0.075 + fork * 0.022;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.bezierCurveTo(l * 0.3, -l * 0.42, l * 0.7, -l * 0.34, l, 0);
            ctx.bezierCurveTo(l * 0.7, l * 0.34, l * 0.3, l * 0.42, 0, 0);
            ctx.fillStyle = k % 2 ? lerpColor(color, bg, 0.3) : color;
            ctx.fill();
            ctx.strokeStyle = contrastingColor(color, [bg, ink], 1.3);
            ctx.lineWidth = Math.max(0.0032, 0.7 / unit);
            ctx.beginPath();
            ctx.moveTo(l * 0.08, 0);
            ctx.lineTo(l * 0.8, 0);
            ctx.stroke();
          } else {
            // Berries
            const r = 0.0165;
            ctx.beginPath();
            ctx.arc((k % 2 ? 1 : -1) * r * 0.7, r * 0.4, r, 0, TAU);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.fillStyle = contrastingColor(color, [bg, ink], 1.3);
            ctx.beginPath();
            ctx.arc((k % 2 ? 1 : -1) * r * 0.7 - r * 0.3, r * 0.1, r * 0.28, 0, TAU);
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }

    // ── Plan the webs: large ones between two twigs, smaller ones across a twig in front of them
    const webs: Web[] = [];
    const rowStep = span * 1.02;
    const rows = Math.ceil(reachPlane / rowStep) + 2;
    for (let j = -cols; j <= cols; j++) {
      const [left, right] = [twigAt(j - 1), twigAt(j)];
      const offset = place(2, j)();
      for (let row = -rows; row <= rows; row++) {
        const random = place(3, j, row);
        const [du, dv, spokePick, tone, spider] = Array.from({ length: 5 }, random);
        const v = (row + (j % 2 ? 0.5 : 0) + (offset - 0.5) * 0.3 + (dv - 0.5) * 0.12) * rowStep;
        const middle = (left(v) + right(v)) / 2;
        const half = (right(v) - left(v)) / 2;
        if (!seen(middle, v, half * 1.6)) continue;
        const corners = [-0.92, 0.1, 0.95].map((share) => v + (share + (random() - 0.5) * 0.24) * half * 0.98);
        const others = [0.95, -0.08, -0.92].map((share) => v + (share + (random() - 0.5) * 0.24) * half * 0.98);
        const points = [
          ...corners.map((y) => ({ x: right(y) - 0.012, y })),
          ...others.map((y) => ({ x: left(y) + 0.012, y })),
        ];
        webs.push({
          hub: { x: middle + (du - 0.5) * half * 0.36, y: v - half * 0.1 },
          corners: points,
          radius: half,
          spokes: 14 + Math.floor(spokePick * 5),
          rings: Math.max(4, Math.min(10, Math.floor((half * unit) / 9))),
          random,
          tone: Math.floor(tone * 3),
          ties: points,
          spider: spider < 0.55,
          front: false,
        });
      }
    }
    for (let j = -cols; j <= cols; j++) {
      const line = twigAt(j);
      for (let row = -rows; row <= rows; row++) {
        const random = place(4, j, row);
        const [dv, du, sizePick, spokePick, tone, chance, turn] = Array.from({ length: 7 }, random);
        if (chance > 0.72) continue;
        const r = (0.16 + sizePick * 0.1) * webSize;
        const v = (row + (dv - 0.5) * 0.7) * rowStep;
        const hub = { x: line(v) + (du - 0.5) * 0.24 * webSize, y: v };
        if (!seen(hub.x, hub.y, r * 1.6)) continue;
        const count = 5 + (spokePick < 0.5 ? 0 : 1);
        const corners = Array.from({ length: count }, (_, i) => {
          const a = turn * TAU + ((i + (random() - 0.5) * 0.4) / count) * TAU;
          const far = r * (0.95 + random() * 0.35);
          return { x: hub.x + Math.cos(a) * far, y: hub.y + Math.sin(a) * far };
        });
        webs.push({
          hub,
          corners,
          radius: r,
          spokes: 10 + Math.floor(spokePick * 3),
          rings: Math.max(3, Math.min(6, Math.floor((r * unit) / 11))),
          random,
          tone: Math.floor(tone * 3) + 1,
          ties: corners.map(({ x, y }) => ({ x: hub.x + (x - hub.x) * 1.16, y: hub.y + (y - hub.y) * 1.16 })),
          spider: false,
          front: true,
        });
      }
    }

    for (const web of webs) {
      const pane = panes[web.tone % panes.length];
      const look: WebLook = {
        pane,
        thread: contrastingColor(pane, [thread, ink, bg], 1.8),
        frame: night ? lerpColor(ink, bg, 0.35) : lerpColor(pane, ink, 0.25),
        drops: [contrastingColor(pane, [thread, ink, bg], 1.8), contrastingColor(pane, [warm, thread], 2), contrastingColor(pane, [lerpColor(cool[2], thread, 0.45), thread], 2)],
        rimDrops: [warm, lerpColor(cool[2], thread, night ? 0.45 : 0.2)].map((color) => contrastingColor(bg, [color, pane], 1.35)),
        shine: bg,
        thin,
      };
      look.shine = contrastingColor(look.drops[0], [pane, bg, ink], 1.8);
      drawWeb(ctx, web, look, dew, wear, unit);
      if (!web.spider) continue;
      const { hub, radius } = web;
      const size = Math.max(0.026, Math.min(0.036, radius * 0.085));
      const down = Math.PI / 2 - angle;
      const drop = radius * 0.02;
      ctx.save();
      ctx.translate(hub.x + Math.cos(down) * drop, hub.y + Math.sin(down) * drop);
      ctx.rotate(-angle * 0.4);
      ctx.scale(size, size);
      const body = contrastingColor(pane, [warm, nearestHue(bright, 14), thread], 1.7);
      drawSpider(ctx, body, contrastingColor(body, [pane, ink, bg], 1.8), pane);
      ctx.restore();
    }
    ctx.restore();
  },
};
