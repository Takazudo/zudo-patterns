import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  nearestHue,
  pictureTest,
  tossLayout,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vineWidth', label: 'Vine Width', min: 0.7, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beasts', label: 'Beasts (some to many)', min: 0.6, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'berries', label: 'Berries and Gold Dots', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** A scene shows when the beasts control is above its rank. Every fourth scene of a row shares one. */
const BEAST_RANKS = [0, 0.7, 0.4, 0.9];
/** One vine per row and one scene per slot; all sizes are shares of the canvas's short side. */
const ROW = 0.94;
const SLOT = 0.94;
const HANG = 0.138;
/** Depth of the painted border panel under each vine. */
const PANEL = 0.375;
const RISE = 0.14;
type Ctx = CanvasRenderingContext2D;

interface Inks {
  line: string;
  paper: string;
  /** Strong flat colours, never the line colour. */
  paints: readonly string[];
  red: string;
  blue: string;
  gold: string;
  green: string;
  pale: string;
}

interface Pen extends Inks {
  /** Line width in the current scale. */
  lw: number;
}

function shape(ctx: Ctx, pen: Pen, fill: string, trace: () => void, line = 1) {
  ctx.beginPath();
  trace();
  ctx.fillStyle = fill;
  ctx.fill();
  if (line === 0) return;
  ctx.strokeStyle = pen.line;
  ctx.lineWidth = pen.lw * line;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
}

function lines(ctx: Ctx, pen: Pen, trace: () => void, width = 0.8, color = pen.line) {
  ctx.beginPath();
  trace();
  ctx.strokeStyle = color;
  ctx.lineWidth = pen.lw * width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
}

/** Arm, leg or tail: a round-ended band with an ink outline. */
function limb(ctx: Ctx, pen: Pen, fill: string, width: number, trace: () => void) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, w] of [[pen.line, width + pen.lw * 2], [fill, width]] as const) {
    ctx.beginPath();
    trace();
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.stroke();
  }
}

const disc = (ctx: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

function eye(ctx: Ctx, pen: Pen, x: number, y: number, r: number) {
  shape(ctx, pen, pen.pale, () => disc(ctx, x, y, r * 1.15, r), 0.8);
  shape(ctx, pen, pen.line, () => disc(ctx, x + r * 0.35, y, r * 0.5), 0);
}

// ── Beasts. Feet at (0, 0), about 1 tall, looking right. ────────────────────

type Beast = (ctx: Ctx, pen: Pen, coat: string, trim: string, other: string) => void;

const snail: Beast = (ctx, pen, coat, trim, other) => {
  const soft = lerpColor(coat, pen.pale, 0.55);
  for (const [x, y] of [[0.52, -0.8], [0.76, -0.76]]) {
    limb(ctx, pen, soft, 0.035, () => {
      ctx.moveTo(0.55, -0.5);
      ctx.quadraticCurveTo(0.56 + (x - 0.6) * 0.3, -0.66, x, y);
    });
    eye(ctx, pen, x, y, 0.045);
  }
  shape(ctx, pen, soft, () => {
    ctx.moveTo(-0.84, 0);
    ctx.quadraticCurveTo(-0.5, -0.08, -0.3, -0.14);
    ctx.lineTo(0.12, -0.16);
    ctx.bezierCurveTo(0.32, -0.18, 0.28, -0.44, 0.42, -0.54);
    ctx.bezierCurveTo(0.52, -0.62, 0.7, -0.58, 0.7, -0.46);
    ctx.bezierCurveTo(0.7, -0.36, 0.6, -0.36, 0.58, -0.26);
    ctx.bezierCurveTo(0.54, -0.1, 0.56, 0, 0.38, 0);
    ctx.closePath();
  });
  lines(ctx, pen, () => {
    ctx.moveTo(0.69, -0.43);
    ctx.quadraticCurveTo(0.62, -0.4, 0.57, -0.44);
    for (let i = 0; i < 7; i++) {
      ctx.moveTo(-0.52 + i * 0.13, -0.015);
      ctx.lineTo(-0.5 + i * 0.13, -0.06);
    }
  }, 0.7);
  // Shell: a wound horn with stripes across its turns
  const [cx, cy, r] = [-0.16, -0.5, 0.42];
  shape(ctx, pen, trim, () => disc(ctx, cx, cy, r));
  const wind = (a: number) => r * (1 - (a / (TAU * 2.6)) * 0.94);
  ctx.save();
  ctx.beginPath();
  disc(ctx, cx, cy, r);
  ctx.clip();
  ctx.fillStyle = other;
  for (let i = 0; i < 26; i += 2) {
    const [a, b] = [i * 0.42, i * 0.42 + 0.42];
    const inner = (v: number) => wind(Math.min(v + TAU, TAU * 2.6));
    ctx.beginPath();
    ctx.arc(cx, cy, wind(a), a + 0.7, b + 0.7);
    ctx.arc(cx, cy, inner(a), b + 0.6, a + 0.6, true);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  lines(ctx, pen, () => {
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * TAU * 2.6;
      ctx.lineTo(cx + Math.cos(a + 0.65) * wind(a), cy + Math.sin(a + 0.65) * wind(a));
    }
  }, 1.1);
  lines(ctx, pen, () => disc(ctx, cx, cy, r));
};

const knight: Beast = (ctx, pen, coat, trim, other) => {
  const mail = lerpColor(pen.line, pen.pale, 0.62);
  // Lance with a pennant
  limb(ctx, pen, other, 0.026, () => {
    ctx.moveTo(-0.5, -0.42);
    ctx.lineTo(0.62, -0.68);
  });
  shape(ctx, pen, mail, () => {
    ctx.moveTo(0.6, -0.72);
    ctx.lineTo(0.78, -0.717);
    ctx.lineTo(0.62, -0.635);
    ctx.closePath();
  });
  shape(ctx, pen, trim, () => {
    ctx.moveTo(-0.24, -0.482);
    ctx.quadraticCurveTo(-0.36, -0.62, -0.52, -0.57);
    ctx.lineTo(-0.45, -0.51);
    ctx.lineTo(-0.54, -0.41);
    ctx.lineTo(-0.44, -0.434);
    ctx.closePath();
  });
  for (const [hip, knee, foot] of [[-0.05, -0.12, -0.2], [0.05, 0.17, 0.12]]) {
    limb(ctx, pen, mail, 0.085, () => {
      ctx.moveTo(hip, -0.4);
      ctx.quadraticCurveTo(knee, -0.26, foot, -0.045);
      ctx.lineTo(foot + 0.1, -0.035);
    });
    lines(ctx, pen, () => {
      ctx.moveTo((hip + knee) / 2 - 0.02, -0.25);
      ctx.lineTo((hip + knee) / 2 + 0.05, -0.23);
      ctx.moveTo((foot + knee) / 2 - 0.02, -0.14);
      ctx.lineTo((foot + knee) / 2 + 0.05, -0.13);
    }, 0.6);
  }
  // Surcoat
  shape(ctx, pen, coat, () => {
    ctx.moveTo(-0.13, -0.74);
    ctx.bezierCurveTo(-0.17, -0.6, -0.14, -0.52, -0.24, -0.27);
    ctx.quadraticCurveTo(-0.18, -0.31, -0.12, -0.25);
    ctx.quadraticCurveTo(-0.06, -0.3, 0.0, -0.24);
    ctx.quadraticCurveTo(0.06, -0.29, 0.12, -0.25);
    ctx.quadraticCurveTo(0.17, -0.3, 0.23, -0.28);
    ctx.bezierCurveTo(0.13, -0.5, 0.17, -0.6, 0.14, -0.74);
    ctx.closePath();
  });
  lines(ctx, pen, () => {
    ctx.moveTo(-0.09, -0.46);
    ctx.lineTo(-0.13, -0.31);
    ctx.moveTo(0.01, -0.46);
    ctx.lineTo(0.0, -0.3);
    ctx.moveTo(0.09, -0.46);
    ctx.lineTo(0.13, -0.31);
  }, 0.7);
  limb(ctx, pen, trim, 0.03, () => {
    ctx.moveTo(-0.13, -0.5);
    ctx.quadraticCurveTo(0, -0.47, 0.12, -0.5);
  });
  limb(ctx, pen, mail, 0.08, () => {
    ctx.moveTo(-0.08, -0.68);
    ctx.quadraticCurveTo(-0.24, -0.58, -0.1, -0.5);
  });
  // Shield
  shape(ctx, pen, trim, () => {
    ctx.moveTo(0.08, -0.72);
    ctx.quadraticCurveTo(0.22, -0.76, 0.37, -0.72);
    ctx.bezierCurveTo(0.39, -0.5, 0.33, -0.4, 0.22, -0.33);
    ctx.bezierCurveTo(0.11, -0.4, 0.06, -0.5, 0.08, -0.72);
    ctx.closePath();
  });
  shape(ctx, pen, contrastingColor(trim, [other, pen.pale], 1.3), () => {
    ctx.moveTo(0.195, -0.735);
    ctx.lineTo(0.255, -0.735);
    ctx.lineTo(0.255, -0.62);
    ctx.lineTo(0.375, -0.62);
    ctx.lineTo(0.367, -0.56);
    ctx.lineTo(0.255, -0.56);
    ctx.lineTo(0.25, -0.352);
    ctx.lineTo(0.22, -0.335);
    ctx.lineTo(0.195, -0.35);
    ctx.lineTo(0.195, -0.56);
    ctx.lineTo(0.083, -0.56);
    ctx.lineTo(0.078, -0.62);
    ctx.lineTo(0.195, -0.62);
    ctx.closePath();
  }, 0.6);
  // Plume and great helm
  for (const [x, y, fill] of [[-0.42, -1.0, other], [-0.36, -1.14, coat], [-0.22, -1.22, trim]] as const) {
    shape(ctx, pen, fill, () => {
      ctx.moveTo(0.02, -0.98);
      ctx.bezierCurveTo(-0.04, -1.16, x * 0.8, y - 0.1, x, y + 0.06);
      ctx.bezierCurveTo(x * 0.6, y + 0.06, -0.08, -1.02, 0.02, -0.98);
    });
  }
  shape(ctx, pen, mail, () => {
    ctx.moveTo(-0.13, -0.73);
    ctx.lineTo(-0.15, -0.95);
    ctx.quadraticCurveTo(0.02, -1.05, 0.17, -0.94);
    ctx.lineTo(0.18, -0.74);
    ctx.quadraticCurveTo(0.04, -0.67, -0.13, -0.73);
    ctx.closePath();
  });
  lines(ctx, pen, () => {
    ctx.moveTo(-0.02, -0.885);
    ctx.lineTo(0.175, -0.875);
  }, 2.2);
  lines(ctx, pen, () => {
    ctx.moveTo(0.1, -0.985);
    ctx.lineTo(0.1, -0.71);
    ctx.moveTo(-0.145, -0.885);
    ctx.lineTo(-0.02, -0.885);
    for (const [x, y] of [[0.02, -0.82], [0.055, -0.79], [0.02, -0.76], [0.14, -0.82], [0.14, -0.77]]) disc(ctx, x, y, 0.004);
  }, 0.8);
};

const hare: Beast = (ctx, pen, coat, trim, other) => {
  const soft = lerpColor(coat, pen.pale, 0.62);
  shape(ctx, pen, soft, () => disc(ctx, -0.25, -0.2, 0.075));
  // Far ear, far arm
  const ear = (dx: number, lean: number, inner: boolean) => {
    shape(ctx, pen, coat, () => {
      ctx.moveTo(-0.03 + dx, -0.84);
      ctx.bezierCurveTo(-0.16 + dx + lean, -0.96, -0.22 + dx + lean, -1.14, -0.17 + dx + lean * 1.5, -1.26);
      ctx.bezierCurveTo(-0.06 + dx + lean, -1.18, 0.04 + dx + lean * 0.3, -1.0, 0.06 + dx, -0.86);
      ctx.closePath();
    });
    if (!inner) return;
    shape(ctx, pen, soft, () => {
      ctx.moveTo(0.0 + dx, -0.89);
      ctx.bezierCurveTo(-0.09 + dx + lean, -0.98, -0.15 + dx + lean, -1.1, -0.14 + dx + lean * 1.4, -1.19);
      ctx.bezierCurveTo(-0.06 + dx + lean, -1.12, 0.02 + dx, -1.0, 0.03 + dx, -0.9);
      ctx.closePath();
    }, 0.6);
  };
  ear(0.05, 0.14, false);
  limb(ctx, pen, lerpColor(coat, pen.line, 0.14), 0.075, () => {
    ctx.moveTo(0.06, -0.52);
    ctx.quadraticCurveTo(0.26, -0.5, 0.42, -0.72);
  });
  // Feet and body
  limb(ctx, pen, coat, 0.075, () => {
    ctx.moveTo(0.02, -0.12);
    ctx.lineTo(0.02, -0.04);
    ctx.lineTo(0.26, -0.038);
  });
  shape(ctx, pen, coat, () => {
    ctx.moveTo(-0.03, -0.68);
    ctx.bezierCurveTo(-0.26, -0.52, -0.32, -0.14, -0.14, -0.05);
    ctx.lineTo(0.08, -0.06);
    ctx.bezierCurveTo(0.2, -0.2, 0.2, -0.46, 0.14, -0.66);
    ctx.closePath();
  });
  shape(ctx, pen, soft, () => {
    ctx.moveTo(0.13, -0.6);
    ctx.bezierCurveTo(0.02, -0.46, 0.02, -0.24, 0.1, -0.1);
    ctx.bezierCurveTo(0.2, -0.24, 0.19, -0.46, 0.13, -0.6);
  }, 0);
  limb(ctx, pen, coat, 0.085, () => {
    ctx.moveTo(-0.13, -0.2);
    ctx.quadraticCurveTo(0.06, -0.3, -0.06, -0.045);
    ctx.lineTo(0.16, -0.04);
  });
  // A little collar with a cape
  shape(ctx, pen, trim, () => {
    ctx.moveTo(-0.08, -0.69);
    ctx.bezierCurveTo(-0.2, -0.62, -0.24, -0.54, -0.25, -0.46);
    ctx.quadraticCurveTo(-0.17, -0.5, -0.12, -0.44);
    ctx.quadraticCurveTo(-0.05, -0.5, 0.02, -0.45);
    ctx.quadraticCurveTo(0.09, -0.51, 0.18, -0.48);
    ctx.quadraticCurveTo(0.18, -0.6, 0.12, -0.68);
    ctx.closePath();
  });
  // Head
  ear(0, 0, true);
  shape(ctx, pen, coat, () => {
    ctx.moveTo(-0.08, -0.76);
    ctx.bezierCurveTo(-0.07, -0.9, 0.08, -0.93, 0.17, -0.86);
    ctx.bezierCurveTo(0.27, -0.83, 0.32, -0.78, 0.3, -0.73);
    ctx.bezierCurveTo(0.26, -0.66, 0.12, -0.62, 0.02, -0.64);
    ctx.bezierCurveTo(-0.06, -0.66, -0.09, -0.7, -0.08, -0.76);
  });
  shape(ctx, pen, soft, () => disc(ctx, 0.17, -0.71, 0.075, 0.055, -0.1), 0);
  eye(ctx, pen, 0.1, -0.82, 0.034);
  lines(ctx, pen, () => {
    ctx.moveTo(0.18, -0.71);
    ctx.lineTo(0.04, -0.72);
    ctx.moveTo(0.18, -0.69);
    ctx.lineTo(0.06, -0.67);
  }, 0.5);
  // Horn
  shape(ctx, pen, other, () => {
    ctx.moveTo(0.29, -0.765);
    ctx.bezierCurveTo(0.44, -0.74, 0.54, -0.84, 0.54, -1.06);
    ctx.lineTo(0.8, -0.98);
    ctx.bezierCurveTo(0.74, -0.72, 0.52, -0.62, 0.28, -0.715);
    ctx.closePath();
  });
  shape(ctx, pen, lerpColor(other, pen.line, 0.55), () => disc(ctx, 0.67, -1.02, 0.135, 0.05, 0.3));
  lines(ctx, pen, () => {
    ctx.moveTo(0.4, -0.755);
    ctx.lineTo(0.42, -0.675);
    ctx.moveTo(0.52, -0.85);
    ctx.lineTo(0.66, -0.77);
    ctx.moveTo(0.53, -0.89);
    ctx.lineTo(0.71, -0.82);
  }, 1);
  limb(ctx, pen, coat, 0.08, () => {
    ctx.moveTo(-0.02, -0.55);
    ctx.quadraticCurveTo(0.2, -0.36, 0.34, -0.66);
  });
};

const monkey: Beast = (ctx, pen, coat, trim, other) => {
  const soft = lerpColor(coat, pen.pale, 0.66);
  limb(ctx, pen, coat, 0.055, () => {
    ctx.moveTo(-0.16, -0.08);
    ctx.bezierCurveTo(-0.56, 0.0, -0.62, -0.42, -0.42, -0.5);
    ctx.bezierCurveTo(-0.28, -0.54, -0.26, -0.36, -0.38, -0.36);
  });
  limb(ctx, pen, lerpColor(coat, pen.line, 0.14), 0.1, () => {
    ctx.moveTo(0.02, -0.12);
    ctx.quadraticCurveTo(0.34, -0.4, 0.32, -0.06);
    ctx.lineTo(0.44, -0.05);
  });
  shape(ctx, pen, coat, () => {
    ctx.moveTo(0.04, -0.72);
    ctx.bezierCurveTo(-0.28, -0.7, -0.38, -0.24, -0.26, 0);
    ctx.lineTo(0.14, 0);
    ctx.bezierCurveTo(0.24, -0.22, 0.24, -0.54, 0.04, -0.72);
  });
  // Waistcoat
  shape(ctx, pen, trim, () => {
    ctx.moveTo(0.06, -0.7);
    ctx.bezierCurveTo(-0.26, -0.7, -0.36, -0.42, -0.33, -0.2);
    ctx.quadraticCurveTo(-0.1, -0.12, 0.17, -0.2);
    ctx.bezierCurveTo(0.22, -0.4, 0.2, -0.6, 0.06, -0.7);
  });
  limb(ctx, pen, coat, 0.105, () => {
    ctx.moveTo(-0.08, -0.09);
    ctx.quadraticCurveTo(0.24, -0.38, 0.2, -0.055);
    ctx.lineTo(0.34, -0.05);
  });
  // Book, open to both sides
  shape(ctx, pen, other, () => {
    ctx.moveTo(0.5, -0.36);
    ctx.lineTo(0.27, -0.45);
    ctx.lineTo(0.25, -0.77);
    ctx.lineTo(0.5, -0.69);
    ctx.lineTo(0.76, -0.77);
    ctx.lineTo(0.74, -0.45);
    ctx.closePath();
  });
  shape(ctx, pen, pen.pale, () => {
    ctx.moveTo(0.5, -0.4);
    ctx.quadraticCurveTo(0.4, -0.49, 0.295, -0.48);
    ctx.lineTo(0.28, -0.78);
    ctx.quadraticCurveTo(0.42, -0.8, 0.5, -0.71);
    ctx.quadraticCurveTo(0.59, -0.8, 0.73, -0.78);
    ctx.lineTo(0.715, -0.48);
    ctx.quadraticCurveTo(0.6, -0.49, 0.5, -0.4);
  });
  lines(ctx, pen, () => {
    ctx.moveTo(0.5, -0.7);
    ctx.lineTo(0.5, -0.41);
    for (let i = 0; i < 4; i++) {
      const y = -0.7 + i * 0.06;
      if (i > 1) {
        ctx.moveTo(0.33, y - 0.01);
        ctx.quadraticCurveTo(0.41, y - 0.01, 0.46, y + 0.035);
      }
      ctx.moveTo(0.54, y + 0.035);
      ctx.quadraticCurveTo(0.6, y - 0.01, 0.68, y - 0.01);
    }
  }, 0.65);
  shape(ctx, pen, trim, () => ctx.rect(0.325, -0.74, 0.075, 0.075), 0.6);
  limb(ctx, pen, coat, 0.085, () => {
    ctx.moveTo(-0.06, -0.56);
    ctx.quadraticCurveTo(0.06, -0.28, 0.32, -0.45);
  });
  // Head with rivet spectacles
  shape(ctx, pen, soft, () => disc(ctx, -0.1, -0.86, 0.07));
  shape(ctx, pen, coat, () => disc(ctx, 0.07, -0.88, 0.18, 0.175));
  shape(ctx, pen, soft, () => {
    ctx.moveTo(0.07, -0.95);
    ctx.bezierCurveTo(0.02, -1.02, 0.12, -1.03, 0.15, -0.97);
    ctx.bezierCurveTo(0.2, -1.02, 0.27, -0.97, 0.23, -0.89);
    ctx.bezierCurveTo(0.32, -0.87, 0.34, -0.77, 0.26, -0.73);
    ctx.bezierCurveTo(0.16, -0.68, 0.04, -0.72, 0.06, -0.84);
    ctx.closePath();
  }, 0.8);
  for (const x of [0.1, 0.215]) {
    shape(ctx, pen, pen.pale, () => disc(ctx, x, -0.895, 0.052), 1);
    shape(ctx, pen, pen.line, () => disc(ctx, x + 0.012, -0.88, 0.02), 0);
  }
  lines(ctx, pen, () => {
    ctx.moveTo(0.14, -0.755);
    ctx.quadraticCurveTo(0.22, -0.73, 0.28, -0.78);
    disc(ctx, 0.25, -0.825, 0.006);
  }, 0.8);
  // Scholar's cap
  shape(ctx, pen, other, () => {
    ctx.moveTo(-0.11, -0.98);
    ctx.bezierCurveTo(-0.08, -1.14, 0.14, -1.16, 0.2, -1.02);
    ctx.quadraticCurveTo(0.05, -1.06, -0.11, -0.98);
  });
  shape(ctx, pen, trim, () => disc(ctx, 0.05, -1.12, 0.03), 0.8);
};

const piperCat: Beast = (ctx, pen, coat, trim, other) => {
  const soft = lerpColor(coat, pen.pale, 0.62);
  limb(ctx, pen, coat, 0.06, () => {
    ctx.moveTo(-0.14, -0.14);
    ctx.bezierCurveTo(-0.44, -0.04, -0.52, -0.3, -0.4, -0.42);
    ctx.bezierCurveTo(-0.32, -0.52, -0.42, -0.62, -0.5, -0.56);
  });
  // Drones over the shoulder
  for (const [x, y] of [[-0.42, -1.02], [-0.2, -1.2]]) {
    limb(ctx, pen, other, 0.036, () => {
      ctx.moveTo(0.06, -0.5);
      ctx.lineTo(x, y);
    });
    const angle = Math.atan2(y + 0.5, x - 0.06);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    shape(ctx, pen, trim, () => {
      ctx.moveTo(-0.08, -0.028);
      ctx.lineTo(0.06, -0.06);
      ctx.lineTo(0.06, 0.06);
      ctx.lineTo(-0.08, 0.028);
      ctx.closePath();
    });
    ctx.restore();
  }
  for (const [hip, foot] of [[-0.1, -0.14], [0.07, 0.1]]) {
    limb(ctx, pen, coat, 0.09, () => {
      ctx.moveTo(hip, -0.22);
      ctx.lineTo(foot, -0.045);
      ctx.lineTo(foot + 0.09, -0.042);
    });
  }
  shape(ctx, pen, coat, () => {
    ctx.moveTo(-0.08, -0.7);
    ctx.bezierCurveTo(-0.24, -0.52, -0.26, -0.2, -0.14, -0.13);
    ctx.lineTo(0.11, -0.13);
    ctx.bezierCurveTo(0.22, -0.24, 0.2, -0.5, 0.12, -0.7);
    ctx.closePath();
  });
  lines(ctx, pen, () => {
    for (const y of [-0.5, -0.4, -0.3]) {
      ctx.moveTo(-0.21, y);
      ctx.quadraticCurveTo(-0.14, y + 0.03, -0.1, y);
    }
  }, 1.3);
  // Pipes and bag
  limb(ctx, pen, other, 0.032, () => {
    ctx.moveTo(0.15, -0.7);
    ctx.quadraticCurveTo(0.26, -0.68, 0.25, -0.5);
  });
  limb(ctx, pen, other, 0.04, () => {
    ctx.moveTo(0.26, -0.36);
    ctx.lineTo(0.43, -0.14);
  });
  shape(ctx, pen, other, () => {
    ctx.moveTo(0.38, -0.16);
    ctx.lineTo(0.46, -0.21);
    ctx.lineTo(0.53, -0.08);
    ctx.lineTo(0.44, -0.04);
    ctx.closePath();
  });
  const bag = () => {
    ctx.moveTo(-0.08, -0.46);
    ctx.bezierCurveTo(0.0, -0.66, 0.34, -0.62, 0.36, -0.42);
    ctx.bezierCurveTo(0.36, -0.28, 0.18, -0.26, 0.06, -0.33);
    ctx.bezierCurveTo(0.0, -0.37, -0.06, -0.38, -0.08, -0.46);
  };
  shape(ctx, pen, trim, bag);
  ctx.save();
  ctx.beginPath();
  bag();
  ctx.clip();
  lines(ctx, pen, () => {
    for (let i = -3; i < 8; i++) {
      ctx.moveTo(-0.1 + i * 0.08, -0.24);
      ctx.lineTo(0.06 + i * 0.08, -0.7);
      ctx.moveTo(-0.1, -0.7 + i * 0.075);
      ctx.lineTo(0.4, -0.62 + i * 0.075);
    }
  }, 0.55, lerpColor(trim, contrastingColor(trim, [pen.pale, pen.line], 1.6), 0.75));
  ctx.restore();
  lines(ctx, pen, () => bag());
  limb(ctx, pen, coat, 0.08, () => {
    ctx.moveTo(-0.08, -0.6);
    ctx.quadraticCurveTo(-0.02, -0.4, 0.12, -0.46);
  });
  limb(ctx, pen, coat, 0.07, () => {
    ctx.moveTo(0.2, -0.32);
    ctx.lineTo(0.36, -0.27);
  });
  // Head
  shape(ctx, pen, coat, () => {
    ctx.moveTo(-0.2, -1.08);
    ctx.quadraticCurveTo(-0.11, -1.05, -0.07, -0.99);
    ctx.quadraticCurveTo(0.02, -1.01, 0.1, -0.99);
    ctx.quadraticCurveTo(0.15, -1.06, 0.23, -1.09);
    ctx.bezierCurveTo(0.27, -0.97, 0.27, -0.88, 0.25, -0.82);
    ctx.bezierCurveTo(0.2, -0.65, -0.16, -0.65, -0.21, -0.82);
    ctx.bezierCurveTo(-0.24, -0.88, -0.24, -0.98, -0.2, -1.08);
    ctx.closePath();
  });
  shape(ctx, pen, soft, () => {
    ctx.moveTo(0.02, -0.86);
    ctx.bezierCurveTo(0.14, -0.86, 0.22, -0.8, 0.16, -0.73);
    ctx.bezierCurveTo(0.1, -0.69, -0.04, -0.69, -0.1, -0.73);
    ctx.bezierCurveTo(-0.18, -0.8, -0.1, -0.86, 0.02, -0.86);
  }, 0);
  eye(ctx, pen, -0.085, -0.89, 0.036);
  eye(ctx, pen, 0.12, -0.89, 0.036);
  shape(ctx, pen, pen.red, () => {
    ctx.moveTo(-0.01, -0.835);
    ctx.lineTo(0.055, -0.835);
    ctx.lineTo(0.022, -0.8);
    ctx.closePath();
  }, 0.6);
  lines(ctx, pen, () => {
    ctx.moveTo(-0.02, -0.98);
    ctx.lineTo(-0.02, -0.94);
    ctx.moveTo(0.05, -0.98);
    ctx.lineTo(0.05, -0.94);
    ctx.moveTo(0.022, -0.8);
    ctx.quadraticCurveTo(0.05, -0.76, 0.1, -0.755);
    for (const side of [-1, 1]) {
      for (const lift of [0, 0.05]) {
        ctx.moveTo(0.02 + side * 0.13, -0.79 - lift * 0.4);
        ctx.lineTo(0.02 + side * 0.31, -0.78 - lift * 1.4);
      }
    }
  }, 0.7);
};

/** A small songbird, feet at (0, 0), 1 tall. */
const bird: Beast = (ctx, pen, coat, trim, other) => {
  const soft = lerpColor(coat, pen.pale, 0.6);
  lines(ctx, pen, () => {
    ctx.moveTo(-0.04, -0.24);
    ctx.lineTo(-0.06, 0);
    ctx.moveTo(0.1, -0.24);
    ctx.lineTo(0.1, 0);
  }, 1.4);
  shape(ctx, pen, trim, () => {
    ctx.moveTo(-0.24, -0.42);
    ctx.lineTo(-0.86, -0.22);
    ctx.lineTo(-0.8, -0.1);
    ctx.lineTo(-0.2, -0.24);
    ctx.closePath();
  });
  shape(ctx, pen, coat, () => {
    ctx.moveTo(-0.36, -0.34);
    ctx.bezierCurveTo(-0.2, -0.72, 0.06, -0.6, 0.1, -0.78);
    ctx.bezierCurveTo(0.14, -1.0, 0.46, -1.0, 0.48, -0.74);
    ctx.bezierCurveTo(0.5, -0.4, 0.3, -0.14, 0.04, -0.14);
    ctx.bezierCurveTo(-0.16, -0.14, -0.3, -0.2, -0.36, -0.34);
  });
  shape(ctx, pen, soft, () => {
    ctx.moveTo(0.44, -0.6);
    ctx.bezierCurveTo(0.4, -0.34, 0.24, -0.18, 0.06, -0.17);
    ctx.bezierCurveTo(0.12, -0.36, 0.24, -0.56, 0.44, -0.6);
  }, 0);
  shape(ctx, pen, other, () => {
    ctx.moveTo(0.06, -0.5);
    ctx.bezierCurveTo(-0.14, -0.62, -0.36, -0.44, -0.52, -0.24);
    ctx.bezierCurveTo(-0.24, -0.18, 0.06, -0.24, 0.06, -0.5);
  });
  shape(ctx, pen, pen.gold, () => {
    ctx.moveTo(0.46, -0.84);
    ctx.lineTo(0.7, -0.78);
    ctx.lineTo(0.47, -0.7);
    ctx.closePath();
  });
  eye(ctx, pen, 0.32, -0.8, 0.05);
};

// ── Vines ───────────────────────────────────────────────────────────────────

/** Ivy leaf with three pointed lobes: stalk at (0, 0), tip at (1, 0). */
function traceIvy(ctx: Ctx) {
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-0.16, -0.12, -0.2, -0.38, -0.14, -0.66);
  ctx.bezierCurveTo(0.08, -0.62, 0.3, -0.5, 0.36, -0.28);
  ctx.bezierCurveTo(0.56, -0.36, 0.82, -0.2, 1, 0);
  ctx.bezierCurveTo(0.82, 0.2, 0.56, 0.36, 0.36, 0.28);
  ctx.bezierCurveTo(0.3, 0.5, 0.08, 0.62, -0.14, 0.66);
  ctx.bezierCurveTo(-0.2, 0.38, -0.16, 0.12, 0, 0);
}

function drawIvy(ctx: Ctx, pen: Pen, x: number, y: number, angle: number, size: number, fill: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(size, size);
  const own = { ...pen, lw: pen.lw / size };
  shape(ctx, own, fill, () => traceIvy(ctx), 0.9);
  if (size > pen.lw * 9) {
    lines(ctx, own, () => {
      ctx.moveTo(0, 0);
      ctx.lineTo(0.66, 0);
      ctx.moveTo(0.1, 0);
      ctx.quadraticCurveTo(0.0, -0.2, -0.02, -0.42);
      ctx.moveTo(0.1, 0);
      ctx.quadraticCurveTo(0.0, 0.2, -0.02, 0.42);
    }, 0.55, lerpColor(fill, contrastingColor(fill, [pen.pale, pen.line], 1.5), 0.7));
  }
  ctx.restore();
}

function drawFlower(ctx: Ctx, pen: Pen, x: number, y: number, r: number, turn: number, petal: string, heart: string) {
  for (let i = 0; i < 5; i++) {
    const a = turn + (i / 5) * TAU;
    shape(ctx, pen, petal, () => {
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(
        x + Math.cos(a - 0.9) * r * 0.9, y + Math.sin(a - 0.9) * r * 0.9,
        x + Math.cos(a - 0.45) * r * 1.25, y + Math.sin(a - 0.45) * r * 1.25,
        x + Math.cos(a) * r * 0.88, y + Math.sin(a) * r * 0.88,
      );
      ctx.bezierCurveTo(
        x + Math.cos(a + 0.45) * r * 1.25, y + Math.sin(a + 0.45) * r * 1.25,
        x + Math.cos(a + 0.9) * r * 0.9, y + Math.sin(a + 0.9) * r * 0.9,
        x, y,
      );
    }, 0.9);
  }
  shape(ctx, pen, heart, () => disc(ctx, x, y, r * 0.3), 0.9);
}

/** Strawberry hanging from (0, 0) along +x. */
function drawFruit(ctx: Ctx, pen: Pen, x: number, y: number, angle: number, r: number, fill: string, leaf: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  shape(ctx, pen, fill, () => {
    ctx.moveTo(-r * 0.7, 0);
    ctx.bezierCurveTo(-r * 0.7, -r * 1.05, r * 0.3, -r * 0.95, r, 0);
    ctx.bezierCurveTo(r * 0.3, r * 0.95, -r * 0.7, r * 1.05, -r * 0.7, 0);
  });
  if (r > pen.lw * 5) {
    shape(ctx, pen, contrastingColor(fill, [pen.pale, pen.line], 1.4), () => {
      for (const [a, b] of [[-0.2, -0.4], [-0.2, 0], [-0.2, 0.4], [0.18, -0.22], [0.18, 0.22], [0.5, 0]]) disc(ctx, a * r, b * r, r * 0.07, r * 0.05);
    }, 0);
  }
  shape(ctx, pen, leaf, () => {
    ctx.moveTo(-r * 0.95, 0);
    ctx.lineTo(-r * 0.4, -r * 0.8);
    ctx.lineTo(-r * 0.48, -r * 0.25);
    ctx.lineTo(-r * 0.1, 0);
    ctx.lineTo(-r * 0.48, r * 0.25);
    ctx.lineTo(-r * 0.4, r * 0.8);
    ctx.closePath();
  }, 0.9);
  ctx.restore();
}

/** Ribbon through `points` that gets narrower from `from` to `to`. */
function drawRibbon(ctx: Ctx, points: readonly Point[], from: number, to: number, color: string, lead = 0) {
  const last = points.length - 1;
  const edge = (i: number, side: number): [number, number] => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(last, i + 1)]];
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const w = ((from + (to - from) * (i / last)) / 2) * side * (lead ? Math.min(1, i / lead) : 1);
    return [points[i].x - ((b.y - a.y) / long) * w, points[i].y + ((b.x - a.x) / long) * w];
  };
  ctx.beginPath();
  for (let i = 0; i <= last; i++) ctx.lineTo(...edge(i, 1));
  for (let i = last; i >= 0; i--) ctx.lineTo(...edge(i, -1));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

interface Scroll {
  x: number;
  y: number;
  r: number;
  /** Below the stem or above it. */
  hangs: boolean;
}

interface Slot {
  x: number;
  scene: number;
  scrolls: Scroll[];
  /** Ellipses that dots keep away from. */
  taken: { x: number; y: number; rx: number; ry: number }[];
}

// scheme-mode: semantic — the farthest colour from bg as pen line, flat paints for beasts and leaves, bg as parchment
export const marginaliaVineBeasts: PatternGenerator = {
  name: 'marginalia-vine-beasts',
  displayName: 'Marginalia Vine Beasts',
  description:
    'The margins of a medieval manuscript: spiral vines with ivy leaves, berries and gold dots, where a snail fights a knight, a hare blows a horn, a monkey reads and a cat plays the bagpipe.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vineWidth = getParam(options, paramDefs, 'vineWidth');
    const beasts = getParam(options, paramDefs, 'beasts');
    const berries = getParam(options, paramDefs, 'berries');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const thin = 1 / unit;

    const line = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const clear = fgColors.filter((color) => color !== line && contrastRatio(color, bg) >= 1.3);
    // One foreground colour: work with washes of the same ink
    const paints = clear.length > 1 ? clear : [...clear, ...[0.3, 0.52, 0.72].map((t) => lerpColor(line, bg, t))];
    const pale = lerpColor(bg, line, contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000') ? 0.12 : 0.02);
    const pen: Pen = {
      line,
      paper: bg,
      paints,
      red: nearestHue(paints, 8),
      blue: nearestHue(paints, 215),
      gold: nearestHue(paints, 44),
      green: nearestHue(paints, 140),
      pale,
      lw: Math.max(0.0042, thin * 0.9),
    };
    const vine = contrastingColor(bg, [lerpColor(pen.green, line, 0.25), line], 1.7);
    // Border panels take the deep colours, so pale vines and bright leaves stand out on them
    const deep = [pen.blue, pen.red, pen.green].filter((color, i, all) => all.indexOf(color) === i);
    const grounds = clear.length > 1 ? deep : [lerpColor(line, bg, 0.12)];
    const leaves = [pen.red, pen.blue, pen.gold, pen.green];
    const stemWidth = Math.max(0.015 * vineWidth, thin * 1.6);

    const step = 1 + Math.floor(place(0)() * 2) * 2;
    const firstScene = Math.floor(place(1)() * 4);
    const slide = place(2)() - 0.5;
    const mirror = place(7)() < 0.5 ? 1 : -1;
    const drop = 0.13 + (place(3)() - 0.5) * 0.1;
    const rowDir = place(4)() < 0.5 ? 1 : -1;
    const dirOf = (row: number) => (row % 2 ? -rowDir : rowDir);
    const waves = new Map<number, number>();
    const stemY = (row: number, x: number) => {
      let phase = waves.get(row);
      if (phase === undefined) waves.set(row, (phase = place(5, row)() * TAU));
      return row * ROW + drop + Math.sin(x * 3.1 + phase) * 0.016 + Math.sin(x * 7.3 + phase * 2) * 0.005;
    };

    const slots = new Map<string, Slot>();
    const slotAt = (row: number, i: number): Slot => {
      const key = `${row}:${i}`;
      const known = slots.get(key);
      if (known) return known;
      const random = place(6, row, i);
      const [side, wide, bigger] = Array.from({ length: 3 }, random);
      const rank = BEAST_RANKS[wrapIndex(i * mirror + row * 2, 4)];
      const x = (i + slide * 0.5 + (row % 2 ? 0.5 : 0)) * SLOT;
      const kind = wrapIndex(i * step + row * 2 + firstScene, 4);
      const occupied = rank < beasts;
      const scene = occupied ? kind : 4;
      const scrolls: Scroll[] = [];
      const taken: Slot['taken'] = [];
      for (const dx of [-0.25, 0.25]) {
        const r = HANG * (0.94 + (dx < 0 ? wide : bigger) * 0.08);
        const cx = x + dx * SLOT;
        scrolls.push({ x: cx, y: stemY(row, cx) + r + 0.006, r, hangs: true });
      }
      const flip = side < 0.5 ? 1 : -1;
      const risers = scene === 0 ? [] : scene === 4 ? [-0.26, 0.26] : [0.29 * flip];
      for (const dx of risers) {
        const r = RISE * (0.94 + bigger * 0.16);
        const cx = x + dx * SLOT;
        scrolls.push({ x: cx, y: stemY(row, cx) - r, r, hangs: false });
      }
      for (const { x: cx, y: cy, r, hangs } of scrolls) {
        if (!hangs) taken.push({ x: cx, y: cy - 0.06, rx: r + 0.055, ry: r + 0.1 });
      }
      if (scene === 0) taken.push({ x: x, y: stemY(row, x) - 0.2, rx: 0.52, ry: 0.32 });
      else if (scene < 4) taken.push({ x: x - 0.19 * flip * SLOT, y: stemY(row, x) - 0.24, rx: 0.24, ry: 0.34 });
      const slot = { x, scene: scene === 0 || scene === 4 ? scene : scene * flip, scrolls, taken };
      slots.set(key, slot);
      return slot;
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // Gold dots with short hairlines fill the parchment that is left
    const isFree = (x: number, y: number, r: number) => {
      const near = Math.floor((y - drop) / ROW);
      for (let row = near; row <= near + 1; row++) {
        const depth = y - stemY(row, x);
        if (depth > -r - 0.03 && depth < PANEL + r + 0.02) return false;
        const at = Math.round(x / SLOT - slide * 0.5 - (row % 2 ? 0.5 : 0));
        for (let i = at - 1; i <= at + 1; i++) {
          for (const spot of slotAt(row, i).taken) {
            if (((x - spot.x) / (spot.rx + r)) ** 2 + ((y - spot.y) / (spot.ry + r)) ** 2 < 1) return false;
          }
        }
      }
      return true;
    };
    const dots = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.031, jitter: 0.25, fill: 0.1 + 0.9 * berries },
        { radius: 0.017, jitter: 0.3, fill: 0.7 * berries },
      ],
      accept: (px, py, pr) => isFree((px - width / 2) / unit, (py - height / 2) / unit, pr / unit),
    });
    for (const { x: px, y: py, r: pr, tier, rand: random } of dots) {
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      const [pick, turn] = [random(), random() * TAU];
      if (r < thin * 2) continue;
      if (tier === 0) {
        const kind = pick < 0.6 ? 1 : 3;
        const rim = kind === 1 ? 0.68 : 0.86;
        lines(ctx, pen, () => {
          for (let i = 0; i < 10; i++) {
            const a = turn + (i / 10) * TAU;
            ctx.moveTo(x + Math.cos(a) * r * rim, y + Math.sin(a) * r * rim);
            ctx.lineTo(x + Math.cos(a) * r * (rim + 0.24), y + Math.sin(a) * r * (rim + 0.24));
          }
        }, 0.6);
        for (let i = 0; i < kind; i++) {
          const a = turn + (i / 3) * TAU;
          const off = kind === 1 ? 0 : r * 0.4;
          shape(ctx, pen, i ? pen.gold : kind === 1 ? pen.gold : pen.red, () => disc(ctx, x + Math.cos(a) * off, y + Math.sin(a) * off, r * (kind === 1 ? 0.52 : 0.33)), 0.8);
        }
      } else shape(ctx, pen, pick < 0.7 ? pen.gold : pen.red, () => disc(ctx, x, y, r * 0.5), 0.8);
    }

    const rows = Math.ceil((height / 2 / unit + 0.5) / ROW) + 1;
    const cols = Math.ceil(width / 2 / unit / SLOT) + 2;

    const drawScroll = (row: number, scroll: Scroll, dir: number, random: Rand, ground: string | undefined) => {
      const { x, y, r, hangs } = scroll;
      const [turnPick, fruitPick, first, twist] = Array.from({ length: 4 }, random);
      const turns = 1.95 + turnPick * 0.2;
      const stalkColor = ground ? contrastingColor(ground, [pen.pale, line], 1.8) : vine;
      const tones = ground ? leaves.map((leaf, i) => contrastingColor(ground, [leaf, leaves[(i + 1) % 4], leaves[(i + 2) % 4], pen.pale], 1.45)) : leaves;
      // The spiral leaves the stem along the stem's own direction, so the two never cross.
      const start = hangs ? -Math.PI / 2 : Math.PI / 2;
      const spin = hangs ? dir : -dir;
      const radius = (t: number) => r * (1 - 0.72 * t ** 0.86);
      const at = (t: number): Point => {
        const a = start + spin * t * turns * TAU;
        return { x: x + Math.cos(a) * radius(t), y: y + Math.sin(a) * radius(t) };
      };
      const lead = Array.from({ length: 6 }, (_, i) => {
        const px = x - dir * (0.12 - i * 0.02);
        return { x: px, y: stemY(row, px) + (hangs ? 0.006 : 0) * (i / 6) };
      });
      drawRibbon(ctx, [...lead, ...Array.from({ length: 81 }, (_, i) => at(i / 80))], stemWidth * 0.95, Math.max(stemWidth * 0.42, thin), stalkColor, 6);

      // Leaves on the outside of the outer turn, away from the stem
      const count = 6;
      for (let i = 0; i < count; i++) {
        const t = (0.16 + (i / (count - 1)) * 0.62) / turns;
        const a = start + spin * t * turns * TAU;
        const from = at(t);
        const lean = a + spin * 0.55;
        const stalk = 0.022;
        const tip = { x: from.x + Math.cos(lean) * stalk, y: from.y + Math.sin(lean) * stalk };
        const size = i % 2 ? 0.046 : 0.054;
        drawRibbon(ctx, [from, { x: (from.x + tip.x) / 2, y: (from.y + tip.y) / 2 }, tip], stemWidth * 0.5, stemWidth * 0.36, stalkColor);
        if (i % 2 && (first + i * 0.37) % 1 < berries) {
          const b = 0.0145;
          shape(ctx, pen, tones[(Math.floor(first * 4) + 2) % 4], () => disc(ctx, tip.x + Math.cos(lean) * b, tip.y + Math.sin(lean) * b, b), 0.9);
          for (const s of [-1, 1]) {
            const [bx, by] = [tip.x + Math.cos(lean + s * 0.9) * b * 2.3, tip.y + Math.sin(lean + s * 0.9) * b * 2.3];
            shape(ctx, pen, tones[(Math.floor(first * 4) + 2) % 4], () => disc(ctx, bx, by, b * 0.86), 0.9);
          }
        } else drawIvy(ctx, pen, tip.x, tip.y, lean, size, tones[(Math.floor(first * 4) + i) % 4]);
      }
      // Small leaves and tendrils between the turns
      for (const t of [0.36, 0.47, 0.58, 0.69]) {
        const from = at(t);
        const a = start + spin * t * turns * TAU + spin * 0.5;
        drawIvy(ctx, pen, from.x, from.y, a, r * 0.17, tones[(Math.floor(first * 4) + 1) % 4]);
      }
      for (const t of [0.2, 0.42]) {
        const from = at(t);
        const a = start + spin * t * turns * TAU + Math.PI + spin * -0.7;
        const l = r * 0.2;
        lines(ctx, pen, () => {
          ctx.moveTo(from.x, from.y);
          ctx.quadraticCurveTo(from.x + Math.cos(a) * l, from.y + Math.sin(a) * l, from.x + Math.cos(a + spin * 0.9) * l, from.y + Math.sin(a + spin * 0.9) * l);
        }, 1, stalkColor);
      }
      const end = at(1);
      const heading = start + spin * turns * TAU + spin * 1.9;
      const big = r * 0.34;
      const tone = tones[Math.floor(twist * 4)];
      if (fruitPick < 0.36) drawFlower(ctx, pen, x, y, big, twist * TAU, tone, contrastingColor(tone, [pen.gold, pen.pale], 1.2));
      else if (fruitPick < 0.68) drawIvy(ctx, pen, end.x, end.y, heading, big * 1.5, tone);
      else drawFruit(ctx, pen, end.x + Math.cos(heading) * big * 0.7, end.y + Math.sin(heading) * big * 0.7, heading, big * 0.86, tones[0], tones[3]);
    };

    for (let row = -rows; row <= rows; row++) {
      if (!seen(0, row * ROW + drop - 0.08, 0.5)) continue;
      const dir = dirOf(row);
      const reach = cols * SLOT;
      const middle = (i: number) => (i + slide * 0.5 + (row % 2 ? 0.5 : 0)) * SLOT;
      const groundOf = (i: number) => grounds[wrapIndex(i + row, grounds.length)];
      for (let i = -cols; i <= cols; i++) {
        const [left, right] = [middle(i - 0.5), middle(i + 0.5)];
        if (!seen(middle(i), stemY(row, middle(i)) + PANEL / 2, 0.6)) continue;
        const ground = groundOf(i);
        const panel = (inset: number) => {
          const bottom = row * ROW + drop + PANEL - inset;
          for (let k = 0; k <= 16; k++) {
            const x = left + inset + ((right - left - inset * 2) * k) / 16;
            ctx.lineTo(x, stemY(row, x) + inset * 0.8);
          }
          ctx.lineTo(right - inset, bottom);
          ctx.lineTo(left + inset, bottom);
          ctx.closePath();
        };
        shape(ctx, pen, pen.gold === ground ? pen.pale : pen.gold, () => panel(0));
        shape(ctx, pen, ground, () => panel(0.02), 0.9);
        const spark = contrastingColor(ground, [pen.pale, line], 1.8);
        if (0.0048 > thin * 0.9) {
          shape(ctx, pen, spark, () => {
            for (const [dx, dy] of [[0, 0.075], [0, 0.3], [-0.41, 0.075], [0.41, 0.075], [-0.41, 0.3], [0.41, 0.3], [-0.045, 0.19], [0.045, 0.19]]) {
              for (let k = 0; k < 3; k++) {
                const a = -Math.PI / 2 + (k / 3) * TAU;
                disc(ctx, middle(i) + dx + Math.cos(a) * 0.012, row * ROW + drop + dy + Math.sin(a) * 0.012, 0.0055);
              }
            }
          }, 0);
        }
      }
      const stem = Array.from({ length: Math.ceil((reach * 2) / 0.03) + 1 }, (_, i) => ({ x: -reach + i * 0.03, y: stemY(row, -reach + i * 0.03) }));
      drawRibbon(ctx, stem, stemWidth, stemWidth, vine);
      for (let i = -cols; i <= cols; i++) {
        const slot = slotAt(row, i);
        for (const [k, scroll] of slot.scrolls.entries()) {
          const random = place(7, row, i, k);
          if (seen(scroll.x, scroll.y, scroll.r + 0.12)) drawScroll(row, scroll, dir, random, scroll.hangs ? groundOf(i) : undefined);
        }
        if (!seen(slot.x, row * ROW + drop - 0.25, 0.75)) continue;
        const random = place(8, row, i);
        const [a, b, c, face, tall] = Array.from({ length: 5 }, random);
        const coat = paints[Math.floor(a * paints.length)];
        const rest = withoutColor(paints, coat);
        const trim = rest[Math.floor(b * rest.length)];
        const last = withoutColor(rest, trim);
        const other = last[Math.floor(c * last.length)];
        const stand = (beast: Beast, x: number, size: number, flip: number, colors: [string, string, string]) => {
          const slope = (stemY(row, x + 0.05) - stemY(row, x - 0.05)) / 0.1;
          ctx.save();
          ctx.translate(x, stemY(row, x) - stemWidth * 0.4);
          ctx.rotate(Math.atan(slope));
          ctx.scale(size * flip, size);
          beast(ctx, { ...pen, lw: pen.lw / size }, ...colors);
          ctx.restore();
        };
        const kind = Math.abs(slot.scene);
        const size = 0.4 + tall * 0.03;
        if (kind === 0) {
          const flip = face < 0.5 ? 1 : -1;
          stand(snail, slot.x + flip * 0.23, 0.4, -flip, [coat, trim, other]);
          stand(knight, slot.x - flip * 0.3, 0.42, flip, [trim, other, coat]);
        } else if (kind < 4) {
          const flip = Math.sign(slot.scene);
          stand([hare, monkey, piperCat][kind - 1], slot.x - 0.2 * flip * SLOT, size, face < 0.5 ? 1 : -1, [coat, trim, other]);
        }
        // Songbirds sit on the scrolls that rise from the stem
        for (const [k, scroll] of slot.scrolls.entries()) {
          const own = place(9, row, i, k);
          const [chance, pick, flip] = [own(), own(), own()];
          if (scroll.hangs || chance > 0.75) continue;
          const body = leaves[Math.floor(pick * 4)];
          const wing = withoutColor(paints, body);
          ctx.save();
          ctx.translate(scroll.x, scroll.y - scroll.r * 0.86 - stemWidth * 0.4);
          ctx.scale(flip < 0.5 ? 0.12 : -0.12, 0.12);
          bird(ctx, { ...pen, lw: pen.lw / 0.12 }, body, wing[0], wing[wing.length - 1]);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
