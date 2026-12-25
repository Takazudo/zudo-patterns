import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, pictureTest, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'staffWidth', label: 'Staff Width', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flow', label: 'Flow', min: 0.35, max: 1.3, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'noteDensity', label: 'Note Density', min: 0.4, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two samples of a stave's course. */
const STEP = 0.0125;
/** Way down from one large stave to the next. */
const ROW = 0.96;
type Ctx = CanvasRenderingContext2D;
/** A pen stroke that swells: x, y (upwards) and width, in staff spaces. */
type Pen = readonly (readonly [number, number, number])[];

// Signs in staff spaces around the line they belong to.
const TREBLE: Pen = [
  [0.35, -0.42, 0.1], [-0.12, -0.5, 0.2], [-0.48, -0.02, 0.24], [-0.12, 0.62, 0.28], [0.62, 0.58, 0.36], [1.02, -0.15, 0.32], [0.62, -0.88, 0.24],
  [-0.15, -1.06, 0.2], [-0.95, -0.62, 0.32], [-1.28, 0.32, 0.42], [-0.82, 1.35, 0.42], [0.05, 2.3, 0.36], [0.62, 3.3, 0.36], [0.62, 4.25, 0.24],
  [0.3, 4.75, 0.14], [-0.08, 4.25, 0.18], [-0.1, 3.3, 0.18], [0.12, 1.6, 0.16], [0.42, -0.6, 0.15], [0.62, -1.75, 0.16], [0.35, -2.45, 0.18], [-0.2, -2.5, 0.2], [-0.42, -2.1, 0.2],
];
const BASS: Pen = [[-0.78, 0.1, 0.2], [-0.62, 0.72, 0.2], [-0.02, 1.02, 0.28], [0.68, 0.7, 0.46], [0.88, -0.1, 0.5], [0.42, -1.2, 0.34], [-0.35, -2.0, 0.18], [-1.0, -2.45, 0.05]];
const REST: Pen = [[-0.3, 1.55, 0.08], [0.02, 1.1, 0.24], [0.3, 0.68, 0.34], [0.02, 0.32, 0.42], [-0.12, 0, 0.36], [0.12, -0.36, 0.22], [0.42, -0.72, 0.1]];
const REST_HOOK: Pen = [[0.42, -0.72, 0.08], [0.0, -0.62, 0.3], [-0.32, -0.8, 0.3], [-0.22, -1.2, 0.18], [0.1, -1.55, 0.06]];
const SHORT_REST: Pen = [[-0.3, 0.42, 0.2], [0.02, 0.3, 0.12], [0.36, 0.58, 0.12], [0.2, -0.1, 0.13], [-0.08, -1.05, 0.14]];
const FLAG: Pen = [[0, 0, 0.12], [0.16, -0.62, 0.36], [0.72, -1.18, 0.26], [0.86, -1.8, 0.16], [0.58, -2.45, 0.05]];
const FLAT: Pen = [[-0.22, 0.12, 0.08], [0.12, 0.42, 0.22], [0.36, 0.2, 0.28], [0.14, -0.28, 0.2], [-0.24, -0.62, 0.08]];

interface Course {
  points: Point[];
  /** Direction of each sample, and which one is the middle of the stave. */
  angles: number[];
  middle: number;
}

interface Stave {
  course: Course;
  /** Staff space. */
  space: number;
  /** Half the width of the coloured band behind the lines. */
  band: number;
  /** Colours of the band, the lines and the notes. */
  fill: string;
  line: string;
  notes: readonly string[];
  /** Highest and lowest note, in steps from the middle line. */
  range: number;
  /** One pixel: lines and stems never get much thinner. */
  pixel: number;
}

function pick<T>(items: readonly T[], roll: number): T {
  return items[Math.min(items.length - 1, Math.floor(roll * items.length))];
}

/** Follow a slowly turning direction from the middle to both sides. */
function plotCourse(start: Point, turn: (s: number) => number, inside: (p: Point) => boolean): Course {
  const run = (sign: 1 | -1) => {
    const points: Point[] = [];
    const angles: number[] = [];
    let { x, y } = start;
    for (let i = 1; i < 6000; i++) {
      const angle = turn(sign * (i - 0.5) * STEP);
      x += sign * Math.cos(angle) * STEP;
      y += sign * Math.sin(angle) * STEP;
      points.push({ x, y });
      angles.push(turn(sign * i * STEP));
      if (!inside({ x, y })) break;
    }
    return { points, angles };
  };
  const [before, after] = [run(-1), run(1)];
  return {
    points: [...before.points.reverse(), start, ...after.points],
    angles: [...before.angles.reverse(), turn(0), ...after.angles],
    middle: before.points.length,
  };
}

/** The spot `along` the stave and `up` from its middle line, with the direction there. */
function spot({ points, angles, middle }: Course, along: number, up: number): Point & { angle: number } {
  const at = Math.min(points.length - 1.001, Math.max(0, middle + along / STEP));
  const i = Math.floor(at);
  const t = at - i;
  const [a, b] = [points[i], points[i + 1]];
  const angle = angles[i] + (angles[i + 1] - angles[i]) * t;
  return { x: a.x + (b.x - a.x) * t + Math.sin(angle) * up, y: a.y + (b.y - a.y) * t - Math.cos(angle) * up, angle };
}

/** Fill a swelling pen stroke; y grows upwards. */
function tracePen(ctx: Ctx, pen: Pen, flip = 1) {
  const dense: [number, number, number][] = [];
  for (let i = 0; i + 1 < pen.length; i++) {
    const [p0, p1, p2, p3] = [pen[Math.max(0, i - 1)], pen[i], pen[i + 1], pen[Math.min(pen.length - 1, i + 2)]];
    for (let j = i === 0 ? 0 : 1; j <= 7; j++) {
      const t = j / 7;
      const blend = (k: 0 | 1 | 2) =>
        0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t * t * t);
      dense.push([blend(0), blend(1) * flip, Math.max(0.02, blend(2))]);
    }
  }
  const sides = dense.map(([x, y, w], i) => {
    const [a, b] = [dense[Math.max(0, i - 1)], dense[Math.min(dense.length - 1, i + 1)]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, ny] = [(-(b[1] - a[1]) / length) * (w / 2), ((b[0] - a[0]) / length) * (w / 2)];
    return [x + nx, -(y + ny), x - nx, -(y - ny)] as const;
  });
  // One short piece after the other, all turning the same way, so crossings stay filled.
  for (let i = 0; i + 1 < sides.length; i++) {
    const [a, b] = [sides[i], sides[i + 1]];
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.lineTo(b[2], b[3]);
    ctx.lineTo(a[2], a[3]);
    ctx.closePath();
    ctx.moveTo(b[0], b[1]);
  }
  for (const [x, y, w] of dense) dot(ctx, x, y, w / 2);
}

function dot(ctx: Ctx, x: number, y: number, r: number) {
  ctx.moveTo(x + r, -y);
  ctx.arc(x, -y, r, 0, TAU);
}

type Sign = 'treble' | 'bass' | 'rest' | 'shortRest' | 'sharp' | 'flat';

/** Draw a sign in staff spaces around the origin. */
function drawSign(ctx: Ctx, sign: Sign, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (sign === 'treble') {
    tracePen(ctx, TREBLE);
    dot(ctx, -0.3, -2.06, 0.32);
  } else if (sign === 'bass') {
    tracePen(ctx, BASS);
    dot(ctx, -0.55, 0.02, 0.32);
    dot(ctx, 1.5, 0.48, 0.17);
    dot(ctx, 1.5, -0.48, 0.17);
  } else if (sign === 'rest') {
    tracePen(ctx, REST);
    tracePen(ctx, REST_HOOK);
  } else if (sign === 'shortRest') {
    tracePen(ctx, SHORT_REST);
    dot(ctx, -0.32, 0.5, 0.24);
  } else if (sign === 'flat') {
    ctx.rect(-0.32, -1.75, 0.13, 2.4);
    tracePen(ctx, FLAT);
  } else {
    for (const x of [-0.24, 0.24]) ctx.rect(x - 0.06, -1.28 - x * 0.3, 0.12, 2.56);
    for (const y of [-0.42, 0.42]) {
      ctx.moveTo(-0.52, y + 0.02);
      ctx.lineTo(0.52, y - 0.26);
      ctx.lineTo(0.52, y + 0.02);
      ctx.lineTo(-0.52, y + 0.3);
      ctx.closePath();
    }
  }
  ctx.fill();
}

type Head = 'full' | 'half' | 'whole';

function drawHead(ctx: Ctx, head: Head, color: string, inside: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(0, 0, head === 'whole' ? 0.78 : 0.66, 0.47, head === 'whole' ? 0 : -0.36, 0, TAU);
  ctx.fill();
  if (head === 'full') return;
  ctx.fillStyle = inside;
  ctx.beginPath();
  if (head === 'half') ctx.ellipse(0, 0, 0.52, 0.22, -0.52, 0, TAU);
  else ctx.ellipse(0, 0, 0.32, 0.36, 0.3, 0, TAU);
  ctx.fill();
}

/** Notes that hang on the stave, each a place along it and a height in steps from the middle line. */
class Writer {
  constructor(
    private readonly ctx: Ctx,
    private readonly stave: Stave,
  ) {}

  at(along: number, step: number, draw: () => void) {
    const { course, space } = this.stave;
    const { x, y, angle } = spot(course, along, (step / 2) * space);
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(angle);
    this.ctx.scale(space, space);
    draw();
    this.ctx.restore();
  }

  sign(sign: Sign, along: number, step: number, color: string) {
    this.at(along, step, () => drawSign(this.ctx, sign, color));
  }

  head(along: number, step: number, head: Head, color: string) {
    this.at(along, step, () => {
      const { ctx } = this;
      // Short extra lines carry a note above or below the stave.
      ctx.fillStyle = this.stave.line;
      const away = Math.sign(step);
      for (let line = 6; line <= Math.abs(step); line += 2) ctx.fillRect(-1.05, ((step - away * line) / 2) - 0.055, 2.1, 0.11);
      drawHead(ctx, head, color, this.stave.fill);
    });
  }

  /** From the head of a note to a height in steps. */
  stem(along: number, from: number, to: number, color: string) {
    const { course, space } = this.stave;
    const side = along + Math.sign(to - from) * 0.585 * space;
    const [a, b] = [spot(course, side, ((from + Math.sign(to - from) * 0.4) / 2) * space), spot(course, side, (to / 2) * space)];
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(space * 0.15, this.stave.pixel * 0.9);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  flag(along: number, to: number, up: boolean, color: string) {
    const side = along + (up ? 0.52 : -0.65) * this.stave.space;
    this.at(side, to, () => {
      this.ctx.fillStyle = color;
      this.ctx.beginPath();
      tracePen(this.ctx, FLAG, up ? 1 : -1);
      this.ctx.fill();
    });
  }

  /** A thick bar between two stem ends that bends with the stave. */
  beam(from: number, to: number, stepFrom: number, stepTo: number, up: boolean, color: string) {
    const { course, space } = this.stave;
    const shift = (up ? 0.585 : -0.585) * space;
    const count = Math.max(2, Math.ceil((to - from) / (space * 0.5)));
    const edge = (inner: number) =>
      Array.from({ length: count + 1 }, (_, i) => {
        const t = i / count;
        const reach = i === 0 ? -0.07 : i === count ? 0.07 : 0;
        return spot(course, from + (to - from) * t + shift + reach * space, ((stepFrom + (stepTo - stepFrom) * t + inner) / 2) * space);
      });
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const { x, y } of [...edge(0), ...edge(up ? -1 : 1).reverse()]) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fill();
  }
}

type Group = { width: number; kind: 'quarter' | 'chord' | 'half' | 'whole' | 'eighth' | 'beam' | 'rest' | 'shortRest'; count: number };

function pickGroup(roll: number, count: number): Group {
  if (roll < 0.16) return { width: 1, kind: 'quarter', count: 1 };
  if (roll < 0.27) return { width: 1, kind: 'chord', count: 1 };
  if (roll < 0.37) return { width: 1.15, kind: 'half', count: 1 };
  if (roll < 0.42) return { width: 1.25, kind: 'whole', count: 1 };
  if (roll < 0.53) return { width: 1.05, kind: 'eighth', count: 1 };
  if (roll < 0.86) {
    const notes = count < 0.45 ? 2 : count < 0.65 ? 3 : 4;
    return { width: 0.25 + notes * 0.84, kind: 'beam', count: notes };
  }
  return { width: 0.85, kind: roll < 0.93 ? 'rest' : 'shortRest', count: 0 };
}

function writeBar(writer: Writer, stave: Stave, start: number, length: number, random: Rand, noteDensity: number, clef: Sign | null, accents: number) {
  const { space, notes, range } = stave;
  const slot = (3.5 - noteDensity * 1.45) * space;
  let from = start + 1.1 * space;
  const [clefTone, melodyStart] = [random(), random()];
  if (clef !== null) {
    writer.sign(clef, from + 1.3 * space, clef === 'treble' ? -2 : 2, pick(notes, clefTone));
    from += 3.6 * space;
  }
  const room = start + length - 0.5 * space - from;
  const groups: Group[] = [];
  let wide = 0;
  for (let i = 0; i < 24; i++) {
    const group = pickGroup(random(), random());
    if (wide + group.width > room / slot) continue;
    groups.push(group);
    wide += group.width;
  }
  const scale = groups.length > 0 ? Math.min(1.35, room / slot / wide) : 1;
  let step = Math.round((melodyStart * 2 - 1) * range * 0.7);
  const limit = (value: number) => Math.max(-range, Math.min(range, value));
  const move = (roll: number) => {
    step = limit(step + Math.round((roll * 2 - 1) * 3.4) - Math.round(step / (range * 1.5)));
    return step;
  };
  let at = from;
  for (const { kind, width, count } of groups) {
    const span = width * scale * slot;
    const [tone, sign, signKind, ...rolls] = Array.from({ length: 9 }, random);
    const color = tone < 1 - accents ? notes[0] : pick(notes, (tone - 1 + accents) / accents);
    const middle = at + span / 2;
    if (kind === 'rest' || kind === 'shortRest') writer.sign(kind, middle, 0, color);
    else if (kind === 'beam') {
      const steps = Array.from({ length: count }, (_, i) => move(rolls[i]));
      const gap = (span - 0.25 * scale * slot) / count;
      const places = steps.map((_, i) => at + 0.125 * scale * slot + gap * (i + 0.5));
      const up = steps.reduce((sum, value) => sum + value, 0) <= 0;
      const dir = up ? 1 : -1;
      const lean = Math.max(-2, Math.min(2, (steps[count - 1] - steps[0]) * 0.5));
      const base = Math.max(...steps.map((value, i) => dir * (value - lean * (i / (count - 1) - 0.5))));
      const bar = (i: number) => dir * (base + 6) + lean * (i / (count - 1) - 0.5);
      steps.forEach((value, i) => writer.stem(places[i], value, bar(i) - dir * 0.4, color));
      writer.beam(places[0], places[count - 1], bar(0), bar(count - 1), up, color);
      if (rolls[4] < 0.4) writer.beam(places[0], places[count - 1], bar(0) - dir * 1.6, bar(count - 1) - dir * 1.6, up, color);
      steps.forEach((value, i) => writer.head(places[i], value, 'full', color));
    } else {
      const value = move(rolls[0]);
      const up = value <= 0;
      const dir = up ? 1 : -1;
      if (kind !== 'whole') writer.stem(middle, value, value + dir * 7, color);
      if (kind === 'eighth') writer.flag(middle, value + dir * 7, up, color);
      writer.head(middle, value, kind === 'half' ? 'half' : kind === 'whole' ? 'whole' : 'full', color);
      if (kind === 'chord') for (const third of [2, 4]) writer.head(middle, value + dir * third, 'full', color);
      if (sign < 0.24 && kind !== 'chord') writer.sign(signKind < 0.5 ? 'sharp' : 'flat', middle - 1.35 * space, value, color);
    }
    at += span;
  }
}

function drawStave(ctx: Ctx, stave: Stave, streams: (bar: number) => Rand, noteDensity: number, accents: number, bg: string, shows: ReturnType<typeof pictureTest>) {
  const { course, space, band, fill, line } = stave;
  const { points, angles, middle } = course;
  const side = (up: number) => points.map((p, i) => ({ x: p.x + Math.sin(angles[i]) * up, y: p.y - Math.cos(angles[i]) * up }));
  const trace = (path: readonly Point[]) => {
    ctx.beginPath();
    for (const { x, y } of path) ctx.lineTo(x, y);
  };
  ctx.lineJoin = 'round';
  // The band, with a rim of background so it lies clearly on top of what it crosses.
  trace([...side(band), ...side(-band).reverse()]);
  ctx.closePath();
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.028;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineCap = 'butt';
  ctx.lineWidth = Math.max(space * 0.105, stave.pixel * 0.7);
  for (let i = -2; i <= 2; i++) {
    trace(side(i * space));
    ctx.stroke();
  }

  const writer = new Writer(ctx, stave);
  const bar = 15 * space;
  const phase = streams(1e6)() * bar;
  const [first, last] = [-middle * STEP, (points.length - 1 - middle) * STEP];
  for (let k = Math.floor((first - phase) / bar); phase + k * bar < last; k++) {
    const random = streams(k);
    const [clefRoll, double] = [random(), random()];
    const start = phase + k * bar;
    const centre = spot(course, start + bar / 2, 0);
    if (!shows(centre.x, centre.y, bar / 2 + 9 * space)) continue;
    ctx.fillStyle = line;
    const upright = (along: number, wide: number) => {
      if (along < first || along > last) return;
      const [a, b] = [spot(course, along, 2.05 * space), spot(course, along, -2.05 * space)];
      ctx.strokeStyle = line;
      ctx.lineWidth = Math.max(wide * space, stave.pixel * 0.9);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    };
    upright(start, 0.16);
    if (double < 0.25) upright(start - 0.5 * space, 0.16);
    const clef = ((k % 2) + 2) % 2 === 0 || clefRoll < 0.2 ? (clefRoll < 0.62 ? 'treble' : 'bass') : null;
    writeBar(writer, stave, start, bar, random, noteDensity, clef, accents);
  }
}

/** A few signs away from the staves, as if they had flown off. */
function drawLoose(ctx: Ctx, kind: number, size: number, color: string, second: string, bg: string) {
  ctx.save();
  ctx.scale(size, size);
  const head = (x: number, y: number) => {
    ctx.save();
    ctx.translate(x, y);
    drawHead(ctx, 'full', color, bg);
    ctx.restore();
  };
  ctx.fillStyle = color;
  if (kind < 0.3) {
    ctx.fillRect(0.5, -1.9, 0.15, 3.2);
    ctx.save();
    ctx.translate(0.58, -1.9);
    ctx.beginPath();
    tracePen(ctx, FLAG);
    ctx.fill();
    ctx.restore();
    head(0, 1.4);
  } else if (kind < 0.62) {
    ctx.fillRect(-0.62, -1.4, 0.15, 2.8);
    ctx.fillRect(1.36, -1.8, 0.15, 2.8);
    ctx.beginPath();
    for (const y of kind < 0.46 ? [0] : [0, 0.8]) {
      ctx.moveTo(-0.62, -1.5 + y);
      ctx.lineTo(1.51, -1.93 + y);
      ctx.lineTo(1.51, -1.43 + y);
      ctx.lineTo(-0.62, -1 + y);
      ctx.closePath();
    }
    ctx.fill();
    head(-1.13, 1.45);
    head(0.85, 1.05);
  } else if (kind < 0.74) {
    ctx.translate(0, 0.9);
    ctx.scale(0.85, 0.85);
    drawSign(ctx, 'treble', color);
  } else if (kind < 0.84) drawSign(ctx, 'sharp', second);
  else if (kind < 0.92) drawSign(ctx, 'rest', second);
  else {
    ctx.fillRect(0.5, -1.9, 0.15, 3.2);
    head(0, 1.4);
  }
  ctx.restore();
}

// scheme-mode: semantic — a tint of the foreground behind the large stave, full foreground colours for the others, bg for rims and cut-out notes
export const flowingMusicStaves: PatternGenerator = {
  name: 'flowing-music-staves',
  displayName: 'Flowing Music Staves',
  description:
    'Sheet music on the move: five-line staves sweep across like ribbons and carry notes, beams, rests and treble and bass clefs that follow every bend, with a few loose notes around them. Melody, song.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const staffWidth = getParam(options, paramDefs, 'staffWidth');
    const flow = getParam(options, paramDefs, 'flow');
    const noteDensity = getParam(options, paramDefs, 'noteDensity');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const places = forkPlaces(rand);
    const tilt = (places(0, 0, 9)() - 0.5) * 0.44;
    const unit = Math.min(width, height) / granularity;
    // Room around the turned picture.
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reachX = Math.abs(Math.cos(tilt)) * halfX + Math.abs(Math.sin(tilt)) * halfY;
    const reachY = Math.abs(Math.cos(tilt)) * halfY + Math.abs(Math.sin(tilt)) * halfX;

    const shows = pictureTest({ width, height }, { unit, angle: tilt });

    const colorful = withoutColor(pool, ink);
    const others = (color: string) => withoutColor(pool, color).filter((other) => contrastRatio(other, bg) >= 1.6);

    const planStave = (row: number, layer: number): Stave => {
      const [y, a1, a2, p1, p2, k1, k2, tone] = Array.from({ length: 8 }, places(row, layer, 1));
      const space = (layer === 0 ? 0.058 : 0.029) * staffWidth;
      const swing = (layer === 0 ? 0.68 : 0.86) * (0.75 + a1 * 0.5);
      const waves = (layer === 0 ? 2.3 : 2.9) * (0.85 + k1 * 0.3);
      const turn = (s: number) => flow * (swing * Math.sin(s * waves + p1 * TAU) + (0.1 + a2 * 0.16) * Math.sin(s * waves * (2.27 + k2 * 0.4) + p2 * TAU));
      const base = (row + layer * 0.5) * ROW + (y - 0.5) * 0.14;
      const course = plotCourse({ x: 0, y: base }, turn, (p) => Math.abs(p.x) < reachX + 0.3);
      const color = pick(colorful, tone);
      if (layer === 0) {
        const fill = lerpColor(bg, color, 0.2);
        const accents = others(ink).filter((other) => contrastRatio(other, fill) >= 1.7);
        return { course, space, band: space * 2.9, fill, line: lerpColor(fill, ink, 0.72), notes: [ink, ...accents], range: 6, pixel: 1 / unit };
      }
      const note = contrastingColor(color, [bg, ink], 1.8);
      const accents = withoutColor(pool, color).filter((other) => other !== note && contrastRatio(other, color) >= 2.4);
      return { course, space, band: space * 4.7, fill: color, line: lerpColor(color, note, 0.75), notes: [note, ...accents], range: 4, pixel: 1 / unit };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    ctx.scale(unit, unit);

    const staves: { stave: Stave; row: number; layer: number }[] = [];
    for (const layer of [1, 0]) {
      for (let row = Math.floor((-reachY - 0.5) / ROW) - 1; row * ROW < reachY + 0.9; row++) staves.push({ stave: planStave(row, layer), row, layer });
    }

    const grid = 0.17;
    for (let j = Math.floor(-reachY / grid) - 1; j * grid < reachY + grid; j++) {
      for (let i = Math.floor(-reachX / grid) - 1; i * grid < reachX + grid; i++) {
        const [jx, jy, show, kind, size, turn, tone, second] = Array.from({ length: 8 }, places(j, i, 2));
        const [x, y] = [(i + jx * 0.5) * grid, (j + jy * 0.5) * grid];
        const r = 0.016 + size * size * 0.018;
        if (show > 0.4 + noteDensity * 0.6 || !shows(x, y, r * 3)) continue;
        const near = staves.some(({ stave }) => {
          const clear = Math.max(stave.band, stave.space * 4.4) + r * 2.4;
          const { points } = stave.course;
          for (let k = 0; k < points.length; k += 4) if (Math.abs(points[k].x - x) < clear && Math.hypot(points[k].x - x, points[k].y - y) < clear) return true;
          return false;
        });
        if (near) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((turn - 0.5) * 0.9);
        drawLoose(ctx, kind, r, pick(pool, tone), pick(pool, second), bg);
        ctx.restore();
      }
    }

    for (const { stave, row, layer } of staves) {
      drawStave(ctx, stave, (bar) => places(row * 2 + layer, bar, 3), noteDensity, layer === 0 ? 0.55 : 0.2, bg, shows);
    }
    ctx.restore();
  },
};
