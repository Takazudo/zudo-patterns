import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, forkPlaces, forkRand, nearestHue, paintBlend, pictureTest, traceClosedPath, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'studySize', label: 'Study Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'finish', label: 'Finish (quick poses to finished studies)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'washes', label: 'Watercolour (faint to strong)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Width of a sketchbook page, as a share of the canvas's short side. */
const PAGE = 1.02;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Path text with absolute numbers: M, L, Q, C and Z as in SVG, E x y rx ry [turn]
 * for an ellipse, R x y w h [r] for a box, and O or W for a closed or an open
 * curve through the listed points.
 */
function trace(ctx: Ctx, text: string) {
  for (const [, name, rest] of text.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else if (name === 'E') {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    } else {
      const count = n.length / 2;
      const closed = name === 'O';
      const at = (i: number) => (closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i))) * 2;
      ctx.moveTo(n[0], n[1]);
      for (let i = 0; i < (closed ? count : count - 1); i++) {
        const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        ctx.bezierCurveTo(
          n[b] + (n[c] - n[a]) / 6, n[b + 1] + (n[c + 1] - n[a + 1]) / 6,
          n[c] - (n[d] - n[b]) / 6, n[c + 1] - (n[d + 1] - n[b + 1]) / 6,
          n[c], n[c + 1],
        );
      }
      if (closed) ctx.closePath();
    }
  }
}

/** Pencil and brush on one page. Units: a finished bird is about 100 across. */
class Sketch {
  constructor(
    readonly ctx: Ctx,
    readonly random: Rand,
    /** Pixels per unit */
    readonly pixels: number,
    readonly paper: string,
    readonly lead: string,
    readonly finish: number,
    readonly washes: number,
  ) {}

  private pass(path: string, width: number, alpha: number, shake: number, dash: number[]) {
    const { ctx, random } = this;
    const [dx, dy, turn] = [(random() - 0.5) * shake, (random() - 0.5) * shake, (random() - 0.5) * shake * 0.022];
    ctx.save();
    ctx.translate(dx, dy);
    ctx.rotate(turn);
    ctx.setLineDash(dash);
    ctx.lineDashOffset = random() * 40;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = this.lead;
    ctx.lineWidth = Math.max(width, 0.85 / this.pixels);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx, path);
    ctx.stroke();
    ctx.restore();
  }

  /** Light searching lines that stay visible under the drawing */
  guide(path: string) {
    for (const shake of [1, 3.4, 4.4]) this.pass(path, 0.55, 0.34, shake, []);
  }

    /** The darker line on top, gone over three times */
  line(path: string, width = 1.3) {
    this.pass(path, width * 0.78, 0.86, 0.2, []);
    this.pass(path, width * 0.5, 0.62, 1.1, [26, 4, 60, 7]);
    this.pass(path, width * 0.42, 0.5, 1.9, [44, 12, 9, 5]);
  }

  /** Feathers and other small lines, only in finished studies */
  detail(path: string, width = 0.8) {
    this.pass(path, width, mix(0.05, 0.85, this.finish), 0.5, []);
  }

  /** Watercolour that does not quite meet the lines. `path` is a list of spots. */
  wash(color: string, spots: string, strength = 1, loose = 6) {
    const { ctx, random } = this;
    const n = spots.trim().split(/\s+/).map(Number);
    ctx.save();
    ctx.globalCompositeOperation = paintBlend(color, this.paper);
    ctx.fillStyle = color;
    const [dx, dy] = [(random() - 0.35) * 0.8 * loose, (random() - 0.35) * 0.7 * loose];
    for (let layer = 0; layer < 3; layer++) {
      const points: Point[] = [];
      for (let i = 0; i < n.length; i += 2) points.push({ x: n[i] + dx + (random() - 0.5) * loose, y: n[i + 1] + dy + (random() - 0.5) * loose });
      ctx.globalAlpha = Math.min(1, this.washes * strength * [0.34, 0.3, 0.24][layer]);
      ctx.beginPath();
      traceClosedPath(ctx, points);
      ctx.fill();
      if (layer === 0) {
        // Pigment gathers where the puddle dried
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(0.9, 0.9 / this.pixels);
        ctx.globalAlpha = this.washes * strength * 0.5;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** A `state` above the finish leaves the study as bare pencil */
  at(x: number, y: number, scale: number, turn: number, draw: (sketch: Sketch) => void, flip = false, state = 0) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(flip ? -scale : scale, scale);
    draw(new Sketch(ctx, forkRand(this.random), this.pixels * scale, this.paper, this.lead, state > this.finish + 0.12 ? 0 : this.finish, state > this.finish + 0.12 ? 0 : this.washes));
    ctx.restore();
  }

  eye(x: number, y: number, r: number) {
    const { ctx } = this;
    ctx.fillStyle = this.lead;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(r, 0.9 / this.pixels), 0, TAU);
    ctx.fill();
    ctx.fillStyle = this.paper;
    ctx.beginPath();
    ctx.arc(x + r * 0.3, y - r * 0.35, r * 0.34, 0, TAU);
    ctx.fill();
  }
}

/** Short strokes in the direction of the feathers */
const flecks = (rows: [number, number, number, number, number][], long = 5, lean = 3) =>
  rows
    .flatMap(([x0, y0, x1, y1, count]) =>
      Array.from({ length: count }, (_, i) => {
        const t = count === 1 ? 0.5 : i / (count - 1);
        const [x, y] = [mix(x0, x1, t), mix(y0, y1, t)];
        return `M${x.toFixed(1)} ${y.toFixed(1)}L${(x - long).toFixed(1)} ${(y + lean).toFixed(1)}`;
      }),
    )
    .join('');

// ── Birds, facing right ─────────────────────────────────────────────────────

interface Paints {
  brown: string;
  red: string;
  blue: string;
  yellow: string;
  green: string;
  grey: string;
}
type Study = (s: Sketch, paints: Paints) => void;

const wren: Study = (s, { brown, yellow, green }) => {
  s.guide('E6 2 27 20 -0.3E23 -18 12 11M-44 -34L-20 14M-40 24L52 -20');
  s.wash(brown, '30 -26 16 -28 4 -20 -10 -10 -26 -2 -36 -28 -42 -26 -34 4 -20 12 0 6 14 -4 28 -12');
  s.wash(yellow, '28 -10 16 0 2 10 -14 14 -4 24 14 20 26 8 32 -4', 0.7);
  s.line('M47 -15L33 -19C29 -29 14 -31 6 -23C-4 -14 -12 -9 -22 -5L-37 -34L-46 -30L-35 4C-29 19 -8 29 10 23C26 17 34 1 34 -12L47 -15', 1.5);
  s.line('M8 -9C-6 -7 -22 0 -36 9C-20 15 -2 13 9 4');
  s.line('M34 -15.5L46 -15M4 25L0 40M14 22L16 39M0 40L-8 42M0 40L7 42M16 39L9 41M16 39L24 41', 1.2);
  s.detail(`${flecks([[2, -5, -20, 4, 6], [4, 1, -18, 9, 6]], 5, 3)}M-40 -28L-34 -30M-39 -22L-32 -24M-37 -15L-29 -18M-36 -8L-27 -11M14 -22Q24 -26 32 -21`);
  s.detail(flecks([[22, 0, 8, 14, 5], [28, 0, 16, 16, 5]], 3, 3));
  s.eye(25, -18, 2.4);
  s.wash(green, '-46 40 0 39 46 37 48 42 0 46 -44 46', 0.7);
  s.line('M-52 43C-20 38 10 46 54 38M34 41L46 30', 1.6);
};

const robin: Study = (s, { red, brown, grey }) => {
  s.guide('E1 2 25 30E2 -20 19 17M1 -44L-4 44M-26 -18L30 -16');
  s.wash(brown, '-10 -34 -20 -24 -26 -4 -28 16 -20 28 -14 10 -14 -8 -8 -22 4 -32');
  s.wash(red, '6 -30 -8 -20 -13 -4 -6 12 8 14 20 6 24 -10 20 -24', 1.15);
  s.wash(grey, '-10 16 4 18 18 12 14 26 2 32 -12 28', 0.5);
  s.line('M-2 -37C14 -38 24 -28 23 -15C32 1 29 24 11 32C0 36 -14 34 -21 26C-31 12 -28 -6 -23 -16C-21 -30 -15 -36 -2 -37Z', 1.5);
  s.line('M21 -24L34 -20L22 -17M22 -20.4L32 -20');
  s.line('M-23 -8C-34 6 -32 20 -22 28C-18 18 -16 8 -18 -2M24 -4C32 6 32 16 24 22M-18 29L-32 42L-25 45L-10 34');
  s.line('M-1 35L-3 49M8 33L10 48M-10 50L4 49M4 49L17 48', 1.2);
  s.detail(flecks([[-24, 2, -24, 20, 5], [-6, -12, -8, 8, 5], [6, -8, 6, 12, 5], [16, -8, 18, 8, 4]], 1, 5));
  s.eye(11, -23, 2.5);
  s.line('M-34 52C-10 47 20 50 38 45', 1.7);
};

const heron: Study = (s, { blue, grey, yellow }) => {
  s.guide('E-10 6 26 14 -0.45E7 -44 8 6M46 -38L-6 -46M4 -40C14 -24 0 -16 -4 0M-10 60L-10 10');
  s.wash(blue, '-2 -4 -14 -2 -30 8 -44 24 -26 22 -8 20 4 10 6 -2');
  s.wash(grey, '6 -46 0 -42 4 -32 10 -22 6 -10 12 -14 16 -28 12 -38', 0.7);
  s.wash(yellow, '16 -45 30 -43 44 -39 28 -38 16 -39', 1.1);
  s.line('M14 -47C8 -52 -2 -50 -2 -42C-1 -32 9 -26 7 -15C5 -7 -6 -5 -14 -2C-28 3 -40 14 -50 28L-26 24C-8 25 6 14 9 0C12 -12 19 -22 14 -34L15 -38', 1.4);
  s.line('M13 -47L49 -39L15 -38M14 -43L46 -39.4');
  s.line('M-14 23L-11 42L-15 62M-4 21L-2 40L3 61M-15 62L-24 63M-15 62L-7 64M3 61L-4 63M3 61L12 63', 1.2);
  s.line('M2 -50C-8 -56 -16 -54 -24 -48M0 -48C-8 -52 -14 -50 -20 -44', 1);
  s.detail('M-8 0C-24 8 -36 18 -44 27M0 6C-14 12 -26 20 -34 26M4 -22Q10 -16 9 -8M4 -30Q12 -22 12 -12');
  s.eye(9, -45, 1.8);
  s.detail('M-42 62Q-30 59 -20 62M12 64Q26 60 40 64M-30 68Q-10 64 16 68', 1);
};

const kingfisher: Study = (s, { blue, red, grey }) => {
  s.guide('E-4 -2 18 27 0.25E4 -26 18 15M52 -18L-16 -28M-6 -44L-34 38');
  s.wash(blue, '10 -38 -8 -38 -18 -22 -24 0 -32 26 -36 34 -28 32 -18 16 -8 2 -2 -12 6 -22 18 -30', 1.15);
  s.wash(red, '14 -12 4 -8 -4 8 -14 22 0 24 12 14 16 0', 1.05);
  s.wash(grey, '22 -28 36 -25 50 -20 34 -20 22 -20', 0.8);
  s.line('M52 -20L23 -27C17 -41 -5 -43 -15 -30C-23 -19 -27 0 -31 16L-40 37L-29 37L-18 25C-4 30 13 21 17 2C19 -6 18 -11 21 -16L52 -20M23 -21L49 -20', 1.5);
  s.line('M4 -13C-8 -8 -20 8 -30 24C-14 20 0 8 6 -6');
  s.line('M-2 27L-3 36M6 25L7 35M-9 37L3 36M1 36L14 35', 1.2);
  s.detail(flecks([[0, -8, -18, 14, 6], [-2, -2, -14, 16, 5]], 5, 6));
  s.detail(flecks([[-8, -36, -16, -22, 4], [2, -38, -8, -28, 4]], 3, 2));
  s.eye(12, -28, 2.8);
  s.line('M-28 40C-10 34 20 40 46 30M-20 44C0 40 20 44 40 36', 1.5);
};

const duck: Study = (s, { green, brown, yellow, blue, grey }) => {
  s.guide('E-8 4 38 15 0.06E25 -24 12 11M56 -14L6 -26M-56 12L52 14');
  s.wash(green, '32 -34 20 -34 14 -24 15 -14 24 -12 36 -14 37 -24', 1.2);
  s.wash(brown, '16 -4 24 -6 32 0 30 12 18 18 14 8', 1.05);
  s.wash(grey, '6 -2 -18 -4 -42 -12 -40 2 -26 14 0 18 12 14 8 4', 0.8);
  s.wash(yellow, '40 -23 52 -16 48 -11 39 -13', 1.2);
  s.line('M54 -14C48 -18 42 -20 39 -25C36 -38 16 -38 14 -23C14 -13 17 -9 8 -5C-10 -4 -30 -7 -50 -19C-49 2 -38 18 -14 20C10 22 32 19 34 3C35 -6 37 -9 42 -10C48 -10 53 -11 54 -14Z', 1.5);
  s.line('M10 2C-6 -4 -24 -2 -40 -6C-34 8 -12 16 6 11M14 -9Q24 -5 35 -10');
  s.detail('M4 5Q-12 2 -28 1M4 8Q-10 7 -22 6M-44 -11L-38 -4M-47 -15L-41 -9');
  s.eye(28, -26, 2.2);
  s.wash(blue, '-52 20 -20 22 20 22 54 18 48 28 10 32 -40 29', 0.6);
  s.line('M-60 20Q-48 16 -38 20M30 22Q44 18 58 22M-44 28Q-20 23 0 28Q20 32 44 27', 1);
};

const owl: Study = (s, { brown, yellow, grey }) => {
  s.guide('E0 0 25 36E0 -22 22 15M0 -46L0 44M-26 -21L26 -21');
  s.wash(brown, '-18 -34 -24 -14 -26 10 -18 28 -10 30 -14 8 -12 -10 0 -14 14 -10 16 8 12 30 20 26 26 8 24 -16 18 -34 0 -34');
  s.wash(grey, '-10 -4 0 -8 12 -4 12 18 4 32 -8 30 -12 14', 0.45);
  s.wash(yellow, '-16 -22 -9 -28 -2 -22 -8 -14', 1.2);
  s.wash(yellow, '3 -22 9 -28 17 -22 10 -14', 1.2);
  s.line('M-22 -40L-12 -34Q0 -39 12 -34L22 -40C28 -22 28 10 17 32Q0 41 -17 32C-28 10 -28 -22 -22 -40Z', 1.5);
  s.line('E-9 -21 8.4 8.6E9 -21 8.4 8.6M-2.6 -17L0 -9L2.6 -17');
  s.line('M-24 -8C-20 8 -18 20 -16 32M24 -8C20 8 18 20 16 32');
  s.line('M-10 36L-11 43M-6 37L-6 44M6 37L6 44M10 36L11 43', 1.4);
  let chest = '';
  for (let r = 0; r < 4; r++) for (let i = -1 - (r % 2) * 0.5; i <= 1.5; i++) chest += `M${i * 8 - 3} ${r * 7}Q${i * 8} ${r * 7 + 5} ${i * 8 + 3} ${r * 7}`;
  s.detail(chest);
  s.detail(flecks([[-22, -2, -20, 22, 5], [24, -2, 23, 22, 5]], 2, 5));
  s.eye(-8.4, -21, 4.4);
  s.eye(9.4, -21, 4.4);
  s.line('M-40 43C-16 39 14 46 42 40M-36 48Q0 45 36 46', 1.6);
};

const swallow: Study = (s, { blue, red, grey }) => {
  s.guide('E16 -8 26 9 -0.45M-48 -52L20 -6L-14 56M-54 22L52 -20');
  s.wash(blue, '38 -20 24 -18 14 -14 0 -28 -22 -42 -34 -44 -18 -28 -8 -6 -26 6 -44 14 -30 14 -12 6 -4 24 -8 46 6 34 12 14 12 0 26 -6', 1.1);
  s.wash(red, '43 -16 34 -20 28 -14 32 -6 40 -10', 1.2);
  s.wash(grey, '28 -4 14 2 -2 6 8 0 20 -6', 0.6);
  s.line('M47 -17C36 -26 26 -22 16 -16C4 -30 -16 -46 -44 -51C-27 -37 -17 -21 -9 -5C-22 3 -36 10 -54 14L-30 13L-50 28L-14 9C-10 25 -4 38 -13 56C9 42 15 20 15 2C27 0 38 -6 47 -17Z', 1.5);
  s.line('M16 -16C8 -10 0 -8 -9 -5M15 2Q6 2 -14 9');
  s.detail('M6 -20Q-8 -34 -26 -42M8 -14Q-4 -26 -18 -32M10 -10Q0 -16 -10 -18M10 8Q8 26 -4 44M4 8Q4 24 -5 36');
  s.eye(37, -17, 1.8);
};

const woodpecker: Study = (s, { red, grey, brown }) => {
  s.guide('E-5 4 14 30 0.2E1 -34 13 10M-16 58L12 -48M34 -60L32 60');
  s.wash(brown, '35 -58 34 -20 33 20 34 58 52 58 54 0 52 -56', 0.7);
  s.wash(red, '12 -42 0 -46 -10 -38 -11 -28 -2 -34 10 -36', 1.25);
  s.wash(grey, '-10 -22 -18 -6 -20 14 -16 36 -12 46 -4 34 -2 12 -4 -8 0 -22', 0.9);
  s.wash(red, '2 14 -4 26 -4 36 4 28 8 16', 0.9);
  s.line('M32 -35L13 -38C5 -49 -12 -45 -12 -31C-12 -20 -20 -8 -22 8C-24 22 -21 38 -15 56L-6 42L-2 58C3 42 10 28 11 12C12 0 9 -16 13 -29L32 -35Z', 1.5);
  s.line('M2 -14C-10 -6 -18 12 -16 34C-6 24 2 8 4 -6');
  s.line('M10 4L24 -2L32 -8M10 10L24 8L33 2', 1.3);
  s.detail('M-16 6L-4 2M-17 13L-5 10M-17 20L-8 18M-14 0L-2 -4M-11 -6L0 -9');
  s.eye(3, -35, 2);
  s.line('M35 -62C32 -30 36 0 33 62M53 -60C56 -20 51 20 54 60', 1.5);
  s.detail('M40 -50Q42 -30 40 -14M46 -36Q48 -10 45 10M41 4Q43 24 40 44M48 24Q49 40 47 54');
};

const hummingbird: Study = (s, { green, red, yellow }) => {
  s.guide('E2 -2 13 22 0.5E11 -20 11 10M60 -26L-6 -18M-38 -62L8 -8');
  s.wash(green, '16 -30 4 -28 -2 -16 -8 4 -20 20 -30 34 -18 32 -4 18 6 2 8 -12 18 -20', 1.15);
  s.wash(red, '20 -20 10 -14 8 -4 14 0 18 -8', 1.25);
  s.wash(green, '-4 -10 -20 -26 -32 -46 -34 -54 -18 -44 -4 -28 4 -14', 0.55);
  s.line('M62 -26L23 -23C18 -33 4 -33 -1 -22C-5 -10 -9 6 -21 20L-37 40L-20 36L-13 43C0 28 15 12 17 -4C18 -12 21 -15 25 -18L62 -26', 1.4);
  s.line('M-2 -8C-20 -20 -36 -43 -39 -62C-20 -53 0 -34 7 -12');
  s.line('M4 -14C0 -34 -4 -48 0 -64C10 -50 14 -34 12 -24', 1);
  s.detail('M0 -14Q-18 -30 -32 -52M4 -14Q-8 -34 -24 -50M7 -16Q2 -32 -12 -44M-14 22L-26 34M-10 26L-16 38');
  s.detail(flecks([[2, -8, -10, 14, 5], [8, -2, -2, 14, 4]], 3, 4));
  s.eye(13, -22, 2);
  s.wash(red, '60 -34 72 -40 80 -30 80 -18 70 -12 60 -20', 0.9);
  s.wash(yellow, '66 -26 72 -28 74 -22 68 -20', 0.9);
  s.line('M61 -28C62 -42 78 -42 80 -30C90 -28 86 -12 76 -14C70 -6 58 -12 61 -22ZM74 -13C72 8 64 24 66 48M68 18C78 8 88 10 90 16C82 24 74 24 68 18', 1.1);
};

const crow: Study = (s, { blue, grey }) => {
  s.guide('E-8 2 32 15 -0.5E17 -29 14 11M56 -20L0 -34M-66 34L24 -8');
  s.wash(blue, '24 -38 8 -38 0 -26 -14 -8 -38 12 -54 26 -34 22 -8 22 10 12 22 -4 28 -18 34 -28', 1.1);
  s.wash(grey, '10 -28 0 -14 -18 4 -36 18 -10 16 6 6 16 -12', 1);
  s.line('M55 -21C47 -31 38 -34 31 -34C24 -45 7 -45 1 -32C-5 -17 -22 -2 -50 18L-66 33L-42 27C-20 30 2 28 15 15C27 3 29 -11 34 -20L55 -21Z', 1.6);
  s.line('M4 -14C-10 -4 -28 10 -52 26C-30 26 -4 16 8 -2M34 -28L53 -22');
  s.line('M-6 27L-12 42L-6 56M6 23L16 38L12 55M-6 56L-15 57M-6 56L4 58M12 55L4 57M12 55L22 57', 1.4);
  s.detail(flecks([[0, -8, -28, 14, 7], [4, -2, -16, 14, 5]], 7, 5));
  s.detail(flecks([[14, -34, 4, -20, 4], [24, -14, 12, 6, 5]], 3, 3));
  s.eye(22, -32, 2.2);
};

const BIRDS: Study[] = [wren, kingfisher, heron, robin, swallow, owl, duck, hummingbird, crow, woodpecker];

// ── Small studies, about 60 across ──────────────────────────────────────────

const wingStudy: Study = (s, { blue, brown }) => {
  s.guide('M-34 18Q-10 -30 40 -26M-34 18L44 24');
  s.wash(blue, '-30 12 -14 -14 14 -26 38 -26 48 -4 40 18 10 26 -14 26', 0.9);
  s.wash(brown, '-28 12 -12 -10 12 -20 30 -20 8 -8 -10 6', 0.8);
  let feathers = '';
  for (let i = 0; i < 9; i++) {
    const a = -0.42 + i * 0.27;
    const [x, y] = [mix(34, -20, i / 8), mix(-24, 6, Math.pow(i / 8, 1.3))];
    const long = mix(38, 20, i / 8);
    const [u, v] = [Math.cos(a) * long, Math.sin(a) * long];
    feathers += `M${x} ${y}Q${x + u * 0.5 + v * 0.16} ${y + v * 0.5 - u * 0.16} ${x + u} ${y + v}Q${x + u * 0.5 - v * 0.14} ${y + v * 0.5 + u * 0.14} ${x} ${y}`;
  }
  s.line(feathers, 1.1);
  s.line('M-34 16C-28 -10 -4 -28 36 -28');
  s.detail('M-26 10Q-18 2 -10 8Q-8 -6 2 -2Q4 -14 14 -10Q18 -20 28 -16M-18 0Q-10 -6 -4 -4Q0 -14 10 -14');
};

const footStudy: Study = (s, { yellow, brown }) => {
  s.guide('M-6 -40L0 4M-40 14L40 10');
  s.wash(yellow, '-8 -38 2 -38 6 -8 30 0 36 10 20 10 2 4 -4 18 -26 14 -34 8 -12 0 -8 -14', 1.1);
  s.wash(brown, '-46 14 0 12 46 8 48 22 0 26 -46 26', 0.7);
  s.line('M-9 -42L-6 -10C-16 -4 -28 0 -38 8L-40 17Q-34 12 -28 11C-18 8 -10 6 -4 6C-2 14 -4 20 -8 28Q2 22 4 12C6 6 8 4 12 5C20 8 28 10 34 10Q38 14 39 20Q44 10 38 4C28 -2 14 -6 6 -11L3 -42', 1.3);
  s.detail('M-8 -34L2 -35M-8 -27L3 -28M-7 -20L4 -21M-6 -13L5 -14M-14 -2L-12 4M-22 2L-20 8M16 -5L14 3M24 -1L22 6');
  s.line('M-50 14C-30 18 20 10 50 8M-48 26C-20 28 20 24 48 22', 1.3);
};

const eggStudy: Study = (s, { blue, brown, yellow }) => {
  s.guide('E0 0 18 23 0.1M0 -32L0 32M-28 4L28 4');
  s.wash(blue, '0 -22 -12 -12 -16 4 -10 18 2 22 14 14 16 0 10 -14', 0.75);
  s.wash(brown, '-6 16 4 8 14 0 14 12 4 21', 0.5);
  s.line('M0 -24C12 -24 19 -4 18 6C16 18 8 23 0 23C-9 23 -17 17 -18 6C-19 -4 -12 -24 0 -24Z', 1.4);
  const { ctx } = s;
  ctx.fillStyle = withAlpha(s.lead, 0.7);
  ctx.beginPath();
  for (let i = 0; i < 26; i++) {
    const [a, d, r] = [s.random() * TAU, Math.sqrt(s.random()) * 0.86, 0.5 + s.random() * 1.1];
    const [x, y] = [Math.cos(a) * 16 * d, Math.sin(a) * 21 * d];
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
  s.wash(yellow, '-30 24 -10 21 14 22 32 25 20 32 -16 33', 0.6);
  s.line('M-36 24Q-20 32 0 28Q20 32 36 22M-32 30Q0 38 34 28M-28 20L-38 14M26 22L38 16', 0.9);
};

const featherStudy: Study = (s, { blue, red, grey }) => {
  s.guide('M-36 22Q0 2 44 -26');
  s.wash(blue, '42 -26 24 -24 2 -14 -14 0 -20 12 -4 8 18 -4 36 -16', 1.1);
  s.wash(red, '38 -24 28 -20 24 -12 34 -16', 0.9);
  s.wash(grey, '-20 14 -10 6 4 0 -6 12', 0.6);
  s.line('M-42 26Q-4 8 46 -29', 1.2);
  s.line('M46 -29C30 -34 6 -26 -10 -8C-14 -4 -18 4 -20 14C-10 14 0 13 8 8L6 3L16 4C32 -4 42 -14 46 -29', 1);
  s.detail('M-12 10L-10 -4M-4 6L0 -13M5 1L12 -20M14 -5L24 -25M23 -12L34 -29M-8 9L4 9M2 3L14 4M12 -3L26 -3M22 -11L36 -11M31 -18L42 -18');
};

const DETAILS: Study[] = [wingStudy, featherStudy, eggStudy, footStudy];

/** Ten-second poses: a few loops and a beak */
const POSES = [
  'E0 4 18 12 -0.3E16 -8 8 7M24 -9L33 -7L23 -4M-14 10L-32 20M-12 14L-30 24M2 16L2 26M8 14L9 25',
  'E0 0 17 7 -0.2E16 -6 6 5M22 -7L29 -7M-4 -4Q-14 -30 -34 -30Q-20 -18 6 -3M4 -5Q10 -28 30 -36Q22 -18 10 -3M-16 4L-32 8',
  'E-2 0 17 11 0.5E12 14 7 6M17 18L23 26M-14 -8L-32 -20M-12 -12L-28 -24M-4 11L-6 25M2 12L2 26',
  'E0 6 13 16E0 -13 8 8M7 -14L15 -12L7 -10M-6 20L-14 34M-3 21L-9 35M2 22L2 31M7 21L8 30',
  'E2 0 20 8 0.1E22 -4 6 5M28 -5L36 -3M-6 -4Q-18 14 -34 18Q-14 20 8 5M4 -6Q0 -24 -14 -34Q8 -28 14 -5M-18 0L-34 -6',
];

function drawNotes(s: Sketch, x: number, y: number, w: number, rows: number) {
  let text = '';
  for (let row = 0; row < rows; row++) {
    const long = w * (row === rows - 1 ? 0.35 + s.random() * 0.4 : 0.8 + s.random() * 0.2);
    let at = 0;
    while (at < long) {
      const word = 5 + s.random() * 10;
      text += `M${(x + at).toFixed(1)} ${(y + row * 6.4).toFixed(1)}`;
      for (let u = 0; u < word; u += 1.9) text += `Q${(x + at + u + 0.5).toFixed(1)} ${(y + row * 6.4 - 1 - s.random() * 3.4).toFixed(1)} ${(x + at + u + 1.9).toFixed(1)} ${(y + row * 6.4 + (s.random() - 0.5) * 0.8).toFixed(1)}`;
      at += word + 3;
    }
  }
  if (s.pixels * 6.4 < 4.4) {
    // Too small for loops: plain lines of the same length
    text = Array.from({ length: rows }, (_, row) => `M${x} ${y + row * 6.4}L${x + w * (row === rows - 1 ? 0.55 : 0.9)} ${y + row * 6.4}`).join('');
  }
  s.line(text, 0.65);
}

/** Brush tests: a row of dabs that run into one another, and drops beside them */
function drawSwatches(s: Sketch, colors: string[], x: number, y: number) {
  colors.forEach((color, i) => {
    const at = x + i * 11;
    s.wash(color, `${at} ${y} ${at + 6} ${y - 1} ${at + 12} ${y + 1} ${at + 12} ${y + 8} ${at + 11} ${y + 15} ${at + 5} ${y + 14} ${at} ${y + 15} ${at} ${y + 8}`, 1, 2.4);
  });
  s.guide(`M${x - 2} ${y + 20}L${x + colors.length * 11 + 2} ${y + 19}`);
}

type Slot = [x: number, y: number, scale: number];
interface Plan {
  hero: Slot;
  second: Slot;
  poses: Slot[];
  details: Slot[];
  notes: [x: number, y: number, w: number, rows: number][];
  swatches: [number, number];
}

/** Pages are 200 x 144 units around the origin. */
const PLANS: Plan[] = [
  { hero: [-38, 4, 1.02], second: [56, 26, 0.6], poses: [[34, -46, 0.62], [78, -42, 0.5]], details: [[34, -8, 0.4]], notes: [[-90, -58, 50, 3], [66, -14, 24, 2]], swatches: [-88, 48] },
  { hero: [36, 2, 1.04], second: [-60, -28, 0.62], poses: [[-72, 32, 0.6], [-34, 48, 0.5]], details: [[-26, 8, 0.44]], notes: [[52, -60, 38, 3], [-90, 58, 34, 2]], swatches: [40, 50] },
  { hero: [-30, -6, 0.92], second: [54, -28, 0.66], poses: [[-78, 48, 0.46]], details: [[34, 34, 0.62], [76, 40, 0.5]], notes: [[-90, -62, 36, 2], [-34, 56, 44, 2]], swatches: [54, 8] },
  { hero: [-52, 6, 0.86], second: [46, 14, 0.86], poses: [[2, -48, 0.54], [84, -46, 0.44]], details: [[0, 48, 0.42]], notes: [[28, -62, 40, 2], [-90, 58, 30, 2]], swatches: [54, 54] },
];

// scheme-mode: semantic — bg as the table, page tints of it, the strongest colour as pencil, the rest as watercolour
export const sketchbookBirdStudies: PatternGenerator = {
  name: 'sketchbook-bird-studies',
  displayName: 'Sketchbook Bird Studies',
  description:
    'Open sketchbook pages full of birds: a wren, kingfisher, heron, robin, owl, swallow and duck in pencil with light construction lines and loose watercolour, quick poses, a wing, a foot, an egg, feathers, colour tests and smudges.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const studySize = getParam(options, paramDefs, 'studySize');
    const finish = getParam(options, paramDefs, 'finish');
    const washes = getParam(options, paramDefs, 'washes');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.25))];
    for (const t of [0.3, 0.55, 0.12]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const paints: Paints = {
      brown: nearestHue(colors, 26),
      red: nearestHue(colors, 8),
      blue: nearestHue(colors, 212),
      yellow: nearestHue(colors, 46),
      green: nearestHue(colors, 150),
      grey: lerpColor(nearestHue(colors, 230), strongest, 0.4),
    };

    const table = lerpColor(bg, colors[Math.floor(whole() * colors.length)], night ? 0.22 : 0.42);
    ctx.fillStyle = table;
    ctx.fillRect(0, 0, width, height);

    // Pages shrink more slowly once they get small, so the birds stay readable.
    const size = PAGE * Math.hypot(Math.min(width, height) / granularity, 260) * 0.925;
    const px = size / 200;
    const [w, h] = [200, 144];
    const visible = pictureTest(options, { unit: size });
    const [slideX, slideY, first, order] = [whole(), whole(), Math.floor(whole() * BIRDS.length), Math.floor(whole() * 4)];

    const drawPage = (x: number, y: number, count: number, random: Rand) => {
      const [turn, tone, tint, mirror, stain, smudge] = Array.from({ length: 6 }, random);
      const own = forkRand(random);
      const plain = night ? lerpColor(bg, strongest, 0.06) : lerpColor(bg, '#ffffff', 0.45);
      const paper = tone < 0.3 ? lerpColor(plain, colors[Math.floor(tint * colors.length)], night ? 0.12 : 0.13) : plain;
      ctx.save();
      ctx.translate(x * size, y * size);
      ctx.rotate((turn - 0.5) * 0.16);
      ctx.scale(px, px);
      for (const [shift, alpha] of [[5, 0.08], [2.6, 0.12], [1, 0.14]]) {
        ctx.fillStyle = withAlpha('#000000', night ? alpha * 2.2 : alpha);
        ctx.beginPath();
        ctx.roundRect(-w / 2 + shift * 0.6, -h / 2 + shift, w, h, 3);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, 3);
      ctx.fillStyle = paper;
      ctx.fill();
      ctx.save();
      ctx.clip();
      const s = new Sketch(ctx, own, px, paper, strongest, finish, washes);
      const plan = PLANS[(((count + order) % PLANS.length) + PLANS.length) % PLANS.length];
      const flip = mirror < 0.5;
      const side = flip ? -1 : 1;

      // Drips and an old puddle
      const drop = colors[Math.floor(stain * colors.length)];
      ctx.globalCompositeOperation = paintBlend(drop, paper);
      for (let i = 0; i < 9; i++) {
        const [bx, by, br] = [(own() - 0.5) * w, (own() - 0.5) * h, i === 0 ? 15 + own() * 10 : 0.8 + own() * own() * 5];
        ctx.globalAlpha = washes * (i === 0 ? 0.16 : 0.42);
        ctx.fillStyle = colors[(i + Math.floor(stain * 9)) % colors.length];
        ctx.beginPath();
        traceClosedPath(ctx, blobPoints(own, { x: bx, y: by, rx: br, irregularity: 0.16 }));
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      // Graphite smeared by the side of a hand
      ctx.globalAlpha = 1;
      ctx.fillStyle = withAlpha(strongest, 0.035);
      for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        ctx.ellipse((smudge - 0.5) * 120 + i * 3, 30 - smudge * 70 + i, 34 - i * 5, 11 - i * 1.6, -0.3, 0, TAU);
        ctx.fill();
      }

      const birdAt = (offset: number) => BIRDS[(((count * 3 + first + offset) % BIRDS.length) + BIRDS.length) % BIRDS.length];
      const lean = () => (own() - 0.5) * 0.16;
      plan.poses.forEach(([px0, py0, scale], i) => {
        const pose = POSES[Math.floor(own() * POSES.length)];
        s.at(px0 * side, py0, scale * studySize * 1.1, lean() * 2, (inner) => {
          inner.guide(pose);
          if (i === 0) inner.wash(birdAt(3) === heron ? paints.blue : paints.brown, '-14 -2 0 -8 16 -6 16 4 4 12 -10 12', 0.5);
          inner.line(pose, 1.3);
        }, own() < 0.5);
      });
      plan.details.forEach(([px0, py0, scale], i) => {
        const detail = DETAILS[(((count + i + first) % DETAILS.length) + DETAILS.length) % DETAILS.length];
        s.at(px0 * side, py0, scale * studySize, lean(), (inner) => detail(inner, paints), flip);
      });
      const [sx, sy, sScale] = plan.second;
      s.at(sx * side, sy, sScale * studySize, lean(), (inner) => birdAt(1)(inner, paints), !flip !== (own() < 0.3), own());
      const [hx, hy, hScale] = plan.hero;
      s.at(hx * side, hy, hScale * studySize, lean() * 0.7, (inner) => birdAt(0)(inner, paints), flip, own());

      for (const [nx, ny, nw, rows] of plan.notes) drawNotes(s, flip ? -nx - nw : nx, ny, nw, rows);
      const tests = [paints.brown, paints.blue, paints.red, paints.green, paints.yellow].filter((color, i, all) => all.indexOf(color) === i);
      drawSwatches(s, tests, flip ? -plan.swatches[0] - tests.length * 11 : plan.swatches[0], plan.swatches[1]);
      ctx.restore();

      // Punched holes and wire along the top
      const gap = Math.max(10, 7 / px);
      const wire = night ? lerpColor(bg, strongest, 0.62) : lerpColor(bg, strongest, 0.72);
      const holes = Math.floor((w - 12) / gap);
      const start = (-gap * (holes - 1)) / 2;
      ctx.fillStyle = lerpColor(table, '#000000', 0.42);
      ctx.beginPath();
      for (let i = 0; i < holes; i++) ctx.roundRect(start + i * gap - 1.7, -h / 2 + 3.6, 3.4, 3.4, 0.8);
      ctx.fill();
      ctx.strokeStyle = wire;
      ctx.lineWidth = Math.max(1.3, 0.9 / px);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < holes; i++) {
        const at = start + i * gap;
        for (const shift of [-0.9, 1.1]) {
          ctx.moveTo(at + shift, -h / 2 + 5);
          ctx.bezierCurveTo(at + shift - 2.6, -h / 2 - 1, at + shift - 1.6, -h / 2 - 6, at + shift + 0.6, -h / 2 - 5);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    /** A pencil across the pages, 100 long */
    const drawPencil = (x: number, y: number, turn: number, color: string, scale: number) => {
      ctx.save();
      ctx.translate(x * size, y * size);
      ctx.rotate(turn);
      ctx.scale(px * scale, px * scale);
      ctx.fillStyle = withAlpha('#000000', night ? 0.4 : 0.2);
      ctx.fillRect(-48, 1.6, 92, 5);
      ctx.fillStyle = color;
      ctx.fillRect(-46, -3.4, 82, 6.8);
      ctx.fillStyle = withAlpha('#ffffff', 0.32);
      ctx.fillRect(-46, -3.4, 82, 2.1);
      ctx.fillStyle = withAlpha('#000000', 0.2);
      ctx.fillRect(-46, 1.4, 82, 2);
      ctx.fillStyle = lerpColor(color, strongest, 0.55);
      ctx.fillRect(-50, -3.4, 6, 6.8);
      ctx.fillStyle = lerpColor(night ? strongest : bg, color, 0.22);
      ctx.beginPath();
      ctx.moveTo(36, -3.4);
      ctx.lineTo(50, 0);
      ctx.lineTo(36, 3.4);
      ctx.fill();
      ctx.fillStyle = night ? lerpColor(bg, '#000000', 0.2) : strongest;
      ctx.beginPath();
      ctx.moveTo(46, -1);
      ctx.lineTo(51, 0);
      ctx.lineTo(46, 1);
      ctx.fill();
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const step = { x: 1.0, y: 0.745 };
    const rows = Math.ceil(height / size / step.y / 2) + 2;
    const cols = Math.ceil(width / size / step.x / 2) + 2;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = placeOf(row, col);
        const x = (col + slideX + (Math.abs(row) % 2) * 0.43 + (random() - 0.5) * 0.08) * step.x;
        const y = (row + slideY + (random() - 0.5) * 0.08) * step.y;
        if (visible(x, y, 0.68)) drawPage(x, y, col + row * 2, random);
      }
    }
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [chance, dx, dy, turn, tint] = Array.from({ length: 5 }, placeOf(row, col, 5));
        const [x, y] = [(col + dx) * step.x, (row + dy) * step.y];
        if (chance < 0.5 && visible(x, y, 0.3)) drawPencil(x, y, turn * TAU, colors[Math.floor(tint * colors.length)], 0.62);
      }
    }
    ctx.restore();
  },
};
