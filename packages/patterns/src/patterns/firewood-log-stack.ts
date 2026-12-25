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
  { type: 'slider', key: 'logSize', label: 'Log Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'split', label: 'Split Logs', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'ringDetail', label: 'Ring Detail', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between neighbouring logs, as a share of the canvas's short side. */
const LOG_STEP = 0.235;
/** Dark gap that every log keeps to the border of its cell. */
const GAP = 0.0045;
/** One mouse lives in every stretch of wall of this size. */
const MOUSE_AREA = { w: 1.72, h: 1.08 };

type Ctx = CanvasRenderingContext2D;

interface Point {
  x: number;
  y: number;
}

interface Seed extends Point {
  weight: number;
}

/** Keep the part of a convex polygon where `p · direction <= limit`. */
function clipPolygon(polygon: Point[], dx: number, dy: number, limit: number): Point[] {
  const kept: Point[] = [];
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length];
    const [a, b] = [p.x * dx + p.y * dy - limit, q.x * dx + q.y * dy - limit];
    if (a <= 0) kept.push(p);
    if (a * b < 0) {
      const t = a / (a - b);
      kept.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  });
  return kept;
}

interface Edge {
  /** Outward direction and distance from the middle of the cell */
  angle: number;
  reach: number;
  length: number;
}

interface Cell extends Point {
  corners: Point[];
  edges: Edge[];
  /** Radius of the largest circle around the middle */
  inner: number;
}

/** Polygon of the wall that is nearest to one seed, measured from its own middle. */
function cellOf(seed: Seed, others: readonly Seed[], limit: number): Cell | undefined {
  let polygon: Point[] = [{ x: -limit, y: -limit }, { x: limit, y: -limit }, { x: limit, y: limit }, { x: -limit, y: limit }];
  for (const other of others) {
    const [dx, dy] = [other.x - seed.x, other.y - seed.y];
    const d = Math.hypot(dx, dy);
    if (d === 0 || d > limit * 1.6) continue;
    polygon = clipPolygon(polygon, dx / d, dy / d, (d * d + seed.weight - other.weight) / (2 * d) - GAP);
    if (polygon.length < 3) return undefined;
  }
  const corners = polygon.filter((p, i) => {
    const q = polygon[(i + 1) % polygon.length];
    return Math.hypot(p.x - q.x, p.y - q.y) > limit * 0.012;
  });
  if (corners.length < 3) return undefined;
  let [area, mx, my] = [0, 0, 0];
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % corners.length];
    const cross = p.x * q.y - q.x * p.y;
    area += cross;
    mx += (p.x + q.x) * cross;
    my += (p.y + q.y) * cross;
  });
  [mx, my] = [mx / (3 * area), my / (3 * area)];
  const own = corners.map(({ x, y }) => ({ x: x - mx, y: y - my }));
  const edges = own.map((p, i) => {
    const q = own[(i + 1) % own.length];
    const angle = Math.atan2(-(q.x - p.x), q.y - p.y);
    return { angle, reach: p.x * Math.cos(angle) + p.y * Math.sin(angle), length: Math.hypot(q.x - p.x, q.y - p.y) };
  });
  return { x: seed.x + mx, y: seed.y + my, corners: own, edges, inner: Math.min(...edges.map(({ reach }) => reach)) };
}

/** Outline of a whole log that fills its cell: nearly round, a little flat where it touches others. */
function roundOutline({ edges, inner }: Cell, stretch: number, count: number, random: Rand): Point[] {
  const wave = random() * TAU;
  return Array.from({ length: count }, (_, i) => {
    const a = (i / count) * TAU;
    let sum = 0;
    for (const { angle, reach } of edges) {
      const facing = Math.cos(a - angle);
      if (facing > 0) sum += (facing / reach) ** 9;
    }
    const r = Math.min(sum ** (-1 / 9), inner * stretch) * (1 + 0.012 * Math.sin(a * 5 + wave) + 0.008 * Math.sin(a * 11 + wave * 2));
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  });
}

/** Polygon with its corners rounded off. */
function traceRounded(ctx: Ctx, corners: readonly Point[], radius: number) {
  const count = corners.length;
  corners.forEach((p, i) => {
    const before = corners[(i + count - 1) % count];
    const after = corners[(i + 1) % count];
    const [a, b] = [Math.hypot(before.x - p.x, before.y - p.y), Math.hypot(after.x - p.x, after.y - p.y)];
    const r = Math.min(radius, a * 0.4, b * 0.4);
    const start = { x: p.x + ((before.x - p.x) / a) * r, y: p.y + ((before.y - p.y) / a) * r };
    const end = { x: p.x + ((after.x - p.x) / b) * r, y: p.y + ((after.y - p.y) / b) * r };
    if (i === 0) ctx.moveTo(start.x, start.y);
    else ctx.lineTo(start.x, start.y);
    ctx.quadraticCurveTo(p.x, p.y, end.x, end.y);
  });
  ctx.closePath();
}

interface Wood {
  bark: string;
  barkMark: string;
  /** Pale layer under the bark, the wood, its heart, and the lines on it */
  sap: string;
  face: string;
  heart: string;
  line: string;
  crack: string;
}

interface Grain {
  /** Add a ring to the path; 1 is the outside of the bark, 0 the middle of the tree */
  ring: (share: number) => void;
  /** Middle of the tree, and the direction and size of the visible part */
  pith: Point;
  from: number;
  sweep: number;
  radius: number;
  /** Share of the radius where the visible part starts */
  start: number;
}

/** The end of a log: bark, rings around an off-centre middle, and cracks. */
function drawGrain(ctx: Ctx, grain: Grain, wood: Wood, detail: number, pixel: number, random: Rand) {
  const { ring, pith, radius, start } = grain;
  const picks = Array.from({ length: 12 }, random);
  const barkShare = 1 - Math.min(0.16, Math.max(0.0125, 1.2 * pixel) / radius) * (0.9 + picks[0] * 0.35);
  const fill = (share: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ring(share);
    ctx.fill();
  };
  fill(1, wood.bark);
  const visible = radius * (1 - start);
  if (visible > 13 * pixel) {
    ctx.strokeStyle = wood.barkMark;
    ctx.lineWidth = radius * (1 - barkShare) * 0.42;
    ctx.setLineDash([radius * 0.07, radius * 0.15, radius * 0.03, radius * 0.11]);
    ctx.beginPath();
    ring((1 + barkShare) / 2 + 0.004);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  fill(barkShare, wood.sap);
  if (visible < 4 * pixel) return;
  fill(barkShare - 0.055 * (1 - start), wood.face);
  const heartShare = start + (0.34 + picks[1] * 0.24) * (1 - start);
  if (picks[2] < 0.8) fill(heartShare, wood.heart);

  // Years: wide and narrow ones take turns
  const wanted = Math.round((3.5 + detail * 6.5) * (0.85 + picks[3] * 0.3) * Math.min(1, 0.45 + visible / 0.16));
  const count = Math.max(2, Math.min(wanted, Math.floor(visible / (2.6 * pixel))));
  ctx.strokeStyle = wood.line;
  ctx.lineJoin = 'round';
  for (const [parity, thick] of [[0, 0.0034], [1, 0.0019]]) {
    ctx.lineWidth = Math.max(thick * (0.7 + detail * 0.5), 0.6 * pixel);
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (i % 2 !== parity) continue;
      const share = start + (barkShare - 0.09 - start) * ((i + 0.7 + (picks[4 + (i % 4)] - 0.5) * 0.5) / count) ** 0.9;
      ring(share);
    }
    ctx.stroke();
  }
  // Cracks run from the middle of the tree outwards
  if (visible < 10 * pixel) return;
  const cracks = 1 + Math.round(detail * 2.4 * (0.5 + picks[8]));
  ctx.fillStyle = wood.crack;
  ctx.beginPath();
  for (let i = 0; i < cracks; i++) {
    const a = grain.from + grain.sweep * (grain.sweep > 6 ? i / cracks + picks[9] : (i + 0.3 + picks[9] * 0.4) / cracks);
    const long = radius * (start + (1 - start) * (0.34 + picks[(10 + i) % 12] * 0.46)) * 0.94;
    const near = radius * start * 0.96;
    const w = Math.max(radius * (1 - start) * 0.03, 0.7 * pixel);
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const kink = (picks[(5 + i) % 12] - 0.5) * w * 3;
    const mid = (near + long) / 2;
    ctx.moveTo(pith.x + cos * near - sin * w, pith.y + sin * near + cos * w);
    ctx.lineTo(pith.x + cos * mid - sin * (kink + w * 0.7), pith.y + sin * mid + cos * (kink + w * 0.7));
    ctx.lineTo(pith.x + cos * long - sin * kink, pith.y + sin * long + cos * kink);
    ctx.lineTo(pith.x + cos * mid - sin * (kink - w * 0.7), pith.y + sin * mid + cos * (kink - w * 0.7));
    ctx.lineTo(pith.x + cos * near + sin * w, pith.y + sin * near - cos * w);
    ctx.closePath();
  }
  if (start === 0) {
    const r = Math.max(radius * 0.045, 0.8 * pixel);
    ctx.moveTo(pith.x + r, pith.y);
    ctx.arc(pith.x, pith.y, r, 0, TAU);
  }
  ctx.fill();
}

interface MouseColors {
  fur: string;
  belly: string;
  ear: string;
  dark: string;
  gap: string;
  nut: string;
  nutCap: string;
}

/** A mouse sitting in a hole of about radius 1, with a nut in its paws. */
function drawMouse(ctx: Ctx, colors: MouseColors, gapWidth: number) {
  const shape = (fill: string, width: number, trace: () => void) => {
    ctx.beginPath();
    trace();
    if (width > 0) {
      ctx.strokeStyle = colors.gap;
      ctx.lineJoin = 'round';
      ctx.lineWidth = width * 2;
      ctx.stroke();
    }
    ctx.fillStyle = fill;
    ctx.fill();
  };
  shape(colors.fur, gapWidth, () => ctx.ellipse(0, 0.52, 0.56, 0.46, 0, 0, TAU));
  shape(colors.belly, 0, () => ctx.ellipse(0, 0.62, 0.36, 0.34, 0, 0, TAU));
  for (const side of [-1, 1]) {
    shape(colors.fur, gapWidth, () => ctx.ellipse(side * 0.5, -0.5, 0.34, 0.37, side * 0.3, 0, TAU));
    shape(colors.ear, 0, () => ctx.ellipse(side * 0.5, -0.48, 0.21, 0.25, side * 0.3, 0, TAU));
  }
  shape(colors.fur, gapWidth, () => {
    ctx.moveTo(0, -0.58);
    ctx.bezierCurveTo(0.42, -0.6, 0.62, -0.26, 0.52, 0.02);
    ctx.bezierCurveTo(0.42, 0.26, 0.2, 0.34, 0, 0.34);
    ctx.bezierCurveTo(-0.2, 0.34, -0.42, 0.26, -0.52, 0.02);
    ctx.bezierCurveTo(-0.62, -0.26, -0.42, -0.6, 0, -0.58);
  });
  shape(colors.belly, 0, () => ctx.ellipse(0, 0.16, 0.23, 0.17, 0, 0, TAU));
  shape(colors.dark, 0, () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.24 + 0.075, -0.13);
      ctx.ellipse(side * 0.24, -0.13, 0.075, 0.09, 0, 0, TAU);
    }
    ctx.moveTo(-0.08, 0.05);
    ctx.quadraticCurveTo(0, 0.01, 0.08, 0.05);
    ctx.quadraticCurveTo(0.04, 0.14, 0, 0.14);
    ctx.quadraticCurveTo(-0.04, 0.14, -0.08, 0.05);
  });
  shape(colors.belly, 0, () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.24 + 0.05, -0.16);
      ctx.arc(side * 0.24 + 0.025, -0.16, 0.026, 0, TAU);
    }
  });
  ctx.strokeStyle = colors.dark;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (const [dy, ty] of [[0.1, 0.02], [0.15, 0.17], [0.19, 0.3]]) {
      ctx.moveTo(side * 0.2, dy);
      ctx.lineTo(side * 0.56, ty);
    }
  }
  ctx.stroke();
  shape(colors.nut, gapWidth * 0.7, () => {
    ctx.moveTo(-0.17, 0.5);
    ctx.bezierCurveTo(-0.18, 0.72, -0.06, 0.78, 0, 0.84);
    ctx.bezierCurveTo(0.06, 0.78, 0.18, 0.72, 0.17, 0.5);
    ctx.closePath();
  });
  shape(colors.nutCap, 0, () => ctx.roundRect(-0.2, 0.42, 0.4, 0.13, 0.06));
  for (const side of [-1, 1]) shape(colors.ear, gapWidth * 0.6, () => ctx.ellipse(side * 0.2, 0.62, 0.085, 0.07, side * 0.5, 0, TAU));
}

// scheme-mode: semantic — warm foregrounds as wood, the ink as bark and shadow, green as moss
export const firewoodLogStack: PatternGenerator = {
  name: 'firewood-log-stack',
  displayName: 'Firewood Log Stack',
  description:
    'A wall of stacked firewood seen from the end: round logs, halves and split wedges with off-centre rings, cracks, bark and birch, green moss, small mushrooms and a mouse in a gap. Woodpile, timber, cabin.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const logSize = getParam(options, paramDefs, 'logSize');
    const split = getParam(options, paramDefs, 'split');
    const ringDetail = getParam(options, paramDefs, 'ringDetail');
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
    const gold = nearestHue(bright, 40);
    const rust = nearestHue(bright, 16);
    const green = nearestHue(bright, 120);
    const shadow = lerpColor(deep, '#000000', night ? 0.3 : 0.2);
    const tones = single
      ? [lerpColor(pale, deep, 0.04), lerpColor(pale, deep, 0.2), lerpColor(pale, deep, 0.36)]
      : [lerpColor(gold, pale, 0.5), lerpColor(rust, pale, 0.34), lerpColor(lerpColor(gold, rust, 0.4), deep, 0.12)];
    const barks = single
      ? [lerpColor(deep, pale, 0.24), lerpColor(deep, pale, 0.34), lerpColor(deep, pale, 0.18)]
      : [lerpColor(deep, rust, night ? 0.42 : 0.4), lerpColor(deep, gold, night ? 0.34 : 0.36), lerpColor(deep, rust, night ? 0.26 : 0.2)];
    const woods: Wood[] = tones.map((face, i) => ({
      bark: barks[i],
      barkMark: lerpColor(barks[i], deep, 0.45),
      sap: lerpColor(face, pale, 0.5),
      face,
      heart: lerpColor(face, single ? deep : i === 0 ? gold : rust, single ? 0.14 : 0.42),
      line: lerpColor(face, deep, 0.42),
      crack: lerpColor(face, deep, 0.82),
    }));
    // Birch: white bark with dark marks around pale wood
    const birchFace = lerpColor(pale, single ? deep : gold, 0.14);
    woods.push({
      bark: lerpColor(pale, deep, 0.05),
      barkMark: lerpColor(deep, pale, 0.12),
      sap: lerpColor(birchFace, deep, 0.24),
      face: birchFace,
      heart: lerpColor(birchFace, single ? deep : rust, 0.2),
      line: lerpColor(birchFace, deep, 0.34),
      crack: lerpColor(birchFace, deep, 0.8),
    });

    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    ctx.fillStyle = shadow;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // ── Places in the wall: thick logs, thin ones, and groups of three small ones
    const step = LOG_STEP * logSize;
    const rise = step * 0.866;
    const shiftOf = (row: number) => (row & 1 ? 0.5 : 0);
    const holes = new Set<string>();
    const [areaCols, areaRows] = [Math.ceil(halfW / MOUSE_AREA.w) + 1, Math.ceil(halfH / MOUSE_AREA.h) + 1];
    for (let r = -areaRows; r <= areaRows; r++) {
      for (let c = -areaCols; c <= areaCols; c++) {
        const random = place(0, r, c);
        const [dx, dy] = [random(), random()];
        const row = Math.round(((r + (dy - 0.5) * 0.42) * MOUSE_AREA.h) / rise);
        const col = Math.round(((c + (r & 1 ? 0.5 : 0) + (dx - 0.5) * 0.5) * MOUSE_AREA.w) / step - shiftOf(row));
        holes.add(`${row},${col}`);
      }
    }
    const seedsAt = (row: number, col: number): Seed[] => {
      const random = place(1, row, col);
      const [dx, dy, kind, turn] = Array.from({ length: 4 }, random);
      const isHole = holes.has(`${row},${col}`);
      const loose = isHole ? 0.1 : 0.34;
      const x = (col + shiftOf(row) + (dx - 0.5) * loose) * step;
      const y = (row + (dy - 0.5) * loose) * rise;
      if (isHole) return [{ x, y, weight: 0.12 * step * step }];
      if (kind < 0.34) return [{ x, y, weight: 0.3 * step * step }];
      if (kind < 0.58) return [{ x, y, weight: 0.04 * step * step }];
      return [0, 1, 2].map((i) => {
        const a = (turn + i / 3) * TAU;
        return { x: x + Math.cos(a) * step * 0.31, y: y + Math.sin(a) * step * 0.31, weight: 0 };
      });
    };
    const rows = Math.ceil(halfH / rise) + 1;
    const cols = Math.ceil(halfW / step) + 1;
    const span = cols * 2 + 7;
    const seeds = new Map<number, Seed[]>();
    for (let row = -rows - 2; row <= rows + 2; row++) {
      for (let col = -cols - 2; col <= cols + 2; col++) seeds.set(row * span + col, seedsAt(row, col));
    }

    const extras: (() => void)[] = [];
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const own = seeds.get(row * span + col)!;
        if (!seen(own[0].x, own[0].y, step * 1.1)) continue;
        const around: Seed[] = [];
        for (let r = -2; r <= 2; r++) {
          for (let c = -2; c <= 2; c++) around.push(...seeds.get((row + r) * span + col + c)!);
        }
        own.forEach((seed, index) => {
          const cell = cellOf(seed, around, step * 1.2);
          if (!cell || cell.inner < step * 0.06 || !seen(cell.x, cell.y, step * 0.8)) return;
          const random = place(2, row, col, index);
          const [chance, turn, woodPick, sunk, mossy, offX, offY, small] = Array.from({ length: 8 }, random);
          const grainRandom = place(3, row, col, index);
          ctx.save();
          ctx.translate(cell.x, cell.y);
          if (holes.has(`${row},${col}`)) {
            const r = cell.inner * 0.98;
            const straw = lerpColor(single ? pale : gold, deep, 0.24);
            ctx.lineCap = 'round';
            for (const [tone, count, w] of [[lerpColor(straw, deep, 0.4), 22, 0.05], [straw, 20, 0.045]] as const) {
              ctx.strokeStyle = tone;
              ctx.lineWidth = Math.max(w * r, 0.8 * pixel);
              ctx.beginPath();
              for (let i = 0; i < count; i++) {
                const [px, a] = [(grainRandom() * 2 - 1) * 0.8, (grainRandom() - 0.5) * 0.9];
                const [y, long] = [(0.72 + grainRandom() * 0.22 - Math.abs(px) * 0.22) * r, (0.22 + grainRandom() * 0.2) * r];
                ctx.moveTo(px * r - Math.cos(a) * long, y - Math.sin(a) * long);
                ctx.quadraticCurveTo(px * r, y - 0.06 * r, px * r + Math.cos(a) * long, y + Math.sin(a) * long);
              }
              ctx.stroke();
            }
            const fur = contrastingColor(shadow, [lerpColor(single ? pale : lerpColor(ink, gold, 0.42), pale, single ? 0 : 0.3), pale], 3);
            extras.push(() => {
              ctx.save();
              ctx.translate(cell.x, cell.y - r * 0.02);
              ctx.scale(turn < 0.5 ? r * 0.98 : -r * 0.98, r * 0.98);
              const pink = lerpColor(single ? deep : rust, pale, single ? 0.55 : 0.4);
              ctx.lineCap = 'round';
              for (const [color, w] of [[shadow, 0.2], [pink, 0.095]] as const) {
                ctx.strokeStyle = color;
                ctx.lineWidth = Math.max(w, (1.2 * pixel) / r);
                ctx.beginPath();
                ctx.moveTo(0.4, 0.72);
                ctx.bezierCurveTo(1.0, 0.9, 0.7, 1.3, 1.02, 1.42);
                ctx.bezierCurveTo(1.24, 1.5, 1.36, 1.3, 1.22, 1.2);
                ctx.stroke();
              }
              drawMouse(
                ctx,
                { fur, belly: lerpColor(fur, pale, 0.66), ear: pink, dark: shadow, gap: shadow, nut: single ? lerpColor(deep, pale, 0.5) : lerpColor(gold, rust, 0.3), nutCap: lerpColor(deep, single ? pale : rust, 0.3) },
                Math.max(0.045, pixel / r),
              );
              ctx.restore();
            });
            ctx.restore();
            return;
          }

          const wood = woods[woodPick < 0.4 ? 0 : woodPick < 0.66 ? 1 : woodPick < 0.84 ? 2 : 3];
          const isThick = cell.inner > step * 0.34;
          const isWedge = isThick ? chance < split * 0.3 - 0.06 : chance < split * 1.15;
          let top: Point[];
          if (isWedge) {
            // A split piece: flat sides, and one side still covered by bark
            const target = turn * TAU;
            const bark = cell.edges.reduce((best, edge) => (edge.length * (1.6 + Math.cos(edge.angle - target)) > best.length * (1.6 + Math.cos(best.angle - target)) ? edge : best));
            const [nx, ny] = [Math.cos(bark.angle), Math.sin(bark.angle)];
            const depth = bark.reach - Math.min(...cell.corners.map(({ x, y }) => x * nx + y * ny));
            const radius = depth * (1.15 + offX * 0.5);
            const middle = cell.corners.reduce((sum, p, i) => {
              const q = cell.corners[(i + 1) % cell.corners.length];
              const isBark = Math.abs((p.x + q.x) * nx + (p.y + q.y) * ny - bark.reach * 2) < 1e-6;
              return isBark ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } : sum;
            }, { x: nx * bark.reach, y: ny * bark.reach });
            const pith = { x: middle.x - nx * radius, y: middle.y - ny * radius };
            ctx.beginPath();
            traceRounded(ctx, cell.corners, step * 0.055);
            ctx.save();
            ctx.clip();
            const sweep = Math.min(1.5, (bark.length / radius) * 0.8);
            drawGrain(
              ctx,
              {
                ring: (share) => {
                  ctx.moveTo(pith.x + radius * share, pith.y);
                  ctx.arc(pith.x, pith.y, radius * Math.max(0, share), 0, TAU);
                },
                pith,
                from: bark.angle - sweep / 2,
                sweep,
                radius,
                start: Math.max(0.03, 1 - depth / radius),
              },
              wood,
              ringDetail,
              pixel,
              grainRandom,
            );
            ctx.restore();
            top = cell.corners;
          } else {
            const isLarge = cell.inner > 16 * pixel;
            const outline = roundOutline(cell, isThick ? 1.17 : 1.3, isLarge ? 26 : 18, grainRandom);
            const pith = { x: (offX - 0.5) * cell.inner * 0.62, y: (offY - 0.5) * cell.inner * 0.62 };
            const ring = (share: number) =>
              traceClosedPath(ctx, outline.map(({ x, y }) => ({ x: pith.x + (x - pith.x) * share, y: pith.y + (y - pith.y) * share })), isLarge);
            const grain: Grain = { ring, pith, from: turn * TAU, sweep: TAU, radius: cell.inner, start: 0 };
            const cuts = isThick && chance > 1 - split * 0.62 ? (small < 0.3 ? 3 : 2) : 1;
            if (cuts === 1) {
              drawGrain(ctx, grain, wood, ringDetail, pixel, grainRandom);
            } else {
              // Split in place: a straight cut through the middle of the tree, the pieces a little apart
              const first = (turn - 0.5) * 1.5 + (offY < 0.35 ? Math.PI / 2 : 0);
              const parts = cuts === 2 ? [[0, Math.PI], [Math.PI, TAU]] : [[0, Math.PI], [Math.PI, Math.PI * 1.45], [Math.PI * 1.45, TAU]];
              const pieceSeed = grainRandom();
              for (const [i, [from, to]] of parts.entries()) {
                const middle = first + (from + to) / 2;
                const apart = Math.max(0.0055, 0.9 * pixel);
                const far = cell.inner * 3;
                ctx.save();
                ctx.translate(Math.cos(middle) * apart, Math.sin(middle) * apart);
                ctx.beginPath();
                ctx.moveTo(pith.x, pith.y);
                for (let k = 0; k <= 4; k++) {
                  const a = first + from + ((to - from) * k) / 4;
                  ctx.lineTo(pith.x + Math.cos(a) * far, pith.y + Math.sin(a) * far);
                }
                ctx.closePath();
                ctx.clip();
                drawGrain(ctx, { ...grain, from: first + from, sweep: to - from }, wood, ringDetail, pixel, place(4, row, col, index, i, Math.floor(pieceSeed * 1e6)));
                ctx.restore();
              }
            }
            top = outline;
          }
          // Some logs sit deeper in the wall
          if (sunk < 0.24) {
            ctx.fillStyle = withAlpha(shadow, 0.3);
            ctx.beginPath();
            if (isWedge) traceRounded(ctx, cell.corners, step * 0.055);
            else traceClosedPath(ctx, top);
            ctx.fill();
          }
          ctx.restore();

          // ── Moss and mushrooms on the upper side
          const upper = top
            .flatMap((p, i) => {
              const q = top[(i + 1) % top.length];
              const steps = Math.max(1, Math.round(Math.hypot(q.x - p.x, q.y - p.y) / 0.014));
              return Array.from({ length: steps }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / steps, y: p.y + ((q.y - p.y) * k) / steps }));
            })
            .filter(({ x, y }) => y < -Math.abs(x) * 0.55 - cell.inner * 0.2)
            .sort((p, q) => p.x - q.x);
          if (upper.length < 3) return;
          const cover = place(5, row, col, index);
          if (mossy < 0.2 && isThick) {
            const from = Math.floor(cover() * upper.length * 0.35);
            const cushions = upper.slice(from, from + Math.ceil(upper.length * 0.68)).map((p) => ({ ...p, r: 0.009 + cover() * 0.011, lift: cover() }));
            extras.push(() => {
              for (const [tone, dx, dy, scale] of [[lerpColor(green, deep, 0.42), 0, 0.002, 1.12], [lerpColor(green, deep, 0.08), -0.0015, -0.003, 0.84], [lerpColor(green, pale, 0.32), -0.003, -0.007, 0.34]] as const) {
                ctx.fillStyle = tone;
                ctx.beginPath();
                for (const { x, y, r } of cushions) {
                  const [px, py] = [cell.x + x * 0.97 + dx, cell.y + y * 0.97 + dy];
                  ctx.moveTo(px + r * scale, py);
                  ctx.arc(px, py, r * scale, 0, TAU);
                }
                ctx.fill();
              }
            });
          } else if (mossy > 0.91 && cell.inner > step * 0.2) {
            const spot = upper[Math.floor(upper.length * (0.3 + cover() * 0.4))];
            const cap = contrastingColor(shadow, [lerpColor(rust, pale, 0.1), pale], 2);
            const stem = lerpColor(pale, gold, single ? 0 : 0.12);
            extras.push(() => {
              for (const [dx, high, lean] of [[-0.019, 0.03, -0.2], [0.021, 0.025, 0.25], [0.002, 0.043, 0.04]]) {
                ctx.save();
                ctx.translate(cell.x + spot.x + dx, cell.y + spot.y + 0.008);
                ctx.rotate(lean);
                ctx.strokeStyle = stem;
                ctx.lineCap = 'round';
                ctx.lineWidth = Math.max(0.0075, pixel);
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(0, -high);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(-0.0165, -high + 0.002);
                ctx.bezierCurveTo(-0.016, -high - 0.021, 0.016, -high - 0.021, 0.0165, -high + 0.002);
                ctx.quadraticCurveTo(0, -high - 0.003, -0.0165, -high + 0.002);
                ctx.strokeStyle = shadow;
                ctx.lineWidth = Math.max(0.004, 0.8 * pixel);
                ctx.lineJoin = 'round';
                ctx.stroke();
                ctx.fillStyle = cap;
                ctx.fill();
                ctx.restore();
              }
            });
          }
        });
      }
    }
    for (const draw of extras) draw();
    ctx.restore();
  },
};
