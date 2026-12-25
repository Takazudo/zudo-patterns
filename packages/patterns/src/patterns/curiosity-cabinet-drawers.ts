import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'treasures', label: 'Treasures (single finds to full rows)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'openDrawers', label: 'Open Drawers (many closed to all open)', min: 0.6, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Wood between two openings, and how deep the boxes look. */
const WOOD = 0.02;
const DEPTH = 0.026;

type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
type Vec = readonly [number, number];

/** Paints for one box. In the shadow pass every paint is the shadow colour. */
interface Kit {
  main: string;
  second: string;
  third: string;
  gold: string;
  pale: string;
  ink: string;
  glass: string;
  lw: number;
  fine: boolean;
  shadow: boolean;
}

function shape(ctx: Ctx, k: Kit, fill: string, trace: Trace, outline = 1) {
  ctx.beginPath();
  trace(ctx);
  ctx.fillStyle = fill;
  ctx.fill();
  if (outline > 0 && !k.shadow) {
    ctx.strokeStyle = k.ink;
    ctx.lineWidth = k.lw * outline;
    ctx.stroke();
  }
}

function line(ctx: Ctx, k: Kit, color: string, trace: Trace, width = 1) {
  ctx.beginPath();
  trace(ctx);
  ctx.strokeStyle = color;
  ctx.lineWidth = k.lw * width;
  ctx.stroke();
}

/** Thin marks inside a shape. They vanish in shadows and in tiny boxes. */
function detail(ctx: Ctx, k: Kit, color: string, trace: Trace, width = 0.8) {
  if (k.fine && !k.shadow) line(ctx, k, color, trace, width);
}

const circle = (x: number, y: number, r: number): Trace => (c) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};

const poly = (points: readonly Vec[]): Trace => (c) => {
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
};

const smooth = (points: readonly Vec[]): Trace => (c) => {
  const count = points.length;
  c.moveTo(...points[0]);
  points.forEach((b, i) => {
    const [a, d, e] = [points[wrapIndex(i - 1, count)], points[(i + 1) % count], points[(i + 2) % count]];
    c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
  });
  c.closePath();
};

const star = (x: number, y: number, points: number, outer: number, inner: number, turn = -Math.PI / 2): Trace =>
  poly(Array.from({ length: points * 2 }, (_, i) => {
    const r = i % 2 ? inner : outer;
    return [x + Math.cos(turn + (i * Math.PI) / points) * r, y + Math.sin(turn + (i * Math.PI) / points) * r] as const;
  }));

const mirrored = (ctx: Ctx, draw: () => void) => {
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(side, 1);
    draw();
    ctx.restore();
  }
};

interface Find {
  /** Size of the drawing around its centre. */
  w: number;
  h: number;
  /** The most that lie side by side, across and down. */
  across: number;
  down: number;
  /** Stands on the floor of the box instead of hanging on its back. */
  stands?: boolean;
  draw: (ctx: Ctx, k: Kit, random: Rand) => void;
}

const nautilus: Find = {
  w: 2, h: 1.7, across: 1, down: 1, stands: true,
  draw: (ctx, k) => {
    const at = (a: number, scale = 1): Vec => {
      const r = 0.062 * Math.exp(0.186 * a) * scale;
      return [0.12 + Math.cos(a + 0.3) * r, 0.02 + Math.sin(a + 0.3) * r];
    };
    const end = 14.6;
    const outer = Array.from({ length: 34 }, (_, i) => at(end - (i / 33) * TAU));
    shape(ctx, k, k.pale, poly(outer), 1.2);
    if (k.shadow) return;
    ctx.save();
    ctx.beginPath();
    poly(outer)(ctx);
    ctx.clip();
    for (let i = 0; i < 13; i++) {
      const a = end - 0.9 - i * 0.42;
      shape(ctx, k, k.main, (c) => {
        c.moveTo(...at(a - TAU));
        c.quadraticCurveTo(...at(a + 0.25, 0.75), ...at(a, 1.05));
        c.lineTo(...at(a - 0.2, 1.05));
        c.quadraticCurveTo(...at(a, 0.72), ...at(a - TAU));
      }, 0);
    }
    ctx.restore();
    shape(ctx, k, k.third, (c) => {
      c.moveTo(...at(end));
      c.quadraticCurveTo(...at(end - 0.5, 0.62), ...at(end - TAU));
      c.quadraticCurveTo(...at(end - 0.12, 0.62), ...at(end));
    });
    line(ctx, k, k.ink, (c) => {
      for (let i = 0; i <= 46; i++) c.lineTo(...at(end - TAU - (i / 46) * 7.4));
    });
    line(ctx, k, k.ink, poly(outer), 1.2);
  },
};

const scallop: Find = {
  w: 1.7, h: 1.5, across: 3, down: 2,
  draw: (ctx, k) => {
    shape(ctx, k, k.second, poly([[-0.34, 0.52], [0.34, 0.52], [0.26, 0.74], [-0.26, 0.74]]));
    const ribs = 9;
    const at = (a: number, r: number): Vec => [Math.cos(a) * r * 1.02, 0.62 + Math.sin(a) * r * 1.3];
    shape(ctx, k, k.main, (c) => {
      c.moveTo(0, 0.68);
      for (let i = 0; i < ribs; i++) {
        const [a, b] = [-Math.PI + 0.16 + (i * (Math.PI - 0.32)) / ribs, -Math.PI + 0.16 + ((i + 1) * (Math.PI - 0.32)) / ribs];
        c.lineTo(...at(a, 0.8));
        c.quadraticCurveTo(...at((a + b) / 2, 1.08), ...at(b, 0.8));
      }
      c.closePath();
    }, 1.2);
    detail(ctx, k, k.pale, (c) => {
      for (let i = 0; i < ribs; i++) {
        const a = -Math.PI + 0.16 + ((i + 0.5) * (Math.PI - 0.32)) / ribs;
        c.moveTo(...at(a, 0.2));
        c.lineTo(...at(a, 0.86));
      }
    }, 1.3);
    detail(ctx, k, k.ink, (c) => {
      for (let i = 1; i < ribs; i++) {
        const a = -Math.PI + 0.16 + (i * (Math.PI - 0.32)) / ribs;
        c.moveTo(...at(a, 0.12));
        c.lineTo(...at(a, 0.78));
      }
    });
  },
};

const whelk: Find = {
  w: 1.1, h: 2, across: 3, down: 1, stands: true,
  draw: (ctx, k) => {
    const bands: [number, number][] = [[-0.86, 0.08], [-0.68, 0.17], [-0.46, 0.27], [-0.2, 0.38], [0.1, 0.5]];
    shape(ctx, k, k.main, smooth([[-0.52, 0.14], [-0.44, 0.52], [-0.12, 0.98], [0.02, 0.98], [0.3, 0.66], [0.54, 0.2], [0.3, 0.0], [-0.3, 0.0]]), 1.2);
    shape(ctx, k, k.pale, smooth([[-0.02, 0.24], [0.3, 0.14], [0.46, 0.28], [0.3, 0.6], [0.04, 0.9], [-0.06, 0.6]]));
    shape(ctx, k, k.third, smooth([[0.06, 0.34], [0.28, 0.26], [0.34, 0.36], [0.2, 0.6], [0.04, 0.76]]), 0);
    bands.reverse().forEach(([y, r], i) => {
      shape(ctx, k, i % 2 ? k.second : k.main, (c) => c.ellipse(0, y, r, r * 0.44 + 0.03, 0.12, 0, TAU));
      detail(ctx, k, k.pale, (c) => c.ellipse(0, y, r * 0.72, r * 0.22, 0.12, 2.2, 3.6));
    });
    shape(ctx, k, k.pale, poly([[-0.06, -0.9], [0.07, -0.88], [0.02, -1.0]]));
  },
};

const egg: Find = {
  w: 0.92, h: 1.16, across: 4, down: 2,
  draw: (ctx, k, random) => {
    const fill = [k.pale, k.main, k.second][Math.floor(random() * 3)];
    const outline: Trace = (c) => {
      c.moveTo(0, -0.54);
      c.bezierCurveTo(0.3, -0.54, 0.43, -0.06, 0.43, 0.14);
      c.bezierCurveTo(0.43, 0.42, 0.2, 0.54, 0, 0.54);
      c.bezierCurveTo(-0.2, 0.54, -0.43, 0.42, -0.43, 0.14);
      c.bezierCurveTo(-0.43, -0.06, -0.3, -0.54, 0, -0.54);
    };
    shape(ctx, k, fill, outline, 1.1);
    const mark = contrastingColor(fill, [k.third, k.ink, k.pale], 1.6);
    const spots = Array.from({ length: 13 }, () => [random(), random(), random()]);
    if (k.shadow || !k.fine) return;
    ctx.beginPath();
    for (const [a, b, c] of spots) {
      const [x, y] = [(a - 0.5) * 0.66 * (1 - Math.abs(b - 0.55) * 0.7), (b - 0.42) * 0.86];
      const r = 0.022 + c * 0.034;
      ctx.moveTo(x + r, y);
      ctx.ellipse(x, y, r, r * 0.8, a * 3, 0, TAU);
    }
    ctx.fillStyle = mark;
    ctx.fill();
    shape(ctx, k, lerpColor(fill, '#ffffff', 0.55), (c) => c.ellipse(-0.17, -0.18, 0.055, 0.13, 0.4, 0, TAU), 0);
  },
};

const key: Find = {
  w: 0.8, h: 2, across: 4, down: 1,
  draw: (ctx, k, random) => {
    const style = Math.floor(random() * 3);
    const metal = random() < 0.6 ? k.gold : k.second;
    shape(ctx, k, metal, (c) => {
      c.rect(-0.06, -0.3, 0.12, 1.24);
      c.rect(0.05, 0.56, 0.28, 0.12);
      c.rect(0.05, 0.78, 0.22 + style * 0.05, 0.14);
    }, 1.1);
    if (!k.shadow) {
      ctx.fillStyle = metal;
      ctx.fillRect(-0.03, 0.58, 0.2, 0.08);
      ctx.fillRect(-0.03, 0.8, 0.2, 0.1);
    }
    shape(ctx, k, metal, (c) => c.ellipse(0, -0.3, 0.13, 0.055, 0, 0, TAU));
    const rings: readonly (readonly [number, number, number])[] = style === 0 ? [[0, -0.64, 0.32]] : style === 1 ? [[-0.17, -0.52, 0.19], [0.17, -0.52, 0.19], [0, -0.8, 0.19]] : [[0, -0.52, 0.2], [0, -0.82, 0.14]];
    for (const [x, y, r] of rings) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.moveTo(x + r * 0.55, y);
      ctx.arc(x, y, r * 0.55, 0, TAU, true);
      ctx.fillStyle = metal;
      ctx.fill();
      if (!k.shadow) {
        ctx.strokeStyle = k.ink;
        ctx.lineWidth = k.lw;
        ctx.stroke();
      }
    }
  },
};

const crystals: Find = {
  w: 1.8, h: 1.7, across: 1, down: 1, stands: true,
  draw: (ctx, k) => {
    const tint = (color: string, t: number) => (k.shadow ? color : lerpColor(color, k.pale, t));
    for (const [x, turn, w, h, fill] of [[-0.42, -0.5, 0.17, 1.0, k.second], [0.46, 0.46, 0.16, 1.05, k.main], [-0.2, -0.2, 0.2, 1.36, k.main], [0.22, 0.17, 0.19, 1.5, k.second], [0.0, 0.0, 0.17, 0.95, k.main], [-0.62, -0.85, 0.12, 0.62, k.main], [0.66, 0.85, 0.12, 0.6, k.second]] as const) {
      ctx.save();
      ctx.translate(x * 0.55, 0.62);
      ctx.rotate(turn);
      shape(ctx, k, fill, poly([[-w, 0.1], [-w, -h + w * 1.3], [0, -h], [w, -h + w * 1.3], [w, 0.1]]), 1.1);
      shape(ctx, k, tint(fill, 0.55), poly([[-w, 0.1], [-w, -h + w * 1.3], [-w * 0.3, -h + w * 1.6], [-w * 0.3, 0.1]]), k.fine ? 0.7 : 0);
      shape(ctx, k, tint(fill, 0.25), poly([[-w, -h + w * 1.3], [0, -h], [-w * 0.3, -h + w * 1.6]]), k.fine ? 0.7 : 0);
      ctx.restore();
    }
    shape(ctx, k, k.third, smooth([[-0.78, 0.82], [-0.66, 0.56], [-0.3, 0.5], [0.05, 0.56], [0.4, 0.5], [0.7, 0.6], [0.8, 0.82], [0, 0.86]]), 1.1);
  },
};

const agate: Find = {
  w: 1.8, h: 1.5, across: 1, down: 1, stands: true,
  draw: (ctx, k, random) => {
    const bumps = Array.from({ length: 9 }, () => 0.88 + random() * 0.24);
    const rings = [k.third, k.main, k.pale, k.second, k.pale, k.main, k.gold, k.pale];
    rings.forEach((fill, i) => {
      const s = 1 - i * 0.115;
      const points = bumps.map((bump, n): Vec => {
        const r = (1 + (bump - 1) * (1 - i * 0.06)) * s;
        return [Math.cos((n * TAU) / 9) * r * 0.8 + i * 0.02, Math.sin((n * TAU) / 9) * r * 0.66 + i * 0.012];
      });
      shape(ctx, k, fill, smooth(points), i === 0 ? 1.2 : k.fine ? 0.5 : 0);
    });
  },
};

const skull: Find = {
  w: 1.3, h: 1.6, across: 1, down: 1, stands: true,
  draw: (ctx, k) => {
    shape(ctx, k, k.pale, (c) => {
      c.moveTo(-0.3, 0.76);
      c.lineTo(-0.33, 0.44);
      c.quadraticCurveTo(-0.62, 0.36, -0.6, 0.04);
      c.bezierCurveTo(-0.72, -1.0, 0.72, -1.0, 0.6, 0.04);
      c.quadraticCurveTo(0.62, 0.36, 0.33, 0.44);
      c.lineTo(0.3, 0.76);
      c.quadraticCurveTo(0, 0.84, -0.3, 0.76);
    }, 1.2);
    if (k.shadow) return;
    mirrored(ctx, () => shape(ctx, k, k.ink, (c) => c.ellipse(0.26, 0.04, 0.17, 0.185, 0.2, 0, TAU), 0));
    shape(ctx, k, k.ink, poly([[0, 0.2], [0.08, 0.4], [-0.08, 0.4]]), 0);
    detail(ctx, k, k.ink, (c) => {
      c.moveTo(-0.26, 0.6);
      c.lineTo(0.26, 0.6);
      for (const x of [-0.17, -0.06, 0.06, 0.17]) {
        c.moveTo(x, 0.5);
        c.lineTo(x, 0.7);
      }
      c.moveTo(0.12, -0.72);
      c.lineTo(0.2, -0.56);
      c.lineTo(0.12, -0.46);
      c.lineTo(0.2, -0.34);
    });
  },
};

const glassEye: Find = {
  w: 1.06, h: 1.06, across: 4, down: 3,
  draw: (ctx, k, random) => {
    const iris = [k.main, k.second, k.gold, k.third][Math.floor(random() * 4)];
    const [dx, dy] = [(random() - 0.5) * 0.2, (random() - 0.5) * 0.16];
    shape(ctx, k, k.shadow ? k.pale : lerpColor(k.pale, '#ffffff', 0.4), circle(0, 0, 0.48), 1.1);
    if (k.shadow) return;
    detail(ctx, k, k.main, (c) => {
      for (const a of [0.4, 2.2, 3.6, 5.2]) {
        c.moveTo(Math.cos(a) * 0.44, Math.sin(a) * 0.44);
        c.quadraticCurveTo(Math.cos(a + 0.2) * 0.38, Math.sin(a + 0.2) * 0.38, Math.cos(a) * 0.32, Math.sin(a) * 0.32);
      }
    }, 0.6);
    shape(ctx, k, iris, circle(dx, dy, 0.25));
    shape(ctx, k, k.ink, circle(dx, dy, 0.12), 0);
    shape(ctx, k, '#ffffff', circle(dx - 0.09, dy - 0.1, 0.055), 0);
  },
};

const coin: Find = {
  w: 1.06, h: 1.06, across: 5, down: 3,
  draw: (ctx, k, random) => {
    const metal = random() < 0.62 ? k.gold : k.second;
    const style = Math.floor(random() * 4);
    shape(ctx, k, metal, circle(0, 0, 0.48), 1.1);
    if (k.shadow) return;
    const pen = contrastingColor(metal, [k.ink, k.pale], 1.8);
    line(ctx, k, pen, circle(0, 0, 0.38), 0.8);
    const mark: Trace[] = [star(0, 0, 5, 0.26, 0.11), (c) => c.rect(-0.12, -0.12, 0.24, 0.24), poly([[-0.24, 0.16], [-0.26, -0.16], [-0.11, 0], [0, -0.22], [0.11, 0], [0.26, -0.16], [0.24, 0.16]]), (c) => c.arc(0, 0, 0.2, 0.7, TAU - 0.7)];
    shape(ctx, k, pen, mark[style], 0);
  },
};

const feather: Find = {
  w: 0.7, h: 2, across: 4, down: 1,
  draw: (ctx, k, random) => {
    const fill = random() < 0.5 ? k.main : k.second;
    const vane: Trace = (c) => {
      c.moveTo(0.05, -0.98);
      c.bezierCurveTo(0.42, -0.66, 0.36, 0.2, 0.05, 0.56);
      c.lineTo(-0.02, 0.56);
      c.bezierCurveTo(-0.36, 0.3, -0.3, -0.6, 0.05, -0.98);
    };
    shape(ctx, k, fill, vane, 1.1);
    if (!k.shadow) {
      const band = contrastingColor(fill, [k.pale, k.gold, k.ink], 1.4);
      ctx.save();
      ctx.beginPath();
      vane(ctx);
      ctx.clip();
      for (let i = 0; i < 4; i++) {
        const y = -0.56 + i * 0.29;
        shape(ctx, k, band, poly([[0.02, y + 0.06], [0.5, y - 0.2], [0.5, y - 0.08], [0.02, y + 0.16], [-0.5, y - 0.08], [-0.5, y - 0.2]]), 0);
      }
      ctx.restore();
      line(ctx, k, k.ink, vane, 1.1);
      detail(ctx, k, k.ink, (c) => {
        c.moveTo(0.3, -0.06);
        c.lineTo(0.16, 0.04);
        c.moveTo(-0.24, 0.12);
        c.lineTo(-0.12, 0.2);
      });
    }
    line(ctx, k, k.shadow ? fill : k.ink, (c) => {
      c.moveTo(0.05, -0.9);
      c.quadraticCurveTo(-0.0, 0.2, -0.06, 0.98);
    }, 1.5);
  },
};

const compass: Find = {
  w: 1.5, h: 1.8, across: 1, down: 1,
  draw: (ctx, k) => {
    line(ctx, k, k.shadow ? k.gold : k.ink, circle(0, -0.74, 0.12), 3);
    line(ctx, k, k.gold, circle(0, -0.74, 0.12), 1.6);
    shape(ctx, k, k.gold, circle(0, 0.14, 0.72), 1.2);
    shape(ctx, k, k.pale, circle(0, 0.14, 0.57));
    if (k.shadow) return;
    ctx.save();
    ctx.translate(0, 0.14);
    detail(ctx, k, k.ink, (c) => {
      for (let i = 0; i < 24; i++) {
        const a = (i * TAU) / 24;
        c.moveTo(Math.cos(a) * 0.53, Math.sin(a) * 0.53);
        c.lineTo(Math.cos(a) * (i % 6 ? 0.47 : 0.41), Math.sin(a) * (i % 6 ? 0.47 : 0.41));
      }
    });
    shape(ctx, k, k.second, star(0, 0, 4, 0.38, 0.11), 0.8);
    ctx.rotate(0.6);
    shape(ctx, k, k.main, poly([[0, -0.46], [0.09, 0], [-0.09, 0]]), 0.9);
    shape(ctx, k, k.ink, poly([[0, 0.46], [0.09, 0], [-0.09, 0]]), 0.9);
    shape(ctx, k, k.gold, circle(0, 0, 0.055));
    ctx.restore();
  },
};

const pin = (ctx: Ctx, k: Kit, y: number, from: number) => {
  if (k.shadow) return;
  line(ctx, k, k.ink, (c) => {
    c.moveTo(0, from);
    c.lineTo(0, y);
  }, 0.9);
  shape(ctx, k, k.gold, circle(0, y, 0.055), 0.8);
};

const beetle: Find = {
  w: 1.3, h: 1.6, across: 4, down: 2,
  draw: (ctx, k, random) => {
    const [shell, trim] = random() < 0.5 ? [k.main, k.second] : [k.second, k.main];
    mirrored(ctx, () => {
      line(ctx, k, k.shadow ? k.main : k.ink, (c) => {
        for (const [x0, y0, x1, y1, x2, y2] of [[0.24, -0.26, 0.5, -0.4, 0.58, -0.66], [0.32, 0.02, 0.58, 0.02, 0.64, 0.2], [0.28, 0.3, 0.54, 0.44, 0.56, 0.72], [0.08, -0.62, 0.14, -0.78, 0.34, -0.8]]) {
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.lineTo(x2, y2);
        }
      }, 1.8);
    });
    shape(ctx, k, trim, (c) => c.ellipse(0, -0.56, 0.17, 0.15, 0, 0, TAU));
    shape(ctx, k, trim, smooth([[-0.3, -0.2], [-0.27, -0.42], [0, -0.52], [0.27, -0.42], [0.3, -0.2], [0, -0.14]]), 1.1);
    shape(ctx, k, shell, (c) => {
      c.moveTo(0, -0.24);
      c.bezierCurveTo(0.44, -0.28, 0.48, 0.42, 0, 0.72);
      c.bezierCurveTo(-0.48, 0.42, -0.44, -0.28, 0, -0.24);
    }, 1.2);
    if (k.shadow) return;
    line(ctx, k, k.ink, (c) => {
      c.moveTo(0, -0.24);
      c.lineTo(0, 0.7);
    });
    const spot = contrastingColor(shell, [k.gold, k.pale, k.ink], 1.4);
    mirrored(ctx, () => {
      shape(ctx, k, spot, (c) => c.ellipse(0.17, 0.0, 0.075, 0.1, 0, 0, TAU), 0);
      shape(ctx, k, spot, (c) => c.ellipse(0.15, 0.3, 0.06, 0.08, 0, 0, TAU), 0);
    });
    pin(ctx, k, -0.08, 0.06);
  },
};

const butterfly: Find = {
  w: 2, h: 1.5, across: 2, down: 2,
  draw: (ctx, k, random) => {
    const [wing, low] = random() < 0.5 ? [k.main, k.third] : [k.second, k.main];
    mirrored(ctx, () => {
      shape(ctx, k, low, smooth([[0.06, 0.02], [0.5, 0.06], [0.66, 0.36], [0.44, 0.66], [0.2, 0.5]]), 1.1);
      shape(ctx, k, wing, smooth([[0.05, -0.08], [0.34, -0.52], [0.84, -0.68], [0.94, -0.4], [0.7, 0.0], [0.3, 0.1]]), 1.1);
      if (k.shadow) return;
      const spot = contrastingColor(wing, [k.gold, k.pale, k.ink], 1.4);
      shape(ctx, k, spot, (c) => c.ellipse(0.66, -0.4, 0.13, 0.09, -0.5, 0, TAU), 0);
      shape(ctx, k, contrastingColor(low, [k.pale, k.gold, k.ink], 1.4), circle(0.42, 0.36, 0.085), 0);
      detail(ctx, k, k.ink, (c) => {
        c.moveTo(0.08, -0.08);
        c.quadraticCurveTo(0.36, -0.2, 0.5, -0.5);
        c.moveTo(0.08, -0.05);
        c.quadraticCurveTo(0.4, -0.08, 0.72, -0.12);
      });
    });
    shape(ctx, k, k.ink, (c) => c.ellipse(0, 0.04, 0.055, 0.34, 0, 0, TAU), 0);
    line(ctx, k, k.ink, (c) => {
      c.moveTo(0.02, -0.28);
      c.quadraticCurveTo(0.08, -0.52, 0.2, -0.6);
      c.moveTo(-0.02, -0.28);
      c.quadraticCurveTo(-0.08, -0.52, -0.2, -0.6);
    });
    pin(ctx, k, -0.06, 0.06);
  },
};

const bottle: Find = {
  w: 0.95, h: 1.9, across: 4, down: 1, stands: true,
  draw: (ctx, k, random) => {
    const fill = [k.main, k.second, k.gold][Math.floor(random() * 3)];
    const level = 0.02 + random() * 0.36;
    shape(ctx, k, k.third, poly([[-0.14, -0.94], [0.14, -0.94], [0.11, -0.66], [-0.11, -0.66]]));
    const body: Trace = (c) => {
      c.moveTo(-0.15, -0.72);
      c.lineTo(-0.15, -0.42);
      c.quadraticCurveTo(-0.44, -0.3, -0.44, 0.0);
      c.lineTo(-0.44, 0.82);
      c.quadraticCurveTo(-0.44, 0.94, -0.32, 0.94);
      c.lineTo(0.32, 0.94);
      c.quadraticCurveTo(0.44, 0.94, 0.44, 0.82);
      c.lineTo(0.44, 0.0);
      c.quadraticCurveTo(0.44, -0.3, 0.15, -0.42);
      c.lineTo(0.15, -0.72);
      c.closePath();
    };
    shape(ctx, k, k.glass, body, 0);
    if (!k.shadow) {
      ctx.save();
      ctx.beginPath();
      body(ctx);
      ctx.clip();
      ctx.fillStyle = fill;
      ctx.fillRect(-0.5, level, 1, 1);
      shape(ctx, k, lerpColor(fill, k.pale, 0.4), (c) => c.ellipse(0, level, 0.44, 0.07, 0, 0, TAU), 0.6);
      ctx.restore();
      shape(ctx, k, k.pale, (c) => c.rect(-0.27, 0.34, 0.54, 0.34), 0.8);
      line(ctx, k, k.ink, body, 1.2);
      line(ctx, k, '#ffffff', (c) => {
        c.moveTo(-0.32, 0.02);
        c.lineTo(-0.32, 0.24);
      }, 1.6);
    }
    shape(ctx, k, k.glass, (c) => c.ellipse(0, -0.7, 0.2, 0.05, 0, 0, TAU));
  },
};

const watch: Find = {
  w: 1.4, h: 1.9, across: 1, down: 1,
  draw: (ctx, k) => {
    line(ctx, k, k.gold, (c) => {
      c.moveTo(0, -0.82);
      c.bezierCurveTo(0.5, -1.1, 0.9, -0.6, 0.62, -0.3);
    }, 2.6);
    shape(ctx, k, k.gold, (c) => c.rect(-0.08, -0.8, 0.16, 0.22));
    shape(ctx, k, k.gold, circle(0, 0.2, 0.68), 1.2);
    shape(ctx, k, k.pale, circle(0, 0.2, 0.55));
    if (k.shadow) return;
    line(ctx, k, k.ink, (c) => {
      for (let i = 0; i < 12; i++) {
        const a = (i * TAU) / 12;
        c.moveTo(Math.cos(a) * 0.48, 0.2 + Math.sin(a) * 0.48);
        c.lineTo(Math.cos(a) * 0.4, 0.2 + Math.sin(a) * 0.4);
      }
    });
    line(ctx, k, k.ink, (c) => {
      c.moveTo(-0.17, 0.0);
      c.lineTo(0, 0.2);
      c.lineTo(0.12, -0.17);
    }, 1.8);
    line(ctx, k, k.main, circle(0, 0.42, 0.1), 0.9);
    shape(ctx, k, k.main, circle(0, 0.2, 0.045), 0);
  },
};

const coral: Find = {
  w: 1.7, h: 1.8, across: 1, down: 1, stands: true,
  draw: (ctx, k) => {
    const branches: readonly (readonly number[])[] = [
      [0, 0.72, 0, 0.3, -0.04, -0.1], [-0.04, -0.1, -0.1, -0.5, -0.02, -0.84], [0, 0.34, -0.42, 0.24, -0.56, -0.16], [-0.56, -0.16, -0.72, -0.3, -0.7, -0.56], [-0.5, 0.0, -0.36, -0.2, -0.4, -0.5],
      [0, 0.2, 0.36, 0.14, 0.44, -0.2], [0.44, -0.2, 0.44, -0.5, 0.32, -0.74], [0.43, -0.12, 0.66, -0.2, 0.72, -0.48], [-0.06, -0.3, 0.12, -0.4, 0.14, -0.62], [0.2, 0.16, 0.5, 0.3, 0.7, 0.14],
    ];
    const trace: Trace = (c) => {
      for (const [x0, y0, cx, cy, x1, y1] of branches) {
        c.moveTo(x0, y0);
        c.quadraticCurveTo(cx, cy, x1, y1);
      }
    };
    if (!k.shadow) line(ctx, k, k.ink, trace, 0.17 / k.lw + 2);
    line(ctx, k, k.main, trace, 0.17 / k.lw);
    detail(ctx, k, lerpColor(k.main, k.pale, 0.6), trace, 0.9);
    shape(ctx, k, k.third, (c) => c.ellipse(0, 0.78, 0.5, 0.12, 0, 0, TAU), 1.1);
  },
};

const magnifier: Find = {
  w: 1.1, h: 2, across: 2, down: 1,
  draw: (ctx, k) => {
    shape(ctx, k, k.third, (c) => {
      c.moveTo(-0.075, 0.18);
      c.lineTo(0.075, 0.18);
      c.lineTo(0.12, 0.9);
      c.quadraticCurveTo(0, 1.02, -0.12, 0.9);
      c.closePath();
    }, 1.1);
    shape(ctx, k, k.gold, (c) => c.rect(-0.1, 0.06, 0.2, 0.18));
    shape(ctx, k, k.gold, circle(0, -0.44, 0.52), 1.2);
    shape(ctx, k, k.glass, circle(0, -0.44, 0.4));
    if (!k.shadow) line(ctx, k, '#ffffff', (c) => c.arc(0, -0.44, 0.29, Math.PI * 1.05, Math.PI * 1.45), 2);
  },
};

const starfish: Find = {
  w: 1.7, h: 1.6, across: 3, down: 2,
  draw: (ctx, k, random) => {
    const fill = random() < 0.5 ? k.main : k.gold;
    shape(ctx, k, fill, smooth(Array.from({ length: 10 }, (_, i): Vec => {
      const r = i % 2 ? 0.33 : 0.86;
      return [Math.sin((i * TAU) / 10) * r, 0.06 - Math.cos((i * TAU) / 10) * r];
    })), 1.2);
    if (k.shadow) return;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      for (let n = 1; n < 5; n++) {
        const [x, y] = [Math.sin((i * TAU) / 5) * n * 0.155, 0.06 - Math.cos((i * TAU) / 5) * n * 0.155];
        ctx.moveTo(x + 0.04, y);
        ctx.arc(x, y, 0.046 - n * 0.005, 0, TAU);
      }
    }
    ctx.fillStyle = contrastingColor(fill, [k.pale, k.ink], 1.4);
    ctx.fill();
  },
};

const ring: Find = {
  w: 1, h: 1.3, across: 4, down: 2,
  draw: (ctx, k, random) => {
    const gem = [k.main, k.second, k.third][Math.floor(random() * 3)];
    if (!k.shadow) line(ctx, k, k.ink, circle(0, 0.22, 0.34), 0.13 / k.lw + 2);
    line(ctx, k, k.gold, circle(0, 0.22, 0.34), 0.13 / k.lw);
    shape(ctx, k, gem, poly([[-0.2, -0.56], [0.2, -0.56], [0.34, -0.36], [0, -0.04], [-0.34, -0.36]]), 1.1);
    shape(ctx, k, k.shadow ? gem : lerpColor(gem, k.pale, 0.55), poly([[-0.2, -0.56], [0.2, -0.56], [0.11, -0.36], [-0.11, -0.36]]), k.fine ? 0.7 : 0);
    detail(ctx, k, k.ink, (c) => {
      c.moveTo(-0.34, -0.36);
      c.lineTo(0.34, -0.36);
      c.moveTo(-0.11, -0.36);
      c.lineTo(0, -0.04);
      c.lineTo(0.11, -0.36);
    });
  },
};

const trilobite: Find = {
  w: 1.05, h: 1.45, across: 4, down: 2,
  draw: (ctx, k, random) => {
    const fill = random() < 0.5 ? k.third : k.main;
    const light = k.shadow ? fill : lerpColor(fill, k.pale, 0.45);
    for (let i = 6; i >= 0; i--) {
      const y = -0.16 + i * 0.12;
      const half = 0.47 - i * i * 0.0085;
      shape(ctx, k, fill, (c) => {
        c.moveTo(-half, y + 0.1);
        c.quadraticCurveTo(-half * 0.7, y - 0.1, 0, y - 0.1);
        c.quadraticCurveTo(half * 0.7, y - 0.1, half, y + 0.1);
        c.quadraticCurveTo(half * 0.6, y + 0.13, 0, y + 0.13);
        c.quadraticCurveTo(-half * 0.6, y + 0.13, -half, y + 0.1);
      }, 0.9);
      shape(ctx, k, light, (c) => c.ellipse(0, y + 0.03, 0.15 - i * 0.012, 0.09, 0, 0, TAU), k.fine ? 0.7 : 0);
    }
    shape(ctx, k, fill, (c) => {
      c.moveTo(-0.52, -0.02);
      c.bezierCurveTo(-0.52, -0.86, 0.52, -0.86, 0.52, -0.02);
      c.quadraticCurveTo(0.36, -0.2, 0, -0.18);
      c.quadraticCurveTo(-0.36, -0.2, -0.52, -0.02);
    }, 1.1);
    shape(ctx, k, light, (c) => c.ellipse(0, -0.38, 0.17, 0.2, 0, 0, TAU), 0.8);
    if (k.shadow) return;
    mirrored(ctx, () => shape(ctx, k, k.ink, (c) => c.ellipse(0.3, -0.36, 0.06, 0.09, 0.4, 0, TAU), 0));
  },
};

const bellJar: Find = {
  w: 1.4, h: 2, across: 1, down: 1, stands: true,
  draw: (ctx, k, random) => {
    const dome: Trace = (c) => {
      c.moveTo(-0.52, 0.72);
      c.lineTo(-0.52, -0.28);
      c.bezierCurveTo(-0.52, -0.98, 0.52, -0.98, 0.52, -0.28);
      c.lineTo(0.52, 0.72);
      c.closePath();
    };
    shape(ctx, k, k.glass, dome, 0);
    if (!k.shadow) {
      shape(ctx, k, k.third, (c) => c.ellipse(0, 0.7, 0.44, 0.13, 0, Math.PI, TAU));
      if (random() < 0.5) {
        for (const [x, y, r, fill] of [[-0.12, 0.02, 0.3, k.main], [0.22, 0.34, 0.18, k.second]] as const) {
          shape(ctx, k, k.pale, poly([[x - r * 0.24, 0.66], [x - r * 0.2, y], [x + r * 0.2, y], [x + r * 0.24, 0.66]]));
          shape(ctx, k, fill, (c) => {
            c.moveTo(x - r, y);
            c.bezierCurveTo(x - r * 0.9, y - r * 1.4, x + r * 0.9, y - r * 1.4, x + r, y);
            c.quadraticCurveTo(x, y + r * 0.34, x - r, y);
          });
          shape(ctx, k, k.pale, (c) => {
            for (const [dx, dy, s] of [[-0.4, -0.38, 0.13], [0.15, -0.65, 0.16], [0.5, -0.25, 0.11]]) circle(x + dx * r, y + dy * r, s * r)(c);
          }, 0);
        }
      } else {
        line(ctx, k, k.second, (c) => {
          c.moveTo(0, 0.68);
          c.quadraticCurveTo(-0.08, 0.2, 0, -0.18);
        }, 2.4);
        for (const [x, y, a] of [[-0.03, 0.36, -0.5], [-0.03, 0.24, 3.6], [-0.03, 0.46, 3.9]]) shape(ctx, k, k.second, (c) => c.ellipse(x + Math.cos(a) * 0.16, y + Math.sin(a) * 0.16, 0.16, 0.065, a, 0, TAU), 0.8);
        for (let i = 0; i < 6; i++) shape(ctx, k, k.main, (c) => c.ellipse(Math.cos((i * TAU) / 6) * 0.13, -0.26 + Math.sin((i * TAU) / 6) * 0.13, 0.13, 0.1, (i * TAU) / 6, 0, TAU), 0.8);
        shape(ctx, k, k.gold, circle(0, -0.26, 0.08), 0.8);
      }
      line(ctx, k, k.ink, dome, 1.2);
      line(ctx, k, '#ffffff', (c) => {
        c.moveTo(-0.38, 0.1);
        c.lineTo(-0.38, -0.26);
        c.quadraticCurveTo(-0.36, -0.5, -0.24, -0.6);
      }, 1.8);
    }
    shape(ctx, k, k.gold, circle(0, -0.86, 0.09));
    shape(ctx, k, k.third, (c) => c.rect(-0.66, 0.7, 1.32, 0.2), 1.2);
  },
};

const globe: Find = {
  w: 1.4, h: 1.9, across: 1, down: 1, stands: true,
  draw: (ctx, k) => {
    shape(ctx, k, k.third, poly([[-0.05, 0.4], [0.05, 0.4], [0.08, 0.74], [0.36, 0.92], [-0.36, 0.92], [-0.08, 0.74]]), 1.1);
    line(ctx, k, k.shadow ? k.gold : k.ink, (c) => c.arc(0, -0.2, 0.67, -0.9, Math.PI - 0.5), 4);
    line(ctx, k, k.gold, (c) => c.arc(0, -0.2, 0.67, -0.9, Math.PI - 0.5), 2.4);
    shape(ctx, k, k.second, circle(0, -0.2, 0.57), 1.2);
    if (k.shadow) return;
    ctx.save();
    ctx.beginPath();
    circle(0, -0.2, 0.56)(ctx);
    ctx.clip();
    const land = contrastingColor(k.second, [k.main, k.gold, k.pale], 1.3);
    shape(ctx, k, land, smooth([[-0.5, -0.52], [-0.16, -0.62], [-0.06, -0.42], [-0.24, -0.3], [-0.2, -0.1], [-0.3, 0.16], [-0.42, -0.06], [-0.6, -0.24]]), 0.8);
    shape(ctx, k, land, smooth([[0.12, -0.6], [0.5, -0.46], [0.56, -0.2], [0.36, -0.16], [0.3, 0.1], [0.14, 0.0], [0.06, -0.24]]), 0.8);
    detail(ctx, k, k.pale, (c) => {
      c.ellipse(0, -0.2, 0.26, 0.57, 0, 0, TAU);
      c.moveTo(-0.57, -0.2);
      c.quadraticCurveTo(0, -0.06, 0.57, -0.2);
    }, 0.6);
    ctx.restore();
  },
};

const pinecone: Find = {
  w: 1.1, h: 1.5, across: 3, down: 1, stands: true,
  draw: (ctx, k) => {
    shape(ctx, k, k.third, (c) => c.ellipse(0, 0.05, 0.42, 0.62, 0, 0, TAU), 1.1);
    for (let row = 0; row < 6; row++) {
      const y = 0.56 - row * 0.21;
      const half = [0.3, 0.44, 0.48, 0.42, 0.31, 0.16][row];
      const count = [3, 4, 4, 4, 3, 2][row];
      for (let i = 0; i < count; i++) {
        const x = count === 1 ? 0 : -half + (2 * half * (i + 0.5)) / count;
        const r = half / count + 0.045;
        shape(ctx, k, k.shadow ? k.third : lerpColor(row % 2 ? k.gold : k.third, k.pale, row % 2 ? 0.45 : 0.12), (c) => {
          c.moveTo(x - r, y - 0.09);
          c.quadraticCurveTo(x - r, y + 0.12, x, y + 0.15);
          c.quadraticCurveTo(x + r, y + 0.12, x + r, y - 0.09);
          c.quadraticCurveTo(x, y - 0.22, x - r, y - 0.09);
        }, 0.9);
      }
    }
  },
};

const die: Find = {
  w: 1.2, h: 1.25, across: 3, down: 2,
  draw: (ctx, k, random) => {
    const fill = random() < 0.5 ? k.pale : k.main;
    const pip = contrastingColor(fill, [k.ink, k.pale], 2);
    const [a, b, c, d]: Vec[] = [[0, -0.58], [0.52, -0.3], [0, -0.02], [-0.52, -0.3]];
    const down = (p: Vec): Vec => [p[0], p[1] + 0.58];
    const shade = (t: number) => (k.shadow ? fill : lerpColor(fill, k.ink, t));
    shape(ctx, k, fill, poly([a, b, c, d]), 1.1);
    shape(ctx, k, shade(0.1), poly([d, c, down(c), down(d)]), 1.1);
    shape(ctx, k, shade(0.28), poly([c, b, down(b), down(c)]), 1.1);
    if (k.shadow) return;
    ctx.beginPath();
    for (const [x, y] of [[0, -0.3], [-0.37, -0.06], [-0.15, 0.33], [-0.26, 0.13], [0.14, 0.05], [0.38, 0.23], [0.14, 0.36], [0.38, -0.08]]) {
      ctx.moveTo(x + 0.06, y);
      ctx.ellipse(x, y, 0.06, 0.055, 0, 0, TAU);
    }
    ctx.fillStyle = pip;
    ctx.fill();
  },
};

const LARGE: Find[] = [nautilus, skull, bellJar, globe, crystals, coral, compass, watch, agate];
const ROWS: Find[] = [egg, glassEye, coin, beetle, scallop, trilobite, ring, starfish, die, butterfly];
const TALL: Find[] = [key, bottle, feather, whelk, magnifier, pinecone];

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Runs on from box to box, so neighbours get different finds, colours and drawers. */
  turn: number;
  random: Rand;
}

const ROW_HEIGHTS = [0.44, 0.22, 0.52, 0.24, 0.4, 0.23];

// scheme-mode: semantic — a brown hue as wood, bg and strong hues as back walls, finds in the paints that stand out from each wall
export const curiosityCabinetDrawers: PatternGenerator = {
  name: 'curiosity-cabinet-drawers',
  displayName: 'Curiosity Cabinet Drawers',
  description:
    'A cabinet of curiosities: wooden boxes and small drawers of different sizes full of finds such as shells, eggs, old keys, minerals, a skull, glass eyes, coins, feathers, a compass, bottles and pinned beetles',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const treasures = getParam(options, paramDefs, 'treasures');
    const openDrawers = getParam(options, paramDefs, 'openDrawers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const thin = 1 / unit;

    // ── Colours ──
    const onWhite = (color: string) => contrastRatio(color, '#ffffff');
    const tones = [...new Set([bg, ...fgColors])].sort((a, b) => onWhite(a) - onWhite(b));
    const [light, dark] = [tones[0], tones[tones.length - 1]];
    const night = onWhite(bg) > contrastRatio(bg, '#000000');
    const ink = lerpColor(dark, '#000000', onWhite(dark) < 9 ? 0.45 : 0.1);
    const pale = lerpColor(light, '#ffffff', onWhite(light) > 1.5 ? 0.35 : 0.25);
    const clear = tones.filter((color) => color !== light && color !== dark);
    const paints = clear.length > 2 ? clear : [...clear, ...[0.2, 0.42, 0.62, 0.8].map((t) => lerpColor(dark, light, t))];
    const gold = nearestHue(paints, 44);
    const brown = nearestHue(withoutColor(paints, gold), 18);
    const wood = lerpColor(brown, ink, contrastRatio(brown, ink) > 4 ? 0.52 : 0.3);
    const woodLit = lerpColor(wood, gold, 0.36);
    const woodDeep = lerpColor(wood, ink, 0.5);
    const deepen = (color: string) => (contrastRatio(color, ink) > 3.2 ? lerpColor(color, ink, 0.42) : color);
    const strong = withoutColor(withoutColor(paints, gold), brown);
    const walls = night
      ? [bg, deepen(strong[0]), pale, deepen(strong[strong.length - 1]), lerpColor(bg, brown, 0.35), lerpColor(pale, gold, 0.35)]
      : [bg, deepen(strong[strong.length - 1]), lerpColor(bg, gold, 0.4), deepen(strong[0]), bg, lerpColor(bg, strong[Math.floor(strong.length / 2)], 0.35)];

    const kits = walls.map((wall, w) => {
      const clearOf = paints.filter((color) => contrastRatio(color, wall) >= 1.6);
      const list = clearOf.length > 2 ? clearOf : [...clearOf, ...[0.15, 0.5, 0.85].map((t) => lerpColor(ink, pale, t)).filter((color) => contrastRatio(color, wall) >= 1.6)];
      const from = (i: number) => list[wrapIndex(i + w, list.length)];
      const metal = contrastRatio(gold, wall) >= 1.35 ? gold : from(3);
      return (turn: number, lw: number, fine: boolean): Kit => ({
        main: from(turn),
        second: from(turn + 1),
        third: lerpColor(from(turn + 2), ink, 0.12),
        gold: metal,
        pale,
        ink,
        glass: lerpColor(wall, contrastRatio(wall, pale) > 1.6 ? pale : strong[0], contrastRatio(wall, pale) > 1.6 ? 0.38 : 0.2),
        lw,
        fine,
        shadow: false,
      });
    });
    const shadeKit = (color: string, lw: number): Kit => ({ main: color, second: color, third: color, gold: color, pale: color, ink: color, glass: color, lw, fine: false, shadow: true });

    // ── Shelves and boxes ──
    const [shift, startY, startX, order, closedFrom, wallFrom] = Array.from({ length: 6 }, (_, i) => place(0, i)());
    const deck = (finds: readonly Find[], id: number) =>
      finds.map((find, i) => ({ find, sort: place(5, id, i)() })).sort((a, b) => a.sort - b.sort).map(({ find }) => find);
    const decks = { large: deck(LARGE, 0), rows: deck(ROWS, 1), tall: deck(TALL, 2) };
    const heightOf = (j: number) => ROW_HEIGHTS[wrapIndex(j + Math.floor(shift * ROW_HEIGHTS.length), ROW_HEIGHTS.length)] * boxSize * (0.94 + place(1, j)() * 0.12);
    const boxes: Box[] = [];
    const add = (x: number, y: number, w: number, h: number, turn: number, id: readonly number[]) => {
      if (seen(x + w / 2, y + h / 2, Math.hypot(w, h) / 2)) boxes.push({ x, y, w, h, turn, random: place(4, ...id) });
    };
    const fillRow = (j: number, y: number, h: number) => {
      const cell = (i: number, x: number, w: number) => {
        const random = place(3, j, i);
        const [style, split] = [random(), 0.42 + random() * 0.16];
        const turn = i * 2 + j * 5;
        if (h > 0.31 * boxSize && w > 0.5 * boxSize) {
          const side = w * (0.36 + split * 0.2);
          const [a, b] = style < 0.5 ? [x, x + side] : [x + w - side, x];
          add(a, y, side, h, turn, [j, i, 0]);
          add(b, y, w - side, h * split, turn + 1, [j, i, 1]);
          add(b, y + h * split, w - side, h * (1 - split), turn + 3, [j, i, 2]);
        } else if (h > 0.31 * boxSize && style < 0.42 && w > 0.26 * boxSize) {
          add(x, y, w, h * split, turn, [j, i, 0]);
          add(x, y + h * split, w, h * (1 - split), turn + 1, [j, i, 1]);
        } else add(x, y, w, h, turn, [j, i, 0]);
      };
      const widthOf = (i: number) => {
        const random = place(2, j, i);
        const list = h > 0.31 * boxSize ? [0.38, 0.7, 0.3, 0.46] : [0.44, 0.26, 0.56, 0.34];
        return list[wrapIndex(i + Math.floor(random() * 2), 4)] * boxSize * (0.92 + random() * 0.16);
      };
      const origin = (startX - 0.5 + (place(6, j)() - 0.5) * 0.7) * 0.6;
      for (let i = 0, x = origin; x < halfW + 0.1; i++) {
        const w = widthOf(i);
        cell(i, x, w);
        x += w;
      }
      for (let i = -1, x = origin; x > -halfW - 0.1; i--) {
        const w = widthOf(i);
        x -= w;
        cell(i, x, w);
      }
    };
    const firstY = (startY - 0.5) * 0.4 - 0.2;
    for (let j = 0, y = firstY; y < halfH + 0.1; j++) {
      const h = heightOf(j);
      fillRow(j, y, h);
      y += h;
    }
    for (let j = -1, y = firstY; y > -halfH - 0.1; j--) {
      const h = heightOf(j);
      y -= h;
      fillRow(j, y, h);
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.fillStyle = wood;
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);
    const rect = (color: string, x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    const quad = (color: string, points: readonly Vec[]) => {
      ctx.beginPath();
      poly(points)(ctx);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const hair = Math.max(0.0035, thin * 0.8);

    const put = (find: Find, kit: Kit, dark: string, x: number, y: number, s: number, lean: number, seedOf: () => Rand) => {
      const lw = Math.max(0.0042, thin * 0.85) / s;
      for (const k of [shadeKit(dark, lw), { ...kit, lw }]) {
        const drop = k.shadow ? 0.011 : 0;
        ctx.save();
        ctx.translate(x + drop, y + drop);
        ctx.rotate(lean);
        ctx.scale(s, s);
        find.draw(ctx, k, seedOf());
        ctx.restore();
      }
    };

    /** The front of a drawer: raised panel, empty label in a brass frame, handle. */
    const front = (x: number, y: number, w: number, h: number, random: Rand) => {
      const style = random();
      rect(woodDeep, x - hair, y - hair, w + hair * 2, h + hair * 2);
      rect(lerpColor(wood, woodLit, 0.6), x, y, w, h);
      const inset = Math.min(0.02, h * 0.12);
      quad(woodLit, [[x, y], [x + w, y], [x + w - inset, y + inset], [x + inset, y + inset], [x + inset, y + h - inset], [x, y + h]]);
      quad(lerpColor(wood, ink, 0.2), [[x + w, y + h], [x, y + h], [x + inset, y + h - inset], [x + w - inset, y + h - inset], [x + w - inset, y + inset], [x + w, y]]);
      const metal = contrastingColor(wood, [gold, pale, ink], 1.6);
      const cx = x + w / 2;
      const labelW = Math.min(0.13, w * 0.42);
      const labelH = Math.min(0.055, h * 0.27);
      const labelY = y + h * 0.33;
      rect(ink, cx - labelW / 2 - hair * 1.6, labelY - labelH / 2 - hair * 1.6, labelW + hair * 3.2, labelH + hair * 3.2);
      rect(metal, cx - labelW / 2 - hair * 0.6, labelY - labelH / 2 - hair * 0.6, labelW + hair * 1.2, labelH + hair * 1.2);
      const rim = Math.max(0.0055, thin);
      rect(night ? lerpColor(pale, gold, 0.2) : pale, cx - labelW / 2 + rim, labelY - labelH / 2 + rim, labelW - rim * 2, labelH - rim * 2);
      const handles = w > 0.34 * boxSize && style < 0.5 ? [-0.27, 0.27] : [0];
      const r = Math.min(0.026, h * 0.13);
      const hy = y + h * 0.68;
      ctx.lineWidth = hair;
      ctx.strokeStyle = ink;
      for (const dx of handles) {
        const hx = cx + dx * w;
        ctx.beginPath();
        ctx.arc(hx + r * 0.35, hy + r * 0.45, r, 0, TAU);
        ctx.fillStyle = lerpColor(wood, ink, 0.55);
        ctx.fill();
        ctx.beginPath();
        if (style > 0.7) {
          ctx.moveTo(hx - r * 1.9, hy + r * 0.5);
          ctx.bezierCurveTo(hx - r * 1.7, hy - r * 1.4, hx + r * 1.7, hy - r * 1.4, hx + r * 1.9, hy + r * 0.5);
          ctx.closePath();
        } else ctx.arc(hx, hy, r, 0, TAU);
        ctx.fillStyle = metal;
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(hx - r * 0.3, hy - r * 0.35, r * 0.28, 0, TAU);
        ctx.fillStyle = lerpColor(metal, '#ffffff', 0.6);
        ctx.fill();
      }
    };

    for (const { x, y, w, h, turn, random } of boxes) {
      const [ox, oy, ow, oh] = [x + WOOD / 2, y + WOOD / 2, w - WOOD, h - WOOD];
      const [choice, lay, seedA] = [random(), random(), random()];
      const closed = h < 0.33 * boxSize && (wrapIndex(turn * 4 + Math.floor(closedFrom * 9), 9) + 0.5) / 9 >= openDrawers - 0.12 && openDrawers < 0.995;
      // Light edge above, dark edge below each opening
      rect(woodLit, x + WOOD * 0.3, y + h - WOOD * 0.5, w - WOOD * 0.6, Math.max(hair, WOOD * 0.2));
      if (closed) {
        rect(ink, ox, oy, ow, oh);
        front(ox + 0.004, oy + 0.004, ow - 0.008, oh - 0.008, random);
        continue;
      }
      const wallAt = wrapIndex(turn + Math.floor(turn / 4) + Math.floor(wallFrom * walls.length), walls.length);
      const wall = walls[wallAt];
      const dusk = lerpColor(wall, ink, contrastRatio(wall, ink) > 3 ? 0.3 : 0.5);
      const d = Math.min(DEPTH, ow * 0.12, oh * 0.12);
      const [bx, by, bw, bh] = [ox + d, oy + d, ow - d * 2, oh - d * 2];
      // Four inner sides: the light falls in from the upper left
      quad(lerpColor(wall, ink, 0.62), [[ox, oy], [ox + ow, oy], [bx + bw, by], [bx, by]]);
      quad(lerpColor(wall, ink, 0.46), [[ox, oy], [bx, by], [bx, by + bh], [ox, oy + oh]]);
      quad(lerpColor(wall, ink, 0.2), [[ox + ow, oy], [ox + ow, oy + oh], [bx + bw, by + bh], [bx + bw, by]]);
      quad(lerpColor(wall, pale, 0.3), [[ox, oy + oh], [bx, by + bh], [bx + bw, by + bh], [ox + ow, oy + oh]]);
      rect(wall, bx, by, bw, bh);
      const cast = Math.min(0.034, bh * 0.16, bw * 0.16);
      quad(dusk, [[bx, by], [bx + bw, by], [bx + bw, by + cast * 0.7], [bx + cast, by + cast], [bx + cast * 0.7, by + bh], [bx, by + bh]]);
      ctx.strokeStyle = ink;
      ctx.lineWidth = hair;
      ctx.strokeRect(ox, oy, ow, oh);

      const ratio = bw / bh;
      const pulled = h < 0.33 * boxSize && ratio > 1.15 && choice < 0.16;
      const family = pulled ? 'tall' : bh > 0.24 * boxSize && ratio < 1.5 ? (ratio > 0.72 && lay < 0.8 ? 'large' : 'tall') : ratio < 0.95 ? 'tall' : 'rows';
      const list = decks[family];
      const find = list[wrapIndex(turn + Math.floor(order * list.length), list.length)];
      const kit = kits[wallAt](turn, 1, bh * unit > 46);
      const own = Math.floor(seedA * 1e6);
      const seedOf = (n: number) => () => place(7, own, n);

      if (pulled) {
        // A drawer drawn halfway out, with the tops of long things looking over its front
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox, oy, ow, oh);
        ctx.clip();
        const count = Math.max(1, Math.round((bw / (bh * 0.42)) * (0.3 + treasures * 0.7)));
        for (let n = 0; n < count; n++) {
          const peek = [feather, key, bottle, magnifier, feather][wrapIndex(n + turn, 5)];
          const s = (bh * 1.02) / peek.h;
          const lean = (place(7, own, n + 40)() - 0.5) * 0.5;
          put(peek, kits[wallAt](turn + n, 1, bh * unit > 46), dusk, bx + (bw * (n + 0.5)) / count, by + bh * 0.62, s, lean + (peek === key ? Math.PI : 0), seedOf(n));
        }
        ctx.restore();
        const fy = oy + oh * 0.5;
        rect(lerpColor(wood, ink, 0.65), ox - 0.003, oy + oh - 0.004, ow + 0.014, 0.022);
        front(ox - 0.006, fy, ow + 0.012, oh * 0.5 + 0.01, random);
        continue;
      }

      const fullness = Math.max(0, (treasures - 0.2) / 0.8);
      const room = { w: bw * 0.97, h: bh * 0.95 };
      let best = { across: 1, down: 1, s: 0, used: 0 };
      for (let down = 1; down <= find.down; down++) {
        for (let across = 1; across <= find.across; across++) {
          const s = Math.min(room.w / (across * find.w * 1.06), room.h / (down * find.h * 1.06));
          const used = s * s * across * down * find.w * find.h * (lay < 0.5 && down > 1 ? 1.12 : 1) * (across * down > 1 ? 0.8 + fullness * 0.4 : 1);
          if (s * Math.max(find.w, find.h) * unit > 11 && used > best.used) best = { across, down, s, used };
        }
      }
      const across = Math.max(1, Math.round(best.across * (0.25 + 0.75 * fullness)));
      const down = Math.max(1, Math.round(best.down * (0.3 + 0.7 * fullness)));
      const s = Math.min(room.w / (across * find.w * 1.06), room.h / (down * find.h * 1.06)) * (across * down === 1 ? 0.95 : 1);
      if (!(s > 0)) continue;
      const stepX = Math.min(bw / across, find.w * s * 1.7);
      const stepY = bh / down;
      for (let row = 0; row < down; row++) {
        for (let col = 0; col < across; col++) {
          const n = row * across + col;
          const px = bx + bw / 2 + (col - (across - 1) / 2) * stepX;
          const py = find.stands && down === 1 ? oy + oh - d * 0.45 - (find.h / 2) * s : by + stepY * (row + 0.5);
          const lean = find.stands ? 0 : (place(7, own, n + 80)() - 0.5) * (find === key || find === magnifier ? 0.12 : 0.22);
          put(find, kits[wallAt](turn + (family === 'rows' ? 0 : n), 1, bh * unit > 46), dusk, px, py, s, lean, seedOf(n));
        }
      }
    }
    ctx.restore();
  },
};
