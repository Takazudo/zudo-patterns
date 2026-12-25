import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  bristleStroke,
  contrastingColor,
  forkPlaces,
  forkRand,
  nearestHue,
  pictureTest,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const SCENES = ['Mixed', 'Town', 'Mountains', 'Forest', 'Bold angles'] as const;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tapeWidth', label: 'Tape Width', min: 0.7, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paintLoose', label: 'Loose Paint', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  {
    type: 'select',
    key: 'scene',
    label: 'Scene',
    options: SCENES.map((label, value) => ({ value, label })),
    defaultValue: 0,
  },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Corner = readonly [number, number];

/** One sheet of the plane: a picture with paper all around it. Lengths are shares of the short side. */
const HALF_WIDTH = 0.86;
const HALF_HEIGHT = 0.425;
const PITCH_X = 1.86;
const PITCH_Y = 0.99;
/** Below this many pixels a sheet shows fewer and larger shapes. */
const SMALL_SHEET = 170;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface Colors {
  bg: string;
  light: string;
  dark: string;
  pool: string[];
}

/** Paints one picture. Shapes come in picture units; brush work happens in pixels. */
class Painter {
  constructor(
    private readonly ctx: Ctx,
    private readonly rand: Rand,
    private readonly colors: Colors,
    private readonly place: { x: number; y: number; unit: number; tilt: number },
    private readonly tape: number,
    private readonly loose: number,
  ) {}

  get small(): boolean {
    return this.place.unit < SMALL_SHEET;
  }

  px([x, y]: Corner): Point {
    const { x: cx, y: cy, unit, tilt } = this.place;
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    return { x: cx + (x * cos - y * sin) * unit, y: cy + (x * sin + y * cos) * unit };
  }

  private trace(points: readonly Point[]) {
    this.ctx.beginPath();
    points.forEach(({ x, y }, i) => (i === 0 ? this.ctx.moveTo(x, y) : this.ctx.lineTo(x, y)));
    this.ctx.closePath();
  }

  /** One brush stroke. Below a few pixels nobody can see single bristles, so three plain lines take their place. */
  private brush(random: Rand, path: readonly [Point, Point, Point], width: number, color: string, dryness: number, spacing: number) {
    if (width >= 10) {
      bristleStroke(this.ctx, random, path, { width, color, dryness, bristles: Math.max(5, width / spacing) });
      return;
    }
    const { ctx } = this;
    const [a, b, c] = path;
    const length = Math.hypot(c.x - a.x, c.y - a.y) || 1;
    const [nx, ny] = [-(c.y - a.y) / length, (c.x - a.x) / length];
    const dry = Math.min(0.8, (width / length) * (0.2 + dryness * 1.6));
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineWidth = width * 0.44;
    ctx.beginPath();
    for (const side of [-1, 0, 1]) {
      const off = side * width * 0.32;
      const end = 1 - dry * random();
      const [ex, ey] = [mix(b.x, c.x, end * 2 - 1), mix(b.y, c.y, end * 2 - 1)];
      ctx.moveTo(a.x + nx * off, a.y + ny * off);
      ctx.quadraticCurveTo(b.x + nx * off, b.y + ny * off, ex + nx * off, ey + ny * off);
    }
    ctx.stroke();
  }

  /**
   * One area between strips of tape: bare paper, a thin first coat, then strokes
   * that run over the tape. An `open` area has no tape at its far end; there the
   * strokes run dry near the border of the picture.
   */
  field(corners: readonly Corner[], color: string, angle: number, { open = false, brush = 0.062 } = {}) {
    const { ctx, loose } = this;
    const { bg, light, dark } = this.colors;
    const random = forkRand(this.rand);
    const width = Math.max(4 / this.place.unit, brush * (0.9 + random() * 0.25));
    const other = lerpColor(color, contrastRatio(color, '#000000') > 6 ? dark : light, 0.16);
    ctx.save();
    this.trace(corners.map((corner) => this.px(corner)));
    ctx.clip();
    if (!open) {
      ctx.fillStyle = lerpColor(color, bg, 0.2 + 0.5 * loose);
      ctx.fill();
    }
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const along = corners.map(([x, y]) => x * dx + y * dy);
    const across = corners.map(([x, y]) => y * dx - x * dy);
    const step = width * (0.72 + 0.16 * loose);
    const dryness = 0.12 + 0.6 * loose;
    for (let v = Math.max(-1.2, Math.min(...across)) + width * 0.25; v < Math.min(1.2, Math.max(...across)) + width * 0.25; v += step) {
      const [sway, lift, tone] = [random() - 0.5, random(), random()];
      const reversed = random() < 0.5 && !open;
      // The chord of the area at this height, a brush wide.
      let first = Infinity;
      let last = -Infinity;
      for (const level of [v - width * 0.45, v, v + width * 0.45]) {
        for (let i = 0; i < corners.length; i++) {
          const j = (i + 1) % corners.length;
          if (across[i] < level !== across[j] < level) {
            const at = mix(along[i], along[j], (level - across[i]) / (across[j] - across[i]));
            first = Math.min(first, at);
            last = Math.max(last, at);
          }
        }
      }
      if (last <= first) continue;
      let start = first - width * 0.5;
      let end = last + width * (0.4 + 1.7 * dryness);
      if (open) {
        const [ox, oy] = [-v * dy, v * dx];
        const edgeX = Math.abs(dx) < 1e-6 ? Infinity : (Math.sign(dx) * HALF_WIDTH - ox) / dx;
        const edgeY = Math.abs(dy) < 1e-6 ? Infinity : (Math.sign(dy) * HALF_HEIGHT - oy) / dy;
        end = Math.min(edgeX, edgeY) + (lift - 0.3) * 0.07 + width * dryness * 0.9;
        if (end < start + width) continue;
      }
      if (reversed) [start, end] = [end - width * (1.7 * dryness - 0.1), start - width * 1.7 * dryness];
      const at = (s: number, off: number) => this.px([s * dx - (v + off) * dy, s * dy + (v + off) * dx]);
      const path = [at(start, 0), at(mix(start, end, 0.5), sway * width * 0.35), at(end, sway * width * 0.2)] as const;
      this.brush(forkRand(random), path, width * this.place.unit * 1.12, tone < 0.36 ? other : color, dryness, 2.4);
    }
    ctx.restore();
  }

  /** Pull the tape off: straight bare lines that run a little past their corners, with a few bleeds. */
  lines(edges: readonly (readonly [Corner, Corner])[], paints: readonly string[], over = 0.022) {
    const { ctx } = this;
    const random = forkRand(this.rand);
    ctx.lineCap = 'butt';
    for (const [a, b] of edges) {
      const [from, to] = [this.px(a), this.px(b)];
      const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      const [tx, ty] = [(to.x - from.x) / length, (to.y - from.y) / length];
      const [before, after] = [random() * over * this.place.unit, random() * over * this.place.unit];
      ctx.strokeStyle = this.colors.bg;
      ctx.lineWidth = this.tape;
      ctx.beginPath();
      ctx.moveTo(from.x - tx * before, from.y - ty * before);
      ctx.lineTo(to.x + tx * after, to.y + ty * after);
      ctx.stroke();
      const bleeds = Math.min(4, Math.floor((length / this.tape) * 0.045 + random()));
      for (let i = 0; i < bleeds; i++) {
        const at = (0.1 + random() * 0.8) * length;
        const side = random() < 0.5 ? -1 : 1;
        const reach = this.tape * (0.2 + random() * 0.35);
        const half = this.tape * (0.4 + random() * 1.1);
        const paint = paints[Math.floor(random() * paints.length)];
        if (this.tape < 3) continue;
        const edge = side * this.tape * 0.56;
        const spot = (s: number, off: number): [number, number] => [
          from.x + tx * (at + s) - ty * (edge - side * off),
          from.y + ty * (at + s) + tx * (edge - side * off),
        ];
        ctx.fillStyle = paint;
        ctx.beginPath();
        ctx.moveTo(...spot(-half, 0));
        ctx.bezierCurveTo(...spot(-half * 0.4, reach * 0.2), ...spot(-half * 0.3, reach * 1.3), ...spot(half * 0.1, reach));
        ctx.bezierCurveTo(...spot(half * 0.5, reach * 0.8), ...spot(half * 0.4, reach * 0.1), ...spot(half, 0));
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  /** Loose outer edge for a picture whose areas end in straight lines: paper-coloured gaps between the last bristles. */
  fray(w: number, h: number) {
    const random = forkRand(this.rand);
    const brush = 0.07;
    for (const [length, side] of [[w, -1], [w, 1], [h, -1], [h, 1]] as const) {
      const upright = length === w;
      const count = Math.ceil((length * 2) / (brush * 0.8));
      for (let i = 0; i <= count; i++) {
        const s = -length + i * brush * 0.8;
        const inward = 0.015 + random() * 0.05 * (0.5 + this.loose);
        const from = (upright ? h : w) + 0.05;
        const lean = (random() - 0.5) * 0.04;
        const at = (depth: number, off: number) => this.px(upright ? [s + off, side * (from - depth)] : [side * (from - depth), s + off]);
        this.brush(forkRand(random), [at(0, 0), at(0.03, lean * 0.5), at(0.05 + inward + brush * 0.5, lean)], brush * this.place.unit, this.colors.bg, 0.6, 3.4);
      }
    }
  }

  /** A field with tape along all of its edges. */
  taped(corners: readonly Corner[], color: string, angle: number, brush?: number) {
    this.field(corners, color, angle, { brush });
    this.lines(corners.map((corner, i) => [corner, corners[(i + 1) % corners.length]] as const), [color]);
  }

  /** The last strip of tape: half of it still sticks, the rest has been pulled up and curls over. */
  peel(from: Corner, to: Corner, wide: number, paints: readonly string[]) {
    const { ctx, colors } = this;
    const random = forkRand(this.rand);
    const [a, b] = [this.px(from), this.px(to)];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const width = wide * this.place.unit;
    const night = contrastRatio(colors.bg, '#000000') < 4;
    const tape = night ? lerpColor(colors.light, colors.dark, 0.22) : lerpColor(lerpColor(colors.bg, nearestHue(colors.pool, 45), 0.28), colors.dark, 0.08);
    const under = lerpColor(tape, night ? colors.dark : colors.light, night ? 0.3 : 0.55);
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
    const fold = length * 0.58;
    const h = width / 2;

    // Bare paper where the tape has come off.
    ctx.fillStyle = colors.bg;
    ctx.fillRect(fold, -h, length - fold, width);
    ctx.fillStyle = tape;
    ctx.beginPath();
    const teeth = 5;
    ctx.moveTo(fold, -h);
    for (let i = 0; i <= teeth * 2; i++) ctx.lineTo((i % 2) * width * 0.12, -h + (i / (teeth * 2)) * width);
    ctx.lineTo(fold, h);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.clip();
    // Paint that went over the tape.
    for (let i = 0; i < 5; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = random() * fold;
      bristleStroke(ctx, random, [{ x: x - width, y: side * h * 1.6 }, { x: x + width * 0.3, y: side * h * 0.75 }, { x: x + width * 1.8, y: side * h * 1.7 }], {
        width: width * 0.7,
        color: paints[i % paints.length],
        dryness: 0.55,
      });
    }
    ctx.restore();

    // The loose half: it leaves the paper along a slanted fold and rolls back on itself.
    const roll = Math.min(length * 0.42, width * 5.5);
    const shadow = (dx: number, dy: number) => {
      // Near the fold it still lies flat, then it swings up and back over its own start.
      ctx.beginPath();
      ctx.moveTo(fold - width * 0.05 + dx, -h + dy);
      ctx.bezierCurveTo(fold + width * 1.2 + dx, -h * 1.1 + dy, fold + width * 1.1 + dx, -h * 3.4 + dy, fold - roll * 0.35 + dx, -h * 4.1 + dy);
      ctx.lineTo(fold - roll * 0.62 + dx, -h * 4.5 + dy);
      ctx.lineTo(fold - roll * 0.52 + dx, -h * 3.4 + dy);
      ctx.lineTo(fold - roll * 0.6 + dx, -h * 2.3 + dy);
      ctx.bezierCurveTo(fold - roll * 0.1 + dx, -h * 1.9 + dy, fold + width * 0.5 + dx, -h * 1.5 + dy, fold + width * 0.25 + dx, h + dy);
      ctx.lineTo(fold - width * 0.05 + dx, h + dy);
      ctx.closePath();
    };
    ctx.fillStyle = withAlpha(lerpColor(colors.dark, '#000000', 0.3), night ? 0.55 : 0.26);
    shadow(width * 0.16, width * 0.3);
    ctx.fill();
    const shine = ctx.createLinearGradient(fold + width * 0.8, h, fold - roll * 0.5, -h * 4);
    shine.addColorStop(0, tape);
    shine.addColorStop(0.3, lerpColor(tape, colors.dark, 0.32));
    shine.addColorStop(0.5, under);
    shine.addColorStop(1, lerpColor(under, tape, 0.5));
    ctx.fillStyle = shine;
    shadow(0, 0);
    ctx.fill();
    ctx.restore();
  }
}

// ── What the pictures show ──────────────────────────────────────────────────

const ring = (corners: readonly Corner[]) => corners.map((corner, i) => [corner, corners[(i + 1) % corners.length]] as const);

function paintMountain(painter: Painter, rand: Rand, x: number, base: number, half: number, tall: number, lit: string, shaded: string, snow: string) {
  const top: Corner = [x, base - tall];
  const lean = (rand() - 0.5) * 0.5 * half;
  const foot: Corner = [x + lean, base];
  const left: Corner = [x - half, base];
  const right: Corner = [x + half * (0.85 + rand() * 0.3), base];
  painter.field([top, foot, left], lit, Math.atan2(tall, -half), { brush: 0.055 });
  painter.field([top, right, foot], shaded, Math.atan2(tall, half), { brush: 0.055 });
  // Snow: the peak above a zigzag of tape.
  const down = 0.3 + rand() * 0.12;
  const on = (to: Corner, t: number): Corner => [mix(top[0], to[0], t), mix(top[1], to[1], t)];
  const zig: Corner[] = [on(left, down), on([mix(left[0], foot[0], 0.55), base], down * 0.72), on(foot, down * 1.25), on([mix(right[0], foot[0], 0.5), base], down * 0.75), on(right, down)];
  painter.field([top, zig[0], zig[1], zig[2]], snow, 0.5, { brush: 0.045 });
  painter.field([top, zig[2], zig[3], zig[4]], lerpColor(snow, shaded, 0.25), 0.5, { brush: 0.045 });
  painter.lines(
    [[top, left], [top, right], [top, foot], [left, right], ...zig.slice(1).map((corner, i) => [zig[i], corner] as const)],
    [lit, shaded],
  );
}

function paintHouse(painter: Painter, rand: Rand, x: number, base: number, size: number, inks: { wall: string; side: string; roof: string; door: string }) {
  const facing = rand() < 0.5 ? 1 : -1;
  const [w, h, r, d] = [size * 0.5, size * (0.52 + rand() * 0.22), size * (0.34 + rand() * 0.12), size * (0.42 + rand() * 0.2)];
  const at = (px: number, py: number): Corner => [x + facing * px, base + py];
  const chimney = d * (0.35 + rand() * 0.3);
  if (!painter.small) painter.taped([at(w / 2 + chimney, -h - r * 0.2), at(w / 2 + chimney, -h - r * 1.25), at(w / 2 + chimney + size * 0.1, -h - r * 1.25), at(w / 2 + chimney + size * 0.1, -h - r * 0.2)], inks.door, Math.PI / 2, 0.04);
  painter.taped([at(w, 0), at(w, -h), at(w + d, -h), at(w + d, 0)], inks.side, Math.PI / 2, 0.045);
  painter.taped([at(w * 0.5, -h - r), at(w * 0.5 + d, -h - r), at(w + d + size * 0.05, -h + size * 0.02), at(w + size * 0.05, -h + size * 0.02)], inks.roof, 0.1, 0.045);
  painter.taped([at(0, 0), at(0, -h), at(w * 0.5, -h - r), at(w, -h), at(w, 0)], inks.wall, 0.15, 0.045);
  const door = size * (painter.small ? 0.18 : 0.13);
  painter.taped([at(w * 0.28 - door / 2 + size * 0.02, 0), at(w * 0.28 - door / 2 + size * 0.02, -h * 0.52), at(w * 0.28 + door / 2 + size * 0.02, -h * 0.52), at(w * 0.28 + door / 2 + size * 0.02, 0)], inks.door, Math.PI / 2, 0.04);
  const pane = size * (painter.small ? 0.2 : 0.14);
  const panes = [[w * 0.74, -h * 0.55], [w * 0.5, -h - r * 0.28], [w + d * 0.5, -h * 0.52]];
  for (const [cx, cy] of painter.small ? panes.slice(2) : panes) {
    const corners = [at(cx - pane / 2, cy + pane / 2), at(cx - pane / 2, cy - pane / 2), at(cx + pane / 2, cy - pane / 2), at(cx + pane / 2, cy + pane / 2)];
    painter.taped(corners, inks.roof, 0.3, 0.035);
  }
}

function paintTree(painter: Painter, rand: Rand, x: number, base: number, size: number, leaf: string, second: string, trunk: string) {
  const stem = size * 0.04;
  painter.taped([[x - stem, base], [x - stem, base - size * 0.3], [x + stem, base - size * 0.3], [x + stem, base]], trunk, Math.PI / 2, 0.03);
  if (rand() < 0.68) {
    const tiers = 3;
    const slim = 0.26 + rand() * 0.08;
    for (let i = 0; i < tiers; i++) {
      const bottom = base - size * (0.16 + i * 0.24);
      const top = base - size * (i === tiers - 1 ? 1 : 0.58 + i * 0.2);
      const half = size * slim * (1 - i * 0.22);
      painter.field([[x, top], [x + half, bottom], [x, bottom], [x - half, bottom]], i % 2 === 0 ? leaf : second, 1.2, { brush: 0.042 });
      painter.lines(ring([[x, top], [x + half, bottom], [x - half, bottom]]), [leaf, second]);
    }
    return;
  }
  // A crown cut out with six strips, halved by its trunk line.
  const [cy, half, tall] = [base - size * 0.6, size * 0.25, size * 0.38];
  const crown: Corner[] = [[x, cy - tall], [x + half, cy - tall * 0.4], [x + half * 0.85, cy + tall * 0.55], [x, cy + tall * 0.9], [x - half * 0.85, cy + tall * 0.55], [x - half, cy - tall * 0.4]];
  painter.field([crown[0], crown[3], crown[4], crown[5]], leaf, 1.9, { brush: 0.045 });
  painter.field([crown[0], crown[1], crown[2], crown[3]], second, 1.2, { brush: 0.045 });
  painter.lines([...ring(crown), [crown[0], crown[3]]], [leaf, second]);
}

/** Cut a rectangle again and again with straight strips of tape. */
function paintAngles(painter: Painter, rand: Rand, pick: (i: number) => string) {
  const [w, h] = [HALF_WIDTH * 0.97, HALF_HEIGHT * 0.95];
  let areas: Corner[][] = [[[-w, -h], [w, -h], [w, h], [-w, h]]];
  const size = (area: Corner[]) => Math.abs(area.reduce((sum, [x, y], i) => sum + x * area[(i + 1) % area.length][1] - area[(i + 1) % area.length][0] * y, 0)) / 2;
  const cuts: (readonly [Corner, Corner])[] = [];
  for (let n = 0; n < (painter.small ? 6 : 13); n++) {
    areas.sort((a, b) => size(b) - size(a));
    const area = areas.shift() as Corner[];
    const cx = area.reduce((sum, p) => sum + p[0], 0) / area.length + (rand() - 0.5) * 0.12;
    const cy = area.reduce((sum, p) => sum + p[1], 0) / area.length + (rand() - 0.5) * 0.08;
    const angle = [0.52, 1.05, -0.52, -1.05, 1.57][Math.floor(rand() * 5)] + (rand() - 0.5) * 0.2;
    const [nx, ny] = [-Math.sin(angle), Math.cos(angle)];
    const side = ([x, y]: Corner) => (x - cx) * nx + (y - cy) * ny;
    const halves: Corner[][] = [[], []];
    const cut: Corner[] = [];
    area.forEach((p, i) => {
      const q = area[(i + 1) % area.length];
      const [sp, sq] = [side(p), side(q)];
      halves[sp < 0 ? 0 : 1].push(p);
      if (sp < 0 !== sq < 0) {
        const t = sp / (sp - sq);
        const at: Corner = [mix(p[0], q[0], t), mix(p[1], q[1], t)];
        halves[0].push(at);
        halves[1].push(at);
        cut.push(at);
      }
    });
    if (cut.length !== 2) {
      areas.push(area);
      continue;
    }
    areas.push(...halves);
    cuts.push([cut[0], cut[1]]);
  }
  areas = areas.filter((area) => area.length > 2);
  areas.forEach((area, i) => painter.field(area, pick(i * 2 + (i % 3)), rand() * Math.PI, { brush: 0.075 }));
  painter.lines(cuts, [pick(0), pick(1), pick(2)], 0);
  painter.fray(w, h);
}

function paintPicture(painter: Painter, rand: Rand, { bg, light, pool }: Colors, scene: number) {
  const start = Math.floor(rand() * pool.length);
  // A small palette gets paler versions of its colours, so that neighbours still differ.
  const pick = (i: number) => {
    const at = (((start + i) % pool.length) + pool.length) % pool.length;
    const round = Math.floor((start + i) / pool.length) % 3;
    return pool.length >= 5 ? pool[at] : lerpColor(pool[at], bg, [0, 0.42, 0.2][round < 0 ? 0 : round]);
  };
  const kind = scene === 0 ? 0 : scene;
  if (kind === 4 || (kind === 0 && rand() < 0.12)) {
    paintAngles(painter, rand, pick);
    return { ray: [[-0.5, -HALF_HEIGHT * 1.06], [-0.18, 0.1]] as const, paints: [pick(0), pick(1), pick(2)] };
  }

  const horizon = 0.06 + rand() * 0.08;
  const sunX = (rand() - 0.5) * 0.9;
  const skies = [pick(0), lerpColor(pick(0), light, 0.35)];
  const sun = pick(1);
  const rays = (painter.small ? 4 : 6) + Math.floor(rand() * (painter.small ? 2 : 3));
  const center: Corner = [sunX, horizon];
  const bearing = (i: number) => -Math.PI + ((i + (i === 0 || i === rays ? 0 : (((i * 7) % 5) / 5 - 0.4) * 0.35)) / rays) * Math.PI;
  /** Where a ray leaves the picture. */
  const exit = (a: number) => {
    const [c, s] = [Math.cos(a), Math.sin(a)];
    return Math.min((c > 0 ? HALF_WIDTH - sunX : -HALF_WIDTH - sunX) / (Math.abs(c) < 1e-6 ? 1e-6 : c), s < -1e-6 ? (-HALF_HEIGHT - horizon) / s : Infinity);
  };
  for (let i = 0; i < rays; i++) {
    const [from, to] = [bearing(i), bearing(i + 1)];
    const middle = (from + to) / 2;
    const far = exit(middle) * 1.6 + 0.4;
    const corners: Corner[] = [center, [sunX + Math.cos(from) * far, horizon + Math.sin(from) * far], [sunX + Math.cos(to) * far, horizon + Math.sin(to) * far]];
    painter.field(corners, skies[i % 2], middle, { open: true, brush: 0.085 });
  }
  const long = (i: number): readonly [Corner, Corner] => [center, [sunX + Math.cos(bearing(i)) * exit(bearing(i)) * 1.12, horizon + Math.sin(bearing(i)) * exit(bearing(i)) * 1.12]];
  painter.lines(Array.from({ length: rays - 1 }, (_, i) => long(i + 1)), skies, 0);
  const radius = 0.15 + rand() * 0.05;
  const disc = Array.from({ length: 8 }, (_, i): Corner => {
    const a = -Math.PI + (i / 7) * Math.PI;
    return [sunX + Math.cos(a) * radius, horizon + Math.sin(a) * radius];
  });
  painter.taped(disc, sun, 0.2, 0.05);

  const peaks = (painter.small ? [1, 1, 2, 1] : [2, 1, 4, 1])[kind];
  const spots = Array.from({ length: peaks }, (_, i) => ((i + 0.5 + (rand() - 0.5) * 0.5) / peaks - 0.5) * 1.5);
  // Neighbours overlap, so the tallest ones go down first.
  spots
    .map((x) => ({ x, tall: 0.25 + rand() * 0.17 }))
    .sort((a, b) => b.tall - a.tall)
    .forEach(({ x, tall }, i) => {
      const far = kind === 2 ? 1 : 0.86;
      paintMountain(painter, rand, x, horizon + 0.005, (0.22 + tall * 0.42) * far, tall * far, pick(2 + i), lerpColor(pick(2 + i), pick(3 + i), 0.55), lerpColor(bg, pick(2 + i), 0.14));
    });

  // Ground: strips that fan out from a point behind the horizon.
  const fields = (painter.small ? 3 : 5) + Math.floor(rand() * 2);
  const vanish: Corner = [sunX * -0.4, horizon - 0.12];
  const ground = [nearestHue(pool, 110), pick(3), pick(4)];
  const footAt = (i: number): Corner => [mix(-HALF_WIDTH * 1.5, HALF_WIDTH * 1.5, i / fields), HALF_HEIGHT * 1.35];
  const topAt = (i: number): Corner => {
    const foot = footAt(i);
    const t = (horizon - vanish[1]) / (foot[1] - vanish[1]);
    return [mix(vanish[0], foot[0], t), horizon];
  };
  painter.lines([[[-HALF_WIDTH * 0.98, horizon], [HALF_WIDTH * 0.98, horizon]]], [ground[0]], 0);
  for (let i = 0; i < fields; i++) {
    const [a, b, c, d] = [topAt(i), topAt(i + 1), footAt(i + 1), footAt(i)];
    const middle = Math.atan2((c[1] + d[1]) / 2 - horizon, (c[0] + d[0] - a[0] - b[0]) / 2);
    const left = Math.max(-HALF_WIDTH, a[0]);
    const right = Math.min(HALF_WIDTH, b[0]);
    const corners: Corner[] = [[i === 0 ? -HALF_WIDTH : left, horizon], [i === fields - 1 ? HALF_WIDTH : right, horizon], c, d];
    painter.field(corners, ground[i % 3], middle, { open: true, brush: 0.08 });
  }
  painter.lines(Array.from({ length: fields - 1 }, (_, i) => [topAt(i + 1), [mix(topAt(i + 1)[0], footAt(i + 1)[0], 0.86), mix(horizon, footAt(i + 1)[1], 0.86)]] as const), ground, 0);

  const houses = (painter.small ? [1, 2, 0, 0] : [2, 4, 0, 0])[kind];
  const trees = (painter.small ? [2, 1, 2, 4] : [4, 3, 3, 9])[kind];
  const grow = painter.small ? 1.3 : 1;
  const actors: { x: number; base: number; draw: () => void }[] = [];
  const leaves = [nearestHue(pool, 130), pick(5)];
  const middle = (rand() - 0.5) * 0.4;
  for (let i = 0; i < houses; i++) {
    const wide = kind === 1 ? 1.35 : 0.72;
    const x = middle * (kind === 1 ? 0.3 : 1) + ((i + 0.5) / houses - 0.5) * wide - 0.12 + (rand() - 0.5) * 0.05;
    const base = horizon + 0.13 + (i % 2) * 0.09 + rand() * 0.04;
    const size = (0.36 + rand() * 0.12) * grow;
    const wall = pick(6 + i * 2);
    const roof = contrastingColor(wall, [pick(7 + i * 2), pick(8 + i * 2)], 1.3);
    const stream = forkRand(rand);
    actors.push({ x, base, draw: () => paintHouse(painter, stream, x, base, size, { wall, side: lerpColor(wall, roof, 0.45), roof, door: pick(9 + i) }) });
  }
  for (let i = 0; i < trees; i++) {
    const x = (((i * 0.618 + rand() * 0.2) % 1) - 0.5) * 1.5;
    const base = horizon + 0.05 + rand() * 0.24;
    const size = ((kind === 3 ? 0.34 : 0.24) + rand() * 0.14 + (base - horizon) * 0.35) * grow;
    const leaf = leaves[i % 2];
    const stream = forkRand(rand);
    actors.push({ x, base, draw: () => paintTree(painter, stream, x, base, size, leaf, lerpColor(leaf, light, 0.3), pick(2)) });
  }
  actors.sort((a, b) => a.base - b.base).forEach(({ draw }) => draw());

  const strip = sunX > 0 ? 2 : rays - 2;
  const a = bearing(strip);
  const reach = exit(a) * 1.1;
  return {
    ray: [[sunX + Math.cos(a) * reach, horizon + Math.sin(a) * reach], [sunX + Math.cos(a) * reach * 0.36, horizon + Math.sin(a) * reach * 0.36]] as const,
    paints: skies,
  };
}

// scheme-mode: semantic — bg is the paper and every gap, foregrounds and tints of them the paint
export const maskingTapePainting: PatternGenerator = {
  name: 'masking-tape-painting',
  displayName: 'Masking Tape Painting',
  description:
    'Loose brush paintings with crisp bare lines where masking tape was pulled off: houses, mountains, pine trees, sun rays or bold angles, small bleeds under the edge and a last strip of tape half peeled. Acrylic, poster.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tapeWidth = getParam(options, paramDefs, 'tapeWidth');
    const paintLoose = getParam(options, paramDefs, 'paintLoose');
    const scene = getParam(options, paramDefs, 'scene');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.45);
    const colors: Colors = {
      bg,
      light: lighten(byLight[0], 0.3),
      dark: byLight[byLight.length - 1],
      pool: visible.length > 0 ? visible : fgColors,
    };
    // On a small sheet wide tape would cover windows, trunks and tree tiers, so only part of the extra width counts.
    const extra = Math.max(0, tapeWidth - 1) * Math.min(1, Math.max(0.35, unit / 400));
    const tape = Math.max(1.4, 0.0145 * (Math.min(1, tapeWidth) + extra) * unit);
    const inPicture = pictureTest({ width, height }, { unit });
    const rows = Math.ceil(height / 2 / unit / PITCH_Y) + 1;
    const cols = Math.ceil(width / 2 / unit / PITCH_X) + 1;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = place(col, row);
        const x = (col + (row & 1) * 0.5) * PITCH_X;
        const y = row * PITCH_Y;
        if (!inPicture(x, y, 0) && !inPicture(x, y, HALF_WIDTH + 0.15)) continue;
        if (Math.abs(y) - HALF_HEIGHT - 0.12 > height / 2 / unit) continue;
        const painter = new Painter(ctx, random, colors, { x: width / 2 + x * unit, y: height / 2 + y * unit, unit, tilt: (random() - 0.5) * 0.03 }, tape, paintLoose);
        const { ray, paints } = paintPicture(painter, random, colors, scene);
        if (!painter.small) painter.peel(ray[0], ray[1], 0.036 + 0.012 * tapeWidth, paints);
      }
    }
  },
};
