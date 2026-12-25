import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'knotSize', label: 'Knot Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cordCount', label: 'Cords per Bundle', min: 3, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'looseness', label: 'Looseness', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type XY = readonly [number, number];

/** Smooth curve through `points`, as many short steps. */
function smooth(points: readonly XY[], closed = false, steps = 22): Point[] {
  const count = points.length;
  const at = (i: number) => (closed ? points[(i + count) % count] : points[Math.max(0, Math.min(count - 1, i))]);
  const curve: Point[] = [];
  for (let i = 0; i < (closed ? count : count - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) =>
        0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3);
      curve.push({ x: spline(0), y: spline(1) });
    }
  }
  const last = closed ? curve[0] : { x: points[count - 1][0], y: points[count - 1][1] };
  curve.push(last);
  return curve;
}

interface Strand {
  curve: Point[];
  closed: boolean;
  /** How far the cords spread at the start and at the end. 1 keeps them parallel. */
  fan: readonly [number, number];
  /** Share of the length over which they spread. */
  flare?: number;
}

const mirrored = (half: readonly XY[]): XY[] => [...half.slice(1).reverse().map(([x, y]): XY => [-x, y]), ...half];

/** Awaji knot: one bundle, three loops, both ends up. */
function awaji(loose: number): Strand[] {
  const wide = 0.94 + loose * 0.1;
  const half: XY[] = [
    [0, 0.68 + loose * 0.05],
    [0.36, 0.55],
    [0.44, 0.18],
    [0.14, -0.2],
    [-0.32, -0.46],
    [-0.8 * wide, -0.38],
    [-1.0 * wide, 0.0],
    [-0.76 * wide, 0.34],
    [-0.32, 0.3],
    [0.1, -0.04],
    [0.46, -0.46],
    [0.72, -0.82],
    [0.86, -1.12],
  ];
  return [{ curve: smooth(mirrored(half)), closed: false, fan: [2, 2] }];
}

/** Plum blossom: one closed bundle visits every second petal, so the middle weaves into a star. */
function plum(loose: number): Strand[] {
  const points: XY[] = [];
  for (let i = 0; i < 5; i++) {
    const petal = ((i * 2) / 5) * TAU - Math.PI / 2;
    const round = 0.32 + loose * 0.04;
    for (const turn of [-2.05, -1.05, 0, 1.05, 2.05]) {
      const out = 1.03 - round + Math.cos(turn) * round;
      const side = Math.sin(turn) * round;
      points.push([Math.cos(petal) * out - Math.sin(petal) * side, Math.sin(petal) * out + Math.cos(petal) * side]);
    }
    const pass = 0.23 + loose * 0.04;
    points.push([Math.cos(petal + TAU / 5) * pass, Math.sin(petal + TAU / 5) * pass]);
  }
  return [{ curve: smooth(points, true, 14), closed: true, fan: [1, 1] }];
}

/** Bow with two drooping loops and two tails, drawn as two crossing bundles. */
function bow(loose: number): Strand[] {
  const open = 0.3 + loose * 0.1;
  const half = (s: number): XY[] => [
    [s * -0.62, 0.98],
    [s * -0.34, 0.6],
    [s * -0.1, 0.18],
    [s * 0.12, -0.12],
    [s * 0.46, -open - 0.1],
    [s * 0.86, -open - 0.04],
    [s * 1.02, 0.0],
    [s * 0.82, open * 0.72],
    [s * 0.42, 0.14],
    [s * 0.02, -0.02],
  ];
  return [
    { curve: smooth(half(1)), closed: false, fan: [2.1, 1] },
    { curve: smooth(half(-1)), closed: false, fan: [2.1, 1] },
  ];
}

/** Knot from `loops` petals around a ring, for the small blossoms. */
function rosette(loops: number, inner: number, loop: number): Strand[] {
  const curve = Array.from({ length: loops * 40 + 1 }, (_, i): Point => {
    const t = (i / (loops * 40)) * TAU;
    return {
      x: inner * Math.sin(t) + loop * Math.sin(t * (1 - loops)),
      y: -(inner * Math.cos(t) + loop * Math.cos(t * (1 - loops))),
    };
  });
  return [{ curve, closed: true, fan: [1, 1] }];
}

interface Bundle {
  cords: string[];
  /** Cord width and distance between cord centres. */
  width: number;
  pitch: number;
  paper: string;
  /** Fine wrapping marks, for cords wide enough to show them. */
  wrapped: boolean;
}

interface Laid {
  sides: Point[][];
  curve: Point[];
}

function layCords(strand: Strand, bundle: Bundle): Laid {
  const { curve, closed, fan, flare = 0.15 } = strand;
  const last = curve.length - 1;
  const count = bundle.cords.length;
  const normals = curve.map((_, i): Point => {
    const from = i === 0 ? (closed ? curve[last - 1] : curve[0]) : curve[i - 1];
    const to = i === last ? (closed ? curve[1] : curve[last]) : curve[i + 1];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: -(to.y - from.y) / length, y: (to.x - from.x) / length };
  });
  const ends = Math.max(1, last * flare);
  const sides = Array.from({ length: count }, (_, c) =>
    curve.map((point, i) => {
      const nearStart = Math.max(0, 1 - i / ends) ** 1.6;
      const nearEnd = Math.max(0, 1 - (last - i) / ends) ** 1.6;
      const spread = 1 + (fan[0] - 1) * nearStart + (fan[1] - 1) * nearEnd;
      const offset = (c - (count - 1) / 2) * bundle.pitch * spread;
      return { x: point.x + normals[i].x * offset, y: point.y + normals[i].y * offset };
    }),
  );
  return { sides, curve };
}

function strokeRun(ctx: Ctx, points: readonly Point[], from: number, to: number): void {
  ctx.beginPath();
  for (let i = from; i <= to; i++) {
    if (i === from) ctx.moveTo(points[i].x, points[i].y);
    else ctx.lineTo(points[i].x, points[i].y);
  }
  ctx.stroke();
}

function drawRun(ctx: Ctx, laid: Laid, bundle: Bundle, from: number, to: number): void {
  bundle.cords.forEach((color, c) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = bundle.width;
    strokeRun(ctx, laid.sides[c], from, to);
    if (!bundle.wrapped) return;
    ctx.strokeStyle = contrastRatio(color, '#ffffff') < 1.6 ? darken(color, 0.82) : lighten(color, 0.38);
    ctx.lineWidth = bundle.width * 0.2;
    strokeRun(ctx, laid.sides[c], from, to);
  });
}

/** Draw bundles that pass over and under each other in turn. */
function drawKnot(ctx: Ctx, strands: readonly Strand[], bundle: Bundle): void {
  const laid = strands.map((strand) => layCords(strand, bundle));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  laid.forEach((l) => drawRun(ctx, l, bundle, 0, l.curve.length - 1));

  // Every place where centre lines cross, as positions along both strands.
  const crossings: { strand: number; at: number; id: number }[][] = laid.map(() => []);
  let id = 0;
  for (let a = 0; a < laid.length; a++) {
    for (let b = a; b < laid.length; b++) {
      const p = laid[a].curve;
      const q = laid[b].curve;
      for (let i = 0; i < p.length - 1; i++) {
        for (let j = a === b ? i + 2 : 0; j < q.length - 1; j++) {
          if (Math.abs(p[i].x - q[j].x) > 0.12 || Math.abs(p[i].y - q[j].y) > 0.12) continue;
          const rx = p[i + 1].x - p[i].x;
          const ry = p[i + 1].y - p[i].y;
          const sx = q[j + 1].x - q[j].x;
          const sy = q[j + 1].y - q[j].y;
          const d = rx * sy - ry * sx;
          if (d === 0) continue;
          const t = ((q[j].x - p[i].x) * sy - (q[j].y - p[i].y) * sx) / d;
          const u = ((q[j].x - p[i].x) * ry - (q[j].y - p[i].y) * rx) / d;
          if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
          crossings[a].push({ strand: a, at: i, id });
          crossings[b].push({ strand: b, at: j, id });
          id++;
        }
      }
    }
  }
  const seen = new Set<number>();
  const reachOf = bundle.pitch * bundle.cords.length;
  crossings.forEach((list, s) => {
    list.sort((x, y) => x.at - y.at);
    const { curve } = laid[s];
    const last = curve.length - 1;
    list.forEach((crossing, k) => {
      const over = laid.length > 1 ? (k + s) % 2 === 0 : k % 2 === 0;
      if (!over || seen.has(crossing.id)) return;
      seen.add(crossing.id);
      const before = k > 0 ? (list[k - 1].at + crossing.at) / 2 : 0;
      const after = k < list.length - 1 ? (list[k + 1].at + crossing.at) / 2 : last;
      const walk = (direction: 1 | -1, limit: number) => {
        let i = crossing.at;
        let length = 0;
        while (length < reachOf * 0.95 && (direction > 0 ? i < limit - 1 : i > limit + 1)) {
          length += Math.hypot(curve[i + direction].x - curve[i].x, curve[i + direction].y - curve[i].y);
          i += direction;
        }
        return i;
      };
      const from = Math.max(0, walk(-1, before));
      const to = Math.min(last, walk(1, after));
      ctx.lineCap = 'butt';
      ctx.strokeStyle = bundle.paper;
      ctx.lineWidth = bundle.pitch * (bundle.cords.length - 1) + bundle.width + bundle.pitch * 0.85;
      strokeRun(ctx, curve, from, to);
      drawRun(ctx, laid[s], bundle, Math.max(0, from - 1), Math.min(last, to + 1));
    });
  });
}

/** A short wrap that holds a bundle together at (x, y). `angle` is the direction of the held cords. */
function drawWrap(ctx: Ctx, x: number, y: number, angle: number, length: number, bundle: Bundle, colors: readonly string[]): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.lineCap = 'round';
  const turns = colors.length;
  const pitch = bundle.pitch;
  ctx.strokeStyle = bundle.paper;
  ctx.lineWidth = pitch * turns + pitch * 0.8;
  ctx.beginPath();
  ctx.moveTo(0, -length);
  ctx.quadraticCurveTo(pitch * 0.9, 0, 0, length);
  ctx.stroke();
  for (let i = 0; i < turns; i++) {
    const at = (i - (turns - 1) / 2) * pitch;
    ctx.strokeStyle = colors[i];
    ctx.lineWidth = bundle.width;
    ctx.beginPath();
    ctx.moveTo(at, -length);
    ctx.quadraticCurveTo(at + pitch * 0.9, 0, at, length);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBow(ctx: Ctx, bundle: Bundle, loose: number): void {
  drawKnot(ctx, bow(loose), bundle);
  drawWrap(ctx, 0, 0, 0, 0.17, bundle, bundle.cords.slice(0, 3));
}

/** Crane from separate bundles: tail, two looped wings, a long neck and a wrapped body. */
function drawCrane(ctx: Ctx, bundle: Bundle, loose: number, accent: string, ink: string): void {
  const strand = (points: readonly XY[], fan: readonly [number, number] = [1, 1]): Strand => ({ curve: smooth(points), closed: false, fan });
  const open = 0.9 + loose * 0.2;
  const paper = (part: Strand) => {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = bundle.paper;
    ctx.lineWidth = bundle.pitch * (bundle.cords.length + 0.7);
    strokeRun(ctx, part.curve, 0, part.curve.length - 1);
  };
  const part = (one: Strand) => {
    paper(one);
    drawKnot(ctx, [one], bundle);
  };
  // Tail
  part({ ...strand([[0.02, 0.36], [-0.34, 0.45], [-0.7, 0.6], [-1.02, 0.8]], [1, 2.6]), flare: 0.8 });
  // Far wing, then near wing
  part(strand([[0.0, 0.3], [0.1, -0.1], [0.3 * open, -0.62], [0.2, -0.98], [-0.06, -0.84], [-0.1, -0.36], [-0.02, 0.3]]));
  part(strand([[0.0, 0.34], [-0.2, 0.02], [-0.52, -0.38 * open], [-0.94, -0.62], [-1.04, -0.3], [-0.68, 0.04], [-0.06, 0.38]]));
  // Neck
  const neck = strand([[-0.12, 0.42], [0.24, 0.44], [0.52, 0.24], [0.54, -0.1], [0.62, -0.42], [0.86, -0.5]], [1, 0.72]);
  part(neck);
  // Head with its red crown, and the beak
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(0.88, -0.6);
  ctx.quadraticCurveTo(1.05, -0.5, 1.26, -0.4);
  ctx.quadraticCurveTo(1.04, -0.4, 0.88, -0.4);
  ctx.closePath();
  ctx.fill();
  const head = bundle.pitch * bundle.cords.length * 0.5;
  ctx.beginPath();
  ctx.arc(0.87, -0.5, head, 0, TAU);
  ctx.fillStyle = accent;
  ctx.fill();
  drawWrap(ctx, 0.02, 0.37, 0.12, 0.17, bundle, bundle.cords.slice(0, 3));
}

/** Pine needles, a paper bead or a single curl of cord. */
function drawTrifle(ctx: Ctx, kind: number, colors: readonly string[], rand: Rand): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const turn = rand();
  if (kind < 0.35) {
    ctx.lineWidth = 0.13;
    for (let i = -1; i <= 1; i++) {
      ctx.save();
      ctx.translate(0, 0.85);
      ctx.rotate(i * 0.62);
      ctx.strokeStyle = colors[Math.abs(i)];
      ctx.beginPath();
      ctx.moveTo(-0.2, -1.6);
      ctx.lineTo(0, 0);
      ctx.lineTo(0.2, -1.6);
      ctx.stroke();
      ctx.restore();
    }
  } else if (kind < 0.7) {
    ctx.beginPath();
    ctx.arc(0, 0, 0.5, 0, TAU);
    ctx.fillStyle = colors[0];
    ctx.fill();
    ctx.strokeStyle = colors[1 % colors.length];
    ctx.lineWidth = 0.13;
    for (const r of [0.76, 0.98]) {
      ctx.beginPath();
      ctx.arc(0, 0, r, turn * TAU, turn * TAU + 4.4);
      ctx.stroke();
    }
  } else {
    ctx.strokeStyle = colors[0];
    ctx.lineWidth = 0.17;
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      ctx.lineTo((t * 2 - 1) * 0.95 + Math.sin(t * TAU * 1.5) * 0.34, Math.cos(t * TAU * 1.5) * 0.42);
    }
    ctx.stroke();
  }
}

// scheme-mode: semantic — two or three fgColors per bundle on bg paper
export const mizuhikiCordKnots: PatternGenerator = {
  name: 'mizuhiki-cord-knots',
  displayName: 'Mizuhiki Cord Knots',
  description:
    'Japanese gift-envelope knots tied from flat bundles of paper cord: awaji knots, plum blossoms, bows and cranes with fanned ends, spaced out on plain washi paper. New Year, wedding.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const knotSize = getParam(options, paramDefs, 'knotSize');
    const cordCount = Math.round(getParam(options, paramDefs, 'cordCount'));
    const looseness = getParam(options, paramDefs, 'looseness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const table = forkRand(rand);
    const colors = [...new Set(withoutColor(fgColors, bg))];
    const visible = colors.filter((color) => contrastRatio(color, bg) >= 1.6);
    const usable = visible.length > 0 ? visible : colors;
    const ink = usable.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const firstKind = Math.floor(table() * 4);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.035,
      tiers: [
        { radius: 0.275 * knotSize, jitter: 0.08 },
        { radius: 0.145 * knotSize, jitter: 0.12 },
        { radius: 0.036 * knotSize, jitter: 0.25, fill: 0.55 },
      ],
    });

    for (const item of items) {
      const random = item.rand;
      const [kindRoll, colorRoll, secondRoll, orderRoll, flip] = Array.from({ length: 5 }, random);
      const main = usable[Math.floor(colorRoll * usable.length)];
      const others = usable.filter((color) => color !== main);
      const second = others.length > 0 ? others[Math.floor(secondRoll * others.length)] : lerpColor(main, bg, 0.45);
      const third = others.length > 1 ? others[Math.floor(secondRoll * others.length + 1) % others.length] : main;
      const kind = Math.floor(kindRoll * 4 + firstKind) % 4;
      const tilt = item.rotation - Math.PI;

      const cords = Array.from({ length: cordCount }, (_, i) => {
        if (orderRoll < 0.4) return i < cordCount / 2 ? main : second;
        if (orderRoll < 0.75) return i === 0 || i === cordCount - 1 ? main : second;
        return [main, second, third][Math.min(2, Math.floor((i / cordCount) * 3))];
      });
      const total = (item.tier === 0 ? 0.29 : 0.32) - looseness * 0.1;
      const pitch = (total * (0.78 + cordCount * 0.055)) / cordCount;
      const bundle: Bundle = { cords, pitch, width: pitch * 0.8, paper: bg, wrapped: pitch * item.r > 5 };

      ctx.save();
      ctx.translate(item.x, item.y);
      if (item.tier === 2) {
        ctx.rotate(item.rotation);
        ctx.scale(item.r, item.r);
        if (item.r >= 6) {
          drawTrifle(ctx, kindRoll, [main, second, main], random);
        } else if (kindRoll < 0.4) {
          // Thin strokes would turn into specks at this size, so only plain beads stay.
          ctx.beginPath();
          ctx.arc(0, 0, 0.6, 0, TAU);
          ctx.fillStyle = main;
          ctx.fill();
        }
      } else if (kind === 0) {
        ctx.rotate(tilt * 0.14 + (flip < 0.3 ? Math.PI : 0));
        ctx.scale(item.r * 0.9, item.r * 0.9);
        ctx.translate(0, 0.16);
        drawKnot(ctx, awaji(looseness), bundle);
      } else if (kind === 1) {
        ctx.rotate(tilt);
        ctx.scale(item.r, item.r);
        if (item.tier === 0) drawKnot(ctx, plum(looseness), bundle);
        else drawKnot(ctx, rosette(5, 0.56, 0.4 + looseness * 0.03), bundle);
      } else if (kind === 2) {
        ctx.rotate(tilt * 0.16);
        ctx.scale(item.r, item.r);
        ctx.translate(0, -0.18);
        drawBow(ctx, bundle, looseness);
      } else {
        ctx.rotate(tilt * 0.08);
        ctx.scale(item.r * (flip < 0.5 ? -0.88 : 0.88), item.r * 0.88);
        ctx.translate(-0.04, 0.06);
        const accent = contrastingColor(main, [second, third, ink], 1.3);
        drawCrane(ctx, bundle, looseness, accent, ink);
      }
      ctx.restore();
    }
  },
};
