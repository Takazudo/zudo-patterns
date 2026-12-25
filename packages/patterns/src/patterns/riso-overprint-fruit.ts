import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { forkRand, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'motifSize', label: 'Motif Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'misprint', label: 'Misprint', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'grain', label: 'Grain', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (c: Ctx) => void;
/** Which of the three inks */
type Ink = 0 | 1 | 2;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];

// ── Plates ──────────────────────────────────────────────────────────────────

/** How a tone below full ink is printed */
const DOTS = 0;
const LINES = 1;
const WAVES = 2;
const SAND = 3;
type Screen = 0 | 1 | 2 | 3;

interface Fade {
  from: number;
  to: number;
  line: readonly [number, number, number, number];
}

/**
 * One ink's plate, painted in greys on the canvas and read back as pixels. Red holds
 * the tone, green and blue hold the screen, one bit each, which soft edges cannot confuse.
 */
class Plate {
  constructor(
    readonly ctx: Ctx,
    readonly ink: Ink,
  ) {}
  private code(tone: number, screen: Screen) {
    return `rgb(${Math.round(255 * (1 - tone))},${screen & 1 ? 255 : 0},${screen & 2 ? 255 : 0})`;
  }
  private style(tone: number | Fade, screen: Screen) {
    if (typeof tone === 'number') return this.code(tone, screen);
    const fade = this.ctx.createLinearGradient(...tone.line);
    fade.addColorStop(0, this.code(tone.from, screen));
    fade.addColorStop(1, this.code(tone.to, screen));
    return fade;
  }
  print(ink: Ink, trace: Trace, tone: number | Fade = 1, screen: Screen = DOTS) {
    if (ink !== this.ink) return;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fillStyle = this.style(tone, screen);
    this.ctx.fill();
  }
  line(ink: Ink, width: number, trace: Trace, tone: number | Fade = 1, screen: Screen = DOTS) {
    if (ink !== this.ink) return;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.lineWidth = width;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.strokeStyle = this.style(tone, screen);
    this.ctx.stroke();
  }
  /** Leaves the paper bare on every plate, or on one */
  cut(trace: Trace, ink?: Ink) {
    if (ink === undefined || ink === this.ink) this.print(this.ink, trace, 0);
  }
  scratch(width: number, trace: Trace, ink?: Ink) {
    if (ink === undefined || ink === this.ink) this.line(this.ink, width, trace, 0);
  }
  within(trace: Trace, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
  at(x: number, y: number, size: number, turn: number, draw: () => void, flip = 1) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(size * flip, size);
    draw();
    this.ctx.restore();
  }
}

// ── Shapes. A motif fills a circle of radius 1. ─────────────────────────────

const disc = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const all = (...traces: readonly Trace[]): Trace => (c) => {
  for (const trace of traces) trace(c);
};
const path = (...points: readonly Dot[]): Trace => (c) => points.forEach((point, i) => (i === 0 ? c.moveTo(...point) : c.lineTo(...point)));
const shape = (...points: readonly Dot[]): Trace => (c) => {
  path(...points)(c);
  c.closePath();
};
const arc = (x: number, y: number, r: number, from: number, to: number): Trace => (c) => {
  c.moveTo(x + Math.cos(from) * r, y + Math.sin(from) * r);
  c.arc(x, y, r, from, to);
};
const curve = (a: Dot, b: Dot, d: Dot): Trace => (c) => {
  c.moveTo(...a);
  c.quadraticCurveTo(...b, ...d);
};
/** A closed smooth line through points */
const smooth = (...points: readonly Dot[]): Trace => (c) => {
  const n = points.length;
  const mid = (i: number): Dot => [(points[i % n][0] + points[(i + 1) % n][0]) / 2, (points[i % n][1] + points[(i + 1) % n][1]) / 2];
  c.moveTo(...mid(n - 1));
  points.forEach((point, i) => c.quadraticCurveTo(...point, ...mid(i)));
  c.closePath();
};
const leafShape = (x: number, y: number, long: number, wide: number, turn: number): Trace => (c) => {
  const [dx, dy] = polar(long, turn);
  const [nx, ny] = [-Math.sin(turn) * wide, Math.cos(turn) * wide];
  c.moveTo(x, y);
  c.quadraticCurveTo(x + dx * 0.4 + nx * 1.5, y + dy * 0.4 + ny * 1.5, x + dx, y + dy);
  c.quadraticCurveTo(x + dx * 0.4 - nx * 1.5, y + dy * 0.4 - ny * 1.5, x, y);
  c.closePath();
};
const petals = (x: number, y: number, count: number, r: number, wide: number, turn = 0): Trace => (c) => {
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / count) * TAU;
    const [px, py] = polar(r * 0.55, angle);
    c.moveTo(x + px, y + py);
    c.ellipse(x + px, y + py, r * 0.47, wide, angle, 0, TAU);
  }
};

const BIG: Trace = (c) => c.rect(-3, -3, 6, 6);
const fade = (from: number, to: number, ...line: readonly [number, number, number, number]): Fade => ({ from, to, line });

/** A leaf in two inks that miss each other, with its vein left bare */
function leaf(p: Plate, ink: Ink, shade: Ink, x: number, y: number, long: number, wide: number, turn: number) {
  const outline = leafShape(x, y, long, wide, turn);
  p.cut(outline);
  p.print(ink, outline);
  const [nx, ny] = [-Math.sin(turn) * wide, Math.cos(turn) * wide];
  p.within(outline, () => p.print(shade, leafShape(x + nx * 0.7, y + ny * 0.7, long, wide * 0.9, turn), 0.55, LINES));
  const [dx, dy] = polar(long * 0.86, turn);
  p.scratch(0.035, path([x + dx * 0.14, y + dy * 0.14], [x + dx, y + dy]));
}

type Motif = (p: Plate, a: Ink, b: Ink, key: Ink, random: Rand) => void;

const pear: Trace = (c) => {
  c.moveTo(0.02, -0.62);
  c.bezierCurveTo(0.34, -0.62, 0.3, -0.2, 0.42, 0.04);
  c.bezierCurveTo(0.78, 0.5, 0.48, 0.95, 0.0, 0.93);
  c.bezierCurveTo(-0.5, 0.95, -0.78, 0.5, -0.42, 0.04);
  c.bezierCurveTo(-0.28, -0.2, -0.3, -0.62, 0.02, -0.62);
};
const apple: Trace = (c) => {
  c.moveTo(0, -0.42);
  c.bezierCurveTo(0.3, -0.72, 0.86, -0.56, 0.82, 0.08);
  c.bezierCurveTo(0.78, 0.66, 0.36, 0.98, 0, 0.82);
  c.bezierCurveTo(-0.36, 0.98, -0.78, 0.66, -0.82, 0.08);
  c.bezierCurveTo(-0.86, -0.56, -0.3, -0.72, 0, -0.42);
};
const lemon: Trace = (c) => {
  c.moveTo(-0.98, 0.0);
  c.quadraticCurveTo(-0.82, -0.08, -0.74, -0.2);
  c.bezierCurveTo(-0.4, -0.74, 0.4, -0.74, 0.74, -0.2);
  c.quadraticCurveTo(0.82, -0.08, 0.98, 0.0);
  c.quadraticCurveTo(0.82, 0.1, 0.74, 0.22);
  c.bezierCurveTo(0.4, 0.74, -0.4, 0.74, -0.74, 0.22);
  c.quadraticCurveTo(-0.82, 0.1, -0.98, 0.0);
};
const berry: Trace = (c) => {
  c.moveTo(0, -0.5);
  c.bezierCurveTo(0.5, -0.74, 0.88, -0.38, 0.72, 0.1);
  c.bezierCurveTo(0.58, 0.5, 0.26, 0.86, 0, 0.94);
  c.bezierCurveTo(-0.26, 0.86, -0.58, 0.5, -0.72, 0.1);
  c.bezierCurveTo(-0.88, -0.38, -0.5, -0.74, 0, -0.5);
};
const jug: Trace = (c) => {
  c.moveTo(-0.34, -0.82);
  c.lineTo(-0.52, -0.9);
  c.quadraticCurveTo(-0.4, -0.62, -0.3, -0.5);
  c.bezierCurveTo(-0.26, -0.24, -0.66, -0.06, -0.62, 0.38);
  c.quadraticCurveTo(-0.6, 0.76, -0.36, 0.94);
  c.lineTo(0.36, 0.94);
  c.quadraticCurveTo(0.6, 0.76, 0.62, 0.38);
  c.bezierCurveTo(0.66, -0.06, 0.26, -0.24, 0.3, -0.5);
  c.lineTo(0.36, -0.82);
  c.closePath();
};
const vase: Trace = (c) => {
  c.moveTo(-0.2, 0.0);
  c.quadraticCurveTo(-0.12, 0.14, -0.3, 0.26);
  c.bezierCurveTo(-0.62, 0.46, -0.42, 0.9, -0.24, 0.96);
  c.lineTo(0.24, 0.96);
  c.bezierCurveTo(0.42, 0.9, 0.62, 0.46, 0.3, 0.26);
  c.quadraticCurveTo(0.12, 0.14, 0.2, 0.0);
  c.closePath();
};

const MOTIFS: readonly Motif[] = [
  // Pear
  (p, a, b, key) => {
    p.cut(pear);
    p.print(a, pear);
    p.within(pear, () => p.print(b, disc(0.62, 0.42, 0.78, 0.92), fade(0.75, 0.12, 0.6, 0.4, -0.12, 0.2), DOTS));
    for (const [x, y] of [[-0.3, 0.3], [-0.12, 0.62], [-0.36, 0.56], [-0.1, 0.12], [-0.02, -0.2], [0.1, 0.4]]) p.print(key, disc(x, y, 0.026));
    p.scratch(0.07, curve([-0.46, 0.34], [-0.44, 0.1], [-0.28, -0.02]));
    p.line(key, 0.085, curve([0.02, -0.58], [0.02, -0.8], [0.14, -0.95]));
    leaf(p, b, key, 0.06, -0.7, 0.62, 0.17, -0.35);
  },
  // Apple cut in half
  (p, a, b, key) => {
    p.cut(apple);
    p.print(a, apple);
    p.at(0, 0.02, 0.86, 0, () => {
      p.cut(apple);
      p.print(b, apple, 0.22, DOTS);
    });
    const core: Trace = (c) => {
      c.moveTo(0, -0.24);
      c.bezierCurveTo(0.44, -0.3, 0.4, 0.42, 0, 0.5);
      c.bezierCurveTo(-0.4, 0.42, -0.44, -0.3, 0, -0.24);
    };
    p.line(a, 0.05, core);
    for (const side of [-1, 1]) {
      p.cut(leafShape(side * 0.12, -0.02, 0.3, 0.085, Math.PI / 2 - side * 0.12));
      p.print(key, leafShape(side * 0.12, -0.02, 0.3, 0.085, Math.PI / 2 - side * 0.12));
    }
    p.line(key, 0.09, curve([0, -0.32], [0, -0.7], [0.1, -0.92]));
    leaf(p, b, key, 0.05, -0.66, 0.56, 0.16, -0.4);
  },
  // Lemon
  (p, a, b, key) => {
    p.cut(lemon);
    p.print(a, lemon);
    p.within(lemon, () => {
      p.print(b, disc(0.12, 0.62, 0.98, 0.6), fade(0.6, 0.15, 0, 0.7, 0, 0.0), LINES);
      for (let i = 0; i < 12; i++) p.print(key, disc(-0.52 + (i % 6) * 0.21, -0.24 + Math.floor(i / 6) * 0.26 + (i % 2) * 0.09, 0.022));
    });
    p.scratch(0.075, curve([-0.56, -0.16], [-0.36, -0.44], [-0.02, -0.46]));
    leaf(p, b, key, -0.7, -0.16, 0.66, 0.17, -0.95);
  },
  // Orange slice
  (p, a, b, key) => {
    p.cut(disc(0, 0, 0.92));
    p.print(a, disc(0, 0, 0.92));
    p.cut(disc(0, 0, 0.8));
    p.print(b, disc(0, 0, 0.8), 0.25, DOTS);
    for (let i = 0; i < 9; i++) {
      const angle = (i / 9) * TAU;
      const wedge: Trace = (c) => {
        const [x, y] = polar(0.09, angle);
        c.moveTo(x, y);
        c.lineTo(...polar(0.66, angle - 0.27));
        c.quadraticCurveTo(...polar(0.79, angle), ...polar(0.66, angle + 0.27));
        c.closePath();
      };
      p.cut(wedge, b);
      p.print(a, wedge, i % 3 === 1 ? 0.55 : 1, WAVES);
      if (i % 4 === 0) p.print(key, leafShape(...polar(0.2, angle), 0.17, 0.05, angle));
    }
  },
  // Cherries
  (p, a, b, key) => {
    p.line(key, 0.065, curve([-0.42, 0.36], [-0.3, -0.4], [0.16, -0.86]));
    p.line(key, 0.065, curve([0.44, 0.5], [0.46, -0.3], [0.16, -0.86]));
    for (const [x, y, r] of [[-0.44, 0.44, 0.42], [0.46, 0.56, 0.4]]) {
      p.cut(disc(x, y, r));
      p.print(a, disc(x, y, r));
      p.within(disc(x, y, r), () => p.print(b, disc(x + 0.2, y + 0.16, r * 0.95), 0.55, DOTS));
      p.cut(disc(x - r * 0.38, y - r * 0.4, r * 0.24, r * 0.15, -0.7));
    }
    leaf(p, b, key, 0.18, -0.84, 0.74, 0.2, 0.42);
    leaf(p, b, key, 0.14, -0.84, 0.6, 0.17, 2.6);
  },
  // Strawberry
  (p, a, b, key) => {
    p.cut(berry);
    p.print(a, berry);
    p.within(berry, () => {
      p.print(b, disc(0.55, 0.42, 0.68, 0.98, 0.4), fade(0.7, 0.2, 0.7, 0.4, 0, 0.1), DOTS);
      for (let j = 0; j < 5; j++) {
        for (let i = -3; i <= 3; i++) {
          const [x, y] = [(i + (j % 2) * 0.5) * 0.25, -0.22 + j * 0.23];
          p.cut(leafShape(x, y - 0.05, 0.12, 0.034, Math.PI / 2));
        }
      }
    });
    const crown = petals(0, -0.54, 7, 0.5, 0.1, 0.25);
    p.cut(crown);
    p.print(b, crown);
    p.print(key, petals(0, -0.54, 7, 0.32, 0.045, 0.7));
    p.line(key, 0.09, curve([0, -0.54], [0.0, -0.8], [0.12, -0.96]));
  },
  // Bananas
  (p, a, b, key) => {
    const one = (dy: number): Trace => (c) => {
      c.moveTo(-0.8, -0.44 + dy);
      c.bezierCurveTo(-0.6, 0.5 + dy, 0.3, 0.66 + dy * 0.6, 0.86, 0.0 + dy * 0.5);
      c.bezierCurveTo(0.44, 0.24 + dy * 0.2, -0.24, 0.2 + dy * 0.3, -0.62, -0.56 + dy * 0.4);
      c.closePath();
    };
    for (const dy of [0.42, 0]) {
      p.cut(one(dy));
      p.print(a, one(dy));
      p.within(one(dy), () => p.print(b, (c) => {
        c.moveTo(-0.9, -0.1 + dy);
        c.bezierCurveTo(-0.5, 0.42 + dy, 0.2, 0.42 + dy, 1, -0.1 + dy);
        c.lineTo(1, 1.2);
        c.lineTo(-1, 1.2);
        c.closePath();
      }, 0.45, LINES));
      p.line(key, 0.035, curve([-0.68, -0.36 + dy], [-0.3, 0.36 + dy * 0.8], [0.66, 0.08 + dy * 0.5]));
      p.print(key, disc(0.86, 0.0 + dy * 0.5, 0.075));
    }
    p.print(key, shape([-0.86, -0.4], [-0.74, -0.84], [-0.56, -0.8], [-0.58, -0.4]));
  },
  // Grapes: two inks share the berries, some wear both
  (p, a, b, key) => {
    p.line(key, 0.09, curve([0, -0.5], [0.0, -0.8], [0.22, -0.95]));
    [5, 4, 3, 2, 1].forEach((count, row) => {
      for (let i = 0; i < count; i++) {
        const [x, y] = [(i - (count - 1) / 2) * 0.32, -0.38 + row * 0.27];
        p.cut(disc(x, y, 0.185));
        const kind = (i * 2 + row * 3) % 5;
        if (kind !== 1) p.print(a, disc(x, y, 0.17));
        if (kind === 1 || kind === 3) p.print(b, disc(x, y, 0.17));
        if (kind === 0) p.print(b, disc(x + 0.03, y + 0.04, 0.14), 0.5, DOTS);
        p.cut(disc(x - 0.06, y - 0.07, 0.045, 0.03, -0.7));
      }
    });
    leaf(p, b, key, 0.02, -0.62, 0.74, 0.24, -2.72);
  },
  // Watermelon
  (p, a, b, key) => {
    const half = (r: number): Trace => (c) => {
      c.moveTo(-r, -0.42);
      c.arc(0, -0.42, r, Math.PI, 0, true);
      c.closePath();
    };
    p.cut(half(0.98));
    p.print(b, half(0.98));
    p.within(half(0.98), () => {
      for (let i = 1; i < 12; i++) p.line(key, 0.055, path([Math.cos((i / 12) * Math.PI) * 0.84, -0.42 + Math.sin((i / 12) * Math.PI) * 0.84], [Math.cos((i / 12) * Math.PI) * 1.02, -0.42 + Math.sin((i / 12) * Math.PI) * 1.02]));
    });
    p.cut(half(0.84));
    p.print(a, half(0.77));
    p.within(half(0.77), () => p.print(b, disc(0, 0.62, 0.95, 0.5), fade(0.35, 0.08, 0, 0.4, 0, 0.0), SAND));
    for (let i = 0; i < 11; i++) {
      const ring = i < 7 ? 0.55 : 0.28;
      const angle = i < 7 ? ((i + 0.5) / 7) * Math.PI : ((i - 6.5) / 4) * Math.PI;
      const [x, y] = polar(ring, angle);
      p.cut(leafShape(x * 0.85, -0.42 + y * 0.9, 0.15, 0.042, angle));
      p.print(key, leafShape(x * 0.85, -0.42 + y * 0.9, 0.15, 0.042, angle));
    }
  },
  // Pineapple
  (p, a, b, key) => {
    for (const [i, angle] of [-0.9, 0.9, -0.55, 0.55, -0.2, 0.2].entries()) {
      const blade = leafShape(0, -0.12, 0.88 - Math.abs(angle) * 0.24, 0.1, -Math.PI / 2 + angle);
      p.cut(blade);
      p.print(i % 4 < 2 ? b : key, blade);
    }
    const body = disc(0, 0.38, 0.46, 0.58);
    p.cut(body);
    p.print(a, body);
    p.within(body, () => {
      for (let i = -6; i <= 6; i++) {
        for (const side of [-1, 1]) p.line(b, 0.045, path([i * 0.2 - 0.7 * side, -0.32], [i * 0.2 + 0.7 * side, 1.08]));
      }
      for (let j = 0; j < 6; j++) for (let i = -3; i <= 3; i++) p.print(key, disc((i + (j % 2) * 0.5) * 0.2, -0.04 + j * 0.166, 0.032));
      p.print(b, disc(0.42, 0.5, 0.42, 0.7), 0.4, DOTS);
    });
  },
  // Figs, one of them open
  (p, a, b, key) => {
    const fig: Trace = (c) => {
      c.moveTo(0, -0.62);
      c.bezierCurveTo(0.12, -0.3, 0.5, -0.12, 0.5, 0.22);
      c.bezierCurveTo(0.48, 0.62, -0.48, 0.62, -0.5, 0.22);
      c.bezierCurveTo(-0.5, -0.12, -0.12, -0.3, 0, -0.62);
    };
    p.at(-0.34, -0.12, 1, -0.3, () => {
      p.cut(fig);
      p.print(key, fig);
      p.within(fig, () => {
        for (let i = -2; i <= 2; i++) p.scratch(0.028, curve([0, -0.6], [i * 0.3, 0.1], [i * 0.12, 0.6]), key);
        p.print(a, BIG, 0.6, DOTS);
      });
    });
    p.at(0.34, 0.28, 1.06, 0.26, () => {
      p.cut(fig);
      p.print(key, fig);
      p.at(0, 0.05, 0.85, 0, () => {
        p.cut(fig);
        p.print(b, fig, 0.2, SAND);
      });
      const heart = disc(0, 0.2, 0.31, 0.27);
      p.cut(heart);
      p.print(a, heart);
      for (let i = 0; i < 22; i++) {
        const [x, y] = polar(0.05 + ((i * 7) % 22) * 0.0105, i * 2.4);
        p.cut(disc(x, 0.2 + y * 0.88, 0.021));
      }
    });
  },
  // Jug
  (p, a, b, key) => {
    p.line(key, 0.13, (c) => {
      c.moveTo(0.34, -0.66);
      c.bezierCurveTo(0.98, -0.8, 0.98, 0.06, 0.6, 0.24);
    });
    p.cut(jug);
    p.print(a, jug);
    p.within(jug, () => {
      p.print(b, (c) => c.rect(-1, 0.06, 2, 0.4));
      for (let i = -3; i <= 3; i++) p.cut(leafShape(i * 0.22, 0.42, 0.32, 0.085, -Math.PI / 2));
      for (const y of [-0.42, 0.6]) p.line(key, 0.05, curve([-0.9, y], [0, y + 0.08], [0.9, y]));
      p.print(b, (c) => c.rect(0.26, -1, 0.6, 2.2), 0.45, LINES);
    });
    p.print(key, disc(-0.02, -0.82, 0.36, 0.06));
    p.scratch(0.07, curve([-0.46, 0.74], [-0.56, 0.6], [-0.52, 0.52]));
  },
  // Vase with flowers
  (p, a, b, key, random) => {
    const heads: readonly (readonly [number, number, number])[] = [[-0.52, -0.42, 0.3], [0.5, -0.5, 0.29], [0, -0.66, 0.33]];
    for (const [x, y] of heads) p.line(key, 0.055, curve([x * 0.12, 0.1], [x * 0.4, -0.1], [x, y]));
    leaf(p, b, key, -0.06, -0.02, 0.5, 0.12, -2.75);
    leaf(p, b, key, 0.08, 0.0, 0.52, 0.12, -0.4);
    heads.forEach(([x, y, r], i) => {
      const flower = petals(x, y, 6 + i, r, r * 0.3, random() * TAU);
      p.cut(flower);
      p.print(i === 2 ? b : a, flower);
      if (i === 2) p.print(a, petals(x + 0.02, y + 0.02, 8, r * 0.75, r * 0.16, 0.3));
      p.cut(disc(x, y, r * 0.27));
      p.print(key, disc(x, y, r * 0.22));
    });
    p.cut(vase);
    p.print(b, vase);
    p.within(vase, () => {
      p.print(a, disc(0.44, 0.6, 0.5, 0.6), 0.6, DOTS);
      for (let i = 0; i < 4; i++) p.scratch(0.05, curve([-0.6, 0.38 + i * 0.15], [0, 0.48 + i * 0.15], [0.6, 0.38 + i * 0.15]));
    });
  },
  // Bottle and glass
  (p, a, b, key) => {
    const bottle: Trace = (c) => {
      c.moveTo(-0.44, -0.94);
      c.lineTo(-0.2, -0.94);
      c.lineTo(-0.2, -0.42);
      c.bezierCurveTo(-0.2, -0.22, 0.02, -0.2, 0.02, 0.08);
      c.lineTo(0.02, 0.94);
      c.lineTo(-0.66, 0.94);
      c.lineTo(-0.66, 0.08);
      c.bezierCurveTo(-0.66, -0.2, -0.44, -0.22, -0.44, -0.42);
      c.closePath();
    };
    p.cut(bottle);
    p.print(b, bottle);
    p.within(bottle, () => p.print(key, (c) => c.rect(-0.2, -1, 0.4, 2), 0.5, LINES));
    p.print(key, (c) => c.rect(-0.47, -1, 0.3, 0.16));
    p.cut((c) => c.rect(-0.6, 0.24, 0.56, 0.42));
    p.print(a, disc(-0.32, 0.45, 0.15));
    p.print(b, disc(-0.25, 0.48, 0.12), 0.6, DOTS);
    p.scratch(0.05, path([-0.57, 0.02], [-0.57, 0.18]));
    const glass = shape([0.08, 0.06], [0.82, 0.06], [0.72, 0.94], [0.18, 0.94]);
    p.cut(glass);
    p.print(b, glass, 0.2, DOTS);
    p.print(a, shape([0.12, 0.3], [0.78, 0.36], [0.7, 0.9], [0.2, 0.9]));
    p.print(b, disc(0.42, 0.52, 0.2), 0.65, DOTS);
    p.line(key, 0.045, path([0.08, 0.06], [0.18, 0.94], [0.72, 0.94], [0.82, 0.06]));
    p.line(key, 0.05, path([0.56, 0.7], [0.92, -0.5]));
    p.print(a, disc(0.8, 0.06, 0.19));
    p.scratch(0.035, arc(0.8, 0.06, 0.125, 0, TAU));
  },
  // Bowl of fruit
  (p, a, b, key) => {
    p.cut(all(disc(-0.42, -0.16, 0.36), disc(0.3, -0.24, 0.42), disc(-0.06, -0.5, 0.34)));
    p.print(b, disc(-0.06, -0.5, 0.34));
    p.print(a, disc(0.3, -0.24, 0.42));
    p.print(a, disc(-0.42, -0.16, 0.36), 0.55, DOTS);
    p.print(b, disc(-0.36, -0.1, 0.3), 0.5, LINES);
    p.line(key, 0.06, curve([0.32, -0.6], [0.3, -0.76], [0.42, -0.88]));
    p.line(key, 0.05, curve([-0.06, -0.8], [-0.1, -0.9], [-0.02, -0.98]));
    leaf(p, b, key, 0.34, -0.66, 0.5, 0.14, 0.05);
    const bowl: Trace = (c) => {
      c.moveTo(-0.96, 0.0);
      c.lineTo(0.96, 0.0);
      c.bezierCurveTo(0.9, 0.56, 0.5, 0.78, 0.3, 0.8);
      c.lineTo(0.36, 0.94);
      c.lineTo(-0.36, 0.94);
      c.lineTo(-0.3, 0.8);
      c.bezierCurveTo(-0.5, 0.78, -0.9, 0.56, -0.96, 0.0);
    };
    p.cut(bowl);
    p.print(key, bowl);
    p.within(bowl, () => {
      for (let i = -4; i <= 4; i++) p.cut(shape([i * 0.24 - 0.12, 0.14], [i * 0.24, 0.38], [i * 0.24 + 0.12, 0.14]), key);
      p.print(a, (c) => c.rect(-1, 0.14, 2, 0.25));
      p.line(key, 0.03, path([-1, 0.52], [1, 0.52]), 0);
    });
  },
  // Tulips
  (p, a, b, key) => {
    for (const [x, y, lean] of [[-0.42, -0.36, -0.24], [0.42, -0.26, 0.26], [0, -0.56, 0]]) {
      p.line(key, 0.065, curve([x * 0.2, 0.94], [x * 0.3, 0.3], [x, y]));
      p.at(x, y, 1, lean, () => {
        const cup: Trace = (c) => {
          c.moveTo(-0.25, -0.34);
          c.lineTo(-0.1, -0.16);
          c.lineTo(0, -0.42);
          c.lineTo(0.1, -0.16);
          c.lineTo(0.25, -0.34);
          c.bezierCurveTo(0.34, 0.12, 0.16, 0.24, 0, 0.24);
          c.bezierCurveTo(-0.16, 0.24, -0.34, 0.12, -0.25, -0.34);
        };
        p.cut(cup);
        p.print(a, cup);
        p.print(key, leafShape(0, 0.22, 0.52, 0.1, -Math.PI / 2), 0.6, LINES);
      });
    }
    leaf(p, key, b, -0.04, 0.94, 0.98, 0.14, -2.2);
    leaf(p, key, b, 0.06, 0.94, 0.94, 0.14, -0.9);
  },
  // Poppy
  (p, a, b, key) => {
    p.line(key, 0.065, curve([0.0, 0.0], [0.12, 0.5], [-0.04, 0.98]));
    const bloom = smooth([-0.86, -0.3], [-0.6, -0.86], [0, -0.8], [0.62, -0.9], [0.88, -0.28], [0.62, 0.22], [0.1, 0.24], [-0.5, 0.3]);
    p.cut(bloom);
    p.print(a, bloom);
    p.within(bloom, () => {
      p.print(b, disc(0.52, -0.02, 0.56, 0.5), 0.5, WAVES);
      for (const angle of [-2.5, -1.57, -0.6, 0.4, 2.7]) p.scratch(0.03, curve(polar(0.36, angle).map((v, i) => v - (i ? 0.3 : 0)) as [number, number], polar(0.6, angle + 0.12).map((v, i) => v - (i ? 0.3 : 0)) as [number, number], polar(0.8, angle).map((v, i) => v - (i ? 0.3 : 0)) as [number, number]));
    });
    p.cut(disc(0, -0.3, 0.27));
    p.print(key, petals(0, -0.3, 9, 0.27, 0.035));
    p.print(b, disc(0, -0.3, 0.12));
    p.print(key, disc(0, -0.3, 0.06));
    leaf(p, b, key, 0.03, 0.72, 0.6, 0.14, -0.4);
    leaf(p, b, key, 0.0, 0.86, 0.56, 0.13, -2.8);
  },
  // Daisy
  (p, a, b, key) => {
    const outer = petals(0, 0, 12, 0.96, 0.15);
    p.cut(outer);
    p.print(a, outer);
    p.print(b, petals(0.02, 0.02, 12, 0.66, 0.075, 0.262), 0.6, LINES);
    p.cut(disc(0, 0, 0.32));
    p.print(b, disc(0, 0, 0.28));
    for (let i = 0; i < 14; i++) {
      const [x, y] = polar(0.055 * Math.sqrt(i + 0.4), i * 2.4);
      p.print(key, disc(x, y, 0.024));
    }
  },
  // Pomegranate
  (p, a, b, key) => {
    const round = disc(0, 0.12, 0.78);
    p.cut(shape([-0.22, -0.56], [-0.32, -0.96], [-0.12, -0.78], [0, -0.98], [0.12, -0.78], [0.32, -0.96], [0.22, -0.56]));
    p.print(a, shape([-0.22, -0.56], [-0.32, -0.96], [-0.12, -0.78], [0, -0.98], [0.12, -0.78], [0.32, -0.96], [0.22, -0.56]));
    p.cut(round);
    p.print(a, round);
    p.within(round, () => p.print(b, disc(0.6, 0.4, 0.62, 0.82), fade(0.6, 0.2, 0.7, 0.4, 0, 0.2), DOTS));
    const open = smooth([-0.46, -0.22], [0.0, -0.4], [0.34, -0.12], [0.36, 0.36], [0.02, 0.64], [-0.42, 0.42]);
    p.cut(open);
    p.print(b, open, 0.22, SAND);
    p.within(open, () => {
      for (let j = 0; j < 5; j++) {
        for (let i = 0; i < 5; i++) {
          const [x, y] = [-0.44 + (i + (j % 2) * 0.5) * 0.19, -0.2 + j * 0.18];
          p.cut(disc(x, y, 0.088, 0.075));
          p.print((i + j) % 4 === 0 ? key : a, disc(x, y, 0.076, 0.064));
        }
      }
    });
  },
  // Lemon half
  (p, a, b, key) => {
    p.cut(lemon);
    p.print(a, lemon);
    p.at(0, 0, 0.84, 0, () => p.cut(disc(0, 0, 0.8, 0.58)));
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * TAU + 0.2;
      const [x, y] = polar(0.08, angle);
      p.ctx.save();
      p.ctx.scale(1, 0.74);
      p.print(i % 2 ? a : b, leafShape(x, y, 0.56, 0.19, angle), i % 2 ? 0.7 : 0.4, i % 2 ? WAVES : DOTS);
      p.ctx.restore();
    }
    p.print(key, all(leafShape(0.12, 0.04, 0.15, 0.04, 0.3), leafShape(-0.12, -0.03, 0.15, 0.04, 3.4), leafShape(0.02, 0.12, 0.13, 0.036, 1.8)));
  },
  // Avocado
  (p, a, b, key) => {
    p.cut(pear);
    p.print(key, pear);
    p.at(0, 0.03, 0.88, 0, () => {
      p.cut(pear);
      p.print(b, pear);
    });
    p.at(0, 0.09, 0.72, 0, () => {
      p.cut(pear);
      p.print(b, pear, 0.3, DOTS);
    });
    p.cut(disc(0.0, 0.5, 0.3));
    p.print(a, disc(0.0, 0.5, 0.29));
    p.print(key, disc(0.08, 0.56, 0.21), 0.5, LINES);
    p.cut(disc(-0.1, 0.4, 0.07, 0.045, -0.7));
  },
  // Branch
  (p, a, b, key, random) => {
    p.line(key, 0.06, curve([-0.72, 0.8], [0.1, 0.4], [0.62, -0.82]));
    for (let i = 0; i < 7; i++) {
      const t = 0.12 + i * 0.13;
      const [x, y] = [mix(mix(-0.72, 0.1, t), mix(0.1, 0.62, t), t), mix(mix(0.8, 0.4, t), mix(0.4, -0.82, t), t)];
      const side = i % 2 ? 1 : -1;
      leaf(p, i % 3 === 2 ? a : b, key, x, y, 0.54 - t * 0.16, 0.14, -0.75 - t * 0.5 + side * (0.85 + random() * 0.2));
      if (i % 2 === 0) {
        const [bx, by] = [x - side * 0.18, y - side * 0.05];
        p.cut(disc(bx, by, 0.105));
        p.print(a, disc(bx, by, 0.095));
      }
    }
  },
];

/** Small things between the motifs */
const CRUMBS: readonly Motif[] = [
  (p, a, b) => {
    p.print(a, disc(-0.12, 0, 0.7));
    p.print(b, disc(0.22, 0.12, 0.62), 0.6, LINES);
  },
  (p, a, _b, key) => {
    // The printer's register mark
    p.line(key, 0.12, arc(0, 0, 0.5, 0, TAU));
    p.line(a, 0.12, all(path([-0.9, 0], [0.9, 0]), path([0, -0.9], [0, 0.9])));
  },
  (p, a, b, key) => leaf(p, a, key, -0.9, 0.3, 1.8, 0.42, -0.32 + b * 0.1),
  (p, a, _b, key) => {
    p.cut(petals(0, 0, 6, 0.95, 0.26));
    p.print(a, petals(0, 0, 6, 0.95, 0.26));
    p.print(key, disc(0, 0, 0.22));
  },
  (p, _a, b) => {
    for (const [x, y] of [[-0.5, -0.4], [0.35, -0.55], [0.0, 0.1], [-0.55, 0.5], [0.6, 0.4]]) p.print(b, leafShape(x - 0.1, y - 0.2, 0.44, 0.12, 1.1));
  },
  (p, a, b) => {
    p.print(b, arc(0, 0.1, 0.85, Math.PI, TAU), 1);
    p.scratch(0.07, all(arc(0, 0.1, 0.62, Math.PI, TAU), path([0, 0.1], [0, -0.5]), path([0, 0.1], [0.42, -0.3]), path([0, 0.1], [-0.42, -0.3])));
    p.line(a, 0.1, path([-0.85, 0.3], [0.85, 0.3]));
  },
  (p, a) => p.line(a, 0.2, (c) => {
    c.moveTo(-0.9, 0);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.675 + i * 0.45, i % 2 ? 0.55 : -0.55, -0.45 + i * 0.45, 0);
  }),
];

/** The rough line of torn paper about a box or a round, twice: the paper and the print on it */
function tornSheet(random: Rand, w: number, h: number, round: boolean): readonly [Trace, Trace] {
  const count = 88;
  const rough = Array.from({ length: count }, () => random());
  const slow = Array.from({ length: 6 }, () => random() * TAU);
  const ring = (inset: number, jag: number): Dot[] => rough.map((roll, i) => {
    const angle = (i / count) * TAU;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const edge = round ? 1 : 1 / Math.max(Math.abs(cos), Math.abs(sin));
    const r = edge * (1 + 0.025 * Math.sin(angle * 3 + slow[0]) + 0.018 * Math.sin(angle * 7 + slow[1])) - inset - jag * roll;
    return [cos * r * w, sin * r * h];
  });
  return [smooth(...ring(0, 0.03)), shape(...ring(0.055, 0.075))];
}

// ── Printing ────────────────────────────────────────────────────────────────

const NOISE = 256;
/** Rolls from 0 to 1 that tile, for the grain of ink and paper */
function noiseTile(random: Rand): Float32Array {
  const tile = new Float32Array(NOISE * NOISE);
  for (let i = 0; i < tile.length; i++) tile[i] = random();
  return tile;
}

interface Inks {
  paper: readonly number[];
  inks: readonly (readonly number[])[];
  night: boolean;
  /** The darkest ink on light paper, the lightest one on dark paper */
  key: Ink;
}

function inksOf(bg: string, fgColors: readonly string[], roll: number): Inks {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const clear = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
  const pool = [...new Set(clear.length > 0 ? clear : fgColors)];
  const byContrast = [...pool].sort((x, y) => contrastRatio(y, bg) - contrastRatio(x, bg));
  // Near-black and near-grey inks give no third colour, so the key is the strongest coloured one.
  const vivid = byContrast.filter((color) => rgbToHsl(...hexToRgb(color)).s > 25);
  const list = vivid.length >= 3 ? vivid : byContrast;
  const key = list[0];
  const hue = (color: string) => rgbToHsl(...hexToRgb(color)).h;
  const apart = (x: string, y: string) => {
    const by = Math.abs(hue(x) - hue(y)) % 360;
    return Math.min(by, 360 - by);
  };
  const rest = list.slice(1);
  const pairOf = (): string[] => {
    const pairs = rest.flatMap((x, i) => rest.slice(i + 1).map((y) => [x, y]));
    // Two heavy inks only make black; far hues of middle strength make a third colour.
    const heavy = (color: string) => 14 * Math.max(0, contrastRatio(color, bg) - (night ? 9 : 3.2));
    const score = ([x, y]: string[]) => Math.min(apart(x, y), 100) + 0.5 * Math.min(apart(x, key), 50) + 0.5 * Math.min(apart(y, key), 50) - heavy(x) - heavy(y);
    const best = Math.max(...pairs.map(score));
    const good = pairs.filter((pair) => score(pair) > best - 45);
    return good[Math.floor(roll * good.length)];
  };
  const colors =
    rest.length >= 2
      ? [key, ...pairOf()]
      : rest.length === 1
        ? [key, rest[0], lerpColor(rest[0], bg, 0.45)]
        : [key, lerpColor(key, bg, 0.38), lerpColor(key, bg, 0.64)];
  return { paper: hexToRgb(bg), inks: colors.map((color) => hexToRgb(color)), night, key: 0 };
}

// scheme-mode: semantic — bg is the paper, three clearly different foregrounds are the inks, their overprints make the other colours
export const risoOverprintFruit: PatternGenerator = {
  name: 'riso-overprint-fruit',
  displayName: 'Riso Overprint Fruit',
  description:
    'Fruit, jugs and flowers printed in three see-through inks that do not quite meet. Overlaps make new colours, white gaps open at the edges, with dots, lines, grain and torn paper. Risograph, screen print, still life, kitchen.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const motifSize = getParam(options, paramDefs, 'motifSize');
    const misprint = getParam(options, paramDefs, 'misprint');
    const grain = getParam(options, paramDefs, 'grain');
    // The big motifs stay at least 11 pixels in radius, or a small picture would end up empty.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), (Math.min(width, height) * 0.225 * motifSize) / 11);
    const whole = forkRand(rand);
    const { paper, inks, night, key } = inksOf(bg, fgColors, whole());
    const unit = Math.min(width, height) / granularity;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      tiers: [
        { radius: 0.225 * motifSize, jitter: 0.1 },
        { radius: 0.135 * motifSize, jitter: 0.12 },
        { radius: 0.036 * motifSize, jitter: 0.25, fill: 0.7 },
      ].filter((tier) => tier.radius * unit > 7),
    });
    const ring = MOTIFS.map((_, i) => i);
    for (let i = ring.length - 1; i > 0; i--) {
      const j = Math.floor(whole() * (i + 1));
      [ring[i], ring[j]] = [ring[j], ring[i]];
    }
    const cell = 0.28;
    const things = items.map(({ x, y, r, tier, rand: random }) => {
      const [col, row] = [Math.round((x - width / 2) / unit / cell), Math.round((y - height / 2) / unit / cell)];
      const small = tier === 2;
      const step = (((col + row * 5) % ring.length) + ring.length) % ring.length;
      const [first, sheet, sheetInk, turn, flip, seed] = [random(), random(), random(), random(), random(), Math.floor(random() * 4294967296)];
      return { x, y, r, small, motif: small ? CRUMBS[Math.floor(first * CRUMBS.length)] : MOTIFS[ring[step]], first, sheet, sheetInk, turn: (turn - 0.5) * (small ? 5 : 0.5), flip: flip < 0.5 ? -1 : 1, seed };
    });
    const replay = (seed: number): Rand => {
      let state = seed >>> 0;
      return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return ((state ^ (state >>> 15)) >>> 0) / 4294967296;
      };
    };

    /** The other two inks, in an order of the motif's own */
    const partners = (first: number): readonly [Ink, Ink, Ink] => {
      const [x, y] = ([0, 1, 2] as Ink[]).filter((ink) => ink !== key);
      if (first < 0.42) return [x, y, key];
      if (first < 0.84) return [y, x, key];
      return first < 0.92 ? [key, x, y] : [key, y, x];
    };

    // ── Draw each plate and read it back
    const plates = ([0, 1, 2] as Ink[]).map((ink) => {
      const plate = new Plate(ctx, ink);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      // Sheets reach under their neighbours. Some come last and print over their motif.
      const printSheets = (over: boolean) => {
        for (const { x, y, r, small, sheet, sheetInk, first, seed } of things) {
          const random = replay(seed);
          const size = r * (1.02 + 0.2 * random());
          if (small || random() < 0.45 !== over) continue;
          const [a, b] = partners(first);
          const under = over || sheetInk < 0.6 ? b : a;
          // A solid sheet in the motif's own ink would swallow it.
          const solid = under === a ? 0.4 : 1;
          plate.at(x, y, size, (random() - 0.5) * 0.5, () => {
            if (sheet < 0.4) {
              const round = random() < 0.3;
              const [glued, printed] = tornSheet(random, round ? 1 : 0.86, round ? 1 : 0.86, round);
              if (!over) plate.cut(glued);
              const kind = random();
              plate.print(under, printed, kind < 0.5 ? solid : 0.5, kind < 0.75 ? DOTS : LINES);
            } else if (sheet < 0.76) {
              plate.print(under, disc((random() - 0.5) * 0.4, (random() - 0.5) * 0.4, 0.92), sheet < 0.55 ? solid : fade(0.85 * solid, 0.15, 0, -0.9, 0, 0.9), random() < 0.5 ? DOTS : SAND);
            } else if (sheet < 0.92) {
              for (let i = -4; i <= 4; i++) plate.print(under, (c) => c.rect(-0.95, i * 0.21 - 0.055, 1.9, 0.11));
            }
          });
        }
      };
      printSheets(false);
      for (const { x, y, r, motif, first, turn, flip, seed } of things) {
        const [a, b, dark] = partners(first);
        plate.at(x, y, r * 0.97, turn, () => motif(plate, a, b, dark, replay(seed + 1)), flip);
      }
      ctx.globalCompositeOperation = 'darken';
      printSheets(true);
      ctx.globalCompositeOperation = 'source-over';
      return ctx.getImageData(0, 0, width, height);
    });

    // ── Lay the inks over each other
    const slipTurn = whole() * TAU;
    const slip = plates.map((_, i) => {
      const [dx, dy] = polar(misprint * 0.021 * unit * (i === key ? 0.35 : 1), slipTurn + (i / 3) * TAU);
      return [Math.round(dx), Math.round(dy)] as const;
    });
    const tile = noiseTile(forkRand(whole));
    const period = Math.max(4.4, unit * 0.0135 * (0.85 + 0.3 * grain));
    const screens = [0.26, 1.31, 0.78].map((angle, i) => [(Math.cos(angle + i * 0.02) * TAU) / period, (Math.sin(angle + i * 0.02) * TAU) / period]);
    const [originX, originY] = [Math.floor(width / 2), Math.floor(height / 2)];
    const out = ctx.createImageData(width, height);
    const { data } = out;
    const sharp = period / 2.6;
    // The colour of a pixel starts from bare paper and loses light with each ink, or gains it on dark paper.
    const passes = inks.map((ink) => ink.map((value, c) => (night ? 1 - (value - paper[c]) / Math.max(1, 255 - paper[c]) : value / 255)));
    const speckle = 0.13 * grain * grain;
    const mottle = 0.05 + 0.3 * grain;
    for (let py = 0; py < height; py++) {
      const v = py - originY;
      for (let px = 0; px < width; px++) {
        const u = px - originX;
        let [red, green, blue] = [1, 1, 1];
        for (let i = 0; i < 3; i++) {
          const sx = px - slip[i][0];
          const sy = py - slip[i][1];
          const at = (Math.max(0, Math.min(height - 1, sy)) * width + Math.max(0, Math.min(width - 1, sx))) * 4;
          const plate = plates[i].data;
          const tone = 1 - plate[at] / 255;
          if (tone <= 0.02) continue;
          const roll = tile[((v + i * 71) & 255) * NOISE + ((u + i * 113) & 255)];
          let cover = 1;
          if (tone < 0.97) {
            const [kx, ky] = screens[i];
            const kind = (plate[at + 1] > 127 ? 1 : 0) + (plate[at + 2] > 127 ? 2 : 0);
            let level: number;
            if (kind === DOTS) level = 0.5 + 0.25 * (Math.cos(u * kx + v * ky) + Math.cos(v * kx - u * ky));
            else if (kind === LINES) level = 0.5 + 0.5 * Math.cos(u * kx + v * ky);
            else if (kind === WAVES) level = 0.5 + 0.5 * Math.cos(v * (TAU / period) + 1.7 * Math.sin((u * TAU) / (period * 4.2)));
            else level = 0.5 * (roll + tile[((v >> 1) & 255) * NOISE + ((u >> 1) & 255)]);
            cover = Math.max(0, Math.min(1, (tone - level) * (kind === SAND ? 6 : sharp) + 0.5));
            if (cover === 0) continue;
          }
          // Ink skips a few fibres and lies thinner in clouds.
          const cloud = tile[((v >> 2) & 255) * NOISE + ((u >> 2) & 255)] * 0.5 + tile[((v >> 1) & 255) * NOISE + (((u >> 1) + 90) & 255)] * 0.5;
          cover *= roll < speckle * cloud * cloud * 4 ? 0.12 : 1 - mottle * cloud * (0.4 + 0.6 * roll);
          const pass = passes[i];
          red *= 1 - cover * (1 - pass[0]);
          green *= 1 - cover * (1 - pass[1]);
          blue *= 1 - cover * (1 - pass[2]);
        }
        const at = (py * width + px) * 4;
        const fibre = (tile[(v & 255) * NOISE + (u & 255)] - 0.5) * 7 * grain;
        if (night) {
          data[at] = 255 - (255 - paper[0]) * red + fibre;
          data[at + 1] = 255 - (255 - paper[1]) * green + fibre;
          data[at + 2] = 255 - (255 - paper[2]) * blue + fibre;
        } else {
          data[at] = paper[0] * red + fibre;
          data[at + 1] = paper[1] * green + fibre;
          data[at + 2] = paper[2] * blue + fibre;
        }
        data[at + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
  },
};
