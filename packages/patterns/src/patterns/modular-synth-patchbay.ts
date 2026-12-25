import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'moduleSize', label: 'Module Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cables', label: 'Cables', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'lamps', label: 'Lamps (few to all lit)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Everything on the panels is measured in this step, a share of the canvas's short side. */
const STEP = 0.043;
/** Height of a module and of a rack row, and the width that repeats along a row, in steps. */
const TALL = 9.6;
const ROW = 11.1;
const CELL = 26;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  brights: string[];
  glows: string[];
  /** Pixels per step */
  pixel: number;
  lamps: number;
}

const tone = (look: Look, color: string, mix: number) => (mix < 0 ? lerpColor(color, look.ink, -mix) : lerpColor(color, look.pale, mix));

/** Rings of light round a lamp: how much larger than the lamp, how strong */
const GLOW: readonly Dot[] = [[4, 0.07], [3.3, 0.09], [2.7, 0.11], [2.1, 0.15], [1.65, 0.2]];

/** Draws the parts that all modules share, in the colours of one panel. */
class Panel {
  /** For lines and scales on the panel */
  readonly mark: string;
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    readonly color: string,
    readonly first: string,
    readonly second: string,
    readonly w: number,
    readonly random: Rand,
  ) {
    this.mark = contrastingColor(color, [look.ink, look.pale], 2.4);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, w, h, r);
    this.ctx.fill();
  }
  line(color: string, width: number, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
  knob(x: number, y: number, r: number, value: number, color = this.first) {
    const { look } = this;
    const [from, sweep] = [Math.PI * 0.75, Math.PI * 1.5];
    if (look.pixel > 13) {
      const ticks = r > 0.9 ? 10 : 6;
      for (let i = 0; i <= ticks; i++) {
        const a = from + (sweep * i) / ticks;
        this.line(this.mark, 0.07, [[x + Math.cos(a) * r * 1.2, y + Math.sin(a) * r * 1.2], [x + Math.cos(a) * r * 1.36, y + Math.sin(a) * r * 1.36]]);
      }
    }
    this.disc(withAlpha(look.ink, 0.3), x + r * 0.16, y + r * 0.26, r * 1.02);
    this.disc(tone(look, look.ink, 0.04), x, y, r);
    if (look.pixel > 13 && r > 0.8) for (let i = 0; i < 16; i++) this.disc(tone(look, look.ink, 0.22), x + Math.cos((i / 16) * TAU) * r * 0.93, y + Math.sin((i / 16) * TAU) * r * 0.93, r * 0.045);
    this.disc(tone(look, color, -0.3), x, y, r * 0.76);
    this.disc(color, x - r * 0.03, y - r * 0.05, r * 0.7);
    this.arc(tone(look, color, 0.6), r * 0.1, x, y, r * 0.58, Math.PI * 1.05, Math.PI * 1.55);
    const a = from + sweep * value;
    this.line(contrastingColor(color, [look.pale, look.ink], 1.8), Math.max(0.11, r * 0.15), [[x + Math.cos(a) * r * 0.24, y + Math.sin(a) * r * 0.24], [x + Math.cos(a) * r * 0.86, y + Math.sin(a) * r * 0.86]]);
  }
  /** Value 0 is down, 1 is up. */
  slider(x: number, y: number, h: number, value: number, color = this.first) {
    const { look } = this;
    if (look.pixel > 13) for (let i = 0; i <= 5; i++) this.line(withAlpha(this.mark, 0.7), 0.06, [[x - 0.36, y + (h * i) / 5], [x + 0.36, y + (h * i) / 5]]);
    this.box(tone(look, look.ink, 0.02), x - 0.1, y - 0.1, 0.2, h + 0.2, 0.1);
    const at = y + h * (1 - value);
    this.box(withAlpha(look.ink, 0.3), x - 0.32, at - 0.2, 0.78, 0.6, 0.1);
    this.box(tone(look, color, -0.45), x - 0.38, at - 0.3, 0.76, 0.6, 0.1);
    this.box(color, x - 0.38, at - 0.3, 0.76, 0.5, 0.1);
    this.box(contrastingColor(color, [look.pale, look.ink], 1.5), x - 0.38, at - 0.09, 0.76, 0.1);
  }
  lamp(x: number, y: number, r = 0.2, color = this.second, on = this.random() < this.look.lamps) {
    const { look } = this;
    if (on) {
      const glow = contrastingColor(this.color, [tone(look, color, 0.3), look.pale, color], 1.25);
      for (const [grow, alpha] of look.pixel > 12 ? GLOW : GLOW.slice(3)) this.disc(withAlpha(glow, alpha), x, y, r * grow);
    }
    this.disc(tone(look, look.ink, 0.1), x, y, r * 1.28);
    this.disc(on ? tone(look, color, 0.3) : tone(look, color, -0.5), x, y, r);
    if (on) this.disc(tone(look, color, 0.88), x - r * 0.12, y - r * 0.14, r * 0.52);
    else this.disc(tone(look, color, 0.1), x - r * 0.3, y - r * 0.34, r * 0.24);
  }
  jack(x: number, y: number) {
    const { look } = this;
    this.disc(withAlpha(look.ink, 0.25), x + 0.06, y + 0.1, 0.47);
    this.disc(tone(look, look.metal, -0.5), x, y, 0.46);
    this.disc(look.metal, x, y, 0.4);
    if (look.pixel > 13) this.arc(tone(look, look.metal, 0.75), 0.08, x, y, 0.33, Math.PI * 1.0, Math.PI * 1.6);
    this.disc(tone(look, look.metal, -0.72), x, y, 0.26);
    this.disc(tone(look, look.ink, 0.02), x, y, 0.2);
  }
  /** A dark screen with something bright on it */
  screen(x: number, y: number, w: number, h: number, r: number, draw: (glow: string) => void) {
    const { ctx, look } = this;
    this.box(tone(look, look.metal, -0.55), x - 0.2, y - 0.2, w + 0.4, h + 0.4, r + 0.15);
    this.box(tone(look, look.metal, 0.1), x - 0.12, y - 0.12, w + 0.24, h + 0.24, r + 0.1);
    const glow = pick(look.glows, this.random());
    const dark = lerpColor(look.ink, glow, 0.08);
    this.box(dark, x, y, w, h, r);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.clip();
    draw(glow);
    ctx.fillStyle = withAlpha(look.pale, 0.1);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w * 0.55, y);
    ctx.lineTo(x + w * 0.2, y + h);
    ctx.lineTo(x, y + h);
    ctx.fill();
    ctx.restore();
  }
}

// ── Modules ─────────────────────────────────────────────────────────────────

interface Module {
  /** Width in steps */
  w: number;
  jacks: readonly Dot[];
  draw: (panel: Panel) => void;
}

const row = (y: number, ...xs: number[]): Dot[] => xs.map((x) => [x, y]);

const oscillator: Module = {
  w: 5,
  jacks: [...row(7.2, 1, 2.5, 4), ...row(8.5, 1, 2.5, 4)],
  draw(panel) {
    const [a, b, c] = rolls(panel.random, 3);
    panel.knob(2.5, 2.3, 1.25, a);
    panel.knob(1.2, 5.1, 0.6, b, panel.second);
    panel.knob(3.8, 5.1, 0.6, c, panel.second);
    // Three waves: round, saw and square
    const wave = (x: number, points: readonly Dot[]) => panel.line(panel.mark, 0.1, points.map(([px, py]): Dot => [x + px, 6.25 + py]));
    wave(0.65, Array.from({ length: 9 }, (_, i): Dot => [i * 0.09, -Math.sin((i / 8) * TAU) * 0.2]));
    wave(2.15, [[0, 0.2], [0.36, -0.2], [0.36, 0.2], [0.72, -0.2], [0.72, 0.2]]);
    wave(3.65, [[0, 0.2], [0, -0.2], [0.36, -0.2], [0.36, 0.2], [0.72, 0.2], [0.72, -0.2]]);
    panel.lamp(4.4, 0.9);
  },
};

const sequencer: Module = {
  w: 9,
  jacks: row(8.5, 1, 2.4, 3.8, 5.2, 6.6, 8),
  draw(panel) {
    const active = Math.floor(panel.random() * 8);
    for (let i = 0; i < 8; i++) {
      const x = 1 + i;
      const value = panel.random();
      panel.lamp(x, 0.95, 0.17, panel.second, i === active || panel.random() < (panel.look.lamps - 0.35) * 0.8);
      panel.slider(x, 1.8, 3.1, value, i === active ? panel.second : panel.first);
      const pressed = panel.random() < panel.look.lamps * 0.6;
      panel.box(tone(panel.look, panel.look.ink, 0.05), x - 0.38, 5.75, 0.76, 0.76, 0.14);
      panel.box(pressed ? tone(panel.look, panel.second, 0.45) : tone(panel.look, panel.look.metal, -0.1), x - 0.3, 5.8, 0.6, 0.58, 0.1);
    }
    panel.line(panel.mark, 0.09, [[1, 7.25], [8, 7.25]]);
  },
};

const mixer: Module = {
  w: 6,
  jacks: row(8.5, 0.95, 2.3, 3.7, 5.05),
  draw(panel) {
    const { look } = panel;
    for (let i = 0; i < 4; i++) {
      const x = 0.95 + i * 1.367;
      const [a, b] = rolls(panel.random, 2);
      panel.knob(x, 1.35, 0.5, a, panel.second);
      panel.slider(x, 2.75, 3.7, b, look.brights[(i + Math.floor(a * 3)) % look.brights.length]);
      panel.lamp(x, 7.3, 0.17);
    }
  },
};

const scope: Module = {
  w: 7,
  jacks: row(8.5, 1, 2.35, 4.65, 6),
  draw(panel) {
    const { look } = panel;
    const [kind, a, b, c] = rolls(panel.random, 4);
    panel.screen(0.75, 0.8, 5.5, 4.2, 0.5, (glow) => {
      const grid = withAlpha(glow, 0.22);
      for (let i = 1; i < 6; i++) panel.line(grid, 0.04, [[0.75 + i * 0.917, 0.8], [0.75 + i * 0.917, 5]]);
      for (let i = 1; i < 4; i++) panel.line(grid, 0.04, [[0.75, 0.8 + i * 1.05], [6.25, 0.8 + i * 1.05]]);
      const n = 72;
      const trace = Array.from({ length: n + 1 }, (_, i): Dot => {
        const t = i / n;
        if (kind < 0.4) return [3.5 + Math.sin(t * TAU * 3 + a * 6) * 2.1, 2.9 + Math.sin(t * TAU * 2) * 1.6];
        if (kind < 0.7) return [0.75 + t * 5.5, 2.9 + Math.sin(t * TAU * (2 + Math.floor(a * 3))) * 1.45 * Math.sin(t * Math.PI)];
        return [0.75 + t * 5.5, 2.9 + (Math.sin(t * TAU * 2 + b * 6) + Math.sin(t * TAU * 5 + a * 6) * 0.5) * 0.95];
      });
      panel.line(withAlpha(glow, 0.3), 0.42, trace);
      panel.line(tone(look, glow, 0.35), 0.15, trace);
    });
    panel.knob(1.4, 6.6, 0.68, a);
    panel.knob(3.5, 6.6, 0.68, b);
    panel.knob(5.6, 6.6, 0.68, c, panel.second);
  },
};

const meters: Module = {
  w: 6,
  jacks: row(8.5, 1.1, 3, 4.9),
  draw(panel) {
    const { ctx, look } = panel;
    for (const y of [0.7, 3.45]) {
      const value = panel.random();
      const face = lerpColor(look.pale, pick(look.glows, 0), 0.16);
      panel.box(tone(look, look.ink, 0.06), 0.55, y, 4.9, 2.45, 0.3);
      panel.box(face, 0.75, y + 0.2, 4.5, 2.05, 0.18);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(0.75, y + 0.2, 4.5, 2.05, 0.18);
      ctx.clip();
      const [cx, cy, r] = [3, y + 2.95, 2.25];
      panel.arc(look.ink, 0.1, cx, cy, r, Math.PI * 1.22, Math.PI * 1.6);
      panel.arc(look.brights[0], 0.26, cx, cy, r, Math.PI * 1.6, Math.PI * 1.78);
      for (let i = 0; i <= 8; i++) {
        const a = Math.PI * (1.22 + i * 0.07);
        panel.line(look.ink, 0.07, [[cx + Math.cos(a) * r * 1.03, cy + Math.sin(a) * r * 1.03], [cx + Math.cos(a) * r * 1.13, cy + Math.sin(a) * r * 1.13]]);
      }
      const a = Math.PI * (1.24 + value * 0.5);
      panel.line(look.ink, 0.11, [[cx, cy], [cx + Math.cos(a) * r * 1.02, cy + Math.sin(a) * r * 1.02]]);
      panel.disc(look.ink, cx, y + 2.4, 0.4);
      ctx.restore();
    }
    panel.knob(1.6, 7.0, 0.55, panel.random());
    panel.knob(4.4, 7.0, 0.55, panel.random());
    panel.lamp(3, 7.0, 0.22);
  },
};

const pads: Module = {
  w: 6,
  jacks: row(8.5, 1.1, 2.4, 3.6, 4.9),
  draw(panel) {
    const { look } = panel;
    const shift = Math.floor(panel.random() * 5);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        const [x, y] = [0.62 + i * 1.22, 0.75 + j * 1.22];
        const color = look.brights[(i + j * 2 + shift) % look.brights.length];
        const on = panel.random() < look.lamps * 0.75;
        if (on) panel.box(withAlpha(tone(look, color, 0.35), 0.4), x - 0.16, y - 0.16, 1.4, 1.4, 0.34);
        panel.box(tone(look, look.ink, 0.04), x - 0.05, y - 0.05, 1.18, 1.2, 0.24);
        panel.box(on ? tone(look, color, 0.25) : tone(look, color, -0.35), x, y, 1.08, 1.02, 0.2);
        if (on) panel.box(tone(look, color, 0.72), x + 0.22, y + 0.2, 0.62, 0.56, 0.2);
      }
    }
    panel.knob(1.25, 6.8, 0.6, panel.random());
    panel.knob(3, 6.8, 0.6, panel.random(), panel.second);
    panel.knob(4.75, 6.8, 0.6, panel.random());
  },
};

const tubes: Module = {
  w: 5,
  jacks: row(8.5, 1, 2.5, 4),
  draw(panel) {
    const { ctx, look } = panel;
    const warm = nearestHue(look.brights, 35);
    panel.box(tone(look, look.metal, -0.4), 0.45, 0.6, 4.1, 4.75, 0.4);
    panel.box(tone(look, look.ink, 0.03), 0.62, 0.77, 3.76, 4.41, 0.3);
    for (const x of [1.6, 3.4]) {
      const on = panel.random() < 0.25 + look.lamps;
      if (on) for (const r of [0.98, 0.86, 0.72, 0.58]) panel.disc(withAlpha(warm, 0.13), x, 3.0, r, r * 1.9);
      ctx.fillStyle = withAlpha(look.pale, 0.2);
      ctx.beginPath();
      ctx.moveTo(x - 0.58, 4.5);
      ctx.lineTo(x - 0.58, 2.3);
      ctx.bezierCurveTo(x - 0.58, 1.6, x - 0.16, 1.7, x - 0.12, 1.15);
      ctx.lineTo(x + 0.12, 1.15);
      ctx.bezierCurveTo(x + 0.16, 1.7, x + 0.58, 1.6, x + 0.58, 2.3);
      ctx.lineTo(x + 0.58, 4.5);
      ctx.fill();
      panel.box(tone(look, look.metal, -0.25), x - 0.3, 2.6, 0.6, 1.3, 0.08);
      panel.line(on ? tone(look, warm, 0.45) : tone(look, look.metal, 0.3), 0.11, [[x - 0.16, 3.75], [x - 0.16, 2.8], [x + 0.16, 2.8], [x + 0.16, 3.75]]);
      panel.line(withAlpha(look.pale, 0.75), 0.09, [[x - 0.4, 2.35], [x - 0.4, 3.7]]);
      panel.box(tone(look, look.metal, 0.1), x - 0.62, 4.35, 1.24, 0.5, 0.08);
    }
    panel.knob(1.35, 6.7, 0.66, panel.random());
    panel.knob(3.65, 6.7, 0.66, panel.random(), panel.second);
  },
};

const joystick: Module = {
  w: 5,
  jacks: [...row(7.2, 1, 4), ...row(8.5, 1, 2.5, 4)],
  draw(panel) {
    const { look } = panel;
    const [a, r] = rolls(panel.random, 2);
    panel.box(tone(look, look.ink, 0.06), 0.55, 0.75, 3.9, 3.9, 0.5);
    panel.box(tone(look, look.ink, 0.2), 0.8, 1, 3.4, 3.4, 0.35);
    panel.line(tone(look, look.ink, 0.42), 0.06, [[0.8, 2.7], [4.2, 2.7]]);
    panel.line(tone(look, look.ink, 0.42), 0.06, [[2.5, 1], [2.5, 4.4]]);
    panel.disc(tone(look, look.ink, 0.02), 2.5, 2.7, 0.85);
    panel.disc(tone(look, look.ink, 0.12), 2.5, 2.7, 0.62);
    const [x, y] = [2.5 + Math.cos(a * TAU) * r * 0.8, 2.6 + Math.sin(a * TAU) * r * 0.7];
    panel.line(tone(look, look.metal, -0.2), 0.36, [[2.5, 2.7], [x, y]]);
    panel.disc(tone(look, panel.first, -0.55), x, y, 0.72);
    panel.disc(panel.first, x, y, 0.64);
    panel.disc(tone(look, panel.first, 0.65), x - 0.2, y - 0.24, 0.2, 0.14, -0.6);
    for (const x of [1, 2, 3, 4]) panel.lamp(x, 5.55, 0.2);
    panel.knob(2.5, 7.05, 0.5, panel.random(), panel.second);
  },
};

const matrix: Module = {
  w: 7,
  jacks: row(8.5, 1, 2.25, 3.5, 4.75, 6),
  draw(panel) {
    const { look } = panel;
    panel.box(tone(look, look.ink, 0.05), 0.6, 0.7, 5.8, 5.8, 0.3);
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 8; j++) {
        const [x, y] = [1.02 + i * 0.71, 1.12 + j * 0.71];
        const roll = panel.random();
        if (roll < 0.2) {
          const color = look.brights[(i * 3 + j) % look.brights.length];
          panel.disc(tone(look, look.ink, 0), x + 0.06, y + 0.1, 0.31);
          panel.disc(color, x, y, 0.29);
          panel.disc(tone(look, color, 0.65), x - 0.08, y - 0.09, 0.09);
        } else panel.disc(tone(look, look.ink, 0.34), x, y, 0.1);
      }
    }
    for (let i = 0; i < 4; i++) panel.lamp(1.2 + i * 1.53, 7.3, 0.19);
  },
};

const splitter: Module = {
  w: 3,
  jacks: [1.4, 2.8, 4.2, 5.8, 7.2, 8.5].map((y): Dot => [1.5, y]),
  draw(panel) {
    for (const [from, to] of [[1.4, 4.2], [5.8, 8.5]]) {
      panel.box(withAlpha(panel.mark, 0.22), 0.75, from - 0.75, 1.5, to - from + 1.5, 0.7);
      panel.line(panel.mark, 0.1, [[1.5, from], [1.5, to]]);
    }
  },
};

const speaker: Module = {
  w: 6,
  jacks: row(8.5, 1, 3, 5),
  draw(panel) {
    const { look } = panel;
    panel.disc(tone(look, look.metal, -0.5), 3, 3.2, 2.5);
    panel.disc(tone(look, look.metal, 0.05), 3, 3.2, 2.36);
    panel.disc(tone(look, look.ink, 0.05), 3, 3.2, 2.1);
    panel.disc(tone(look, panel.first, -0.15), 3, 3.2, 1.7);
    panel.disc(panel.first, 2.94, 3.12, 1.5);
    panel.arc(tone(look, panel.first, 0.5), 0.16, 3, 3.2, 1.28, Math.PI * 1.02, Math.PI * 1.55);
    panel.disc(tone(look, panel.first, -0.5), 3, 3.2, 0.72);
    panel.disc(tone(look, panel.first, -0.1), 2.95, 3.12, 0.5);
    for (let i = 0; i < 8; i++) panel.disc(tone(look, look.metal, -0.6), 3 + Math.cos((i / 8) * TAU + 0.39) * 2.23, 3.2 + Math.sin((i / 8) * TAU + 0.39) * 2.23, 0.09);
    panel.knob(1.5, 6.9, 0.6, panel.random(), panel.second);
    panel.knob(4.5, 6.9, 0.6, panel.random(), panel.second);
    panel.lamp(3, 6.9, 0.22);
  },
};

const springs: Module = {
  w: 4,
  jacks: row(8.5, 1, 3),
  draw(panel) {
    const { look } = panel;
    panel.box(tone(look, look.metal, -0.5), 0.45, 0.6, 3.1, 5.4, 0.35);
    panel.box(tone(look, look.ink, 0.06), 0.6, 0.75, 2.8, 5.1, 0.25);
    for (const x of [1.3, 2.7]) {
      const wobble = panel.random() * 0.16;
      for (const [paint, width] of [[tone(look, look.metal, -0.5), 0.2], [tone(look, look.metal, 0.3), 0.11]] as const) {
        panel.line(paint, width, Array.from({ length: 49 }, (_, i): Dot => [x + Math.sin(i * 1.571) * 0.36 + Math.sin((i / 48) * Math.PI) * wobble, 1.15 + (i / 48) * 4.3]));
      }
      for (const y of [1.05, 5.55]) panel.disc(look.metal, x, y, 0.16);
    }
    panel.knob(2, 7.0, 0.66, panel.random());
  },
};

const tape: Module = {
  w: 9,
  jacks: row(8.5, 1, 2.4, 6.6, 8),
  draw(panel) {
    const { look } = panel;
    const [turn, full] = rolls(panel.random, 2);
    const brown = tone(look, look.ink, 0.14);
    panel.line(brown, 0.12, [[0.75, 3.2], [2.2, 6.15], [6.8, 6.15], [8.25, 3.2]]);
    for (const [k, x] of [2.45, 6.55].entries()) {
      const wound = 0.95 + (k === 0 ? full : 1 - full) * 0.75;
      panel.disc(withAlpha(look.ink, 0.25), x + 0.12, 2.9, 1.95);
      panel.disc(tone(look, look.metal, -0.5), x, 2.7, 1.95);
      panel.disc(tone(look, look.metal, 0.15), x, 2.7, 1.86);
      panel.disc(brown, x, 2.7, wound);
      for (let i = 0; i < 3; i++) {
        const a = turn * TAU + (i / 3) * TAU + k;
        panel.disc(tone(look, look.metal, -0.45), x + Math.cos(a) * 1.18, 2.7 + Math.sin(a) * 1.18, 0.46);
      }
      panel.disc(panel.first, x, 2.7, 0.56);
      panel.disc(tone(look, panel.first, 0.5), x, 2.7, 0.22);
      for (let i = 0; i < 3; i++) panel.line(tone(look, look.ink, 0.05), 0.12, [[x, 2.7], [x + Math.cos(turn * 9 + (i / 3) * TAU) * 0.36, 2.7 + Math.sin(turn * 9 + (i / 3) * TAU) * 0.36]]);
    }
    for (const x of [2.2, 6.8]) panel.disc(look.metal, x, 6.05, 0.26);
    panel.box(tone(look, look.metal, -0.1), 3.6, 5.5, 1.8, 0.8, 0.12);
    panel.box(panel.second, 4.1, 5.5, 0.8, 0.8, 0.06);
    // Transport keys
    for (let i = 0; i < 5; i++) {
      panel.box(tone(look, look.ink, 0.04), 2.15 + i * 0.96, 6.9, 0.86, 0.72, 0.1);
      panel.box(i === 1 ? panel.second : tone(look, look.metal, 0.05), 2.2 + i * 0.96, 6.92, 0.76, 0.56, 0.08);
    }
    panel.lamp(4.5, 8.5, 0.24, look.brights[0]);
  },
};

const filter: Module = {
  w: 4,
  jacks: [...row(7.3, 1, 3), ...row(8.5, 1, 3)],
  draw(panel) {
    const [a, b, c] = rolls(panel.random, 3);
    panel.knob(2, 1.95, 1.05, a);
    panel.knob(1.05, 4.2, 0.55, b, panel.second);
    panel.knob(2.95, 4.2, 0.55, c, panel.second);
    panel.line(panel.mark, 0.11, [[0.6, 5.75], [1.6, 5.75], [2.1, 5.3], [2.4, 5.55], [3.4, 6.35]]);
    panel.lamp(3.3, 0.65, 0.16);
  },
};

const envelope: Module = {
  w: 5,
  jacks: row(8.5, 1, 2.5, 4),
  draw(panel) {
    const values = rolls(panel.random, 4);
    // The shape that the four sliders make
    const mark = panel.mark;
    const points: Dot[] = [[0.7, 2.3], [0.9 + values[0] * 0.8, 0.9], [2.1 + values[1] * 0.5, 2.3 - values[2] * 1.1], [3.3, 2.3 - values[2] * 1.1], [3.5 + values[3] * 0.8, 2.3]];
    panel.ctx.fillStyle = withAlpha(mark, 0.18);
    panel.ctx.beginPath();
    for (const point of points) panel.ctx.lineTo(...point);
    panel.ctx.fill();
    panel.line(mark, 0.12, points);
    for (let i = 0; i < 4; i++) panel.slider(0.95 + i * 1.03, 3.2, 2.9, values[i], i % 2 ? panel.second : panel.first);
    panel.lamp(1.6, 7.2, 0.2);
    panel.lamp(3.4, 7.2, 0.2);
  },
};

const smiler: Module = {
  w: 5,
  jacks: [...row(7.0, 2.5), ...row(8.5, 1, 2.5, 4)],
  draw(panel) {
    const { look } = panel;
    const [a, b] = rolls(panel.random, 2);
    // Two dials for eyes, and a row of lamps that smiles
    for (const x of [1.4, 3.6]) {
      panel.disc(tone(look, look.metal, -0.5), x, 2.1, 0.98);
      panel.disc(look.pale, x, 2.1, 0.84);
      panel.disc(look.ink, x + Math.cos(a * TAU) * 0.3, 2.1 + Math.sin(a * TAU) * 0.3, 0.44);
      panel.disc(look.pale, x + Math.cos(a * TAU) * 0.3 - 0.14, 2.1 + Math.sin(a * TAU) * 0.3 - 0.16, 0.13);
    }
    panel.knob(2.5, 3.55, 0.46, b);
    for (let i = 0; i < 7; i++) {
      const t = (i / 6 - 0.5) * 2.1;
      panel.lamp(2.5 + Math.sin(t) * 1.9, 3.75 + Math.cos(t) * 1.75, 0.2, panel.second, panel.random() < look.lamps + 0.2);
    }
  },
};

/** The order in which modules follow one another along a row */
const MODULES: readonly Module[] = [oscillator, scope, mixer, splitter, tape, filter, pads, envelope, speaker, matrix, tubes, meters, joystick, sequencer, smiler, springs];

const vents = (panel: Panel) => {
  for (let i = 0; i < 9; i++) panel.box(tone(panel.look, panel.color, -0.5), 0.3, 1.6 + i * 0.75, panel.w - 0.6, 0.26, 0.13);
};

interface Fitted {
  module: Module | null;
  x: number;
  w: number;
  index: number;
}

// ── Cables ──────────────────────────────────────────────────────────────────

/** The curve of a slack cable between two points: a true catenary of the given length. */
function hang(from: Dot, to: Dot, length: number): Dot[] {
  const [left, right] = from[0] <= to[0] ? [from, to] : [to, from];
  const d = Math.max(0.3, right[0] - left[0]);
  const rise = right[1] - left[1];
  const need = Math.sqrt(Math.max(1e-6, length * length - rise * rise)) / d;
  // Solve sinh(u) / u = need
  let [low, high] = [1e-4, 12];
  for (let i = 0; i < 32; i++) {
    const u = (low + high) / 2;
    if (Math.sinh(u) / u < need) low = u;
    else high = u;
  }
  const a = d / 2 / ((low + high) / 2);
  const x0 = d / 2 + a * Math.atanh(Math.max(-0.999, Math.min(0.999, rise / length)));
  const base = Math.cosh(-x0 / a);
  const steps = 30;
  const points = Array.from({ length: steps + 1 }, (_, i): Dot => {
    // Closer together near the ends, where the curve is steep
    const x = (d * (1 - Math.cos((i / steps) * Math.PI))) / 2;
    return [left[0] + (x / d) * (right[0] - left[0]), left[1] - a * (Math.cosh((x - x0) / a) - base)];
  });
  return from[0] <= to[0] ? points : points.reverse();
}

// scheme-mode: semantic — panels, knobs and cables take the foreground colours, the background is the case
export const modularSynthPatchbay: PatternGenerator = {
  name: 'modular-synth-patchbay',
  displayName: 'Modular Synth Patchbay',
  description:
    'Racks of music modules with knobs, sliders, meters, scopes, glowing valves, tape reels and small lamps, joined by a wild curtain of patch cables that hang in true curves and throw their shadow on the panels. Synthesizer, studio, electronics, retro.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cables = getParam(options, paramDefs, 'cables');
    const unit = (Math.min(width, height) / getParam(options, paramDefs, 'granularity')) * STEP * getParam(options, paramDefs, 'moduleSize');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, ink) < 2;
    const colours = withoutColor(withoutColor(fgColors, ink), pale);
    const single = colours.length === 1 && fgColors.length === 1;
    const brights = single ? [0.3, 0.7, 0.5].map((by) => lerpColor(ink, pale, dark ? by + 0.1 : by)) : colours;
    const look: Look = {
      bg,
      ink: lerpColor(ink, pale, 0.03),
      pale,
      metal: lerpColor(ink, pale, 0.74),
      brights,
      glows: single ? [pale] : [nearestHue(brights, 140), nearestHue(brights, 45), nearestHue(brights, 190)].map((color) => lerpColor(color, pale, 0.25)),
      pixel: unit,
      lamps: getParam(options, paramDefs, 'lamps'),
    };
    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const [shiftX, shiftY, firstModule, firstColour] = rolls(place(0), 4);
    // Panels in the colour of the case would vanish, so they step away from it a little.
    const plain = [lerpColor(pale, ink, contrastRatio(pale, bg) < 1.2 ? 0.13 : 0.05), lerpColor(ink, pale, dark ? 0.2 : 0.12)];
    const faces = [plain[0], brights[0], plain[1], brights[1 % brights.length], plain[0], brights[2 % brights.length], brights[3 % brights.length], plain[1], brights[4 % brights.length]];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const originOf = (gy: number, cell: number): Dot => [(cell + shiftX + place(1, gy)()) * CELL, (gy + shiftY) * ROW];

    const racks = new Map<string, Fitted[]>();
    const rackAt = (gy: number, cell: number): Fitted[] => {
      const key = `${gy},${cell}`;
      let rack = racks.get(key);
      if (rack) return rack;
      rack = [];
      let next = Math.floor(firstModule * 16) + cell * 5 + gy * 7 + Math.floor(place(2, gy, cell)() * 3);
      let x = 0;
      let misses = 0;
      while (x < CELL && misses < MODULES.length) {
        const index = mod(next++, MODULES.length);
        const module = MODULES[index];
        if (module.w > CELL - x) {
          misses++;
          continue;
        }
        rack.push({ module, x, w: module.w, index });
        x += module.w;
        misses = 0;
      }
      if (x < CELL) rack.push({ module: null, x, w: CELL - x, index: 0 });
      racks.set(key, rack);
      return rack;
    };

    const cells = Math.ceil(halfX / CELL) + 2;
    const rows = Math.ceil(halfY / ROW) + 1;

    for (let gy = -rows - 1; gy <= rows; gy++) {
      const y0 = (gy + shiftY) * ROW;
      if (Math.abs(y0 + TALL / 2) > halfY + ROW) continue;
      // Rails with a row of holes
      for (const y of [y0 - 0.24, y0 + TALL - 0.1]) {
        ctx.fillStyle = lerpColor(look.metal, bg, 0.25);
        ctx.fillRect(-halfX, y, halfX * 2, 0.34);
        ctx.fillStyle = lerpColor(look.metal, pale, 0.5);
        ctx.fillRect(-halfX, y, halfX * 2, 0.09);
      }
      for (let cell = -cells; cell <= cells; cell++) {
        const [x0] = originOf(gy, cell);
        for (const [k, { module, x, w }] of rackAt(gy, cell).entries()) {
          if (!visible(x0 + x + w / 2, y0 + TALL / 2, Math.max(w, TALL) / 2 + 0.6)) continue;
          const random = place(3, gy, cell, k);
          const [, tint, tint2] = rolls(random, 3);
          const color = faces[mod(Math.floor(firstColour * 17) + k * 2 + cell * 3 + gy * 4, faces.length)];
          const others = withoutColor(brights, color);
          const first = pick(others, tint);
          const panel = new Panel(ctx, look, color, first, pick(withoutColor(others, first), tint2), w, random);
          ctx.save();
          ctx.translate(x0 + x, y0);
          panel.box(withAlpha(look.ink, 0.3), 0.14, 0.16, w - 0.08, TALL, 0.14);
          panel.box(tone(look, color, -0.5), 0.05, 0, w - 0.1, TALL, 0.14);
          panel.box(color, 0.05, 0, w - 0.18, TALL - 0.12, 0.14);
          panel.box(tone(look, color, 0.45), 0.12, 0.05, w - 0.34, 0.09, 0.04);
          panel.box(tone(look, color, 0.3), 0.08, 0.12, 0.07, TALL - 0.4, 0.03);
          if (unit > 11) {
            for (const sx of w > 3 ? [0.42, w - 0.46] : [w / 2]) {
              for (const sy of [0.36, TALL - 0.42]) {
                if (w > 3 && sy > 1 && module && module.jacks.some(([jx, jy]) => Math.hypot(jx - sx, jy - sy) < 0.7)) continue;
                const a = random() * Math.PI;
                panel.disc(tone(look, look.metal, -0.5), sx, sy, 0.2);
                panel.disc(look.metal, sx, sy, 0.16);
                panel.line(tone(look, look.metal, -0.7), 0.05, [[sx - Math.cos(a) * 0.12, sy - Math.sin(a) * 0.12], [sx + Math.cos(a) * 0.12, sy + Math.sin(a) * 0.12]]);
              }
            }
          }
          if (module) {
            module.draw(panel);
            for (const [jx, jy] of module.jacks) panel.jack(jx, jy);
          } else if (w >= 1) vents(panel);
          ctx.restore();
        }
      }
    }

    // ── Patch cables ──
    /** The sockets of one stretch of rack, shuffled */
    const socketsAt = (gy: number, cell: number): Dot[] => {
      const [x0, y0] = originOf(gy, cell);
      const random = place(4, gy, cell);
      return rackAt(gy, cell)
        .flatMap(({ module, x }) => (module ? module.jacks.map(([jx, jy]): Dot => [x0 + x + jx, y0 + jy]) : []))
        .map((at) => ({ at, order: random() }))
        .sort((a, b) => a.order - b.order)
        .map(({ at }) => at);
    };
    interface Cable {
      points: Dot[];
      color: string;
      depth: number;
    }
    const patched: Cable[] = [];
    const OUT = 9;
    for (let gy = -rows - 3; gy <= rows; gy++) {
      for (let cell = -cells - 1; cell <= cells; cell++) {
        const own = socketsAt(gy, cell);
        for (let k = 0; k < OUT; k++) {
          const stream = place(5, gy, cell, k);
          const [here, where, slack, tint, depth] = rolls(stream, 5);
          if (here > cables) continue;
          // Most cables stay in their row, some reach into the next one.
          const way = where < 0.42 ? 0 : where < 0.68 ? 1 : 2;
          const from = own[k];
          const others = socketsAt(gy + (way === 2 ? 1 : 0), cell + (way === 1 ? 1 : 0));
          const to = others[OUT + k * 3 + way] ?? others[OUT + ((k * 3 + way) % Math.max(1, others.length - OUT))];
          if (!from || !to) continue;
          const straight = Math.hypot(to[0] - from[0], to[1] - from[1]);
          if (straight < 2 || straight > 30) continue;
          const length = straight * (1.06 + slack * 0.24) + 2 + slack * 3.4;
          const [mx, my] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + length * 0.25];
          if (!visible(mx, my, length * 0.55 + 1)) continue;
          patched.push({ points: hang(from, to, length), color: pick(brights, tint), depth });
        }
      }
    }
    patched.sort((a, b) => a.depth - b.depth);
    const w = Math.max(0.4, 2.4 / unit);
    const stroke = (points: readonly Dot[], color: string, thick: number, dx = 0, dy = 0) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = thick;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x + dx, y + dy);
      ctx.stroke();
    };
    const plug = (points: readonly Dot[], color: string) => {
      const [x, y] = points[0];
      const [bx, by] = points[4];
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(by - y, bx - x) - Math.PI / 2);
      const box = (paint: string, x0: number, y0: number, bw: number, bh: number, r: number) => {
        ctx.fillStyle = paint;
        ctx.beginPath();
        ctx.roundRect(x0, y0, bw, bh, r);
        ctx.fill();
      };
      const edge = tone(look, color, -0.72);
      box(edge, -0.2, 0.9, 0.4, 0.95, 0.12);
      box(tone(look, color, -0.25), -0.13, 0.9, 0.26, 0.88, 0.08);
      box(edge, -0.4, -0.42, 0.8, 1.5, 0.3);
      box(tone(look, color, -0.12), -0.33, -0.35, 0.66, 1.36, 0.24);
      box(tone(look, color, 0.5), -0.24, -0.22, 0.17, 1.05, 0.08);
      box(tone(look, look.metal, 0.2), -0.33, 0.62, 0.66, 0.14, 0.03);
      ctx.restore();
    };
    for (const { points, color } of patched) {
      stroke(points, withAlpha(look.ink, 0.27), w * 1.05, 0.32, 0.5);
      const edge = tone(look, color, -0.72);
      stroke(points, edge, w);
      stroke(points, color, w * 0.7);
      if (unit > 7) {
        stroke(points, tone(look, color, -0.28), w * 0.2, w * 0.12, w * 0.18);
        stroke(points, tone(look, color, 0.6), w * 0.17, -w * 0.1, -w * 0.13);
      }
      plug(points, color);
      plug([...points].reverse(), color);
    }
    ctx.restore();
  },
};
