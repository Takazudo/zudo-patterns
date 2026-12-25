import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, paintBlend, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bagSize', label: 'Bag Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'packing', label: 'Packing', min: 0.45, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'density', label: 'Density', min: 0.4, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
/** Size of the things in the bags: length 1 in their own drawings. */
const THING = 0.076;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;

/** Scanner paint. What is made of organic stuff, light parts or metal gets its own colour. */
interface Scan {
  ctx: Ctx;
  soft: string;
  mid: string;
  metal: string;
  /** A see-through body with a denser rim. */
  body: (color: string, amount: number, trace: Trace) => void;
  line: (color: string, amount: number, width: number, trace: Trace) => void;
}

interface Thing {
  /** Half length and half width, for packing. */
  half: readonly [number, number];
  draw: (scan: Scan, random: Rand) => void;
}

const disc = (x: number, y: number, r: number): Trace => (ctx) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const box = (x: number, y: number, w: number, h: number, r: number): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);
const oval = (x: number, y: number, rx: number, ry: number, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const gear = (x: number, y: number, r: number, teeth: number): Trace => (ctx) => {
  for (let i = 0; i < teeth * 4; i++) {
    const angle = ((i + 0.5) / (teeth * 4)) * TAU;
    const reach = i % 4 < 2 ? r : r * 0.78;
    if (i === 0) ctx.moveTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
    else ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
  }
  ctx.closePath();
};

const BIG: Record<string, Thing> = {
  laptop: {
    half: [1.75, 1.2],
    draw({ body, line, soft, mid, metal }) {
      body(mid, 0.5, box(-1.7, -1.15, 3.4, 2.3, 0.16));
      body(metal, 0.45, (ctx) => {
        for (let row = 0; row < 4; row++) for (let i = 0; i < 11; i++) ctx.rect(-1.45 + i * 0.265, -0.92 + row * 0.24, 0.2, 0.17);
      });
      body(metal, 0.7, (ctx) => {
        for (let i = 0; i < 4; i++) ctx.roundRect(-1.4 + i * 0.36, 0.3, 0.28, 0.62, 0.05);
      });
      body(soft, 0.4, box(0.2, 0.25, 0.8, 0.62, 0.06));
      line(metal, 0.8, 0.09, (ctx) => {
        ctx.moveTo(-1.2, -1.15);
        ctx.lineTo(-0.7, -1.15);
        ctx.moveTo(0.7, -1.15);
        ctx.lineTo(1.2, -1.15);
      });
      body(metal, 0.6, disc(1.3, 0.55, 0.17));
    },
  },
  bear: {
    half: [1.35, 1],
    draw({ body, line, soft, metal, ctx }) {
      ctx.rotate(Math.PI / 2);
      for (const side of [-1, 1]) {
        body(soft, 0.5, disc(side * 0.4, -1.14, 0.22));
        body(soft, 0.5, oval(side * 0.68, 0.02, 0.2, 0.42, -side * 0.7));
        body(soft, 0.5, oval(side * 0.42, 0.98, 0.27, 0.4, side * -0.5));
      }
      body(soft, 0.55, oval(0, 0.4, 0.58, 0.68));
      body(soft, 0.6, disc(0, -0.68, 0.56));
      body(soft, 0.5, oval(0, -0.5, 0.25, 0.19));
      body(metal, 0.95, (c) => {
        disc(-0.2, -0.78, 0.07)(c);
        disc(0.2, -0.78, 0.07)(c);
        oval(0, -0.58, 0.09, 0.06)(c);
      });
      line(metal, 0.7, 0.045, (c) => {
        c.moveTo(0, -0.52);
        c.lineTo(0, -0.42);
        c.moveTo(-0.12, -0.42);
        c.quadraticCurveTo(0, -0.34, 0.12, -0.42);
      });
    },
  },
  dryer: {
    half: [1.35, 1.05],
    draw({ body, line, mid, metal }) {
      body(mid, 0.5, (ctx) => {
        ctx.moveTo(-1.2, -0.35);
        ctx.bezierCurveTo(-1.2, -1.1, -0.2, -1.05, 0.1, -0.88);
        ctx.lineTo(1.25, -0.78);
        ctx.lineTo(1.25, 0.02);
        ctx.lineTo(0.1, 0.12);
        ctx.bezierCurveTo(-0.3, 0.35, -1.2, 0.4, -1.2, -0.35);
        ctx.closePath();
      });
      body(mid, 0.5, (ctx) => {
        ctx.moveTo(-0.62, 0.1);
        ctx.lineTo(-0.08, 0.1);
        ctx.lineTo(0.12, 1.05);
        ctx.lineTo(-0.42, 1.1);
        ctx.closePath();
      });
      body(metal, 0.5, disc(-0.68, -0.36, 0.36));
      line(metal, 0.8, 0.07, (ctx) => {
        for (let i = 0; i < 5; i++) {
          ctx.moveTo(-0.1 + i * 0.22, -0.68);
          ctx.lineTo(0.02 + i * 0.22, -0.08);
          ctx.lineTo(0.12 + i * 0.22, -0.68);
        }
        for (let i = 0; i < 3; i++) {
          const angle = (i / 3) * Math.PI;
          ctx.moveTo(-0.68 - Math.cos(angle) * 0.3, -0.36 - Math.sin(angle) * 0.3);
          ctx.lineTo(-0.68 + Math.cos(angle) * 0.3, -0.36 + Math.sin(angle) * 0.3);
        }
      });
      body(metal, 0.7, box(-0.4, 0.42, 0.22, 0.34, 0.05));
    },
  },
  clock: {
    half: [1.05, 1.1],
    draw({ body, line, soft, metal }) {
      for (const side of [-1, 1]) {
        body(metal, 0.5, (ctx) => {
          ctx.arc(side * 0.5, -0.78, 0.34, Math.PI + side * 0.6, side * 0.6);
          ctx.closePath();
        });
        line(metal, 0.7, 0.12, (ctx) => {
          ctx.moveTo(side * 0.5, 0.72);
          ctx.lineTo(side * 0.72, 1.05);
        });
      }
      body(metal, 0.35, disc(0, 0, 0.92));
      body(soft, 0.3, disc(0, 0, 0.76));
      body(metal, 0.6, gear(-0.2, -0.12, 0.42, 12));
      body(metal, 0.6, gear(0.32, 0.16, 0.28, 9));
      body(metal, 0.6, gear(-0.16, 0.42, 0.2, 8));
      line(metal, 0.95, 0.09, (ctx) => {
        ctx.moveTo(0, 0);
        ctx.lineTo(0.08, -0.6);
        ctx.moveTo(0, 0);
        ctx.lineTo(0.42, -0.2);
      });
    },
  },
  shoes: {
    half: [1.35, 1.05],
    draw(scan) {
      const { ctx } = scan;
      for (const [x, y, flip] of [[0.1, -0.48, 1], [-0.1, 0.52, -1]] as const) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(flip, 1);
        scan.body(scan.soft, 0.55, (c) => {
          c.moveTo(-1.08, 0.26);
          c.bezierCurveTo(-1.16, -0.1, -1.02, -0.3, -1.04, -0.54);
          c.quadraticCurveTo(-0.72, -0.4, -0.4, -0.56);
          c.bezierCurveTo(-0.16, -0.2, 0.3, -0.12, 0.72, -0.06);
          c.bezierCurveTo(1.12, 0, 1.16, 0.18, 1.12, 0.26);
          c.closePath();
        });
        scan.body(scan.mid, 0.6, box(-1.14, 0.24, 2.32, 0.18, 0.09));
        scan.body(scan.metal, 0.9, (c) => {
          for (let i = 0; i < 4; i++) disc(-0.24 + i * 0.2, -0.3 + i * 0.062, 0.045)(c);
        });
        scan.line(scan.mid, 0.6, 0.05, (c) => {
          c.moveTo(0.52, 0.22);
          c.quadraticCurveTo(0.5, 0.04, 0.66, -0.06);
          c.moveTo(-0.66, 0.22);
          c.quadraticCurveTo(-0.6, -0.1, -0.86, -0.3);
        });
        ctx.restore();
      }
    },
  },
  camera: {
    half: [1.2, 0.95],
    draw({ body, soft, mid, metal }) {
      body(mid, 0.5, box(-1.15, -0.62, 2.3, 1.42, 0.2));
      body(mid, 0.5, box(-0.4, -0.92, 0.8, 0.36, 0.1));
      body(metal, 0.7, box(0.66, -0.76, 0.3, 0.16, 0.05));
      body(metal, 0.45, disc(0, 0.1, 0.58));
      body(metal, 0.45, disc(0, 0.1, 0.42));
      body(soft, 0.6, disc(0, 0.1, 0.26));
      body(metal, 0.9, disc(0, 0.1, 0.11));
      body(metal, 0.6, box(-0.98, -0.3, 0.26, 0.92, 0.06));
      body(soft, 0.6, box(0.7, -0.4, 0.3, 0.2, 0.04));
    },
  },
};

const MIDDLE: Record<string, Thing> = {
  umbrella: {
    half: [1.75, 0.32],
    draw({ body, line, soft, metal }) {
      body(soft, 0.5, (ctx) => {
        ctx.moveTo(1.4, 0);
        ctx.bezierCurveTo(0.7, -0.26, -0.3, -0.34, -0.9, -0.24);
        ctx.lineTo(-0.78, 0);
        ctx.lineTo(-0.9, 0.24);
        ctx.bezierCurveTo(-0.3, 0.34, 0.7, 0.26, 1.4, 0);
      });
      line(metal, 0.65, 0.035, (ctx) => {
        for (const y of [-0.16, 0.16]) {
          ctx.moveTo(1.35, 0);
          ctx.quadraticCurveTo(0.2, y * 1.4, -0.86, y);
        }
      });
      line(metal, 0.9, 0.075, (ctx) => {
        ctx.moveTo(1.68, 0);
        ctx.lineTo(-1.25, 0);
      });
      line(soft, 0.9, 0.16, (ctx) => {
        ctx.moveTo(-1.2, 0);
        ctx.lineTo(-1.42, 0);
        ctx.bezierCurveTo(-1.78, 0, -1.78, 0.36, -1.45, 0.34);
      });
    },
  },
  bottle: {
    half: [1.15, 0.42],
    draw({ body, soft, mid, metal, ctx }, random) {
      ctx.rotate(Math.PI / 2);
      const level = -0.35 + random() * 0.6;
      body(mid, 0.35, (c) => {
        c.moveTo(-0.16, -0.78);
        c.lineTo(0.16, -0.78);
        c.bezierCurveTo(0.18, -0.5, 0.4, -0.52, 0.4, -0.25);
        c.lineTo(0.4, 0.98);
        c.quadraticCurveTo(0.4, 1.1, 0.28, 1.1);
        c.lineTo(-0.28, 1.1);
        c.quadraticCurveTo(-0.4, 1.1, -0.4, 0.98);
        c.lineTo(-0.4, -0.25);
        c.bezierCurveTo(-0.4, -0.52, -0.18, -0.5, -0.16, -0.78);
      });
      body(soft, 0.6, box(-0.33, level, 0.66, 1.03 - level, 0.08));
      body(metal, 0.55, box(-0.2, -1.1, 0.4, 0.3, 0.06));
    },
  },
  headphones: {
    half: [1, 0.95],
    draw({ body, line, mid, soft, metal }) {
      line(mid, 0.6, 0.18, (ctx) => ctx.arc(0, 0.1, 0.82, Math.PI * 1.02, Math.PI * 1.98));
      line(metal, 0.9, 0.05, (ctx) => ctx.arc(0, 0.1, 0.82, Math.PI * 1.02, Math.PI * 1.98));
      for (const side of [-1, 1]) {
        body(mid, 0.5, box(side * 0.72 - 0.24, -0.04, 0.48, 0.86, 0.2));
        body(soft, 0.4, box(side * 0.52 - 0.12, 0, 0.24, 0.78, 0.12));
        body(metal, 0.75, disc(side * 0.78, 0.4, 0.17));
      }
    },
  },
  duck: {
    half: [1, 0.85],
    draw({ body, line, soft, mid, metal }) {
      body(soft, 0.6, (ctx) => {
        ctx.moveTo(-1, -0.12);
        ctx.quadraticCurveTo(-0.62, 0.1, -0.18, -0.06);
        ctx.bezierCurveTo(0, -0.2, -0.16, -0.32, -0.14, -0.5);
        ctx.bezierCurveTo(-0.1, -0.98, 0.72, -0.98, 0.74, -0.44);
        ctx.bezierCurveTo(0.74, -0.2, 0.62, -0.1, 0.72, 0.1);
        ctx.bezierCurveTo(1, 0.72, 0.3, 0.84, -0.2, 0.82);
        ctx.bezierCurveTo(-0.95, 0.8, -1.05, 0.3, -1, -0.12);
      });
      body(mid, 0.7, (ctx) => {
        ctx.moveTo(0.7, -0.6);
        ctx.quadraticCurveTo(0.94, -0.56, 1.06, -0.42);
        ctx.quadraticCurveTo(0.9, -0.3, 0.7, -0.32);
        ctx.closePath();
      });
      body(metal, 0.95, disc(0.42, -0.58, 0.075));
      line(soft, 0.9, 0.07, (ctx) => {
        ctx.moveTo(-0.52, 0.24);
        ctx.quadraticCurveTo(-0.2, 0.66, 0.3, 0.32);
      });
    },
  },
  book: {
    half: [1.05, 0.78],
    draw({ body, line, soft, mid }) {
      body(soft, 0.45, box(-1.02, -0.75, 2.04, 1.5, 0.07));
      body(soft, 0.35, box(-0.8, -0.66, 1.76, 1.32, 0.02));
      line(mid, 0.6, 0.06, (ctx) => {
        for (let i = 0; i < 4; i++) {
          ctx.moveTo(-0.55, -0.4 + i * 0.26);
          ctx.lineTo(i === 3 ? 0.2 : 0.72, -0.4 + i * 0.26);
        }
      });
      line(soft, 0.8, 0.08, (ctx) => {
        ctx.moveTo(-0.84, -0.75);
        ctx.lineTo(-0.84, 0.75);
      });
    },
  },
  glasses: {
    half: [1.1, 0.5],
    draw({ body, line, mid, soft, metal }) {
      for (const side of [-1, 1]) {
        body(mid, 0.5, (ctx) => {
          ctx.moveTo(side * 0.14, -0.26);
          ctx.quadraticCurveTo(side * 0.6, -0.4, side * 1.02, -0.26);
          ctx.bezierCurveTo(side * 1.06, 0.36, side * 0.62, 0.5, side * 0.42, 0.4);
          ctx.quadraticCurveTo(side * 0.16, 0.28, side * 0.14, -0.26);
        });
        line(soft, 0.7, 0.07, (ctx) => {
          ctx.moveTo(side * 1, -0.24);
          ctx.lineTo(-side * 0.7, -0.44);
        });
        body(metal, 0.9, disc(side * 1.01, -0.24, 0.06));
      }
      line(mid, 0.8, 0.09, (ctx) => {
        ctx.moveTo(-0.18, -0.2);
        ctx.quadraticCurveTo(0, -0.32, 0.18, -0.2);
      });
    },
  },
  belt: {
    half: [0.82, 0.8],
    draw({ body, line, soft, metal }) {
      line(soft, 0.65, 0.13, (ctx) => {
        for (let i = 0; i <= 90; i++) {
          const angle = (i / 90) * TAU * 3;
          const r = 0.2 + (i / 90) * 0.5;
          if (i === 0) ctx.moveTo(r, 0);
          else ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
        }
      });
      line(metal, 0.9, 0.1, box(0.5, -0.3, 0.38, 0.52, 0.06));
      body(metal, 0.8, box(0.66, -0.08, 0.3, 0.08, 0.02));
    },
  },
  banana: {
    half: [1.05, 0.55],
    draw({ body, line, soft, mid }) {
      body(soft, 0.6, (ctx) => {
        ctx.moveTo(-1, -0.4);
        ctx.bezierCurveTo(-0.55, 0.2, 0.45, 0.22, 0.88, -0.42);
        ctx.lineTo(1.02, -0.36);
        ctx.bezierCurveTo(0.9, 0.62, -0.6, 0.78, -1.04, -0.28);
        ctx.closePath();
      });
      line(mid, 0.6, 0.05, (ctx) => {
        ctx.moveTo(-0.9, -0.2);
        ctx.bezierCurveTo(-0.45, 0.42, 0.45, 0.4, 0.86, -0.2);
      });
    },
  },
  charger: {
    half: [1, 0.55],
    draw({ body, line, mid, metal }) {
      body(mid, 0.55, box(-0.95, -0.36, 0.78, 0.72, 0.14));
      body(metal, 0.6, box(-0.8, -0.2, 0.42, 0.4, 0.04));
      line(metal, 0.95, 0.1, (ctx) => {
        ctx.moveTo(-0.95, -0.16);
        ctx.lineTo(-1.18, -0.16);
        ctx.moveTo(-0.95, 0.16);
        ctx.lineTo(-1.18, 0.16);
      });
      line(metal, 0.7, 0.055, (ctx) => {
        ctx.moveTo(-0.17, 0);
        ctx.quadraticCurveTo(0.05, 0, 0.1, 0.18);
        for (let i = 0; i < 4; i++) ctx.ellipse(0.44, 0, 0.36 + i * 0.05, 0.3 + i * 0.05, i * 0.2, 2.6, 2.6 + TAU);
        ctx.lineTo(1, 0.4);
      });
    },
  },
};

const SMALL: Record<string, Thing> = {
  keys: {
    half: [0.85, 0.5],
    draw({ ctx, body, line, soft, metal }) {
      line(metal, 0.8, 0.05, disc(-0.5, 0, 0.3));
      for (const turn of [-0.36, 0.3]) {
        ctx.save();
        ctx.translate(-0.24, 0);
        ctx.rotate(turn);
        body(metal, 0.75, (c) => {
          disc(0.2, 0, 0.22)(c);
          c.moveTo(0.19, 0);
          c.arc(0.12, 0, 0.07, 0, TAU, true);
        });
        body(metal, 0.75, (c) => {
          c.moveTo(0.4, -0.07);
          c.lineTo(1.02, -0.07);
          c.lineTo(1.08, 0);
          c.lineTo(1, 0.07);
          for (let i = 0; i < 3; i++) {
            c.lineTo(0.95 - i * 0.13, 0.17 - (i % 2) * 0.04);
            c.lineTo(0.89 - i * 0.13, 0.07);
          }
          c.lineTo(0.4, 0.07);
          c.closePath();
        });
        ctx.restore();
      }
      body(soft, 0.6, box(-0.98, -0.16, 0.34, 0.32, 0.08));
    },
  },
  coins: {
    half: [0.46, 0.4],
    draw({ body, metal }) {
      for (const [x, y, r] of [[-0.2, -0.1, 0.22], [0.16, 0.12, 0.26], [0.22, -0.24, 0.16]] as const) {
        body(metal, 0.65, disc(x, y, r));
        body(metal, 0.3, disc(x, y, r * 0.66));
      }
    },
  },
  toothbrush: {
    half: [1.05, 0.2],
    draw({ body, mid, soft }) {
      body(mid, 0.6, (ctx) => {
        ctx.moveTo(-1, -0.09);
        ctx.quadraticCurveTo(-0.3, -0.14, 0.2, -0.03);
        ctx.lineTo(0.98, -0.05);
        ctx.quadraticCurveTo(1.05, 0, 0.98, 0.06);
        ctx.lineTo(0.2, 0.06);
        ctx.quadraticCurveTo(-0.3, 0.12, -1, 0.09);
        ctx.quadraticCurveTo(-1.08, 0, -1, -0.09);
      });
      body(soft, 0.7, (ctx) => {
        for (let i = 0; i < 6; i++) ctx.rect(0.5 + i * 0.08, -0.24, 0.05, 0.19);
      });
    },
  },
  watch: {
    half: [0.95, 0.32],
    draw({ body, line, soft, metal }) {
      body(soft, 0.5, box(-0.95, -0.16, 0.72, 0.32, 0.06));
      body(soft, 0.5, box(0.23, -0.16, 0.72, 0.32, 0.06));
      body(metal, 0.55, disc(0, 0, 0.32));
      body(metal, 0.4, disc(0, 0, 0.22));
      line(metal, 0.95, 0.04, (ctx) => {
        ctx.moveTo(0, -0.15);
        ctx.lineTo(0, 0);
        ctx.lineTo(0.1, 0.06);
        for (const x of [0.5, 0.62, 0.74]) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x + 0.02, 0);
        }
      });
    },
  },
  comb: {
    half: [0.82, 0.26],
    draw({ body, mid }) {
      body(mid, 0.6, (ctx) => {
        ctx.roundRect(-0.8, -0.24, 1.6, 0.18, 0.08);
        for (let i = 0; i < 15; i++) ctx.rect(-0.74 + i * 0.1, -0.06, 0.05, 0.3);
      });
    },
  },
  apple: {
    half: [0.55, 0.55],
    draw({ body, line, soft, mid, metal }) {
      body(soft, 0.55, (ctx) => {
        ctx.moveTo(0, -0.32);
        ctx.bezierCurveTo(0.3, -0.55, 0.6, -0.28, 0.52, 0.08);
        ctx.bezierCurveTo(0.44, 0.45, 0.2, 0.6, 0, 0.48);
        ctx.bezierCurveTo(-0.2, 0.6, -0.44, 0.45, -0.52, 0.08);
        ctx.bezierCurveTo(-0.6, -0.28, -0.3, -0.55, 0, -0.32);
      });
      body(soft, 0.5, oval(0, 0.08, 0.17, 0.24));
      body(metal, 0.8, (ctx) => {
        oval(-0.06, 0.1, 0.03, 0.07)(ctx);
        oval(0.06, 0.1, 0.03, 0.07)(ctx);
      });
      line(mid, 0.9, 0.06, (ctx) => {
        ctx.moveTo(0, -0.3);
        ctx.quadraticCurveTo(0.02, -0.5, 0.14, -0.62);
      });
    },
  },
  pen: {
    half: [0.9, 0.12],
    draw({ body, soft, mid, metal }) {
      body(mid, 0.55, box(-0.85, -0.08, 1.4, 0.16, 0.05));
      body(soft, 0.7, box(-0.7, -0.03, 1.2, 0.06, 0.02));
      body(metal, 0.9, (ctx) => {
        ctx.moveTo(0.55, -0.07);
        ctx.lineTo(0.86, 0);
        ctx.lineTo(0.55, 0.07);
        ctx.closePath();
        ctx.rect(-0.75, -0.13, 0.5, 0.05);
      });
    },
  },
};

type BagKind = 'suitcase' | 'duffel' | 'backpack' | 'briefcase' | 'trolley' | 'tray';
const BAG_KINDS: readonly BagKind[] = ['suitcase', 'duffel', 'trolley', 'backpack', 'briefcase', 'suitcase', 'tray', 'trolley'];

interface Bag {
  kind: BagKind;
  width: number;
  height: number;
  /** Room for the things: left, top, right, bottom around the middle of the foot. */
  room: readonly [number, number, number, number];
}

function planBag(kind: BagKind, wide: number, tall: number, bagSize: number): Bag {
  const spread = (from: number, to: number, t: number) => from + (to - from) * t;
  if (kind === 'suitcase' || kind === 'trolley') {
    const upright = kind === 'trolley';
    const width = (upright ? spread(0.3, 0.34, wide) : spread(0.5, 0.58, wide)) * bagSize;
    const height = (upright ? spread(0.325, 0.35, tall) : spread(0.32, 0.36, tall)) * bagSize;
    return { kind, width, height: height + 0.028, room: [-width / 2 + 0.014, -height - 0.014, width / 2 - 0.014, -0.044] };
  }
  if (kind === 'duffel') {
    const [width, height] = [spread(0.52, 0.6, wide) * bagSize, spread(0.26, 0.3, tall) * bagSize];
    return { kind, width, height, room: [-width / 2 + 0.035, -height + 0.02, width / 2 - 0.035, -0.014] };
  }
  if (kind === 'backpack') {
    const [width, height] = [spread(0.29, 0.32, wide) * bagSize, spread(0.37, 0.4, tall) * bagSize];
    return { kind, width, height, room: [-width / 2 + 0.02, -height + 0.045, width / 2 - 0.02, -0.014] };
  }
  if (kind === 'briefcase') {
    const [width, height] = [spread(0.44, 0.5, wide) * bagSize, spread(0.27, 0.31, tall) * bagSize];
    return { kind, width, height, room: [-width / 2 + 0.012, -height + 0.012, width / 2 - 0.012, -0.012] };
  }
  const [width, height] = [spread(0.34, 0.4, wide) * bagSize, spread(0.13, 0.15, tall) * bagSize];
  return { kind, width, height, room: [-width / 2 + 0.03, -height - 0.05, width / 2 - 0.03, -0.016] };
}

function drawBag({ kind, width: w, height: h }: Bag, scan: Scan, tint: string) {
  const { ctx, body, line, metal, mid } = scan;
  const zip = (trace: Trace) => {
    ctx.setLineDash([0.006, 0.006]);
    line(metal, 0.6, 0.01, trace);
    ctx.setLineDash([]);
    line(metal, 0.4, 0.0025, trace);
  };
  const wheel = (x: number) => {
    body(metal, 0.5, disc(x, -0.018, 0.018));
    body(metal, 0.7, disc(x, -0.018, 0.007));
  };
  if (kind === 'suitcase' || kind === 'trolley') {
    const tall = h - 0.028;
    const top = -h;
    body(tint, 0.22, box(-w / 2, top, w, tall, 0.035));
    line(tint, 0.6, 0.0075, box(-w / 2 + 0.004, top + 0.004, w - 0.008, tall - 0.008, 0.032));
    const ribs = kind === 'trolley' ? 5 : 8;
    line(tint, 0.24, 0.007, (c) => {
      for (let i = 1; i < ribs; i++) {
        c.moveTo(-w / 2 + (w * i) / ribs, top + 0.03);
        c.lineTo(-w / 2 + (w * i) / ribs, top + tall - 0.03);
      }
    });
    if (kind === 'trolley') {
      line(metal, 0.55, 0.0075, (c) => {
        for (const x of [-0.055, 0.055]) {
          c.moveTo(x, top + tall - 0.03);
          c.lineTo(x, top - 0.055);
        }
      });
      body(mid, 0.6, box(-0.075, top - 0.075, 0.15, 0.024, 0.011));
      zip((c) => {
        c.moveTo(-w / 2 + 0.006, top + tall * 0.32);
        c.lineTo(w / 2 - 0.006, top + tall * 0.32);
      });
      wheel(-w / 2 + 0.045);
      wheel(w / 2 - 0.045);
    } else {
      line(mid, 0.65, 0.017, (c) => {
        c.moveTo(-0.06, top);
        c.bezierCurveTo(-0.055, top - 0.04, -0.045, top - 0.042, 0, top - 0.042);
        c.bezierCurveTo(0.045, top - 0.042, 0.055, top - 0.04, 0.06, top);
      });
      body(metal, 0.7, (c) => {
        for (const x of [-0.13, 0.13]) c.roundRect(x - 0.016, top - 0.006, 0.032, 0.03, 0.005);
      });
      for (const x of [-w / 2 + 0.06, w / 2 - 0.06]) wheel(x);
    }
    body(metal, 0.45, (c) => {
      for (const x of [-1, 1]) for (const y of [0, 1]) disc(x * (w / 2 - 0.016), top + 0.016 + y * (tall - 0.032), 0.006)(c);
    });
  } else if (kind === 'duffel') {
    body(tint, 0.22, (c) => {
      c.moveTo(-w / 2 + 0.05, -h);
      c.quadraticCurveTo(0, -h - 0.018, w / 2 - 0.05, -h);
      c.bezierCurveTo(w / 2 + 0.012, -h + 0.02, w / 2 + 0.012, -0.03, w / 2 - 0.03, 0);
      c.lineTo(-w / 2 + 0.03, 0);
      c.bezierCurveTo(-w / 2 - 0.012, -0.03, -w / 2 - 0.012, -h + 0.02, -w / 2 + 0.05, -h);
    });
    zip((c) => {
      c.moveTo(-w / 2 + 0.045, -h + 0.012);
      c.quadraticCurveTo(0, -h - 0.004, w / 2 - 0.045, -h + 0.012);
    });
    line(mid, 0.55, 0.014, (c) => {
      for (const y of [0, 0.02]) {
        c.moveTo(-w * 0.2, -0.006);
        c.lineTo(-w * 0.2, -h * 0.98);
        c.bezierCurveTo(-w * 0.17, -h - 0.085 + y, w * 0.17, -h - 0.085 + y, w * 0.2, -h * 0.98);
        c.lineTo(w * 0.2, -0.006);
      }
    });
    body(metal, 0.7, (c) => {
      for (const x of [-1, 1]) c.roundRect(x * w * 0.2 - 0.012, -h * 0.82, 0.024, 0.016, 0.003);
    });
  } else if (kind === 'backpack') {
    line(mid, 0.5, 0.016, (c) => {
      for (const side of [-1, 1]) {
        c.moveTo(side * w * 0.3, -h + 0.03);
        c.bezierCurveTo(side * (w * 0.5 + 0.06), -h * 0.8, side * (w * 0.5 + 0.055), -h * 0.3, side * w * 0.46, -0.03);
      }
    });
    line(mid, 0.65, 0.012, (c) => {
      c.moveTo(-0.035, -h + 0.002);
      c.bezierCurveTo(-0.035, -h - 0.04, 0.035, -h - 0.04, 0.035, -h + 0.002);
    });
    body(tint, 0.22, (c) => {
      c.moveTo(-w / 2, -0.03);
      c.lineTo(-w / 2, -h * 0.66);
      c.bezierCurveTo(-w / 2, -h * 1.12, w / 2, -h * 1.12, w / 2, -h * 0.66);
      c.lineTo(w / 2, -0.03);
      c.quadraticCurveTo(w / 2, 0, w / 2 - 0.03, 0);
      c.lineTo(-w / 2 + 0.03, 0);
      c.quadraticCurveTo(-w / 2, 0, -w / 2, -0.03);
    });
    body(tint, 0.18, box(-w * 0.38, -h * 0.4, w * 0.76, h * 0.36, 0.03));
    zip((c) => {
      c.moveTo(-w * 0.38, -h * 0.34);
      c.lineTo(w * 0.38, -h * 0.34);
    });
    zip((c) => {
      c.moveTo(-w / 2 + 0.012, -h * 0.5);
      c.lineTo(-w / 2 + 0.012, -h * 0.66);
      c.bezierCurveTo(-w / 2 + 0.012, -h * 1.07, w / 2 - 0.012, -h * 1.07, w / 2 - 0.012, -h * 0.66);
      c.lineTo(w / 2 - 0.012, -h * 0.5);
    });
  } else if (kind === 'briefcase') {
    body(tint, 0.22, box(-w / 2, -h, w, h, 0.018));
    line(metal, 0.5, 0.006, box(-w / 2 + 0.006, -h + 0.006, w - 0.012, h - 0.012, 0.014));
    line(metal, 0.45, 0.004, (c) => {
      c.moveTo(-w / 2, -h * 0.62);
      c.lineTo(w / 2, -h * 0.62);
    });
    line(mid, 0.7, 0.016, (c) => {
      c.moveTo(-0.05, -h);
      c.lineTo(-0.045, -h - 0.032);
      c.lineTo(0.045, -h - 0.032);
      c.lineTo(0.05, -h);
    });
    body(metal, 0.8, (c) => {
      for (const x of [-w * 0.3, w * 0.3]) c.roundRect(x - 0.017, -h - 0.004, 0.034, 0.022, 0.004);
    });
  } else {
    body(tint, 0.22, (c) => {
      c.moveTo(-w / 2, -h);
      c.lineTo(w / 2, -h);
      c.lineTo(w / 2 - 0.022, -0.01);
      c.quadraticCurveTo(w / 2 - 0.025, 0, w / 2 - 0.036, 0);
      c.lineTo(-w / 2 + 0.036, 0);
      c.quadraticCurveTo(-w / 2 + 0.025, 0, -w / 2 + 0.022, -0.01);
      c.closePath();
    });
    line(tint, 0.6, 0.012, (c) => {
      c.moveTo(-w / 2 - 0.008, -h);
      c.lineTo(w / 2 + 0.008, -h);
    });
  }
}

interface Packed {
  thing: Thing;
  x: number;
  y: number;
  turn: number;
  flip: number;
  scale: number;
  circles: [number, number, number][];
}

/** Find every thing the emptiest place inside the bag, large ones first. */
function packBag(bag: Bag, packing: number, streams: (slot: number) => Rand): Packed[] {
  const [left, top, right, bottom] = bag.room;
  const packed: Packed[] = [];
  const area = (right - left) * (bottom - top);
  const goal = area * packing * 1.02;
  const mixOf = (record: Record<string, Thing>, first: number) => {
    const all = Object.values(record);
    return (i: number) => all[(first + i * (all.length > 6 ? 4 : 1)) % all.length];
  };
  const starts = streams(0);
  const [bigFirst, middleFirst, smallFirst] = [BIG, MIDDLE, SMALL].map((record) => Math.floor(starts() * Object.keys(record).length));
  const nexts = [mixOf(BIG, bigFirst), mixOf(MIDDLE, middleFirst), mixOf(SMALL, smallFirst)] as const;
  const used = [0, 0, 0];
  let filled = 0;
  for (let slot = 1; slot < 60 && filled < goal; slot++) {
    const random = streams(slot);
    const share = filled / goal;
    const group = bag.kind === 'tray' ? (slot === 1 ? 1 : 2) : share < 0.32 ? 0 : share < 0.74 ? 1 : 2;
    const thing = nexts[group](used[group]++);
    const [turnRoll, flipRoll, sizeRoll] = [random(), random(), random()];
    const scale = THING * (0.92 + sizeRoll * 0.2);
    const [hl, hw] = [thing.half[0] * scale, thing.half[1] * scale];
    let best: Packed | null = null;
    let bestCost = Infinity;
    for (let attempt = 0; attempt < 26; attempt++) {
      const [px, py, lean] = [random(), random(), random()];
      const flat = attempt % 3 !== 2;
      const turn = (flat ? 0 : Math.PI / 2) + (lean - 0.5) * 0.9 + (turnRoll < 0.5 ? 0 : Math.PI);
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const [ex, ey] = [Math.abs(cos) * hl + Math.abs(sin) * hw, Math.abs(sin) * hl + Math.abs(cos) * hw];
      if (ex * 2 > right - left || ey * 2 > bottom - top) continue;
      const [x, y] = [left + ex + px * (right - left - ex * 2), top + ey + py * (bottom - top - ey * 2)];
      const count = Math.max(1, Math.round((hl / hw) * 1.2));
      const circles = Array.from({ length: count }, (_, i): [number, number, number] => {
        const along = count === 1 ? 0 : ((i / (count - 1)) * 2 - 1) * (hl - hw * 0.8);
        return [x + cos * along, y + sin * along, Math.min(hw, hl) * 0.95];
      });
      let cost = 0;
      for (const other of packed) {
        for (const a of circles) for (const b of other.circles) cost += Math.max(0, a[2] + b[2] - Math.hypot(a[0] - b[0], a[1] - b[1])) ** 1.5;
      }
      // Things lie at the bottom when there is a choice.
      cost += (bottom - y) * 0.0004;
      if (cost < bestCost) {
        bestCost = cost;
        best = { thing, x, y, turn, flip: flipRoll < 0.5 ? 1 : -1, scale, circles };
      }
    }
    if (best === null) continue;
    packed.push(best);
    filled += hl * hw * 4 * 0.86;
  }
  return packed;
}

// scheme-mode: semantic — bg is the empty scanner screen, see-through colours by material, blended so overlaps build up
export const xrayLuggageScan: PatternGenerator = {
  name: 'xray-luggage-scan',
  displayName: 'X-Ray Luggage Scan',
  description:
    'Suitcases, backpacks and duffel bags on an airport scanner belt, seen through: shoes, camera, umbrella, bottles, keys, headphones and a teddy bear glow in layers. Travel, x-ray, holiday packing.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bagSize = getParam(options, paramDefs, 'bagSize');
    const packing = getParam(options, paramDefs, 'packing');
    const density = getParam(options, paramDefs, 'density');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const strong = pool.filter((color) => {
      const channels = hexToRgb(color);
      return Math.max(...channels) - Math.min(...channels) > 60;
    });
    const materials = new Set(strong).size >= 3 ? strong : pool;
    const soft = nearestHue(materials, 32);
    const metal = nearestHue(withoutColor(materials, soft), 205);
    const mid = nearestHue(withoutColor(withoutColor(materials, soft), metal), 140);
    const places = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;

    const strength = 0.5 + density * 0.75;
    const stroke = (color: string, amount: number, lineWidth: number) => {
      ctx.globalCompositeOperation = paintBlend(color, bg);
      ctx.globalAlpha = Math.min(1, amount);
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    };
    const scanAt = (rim: number, scale: number): Scan => ({
      ctx,
      soft,
      mid,
      metal,
      body(color, amount, trace) {
        ctx.beginPath();
        trace(ctx);
        ctx.globalCompositeOperation = paintBlend(color, bg);
        ctx.globalAlpha = Math.min(1, amount * strength);
        ctx.fillStyle = color;
        ctx.fill();
        stroke(color, amount * strength * 0.7 + 0.15, rim / scale);
      },
      line(color, amount, lineWidth, trace) {
        ctx.beginPath();
        trace(ctx);
        stroke(color, amount * (0.55 + density * 0.6), lineWidth);
      },
    });
    const bagScan = scanAt(Math.max(0.0045, 0.9 / unit), 1);

    const pitch = 0.5 * (0.35 + bagSize * 0.65);
    const planAt = (row: number, i: number) => {
      const [kindRoll, wide, tall, gap, tint] = Array.from({ length: 5 }, places(row, i, 1));
      // Every other bag comes from the other half of the list, so neighbours differ.
      const half = BAG_KINDS.length / 2;
      const kind = BAG_KINDS[Math.floor(kindRoll * half) * 2 + (((i % 2) + 2) % 2)];
      return { bag: planBag(kind, wide, tall, bagSize), gap: 0.05 + gap * 0.035, tint: pool[Math.floor(tint * pool.length)] };
    };

    const drawBagAt = (row: number, i: number, x: number, { bag, tint }: ReturnType<typeof planAt>) => {
      ctx.save();
      ctx.translate(x, 0);
      drawBag(bag, bagScan, tint);
      const things = packBag(bag, packing, (slot) => places(row, i, 10 + slot));
      things.forEach(({ thing, x: tx, y: ty, turn, flip, scale }, slot) => {
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(turn);
        ctx.scale(scale, scale * flip);
        thing.draw(scanAt(Math.max(0.0036, 0.7 / unit), scale), places(row, i, 100 + slot));
        ctx.restore();
      });
      ctx.restore();
    };

    const drawRow = (row: number) => {
      ctx.save();
      ctx.translate(0, (row + 0.5) * pitch + pitch / 2 - 0.05);
      // The belt with its rollers.
      bagScan.line(metal, 0.4, 0.005, (c) => {
        for (const y of [0.0045, 0.034]) {
          c.moveTo(-reachX - 0.1, y);
          c.lineTo(reachX + 0.1, y);
        }
      });
      const roller = 0.06;
      bagScan.body(metal, 0.22, (c) => {
        for (let i = Math.floor(-reachX / roller) - 1; i * roller < reachX + roller; i++) disc(i * roller, 0.0195, 0.011)(c);
      });
      const first = planAt(row, 0);
      const start = (places(row, 0, 2)() - 0.5) * first.bag.width;
      let edge = start - first.bag.width / 2;
      for (let i = 0; edge < reachX + 0.1 && i < 2000; i++) {
        const plan = planAt(row, i);
        drawBagAt(row, i, edge + plan.bag.width / 2, plan);
        edge += plan.bag.width + plan.gap;
      }
      edge = start - first.bag.width / 2;
      for (let i = -1; edge > -reachX - 0.1 && i > -2000; i--) {
        const plan = planAt(row, i);
        edge -= plan.bag.width + plan.gap;
        drawBagAt(row, i, edge + plan.bag.width / 2, plan);
      }
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let row = Math.floor(-reachY / pitch) - 1; row <= Math.ceil(reachY / pitch); row++) drawRow(row);
    ctx.restore();
  },
};
