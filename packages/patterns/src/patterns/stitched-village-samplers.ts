import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stitchSize', label: 'Stitch Size', min: 0.85, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'village', label: 'Village', min: 0.65, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'borders', label: 'Borders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
}

// ── Pictures made of single stitches. Every letter is a thread, see `threads` below ─────────

class Chart {
  readonly cells: string[];
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.cells = new Array<string>(w * h).fill('.');
  }
  set(x: number, y: number, thread: string) {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.cells[y * this.w + x] = thread;
    return this;
  }
  rect(thread: string, x: number, y: number, w: number, h: number) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.set(i, j, thread);
    return this;
  }
  disc(thread: string, x: number, y: number, rx: number, ry = rx) {
    for (let j = 0; j < this.h; j++) for (let i = 0; i < this.w; i++) if (((i + 0.5 - x) / rx) ** 2 + ((j + 0.5 - y) / ry) ** 2 <= 1) this.set(i, j, thread);
    return this;
  }
  poly(thread: string, ...points: Dot[]) {
    for (let j = 0; j < this.h; j++) for (let i = 0; i < this.w; i++) {
      const [x, y] = [i + 0.5, j + 0.5];
      let inside = false;
      for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
        const [[ax, ay], [bx, by]] = [points[a], points[b]];
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      }
      if (inside) this.set(i, j, thread);
    }
    return this;
  }
  line(thread: string, x0: number, y0: number, x1: number, y1: number) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let i = 0; i <= n; i++) this.set(Math.round(mix(x0, x1, n ? i / n : 0)), Math.round(mix(y0, y1, n ? i / n : 0)), thread);
    return this;
  }
  art(x: number, y: number, rows: readonly string[]) {
    rows.forEach((row, j) => [...row].forEach((thread, i) => thread !== '.' && this.set(x + i, y + j, thread)));
    return this;
  }
  /** Changes threads where a rule holds */
  weave(from: string, to: string, rule: (x: number, y: number) => boolean) {
    this.cells.forEach((cell, k) => {
      if (cell === from && rule(k % this.w, Math.floor(k / this.w))) this.cells[k] = to;
    });
    return this;
  }
}

const GOOSE = [
  '...........ww..',
  '..........wwkw.',
  '..........wwwoo',
  '..........www..',
  '..........ww...',
  'w.........ww...',
  'www..wwwwwww...',
  '.wwwwwwwwwww...',
  '..wwweeeewww...',
  '..wwwweewwww...',
  '...wwwwwwww....',
  '.....wwww......',
  '.....o..o......',
  '.....oo.oo.....',
];
const FOX = [
  '....................f....f..',
  '....................ff..ff..',
  '....................ffffff..',
  'www.................ffkffk..',
  'wwwff..............ffffffff.',
  '.wwffff...........fffwwwwwkk',
  '..fffffff..fffffffffffwww...',
  '...ffffffffffffffffffwww....',
  '....fffffffffffffffffww.....',
  '......fffffffffffffffw......',
  '........ffffffffffffff......',
  '........ffff.....fffff......',
  '........ff.ff....ff..ff.....',
  '........ff..ff...ff...ff....',
  '........kk...kk..kk....kk...',
];
const ROOSTER = [
  '...........r.r..',
  '...........rrr..',
  '..........yyyy..',
  '.b.v......ykyoo.',
  'bbvvv.....yyyrr.',
  'bb.vvv...yyyyr..',
  'gbbvvvv.nnyyy...',
  'g.bbvvvnnnnyy...',
  '..g.vvnnnnnnn...',
  '..g..nneennnn...',
  '.....nnneennn...',
  '......nnnnnn....',
  '........nn......',
  '........o.o.....',
  '.......oo.oo....',
];
const SHEEP = [
  '....www..www.......',
  '..wwwwwwwwwwww.kk..',
  '.wwwwwwwwwwwwwkkkk.',
  'wwwwwewwwwewwwkwkkk',
  'wwwwwwwwwwwwwwkkkkk',
  '.wwwewwwwwewwww.kk.',
  'wwwwwwwwwwwwwww....',
  '.wwwwwwwwwwwww.....',
  '...ww.wwww.ww......',
  '...kk......kk......',
  '...kk......kk......',
];
const CAT = [
  'k...k',
  'kk.kk',
  'kkkkk',
  'kykyk',
  'kkpkk',
  '.kkk.',
];
const HEART = [
  '.rr.rr.',
  'rrrrrrr',
  'rrrrrrr',
  '.rrrrr.',
  '..rrr..',
  '...r...',
];
/** Somebody, 9 wide and 20 high. The letters are hair, skin, top and trousers, or a skirt */
function person(chart: Chart, x: number, y: number, hair: string, skin: string, top: string, low: string, skirt: boolean) {
  chart.rect(hair, x + 2, y, 5, 2).rect(skin, x + 2, y + 2, 5, 4).set(x + 2, y + 2, hair).set(x + 6, y + 2, hair);
  chart.set(x + 3, y + 3, 'k').set(x + 5, y + 3, 'k').set(x + 4, y + 5, 'r');
  if (skirt) chart.rect(hair, x + 1, y + 1, 1, 5).rect(hair, x + 7, y + 1, 1, 5);
  chart.rect(top, x + 2, y + 6, 5, 6).rect(top, x + 1, y + 7, 1, 3).rect(top, x + 7, y + 7, 1, 3).set(x, y + 10, skin).set(x + 8, y + 10, skin).set(x + 1, y + 9, top).set(x + 7, y + 9, top);
  if (skirt) chart.poly(low, [x + 2, y + 11], [x + 7, y + 11], [x + 9, y + 18], [x, y + 18]).rect('k', x + 2, y + 18, 2, 2).rect('k', x + 5, y + 18, 2, 2).weave(low, 'w', (_, j) => j === y + 16);
  else chart.rect(low, x + 2, y + 12, 2, 6).rect(low, x + 5, y + 12, 2, 6).rect(low, x + 2, y + 12, 5, 1).rect('k', x + 1, y + 18, 3, 2).rect('k', x + 5, y + 18, 3, 2);
  return chart;
}
const windowAt = (chart: Chart, x: number, y: number, box: boolean) => {
  chart.rect('w', x - 1, y - 1, 8, 8).rect('y', x, y, 6, 6).rect('w', x, y + 3, 6, 1);
  if (box) {
    chart.rect('G', x - 1, y + 7, 8, 1);
    for (const i of [-1, 1, 3, 5]) chart.set(x + i, y + 6, 'r').set(x + i + 1, y + 6, 'g');
  }
};
const lazy = (make: () => Chart) => {
  let chart: Chart | undefined;
  return () => (chart ??= make());
};

/** Threads A, B and C change from one copy to the next */
const VILLAGE: readonly (() => Chart)[] = [
  lazy(() => { // A house with a cat at the window
    const c = new Chart(46, 42).rect('B', 34, 2, 5, 9).rect('w', 33, 1, 7, 2);
    c.poly('B', [0, 22], [9, 6], [37, 6], [46, 22]).weave('B', 'D', (x, y) => y > 4 && (y % 4 === 1 || (x + (y >> 2) * 3) % 6 === 0) && !(x > 33 && y < 6));
    c.rect('A', 4, 22, 38, 20).rect('w', 4, 22, 38, 1).rect('w', 4, 40, 38, 2);
    windowAt(c, 8, 27, true);
    windowAt(c, 32, 27, true);
    c.art(33, 27, CAT);
    c.rect('w', 18, 26, 10, 16).rect('C', 19, 27, 8, 15).rect('y', 21, 29, 4, 4).set(25, 35, 'y');
    c.disc('w', 23, 14.5, 4.6).disc('b', 23, 14.5, 3.4).rect('w', 22, 11, 1, 7).rect('w', 19, 14, 8, 1);
    return c;
  }),
  lazy(() => new Chart(32, 15).art(0, 1, GOOSE).art(17, 1, GOOSE)),
  lazy(() => { // Two under a tree
    const c = new Chart(46, 46).rect('n', 20, 24, 6, 22).poly('n', [15, 46], [20, 40], [26, 40], [31, 46]).line('n', 14, 22, 20, 30).line('n', 15, 22, 21, 30).line('n', 32, 20, 25, 29);
    for (const [x, y, r] of [[10, 17, 9.5], [35, 16, 10], [22, 9, 9], [23, 20, 9], [14, 9, 7], [32, 8, 6.5]]) c.disc('g', x, y, r);
    for (const [x, y] of [[8, 14], [20, 6], [33, 12], [24, 18], [15, 20], [38, 19], [30, 5]]) c.disc('l', x, y, 3, 2);
    for (const [x, y] of [[5, 19], [13, 13], [27, 12], [39, 13], [31, 21], [19, 23], [24, 4]]) c.rect('r', x, y, 2, 2);
    person(c, 9, 26, 'n', 's', 'A', 'B', true);
    person(c, 29, 26, 'k', 'S', 'C', 'e', false);
    c.rect('s', 17, 36, 3, 1).rect('S', 26, 36, 4, 1);
    return c.art(20, 27, HEART);
  }),
  lazy(() => { // The fox takes a goose, three stitches at a time
    const c = new Chart(54, 18).art(12, 3, FOX);
    const goose = GOOSE.map((row, j) => [...row].map((thread, i) => (i < 7 - (j % 3) && j > 3 && (i + j * 2) % 5 > 1 && i < 4 + (j % 2) * 2 ? '.' : thread)).join(''));
    c.art(38, 4, goose);
    // Three in the mouth, and a trail of threes
    c.rect('w', 39, 7, 3, 2);
    for (const [x, y] of [[0, 16], [5, 14], [1, 11], [7, 17]]) c.rect('w', x, y, 3, 1);
    return c;
  }),
  lazy(() => { // Windmill
    const c = new Chart(46, 50).poly('A', [15, 21], [31, 21], [36, 50], [10, 50]).weave('A', 'w', (_, y) => y % 9 === 5);
    c.poly('B', [12, 22], [17, 12], [29, 12], [34, 22]).weave('B', 'D', (x, y) => (x + y) % 4 === 0);
    windowAt(c, 20, 29, false);
    c.rect('C', 19, 41, 8, 9).set(25, 45, 'y');
    const [x0, y0] = [23, 18];
    for (const [dx, dy] of [[1, -0.62], [0.62, 1], [-1, 0.62], [-0.62, -1]]) {
      const at = (along: number, side: number): Dot => [x0 + dx * along - dy * side, y0 + dy * along + dx * side];
      c.poly('w', at(4, 0), at(19, 0), at(19, 6), at(4, 6));
      for (let k = 5; k < 19; k += 4) c.line('n', Math.round(at(k, 0)[0]), Math.round(at(k, 0)[1]), Math.round(at(k, 6)[0]), Math.round(at(k, 6)[1]));
      c.line('n', x0, y0, Math.round(at(19, 0)[0]), Math.round(at(19, 0)[1]));
    }
    return c.disc('r', 23.5, 18.5, 2.4);
  }),
  lazy(() => new Chart(42, 13).art(0, 0, SHEEP).art(22, 2, SHEEP)),
  lazy(() => { // Washing day
    const c = new Chart(56, 27).rect('n', 1, 1, 2, 26).rect('n', 53, 1, 2, 26).line('e', 3, 4, 28, 7).line('e', 28, 7, 53, 4);
    c.rect('A', 7, 6, 10, 10).rect('A', 5, 6, 14, 4).rect('.', 10, 6, 4, 1).weave('A', 'w', (_, y) => y % 3 === 2);
    c.rect('w', 22, 8, 11, 12).rect('B', 22, 17, 11, 1).rect('B', 24, 10, 7, 1);
    for (const x of [36, 42]) c.rect('C', x, 7, 3, 7).rect('C', x, 12, 5, 3);
    return c.rect('n', 24, 22, 9, 5).weave('n', 'o', (x, y) => y > 21 && x > 10 && x < 40 && (x + y) % 2 === 0);
  }),
  lazy(() => { // Narrow house with steps in its gable
    const c = new Chart(34, 50);
    for (let k = 0; k < 6; k++) c.rect('A', 5 + k * 2, 22 - k * 4, 24 - k * 4, 5);
    c.rect('A', 5, 24, 24, 26);
    for (let k = 0; k < 6; k++) c.rect('w', 4 + k * 2, 21 - k * 4, 3, 1).rect('w', 27 - k * 2, 21 - k * 4, 3, 1);
    windowAt(c, 14, 10, false);
    windowAt(c, 8, 26, true);
    windowAt(c, 20, 26, true);
    return c.rect('w', 12, 38, 10, 12).rect('B', 13, 39, 8, 11).set(19, 45, 'y').rect('w', 5, 48, 7, 2).rect('w', 22, 48, 7, 2);
  }),
  lazy(() => { // Here somebody miscounted. It is a cow now
    const c = new Chart(44, 27).rect('w', 5, 6, 27, 12).rect('w', 7, 5, 23, 14);
    for (const x of [7, 12, 22, 27]) c.rect('w', x, 18, 3, 7).rect('k', x, 24, 3, 2);
    c.rect('w', 17, 18, 3, 4).rect('v', 17, 22, 3, 1);
    c.disc('k', 12, 9, 4.5, 3.5).disc('k', 23, 14, 5, 3).rect('b', 24, 6, 5, 4).rect('g', 15, 12, 3, 3).rect('o', 8, 14, 4, 2);
    c.line('w', 5, 7, 1, 11).line('w', 1, 11, 2, 17).rect('k', 1, 17, 3, 3).rect('p', 20, 19, 4, 2);
    c.rect('w', 31, 2, 9, 9).rect('p', 32, 9, 9, 5).rect('k', 34, 4, 2, 2).rect('k', 38, 4, 2, 2).set(34, 11, 'k').set(38, 11, 'k');
    c.rect('k', 28, 3, 3, 2).rect('k', 40, 3, 3, 2).rect('y', 32, 0, 2, 2).rect('y', 38, 0, 2, 2);
    return c.rect('y', 33, 14, 5, 3).set(35, 17, 'y').line('g', 41, 12, 43, 14);
  }),
  lazy(() => { // Somebody feeds the rooster
    const c = new Chart(40, 23);
    person(c, 2, 3, 'e', 'S', 'C', 'A', true);
    c.rect('n', 9, 14, 6, 4).rect('o', 9, 13, 6, 1);
    for (const [x, y] of [[17, 16], [19, 19], [18, 21], [21, 22], [16, 20]]) c.set(x, y, 'y');
    return c.art(23, 8, ROOSTER.map((row) => [...row].reverse().join('')));
  }),
];
const SKY: readonly (() => Chart)[] = [
  lazy(() => { // Sun
    const c = new Chart(19, 19);
    for (let k = 0; k < 8; k++) {
      const [a, b] = [polar(6.5, k * 0.785, 9, 9), polar(9, k * 0.785, 9, 9)];
      c.line('y', Math.round(a[0]), Math.round(a[1]), Math.round(b[0]), Math.round(b[1]));
    }
    return c.disc('y', 9.5, 9.5, 5).set(7, 8, 'k').set(11, 8, 'k').set(7, 11, 'r').rect('r', 8, 12, 3, 1).set(11, 11, 'r');
  }),
  lazy(() => new Chart(22, 9).disc('b', 6, 6, 5, 3).disc('b', 11, 4.5, 5, 4).disc('b', 17, 6, 5, 3).rect('b', 4, 8, 15, 1)),
  lazy(() => { // Balloon
    const c = new Chart(22, 32).disc('A', 11, 10.5, 10.5).poly('A', [2, 14], [20, 14], [14, 23], [8, 23]);
    c.weave('A', 'w', (x, y) => Math.abs(x - 10.5) > 3 + (y > 14 ? 0 : 0.5) && Math.abs(x - 10.5) < 7).weave('A', 'B', (_, y) => y === 10 || y === 11);
    c.line('n', 8, 23, 8, 26).line('n', 13, 23, 13, 26).rect('s', 10, 24, 2, 2).rect('k', 10, 23, 2, 1);
    return c.rect('n', 7, 26, 8, 5).weave('n', 'o', (x, y) => y > 26 && (x + y) % 2 === 0);
  }),
  lazy(() => new Chart(24, 14).art(0, 2, ['bb....bb', '.bb..bb.', '..bbbb..', '...bb...']).art(13, 7, ['rr....rr', '.rr..rr.', '..rrrr..', '...rr...'])),
  lazy(() => new Chart(17, 11).art(0, 4, HEART).art(9, 0, HEART)),
];
const FLOWERS: readonly (readonly string[])[] = [
  ['.A.A.A.', '.AAAAA.', '.AAyAA.', '..AAA..', '...G...', '.G.G.G.', '..GGG..'],
  ['...B...', '.B.B.B.', '..ByB..', 'BByyyBB', '..ByB..', '.B.B.B.', '...G...'],
  ['.CC.CC.', 'CCCCCCC', 'CCwwwCC', '.CwywC.', 'CCwwwCC', 'CCCCCCC', '.CC.CC.'],
  ['..r.r..', '.r.r.r.', '..rrr..', 'G..G..G', 'GG.G.GG', '.GGGGG.', '...G...'],
];

// Everything of one village stands in a row that repeats
const GAP = 3;
const LENGTH = VILLAGE.reduce((sum, make) => sum + make().w + GAP, 0);

// scheme-mode: semantic — bg tints the cloth, foregrounds dye the threads
export const stitchedVillageSamplers: PatternGenerator = {
  name: 'stitched-village-samplers',
  displayName: 'Stitched Village Samplers',
  description:
    'Small villages embroidered in cross stitch: houses, geese, a couple under a tree, a fox who steals a goose three stitches at a time, borders of invented flowers, a mistake that became a cow, and a needle that is still in the cloth.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stitchSize = getParam(options, paramDefs, 'stitchSize');
    const village = getParam(options, paramDefs, 'village');
    const borders = getParam(options, paramDefs, 'borders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.0113, 4) * stitchSize;
    const [slideX, slideY, firstHue, firstFlower, firstTone, order] = rolls(forkRand(rand), 6);
    const homeAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.4);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, night ? 0.5 + level * 0.5 : level * 0.72) : near(look, hue, level));
    const clothHue = [40, 205, 345, 150][Math.floor(firstHue * 4)];
    const cloth = night ? toned(look, single ? base : near(look, clothHue, 0.15), 0.15) : single ? toned(look, base, 0.9) : lerpColor(pale, hued(clothHue, 0.62), 0.48);
    // Threads that would vanish in the cloth get a tone of their own
    const seen = (color: string) => (contrastRatio(color, cloth) >= 1.35 ? color : lerpColor(color, night ? pale : ink, 0.3));
    const threads: Record<string, string> = {
      k: night ? lerpColor(ink, pale, 0.34) : lerpColor(ink, base, 0.08),
      w: night ? pale : lerpColor(pale, '#ffffff', 0.7),
      e: lerpColor(ink, pale, 0.6),
      r: hued(4, 0.5),
      p: hued(345, 0.72),
      o: hued(28, 0.62),
      f: hued(24, 0.56),
      y: hued(46, 0.76),
      g: hued(130, 0.44),
      G: hued(140, 0.32),
      l: hued(110, 0.6),
      b: hued(210, 0.58),
      v: hued(280, 0.5),
      n: hued(28, 0.36),
      s: look.skins[0],
      S: look.skins[2],
      D: ink,
    };
    for (const key of Object.keys(threads)) if (key !== 'w') threads[key] = seen(threads[key]);
    const dyes = single ? [0.5, 0.34, 0.64].map((level) => toned(look, base, level)) : [hued(210, 0.5), hued(4, 0.5), hued(46, 0.7), hued(280, 0.52), hued(150, 0.5), hued(20, 0.62)].map(seen);

    // The cloth: even threads with a small hole at every corner
    pen.flat(cloth, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const [offX, offY] = [Math.round(slideX * LENGTH), Math.round((slideY - 0.5) * 30)];
    const [x0, x1] = [Math.floor(-halfX) - 1, Math.ceil(halfX) + 1];
    const [y0, y1] = [Math.floor(-halfY) - 1, Math.ceil(halfY) + 1];
    ctx.fillStyle = lerpColor(cloth, night ? pale : ink, night ? 0.12 : 0.13);
    for (let x = x0; x <= x1; x++) ctx.fillRect(x - 0.07, y0, 0.14, y1 - y0);
    for (let y = y0; y <= y1; y++) ctx.fillRect(x0, y - 0.07, x1 - x0, 0.14);

    // All stitches of the picture, first counted, then sewn colour by colour
    const wide = x1 - x0;
    const cells = new Array<string>(wide * (y1 - y0)).fill('');
    const put = (x: number, y: number, color: string) => {
      if (x >= x0 && y >= y0 && x < x1 && y < y1) cells[(y - y0) * wide + x - x0] = color;
    };
    const sew = (chart: Chart, x: number, y: number, tone: number, mirror = false) => {
      if (x > x1 || y > y1 || x + chart.w < x0 || y + chart.h < y0) return;
      const own: Record<string, string> = { A: dyes[wrap(tone, dyes.length)], B: dyes[wrap(tone + 1, dyes.length)], C: dyes[wrap(tone + 2, dyes.length)] };
      own.D = deep(look, own.B, night ? 0.4 : 0.3);
      for (let j = 0; j < chart.h; j++) for (let i = 0; i < chart.w; i++) {
        const thread = chart.cells[j * chart.w + (mirror ? chart.w - 1 - i : i)];
        if (thread !== '.') put(x + i, y + j, own[thread] ?? threads[thread]);
      }
    };

    const BORDER = 9 + Math.round(borders * 8);
    const SCENE = 57;
    const DOWN = SCENE + BORDER;
    const first = Math.floor((y0 - offY + 12) / DOWN) - 1;
    const needles: Dot[] = [];
    // Each seed walks through the village in its own order
    let far = 0;
    const street = VILLAGE.map((_, i) => {
      const k = (i * [1, 3, 7, 9][Math.floor(order * 4)]) % VILLAGE.length;
      const start = far;
      far += VILLAGE[k]().w + GAP;
      return { k, start };
    });
    for (let row = first; offY - 12 + row * DOWN < y1; row++) {
      const top = offY - 12 + row * DOWN;
      const floor = top + SCENE;
      if (floor + BORDER < y0) continue;
      // Meadow
      for (let x = x0; x < x1; x++) {
        const at = x - offX;
        const high = Math.round(2.4 + Math.sin((at / LENGTH) * TAU * 5) * 1.2 + Math.sin((at / LENGTH) * TAU * 13) * 0.7);
        for (let k = -1; k < high + 1; k++) put(x, floor - 2 - k, threads[k === high ? (wrap(at, 3) ? 'g' : 'l') : wrap(at + k * 2, 5) === 0 ? 'l' : 'g']);
        if (wrap(at * 7, 23) === 0) put(x, floor - 3, threads.y);
      }
      // Houses and neighbours
      const shift = offX + row * 173;
      for (let turn = Math.floor((x0 - shift) / LENGTH) - 1; shift + turn * LENGTH < x1; turn++) {
        street.forEach(({ k, start }) => {
          const own = rolls(homeAt(row, turn, k), 3);
          const chart = VILLAGE[k]();
          const x = shift + turn * LENGTH + start;
          if (x > x1 || x + chart.w < x0) return;
          if (own[0] <= village) sew(chart, x, floor - 4 - chart.h, Math.floor(own[1] * 6), own[2] < 0.5 && k !== 3);
          if (chart.h > 30 && own[0] <= village) return;
          // Above the small ones there is room in the sky
          const air = rolls(skyAt(row, turn, k), 3);
          const thing = SKY[wrap(k * 3 + turn + row, SKY.length)]();
          if (k === 6) needles.push([x + 12, top + 10]);
          else {
            const y = top + 4 + Math.floor(air[1] * 5);
            sew(thing, x + Math.floor(air[0] * 4), y, k);
            const other = SKY[wrap(k * 3 + turn + row + 2, SKY.length)]();
            if (thing.w + other.w + 6 < chart.w) sew(other, x + chart.w - other.w - Math.floor(air[2] * 4), thing.h > 20 ? y + 2 : Math.min(y + 5, top + 34 - other.h), k + 2);
          }
        });
      }
      // Border of flowers nobody has seen
      const [edge, middle] = [floor, floor + Math.floor(BORDER / 2)];
      const kind = wrap(row + Math.floor(firstFlower * 4), 4);
      const step = 16;
      const swing = Math.max(2, Math.floor((BORDER - 7) / 2));
      for (let x = x0; x < x1; x++) {
        const at = x - offX;
        for (const y of [edge, edge + BORDER - 1]) put(x, y, wrap(at, 4) < 2 ? dyes[wrap(kind + 1, dyes.length)] : threads.y);
        const wave = Math.abs(wrap(at, step) - step / 2) / (step / 2);
        const y = middle + Math.round((wave - 0.5) * 2 * (swing - 0.5));
        put(x, y, threads.G);
        put(x, y + 1, threads.g);
      }
      for (let i = Math.floor((x0 - offX) / step) - 1; offX + i * step < x1; i++) {
        const [big, small] = [FLOWERS[wrap(i + kind, 4)], FLOWERS[wrap(kind + 2, 4)]];
        sew(new Chart(7, 7).art(0, 0, big), offX + i * step - 3, middle - 3, i + kind + Math.floor(firstTone * 6));
        if (borders > 0.45) sew(new Chart(3, 3).art(0, 0, ['.A.', 'AyA', '.A.']), offX + i * step + 7, middle - swing + 1, i);
        if (borders > 0.75) sew(new Chart(7, 7).art(0, 0, small.slice(1, 6)), offX + i * step + 5, middle + 1, i + 2);
      }
    }

    // Sewing: the lower leg of each cross is in the shade, the upper one catches the light
    const spools = new Map<string, number[]>();
    cells.forEach((color, k) => {
      if (!color) return;
      const spool = spools.get(color);
      if (spool) spool.push(k);
      else spools.set(color, [k]);
    });
    ctx.lineCap = unit > 5 ? 'round' : 'butt';
    ctx.lineWidth = 0.38;
    const [a, b] = unit > 5 ? [0.16, 0.84] : [0.03, 0.97];
    // The order of the colours must not depend on what comes into the picture first
    for (const [color, list] of [...spools].sort(([one], [two]) => (one < two ? -1 : 1))) {
      const lit = (k: number) => cells[k - wide] !== color || cells[k - 1] !== color;
      const leg = (tone: string, down: (k: number) => boolean, which: (k: number) => boolean) => {
        ctx.strokeStyle = tone;
        ctx.beginPath();
        for (const k of list) {
          if (!which(k)) continue;
          const [x, y] = [x0 + (k % wide), y0 + Math.floor(k / wide)];
          ctx.moveTo(x + a, y + (down(k) ? a : b));
          ctx.lineTo(x + b, y + (down(k) ? b : a));
        }
        ctx.stroke();
      };
      leg(deep(look, color, 0.24), lit, () => true);
      leg(color, () => true, (k) => !lit(k));
      // Along the edges the upper leg lies the other way round
      leg(light(look, color, 0.3), () => false, lit);
    }

    // The needle is real
    for (const [x, y] of needles) {
      const thread = dyes[wrap(Math.floor(firstTone * 6), dyes.length)];
      const steel = lerpColor(pale, ink, 0.24);
      const eyeAt: Dot = [x + 27, y - 4];
      const loop: Dot[] = [eyeAt, [x + 34, y - 9], [x + 40, y - 2], [x + 33, y + 5], [x + 24, y + 4], [x + 18, y + 9]];
      pen.curve(withAlpha(ink, 0.3), 1.1, loop.map(([lx, ly]): Dot => [lx + 0.5, ly + 1]));
      pen.curve(deep(look, thread, 0.35), 1.15, loop);
      pen.curve(thread, 0.7, loop);
      pen.limb(withAlpha(ink, 0.3), [[x + 0.6, y + 9.4], [x + 28, y - 2.8]], [0.3, 0.9], 0);
      pen.limb(steel, [[x, y + 8], [x + 28, y - 4.4]], [0.25, 1], 0.35);
      pen.line(lerpColor(pale, '#ffffff', 0.5), 0.35, [x + 5, y + 5.5], [x + 24, y - 2.9]);
      pen.line(ink, 0.6, [x + 25.4, y - 3.2], [x + 27.4, y - 4.1]);
      // Two threads of the cloth lie over it
      pen.at(x + 10, y + 3.6, 1, (p) => p.flat(cloth, -1.5, -1.6, 3, 3.2, 0.3), -0.42);
      for (const s of [-1.5, 1.5]) pen.disc(deep(look, cloth, 0.5), x + 10 + s, y + 3.6 - s * 0.44, 0.5, 1, -0.42);
    }
    ctx.restore();
  },
};
