import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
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
import {
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  pictureTest,
  tossLayout,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sweetSize', label: 'Sweet Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'seasonMix', label: 'Mix of Seasons', min: 0.15, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'trays', label: 'Lacquer Trays', min: 0.5, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Shape = (ctx: Ctx) => void;
const TAU = Math.PI * 2;

interface Dough {
  cream: string;
  pink: string;
  red: string;
  green: string;
  leaf: string;
  bean: string;
  gold: string;
  toast: string;
  violet: string;
  sky: string;
  dark: string;
}

const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Shape => (c) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const slab = (x: number, y: number, w: number, h: number, r: number): Shape => (c) => c.roundRect(x, y, w, h, r);
const curve = (start: readonly [number, number], ...segments: readonly (readonly number[])[]): Shape => (c) => {
  c.moveTo(...start);
  for (const s of segments) {
    if (s.length === 6) c.bezierCurveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
    else if (s.length === 4) c.quadraticCurveTo(s[0], s[1], s[2], s[3]);
    else c.lineTo(s[0], s[1]);
  }
  c.closePath();
};

/** Draws one sweet inside a circle of radius 1: soft matte dough, pressed lines and a little blush. */
class Maker {
  constructor(
    readonly ctx: Ctx,
    readonly c: Dough,
    /** One screen pixel in drawing units */
    readonly pixel: number,
    readonly own: Rand,
  ) {}

  fill(color: string, shape: Shape) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    shape(this.ctx);
    this.ctx.fill();
  }

  line(color: string, wide: number, shape: Shape) {
    if (this.pixel > wide * 2.2) return;
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.pixel);
    this.ctx.beginPath();
    shape(this.ctx);
    this.ctx.stroke();
  }

  shadow(shape: Shape, drop = 0.09) {
    this.ctx.save();
    this.ctx.translate(drop * 0.5, drop);
    this.fill(withAlpha('#000000', 0.26), shape);
    this.ctx.restore();
  }

  /** Body with a lit side and, if given, a blush of a second colour around `at` */
  dough(shape: Shape, color: string, blush?: string, at: readonly [number, number, number] = [0, 0, 0.8]) {
    const { ctx, pixel } = this;
    this.shadow(shape);
    this.fill(this.deep(color, 0.13), shape);
    if (pixel > 0.2) return;
    ctx.save();
    ctx.beginPath();
    shape(ctx);
    ctx.clip();
    this.fill(color, oval(-0.07, -0.1, 1.06, 1.0));
    if (blush) {
      const [x, y, r] = at;
      const tint = ctx.createRadialGradient(x, y, 0, x, y, r);
      tint.addColorStop(0, withAlpha(blush, 0.85));
      tint.addColorStop(0.5, withAlpha(blush, 0.38));
      tint.addColorStop(1, withAlpha(blush, 0));
      ctx.fillStyle = tint;
      ctx.fillRect(-1.6, -1.6, 3.2, 3.2);
    }
    ctx.restore();
  }

  deep(color: string, share: number) {
    return lerpColor(color, this.c.dark, share);
  }

  pale(color: string, share: number) {
    return lerpColor(color, this.c.cream, share);
  }

  shine(x: number, y: number, r: number, turn = -0.6) {
    this.fill(withAlpha(this.c.cream, 0.5), oval(x, y, r, r * 0.42, turn));
  }
}

type Sweet = (m: Maker) => void;

/** Round flower outline with `count` petals; `notch` cuts the tip of each petal. */
const petals = (count: number, inner: number, notch = 0): Shape => (c) => {
  const step = TAU / count;
  for (let i = 0; i < count; i++) {
    const a = i * step - TAU / 4;
    const at = (turn: number, r: number): [number, number] => [Math.cos(a + turn * step) * r, Math.sin(a + turn * step) * r];
    if (i === 0) c.moveTo(...at(-0.5, inner));
    if (notch > 0) {
      c.bezierCurveTo(...at(-0.58, inner + 0.26), ...at(-0.3, 1.04), ...at(-0.1, 0.98));
      c.lineTo(...at(0, 0.98 - notch));
      c.lineTo(...at(0.1, 0.98));
      c.bezierCurveTo(...at(0.3, 1.04), ...at(0.58, inner + 0.26), ...at(0.5, inner));
    } else {
      c.bezierCurveTo(...at(-0.45, 1.06), ...at(0.45, 1.06), ...at(0.5, inner));
    }
  }
  c.closePath();
};

const spokes = (count: number, from: number, to: number, shift = 0): Shape => (c) => {
  for (let i = 0; i < count; i++) {
    const a = ((i + shift) / count) * TAU - TAU / 4;
    c.moveTo(Math.cos(a) * from, Math.sin(a) * from);
    c.lineTo(Math.cos(a) * to, Math.sin(a) * to);
  }
};

const cherryBlossom: Sweet = (m) => {
  const { pink, red, gold } = m.c;
  m.dough(petals(5, 0.5, 0.14), m.pale(pink, 0.45), pink, [0, 0, 0.85]);
  m.line(m.deep(pink, 0.22), 0.045, spokes(5, 0.16, 0.5, 0.5));
  m.line(m.deep(pink, 0.12), 0.04, spokes(5, 0.36, 0.72));
  m.fill(red, oval(0, 0, 0.13));
  for (let i = 0; i < 5; i++) m.fill(gold, oval(Math.cos((i / 5) * TAU + 0.3) * 0.21, Math.sin((i / 5) * TAU + 0.3) * 0.21, 0.05));
};

const chrysanthemum: Sweet = (m) => {
  const { violet, cream, gold } = m.c;
  const base = m.own() < 0.5 ? violet : gold;
  m.dough(petals(16, 0.88), m.pale(base, 0.58), base, [0, 0, 0.95]);
  m.line(m.deep(base, 0.18), 0.04, spokes(16, 0.24, 0.84, 0.5));
  m.line(m.deep(base, 0.18), 0.035, (c) => {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU - TAU / 4;
      c.moveTo(Math.cos(a - 0.17) * 0.58, Math.sin(a - 0.17) * 0.58);
      c.quadraticCurveTo(Math.cos(a) * 0.72, Math.sin(a) * 0.72, Math.cos(a + 0.17) * 0.58, Math.sin(a + 0.17) * 0.58);
    }
  });
  m.fill(base === gold ? cream : gold, oval(0, 0, 0.17));
  m.line(m.deep(gold, 0.3), 0.03, spokes(6, 0, 0.13));
};

const mapleLeaf: Sweet = (m) => {
  const { red, gold, toast } = m.c;
  const lobes = [0, 0.86, -0.86, 1.62, -1.62, 2.3, -2.3];
  const long = [1, 0.96, 0.96, 0.86, 0.86, 0.56, 0.56];
  const sorted = lobes.map((a, i) => ({ a, r: long[i] })).sort((p, q) => p.a - q.a);
  const shape: Shape = (c) => {
    c.moveTo(0, 0.42);
    sorted.forEach(({ a, r }, i) => {
      const dir = (turn: number, far: number): [number, number] => [Math.sin(a + turn) * far, -Math.cos(a + turn) * far + 0.08];
      c.quadraticCurveTo(...dir(-0.3, r * 0.72), ...dir(-0.03, r));
      c.quadraticCurveTo(...dir(0.3, r * 0.72), ...(i === sorted.length - 1 ? ([0, 0.42] as [number, number]) : dir((sorted[i + 1].a - a) / 2, 0.44)));
    });
    c.closePath();
  };
  m.dough(shape, gold, red, [0.2, -0.45, 1.3]);
  m.line(m.deep(red, 0.25), 0.045, (c) => {
    for (const { a, r } of sorted) {
      c.moveTo(0, 0.3);
      c.lineTo(Math.sin(a) * r * 0.78, -Math.cos(a) * r * 0.78 + 0.08);
    }
  });
  m.line(m.deep(toast, 0.2), 0.08, (c) => {
    c.moveTo(0, 0.36);
    c.quadraticCurveTo(0.04, 0.6, -0.06, 0.8);
  });
};

const camellia: Sweet = (m) => {
  const { red, leaf, gold, cream } = m.c;
  m.dough(curve([0.42, 0.42], [1.02, 0.42, 1.12, 0.86], [0.74, 1.02, 0.36, 0.7]), leaf);
  m.dough(oval(0, 0, 0.88, 0.84), red);
  const pressed = m.deep(red, 0.32);
  m.line(pressed, 0.05, (c) => {
    c.moveTo(-0.86, -0.1);
    c.quadraticCurveTo(-0.3, -0.62, 0.24, -0.8);
    c.moveTo(0.24, -0.8);
    c.quadraticCurveTo(0.42, -0.2, 0.86, 0.1);
    c.moveTo(-0.86, -0.1);
    c.quadraticCurveTo(-0.4, 0.3, -0.34, 0.76);
    c.moveTo(0.86, 0.1);
    c.quadraticCurveTo(0.3, 0.36, -0.34, 0.76);
  });
  m.fill(cream, oval(0, 0.0, 0.29));
  m.fill(gold, oval(0, 0, 0.2));
  m.line(m.deep(gold, 0.35), 0.035, spokes(8, 0.03, 0.17));
};

const yokan: Sweet = (m) => {
  const { bean, green, cream, gold } = m.c;
  const body: Shape = (c) => c.roundRect(-0.94, -0.5, 1.88, 1.06, 0.06);
  m.shadow(body, 0.12);
  const layered = m.own() < 0.6;
  // Top face, then the cut front with its layers
  m.fill(m.pale(bean, 0.12), slab(-0.94, -0.5, 1.88, 0.62, 0.06));
  m.fill(bean, (c) => c.rect(-0.94, 0.06, 1.88, 0.18));
  m.fill(layered ? green : bean, (c) => c.rect(-0.94, 0.22, 1.88, 0.18));
  m.fill(layered ? cream : m.deep(bean, 0.2), (c) => c.roundRect(-0.94, 0.38, 1.88, 0.18, 0.05));
  for (const [x, y] of [[-0.62, 0.22], [-0.1, 0.27], [0.46, 0.2]]) m.fill(gold, oval(x, y, 0.13, 0.085, 0.3));
  m.fill(withAlpha(cream, 0.34), curve([-0.78, -0.38], [0.3, -0.38], [0.1, -0.24], [-0.78, -0.24]));
  for (const x of [0.42, 0.62]) m.fill(gold, oval(x, -0.2, 0.05));
  m.line(m.deep(bean, 0.4), 0.03, (c) => {
    c.moveTo(-0.94, 0.06);
    c.lineTo(0.94, 0.06);
  });
};

const stick = (m: Maker) => {
  m.fill(m.deep(m.c.gold, 0.18), (c) => c.roundRect(-1.0, -0.035, 2.12, 0.08, 0.03));
};
const flowerDango: Sweet = (m) => {
  const { pink, cream, green } = m.c;
  stick(m);
  for (const [x, color] of [[-0.6, green], [-0.02, cream], [0.56, m.pale(pink, 0.25)]] as const) {
    m.dough(oval(x, 0, 0.35, 0.34), color);
    m.shine(x - 0.12, -0.15, 0.1);
  }
};
const glazedDango: Sweet = (m) => {
  const { toast, gold, cream } = m.c;
  stick(m);
  for (const x of [-0.66, -0.12, 0.42]) {
    m.dough(oval(x, 0, 0.32, 0.32), cream);
    m.fill(lerpColor(toast, gold, 0.25), curve([x - 0.3, 0.02], [x - 0.3, -0.36, x + 0.3, -0.36, x + 0.3, 0.02], [x + 0.24, 0.22, x + 0.14, 0.06], [x + 0.02, 0.32, x - 0.1, 0.08], [x - 0.22, 0.2, x - 0.3, 0.02]));
    m.shine(x - 0.1, -0.15, 0.1);
  }
};

const taiyaki: Sweet = (m) => {
  const { toast, bean, dark } = m.c;
  const body = curve(
    [-0.98, 0.06],
    [-0.86, -0.42, -0.34, -0.62, 0.1, -0.5],
    [0.36, -0.44, 0.5, -0.24, 0.62, -0.18],
    [0.78, -0.5, 1.04, -0.52],
    [0.9, -0.1, 0.92, 0.08],
    [0.94, 0.34, 1.06, 0.56],
    [0.76, 0.5, 0.6, 0.24],
    [0.4, 0.46, 0.14, 0.52],
    [-0.4, 0.66, -0.9, 0.46, -0.98, 0.06],
  );
  m.shadow(body);
  m.fill(m.deep(toast, 0.24), body);
  m.ctx.save();
  m.ctx.translate(-0.02, -0.01);
  m.ctx.scale(0.91, 0.87);
  m.fill(toast, body);
  m.ctx.restore();
  const pressed = m.deep(toast, 0.4);
  m.line(pressed, 0.05, (c) => {
    c.arc(-1.02, 0, 0.58, -0.72, 0.8);
    for (let col = 0; col < 4; col++) {
      for (let row = -1; row <= 1; row++) {
        const [x, y] = [-0.26 + col * 0.23, row * 0.25 + (col % 2) * 0.12 - 0.04];
        if (Math.abs(y) > 0.36 - col * 0.04) continue;
        c.moveTo(x, y - 0.11);
        c.arc(x - 0.02, y, 0.11, -1.4, 1.4);
      }
    }
    for (const y of [-0.24, 0.02, 0.28]) {
      c.moveTo(0.7, y * 0.5);
      c.lineTo(0.88, y);
    }
  });
  m.fill(m.pale(toast, 0.35), oval(-0.7, -0.12, 0.1));
  m.fill(dark, oval(-0.7, -0.12, 0.06));
  m.fill(bean, oval(-0.93, 0.1, 0.08, 0.05));
  m.fill(m.deep(toast, 0.12), curve([-0.18, 0.18], [0.02, 0.1, 0.1, 0.28], [-0.02, 0.4, -0.22, 0.34]));
};

const leafVeins = (m: Maker, color: string, x0: number, x1: number, y: number, high: number) =>
  m.line(color, 0.035, (c) => {
    c.moveTo(x0, y);
    c.lineTo(x1, y);
    for (let i = 1; i < 6; i++) {
      const x = x0 + ((x1 - x0) * i) / 6;
      const reach = high * Math.sin((i / 6) * Math.PI) * 0.75;
      c.moveTo(x, y);
      c.lineTo(x + 0.14, y - reach);
      c.moveTo(x, y);
      c.lineTo(x + 0.14, y + reach);
    }
  });

const cherryLeafMochi: Sweet = (m) => {
  const { pink, leaf } = m.c;
  m.dough(oval(0, 0, 0.94, 0.58), m.pale(pink, 0.22), pink, [0.5, 0.3, 0.8]);
  if (m.pixel < 0.08) for (let i = 0; i < 26; i++) m.fill(withAlpha(m.c.cream, 0.55), oval((m.own() - 0.5) * 1.6, (m.own() - 0.5) * 0.8, 0.045, 0.03, m.own() * 3));
  const wrap = curve([-0.62, -0.02], [-0.5, -0.72, 0.14, -0.86, 0.66, -0.3], [0.6, 0.02, 0.62, 0.36], [0.1, 0.82, -0.5, 0.66, -0.62, -0.02]);
  m.dough(wrap, leaf);
  leafVeins(m, m.pale(leaf, 0.35), -0.56, 0.6, 0.02, 0.52);
};

const oakLeafMochi: Sweet = (m) => {
  const { cream, leaf } = m.c;
  m.dough(oval(0, -0.12, 0.84, 0.6), cream);
  // Leaf folded over from below, with a lobed edge
  const lobed: Shape = (c) => {
    c.moveTo(-0.98, 0.02);
    for (let i = 0; i < 6; i++) {
      const x = -0.98 + (i + 1) * 0.327;
      c.quadraticCurveTo(x - 0.16, -0.3 - 0.16 * Math.sin(((i + 0.5) / 6) * Math.PI), x, 0.02 - 0.14 * Math.sin(((i + 1) / 6) * Math.PI));
    }
    c.bezierCurveTo(0.96, 0.62, 0.42, 0.84, 0, 0.82);
    c.bezierCurveTo(-0.42, 0.84, -0.96, 0.62, -0.98, 0.02);
    c.closePath();
  };
  m.dough(lobed, leaf);
  m.line(m.pale(leaf, 0.35), 0.04, (c) => {
    c.moveTo(0, 0.8);
    c.lineTo(0, -0.12);
    for (const x of [-0.72, -0.4, 0.4, 0.72]) {
      c.moveTo(x * 0.3, 0.78);
      c.quadraticCurveTo(x * 0.7, 0.4, x, 0.04);
    }
  });
};

const dorayaki: Sweet = (m) => {
  const { toast, bean, gold } = m.c;
  m.dough(oval(0.06, 0.16, 0.88, 0.76), m.pale(gold, 0.35));
  m.fill(bean, oval(0.03, 0.09, 0.85, 0.74));
  m.fill(m.pale(gold, 0.35), oval(-0.02, -0.04, 0.9, 0.78));
  m.fill(toast, oval(-0.02, -0.05, 0.8, 0.68));
  m.fill(lerpColor(toast, gold, 0.24), oval(-0.1, -0.13, 0.62, 0.5));
  m.shine(-0.36, -0.36, 0.2);
};

const strawberryMochi: Sweet = (m) => {
  const { cream, red, bean, green, gold } = m.c;
  m.dough(oval(0, 0.1, 0.92, 0.8), cream, m.c.pink, [0.4, 0.6, 0.8]);
  m.fill(bean, oval(0, -0.04, 0.58, 0.44));
  m.dough(curve([0, 0.34], [-0.4, 0.2, -0.56, -0.24, -0.38, -0.5], [-0.2, -0.7, 0.2, -0.7, 0.38, -0.5], [0.56, -0.24, 0.4, 0.2, 0, 0.34]), red);
  if (m.pixel < 0.1) for (const [x, y] of [[-0.2, -0.32], [0.04, -0.4], [0.24, -0.28], [-0.1, -0.1], [0.14, -0.06], [0, 0.12]]) m.fill(m.pale(gold, 0.3), oval(x, y, 0.028, 0.045));
  m.fill(green, petalsAt(0, -0.6, 0.2));
};
const petalsAt = (x: number, y: number, r: number): Shape => (c) => {
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + 0.3;
    c.moveTo(x, y);
    c.quadraticCurveTo(x + Math.cos(a - 0.5) * r, y + Math.sin(a - 0.5) * r, x + Math.cos(a) * r * 1.5, y + Math.sin(a) * r * 1.1);
    c.quadraticCurveTo(x + Math.cos(a + 0.5) * r, y + Math.sin(a + 0.5) * r, x, y);
  }
};

const waferPlum: Sweet = (m) => {
  const { toast, cream } = m.c;
  const wafer = lerpColor(m.pale(toast, 0.62), cream, 0.1);
  const plum: Shape = (c) => {
    for (let i = 0; i < 5; i++) oval(Math.cos((i / 5) * TAU - TAU / 4) * 0.5, Math.sin((i / 5) * TAU - TAU / 4) * 0.5, 0.44)(c);
    oval(0, 0, 0.5)(c);
  };
  m.dough(plum, wafer);
  m.ctx.save();
  m.ctx.scale(0.78, 0.78);
  m.fill(m.deep(wafer, 0.1), plum);
  m.ctx.restore();
  m.line(m.deep(toast, 0.1), 0.05, (c) => {
    c.moveTo(0.16, 0);
    c.arc(0, 0, 0.16, 0, TAU);
    spokes(5, 0.2, 0.52)(c);
  });
  m.fill(m.deep(toast, 0.05), oval(0, 0, 0.08));
};

const beanTriangle: Sweet = (m) => {
  const { bean, cream } = m.c;
  const top = curve([0, -0.82], [0.06, -0.8], [0.94, 0.34], [0.9, 0.42], [-0.9, 0.42], [-0.94, 0.34], [-0.06, -0.8]);
  m.shadow((c) => curve([0, -0.82], [0.94, 0.4], [0.94, 0.72], [-0.94, 0.72], [-0.94, 0.4])(c), 0.1);
  m.fill(m.deep(cream, 0.1), (c) => c.roundRect(-0.93, 0.32, 1.86, 0.4, 0.06));
  m.fill(cream, (c) => c.roundRect(-0.93, 0.44, 1.86, 0.2, 0.02));
  m.fill(m.deep(cream, 0.04), top);
  for (let row = 0; row < 5; row++) {
    const y = -0.5 + row * 0.2;
    const count = row + 1 + (row > 1 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const x = (i - (count - 1) / 2) * 0.27 + (m.own() - 0.5) * 0.06;
      m.fill(i % 3 === 1 ? m.pale(bean, 0.2) : bean, oval(x, y + (m.own() - 0.5) * 0.06, 0.125, 0.085, (m.own() - 0.5) * 1.6));
    }
  }
};

const goldfishJelly: Sweet = (m) => {
  const { sky, red, cream, leaf } = m.c;
  m.dough(oval(0, 0, 0.92, 0.88), m.pale(sky, 0.55), sky, [0.3, 0.5, 0.95]);
  m.line(m.pale(sky, 0.85), 0.05, (c) => {
    c.arc(0, 0, 0.74, 2.6, 4.4);
    c.moveTo(0.28, 0.6);
    c.arc(0, 0, 0.66, 1.1, 0.2, true);
  });
  m.fill(red, curve([-0.5, 0.0], [-0.34, -0.26, 0.02, -0.24, 0.16, -0.02], [0.36, -0.34, 0.6, -0.26], [0.42, 0.0, 0.58, 0.24], [0.34, 0.26, 0.16, 0.04], [0.0, 0.24, -0.34, 0.22, -0.5, 0.0]));
  m.fill(m.pale(red, 0.4), oval(-0.12, 0.04, 0.16, 0.07));
  m.fill(leaf, oval(0.26, -0.52, 0.15, 0.1, 0.4));
  m.fill(leaf, oval(-0.36, 0.5, 0.12, 0.08, -0.5));
  m.fill(m.c.dark, oval(-0.36, -0.03, 0.035));
  m.fill(withAlpha(cream, 0.7), oval(-0.42, -0.52, 0.18, 0.08, -0.7));
};

const hydrangea: Sweet = (m) => {
  const { violet, sky, pink, leaf } = m.c;
  m.dough(curve([0.3, 0.5], [0.8, 0.3, 1.12, 0.62], [0.9, 1.0, 0.4, 0.86]), leaf);
  m.dough(oval(0, 0, 0.84, 0.82), m.deep(violet, 0.1));
  const count = m.pixel > 0.1 ? 14 : 34;
  for (let i = 0; i < count; i++) {
    const r = Math.sqrt((i + 0.5) / count) * 0.78;
    const a = i * 2.4;
    const tone = [m.pale(violet, 0.35), m.pale(sky, 0.35), m.pale(pink, 0.4), m.pale(violet, 0.62)][i % 4];
    m.ctx.save();
    m.ctx.translate(Math.cos(a) * r, Math.sin(a) * r);
    m.ctx.rotate(a * 1.7);
    const s = count < 20 ? 0.17 : 0.115;
    m.fill(tone, slab(-s, -s, s * 2, s * 2, s * 0.35));
    if (m.pixel < 0.06) m.fill(withAlpha(m.c.cream, 0.4), slab(-s * 0.7, -s * 0.7, s * 0.9, s * 0.5, s * 0.2));
    m.ctx.restore();
  }
};

const powderedCubes: Sweet = (m) => {
  const { gold, toast } = m.c;
  const powder = m.pale(lerpColor(gold, toast, 0.3), 0.3);
  m.fill(withAlpha(powder, 0.5), oval(0, 0.1, 1.0, 0.78));
  for (const [x, y, turn] of [[-0.42, -0.32, 0.2], [0.34, -0.36, -0.3], [-0.5, 0.34, -0.15], [0.46, 0.3, 0.35], [0, 0.02, 0.1]]) {
    m.ctx.save();
    m.ctx.translate(x, y);
    m.ctx.rotate(turn);
    m.shadow(slab(-0.3, -0.27, 0.6, 0.54, 0.16), 0.08);
    m.fill(m.deep(powder, 0.16), slab(-0.3, -0.27, 0.6, 0.54, 0.16));
    m.fill(powder, slab(-0.3, -0.29, 0.58, 0.45, 0.15));
    m.ctx.restore();
  }
  if (m.pixel < 0.07) for (let i = 0; i < 34; i++) m.fill(m.deep(powder, 0.3), oval((m.own() - 0.5) * 1.6, (m.own() - 0.5) * 1.3, 0.022));
};

const snowRabbit: Sweet = (m) => {
  const { cream, pink, red, toast } = m.c;
  m.dough(curve([-0.94, 0.16], [-0.98, -0.5, -0.36, -0.66, 0.08, -0.62], [0.66, -0.58, 0.98, -0.2, 0.94, 0.2], [0.88, 0.66, 0.3, 0.64, 0, 0.64], [-0.4, 0.64, -0.9, 0.62, -0.94, 0.16]), cream, pink, [-0.6, 0.36, 0.42]);
  m.line(lerpColor(toast, pink, 0.3), 0.13, (c) => {
    c.moveTo(-0.46, -0.32);
    c.quadraticCurveTo(-0.02, -0.52, 0.34, -0.36);
    c.moveTo(-0.38, -0.12);
    c.quadraticCurveTo(0.08, -0.26, 0.42, -0.1);
  });
  m.fill(red, oval(-0.66, -0.04, 0.075));
};

const chestnutTwist: Sweet = (m) => {
  const { gold, toast } = m.c;
  m.dough(curve([0, -0.94], [0.2, -0.6, 0.94, -0.36, 0.9, 0.3], [0.86, 0.86, -0.86, 0.86, -0.9, 0.3], [-0.94, -0.36, -0.2, -0.6, 0, -0.94]), m.pale(gold, 0.18), toast, [0, -0.8, 0.8]);
  m.line(m.deep(gold, 0.24), 0.05, (c) => {
    for (const x of [-0.72, -0.4, 0, 0.4, 0.72]) {
      c.moveTo(0, -0.86);
      c.bezierCurveTo(x * 0.3, -0.5, x * 1.2, -0.3, x, 0.42 - Math.abs(x) * 0.2);
    }
  });
};

const threadBall: Sweet = (m) => {
  const { red, cream, gold, sky } = m.c;
  const base = m.own() < 0.5 ? red : sky;
  m.dough(oval(0, 0, 0.9, 0.9), base);
  m.line(m.pale(gold, 0.2), 0.075, (c) => {
    for (let i = 0; i < 3; i++) {
      const turn = (i / 3) * Math.PI;
      c.moveTo(Math.cos(turn) * 0.88, Math.sin(turn) * 0.88);
      c.ellipse(0, 0, 0.88, 0.3, turn, 0, TAU);
    }
  });
  m.line(cream, 0.05, (c) => {
    for (let i = 0; i < 3; i++) {
      const turn = ((i + 0.5) / 3) * Math.PI;
      c.moveTo(Math.cos(turn) * 0.88, Math.sin(turn) * 0.88);
      c.ellipse(0, 0, 0.88, 0.14, turn, 0, TAU);
    }
  });
  m.fill(cream, oval(0, 0, 0.13));
};

const riceDumplings: Sweet = (m) => {
  const { bean, gold, green } = m.c;
  for (const [x, y, color] of [[-0.42, -0.24, bean], [0.44, -0.18, m.pale(gold, 0.2)], [0.02, 0.4, m.own() < 0.5 ? m.pale(green, 0.2) : bean]] as const) {
    m.dough(oval(x, y, 0.5, 0.4), color);
    if (m.pixel < 0.07) for (let i = 0; i < 12; i++) m.fill(m.deep(color, 0.25), oval(x + (m.own() - 0.5) * 0.7, y + (m.own() - 0.5) * 0.5, 0.05, 0.034, m.own() * 3));
    m.shine(x - 0.2, y - 0.18, 0.1);
  }
};

/** Spring, summer, autumn and winter, then what is sold all year */
const SEASONS: readonly (readonly Sweet[])[] = [
  [cherryBlossom, flowerDango, cherryLeafMochi, oakLeafMochi],
  [goldfishJelly, beanTriangle, hydrangea, powderedCubes],
  [mapleLeaf, chrysanthemum, chestnutTwist, riceDumplings],
  [camellia, strawberryMochi, snowRabbit, threadBall],
];
const ALL_YEAR: readonly Sweet[] = [yokan, taiyaki, dorayaki, waferPlum, glazedDango];

// ── Trays: outline inside a circle of radius 1, and the places for sweets ───

interface Tray {
  shape: Shape;
  /** x, y and turn of each sweet, first the ones that are always there */
  places: readonly (readonly [number, number, number])[];
  /** Sweets on narrow trays are a little smaller */
  fit: number;
  /** Free spot for the wooden pick: x, y, turn */
  pick: readonly [number, number, number];
}
const TRAYS: readonly Tray[] = [
  { shape: slab(-0.97, -0.44, 1.94, 0.88, 0.09), places: [[-0.62, -0.03, 0], [0.62, -0.03, -0.1], [0, -0.03, 0.1]], fit: 0.84, pick: [0.31, 0.34, 0.02] },
  { shape: oval(0, 0, 0.93), places: [[-0.4, -0.27, 0.1], [0.4, -0.2, -0.2], [-0.12, 0.47, 0.15]], fit: 1, pick: [0.52, 0.42, -0.9] },
  { shape: slab(-0.72, -0.72, 1.44, 1.44, 0.16), places: [[-0.34, -0.33, 0], [0.34, 0.34, 0], [0.35, -0.34, 0.2]], fit: 0.96, pick: [-0.32, 0.36, -0.75] },
  { shape: (c) => {
    c.moveTo(-0.94, 0.42);
    c.arc(0, 0.42, 0.94, Math.PI, 0);
    c.quadraticCurveTo(0.94, 0.56, 0.8, 0.56);
    c.lineTo(-0.8, 0.56);
    c.quadraticCurveTo(-0.94, 0.56, -0.94, 0.42);
    c.closePath();
  }, places: [[-0.45, 0.12, 0], [0.45, 0.1, 0.1], [0, -0.24, 0]], fit: 0.92, pick: [0, 0.44, 0.03] },
  { shape: curve([-0.98, 0.1], [-0.8, -0.46, -0.1, -0.76, 0.5, -0.46], [0.78, -0.32, 0.86, -0.2, 0.99, -0.22], [0.92, 0.0, 0.82, 0.3, 0.5, 0.46], [0.0, 0.7, -0.7, 0.56, -0.98, 0.1]), places: [[-0.36, 0.02, 0.05], [0.36, -0.04, -0.1]], fit: 1.04, pick: [0.04, 0.44, -0.08] },
];
const LEAF_DISH = 4;

// scheme-mode: semantic — bg table cloth, dark and red lacquer for trays, hues picked by role (blossom, leaf, bean, toast) for sweets
export const wagashiSweetsTray: PatternGenerator = {
  name: 'wagashi-sweets-tray',
  displayName: 'Wagashi Sweets Tray',
  description:
    'Japanese tea-time sweets on lacquer trays: blossom and maple nerikiri, layered yokan, dango on sticks, taiyaki, leaf-wrapped mochi, dorayaki and bowls of whisked matcha. Seasonal, soft and calm.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sweetSize = getParam(options, paramDefs, 'sweetSize');
    const seasonMix = getParam(options, paramDefs, 'seasonMix');
    const trayShare = getParam(options, paramDefs, 'trays');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    // ── Colours by role
    const all = [bg, ...fgColors];
    const depth = (color: string) => contrastRatio(color, '#000000');
    const dark = all.reduce((best, color) => (depth(color) < depth(best) ? color : best));
    const light = all.reduce((best, color) => (depth(color) > depth(best) ? color : best));
    const hues = withoutColor(withoutColor(all, dark), light);
    // Without different hues the roles are told apart by tone alone: greys, one hue or one colour.
    const tones = hues.filter((color) => hexToRgb(color).some((v, _, rgb) => Math.max(...rgb) - v >= 40)).map((color) => rgbToHsl(...hexToRgb(color)).h);
    const away = (h: number) => Math.abs(((h - tones[0] + 540) % 360) - 180);
    const single = tones.length === 0 || tones.every((h) => away(h) < 28);
    const warm = hasWarmth(all);
    const soft = (hue: number, tint: number, mono: number) => (single ? lerpColor(light, dark, mono) : lerpColor(nearestHue(hues, hue), light, tint));
    const cream = lerpColor(light, '#ffffff', 0.35);
    const red = soft(4, 0.12, 0.5);
    const toast = lerpColor(soft(30, 0.12, 0.42), dark, single ? 0 : warm ? 0.14 : 0.05);
    const dough: Dough = {
      cream,
      pink: soft(350, 0.42, 0.24),
      red,
      green: soft(110, 0.42, 0.3),
      leaf: soft(130, 0.08, 0.55),
      bean: lerpColor(single ? lerpColor(light, dark, 0.8) : nearestHue(hues, 5), dark, single ? 0 : 0.58),
      gold: soft(44, 0.24, 0.2),
      toast,
      violet: soft(300, 0.3, 0.36),
      sky: soft(205, 0.32, 0.3),
      dark: lerpColor(dark, '#000000', 0.1),
    };
    const night = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    // Lacquer has to stand out from the cloth and leave the sweets lighter than itself.
    const black = night ? lerpColor(dark, light, 0.17) : lerpColor(dark, '#000000', 0.12);
    const vermilion = single ? lerpColor(dark, light, night ? 0.3 : 0.16) : lerpColor(nearestHue(hues, 4), dark, night ? 0.5 : 0.3);
    const wood = single ? lerpColor(dark, light, night ? 0.42 : 0.72) : lerpColor(nearestHue(hues, 34), night ? dark : light, 0.52);
    const glazed = single ? lerpColor(dark, light, night ? 0.24 : 0.62) : lerpColor(nearestHue(hues, 150), night ? dark : light, night ? 0.52 : 0.46);
    const lacquers = [black, vermilion, black, vermilion, wood];

    const unit = Math.min(width, height) / granularity;

    // ── Bands of mist, tone on tone, on the cloth
    const inPicture = pictureTest({ width, height }, { unit });
    const mist = [lerpColor(bg, night ? light : dough.pink, night ? 0.045 : 0.16), lerpColor(bg, night ? light : dough.gold, night ? 0.03 : 0.13)];
    const [stepX, stepY] = [1.05, 0.34];
    const [nx, ny] = [Math.ceil(width / unit / 2 / stepX) + 1, Math.ceil(height / unit / 2 / stepY) + 1];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (let cy = -ny; cy <= ny; cy++) {
      for (let cx = -nx; cx <= nx; cx++) {
        const own = place(1, cx, cy);
        const [x, y] = [(cx + (cy & 1) * 0.5 + (own() - 0.5) * 0.4) * stepX, (cy + (own() - 0.5) * 0.3) * stepY];
        if (own() > 0.62 || !inPicture(x, y, 0.6)) continue;
        ctx.fillStyle = mist[(cx + cy) & 1];
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
          const [w, dx] = [0.36 + own() * 0.4, (own() - 0.5) * 0.36];
          ctx.roundRect(x + dx - w / 2, y + i * 0.05, w, 0.052, 0.026);
        }
        ctx.fill();
      }
    }
    ctx.restore();

    // ── What is served
    const home = Math.floor(whole() * 4);
    const dealer = whole() * 4;
    const chooseSweet = (roll: number, which: number, count: number): Sweet => {
      // Every third sweet or so is one that is sold all year
      if ((count + Math.floor(dealer)) % 3 === 0) return ALL_YEAR[Math.floor(which * ALL_YEAR.length)];
      const season = SEASONS[(home + Math.floor(roll * (1 + 3 * seasonMix))) % 4];
      return season[Math.floor(which * season.length)];
    };
    const serve = (sweet: Sweet, x: number, y: number, r: number, turn: number, own: Rand) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(r, r);
      sweet(new Maker(ctx, dough, 1 / r, own));
      ctx.restore();
    };
    const spread = (color: string, drop: number, shape: Shape) => {
      ctx.save();
      ctx.translate(drop * 0.45, drop);
      ctx.fillStyle = withAlpha('#000000', night ? 0.36 : 0.18);
      ctx.beginPath();
      shape(ctx);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.beginPath();
      shape(ctx);
      ctx.fill();
    };
    const inset = (color: string, by: number, shape: Shape) => {
      ctx.save();
      ctx.scale(by, by);
      ctx.fillStyle = color;
      ctx.beginPath();
      shape(ctx);
      ctx.fill();
      ctx.restore();
    };
    const woodenPick = ([x, y, turn]: readonly [number, number, number]) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.fillStyle = lerpColor(toast, light, 0.42);
      ctx.beginPath();
      ctx.moveTo(-0.24, -0.017);
      ctx.lineTo(0.2, -0.02);
      ctx.lineTo(0.27, 0);
      ctx.lineTo(0.2, 0.02);
      ctx.lineTo(-0.24, 0.017);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = dough.bean;
      ctx.fillRect(-0.24, -0.017, 0.08, 0.034);
      ctx.restore();
    };

    const teaBowl = (r: number, own: Rand) => {
      const [glaze, tilt, froth] = [own(), own() * TAU, own() * TAU];
      const clay = [dough.bean, lerpColor(dough.sky, dark, 0.35), lerpColor(dough.cream, dough.toast, 0.22), lerpColor(red, dark, 0.32)][Math.floor(glaze * 4)];
      const body = contrastRatio(clay, bg) < 1.25 ? lerpColor(clay, night ? light : dark, 0.3) : clay;
      ctx.save();
      ctx.scale(r, r);
      ctx.rotate(tilt);
      const rim: Shape = (c) => {
        const n = r > 14 ? 48 : 16;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          const far = 0.92 + 0.022 * Math.sin(a * 2 + tilt) + 0.014 * Math.sin(a * 5);
          c.lineTo(Math.cos(a) * far, Math.sin(a) * far);
        }
        c.closePath();
      };
      spread(body, 0.09, rim);
      inset(lerpColor(body, light, 0.34), 0.95, rim);
      inset(lerpColor(body, dark, 0.3), 0.88, rim);
      const tea = lerpColor(dough.leaf, dough.green, 0.35);
      inset(tea, 0.79, rim);
      ctx.fillStyle = lerpColor(tea, light, 0.3);
      ctx.beginPath();
      ctx.ellipse(-0.04, 0.02, 0.6, 0.54, 0.3, 0, TAU);
      ctx.fill();
      if (r > 14) {
        ctx.strokeStyle = lerpColor(tea, light, 0.55);
        ctx.lineWidth = Math.max(0.045, 1 / r);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
          const [from, far] = [froth + i * 1.4, 0.17 + i * 0.13];
          ctx.moveTo(-0.04 + Math.cos(from) * far, 0.02 + Math.sin(from) * far);
          ctx.arc(-0.04, 0.02, far, from, from + 2.6 - i * 0.3);
        }
        ctx.stroke();
        ctx.fillStyle = lerpColor(tea, light, 0.62);
        for (let i = 0; i < 9; i++) {
          const [a, far] = [own() * TAU, 0.2 + own() * 0.42];
          ctx.beginPath();
          ctx.arc(Math.cos(a) * far, Math.sin(a) * far, 0.018 + own() * 0.026, 0, TAU);
          ctx.fill();
        }
      }
      ctx.restore();
    };

    /** Whisk of split bamboo, seen from above and a little from the side */
    const whisk = (r: number) => {
      ctx.save();
      ctx.scale(r, r);
      const cane = single ? lerpColor(light, dark, 0.16) : lerpColor(dough.gold, light, 0.4);
      spread(lerpColor(cane, dark, 0.16), 0.08, (c) => {
        c.moveTo(-0.24, 0.0);
        c.bezierCurveTo(-0.62, -0.3, -0.56, -0.86, -0.4, -0.94);
        c.quadraticCurveTo(0, -1.04, 0.4, -0.94);
        c.bezierCurveTo(0.56, -0.86, 0.62, -0.3, 0.24, 0.0);
        c.lineTo(0.22, 0.92);
        c.quadraticCurveTo(0, 1.0, -0.22, 0.92);
        c.closePath();
      });
      ctx.fillStyle = cane;
      ctx.fillRect(-0.2, 0.12, 0.34, 0.78);
      if (r > 16) {
        ctx.strokeStyle = lerpColor(cane, dark, 0.4);
        ctx.lineWidth = Math.max(0.025, 0.8 / r);
        ctx.beginPath();
        for (let i = -4; i <= 4; i++) {
          ctx.moveTo(i * 0.048, 0);
          ctx.bezierCurveTo(i * 0.13, -0.3, i * 0.13, -0.7, i * 0.095, -0.95);
        }
        ctx.stroke();
      }
      ctx.fillStyle = dough.bean;
      ctx.fillRect(-0.235, -0.02, 0.47, 0.12);
      ctx.restore();
    };

    const smallThing = (kind: number, r: number, own: Rand) => {
      ctx.save();
      ctx.scale(r, r);
      const m = new Maker(ctx, dough, 1 / r, own);
      const tones = [dough.pink, dough.gold, dough.green, dough.sky, night ? dough.cream : dough.red];
      const color = tones[Math.floor(own() * tones.length)];
      if (kind < 0.55) {
        // Sugar star
        const star = petals(8, 0.62);
        m.fill(withAlpha('#000000', 0.16), (c) => oval(0.06, 0.12, 0.74)(c));
        ctx.save();
        ctx.scale(0.82, 0.82);
        m.fill(color, star);
        m.fill(withAlpha(cream, 0.55), oval(-0.2, -0.24, 0.3, 0.22, -0.6));
        ctx.restore();
      } else if (kind < 0.8) {
        ctx.scale(1.06, 1.06);
        m.fill(home === 2 ? dough.red : dough.pink, petals(5, 0.42, 0.16));
        m.fill(dough.gold, oval(0, 0, 0.18));
      } else {
        // Tea leaf
        ctx.scale(1.15, 1.15);
        m.fill(dough.leaf, curve([-0.9, 0.1], [-0.3, -0.62, 0.9, -0.16], [0.3, 0.56, -0.9, 0.1]));
        m.line(m.pale(dough.leaf, 0.4), 0.07, (c) => {
          c.moveTo(-0.8, 0.08);
          c.quadraticCurveTo(0, -0.06, 0.7, -0.12);
        });
      }
      ctx.restore();
    };

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.262, jitter: 0.06 },
        { radius: 0.108, jitter: 0.1 },
        { radius: 0.024, jitter: 0.25, fill: 0.2 },
      ],
    });
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    items.forEach(({ x, y, r, rotation, tier, rand: own }, index) => {
      ctx.save();
      ctx.translate(x, y);
      const lean = (rotation / TAU - 0.5) * 0.7;
      if (tier === 2) {
        ctx.rotate(rotation);
        smallThing(own(), r, own);
      } else if (tier === 1) {
        const [kind, roll, which] = [own(), own(), own()];
        if (kind < 0.34) teaBowl(r, own);
        else if (kind < 0.45) {
          ctx.rotate(lean * 3);
          whisk(r);
        } else {
          // Small dish with one sweet
          ctx.rotate(lean);
          ctx.save();
          ctx.scale(r, r);
          const dish = kind < 0.74 ? glazed : lerpColor(cream, night ? dark : dough.sky, night ? 0.42 : 0.24);
          spread(dish, 0.07, oval(0, 0, 0.96));
          inset(lerpColor(dish, light, night ? 0.1 : 0.4), 0.86, oval(0, 0, 0.96));
          ctx.restore();
          serve(chooseSweet(roll, which, index), 0, 0, Math.min(0.78, 0.64 * sweetSize) * r, 0, own);
        }
      } else {
        ctx.rotate(lean);
        const [tray, form, paint, full] = [own(), own(), own(), own()];
        const sweets = Array.from({ length: 3 }, () => [own(), own(), own()] as const);
        const onTray = tray < trayShare;
        const kind = Math.floor(form * TRAYS.length);
        const { shape, places, fit, pick } = TRAYS[kind];
        ctx.save();
        ctx.scale(r, r);
        if (onTray) {
          const body = kind === LEAF_DISH ? glazed : lacquers[Math.floor(paint * lacquers.length)];
          spread(body, 0.035, shape);
          inset(lerpColor(body, light, 0.2), 0.965, shape);
          inset(body, 0.945, shape);
          inset(lerpColor(body, light, 0.055), 0.9, shape);
          if (kind === LEAF_DISH) {
            ctx.strokeStyle = lerpColor(body, light, 0.3);
            ctx.lineWidth = Math.max(0.012, 0.8 / r);
            ctx.beginPath();
            ctx.moveTo(-0.84, 0.08);
            ctx.quadraticCurveTo(0, -0.04, 0.9, -0.18);
            for (let i = -3; i <= 3; i++) {
              ctx.moveTo(i * 0.22, 0);
              ctx.quadraticCurveTo(i * 0.22 + 0.12, -0.2, i * 0.22 + 0.2, -0.38 + Math.abs(i) * 0.05);
              ctx.moveTo(i * 0.22, 0);
              ctx.quadraticCurveTo(i * 0.22 + 0.12, 0.2, i * 0.22 + 0.18, 0.38 - Math.abs(i) * 0.05);
            }
            ctx.stroke();
          } else {
            // A gleam across one corner, cut off by the rim
            ctx.save();
            ctx.scale(0.9, 0.9);
            ctx.beginPath();
            shape(ctx);
            ctx.clip();
            ctx.fillStyle = withAlpha(light, 0.07);
            ctx.beginPath();
            ctx.moveTo(-0.5, -1);
            ctx.lineTo(-0.12, -1);
            ctx.lineTo(-0.9, 1);
            ctx.lineTo(-1.28, 1);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }
        } else {
          // Folded sheets of white paper
          const sheet = night ? lerpColor(cream, dark, 0.2) : cream;
          for (const [turn, tone] of [[0.2, 0.14], [-0.06, 0]] as const) {
            ctx.save();
            ctx.rotate(turn);
            spread(lerpColor(sheet, dark, tone), 0.03, slab(-0.72, -0.56, 1.44, 1.12, 0.012));
            ctx.restore();
          }
        }
        woodenPick(onTray ? pick : [0.3, 0.42, -0.1]);
        ctx.restore();
        const size = 0.262 * unit * sweetSize * 0.315 * (onTray ? fit : 1);
        const spots = onTray ? places : ([[-0.37, -0.06, 0], [0.36, -0.12, 0.1]] as const);
        const count = Math.min(spots.length, full < 0.26 ? 2 : 3);
        // Two sweets of three can be the same, so a tray looks chosen and not mixed at random.
        const twin = full > 0.7;
        for (let i = 0; i < count; i++) {
          const [sx, sy, turn] = spots[i];
          const [roll, which, tilt] = sweets[twin && i === 2 ? 0 : i];
          serve(chooseSweet(roll, which, index * 3 + (twin && i === 2 ? 0 : i)), sx * r, sy * r, size, turn - lean * 0.5 + (tilt - 0.5) * 0.5, own);
        }
      }
      ctx.restore();
    });
  },
};
