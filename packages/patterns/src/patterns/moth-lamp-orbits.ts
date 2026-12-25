import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lampSize', label: 'Lamp Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trails', label: 'Light Trails (short to long)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'moths', label: 'Moths per Lamp', min: 2, max: 7, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.5 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.7);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
}

interface Look {
  dusk: string;
  ink: string;
  pale: string;
  glow: string;
  iron: string;
  /** Colours that shine on the night sky, never empty */
  brights: string[];
}

// ── Moths, one unit from the body to a wing tip, heads up ───────────────────

interface Wings {
  fore: readonly Dot[];
  hind: readonly Dot[];
}
const WINGS: readonly Wings[] = [
  // Broad and round
  {
    fore: [[0.05, -0.2], [0.3, -0.55], [0.72, -0.74], [0.98, -0.6], [0.94, -0.2], [0.62, 0.08], [0.06, 0.06]],
    hind: [[0.05, 0], [0.5, 0], [0.8, 0.22], [0.72, 0.56], [0.4, 0.68], [0.06, 0.32]],
  },
  // Long tails
  {
    fore: [[0.05, -0.22], [0.42, -0.6], [0.98, -0.72], [0.84, -0.32], [0.56, 0.02], [0.06, 0.04]],
    hind: [[0.05, 0], [0.5, 0.02], [0.68, 0.3], [0.46, 0.58], [0.44, 0.86], [0.58, 1.1], [0.36, 1.08], [0.24, 0.78], [0.18, 0.5], [0.05, 0.3]],
  },
  // Narrow and fast
  {
    fore: [[0.05, -0.2], [0.5, -0.44], [1.08, -0.42], [0.84, -0.14], [0.44, 0.08], [0.06, 0.06]],
    hind: [[0.05, 0.02], [0.4, 0.08], [0.6, 0.28], [0.4, 0.46], [0.06, 0.28]],
  },
  // A cloak
  {
    fore: [[0.05, -0.24], [0.42, -0.42], [0.92, -0.12], [1, 0.14], [0.66, 0.26], [0.06, 0.12]],
    hind: [[0.05, 0.08], [0.52, 0.2], [0.72, 0.46], [0.44, 0.68], [0.06, 0.4]],
  },
  // Hooked tips
  {
    fore: [[0.05, -0.2], [0.3, -0.56], [0.7, -0.8], [1.04, -0.78], [0.86, -0.46], [0.86, -0.1], [0.5, 0.08], [0.06, 0.06]],
    hind: [[0.05, 0], [0.52, 0.02], [0.76, 0.24], [0.66, 0.44], [0.56, 0.66], [0.34, 0.6], [0.06, 0.32]],
  },
];

interface Coat {
  fore: string;
  hind: string;
  mark: string;
  accent: string;
  body: string;
}

/** What is painted on the right wings. Each gets a pen that is clipped to the wing. */
type Marks = (pen: Pen, coat: Coat, hind: boolean) => void;
const eye = (pen: Pen, x: number, y: number, r: number, colors: readonly string[]) => colors.forEach((color, i) => pen.disc(color, x, y, r * (1 - i * 0.28), r * (1 - i * 0.28)));
const ring = (pen: Pen, color: string, width: number, r: number, squash = 1) => {
  pen.ctx.beginPath();
  pen.ctx.ellipse(0, 0, r, r * squash, 0, 0, TAU);
  pen.ctx.strokeStyle = color;
  pen.ctx.lineWidth = width;
  pen.ctx.stroke();
};
const MARKS: readonly Marks[] = [
  // Eyes
  (pen, coat, hind) => {
    ring(pen, coat.mark, 0.07, hind ? 0.86 : 1.04, hind ? 0.82 : 0.8);
    eye(pen, hind ? 0.46 : 0.62, hind ? 0.32 : -0.36, hind ? 0.17 : 0.2, [coat.mark, coat.accent, coat.body]);
  },
  // Broad bands
  (pen, coat, hind) => {
    ring(pen, coat.mark, 0.13, hind ? 0.42 : 0.5);
    ring(pen, coat.accent, 0.1, hind ? 0.68 : 0.82);
  },
  // Zigzag
  (pen, coat, hind) => {
    for (const [far, color] of [[0.4, coat.mark], [0.6, coat.accent], [0.8, coat.mark]] as const) {
      const points = Array.from({ length: 13 }, (_, i): Dot => {
        const angle = -1.5 + i * 0.25;
        const r = far * (hind ? 0.86 : 1.06) + (i % 2 ? 0.07 : -0.03);
        return [Math.cos(angle) * r, Math.sin(angle) * r];
      });
      pen.ctx.beginPath();
      for (const point of points) pen.ctx.lineTo(...point);
      pen.ctx.strokeStyle = color;
      pen.ctx.lineWidth = 0.055;
      pen.ctx.lineJoin = 'miter';
      pen.ctx.stroke();
    }
  },
  // Pearls along the edge
  (pen, coat, hind) => {
    ring(pen, coat.mark, 0.3, hind ? 0.78 : 1.02, 0.86);
    for (let i = 0; i < 9; i++) {
      const angle = hind ? -0.1 + i * 0.18 : -1.15 + i * 0.17;
      const r = hind ? 0.68 : 0.86;
      pen.disc(coat.accent, Math.cos(angle) * r, Math.sin(angle) * r * 0.9, 0.05);
    }
    pen.disc(coat.accent, hind ? 0.32 : 0.44, hind ? 0.26 : -0.26, 0.09);
  },
  // Fan of veins
  (pen, coat, hind) => {
    for (let i = 0; i < 8; i++) {
      const angle = hind ? -0.05 + i * 0.2 : -1.2 + i * 0.19;
      pen.line(coat.mark, 0.036, [0.05, 0], [Math.cos(angle) * 0.6, Math.sin(angle) * 0.56], [Math.cos(angle) * 1.2, Math.sin(angle) * 1.14]);
    }
    ring(pen, coat.accent, 0.06, hind ? 0.6 : 0.74, 0.86);
  },
  // Moons and stars
  (pen, coat, hind) => {
    const [x, y] = hind ? [0.44, 0.3] : [0.58, -0.36];
    pen.disc(coat.accent, x, y, 0.17);
    pen.disc(hind ? coat.hind : coat.fore, x + 0.08, y - 0.04, 0.14);
    for (const [dx, dy] of [[0.3, 0.02], [0.2, 0.22], [-0.26, 0.1], [-0.2, -0.14], [0.22, -0.2]]) pen.disc(coat.mark, x + dx, y + dy, 0.034);
    ring(pen, coat.mark, 0.05, hind ? 0.82 : 1.02, 0.84);
  },
  // Leopard spots
  (pen, coat, hind) => {
    for (let row = 0; row < 4; row++) {
      for (let i = 0; i < 6; i++) {
        const angle = (hind ? 0 : -1.25) + (i + (row % 2) * 0.5) * 0.3;
        const r = 0.28 + row * 0.2;
        pen.disc((row + i) % 3 ? coat.mark : coat.accent, Math.cos(angle) * r, Math.sin(angle) * r * 0.9, 0.062, 0.045, angle);
      }
    }
  },
  // Ripples
  (pen, coat, hind) => {
    for (let i = 0; i < 6; i++) ring(pen, i % 2 ? coat.accent : coat.mark, 0.038, 0.24 + i * 0.155, hind ? 0.9 : 0.76);
  },
  // Dark tips with a slash
  (pen, coat, hind) => {
    ring(pen, coat.mark, 0.62, hind ? 1.02 : 1.24, 0.92);
    if (hind) ring(pen, coat.accent, 0.07, 0.62);
    else pen.line(coat.accent, 0.11, [0.4, -0.75], [0.66, -0.4], [0.78, 0.05]);
  },
  // Harlequin
  (pen, coat, hind) => {
    for (let row = -4; row < 6; row++) {
      for (let i = 0; i < 6; i++) {
        if (mod(row + i, 2)) continue;
        const [x, y] = [0.08 + i * 0.17, row * 0.17];
        pen.poly((row + i * 3) % 4 ? coat.mark : coat.accent, [[x - 0.085, y], [x, y - 0.12], [x + 0.085, y], [x, y + 0.12]], 0);
      }
    }
    if (!hind) ring(pen, coat.mark, 0.05, 1.05, 0.84);
  },
];

interface Moth {
  wings: Wings;
  marks: Marks;
  coat: Coat;
  /** 1 is flat open, less is a beat of the wings */
  open: number;
  /** Direction to the light in the moth's own frame */
  toLight: number;
  /** Looks at us with a face */
  face?: boolean;
}

function drawMoth(pen: Pen, look: Look, moth: Moth) {
  const { ctx, pixel } = pen;
  const { wings, coat, open } = moth;
  const rich = pixel > 15;
  const rim = Math.max(0.02, 0.8 / pixel);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side * open, 1);
    for (const hind of [true, false]) {
      const shape = hind ? wings.hind : wings.fore;
      pen.form(hind ? coat.hind : coat.fore, (c) => through(c, shape, true), rim);
      ctx.save();
      ctx.beginPath();
      through(ctx, shape, true);
      ctx.clip();
      if (rich) moth.marks(pen, coat, hind);
      else eye(pen, hind ? 0.42 : 0.6, hind ? 0.3 : -0.32, 0.2, [coat.mark, coat.accent]);
      ctx.restore();
    }
    ctx.restore();
  }
  // The lamp lights one side of the wings, the other one lies in shadow.
  const [lx, ly] = [Math.cos(moth.toLight), Math.sin(moth.toLight)];
  const shade = ctx.createLinearGradient(lx * 0.95, ly * 0.95, -lx * 0.95, -ly * 0.95);
  shade.addColorStop(0, withAlpha(look.glow, 0.5));
  shade.addColorStop(0.45, withAlpha(look.glow, 0));
  shade.addColorStop(0.55, withAlpha(look.ink, 0));
  shade.addColorStop(1, withAlpha(look.ink, 0.6));
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (const shape of [wings.hind, wings.fore]) through(ctx, shape.map(([x, y]): Dot => [x * side * open, y]), true);
  }
  ctx.fillStyle = shade;
  ctx.fill();

  // Feathered antennae
  const feeler = lerpColor(coat.body, look.pale, 0.4);
  for (const side of [-1, 1]) {
    const curve = (t: number): Dot => [side * (0.04 + 0.34 * t), -0.3 - 0.42 * Math.sin(t * 1.5)];
    pen.line(feeler, 0.028, curve(0), curve(0.35), curve(0.7), curve(1));
    if (pixel < 24) continue;
    for (let i = 2; i < 9; i++) {
      const [x, y] = curve(i / 9);
      const long = 0.1 * Math.sin((i / 9) * Math.PI) + 0.03;
      pen.line(feeler, 0.014, [x - side * long * 0.4, y - long], [x, y], [x + side * long, y + long * 0.3]);
    }
  }
  const stripe = contrastingColor(coat.body, [coat.accent, look.pale, look.ink], 1.5);
  pen.blob(coat.body, [[0, -0.02], [0.11, 0.1], [0.1, 0.36], [0, 0.56], [-0.1, 0.36], [-0.11, 0.1]], rim * 0.8);
  if (rich) for (const y of [0.18, 0.28, 0.38]) pen.line(stripe, 0.034, [-0.08, y], [0, y + 0.03], [0.08, y]);
  const fur = lerpColor(coat.body, look.pale, 0.34);
  if (rich) {
    pen.form(fur, (c) => {
      for (let i = 0; i < 18; i++) {
        const angle = (i / 18) * TAU;
        const r = i % 2 ? 0.17 : 0.13;
        c.lineTo(Math.cos(angle) * r, -0.1 + Math.sin(angle) * r * 1.15);
      }
      c.closePath();
    }, rim * 0.7);
  } else pen.disc(fur, 0, -0.1, 0.14, 0.16);
  if (!moth.face) {
    pen.ball(coat.body, 0, -0.27, 0.085, 0.075, 0, rim * 0.7);
    if (rich) for (const side of [-1, 1]) pen.disc(look.pale, side * 0.06, -0.29, 0.03);
    return;
  }
  pen.ball(fur, 0, -0.26, 0.17, 0.145, 0, rim * 0.7);
  const [gx, gy] = [lx * 0.022, ly * 0.022];
  for (const side of [-1, 1]) {
    pen.ball(look.pale, side * 0.078, -0.28, 0.07, 0.074, 0, 0.01);
    pen.disc(look.ink, side * 0.078 + gx, -0.28 + gy, 0.045);
    pen.disc(look.pale, side * 0.078 + gx + 0.014, -0.298 + gy, 0.016);
    pen.disc(lerpColor(coat.accent, fur, 0.35), side * 0.115, -0.2, 0.03, 0.018);
    // Small hands, folded in admiration
    pen.line(coat.body, 0.045, [side * 0.1, -0.05], [side * 0.13, 0.05], [side * 0.03, 0.05]);
  }
  pen.line(look.ink, 0.016, [-0.03, -0.2], [0, -0.182], [0.03, -0.2]);
}

// ── Lamps. The light sits at (0, 0) and its glass is about one unit high. ───

type Lamp = (pen: Pen, look: Look, foot: number) => void;

const post = (pen: Pen, look: Look, from: number, foot: number) => {
  const { iron } = look;
  const lit = lerpColor(iron, look.glow, 0.4);
  pen.box(iron, -0.075, from, 0.15, foot - from);
  pen.box(iron, -0.15, from + 0.55, 0.3, 0.1, 0.04);
  pen.poly(iron, [[-0.13, foot - 1.3], [0.13, foot - 1.3], [0.2, foot - 0.2], [-0.2, foot - 0.2]]);
  pen.box(iron, -0.32, foot - 0.22, 0.64, 0.24, 0.05);
  pen.line(lit, 0.03, [-0.035, from + 0.7], [-0.035, foot - 1.35]);
  pen.line(lit, 0.03, [-0.06, foot - 1.2], [-0.1, foot - 0.3]);
};
const lantern: Lamp = (pen, look, foot) => {
  const { iron, glow, pale } = look;
  post(pen, look, 0.5, foot);
  // Arms for a ladder
  pen.line(iron, 0.07, [-0.4, 0.95], [0, 0.95], [0.4, 0.95]);
  pen.poly(glow, [[-0.3, 0.42], [-0.44, -0.4], [0.44, -0.4], [0.3, 0.42]]);
  pen.poly(lerpColor(glow, pale, 0.6), [[-0.13, 0.42], [-0.18, -0.4], [0.18, -0.4], [0.13, 0.42]], 0);
  pen.line(iron, 0.05, [-0.14, 0.42], [-0.2, -0.4]);
  pen.line(iron, 0.05, [0.14, 0.42], [0.2, -0.4]);
  pen.box(iron, -0.36, 0.4, 0.72, 0.13, 0.04);
  pen.poly(iron, [[-0.54, -0.38], [-0.3, -0.72], [-0.12, -0.8], [0.12, -0.8], [0.3, -0.72], [0.54, -0.38]]);
  pen.ball(iron, 0, -0.9, 0.09);
};
const globes: Lamp = (pen, look, foot) => {
  const { iron, glow, pale } = look;
  post(pen, look, -0.2, foot);
  for (const side of [-1, 1]) {
    pen.line(iron, 0.09, [0, 0.62], [side * 0.42, 0.7], [side * 0.62, 0.34]);
    pen.ball(glow, side * 0.62, 0, 0.32);
    pen.disc(lerpColor(glow, pale, 0.65), side * 0.62, 0.02, 0.19);
    pen.box(iron, side * 0.62 - 0.15, 0.28, 0.3, 0.1, 0.03);
  }
  pen.ball(glow, 0, -0.42, 0.38);
  pen.disc(lerpColor(glow, pale, 0.65), 0, -0.4, 0.23);
  pen.box(iron, -0.18, -0.08, 0.36, 0.12, 0.03);
};
const crook: Lamp = (pen, look, foot) => {
  const { iron, glow, pale, ink } = look;
  pen.at(0.72, 0, 1, (p) => post(p, look, 0.1, foot));
  pen.line(lerpColor(iron, ink, 0.6), 0.17, [0.72, 0.4], [0.7, -0.7], [0.36, -1.12], [0, -0.92], [0, -0.6]);
  pen.line(iron, 0.12, [0.72, 0.4], [0.7, -0.7], [0.36, -1.12], [0, -0.92], [0, -0.6]);
  pen.line(iron, 0.06, [0.7, -0.3], [0.42, -0.42], [0.36, -0.7], [0.52, -0.74]);
  pen.form(glow, (c) => c.arc(0, 0.02, 0.33, 0, Math.PI));
  pen.disc(lerpColor(glow, pale, 0.65), 0, 0.08, 0.17);
  pen.form(iron, (c) => {
    c.moveTo(-0.52, 0.06);
    c.bezierCurveTo(-0.42, -0.34, -0.16, -0.34, -0.12, -0.62);
    c.lineTo(0.12, -0.62);
    c.bezierCurveTo(0.16, -0.34, 0.42, -0.34, 0.52, 0.06);
    c.closePath();
  });
};
const paper: Lamp = (pen, look, foot) => {
  const { iron, glow, pale, ink } = look;
  pen.at(0.85, 0, 1, (p) => post(p, look, -1.1, foot));
  pen.line(iron, 0.09, [0.85, -1.02], [0.3, -1.06], [-0.1, -1.0]);
  pen.line(iron, 0.03, [0, -1.02], [0, -0.6]);
  const shape = (c: Ctx) => {
    c.moveTo(-0.2, -0.52);
    c.bezierCurveTo(-0.66, -0.36, -0.66, 0.36, -0.2, 0.52);
    c.lineTo(0.2, 0.52);
    c.bezierCurveTo(0.66, 0.36, 0.66, -0.36, 0.2, -0.52);
    c.closePath();
  };
  pen.form(glow, shape);
  pen.disc(lerpColor(glow, pale, 0.65), 0, 0, 0.3, 0.38);
  const fold = lerpColor(glow, ink, 0.32);
  for (const [y, half] of [[-0.34, 0.42], [-0.17, 0.5], [0, 0.53], [0.17, 0.5], [0.34, 0.42]]) pen.line(fold, 0.022, [-half, y], [0, y + 0.05], [half, y]);
  pen.box(iron, -0.24, -0.62, 0.48, 0.13, 0.03);
  pen.box(iron, -0.24, 0.49, 0.48, 0.11, 0.03);
  pen.line(pick(look.brights, 0), 0.06, [0, 0.62], [0.03, 0.8], [0, 0.98]);
};
const LAMPS: readonly Lamp[] = [lantern, globes, crook, paper];

// ── The sleeping town. A house stands on y = 0. ─────────────────────────────

interface House {
  wall: string;
  roof: string;
  trim: string;
  tall: number;
  wide: number;
  kind: number;
  roll: readonly number[];
  /** Window that is still lit, or -1 */
  lit: number;
}

function drawHouse(pen: Pen, look: Look, house: House) {
  const { ink, glow, pale } = look;
  const { wall, roof, trim, tall, wide, kind, roll } = house;
  const half = wide / 2;
  const peak = kind === 1 ? wide * 0.34 : kind === 2 ? wide * 1.1 : wide * 0.62;
  const fine = pen.pixel > 190;
  // Chimney
  const cx = half * (roll[0] < 0.5 ? -0.5 : 0.5);
  if (kind < 2) {
    pen.box(lerpColor(wall, ink, 0.15), cx - 0.025, -tall - peak * 0.9, 0.05, peak * 0.7);
    pen.box(trim, cx - 0.034, -tall - peak * 0.92, 0.068, 0.018);
  }
  pen.box(wall, -half, -tall, wide, tall + 0.05);
  const eaves = 0.028;
  const top: Dot[] =
    kind === 1
      ? [[-half - eaves, -tall], [-half * 0.72, -tall - peak], [half * 0.72, -tall - peak], [half + eaves, -tall]]
      : [[-half - eaves, -tall], [0, -tall - peak], [half + eaves, -tall]];
  pen.poly(roof, top);
  if (fine) {
    const tile = lerpColor(roof, ink, 0.28);
    for (let k = 1; k * 0.03 < peak; k++) {
      const t = (k * 0.03) / peak;
      const reach = kind === 1 ? mix(half, half * 0.72, t) : half * (1 - t);
      if (reach > 0.02) pen.line(tile, 0.0035, [-reach, -tall - k * 0.03], [0, -tall - k * 0.03 + 0.003], [reach, -tall - k * 0.03]);
    }
  }
  if (kind === 2) {
    // A tower with a clock and a weather vane
    pen.line(trim, 0.007, [0, -tall - peak], [0, -tall - peak - 0.07]);
    pen.ball(trim, 0, -tall - peak - 0.07, 0.01);
    pen.ball(lerpColor(wall, glow, 0.5), 0, -tall + 0.07, half * 0.48);
    pen.line(ink, 0.006, [0, -tall + 0.07], [0, -tall + 0.07 - half * 0.32]);
    pen.line(ink, 0.006, [0, -tall + 0.07], [half * 0.22, -tall + 0.085]);
  }
  const cols = Math.max(1, Math.round(wide / 0.1));
  const rows = Math.max(1, Math.floor((tall - (kind === 2 ? 0.13 : 0)) / 0.115));
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const [x, y] = [-half + ((col + 0.5) / cols) * wide, -tall + (kind === 2 ? 0.2 : 0.065) + row * 0.115];
      const lit = i === house.lit;
      if (lit) {
        pen.disc(withAlpha(glow, 0.14), x, y, 0.09);
        pen.disc(withAlpha(glow, 0.16), x, y, 0.06);
      }
      pen.box(trim, x - 0.026, y - 0.034, 0.052, 0.068, [0.026, 0.026, 0, 0], 0.003);
      pen.box(lit ? glow : lerpColor(wall, ink, 0.5), x - 0.019, y - 0.027, 0.038, 0.056, [0.019, 0.019, 0, 0], 0);
      if (!fine) continue;
      if (lit) {
        pen.line(lerpColor(glow, ink, 0.55), 0.004, [x, y - 0.026], [x, y + 0.028]);
        pen.line(lerpColor(glow, ink, 0.55), 0.004, [x - 0.018, y], [x + 0.018, y]);
      } else if (roll[1 + (i % 4)] < 0.55) {
        for (const side of [-1, 1]) pen.box(lerpColor(trim, wall, 0.3), x + side * 0.0095 - 0.009, y - 0.022, 0.018, 0.05, [0.008, 0.008, 0, 0], 0.0015);
      }
    }
  }
  // A cat sleeps on the ridge
  if (kind === 1 && fine && roll[5] < 0.6) {
    const y = -tall - peak;
    pen.blob(lerpColor(ink, pale, 0.04), [[-0.055, y], [-0.05, y - 0.028], [-0.01, y - 0.042], [0.03, y - 0.034], [0.045, y - 0.012], [0.04, y]], 0.002);
    pen.poly(lerpColor(ink, pale, 0.04), [[0.03, y - 0.03], [0.034, y - 0.056], [0.046, y - 0.042], [0.058, y - 0.052], [0.062, y - 0.018], [0.04, y - 0.006]], 0.002);
    pen.line(lerpColor(ink, pale, 0.04), 0.012, [-0.05, y - 0.01], [-0.075, y + 0.012], [-0.07, y + 0.045]);
  }
}

// ── Trails ──────────────────────────────────────────────────────────────────

type FlightKind = 'spiral' | 'rosette' | 'curls';

/**
 * A flight around the lamp at (0, 0). `t` runs from the light to the far end,
 * and every kind winds up into a tight spiral at the light.
 */
function orbit(rand: Rand, kind: FlightKind, long: number, compass: number): (t: number) => Dot {
  const [turn, way, petals, lean, wide, bend] = rolls(rand, 6);
  const dir = way < 0.5 ? 1 : -1;
  const start = turn * TAU;
  if (kind === 'spiral') {
    const turns = mix(2.4, 6.2, long);
    const reach = mix(0.17, 0.3, long) * (0.86 + wide * 0.24);
    // The long axis turns slowly, so the ovals never lie on each other.
    return (t) => {
      const angle = start + dir * turns * TAU * t;
      const far = mix(0.05, reach, t);
      const [x, y] = [far * Math.cos(angle), far * mix(0.74, 0.95, lean) * Math.sin(angle)];
      const axis = angle * 0.045 + bend * 3;
      return [x * Math.cos(axis) - y * Math.sin(axis), x * Math.sin(axis) + y * Math.cos(axis)];
    };
  }
  if (kind === 'rosette') {
    // Petals per turn: fractions close after a few turns and look like a spirograph.
    const n = [5 / 2, 7 / 3, 8 / 3, 7 / 2, 9 / 4][Math.floor(petals * 5)];
    const turns = mix(1.4, 3.6, long);
    const reach = 0.27 + wide * 0.07;
    return (t) => {
      const angle = start + dir * turns * TAU * t;
      const open = clamp((t - 0.06) / 0.2);
      const far = mix(0.05, reach, open * open * (3 - 2 * open));
      const wave = 0.5 + 0.5 * Math.cos(angle * n);
      const r = far * mix(1, 0.34 + 0.66 * wave, open);
      return [r * Math.cos(angle), r * Math.sin(angle)];
    };
  }
  const loops = Math.round(mix(2.6, 7, long) + bend);
  const reach = mix(0.26, 0.56, long) * (0.8 + wide * 0.4);
  const axis = compass + (lean - 0.5) * 0.5;
  return (t) => {
    const away = clamp((t - 0.24) / 0.76);
    const course = axis + dir * away * 0.7;
    const far = reach * away * (0.75 + 0.25 * away);
    const loop = t < 0.24 ? mix(0.045, 0.115, t / 0.24) : mix(0.115, 0.045, away ** 0.8);
    const angle = start + dir * loops * TAU * t;
    return [far * Math.cos(course) + loop * Math.cos(angle), far * Math.sin(course) + loop * Math.sin(angle)];
  };
}

function drawTrail(pen: Pen, path: (t: number) => Dot, tail: number, head: number, color: string, dusk: string, width: number) {
  const { ctx } = pen;
  const steps = Math.min(420, Math.max(90, Math.round(pen.pixel * 0.9)));
  const parts = 14;
  const at = (i: number) => path(clamp(mix(tail, head, i / steps)));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  const run = (from: number, to: number) => {
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(...at(i));
    ctx.stroke();
  };
  ctx.strokeStyle = withAlpha(color, 0.13);
  ctx.lineWidth = width * 4.2;
  run(Math.floor(steps * 0.45), steps);
  // It fades with age: the far end is thin and dim.
  for (let part = 0; part < parts; part++) {
    const age = 1 - (part + 0.5) / parts;
    ctx.strokeStyle = lerpColor(dusk, color, 0.2 + 0.8 * (1 - age) ** 0.8);
    ctx.lineWidth = Math.max(0.9 / pen.pixel, width * mix(1.1, 0.4, age));
    run(Math.floor((part / parts) * steps), Math.min(steps, Math.floor(((part + 1) / parts) * steps) + 1));
  }
}

/** What the moths of one lamp fly, the main flight first */
const FLIGHTS: readonly (readonly FlightKind[])[] = [
  ['rosette', 'curls', 'curls', 'spiral', 'curls', 'curls', 'curls'],
  ['spiral', 'curls', 'curls', 'curls', 'curls', 'rosette', 'curls'],
  ['curls', 'spiral', 'curls', 'curls', 'curls', 'curls', 'rosette'],
];

// scheme-mode: semantic — a night sky from the darkest colour, trails and wings from the strong ones, light from the yellow
export const mothLampOrbits: PatternGenerator = {
  name: 'moth-lamp-orbits',
  displayName: 'Moth Lamp Orbits',
  description:
    'Moths circle street lamps and lanterns above a sleeping town and leave long glowing loops and spirals behind them, with ten wing patterns and one very large admirer. Night, insects, light trails, spirograph.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lampSize = getParam(options, paramDefs, 'lampSize');
    const trails = getParam(options, paramDefs, 'trails');
    const moths = getParam(options, paramDefs, 'moths');
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.85;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const colors = single ? [0.95, 0.62, 0.78].map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const blue = nearestHue(colors, 225);
    const dusk = lerpColor(ink, blue, single ? 0 : night ? 0.15 : 0.42);
    // Light needs colours that are lighter than the night.
    const brights = colors.map((color) => (contrastRatio(color, dusk) < 3.4 ? lerpColor(color, pale, contrastRatio(color, dusk) < 2 ? 0.52 : 0.34) : color));
    const glow = lerpColor(nearestHue(brights, 46), pale, 0.2);
    const look: Look = { dusk, ink: lerpColor(ink, '#000000', 0.25), pale, glow, iron: lerpColor(dusk, ink, 0.55), brights };
    const [firstLamp, firstMarks, mx, my, admirerRoll, admirerSide] = rolls(place(0), 6);

    // ── Sky ──
    ctx.fillStyle = dusk;
    ctx.fillRect(0, 0, width, height);
    const cell = short * 0.12;
    for (let i = 0; i * cell < width; i++) {
      for (let k = 0; k * cell < height; k++) {
        const [u, v, size, keep] = rolls(place(1, i, k), 4);
        if (keep < 0.25) continue;
        ctx.fillStyle = lerpColor(dusk, pale, 0.25 + size * 0.4);
        ctx.beginPath();
        ctx.arc((i + u) * cell, (k + v) * cell, short * (0.0014 + size * 0.0022), 0, TAU);
        ctx.fill();
      }
    }

    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const halfX = width / 2 / unit;
    const halfY = height / 2 / unit;
    const pen = new Pen(ctx, look.ink, unit, 0.004);
    const pitch = 0.94;
    const floor = 0.44;
    const lampTall = 0.56;
    const gapX = 0.86;
    const last = Math.ceil((halfY + 0.6 - floor) / pitch);
    // The first street is the highest one whose lamps fit under the upper edge.
    const first = Math.min(0, Math.ceil((-halfY + lampTall + 0.06 - floor) / pitch));

    // Moon
    const moonX = (mx - 0.5) * halfX * 1.5;
    const moonY = -halfY + (0.12 + my * 0.05) / granularity ** 0.2;
    pen.disc(lerpColor(dusk, glow, 0.1), moonX, moonY, 0.105);
    pen.disc(lerpColor(dusk, pale, 0.62), moonX, moonY, 0.062);
    pen.disc(lerpColor(dusk, glow, 0.1), moonX + 0.026, moonY - 0.014, 0.053);

    const admirer = { x: 0, y: 0, size: 0.25 * granularity ** 0.25, far: Infinity, lamp: [0, 0] as Dot };
    const side = admirerSide < 0.5 ? -1 : 1;
    const lampsOf = (row: number) => {
      const base = row * pitch + floor;
      const [slide] = rolls(place(2, row), 1);
      const cols = Math.ceil(halfX / gapX) + 1;
      return Array.from({ length: 2 * cols + 1 }, (_, i) => {
        const own = i - cols;
        const [u, v, flip] = rolls(place(5, row, own), 3);
        const x = (own + (slide - 0.5) * 0.7 + mod(row, 2) * 0.5 + (u - 0.5) * 0.16) * gapX;
        return { x, y: base - lampTall * (0.92 + v * 0.16) * mix(1, lampSize, 0.4), own, flip: flip < 0.5 };
      }).filter(({ x }) => Math.abs(x) < halfX + 0.5);
    };
    // The large admirer hovers beside the lamp nearest to the middle, on the side with more room.
    for (let row = first; row <= last; row++) {
      for (const { x, y } of lampsOf(row)) {
        const far = Math.hypot(x, y);
        if (far >= admirer.far) continue;
        const way = Math.abs(x) > 0.12 ? -Math.sign(x) : side;
        Object.assign(admirer, { far, lamp: [x, y], x: clamp(x + way * (admirer.size * 1.5 + 0.04), Math.min(0, admirer.size * 0.85 - halfX), Math.max(0, halfX - admirer.size * 0.85)), y: y - 0.02 });
      }
    }
    for (let row = first; row <= last; row++) {
      const base = row * pitch + floor;

      // Two rows of houses: the far one pale and small, the near one in front of it
      for (const deep of [1, 0]) {
        let x = -halfX - 0.3 - place(3, row, deep)() * 0.2;
        const own = place(4, row, deep);
        for (let i = 0; x < halfX + 0.2; i++) {
          const roll = rolls(own, 11);
          const kind = roll[6] < 0.13 ? 2 : roll[6] < 0.45 ? 1 : 0;
          const wide = kind === 2 ? 0.14 : 0.18 + roll[7] * 0.16;
          const tall = (kind === 2 ? 0.34 : 0.13 + roll[8] * 0.12) + (deep ? 0.12 : 0);
          const tint = pick(brights, roll[9]);
          const wall = lerpColor(dusk, tint, deep ? 0.15 : 0.33);
          pen.at(x + wide / 2, base - (deep ? 0.02 : 0), 1, (p) =>
            drawHouse(p, look, {
              wall,
              roof: lerpColor(dusk, pick(brights, roll[10]), deep ? 0.24 : 0.5),
              trim: lerpColor(wall, pale, 0.26),
              tall,
              wide,
              kind,
              roll,
              lit: roll[3] < 0.36 ? Math.floor(roll[4] * 3) : -1,
            }),
          );
          x += wide + (deep ? 0.04 : 0.012);
        }
      }
      // Street with cobbles
      const street = lerpColor(dusk, look.ink, 0.35);
      ctx.fillStyle = street;
      ctx.fillRect(-halfX - 0.1, base, halfX * 2 + 0.2, pitch);
      ctx.fillStyle = lerpColor(street, pale, 0.1);
      ctx.fillRect(-halfX - 0.1, base, halfX * 2 + 0.2, 0.014);
      if (unit > 150) {
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          for (let i = Math.floor(-halfX / 0.06) - 1; i * 0.06 < halfX; i++) {
            const x = (i + (k % 2) * 0.5) * 0.06;
            ctx.roundRect(x, base + 0.024 + k * 0.024, 0.05, 0.017, 0.007);
          }
        }
        ctx.fillStyle = lerpColor(street, pale, 0.055);
        ctx.fill();
      }

      const size = 0.115 * lampSize;
      const lights = lampsOf(row).map(({ x, y, own, flip }) => {
        const lamp = LAMPS[mod(Math.floor(firstLamp * 4) + own + row * 2, LAMPS.length)];
        return { x, y, own, draw: () => pen.at(x, y, size, (p) => lamp(p, look, (base + 0.02 - y) / size), 0, flip, 0.03) };
      });
      for (const { x, y } of lights) {
        pen.disc(withAlpha(glow, 0.16), x, base + 0.05, 0.27, 0.045);
        const r = 0.42 * mix(1, lampSize, 0.6);
        const shine = ctx.createRadialGradient(x, y, 0, x, y, r);
        shine.addColorStop(0, withAlpha(glow, 0.72));
        shine.addColorStop(0.3, withAlpha(glow, 0.3));
        shine.addColorStop(0.65, withAlpha(glow, 0.09));
        shine.addColorStop(1, withAlpha(glow, 0));
        ctx.fillStyle = shine;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
      }
      // Moths behind the light, the lamps, then moths in front of it
      const flights = lights.flatMap(({ x, y, own }) =>
        Array.from({ length: 7 }, (_, i) => {
          const [tone, styleRoll, openRoll, endRoll, compass, sizeRoll, second] = rolls(place(7, row, own, i), 7);
          const kind = FLIGHTS[mod(own + row, FLIGHTS.length)][i];
          // Curls leave to the sides and upwards, each in its own direction.
          const path = orbit(place(6, row, own, i), kind, trails, -0.25 - ((i * 0.4 + compass * 0.25) % 1) * 2.65);
          if (i >= moths) return undefined;
          const color = pick(brights, (tone + i * 0.31) % 1);
          const goesOut = i % 3 !== 1;
          const tail = goesOut ? 0.02 : 1;
          const head = goesOut ? 0.86 + endRoll * 0.14 : 0.2 + endRoll * 0.16;
          const width = i === 0 ? 0.0105 : 0.0072 + sizeRoll * 0.002;
          const [hx, hy] = path(head);
          const [bx, by] = path(goesOut ? head - 0.012 : head + 0.012);
          const heading = Math.atan2(hy - by, hx - bx) + Math.PI / 2;
          const fore = color;
          const others = withoutColor(brights, color);
          const accent = contrastingColor(fore, [pick(others, second), pale, look.ink], 1.5);
          const coat: Coat = {
            fore,
            hind: lerpColor(pick(others, (second + 0.37) % 1), fore, 0.35),
            mark: lerpColor(fore, look.ink, 0.68),
            accent,
            body: lerpColor(color, look.ink, 0.5),
          };
          const style = Math.floor(styleRoll * 5) + i;
          const moth: Moth = {
            wings: WINGS[mod(style, WINGS.length)],
            marks: MARKS[mod(Math.floor(firstMarks * 10) + own * 3 + i * 3 + row, MARKS.length)],
            coat,
            open: 0.62 + openRoll * 0.38,
            toLight: Math.atan2(-hy, -hx) - heading,
          };
          const span = 0.066 * (0.85 + sizeRoll * 0.4) * (i === 0 ? 1.6 : 1);
          return {
            front: i % 2 === 0,
            trail: () => pen.at(x, y, 1, (p) => drawTrail(p, path, tail, head, color, dusk, width)),
            moth: () => {
              if (Math.hypot(x + hx - admirer.x, y + hy - admirer.y) > admirer.size * 0.9 + span) pen.at(x + hx, y + hy, span, (p) => drawMoth(p, look, moth), heading);
            },
          };
        }).filter((flight) => flight !== undefined),
      );
      for (const flight of flights) if (!flight.front) flight.trail();
      for (const light of lights) light.draw();
      for (const flight of flights) if (flight.front) flight.trail();
      for (const flight of flights) flight.moth();
    }

    const color = pick(brights, admirerRoll);
    const others = withoutColor(brights, color);
    const tilt = Math.sign(admirer.x - admirer.lamp[0]) * -0.16;
    pen.at(admirer.x, admirer.y, admirer.size, (p) =>
      drawMoth(p, look, {
        wings: WINGS[(admirerRoll * 7) % 1 < 0.5 ? 0 : 4],
        marks: MARKS[0],
        coat: {
          fore: color,
          hind: lerpColor(pick(others, (admirerRoll * 5) % 1), color, 0.3),
          mark: lerpColor(color, look.ink, 0.7),
          accent: contrastingColor(color, [glow, pale, look.ink], 1.5),
          body: lerpColor(color, look.ink, 0.45),
        },
        open: 1,
        toLight: Math.atan2(admirer.lamp[1] - admirer.y, admirer.lamp[0] - admirer.x) - tilt,
        face: true,
      }), tilt);
    ctx.restore();
  },
};
