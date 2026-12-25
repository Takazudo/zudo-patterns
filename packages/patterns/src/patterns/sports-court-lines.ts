import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'courtScale', label: 'Court Scale', min: 60, max: 150, step: 5, defaultValue: 100 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 5, max: 16, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'overlap', label: 'Court Overlap', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;

/** Metres across the canvas's short side at the default scale. */
const METRES = 20;
/** One court with the floor around it. */
const PLOT_WIDTH = 33;
const PLOT_HEIGHT = 19.5;

/** All measures are the official ones in metres, with the court's long side along x. */
interface Court {
  length: number;
  width: number;
  /** Painted in order. `tone` picks one of the court's colours, 0 is the field. */
  areas: { trace: Trace; tone: number }[];
  /** Drawn with one stroke width, whatever the sport. */
  lines: Trace;
  dashed?: Trace;
  ball: 'basket' | 'tennis' | 'volley' | 'shuttle' | 'hand';
  net?: number;
  hoops?: number;
  goals?: number;
}

const box =
  (x0: number, y0: number, x1: number, y1: number): Trace =>
  (ctx) =>
    ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));

const bar =
  (x0: number, y0: number, x1: number, y1: number): Trace =>
  (ctx) => {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
  };

const ring =
  (x: number, y: number, r: number, from = 0, to = TAU): Trace =>
  (ctx) => {
    ctx.moveTo(x + Math.cos(from) * r, y + Math.sin(from) * r);
    ctx.arc(x, y, r, from, to);
  };

const all =
  (...traces: Trace[]): Trace =>
  (ctx) =>
    traces.forEach((trace) => trace(ctx));

const mirrored = (make: (side: 1 | -1) => Trace): Trace => all(make(-1), make(1));

const field = (length: number, width: number) => box(-length / 2, -width / 2, length / 2, width / 2);

function basketball(): Court {
  const [l, w] = [14, 7.5];
  const hoop = l - 1.575;
  const arc = (side: 1 | -1): Trace => (ctx) => {
    ctx.moveTo(side * l, -6.75);
    ctx.arc(side * hoop, 0, 6.75, -Math.PI / 2, Math.PI / 2, side > 0);
    ctx.lineTo(side * l, 6.75);
  };
  const key = mirrored((side) => box(side * l, -2.45, side * (l - 5.8), 2.45));
  return {
    length: 28,
    width: 15,
    areas: [
      { trace: mirrored(arc), tone: 1 },
      { trace: mirrored((side) => ring(side * (l - 5.8), 0, 1.8)), tone: 3 },
      { trace: key, tone: 2 },
      { trace: ring(0, 0, 1.8), tone: 2 },
    ],
    lines: all(
      field(28, 15),
      bar(0, -w, 0, w),
      ring(0, 0, 1.8),
      mirrored(arc),
      key,
      mirrored((side) => ring(side * (l - 5.8), 0, 1.8, side > 0 ? Math.PI / 2 : -Math.PI / 2, side > 0 ? Math.PI * 1.5 : Math.PI / 2)),
      mirrored((side) => ring(side * hoop, 0, 1.25, side > 0 ? Math.PI / 2 : -Math.PI / 2, side > 0 ? Math.PI * 1.5 : Math.PI / 2)),
    ),
    dashed: mirrored((side) => ring(side * (l - 5.8), 0, 1.8, side > 0 ? -Math.PI / 2 : Math.PI / 2, side > 0 ? Math.PI / 2 : Math.PI * 1.5)),
    ball: 'basket',
    hoops: hoop,
  };
}

function tennis(): Court {
  const [l, w, s] = [11.885, 5.485, 4.115];
  return {
    length: l * 2,
    width: w * 2,
    areas: [
      { trace: mirrored((side) => box(-l, side * w, l, side * s)), tone: 1 },
      { trace: all(box(-6.4, -s, 0, 0), box(0, 0, 6.4, s)), tone: 2 },
      { trace: all(box(0, -s, 6.4, 0), box(-6.4, 0, 0, s)), tone: 3 },
    ],
    lines: all(
      field(l * 2, w * 2),
      mirrored((side) => bar(-l, side * s, l, side * s)),
      mirrored((side) => bar(side * 6.4, -s, side * 6.4, s)),
      bar(-6.4, 0, 6.4, 0),
      mirrored((side) => bar(side * l, 0, side * (l - 0.5), 0)),
    ),
    ball: 'tennis',
    net: w + 0.91,
  };
}

function volleyball(): Court {
  return {
    length: 18,
    width: 9,
    areas: [
      { trace: box(-3, -4.5, 0, 4.5), tone: 2 },
      { trace: box(0, -4.5, 3, 4.5), tone: 1 },
    ],
    lines: all(field(18, 9), mirrored((side) => bar(side * 3, -4.5, side * 3, 4.5)), bar(0, -4.5, 0, 4.5)),
    dashed: mirrored((side) => all(bar(side * 3, -6.2, side * 3, -4.5), bar(side * 3, 4.5, side * 3, 6.2))),
    ball: 'volley',
    net: 5.3,
  };
}

function badminton(): Court {
  const [l, w] = [6.7, 3.05];
  return {
    length: 13.4,
    width: 6.1,
    areas: [
      { trace: all(box(-l, -w, -1.98, 0), box(1.98, 0, l, w)), tone: 1 },
      { trace: box(-1.98, -w, 1.98, w), tone: 2 },
    ],
    lines: all(
      field(13.4, 6.1),
      mirrored((side) => bar(-l, side * (w - 0.46), l, side * (w - 0.46))),
      mirrored((side) => bar(side * 1.98, -w, side * 1.98, w)),
      mirrored((side) => bar(side * (l - 0.76), -w, side * (l - 0.76), w)),
      mirrored((side) => bar(side * 1.98, 0, side * l, 0)),
    ),
    ball: 'shuttle',
    net: w + 0.3,
  };
}

/** Three thirds, a shooting circle at each end. */
function netball(): Court {
  const [l, w] = [15.25, 7.6];
  const circle = (side: 1 | -1): Trace =>
    ring(side * l, 0, 4.9, side > 0 ? Math.PI / 2 : -Math.PI / 2, side > 0 ? Math.PI * 1.5 : Math.PI / 2);
  return {
    length: l * 2,
    width: w * 2,
    areas: [
      { trace: box(-l / 3, -w, l / 3, w), tone: 1 },
      { trace: mirrored(circle), tone: 2 },
      { trace: ring(0, 0, 0.9), tone: 3 },
    ],
    lines: all(field(l * 2, w * 2), mirrored((side) => bar((side * l) / 3, -w, (side * l) / 3, w)), mirrored(circle), ring(0, 0, 0.9)),
    ball: 'hand',
    hoops: l - 0.1,
  };
}

/** Handball is 40 by 20 metres; one plot shows it from the goal to a little past the middle. */
function handball(): Court {
  const [goal, w] = [-14.5, 9];
  const zone = (r: number): Trace => (ctx) => {
    ctx.moveTo(goal, -1.5 - r);
    ctx.arc(goal, -1.5, r, -Math.PI / 2, 0);
    ctx.lineTo(goal + r, 1.5);
    ctx.arc(goal, 1.5, r, 0, Math.PI / 2);
  };
  return {
    length: 29,
    width: 18,
    areas: [
      { trace: box(5.5, -w, 14.5, w), tone: 1 },
      { trace: zone(6), tone: 2 },
      { trace: ring(5.5, 0, 3), tone: 3 },
    ],
    lines: all(field(29, 18), bar(5.5, -w, 5.5, w), zone(6), ring(5.5, 0, 3), bar(goal + 7, -0.5, goal + 7, 0.5)),
    dashed: (ctx) => {
      const lean = Math.acos((w - 1.5) / 9);
      ctx.moveTo(goal + Math.sin(lean) * 9, -w);
      ctx.arc(goal, -1.5, 9, -Math.PI / 2 + lean, 0);
      ctx.lineTo(goal + 9, 1.5);
      ctx.arc(goal, 1.5, 9, 0, Math.PI / 2 - lean);
    },
    ball: 'hand',
    goals: goal,
  };
}

const BASE = [basketball, tennis, basketball, netball, handball, tennis];
const OVER = [volleyball, badminton, volleyball, tennis, basketball];

const shuffled = <T,>(list: readonly T[], rand: Rand): T[] => {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

function paintAreas(ctx: Ctx, court: Court, tones: readonly string[]) {
  ctx.fillStyle = tones[0];
  ctx.fillRect(-court.length / 2, -court.width / 2, court.length, court.width);
  for (const { trace, tone } of court.areas) {
    ctx.fillStyle = tones[tone % tones.length];
    ctx.beginPath();
    trace(ctx);
    ctx.fill();
  }
}

function paintLines(ctx: Ctx, court: Court, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';
  ctx.beginPath();
  court.lines(ctx);
  ctx.stroke();
  if (!court.dashed) return;
  ctx.setLineDash([width * 2.4, width * 1.6]);
  ctx.beginPath();
  court.dashed(ctx);
  ctx.stroke();
  ctx.setLineDash([]);
}

interface Gear {
  line: string;
  dark: string;
  rim: string;
}

/** Net, hoops and goal stand on the floor, so each drops a shadow. */
function paintGear(ctx: Ctx, court: Court, width: number, { line, dark, rim }: Gear) {
  const shade = withAlpha(dark, 0.28);
  if (court.net) {
    const reach = court.net;
    ctx.fillStyle = shade;
    ctx.fillRect(0, -reach, 0.95, reach * 2);
    ctx.strokeStyle = dark;
    ctx.lineWidth = width * 0.75;
    ctx.beginPath();
    bar(0, -reach, 0, reach)(ctx);
    ctx.stroke();
    ctx.fillStyle = dark;
    for (const y of [-reach, reach]) {
      ctx.beginPath();
      ctx.arc(0, y, width * 0.95, 0, TAU);
      ctx.fill();
    }
  }
  if (court.hoops) {
    for (const side of [-1, 1]) {
      const x = side * court.hoops;
      ctx.fillStyle = shade;
      ctx.fillRect(x + side * 0.5 + 0.35, -0.9 + 0.35, width, 1.8);
      ctx.fillStyle = dark;
      ctx.fillRect(x + side * 0.55 - width / 2, -1, width, 2);
      ctx.fillStyle = line;
      ctx.strokeStyle = rim;
      ctx.lineWidth = width * 0.9;
      ctx.beginPath();
      ctx.arc(x, 0, 0.5, 0, TAU);
      ctx.fill();
      ctx.stroke();
    }
  }
  if (court.goals) {
    const x = court.goals;
    ctx.fillStyle = shade;
    ctx.fillRect(x - 1.1, -1.5, 1.1, 3.3);
    ctx.strokeStyle = line;
    ctx.lineWidth = width * 0.4;
    ctx.beginPath();
    for (let i = 1; i < 6; i++) bar(x - 1.1, -1.5 + i * 0.5, x, -1.5 + i * 0.5)(ctx);
    bar(x - 0.55, -1.5, x - 0.55, 1.5)(ctx);
    ctx.stroke();
    ctx.strokeStyle = dark;
    ctx.lineWidth = width * 0.9;
    ctx.beginPath();
    box(x - 1.1, -1.5, x, 1.5)(ctx);
    ctx.stroke();
  }
}

/** Balls are drawn three times their real size, or they would vanish. */
function paintBall(ctx: Ctx, kind: Court['ball'], colors: { fill: string; seam: string; shade: string }) {
  const r = kind === 'tennis' || kind === 'shuttle' ? 0.42 : 0.62;
  ctx.fillStyle = colors.shade;
  ctx.beginPath();
  ctx.ellipse(r * 0.5, r * 0.55, r * 1.05, r, 0.6, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = colors.seam;
  ctx.fillStyle = colors.fill;
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.16;
  if (kind === 'shuttle') {
    ctx.beginPath();
    ctx.moveTo(-r * 0.3, 0);
    ctx.lineTo(r * 1.5, -r * 0.9);
    ctx.quadraticCurveTo(r * 1.9, 0, r * 1.5, r * 0.9);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    for (const y of [-0.45, 0, 0.45]) bar(0, y * r * 0.3, r * 1.6, y * r)(ctx);
    ctx.stroke();
    ctx.fillStyle = colors.seam;
    ctx.beginPath();
    ctx.arc(-r * 0.2, 0, r * 0.42, 0, TAU);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.beginPath();
  if (kind === 'basket') {
    bar(-r, 0, r, 0)(ctx);
    bar(0, -r, 0, r)(ctx);
    ring(-r * 1.25, 0, r * 0.85)(ctx);
    ring(r * 1.25, 0, r * 0.85)(ctx);
  } else if (kind === 'tennis') {
    ring(-r * 1.15, 0, r * 0.95)(ctx);
    ring(r * 1.15, 0, r * 0.95)(ctx);
  } else {
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU;
      ring(Math.cos(a) * r * 1.1, Math.sin(a) * r * 1.1, r * 1.12)(ctx);
      ring(Math.cos(a) * r * 1.35, Math.sin(a) * r * 1.35, r * 1.05)(ctx);
    }
  }
  ctx.stroke();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.stroke();
}

// scheme-mode: semantic — every foreground is a floor colour, bg or the lightest colour paints the lines
export const sportsCourtLines: PatternGenerator = {
  name: 'sports-court-lines',
  displayName: 'Sports Court Lines',
  description:
    'Bold sports hall floor from above: basketball keys and three-point arcs, tennis service boxes, volleyball and badminton courts crossing each other in bright colours, with nets, hoops, goals and stray balls.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');
    const metre = (unit / METRES) * (getParam(options, paramDefs, 'courtScale') / 100);
    const stroke = (getParam(options, paramDefs, 'lineWidth') / 1000) * (unit / metre);
    const overlap = getParam(options, paramDefs, 'overlap');

    const plan = forkRand(rand);
    const plotAt = forkPlaces(rand);
    const overAt = forkPlaces(rand);

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const seen = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const floors =
      seen.length >= 4
        ? seen
        : [...seen, ...seen.flatMap((color) => [0.66, 0.42, 0.24].map((t) => lerpColor(bg, color, t)))].slice(0, 7);
    const byContrast = [bg, ...seen, '#ffffff', '#101418'].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const worst = (line: string) => Math.min(...floors.map((floor) => contrastRatio(line, floor)));
    const line = seen.length < 4 || worst(bg) >= 1.6 ? bg : byContrast[0];
    const dark = lerpColor(byContrast[byContrast.length - 1], '#000000', 0.2);
    const neutral = (color: string) => rgbToHsl(...hexToRgb(color)).s < 18;
    /** Greys and near-blacks are for the small areas; a field and its surroundings get a real colour. */
    const boldFirst = (tones: string[]) => {
      const bold = tones.filter((tone) => !neutral(tone));
      return bold.length >= 3 ? [...bold.slice(0, 3), ...tones.filter(neutral), ...bold.slice(3)] : tones;
    };
    const grounds = boldFirst(floors).slice(0, Math.max(3, floors.filter((floor) => !neutral(floor)).length));
    const orange = nearestHue(seen, 18);
    const lime = nearestHue(seen, 60);

    const angle = (plan() < 0.5 ? -1 : 1) * (0.14 + plan() * 0.5);
    const phase = Math.floor(plan() * grounds.length);
    const shiftX = (plan() - 0.5) * PLOT_WIDTH;
    const shiftY = (plan() - 0.5) * PLOT_HEIGHT;

    const reach = Math.hypot(width, height) / 2 / metre;
    const from = (center: number, size: number) => Math.floor((-reach - center) / size) - 1;
    const to = (center: number, size: number) => Math.ceil((reach - center) / size) + 1;

    interface Placed {
      court: Court;
      x: number;
      y: number;
      turn: number;
      tones: string[];
      rand: Rand;
    }
    const inPlace = (item: Placed, draw: () => void) => {
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate(item.turn);
      draw();
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(metre, metre);

    const plots: Placed[] = [];
    const slide = (row: number) => plotAt(row, 9001)() * PLOT_WIDTH;
    for (let row = from(shiftY, PLOT_HEIGHT); row <= to(shiftY, PLOT_HEIGHT); row++) {
      const rowShift = shiftX + slide(row);
      for (let col = from(rowShift, PLOT_WIDTH); col <= to(rowShift, PLOT_WIDTH); col++) {
        const own = plotAt(row, col);
        const count = grounds.length;
        const at = (((col + row * 3 + phase) % count) + count) % count;
        const runOff = grounds[at];
        const tones = boldFirst(shuffled(withoutColor(floors, runOff), own));
        const court = BASE[Math.floor(own() * BASE.length)]();
        const x = rowShift + col * PLOT_WIDTH;
        const y = shiftY + row * PLOT_HEIGHT;
        ctx.fillStyle = runOff;
        ctx.fillRect(x - PLOT_WIDTH / 2 - 0.02, y - PLOT_HEIGHT / 2 - 0.02, PLOT_WIDTH + 0.04, PLOT_HEIGHT + 0.04);
        plots.push({ court, x, y, turn: own() < 0.5 ? 0 : Math.PI, tones: [...tones, runOff], rand: own });
      }
    }
    for (const plot of plots) inPlace(plot, () => paintAreas(ctx, plot.court, plot.tones));

    const overs: Placed[] = [];
    for (let row = from(shiftY, PLOT_HEIGHT); row <= to(shiftY, PLOT_HEIGHT); row++) {
      for (let col = from(shiftX, PLOT_WIDTH * 0.75); col <= to(shiftX, PLOT_WIDTH * 0.75); col++) {
        const own = overAt(row, col);
        const [there, kind, dx, dy, spin, tilt] = Array.from({ length: 6 }, own);
        if (there > overlap) continue;
        const court = OVER[Math.floor(kind * OVER.length)]();
        overs.push({
          court,
          x: shiftX + (col + (row % 2 === 0 ? 0.5 : 0) + (dx - 0.5) * 0.3) * PLOT_WIDTH * 0.75,
          y: shiftY + (row + 0.5 + (dy - 0.5) * 0.4) * PLOT_HEIGHT,
          turn: Math.PI / 2 + (spin < 0.45 ? 0 : (spin < 0.72 ? 1 : -1) * (0.45 + tilt * 0.35)),
          tones: boldFirst(shuffled(floors, own)),
          rand: own,
        });
      }
    }
    // Where a second court crosses a first one, the shared floor gets its own colours.
    const nextTo = (color: string, step: number) => floors[(floors.indexOf(color) + step + floors.length) % floors.length];
    for (const over of overs) {
      inPlace(over, () => paintAreas(ctx, over.court, over.tones));
      const span = Math.hypot(over.court.length, over.court.width) / 2;
      for (const plot of plots) {
        if (Math.abs(plot.x - over.x) > span + 15.5 || Math.abs(plot.y - over.y) > span + 9.5) continue;
        ctx.save();
        ctx.beginPath();
        ctx.rect(plot.x - plot.court.length / 2, plot.y - plot.court.width / 2, plot.court.length, plot.court.width);
        ctx.clip();
        const mixed = over.tones.map((tone) => nextTo(tone, 2));
        const clash = mixed[0] === plot.tones[0];
        inPlace(over, () => paintAreas(ctx, over.court, clash ? [...mixed.slice(1), mixed[0]] : mixed));
        ctx.restore();
      }
    }

    const gear: Gear = { line, dark, rim: contrastRatio(orange, line) > 1.8 ? orange : dark };
    for (const placed of [...plots, ...overs]) inPlace(placed, () => paintLines(ctx, placed.court, line, stroke));
    for (const placed of [...plots, ...overs]) inPlace(placed, () => paintGear(ctx, placed.court, stroke, gear));

    for (const placed of [...plots, ...overs]) {
      const { court, rand: own } = placed;
      inPlace(placed, () => {
        for (let i = 0; i < 2; i++) {
          const [there, x, y, spin] = Array.from({ length: 4 }, own);
          if (there > 0.75) continue;
          ctx.save();
          ctx.translate((x - 0.5) * court.length * 0.8, (y - 0.5) * court.width * 0.8);
          ctx.rotate(spin * TAU);
          const fill = court.ball === 'basket' ? orange : court.ball === 'tennis' ? lime : byContrast[0];
          paintBall(ctx, court.ball, { fill, seam: contrastingColor(fill, [dark, bg], 2), shade: withAlpha(dark, 0.3) });
          ctx.restore();
        }
      });
    }
    ctx.restore();
  },
};
