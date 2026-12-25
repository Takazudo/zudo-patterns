import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'charmSize', label: 'Charm Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'charmMix', label: 'Charm Mix (a few kinds to every kind)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'steps', label: 'Steps (few and tall to many)', min: 0.8, max: 1.5, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
const STEP = 0.4;

type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
type Vec = readonly [number, number];

/** Paints and moods for one charm. Charms are drawn one unit tall, feet at y = 0. */
interface Kit {
  body: string;
  trim: string;
  accent: string;
  gold: string;
  pale: string;
  ink: string;
  shade: string;
  lw: number;
  fine: boolean;
  /** Too small for lacquer: flat paint only. */
  tiny: boolean;
  /** How far the eyes look up, 0 to 1. */
  up: number;
  tilt: number;
  mood: number;
}

const circle = (x: number, y: number, r: number): Trace => (c) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};

const oval = (x: number, y: number, rx: number, ry: number, turn = 0): Trace => (c) => {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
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

const curve = (...p: number[]): Trace => (c) => {
  c.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 4) c.quadraticCurveTo(p[i], p[i + 1], p[i + 2], p[i + 3]);
};

function shape(ctx: Ctx, k: Kit, fill: string, trace: Trace, outline = 1) {
  ctx.beginPath();
  trace(ctx);
  ctx.fillStyle = fill;
  ctx.fill();
  if (outline > 0) {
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

function inside(ctx: Ctx, trace: Trace, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  draw();
  ctx.restore();
}

/** A lacquered form: flat paint, painted ornament, a shaded right edge and a gloss mark. */
function glossy(ctx: Ctx, k: Kit, fill: string, trace: Trace, ornament?: () => void, gloss?: readonly [number, number, number, number, number]) {
  if (k.tiny && !ornament) {
    shape(ctx, k, fill, trace, 1.25);
    return;
  }
  shape(ctx, k, fill, trace, 0);
  inside(ctx, trace, () => {
    ornament?.();
    if (k.tiny) return;
    ctx.beginPath();
    ctx.rect(-2, -3, 4, 5);
    ctx.save();
    ctx.translate(-0.06, -0.025);
    trace(ctx);
    ctx.restore();
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = k.shade;
    ctx.fill('evenodd');
    ctx.globalAlpha = 1;
    if (gloss) shape(ctx, k, lerpColor(fill, '#ffffff', 0.62), oval(...gloss), 0);
  });
  line(ctx, k, k.ink, trace, 1.25);
}

const mirrored = (ctx: Ctx, draw: (side: number) => void) => {
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(side, 1);
    draw(side);
    ctx.restore();
  }
};

const flower = (ctx: Ctx, k: Kit, x: number, y: number, r: number, petal: string, heart: string) => {
  if (k.tiny) {
    shape(ctx, k, petal, circle(x, y, r * 0.8), 0);
    return;
  }
  ctx.beginPath();
  for (let i = 0; i < 5; i++) circle(x + Math.sin((i * TAU) / 5) * r * 0.56, y - Math.cos((i * TAU) / 5) * r * 0.56, r * 0.46)(ctx);
  ctx.fillStyle = petal;
  ctx.fill();
  shape(ctx, k, heart, circle(x, y, r * 0.3), 0);
};

const bell = (ctx: Ctx, k: Kit, x: number, y: number, r: number) => {
  shape(ctx, k, k.gold, circle(x, y, r));
  if (!k.fine) return;
  line(ctx, k, k.ink, (c) => {
    c.moveTo(x - r * 0.9, y + r * 0.05);
    c.lineTo(x + r * 0.9, y + r * 0.05);
    c.moveTo(x, y + r * 0.35);
    c.lineTo(x, y + r * 0.95);
  }, 0.8);
};

/** A pair of eyes: wide open and looking at the viewer or up, or closed in a smile. */
const eyes = (ctx: Ctx, k: Kit, dx: number, y: number, r: number) => {
  mirrored(ctx, (side) => {
    if (k.mood > 0.72) line(ctx, k, k.ink, (c) => c.arc(dx, y + r * 0.5, r, Math.PI * 1.1, Math.PI * 1.9), 1.7);
    else {
      shape(ctx, k, lerpColor(k.pale, '#ffffff', 0.5), oval(dx, y, r, r * 1.12), 1);
      shape(ctx, k, k.shade, circle(dx, y - r * 0.36 * k.up, r * 0.66), 0);
      shape(ctx, k, '#ffffff', circle(dx - side * r * 0.22, y - r * (0.3 + 0.36 * k.up), r * 0.24), 0);
    }
  });
};

interface Charm {
  /** Width against height. */
  w: number;
  /** Height against the tallest charms. */
  tall: number;
  draw: (ctx: Ctx, k: Kit, random: Rand) => void;
}

const cat: Charm = {
  w: 0.84, tall: 1.06,
  draw: (ctx, k, random) => {
    const patch = random();
    const body: Trace = (c) => {
      c.moveTo(-0.27, -0.01);
      c.bezierCurveTo(-0.42, -0.2, -0.32, -0.46, -0.17, -0.54);
      c.lineTo(0.17, -0.54);
      c.bezierCurveTo(0.32, -0.46, 0.42, -0.2, 0.27, -0.01);
      c.quadraticCurveTo(0, 0.02, -0.27, -0.01);
    };
    glossy(ctx, k, k.body, body, () => patch > 0.4 && shape(ctx, k, k.trim, circle(0.34, -0.2, 0.17), 0));
    mirrored(ctx, () => {
      shape(ctx, k, k.body, oval(0.18, -0.045, 0.12, 0.06));
      if (k.fine) line(ctx, k, k.ink, (c) => {
        c.moveTo(0.15, -0.075);
        c.lineTo(0.15, -0.03);
        c.moveTo(0.21, -0.075);
        c.lineTo(0.21, -0.03);
      }, 0.8);
    });
    // The oval coin and the paw that holds it
    shape(ctx, k, k.gold, oval(-0.03, -0.24, 0.115, 0.18, 0.06), 1.1);
    if (k.fine) {
      line(ctx, k, k.ink, oval(-0.03, -0.24, 0.08, 0.142, 0.06), 0.7);
      flower(ctx, k, -0.03, -0.24, 0.055, k.ink, k.gold);
    }
    shape(ctx, k, k.body, oval(-0.17, -0.27, 0.1, 0.062, 0.35));
    mirrored(ctx, () => {
      shape(ctx, k, k.body, poly([[0.07, -0.86], [0.24, -1], [0.3, -0.72]]), 1.25);
      shape(ctx, k, k.accent, poly([[0.15, -0.87], [0.23, -0.94], [0.255, -0.8]]), 0);
    });
    const head = oval(0, -0.69, 0.32, 0.225);
    glossy(ctx, k, k.body, head, () => {
      if (patch > 0.4) shape(ctx, k, k.trim, oval(-0.22, -0.9, 0.17, 0.15), 0);
      if (patch > 0.7) shape(ctx, k, k.accent, oval(0.25, -0.88, 0.13, 0.1), 0);
    }, [-0.12, -0.855, 0.06, 0.022, -0.3]);
    shape(ctx, k, k.accent, smooth([[-0.2, -0.53], [0, -0.475], [0.2, -0.53], [0.21, -0.47], [0, -0.41], [-0.21, -0.47]]));
    bell(ctx, k, 0, -0.41, 0.058);
    eyes(ctx, k, 0.13, -0.7, 0.056);
    mirrored(ctx, () => {
      if (k.fine) shape(ctx, k, lerpColor(k.body, k.accent, 0.55), oval(0.215, -0.615, 0.04, 0.025), 0);
      line(ctx, k, k.ink, curve(0, -0.6, 0.02, -0.565, 0.06, -0.59), 1);
      if (k.fine) line(ctx, k, k.ink, (c) => {
        c.moveTo(0.24, -0.66);
        c.lineTo(0.37, -0.69);
        c.moveTo(0.24, -0.63);
        c.lineTo(0.37, -0.615);
      }, 0.7);
    });
    shape(ctx, k, k.accent, poly([[-0.028, -0.632], [0.028, -0.632], [0, -0.602]]), 0.6);
    // The beckoning arm
    const arm: Trace = (c) => {
      c.moveTo(0.25, -0.36);
      c.bezierCurveTo(0.3, -0.52, 0.27, -0.7, 0.28, -0.8);
      c.bezierCurveTo(0.26, -0.95, 0.46, -0.96, 0.45, -0.82);
      c.bezierCurveTo(0.45, -0.68, 0.46, -0.5, 0.34, -0.34);
      c.closePath();
    };
    shape(ctx, k, k.body, arm, 1.25);
    shape(ctx, k, k.accent, oval(0.365, -0.8, 0.036, 0.028), 0);
    if (k.fine) for (const x of [0.325, 0.365, 0.405]) shape(ctx, k, k.accent, circle(x, -0.857, 0.014), 0);
  },
};

const daruma: Charm = {
  w: 0.94, tall: 0.92,
  draw: (ctx, k, random) => {
    const [wish, crest] = [random(), random()];
    const body: Trace = (c) => {
      c.moveTo(0, -1);
      c.bezierCurveTo(0.34, -1, 0.48, -0.72, 0.48, -0.46);
      c.bezierCurveTo(0.48, -0.16, 0.36, 0, 0.18, 0);
      c.lineTo(-0.18, 0);
      c.bezierCurveTo(-0.36, 0, -0.48, -0.16, -0.48, -0.46);
      c.bezierCurveTo(-0.48, -0.72, -0.34, -1, 0, -1);
    };
    glossy(ctx, k, k.body, body, () => {
      mirrored(ctx, () => {
        line(ctx, k, k.gold, curve(0.12, -0.02, 0.18, -0.26, 0.34, -0.26, 0.46, -0.24, 0.42, -0.14, 0.36, -0.08, 0.31, -0.15), 2.6);
        if (k.fine) line(ctx, k, k.gold, curve(0.2, -0.01, 0.23, -0.12, 0.3, -0.06), 1.8);
      });
      if (crest < 0.5) flower(ctx, k, 0, -0.17, 0.11, k.gold, k.accent);
      else for (const [r, fill] of [[0.13, k.gold], [0.085, k.body], [0.045, k.gold]] as const) shape(ctx, k, fill, (c) => c.arc(0, -0.09, r, Math.PI, TAU), 0);
    }, [-0.25, -0.87, 0.075, 0.03, -0.75]);
    shape(ctx, k, k.pale, smooth([[-0.36, -0.58], [-0.31, -0.77], [-0.14, -0.81], [0, -0.76], [0.14, -0.81], [0.31, -0.77], [0.36, -0.58], [0.26, -0.4], [0, -0.34], [-0.26, -0.4]]), 1.1);
    mirrored(ctx, (side) => {
      shape(ctx, k, k.ink, smooth([[0.04, -0.7], [0.14, -0.765], [0.28, -0.75], [0.33, -0.66], [0.24, -0.695], [0.13, -0.695]]), 0);
      shape(ctx, k, lerpColor(k.pale, '#ffffff', 0.6), circle(0.145, -0.59, 0.082), 1.3);
      // One eye stays blank until the wish comes true
      if (side > 0 || wish > 0.55) {
        shape(ctx, k, k.ink, circle(0.145, -0.59 - 0.02 * k.up, 0.047), 0);
        shape(ctx, k, '#ffffff', circle(0.145 - side * 0.018, -0.612 - 0.02 * k.up, 0.015), 0);
      }
      shape(ctx, k, k.ink, smooth([[0.02, -0.475], [0.13, -0.49], [0.24, -0.43], [0.3, -0.5], [0.27, -0.39], [0.14, -0.41]]), 0);
    });
    line(ctx, k, k.accent, curve(-0.05, -0.41, 0, -0.38, 0.05, -0.41), 1.8);
    line(ctx, k, k.ink, curve(-0.03, -0.53, 0, -0.505, 0.03, -0.53), 1);
  },
};

const fox: Charm = {
  w: 0.8, tall: 1.12,
  draw: (ctx, k) => {
    const tail = smooth([[0.1, -0.05], [0.33, -0.05], [0.44, -0.3], [0.36, -0.56], [0.43, -0.8], [0.25, -0.66], [0.17, -0.42]]);
    glossy(ctx, k, k.body, tail, () => {
      shape(ctx, k, k.accent, smooth([[0.45, -0.84], [0.22, -0.66], [0.26, -0.56], [0.34, -0.62], [0.42, -0.54]]), 0);
      line(ctx, k, k.gold, curve(0.2, -0.12, 0.34, -0.24, 0.27, -0.44), 1.8);
    });
    const body: Trace = (c) => {
      c.moveTo(-0.21, 0);
      c.bezierCurveTo(-0.3, -0.2, -0.17, -0.44, -0.11, -0.58);
      c.lineTo(0.11, -0.58);
      c.bezierCurveTo(0.17, -0.44, 0.3, -0.2, 0.21, 0);
      c.closePath();
    };
    glossy(ctx, k, k.body, body);
    line(ctx, k, k.ink, (c) => {
      c.moveTo(0, -0.02);
      c.lineTo(0, -0.24);
    });
    mirrored(ctx, () => {
      if (k.fine) line(ctx, k, k.ink, curve(0.11, -0.02, 0.1, -0.12, 0.15, -0.2), 0.8);
      shape(ctx, k, k.body, poly([[0.04, -0.82], [0.17, -1], [0.22, -0.74]]), 1.25);
      shape(ctx, k, k.accent, poly([[0.11, -0.84], [0.165, -0.93], [0.185, -0.8]]), 0);
    });
    // Red votive bib with a gold hem
    shape(ctx, k, k.accent, smooth([[-0.15, -0.53], [0, -0.5], [0.15, -0.53], [0.19, -0.35], [0, -0.23], [-0.19, -0.35]]), 1.1);
    if (k.fine) line(ctx, k, k.gold, curve(-0.16, -0.36, 0, -0.22, 0.16, -0.36), 1.6);
    const head: Trace = (c) => {
      c.moveTo(0, -0.855);
      c.quadraticCurveTo(0.17, -0.87, 0.23, -0.72);
      c.quadraticCurveTo(0.21, -0.62, 0.07, -0.55);
      c.quadraticCurveTo(0, -0.49, -0.07, -0.55);
      c.quadraticCurveTo(-0.21, -0.62, -0.23, -0.72);
      c.quadraticCurveTo(-0.17, -0.87, 0, -0.855);
    };
    glossy(ctx, k, k.body, head);
    mirrored(ctx, () => {
      if (k.mood < 0.5) {
        shape(ctx, k, k.gold, smooth([[0.055, -0.675], [0.12, -0.735], [0.18, -0.74], [0.13, -0.67]]), 1);
        shape(ctx, k, k.ink, oval(0.118, -0.703 - 0.01 * k.up, 0.016, 0.028), 0);
      } else line(ctx, k, k.ink, curve(0.055, -0.675, 0.11, -0.665, 0.175, -0.735), 1.9);
      line(ctx, k, k.accent, curve(0.1, -0.645, 0.15, -0.65, 0.19, -0.695), 1.7);
      if (k.fine) line(ctx, k, k.accent, curve(0.075, -0.75, 0.12, -0.79, 0.16, -0.785), 1.3);
    });
    shape(ctx, k, k.accent, smooth([[0, -0.84], [0.025, -0.78], [0, -0.73], [-0.025, -0.78]]), 0);
    shape(ctx, k, k.ink, oval(0, -0.545, 0.032, 0.022), 0);
    // The wishing jewel
    shape(ctx, k, k.gold, (c) => {
      c.moveTo(0, -0.215);
      c.quadraticCurveTo(0.09, -0.12, 0.075, -0.06);
      c.quadraticCurveTo(0, 0.01, -0.075, -0.06);
      c.quadraticCurveTo(-0.09, -0.12, 0, -0.215);
    }, 1.1);
  },
};

/** Legs and barrel of a papier-mache animal that looks to the right. */
const barrel: Trace = (c) => {
  c.moveTo(-0.5, 0);
  c.bezierCurveTo(-0.58, -0.2, -0.56, -0.54, -0.34, -0.55);
  c.quadraticCurveTo(-0.05, -0.5, 0.26, -0.56);
  c.bezierCurveTo(0.46, -0.5, 0.42, -0.2, 0.38, 0);
  c.lineTo(0.14, 0);
  c.quadraticCurveTo(0.16, -0.17, 0.03, -0.18);
  c.lineTo(-0.16, -0.18);
  c.quadraticCurveTo(-0.27, -0.17, -0.26, 0);
  c.closePath();
};

const tiger: Charm = {
  w: 1.14, tall: 0.9,
  draw: (ctx, k) => {
    const tail: Trace = (c) => curve(-0.46, -0.4, -0.68, -0.6, -0.5, -0.76, -0.36, -0.9, -0.46, -0.96)(c);
    line(ctx, k, k.ink, tail, 0.1 / k.lw + 2.4);
    line(ctx, k, k.body, tail, 0.1 / k.lw);
    if (k.fine) line(ctx, k, k.ink, (c) => {
      for (const [x0, y0, x1, y1] of [[-0.61, -0.55, -0.52, -0.58], [-0.6, -0.67, -0.51, -0.66], [-0.52, -0.8, -0.44, -0.74], [-0.46, -0.88, -0.38, -0.88]]) {
        c.moveTo(x0, y0);
        c.lineTo(x1, y1);
      }
    }, 1.9);
    glossy(ctx, k, k.body, barrel, () => {
      for (const x of [-0.44, -0.29, -0.14, 0.01]) shape(ctx, k, k.ink, smooth([[x - 0.035, -0.6], [x + 0.04, -0.58], [x + 0.035, -0.4], [x + 0.055, -0.27], [x - 0.01, -0.38]]), 0);
      for (const [x, y] of [[-0.55, -0.16], [-0.24, -0.1], [0.12, -0.1], [0.42, -0.12]]) shape(ctx, k, k.ink, poly([[x, y - 0.04], [x + (x < -0.4 || (x > 0 && x < 0.2) ? 0.13 : -0.13), y], [x, y + 0.03]]), 0);
    }, [-0.38, -0.49, 0.07, 0.022, -0.2]);
    ctx.save();
    ctx.translate(0.2, -0.5);
    ctx.rotate(k.tilt * 0.2);
    ctx.translate(0, -0.13);
    mirrored(ctx, () => {
      shape(ctx, k, k.body, circle(0.23, -0.21, 0.085), 1.25);
      shape(ctx, k, k.accent, circle(0.23, -0.21, 0.042), 0);
    });
    glossy(ctx, k, k.body, oval(0, 0, 0.33, 0.29), () => {
      shape(ctx, k, k.pale, oval(0, 0.16, 0.2, 0.15), 0);
      for (const [x, w] of [[-0.09, 0.022], [0, 0.03], [0.09, 0.022]]) shape(ctx, k, k.ink, smooth([[x - w, -0.32], [x + w, -0.32], [x * 0.7, -0.15]]), 0);
      mirrored(ctx, () => {
        for (const y of [-0.03, 0.07, 0.16]) shape(ctx, k, k.ink, poly([[0.36, y - 0.035], [0.22, y + 0.015], [0.36, y + 0.03]]), 0);
      });
    }, [-0.2, -0.18, 0.05, 0.02, -0.6]);
    eyes(ctx, k, 0.12, -0.045, 0.066);
    mirrored(ctx, () => {
      line(ctx, k, k.ink, curve(0.05, -0.14, 0.13, -0.19, 0.2, -0.12), 2.2);
      line(ctx, k, k.ink, curve(0, 0.13, 0.05, 0.19, 0.12, 0.14), 1.3);
      if (k.fine) for (const [x, y] of [[0.07, 0.09], [0.11, 0.1]]) shape(ctx, k, k.ink, circle(x, y, 0.009), 0);
    });
    shape(ctx, k, k.accent, smooth([[-0.055, 0.045], [0.055, 0.045], [0, 0.11]]), 0.9);
    ctx.restore();
  },
};

const ox: Charm = {
  w: 1.16, tall: 0.86,
  draw: (ctx, k) => {
    line(ctx, k, k.ink, curve(-0.5, -0.46, -0.6, -0.4, -0.57, -0.18), 3);
    glossy(ctx, k, k.body, barrel, () => {
      shape(ctx, k, k.gold, smooth([[-0.36, -0.62], [0.06, -0.62], [0.04, -0.33], [-0.16, -0.27], [-0.36, -0.33]]), 1.2);
      flower(ctx, k, -0.16, -0.43, 0.085, k.pale, k.accent);
      for (const [x, y, r] of [[-0.45, -0.24, 0.05], [0.28, -0.24, 0.05], [-0.36, -0.09, 0.034], [0.26, -0.08, 0.034]]) {
        shape(ctx, k, k.pale, circle(x, y, r * 1.5), 0);
        shape(ctx, k, k.shade, circle(x, y, r), 0);
      }
      for (const x of [-0.45, 0.2]) shape(ctx, k, k.ink, (c) => c.rect(x - 0.1, -0.035, 0.34, 0.06), 0);
    });
    ctx.save();
    ctx.translate(0.24, -0.52);
    ctx.rotate(k.tilt * 0.24);
    ctx.translate(0, -0.06);
    mirrored(ctx, () => {
      shape(ctx, k, k.pale, smooth([[0.1, -0.24], [0.2, -0.3], [0.21, -0.43], [0.3, -0.3], [0.21, -0.18]]), 1.25);
      shape(ctx, k, k.body, smooth([[0.2, -0.15], [0.36, -0.2], [0.4, -0.13], [0.24, -0.05]]), 1.25);
    });
    glossy(ctx, k, k.body, smooth([[-0.22, -0.2], [0, -0.28], [0.22, -0.2], [0.25, 0], [0.19, 0.2], [0, 0.27], [-0.19, 0.2], [-0.25, 0]]), () => {
      shape(ctx, k, k.pale, oval(0, 0.18, 0.19, 0.12), 0);
      line(ctx, k, k.gold, curve(-0.2, -0.26, 0, -0.06, 0.2, -0.26), 2.4);
      shape(ctx, k, k.pale, circle(0, -0.2, 0.05), 0);
      shape(ctx, k, k.shade, circle(0, -0.2, 0.026), 0);
    }, [-0.16, -0.17, 0.05, 0.018, -0.5]);
    eyes(ctx, k, 0.12, -0.015, 0.05);
    mirrored(ctx, () => shape(ctx, k, k.shade, oval(0.065, 0.15, 0.018, 0.024, 0.3), 0));
    line(ctx, k, k.shade, curve(-0.08, 0.22, 0, 0.255, 0.08, 0.22), 1.1);
    ctx.restore();
    line(ctx, k, k.accent, curve(0.02, -0.34, 0.24, -0.16, 0.44, -0.34), 3);
    bell(ctx, k, 0.24, -0.2, 0.06);
  },
};

const dog: Charm = {
  w: 1.02, tall: 0.94,
  draw: (ctx, k) => {
    shape(ctx, k, k.body, smooth([[-0.4, -0.46], [-0.58, -0.52], [-0.6, -0.7], [-0.46, -0.76], [-0.42, -0.64], [-0.5, -0.62]]), 1.25);
    glossy(ctx, k, k.body, barrel, () => {
      shape(ctx, k, k.trim, oval(-0.5, -0.42, 0.15, 0.17), 0);
      shape(ctx, k, k.accent, smooth([[-0.3, -0.64], [0.0, -0.64], [0.03, -0.3], [-0.12, -0.22], [-0.32, -0.3]]), 1.2);
      flower(ctx, k, -0.14, -0.41, 0.09, k.gold, k.pale);
    });
    ctx.save();
    ctx.translate(0.18, -0.48);
    ctx.rotate(k.tilt * 0.13);
    ctx.translate(0, -0.14);
    glossy(ctx, k, k.body, smooth([[-0.24, -0.16], [0, -0.25], [0.24, -0.16], [0.3, 0.03], [0.18, 0.2], [0, 0.23], [-0.18, 0.2], [-0.3, 0.03]]), () => shape(ctx, k, k.trim, oval(0.18, -0.12, 0.15, 0.16), 0), [-0.14, -0.17, 0.05, 0.018, -0.4]);
    mirrored(ctx, () => {
      shape(ctx, k, k.ink, smooth([[0.18, -0.23], [0.31, -0.24], [0.35, -0.05], [0.27, 0.02], [0.23, -0.1]]), 1);
      line(ctx, k, k.ink, curve(0, 0.1, 0.03, 0.15, 0.09, 0.12), 1.2);
      shape(ctx, k, k.accent, oval(0.19, 0.08, 0.04, 0.026), 0);
    });
    eyes(ctx, k, 0.115, -0.02, 0.045);
    shape(ctx, k, k.ink, oval(0, 0.07, 0.04, 0.028), 0);
    // A tiny woven basket for a hat
    shape(ctx, k, k.gold, poly([[-0.13, -0.38], [0.13, -0.38], [0.17, -0.22], [-0.17, -0.22]]), 1.2);
    if (k.fine) line(ctx, k, k.ink, (c) => {
      for (const x of [-0.08, 0, 0.08]) {
        c.moveTo(x - 0.045, -0.38);
        c.lineTo(x + 0.045, -0.22);
        c.moveTo(x + 0.045, -0.38);
        c.lineTo(x - 0.045, -0.22);
      }
    }, 0.6);
    ctx.restore();
    bell(ctx, k, 0.18, -0.24, 0.052);
  },
};

const owl: Charm = {
  w: 0.74, tall: 0.9,
  draw: (ctx, k) => {
    mirrored(ctx, () => shape(ctx, k, k.gold, oval(0.12, -0.02, 0.09, 0.035)));
    const body: Trace = (c) => {
      c.moveTo(-0.32, -0.98);
      c.quadraticCurveTo(-0.17, -0.87, 0, -0.88);
      c.quadraticCurveTo(0.17, -0.87, 0.32, -0.98);
      c.bezierCurveTo(0.35, -0.8, 0.38, -0.6, 0.38, -0.42);
      c.bezierCurveTo(0.38, -0.14, 0.24, -0.02, 0, -0.02);
      c.bezierCurveTo(-0.24, -0.02, -0.38, -0.14, -0.38, -0.42);
      c.bezierCurveTo(-0.38, -0.6, -0.35, -0.8, -0.32, -0.98);
    };
    glossy(ctx, k, k.body, body, () => {
      shape(ctx, k, k.pale, oval(0, -0.2, 0.25, 0.28), 0);
      const mark = contrastingColor(k.pale, [k.accent, k.trim, k.ink], 1.5);
      for (let row = 0; row < 3; row++) for (let i = -2; i <= 2; i++) line(ctx, k, mark, (c) => c.arc(i * 0.11 + (row % 2) * 0.055, -0.36 + row * 0.1, 0.05, 0, Math.PI), 1.6);
    });
    mirrored(ctx, () => {
      shape(ctx, k, k.trim, smooth([[0.27, -0.52], [0.4, -0.44], [0.38, -0.2], [0.26, -0.08], [0.24, -0.28]]), 1.1);
      if (k.fine) line(ctx, k, k.ink, curve(0.28, -0.36, 0.32, -0.31, 0.38, -0.33), 0.8);
      shape(ctx, k, k.pale, circle(0.15, -0.65, 0.155), 1.1);
      shape(ctx, k, k.gold, circle(0.145, -0.65, 0.1), 0.9);
      shape(ctx, k, k.ink, circle(0.14, -0.65 - 0.028 * k.up, 0.06), 0);
      shape(ctx, k, '#ffffff', circle(0.12, -0.68 - 0.028 * k.up, 0.02), 0);
    });
    shape(ctx, k, k.accent, smooth([[-0.05, -0.62], [0.05, -0.62], [0, -0.49]]), 1);
    if (k.fine) flower(ctx, k, 0, -0.83, 0.06, k.gold, k.accent);
  },
};

const frog: Charm = {
  w: 1.1, tall: 0.72,
  draw: (ctx, k) => {
    mirrored(ctx, () => {
      shape(ctx, k, k.body, smooth([[0.24, -0.4], [0.5, -0.38], [0.55, -0.14], [0.4, -0.01], [0.2, -0.04]]), 1.25);
      shape(ctx, k, k.body, oval(0.43, -0.03, 0.14, 0.05), 1.1);
    });
    glossy(ctx, k, k.body, smooth([[-0.3, -0.02], [-0.38, -0.34], [-0.42, -0.62], [-0.2, -0.82], [0, -0.8], [0.2, -0.82], [0.42, -0.62], [0.38, -0.34], [0.3, -0.02], [0, 0.01]]), () => {
      shape(ctx, k, k.pale, oval(0, -0.16, 0.26, 0.3), 0);
      for (const [x, y, r] of [[-0.3, -0.42, 0.04], [0.31, -0.38, 0.05], [0.02, -0.75, 0.035]]) shape(ctx, k, k.trim, circle(x, y, r), 0);
    }, [-0.2, -0.75, 0.06, 0.02, -0.2]);
    mirrored(ctx, () => {
      shape(ctx, k, k.body, circle(0.24, -0.84, 0.15), 1.25);
      shape(ctx, k, k.gold, circle(0.24, -0.85, 0.1), 0.9);
      shape(ctx, k, k.ink, oval(0.23, -0.855 - 0.03 * k.up, 0.065, 0.055), 0);
      shape(ctx, k, '#ffffff', circle(0.205, -0.885 - 0.03 * k.up, 0.022), 0);
      line(ctx, k, k.ink, curve(0, -0.5, 0.22, -0.48, 0.36, -0.62), 1.8);
      shape(ctx, k, k.accent, oval(0.31, -0.52, 0.045, 0.03), 0);
    });
    // A square-holed coin in its hands
    shape(ctx, k, k.gold, circle(0, -0.2, 0.16), 1.2);
    shape(ctx, k, k.ink, (c) => c.rect(-0.045, -0.245, 0.09, 0.09), 0);
    mirrored(ctx, () => shape(ctx, k, k.body, oval(0.18, -0.2, 0.09, 0.055, -0.4), 1.1));
  },
};

const crane: Charm = {
  w: 1.16, tall: 0.92,
  draw: (ctx, k) => {
    const [lit, low] = [lerpColor(k.body, k.pale, 0.42), lerpColor(k.body, k.shade, 0.3)];
    shape(ctx, k, low, poly([[-0.04, -0.4], [0.3, -0.96], [0.36, -0.32]]), 1.25);
    shape(ctx, k, k.body, poly([[-0.05, -0.04], [-0.64, -0.7], [-0.27, -0.42]]), 1.25);
    shape(ctx, k, k.body, poly([[0.06, -0.04], [0.58, -0.8], [0.3, -0.4]]), 1.25);
    shape(ctx, k, k.accent, poly([[0.58, -0.8], [0.7, -0.52], [0.47, -0.655]]), 1.25);
    shape(ctx, k, k.body, poly([[-0.3, -0.38], [0.02, -0.44], [0.33, -0.36], [0.1, -0.01], [-0.09, -0.01]]), 1.25);
    shape(ctx, k, low, poly([[0.33, -0.36], [0.1, -0.01], [0.0, -0.01], [0.03, -0.22]]), 0.8);
    const wing = poly([[-0.3, -0.36], [-0.2, -1], [0.27, -0.37], [0.0, -0.15]]);
    shape(ctx, k, lit, wing, 0);
    inside(ctx, wing, () => {
      for (const [x, y, r] of [[-0.12, -0.62, 0.085], [0.08, -0.4, 0.085], [-0.14, -0.35, 0.085]]) flower(ctx, k, x, y, r, k.trim, k.gold);
      shape(ctx, k, k.gold, poly([[-0.3, -1.02], [-0.1, -1.02], [-0.02, -0.8], [-0.3, -0.84]]), 0.9);
      if (k.fine) line(ctx, k, k.ink, curve(-0.2, -1, -0.08, -0.6, 0.0, -0.15), 0.6);
    });
    line(ctx, k, k.ink, wing, 1.25);
  },
};

const bream: Charm = {
  w: 1.1, tall: 0.94,
  draw: (ctx, k) => {
    shape(ctx, k, k.trim, poly([[-0.34, 0], [0.34, 0], [0.27, -0.09], [-0.27, -0.09]]), 1.2);
    line(ctx, k, k.ink, (c) => {
      c.moveTo(-0.1, -0.09);
      c.lineTo(-0.1, -0.2);
      c.moveTo(0.1, -0.09);
      c.lineTo(0.1, -0.2);
    }, 3);
    shape(ctx, k, k.accent, smooth([[-0.36, -0.52], [-0.28, -0.82], [-0.04, -0.86], [0.2, -0.76], [0.16, -0.6], [-0.1, -0.62]]), 1.2);
    shape(ctx, k, k.accent, smooth([[0.3, -0.52], [0.36, -0.78], [0.3, -1.0], [0.46, -0.9], [0.62, -0.92], [0.52, -0.7], [0.42, -0.46]]), 1.25);
    const body = smooth([[-0.52, -0.36], [-0.42, -0.58], [-0.14, -0.71], [0.18, -0.65], [0.38, -0.56], [0.43, -0.46], [0.3, -0.24], [0, -0.12], [-0.34, -0.16]]);
    glossy(ctx, k, k.body, body, () => {
      shape(ctx, k, k.pale, smooth([[-0.6, -0.28], [-0.2, -0.24], [0.2, -0.28], [0.4, -0.38], [0.3, -0.06], [-0.4, -0.04]]), 0);
      for (let row = 0; row < 3; row++) for (let i = 0; i < 5; i++) line(ctx, k, k.gold, (c) => c.arc(-0.08 + i * 0.11 + (row % 2) * 0.055, -0.58 + row * 0.1 + i * 0.015, 0.052, -0.4, Math.PI - 0.4), 1.6);
    }, [-0.32, -0.57, 0.06, 0.02, -0.6]);
    line(ctx, k, k.ink, curve(-0.2, -0.64, -0.08, -0.42, -0.22, -0.2), 1.6);
    shape(ctx, k, k.gold, smooth([[-0.1, -0.36], [0.08, -0.32], [0.12, -0.2], [-0.04, -0.24]]), 1);
    shape(ctx, k, lerpColor(k.pale, '#ffffff', 0.5), circle(-0.34, -0.45, 0.066), 1.1);
    shape(ctx, k, k.ink, circle(-0.345, -0.45 - 0.02 * k.up, 0.036), 0);
    line(ctx, k, k.ink, curve(-0.51, -0.34, -0.42, -0.3, -0.36, -0.33), 1.6);
  },
};

const CHARMS: Charm[] = [cat, daruma, fox, tiger, crane, owl, ox, frog, dog, bream];

// ── Little things between the charms ──
const kobans: Charm = {
  w: 1.1, tall: 0.3,
  draw: (ctx, k) => {
    for (const [x, y, turn] of [[0.24, -0.4, 0.45], [-0.2, -0.46, -0.14]]) {
      shape(ctx, k, k.gold, oval(x, y, 0.28, 0.44, turn), 1.2);
      line(ctx, k, k.ink, oval(x, y, 0.19, 0.34, turn), 0.8);
      line(ctx, k, k.ink, (c) => {
        for (const d of [-0.13, 0, 0.13]) {
          c.moveTo(x - 0.1, y + d);
          c.lineTo(x + 0.1, y + d);
        }
      }, 0.8);
    }
  },
};

const coins: Charm = {
  w: 1.2, tall: 0.26,
  draw: (ctx, k) => {
    for (const [x, count] of [[0.3, 3], [-0.24, 5]]) {
      for (let i = 0; i < count; i++) {
        const y = -0.12 - i * 0.16;
        shape(ctx, k, i % 2 ? k.gold : lerpColor(k.gold, k.shade, 0.22), (c) => {
          c.moveTo(x - 0.3, y);
          c.ellipse(x, y, 0.3, 0.11, 0, Math.PI, 0, true);
          c.lineTo(x + 0.3, y - 0.12);
          c.ellipse(x, y - 0.12, 0.3, 0.11, 0, 0, Math.PI);
          c.closePath();
        }, 1);
        if (i === count - 1) {
          shape(ctx, k, lerpColor(k.gold, k.pale, 0.35), oval(x, y - 0.12, 0.3, 0.11), 1);
          shape(ctx, k, k.ink, oval(x, y - 0.12, 0.08, 0.035), 0);
        }
      }
    }
  },
};

const jingle: Charm = {
  w: 1, tall: 0.32,
  draw: (ctx, k) => {
    mirrored(ctx, () => {
      shape(ctx, k, k.accent, smooth([[0.02, -0.82], [0.3, -1.0], [0.42, -0.82], [0.26, -0.72]]), 1.2);
    });
    glossy(ctx, k, k.gold, circle(0, -0.4, 0.39), undefined, [-0.17, -0.58, 0.1, 0.045, -0.7]);
    line(ctx, k, k.ink, curve(-0.38, -0.36, 0, -0.24, 0.38, -0.36), 1.4);
    line(ctx, k, k.ink, (c) => {
      c.moveTo(0, -0.24);
      c.lineTo(0, -0.05);
    }, 2);
    shape(ctx, k, k.ink, circle(0, -0.25, 0.06), 0);
    shape(ctx, k, k.accent, circle(0, -0.82, 0.09), 1);
  },
};

const mallet: Charm = {
  w: 1.1, tall: 0.4,
  draw: (ctx, k) => {
    shape(ctx, k, k.accent, poly([[0.12, -0.44], [0.26, -0.5], [0.56, -0.08], [0.44, 0]]), 1.2);
    ctx.save();
    ctx.translate(-0.08, -0.56);
    ctx.rotate(-0.6);
    glossy(ctx, k, k.body, (c) => c.rect(-0.38, -0.26, 0.76, 0.52), () => {
      shape(ctx, k, k.gold, (c) => {
        c.rect(-0.38, -0.3, 0.12, 0.6);
        c.rect(0.26, -0.3, 0.12, 0.6);
      }, 0);
      flower(ctx, k, 0, 0, 0.17, k.gold, k.accent);
    });
    ctx.restore();
  },
};

const gourd: Charm = {
  w: 0.7, tall: 0.46,
  draw: (ctx, k) => {
    shape(ctx, k, k.accent, (c) => c.rect(-0.06, -1, 0.12, 0.16), 1.1);
    glossy(ctx, k, k.body, smooth([[-0.09, -0.86], [0.09, -0.86], [0.2, -0.7], [0.12, -0.54], [0.33, -0.28], [0.2, -0.02], [-0.2, -0.02], [-0.33, -0.28], [-0.12, -0.54], [-0.2, -0.7]]), () => flower(ctx, k, 0, -0.25, 0.15, k.gold, k.accent), [-0.17, -0.38, 0.04, 0.09, 0.3]);
    line(ctx, k, k.accent, curve(-0.13, -0.55, 0, -0.49, 0.13, -0.55), 3.4);
    line(ctx, k, k.accent, curve(0.1, -0.52, 0.24, -0.5, 0.2, -0.36), 1.8);
  },
};

const ball: Charm = {
  w: 1, tall: 0.32,
  draw: (ctx, k) => {
    glossy(ctx, k, k.body, circle(0, -0.47, 0.47), () => {
      for (let i = 0; i < 3; i++) {
        line(ctx, k, k.gold, oval(0, -0.47, 0.47, 0.17, (i * Math.PI) / 3 + 0.3), 3);
        line(ctx, k, k.pale, oval(0, -0.47, 0.47, 0.27, (i * Math.PI) / 3 + 0.3), 1.6);
      }
      flower(ctx, k, 0, -0.47, 0.19, k.accent, k.gold);
    });
  },
};

const LITTLE: Charm[] = [kobans, jingle, gourd, coins, ball, mallet];

/** A tall narrow banner with waves, or a pennant, that stands behind the charms. */
const banner: Charm = {
  w: 0.36, tall: 1.12,
  draw: (ctx, k) => {
    line(ctx, k, k.ink, (c) => {
      c.moveTo(-0.13, 0);
      c.lineTo(-0.13, -1);
    }, 3.4);
    line(ctx, k, k.gold, (c) => {
      c.moveTo(-0.13, 0);
      c.lineTo(-0.13, -1);
    }, 1.4);
    if (k.mood < 0.6) {
      const cloth = poly([[-0.12, -0.95], [0.17, -0.95], [0.17, -0.34], [-0.12, -0.34]]);
      shape(ctx, k, k.body, cloth, 0);
      inside(ctx, cloth, () => {
        flower(ctx, k, 0.025, -0.8, 0.095, k.accent, k.gold);
        for (let row = 0; row < 4; row++) for (let i = -1; i < 2; i++) for (const [r, fill] of [[0.1, k.trim], [0.066, k.body], [0.033, k.trim]] as const) shape(ctx, k, fill, circle(0.025 + i * 0.17 + (row % 2) * 0.085, -0.53 + row * 0.06, r), 0);
      });
      line(ctx, k, k.ink, cloth, 1.2);
    } else {
      [k.accent, k.body].forEach((fill, i) => shape(ctx, k, fill, poly([[-0.12, -0.97 + i * 0.24], [0.2, -0.87 + i * 0.24], [-0.12, -0.76 + i * 0.24]]), 1.2));
    }
    shape(ctx, k, k.gold, circle(-0.13, -1, 0.035), 1);
  },
};

// scheme-mode: semantic — a red hue as the steps, a gold hue as trim, bg and strong hues as lacquer on the charms
export const luckyCharmSteps: PatternGenerator = {
  name: 'lucky-charm-steps',
  displayName: 'Lucky Charm Steps',
  description:
    'Red festival steps crowded with glossy Japanese lucky charms: beckoning cats, round daruma dolls, foxes, tigers and oxen with bobbing heads, owls, frogs, folded cranes, coins, bells, small flags and straw rope',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const charmSize = getParam(options, paramDefs, 'charmSize');
    const charmMix = getParam(options, paramDefs, 'charmMix');
    const steps = getParam(options, paramDefs, 'steps');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const thin = 1 / unit;

    // ── Colours ──
    const onWhite = (color: string) => contrastRatio(color, '#ffffff');
    const tones = [...new Set([bg, ...fgColors])].sort((a, b) => onWhite(a) - onWhite(b));
    const [pale, dark] = [tones[0], tones[tones.length - 1]];
    const ink = onWhite(dark) < 9 ? lerpColor(dark, '#000000', 0.45) : dark;
    const middle = tones.filter((color) => color !== pale && color !== dark);
    const paints = middle.length > 2 ? middle : [...middle, ...[0.24, 0.44, 0.62, 0.8].map((t) => lerpColor(dark, pale, t))];
    const red = nearestHue(paints, 6);
    const tread = contrastRatio(red, ink) < 2.4 ? lerpColor(red, pale, 0.18) : red;
    const riser = lerpColor(red, ink, contrastRatio(red, ink) > 3 ? 0.36 : 0.2);
    const riserDeep = lerpColor(riser, ink, 0.3);
    const gold = contrastingColor(riser, [nearestHue(withoutColor(paints, red), 46), lerpColor(nearestHue(withoutColor(paints, red), 46), pale, 0.45), pale], 1.7);
    const clearOf = (color: string) => (contrastRatio(color, riser) < 1.4 ? lerpColor(color, pale, 0.34) : color);
    const others = withoutColor(withoutColor(paints, red), gold).map(clearOf);
    const other = (i: number) => others[wrapIndex(i, others.length)];
    const scarlet = clearOf(red);
    const green = clearOf(nearestHue(withoutColor(paints, red), 135));
    const night = lerpColor(ink, other(1), 0.14);
    const bodies = new Map<Charm, readonly string[]>([
      [cat, [pale, gold, pale, night, other(0)]],
      [daruma, [scarlet, gold, scarlet, other(2), pale]],
      [fox, [pale, pale, gold]],
      [tiger, [gold, pale, gold, other(1)]],
      [crane, [other(0), pale, gold, other(2), other(1)]],
      [owl, [other(1), gold, other(2), other(0)]],
      [ox, [scarlet, night, scarlet, pale]],
      [frog, [green, green, other(1)]],
      [dog, [pale, pale, gold]],
      [bream, [scarlet, other(0), scarlet]],
    ]);

    // ── Steps ──
    const stepH = STEP / steps;
    const treadH = 0.24 * stepH;
    const size = STEP * charmSize * Math.pow(1 / steps, 0.75) * 0.98;
    const [shiftY, shiftX, order, colourOrder, smallOrder] = Array.from({ length: 5 }, (_, i) => place(0, i)());
    const deck = CHARMS.map((charm, i) => ({ charm, sort: place(5, i)() })).sort((a, b) => a.sort - b.sort).map(({ charm }) => charm);
    const kinds = Math.max(3, Math.round(charmMix * deck.length));

    const kitFor = (body: string, turn: number, s: number, random: Rand, plainGold: boolean): Kit => {
      const [up, tilt, mood] = [random(), random(), random()];
      const list = [scarlet, other(turn), gold, other(turn + 1), ink].filter((color) => contrastRatio(color, body) >= 1.45);
      const accent = list.find((color) => color !== gold) ?? contrastingColor(body, [pale, ink], 1.4);
      return {
        body,
        accent,
        trim: contrastingColor(body, [other(turn + 2), other(turn + 3), ink, pale].filter((color) => color !== accent), 1.45),
        gold: plainGold || contrastRatio(gold, body) >= 1.2 ? gold : contrastingColor(body, [lerpColor(gold, pale, 0.6), lerpColor(gold, ink, 0.35)], 1.3),
        pale: contrastRatio(pale, body) >= 1.2 ? pale : lerpColor(pale, '#ffffff', 0.5),
        ink: contrastRatio(ink, body) >= 1.8 ? ink : lerpColor(ink, pale, 0.62),
        shade: ink,
        lw: Math.max(0.0046, thin * 0.9) / s,
        fine: s * unit > 58,
        tiny: s * unit < 26,
        up: up < 0.45 ? 0 : up,
        tilt: tilt < 0.5 ? -0.4 - tilt : tilt,
        mood,
      };
    };

    interface Standing {
      charm: Charm;
      x: number;
      s: number;
      flip: number;
      body: string;
      turn: number;
      random: Rand;
    }
    const lineUp = (j: number) => {
      const back: Standing[] = [];
      const main: Standing[] = [];
      const front: Standing[] = [];
      const slot = (i: number) => {
        const random = place(1, j, i);
        const [a, b, c, d] = [random(), random(), random(), random()];
        const turn = i + j * 3;
        const charm = deck[wrapIndex(turn + Math.floor(order * kinds), kinds)];
        // Large, small and middle charms take turns, so no two neighbours match
        const scale = [1, 0.7, 0.9, 0.62, 0.96, 0.78][wrapIndex(i * 5 + j * 2, 6)] * (0.96 + a * 0.08);
        const s = size * charm.tall * scale;
        const paintsOf = bodies.get(charm) ?? others;
        return { charm, s, half: (charm.w * s) / 2, body: paintsOf[wrapIndex(Math.floor(turn / kinds) + j + Math.floor(colourOrder * 12) + Math.floor(b * 1.6), paintsOf.length)], flip: c < 0.5 ? 1 : -1, extra: d, turn };
      };
      const stand = (i: number, item: ReturnType<typeof slot>, x: number) => {
        main.push({ charm: item.charm, x, s: item.s, flip: item.flip, body: item.body, turn: item.turn, random: place(2, j, i) });
        const edge = x + item.half;
        const side = place(3, j, i);
        const [a, b, c] = [side(), side(), side()];
        const little = LITTLE[wrapIndex(item.turn + Math.floor(smallOrder * LITTLE.length) + (j & 1) * 2, LITTLE.length)];
        front.push({ charm: little, x: edge + (a - 0.5) * 0.02, s: size * little.tall * (0.85 + b * 0.25), flip: 1, body: other(item.turn + 1), turn: item.turn + 1, random: place(4, j, i) });
        if (wrapIndex(i * 2 + j, 5) < 2) back.push({ charm: banner, x: edge + 0.01, s: size * banner.tall * (0.96 + c * 0.1), flip: c < 0.5 ? 1 : -1, body: c < 0.55 ? pale : other(item.turn), turn: item.turn + 2, random: place(6, j, i) });
      };
      const origin = (shiftX - 0.5) * 0.4 + (place(7, j)() - 0.5) * 0.3;
      const gap = size * 0.1;
      const first = slot(0);
      stand(0, first, origin);
      for (let i = 1, x = origin + first.half; x < halfW + 0.5; i++) {
        const item = slot(i);
        stand(i, item, x + gap + item.half);
        x += gap + item.half * 2;
      }
      for (let i = -1, x = origin - first.half; x > -halfW - 0.5; i--) {
        const item = slot(i);
        stand(i, item, x - gap - item.half);
        x -= gap + item.half * 2;
      }
      return [back, main, front];
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const hair = Math.max(0.0046, thin * 0.9);

    /** Twisted straw rope that hangs in swags from the edge of a step, with folded paper streamers. */
    const rope = (y: number, j: number) => {
      const span = 0.52;
      const sag = stepH * 0.16;
      const thick = Math.max(0.026, thin * 3);
      const from = (place(8, j)() - 0.5) * span;
      const straw = lerpColor(gold, pale, 0.42);
      const dip = (t: number) => y + thick * 0.4 + Math.sin(t * Math.PI) * sag;
      for (let i = Math.floor((-halfW - from) / span) - 1; i * span + from < halfW + span; i++) {
        const x0 = i * span + from;
        if (!seen(x0 + span / 2, y + sag, span * 0.8)) continue;
        for (const t of [0.27, 0.73]) {
          const [px, py] = [x0 + t * span, dip(t)];
          const w = 0.026;
          ctx.beginPath();
          poly([[px - w * 0.5, py], [px + w * 0.5, py], [px + w * 0.5, py + 0.03], [px + w * 1.3, py + 0.03], [px + w * 1.3, py + 0.062], [px + w * 2, py + 0.062], [px + w * 2, py + 0.1], [px + w * 0.7, py + 0.1], [px + w * 0.7, py + 0.066], [px, py + 0.066], [px, py + 0.034], [px - w * 0.5, py + 0.034]])(ctx);
          ctx.fillStyle = pale;
          ctx.fill();
          ctx.strokeStyle = ink;
          ctx.lineWidth = hair * 0.8;
          ctx.stroke();
        }
        const swag: Trace = (c) => {
          for (let n = 0; n <= 14; n++) c.lineTo(x0 + (n / 14) * span, dip(n / 14));
        };
        for (const [color, w] of [[ink, thick + hair * 2], [straw, thick]] as const) {
          ctx.beginPath();
          swag(ctx);
          ctx.strokeStyle = color;
          ctx.lineWidth = w;
          ctx.stroke();
        }
        ctx.beginPath();
        for (let n = 0; n < 17; n++) {
          const t = (n + 0.5) / 17;
          ctx.moveTo(x0 + t * span - thick * 0.32, dip(t) + thick * 0.42);
          ctx.lineTo(x0 + t * span + thick * 0.32, dip(t) - thick * 0.42);
        }
        ctx.strokeStyle = lerpColor(straw, ink, 0.6);
        ctx.lineWidth = hair * 0.8;
        ctx.stroke();
        ctx.beginPath();
        poly([[x0 - 0.012, y + 0.01], [x0 + 0.012, y + 0.01], [x0 + 0.026, y + 0.095], [x0 - 0.026, y + 0.095]])(ctx);
        ctx.fillStyle = straw;
        ctx.fill();
        ctx.strokeStyle = ink;
        ctx.lineWidth = hair * 0.8;
        ctx.stroke();
      }
    };

    const topRow = Math.floor((-halfH - shiftY * stepH) / stepH) - 1;
    for (let j = topRow; j * stepH + shiftY * stepH < halfH + size * 1.3; j++) {
      const y = (j + shiftY) * stepH;
      ctx.fillStyle = tread;
      ctx.fillRect(-halfW, y, halfW * 2, treadH);
      ctx.fillStyle = lerpColor(tread, riserDeep, 0.5);
      ctx.fillRect(-halfW, y, halfW * 2, treadH * 0.22);
      ctx.fillStyle = riser;
      ctx.fillRect(-halfW, y + treadH, halfW * 2, stepH - treadH + thin);
      ctx.fillStyle = riserDeep;
      ctx.fillRect(-halfW, y + treadH, halfW * 2, stepH * 0.07);
      ctx.fillStyle = gold;
      ctx.fillRect(-halfW, y + treadH - Math.max(0.007, thin), halfW * 2, Math.max(0.011, thin * 1.5));
      if (wrapIndex(j, 2)) rope(y + treadH, j);
      else {
        const pitch = 0.075;
        ctx.beginPath();
        for (let i = Math.floor(-halfW / pitch); i * pitch < halfW + pitch; i++) circle(i * pitch, y + treadH + stepH * 0.17, Math.max(0.0085, thin))(ctx);
        ctx.fillStyle = gold;
        ctx.fill();
      }

      const foot = y + treadH * 0.62;
      const rows = lineUp(j);
      rows.forEach((row, depth) => {
        for (const { charm, x, s, flip, body, turn, random } of row) {
          const base = foot + (depth - 1) * treadH * 0.24;
          if ((depth === 2 && s * unit < 8) || !seen(x, base - s / 2, s * 0.8)) continue;
          ctx.beginPath();
          ctx.ellipse(x + s * 0.04, base, charm.w * s * (charm === crane ? 0.28 : 0.5), Math.min(treadH * 0.22, s * 0.07), 0, 0, TAU);
          ctx.fillStyle = riserDeep;
          ctx.fill();
          ctx.save();
          ctx.translate(x, base);
          ctx.scale(s * flip, s);
          charm.draw(ctx, kitFor(body, turn, s, random, depth === 2), random);
          ctx.restore();
        }
      });
    }
    ctx.restore();
  },
};
