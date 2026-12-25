import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cardSize', label: 'Card Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'symbols', label: 'Symbols (some cards face down to all shown)', min: 0.65, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'rays', label: 'Rays (short and few to long and many)', min: 0.3, max: 1.6, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Card shape in card units: one unit is half the width of a card. */
const HALF_H = 1.66;
const COL = 0.345;
const ROW = 0.545;
const HALF_W = 0.152;

type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;

interface Look {
  ground: string;
  ink: string;
  pale: string;
  /** Three paints that stand out from the ground. */
  gold: string;
  accent: string;
  second: string;
  /** For large dark figures such as the cat. */
  dark: string;
  lw: number;
  fine: boolean;
}

const mirrored = (ctx: Ctx, draw: () => void) => {
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(side, 1);
    draw();
    ctx.restore();
  }
};

function shape(ctx: Ctx, k: Look, fill: string, trace: Trace, outline = 1) {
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

function line(ctx: Ctx, k: Look, color: string, trace: Trace, width = 1) {
  ctx.beginPath();
  trace(ctx);
  ctx.strokeStyle = color;
  ctx.lineWidth = k.lw * width;
  ctx.stroke();
}

function dot(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = color;
  ctx.fill();
}

function traceStar(ctx: Ctx, x: number, y: number, points: number, outer: number, inner: number, turn = -Math.PI / 2) {
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = turn + (i * Math.PI) / points;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    else ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  ctx.closePath();
}

/** A crescent open to the right. */
function traceCrescent(ctx: Ctx, x: number, y: number, r: number) {
  ctx.moveTo(x + r * 0.5, y - r * 0.87);
  ctx.arc(x, y, r, -Math.PI / 3, Math.PI / 3, true);
  ctx.quadraticCurveTo(x - r * 0.42, y, x + r * 0.5, y - r * 0.87);
  ctx.closePath();
}

function traceFlame(ctx: Ctx, x: number, y: number, w: number, h: number) {
  ctx.moveTo(x, y - h);
  ctx.bezierCurveTo(x + w * 0.25, y - h * 0.62, x + w, y - h * 0.45, x + w * 0.72, y - h * 0.12);
  ctx.quadraticCurveTo(x, y + h * 0.16, x - w * 0.72, y - h * 0.12);
  ctx.bezierCurveTo(x - w, y - h * 0.4, x - w * 0.15, y - h * 0.5, x, y - h);
  ctx.closePath();
}

/** A leaf from (x, y) pointing along `angle`. */
function traceLeaf(ctx: Ctx, x: number, y: number, angle: number, length: number, width: number) {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const at = (u: number, v: number): [number, number] => [x + c * u - s * v, y + s * u + c * v];
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(...at(length * 0.45, width), ...at(length, 0));
  ctx.quadraticCurveTo(...at(length * 0.45, -width), x, y);
  ctx.closePath();
}

function traceRoundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** A calm engraved face for a round disc of radius `r` at the origin. */
function face(ctx: Ctx, k: Look, r: number, skin: string) {
  const pen = contrastingColor(skin, [k.ink, k.pale], 2.4);
  ctx.save();
  ctx.scale(r, r);
  const lw = k.lw / r;
  const f = { ...k, lw };
  ctx.beginPath();
  ctx.arc(0, 0, 0.96, -Math.PI / 2, Math.PI / 2);
  ctx.quadraticCurveTo(0.16, 0.6, 0.02, 0.42);
  ctx.quadraticCurveTo(0.2, 0.3, 0.02, -0.12);
  ctx.quadraticCurveTo(0.12, -0.5, 0, -0.96);
  ctx.fillStyle = lerpColor(skin, k.accent, 0.3);
  ctx.fill();
  mirrored(ctx, () => {
    line(ctx, f, pen, (c) => {
      c.moveTo(0.14, -0.3);
      c.quadraticCurveTo(0.36, -0.46, 0.62, -0.26);
    }, 1.2);
    shape(ctx, { ...f, ink: pen }, k.pale, (c) => {
      c.moveTo(0.17, -0.06);
      c.quadraticCurveTo(0.36, -0.26, 0.58, -0.04);
      c.quadraticCurveTo(0.36, 0.09, 0.17, -0.06);
    }, 1);
    dot(ctx, contrastingColor(k.pale, [k.ink], 1), 0.37, -0.07, 0.085);
  });
  line(ctx, f, pen, (c) => {
    c.moveTo(-0.13, -0.28);
    c.quadraticCurveTo(-0.04, 0, -0.13, 0.18);
    c.quadraticCurveTo(0, 0.3, 0.13, 0.18);
  });
  shape(ctx, { ...f, ink: pen }, k.accent, (c) => {
    c.moveTo(-0.24, 0.45);
    c.quadraticCurveTo(-0.1, 0.36, 0, 0.42);
    c.quadraticCurveTo(0.1, 0.36, 0.24, 0.45);
    c.quadraticCurveTo(0, 0.64, -0.24, 0.45);
  }, 0.8);
  ctx.restore();
}

/** An almond eye of half width `r` at the origin. */
function eye(ctx: Ctx, k: Look, r: number, iris: string) {
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(-r, 0);
    c.quadraticCurveTo(0, -r * 1.05, r, 0);
    c.quadraticCurveTo(0, r * 1.05, -r, 0);
  });
  shape(ctx, k, iris, (c) => c.arc(0, 0, r * 0.4, 0, TAU), 0.8);
  dot(ctx, k.ink, 0, 0, r * 0.2);
  dot(ctx, k.pale, r * 0.12, -r * 0.13, r * 0.09);
}

function smallStars(ctx: Ctx, color: string, spots: readonly [number, number, number][]) {
  ctx.beginPath();
  for (const [x, y, r] of spots) {
    traceStar(ctx, x, y, 4, r, r * 0.3);
    if (x !== 0) traceStar(ctx, -x, y, 4, r, r * 0.3);
  }
  ctx.fillStyle = color;
  ctx.fill();
}

function clouds(ctx: Ctx, k: Look, y: number, fill: string) {
  mirrored(ctx, () => {
    shape(ctx, k, fill, (c) => {
      c.moveTo(-0.02, y + 0.4);
      c.lineTo(-0.02, y + 0.1);
      c.arc(0.12, y + 0.08, 0.15, Math.PI, -0.25);
      c.arc(0.38, y, 0.17, -Math.PI + 0.35, -0.1);
      c.arc(0.66, y + 0.02, 0.17, -Math.PI + 0.3, 0.2);
      c.lineTo(0.95, y + 0.4);
    });
    if (!k.fine) return;
    line(ctx, k, contrastingColor(fill, [k.ink, k.pale], 1.8), (c) => {
      c.arc(0.38, y + 0.03, 0.09, Math.PI, -0.2);
      c.moveTo(0.57, y + 0.08);
      c.arc(0.66, y + 0.08, 0.09, Math.PI, -0.2);
    }, 0.8);
  });
  // Hide the outline where the two halves meet
  ctx.fillStyle = fill;
  ctx.fillRect(-0.05, y + 0.1, 0.1, 0.4);
}

function water(ctx: Ctx, k: Look, y: number, fill: string) {
  shape(ctx, k, fill, (c) => {
    c.moveTo(-0.95, y + 0.6);
    c.lineTo(-0.95, y);
    for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.95 + (i + 0.5) * 0.3167, y - 0.12, -0.95 + (i + 1) * 0.3167, y);
    c.lineTo(0.95, y + 0.6);
  });
  const foam = contrastingColor(fill, [k.pale, k.ink], 1.5);
  for (const row of [1, 2]) {
    line(ctx, k, foam, (c) => {
      for (let i = 0; i < 5; i++) {
        const x = -0.8 + i * 0.32 + (row % 2) * 0.12;
        c.moveTo(x, y + row * 0.11);
        c.quadraticCurveTo(x + 0.08, y + row * 0.11 - 0.07, x + 0.16, y + row * 0.11);
      }
    });
  }
}

type Symbol = (ctx: Ctx, k: Look) => void;

const sun: Symbol = (ctx, k) => {
  for (let i = 0; i < 16; i++) {
    ctx.save();
    ctx.rotate((i * TAU) / 16);
    if (i % 2) {
      shape(ctx, k, k.accent, (c) => {
        c.moveTo(-0.07, -0.36);
        c.bezierCurveTo(-0.14, -0.5, 0.05, -0.56, -0.03, -0.72);
        c.bezierCurveTo(0.12, -0.6, 0.02, -0.5, 0.08, -0.36);
      });
    } else {
      shape(ctx, k, k.gold, (c) => {
        c.moveTo(-0.09, -0.34);
        c.lineTo(0, -0.78);
        c.lineTo(0.09, -0.34);
      });
    }
    ctx.restore();
  }
  shape(ctx, k, k.gold, (c) => c.arc(0, 0, 0.42, 0, TAU), 1.2);
  face(ctx, k, 0.42, k.gold);
};

const moon: Symbol = (ctx, k) => {
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(0.36, -0.6);
    c.bezierCurveTo(-0.62, -0.86, -0.98, 0.86, 0.36, 0.62);
    c.quadraticCurveTo(0.1, 0.52, 0.08, 0.36);
    c.quadraticCurveTo(0.2, 0.36, 0.16, 0.25);
    c.quadraticCurveTo(0.06, 0.24, 0.13, 0.17);
    c.lineTo(0.05, 0.13);
    c.quadraticCurveTo(0.2, 0.12, 0.09, 0.02);
    c.quadraticCurveTo(0.28, 0.02, 0.27, -0.05);
    c.quadraticCurveTo(0.13, -0.16, 0.08, -0.29);
    c.quadraticCurveTo(0.12, -0.5, 0.36, -0.6);
  }, 1.2);
  const pen = contrastingColor(k.pale, [k.ink], 1);
  line(ctx, k, pen, (c) => {
    c.moveTo(-0.16, -0.1);
    c.quadraticCurveTo(-0.05, 0, 0.07, -0.1);
    c.moveTo(-0.18, -0.24);
    c.quadraticCurveTo(-0.05, -0.33, 0.05, -0.24);
    for (const [x, y] of [[-0.15, -0.03], [-0.07, 0], [0.01, -0.02]]) {
      c.moveTo(x + 0.02, y - 0.04);
      c.lineTo(x, y + 0.04);
    }
  });
  dot(ctx, k.accent, -0.1, 0.15, 0.075);
  if (k.fine) {
    line(ctx, k, lerpColor(k.pale, k.ink, 0.45), (c) => {
      for (let i = 0; i < 6; i++) {
        const a = Math.PI * (0.72 + i * 0.11);
        c.moveTo(-0.05 + Math.cos(a) * 0.36, Math.sin(a) * 0.42);
        c.lineTo(-0.05 + Math.cos(a) * 0.44, Math.sin(a) * 0.52);
      }
    }, 0.8);
  }
  for (const [x, y, r] of [[0.44, -0.24, 0.13], [0.5, 0.16, 0.1], [0.38, 0.38, 0.07]]) {
    line(ctx, k, k.gold, (c) => {
      c.moveTo(x, -1.3);
      c.lineTo(x, y);
    }, 0.7);
    shape(ctx, k, k.gold, (c) => traceStar(c, x, y, 5, r, r * 0.45), 0.8);
  }
  clouds(ctx, k, 0.92, k.second);
};

const star: Symbol = (ctx, k) => {
  const facets = (points: number, outer: number, inner: number, turn: number, light: string, shade: string) => {
    for (let i = 0; i < points; i++) {
      const a = turn + (i * TAU) / points;
      for (const side of [-1, 1]) {
        shape(ctx, k, side < 0 ? light : shade, (c) => {
          c.moveTo(0, 0);
          c.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
          c.lineTo(Math.cos(a + (side * Math.PI) / points) * inner, Math.sin(a + (side * Math.PI) / points) * inner);
          c.closePath();
        }, 0.7);
      }
    }
  };
  ctx.save();
  ctx.translate(0, -0.12);
  facets(8, 0.52, 0.2, -Math.PI / 2 + Math.PI / 8, k.accent, lerpColor(k.accent, k.ink, 0.35));
  facets(8, 0.76, 0.26, -Math.PI / 2, k.gold, lerpColor(k.gold, k.ink, 0.32));
  shape(ctx, k, k.pale, (c) => c.arc(0, 0, 0.1, 0, TAU), 0.8);
  ctx.restore();
  water(ctx, k, 0.92, k.second);
};

const hand: Symbol = (ctx, k) => {
  const finger = (x: number, top: number, turn: number, w: number, bottom = 0.1) => {
    ctx.save();
    ctx.translate(x, bottom);
    ctx.rotate(turn);
    shape(ctx, k, k.pale, (c) => traceRoundRect(c, -w, top - bottom, w * 2, bottom - top + 0.1, w * 0.95));
    if (k.fine) {
      line(ctx, k, lerpColor(k.pale, k.ink, 0.55), (c) => {
        for (const at of [0.4, 0.68]) {
          c.moveTo(-w * 0.6, (top - bottom) * (1 - at));
          c.quadraticCurveTo(0, (top - bottom) * (1 - at) + 0.03, w * 0.6, (top - bottom) * (1 - at));
        }
      }, 0.7);
    }
    ctx.restore();
  };
  ctx.save();
  ctx.translate(0.02, 0.08);
  finger(-0.3, -0.62, -0.13, 0.095);
  finger(-0.105, -0.8, -0.03, 0.1);
  finger(0.1, -0.74, 0.05, 0.097);
  finger(0.29, -0.5, 0.17, 0.082);
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(-0.27, 0.74);
    c.quadraticCurveTo(-0.27, 0.56, -0.38, 0.42);
    c.quadraticCurveTo(-0.52, 0.26, -0.68, 0.06);
    c.quadraticCurveTo(-0.76, -0.1, -0.62, -0.13);
    c.quadraticCurveTo(-0.5, -0.1, -0.39, 0.08);
    c.lineTo(-0.38, -0.06);
    c.quadraticCurveTo(0, -0.16, 0.37, -0.04);
    c.quadraticCurveTo(0.42, 0.34, 0.27, 0.56);
    c.lineTo(0.26, 0.74);
  });
  // Cover the outline where the fingers join the palm
  ctx.fillStyle = k.pale;
  ctx.fillRect(-0.34, -0.09, 0.68, 0.12);
  ctx.save();
  ctx.translate(-0.01, 0.24);
  eye(ctx, k, 0.26, k.second);
  ctx.restore();
  if (k.fine) {
    line(ctx, k, lerpColor(k.pale, k.ink, 0.55), (c) => {
      for (const dx of [-0.16, -0.05, 0.06, 0.17]) {
        c.moveTo(dx - 0.01, 0.04);
        c.lineTo(dx * 1.25 - 0.01, -0.03);
      }
      c.moveTo(-0.3, 0.42);
      c.quadraticCurveTo(-0.12, 0.6, 0.18, 0.46);
    }, 0.8);
  }
  shape(ctx, k, k.accent, (c) => {
    c.moveTo(-0.34, 0.72);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.34 + (i + 0.5) * 0.17, 0.62, -0.34 + (i + 1) * 0.17, 0.72);
    c.lineTo(0.42, 1.3);
    c.lineTo(-0.42, 1.3);
  });
  for (const x of [-0.18, 0, 0.18]) dot(ctx, contrastingColor(k.accent, [k.gold, k.pale, k.ink], 1.5), x, 0.84, 0.035);
  ctx.restore();
  smallStars(ctx, k.gold, [[0.62, -0.5, 0.14], [0.6, 0.62, 0.1]]);
};

const snake: Symbol = (ctx, k) => {
  const r = 0.55;
  const start = -Math.PI / 2 + 0.34;
  const end = -Math.PI / 2 - 0.06 + TAU;
  const at = (t: number, out: number): [number, number] => {
    const a = start + (end - start) * t;
    return [Math.cos(a) * (r + out), Math.sin(a) * (r + out)];
  };
  const half = (t: number) => 0.115 * Math.min(1, 0.55 + (1 - t) * 4) * Math.min(1, 0.25 + (1 - t) * 1.6) ;
  shape(ctx, k, k.second, (c) => {
    for (let i = 0; i <= 60; i++) c.lineTo(...at(i / 60, half(i / 60)));
    for (let i = 60; i >= 0; i--) c.lineTo(...at(i / 60, -half(i / 60)));
    c.closePath();
  }, 1.2);
  const mark = contrastingColor(k.second, [k.gold, k.pale, k.ink], 1.5);
  for (let i = 1; i < 22; i++) {
    const t = i / 23;
    const [x, y] = at(t, 0);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(start + (end - start) * t);
    const s = half(t);
    ctx.beginPath();
    ctx.moveTo(-s * 0.72, 0);
    ctx.lineTo(0, -s * 0.62);
    ctx.lineTo(s * 0.72, 0);
    ctx.lineTo(0, s * 0.62);
    ctx.closePath();
    ctx.fillStyle = mark;
    ctx.fill();
    ctx.restore();
  }
  // The head closes over the tail at the top
  ctx.save();
  ctx.translate(...at(0, 0));
  ctx.rotate(0.3);
  shape(ctx, k, k.second, (c) => {
    c.moveTo(0.12, 0.13);
    c.bezierCurveTo(-0.02, 0.24, -0.3, 0.14, -0.38, 0.02);
    c.bezierCurveTo(-0.32, -0.12, -0.04, -0.24, 0.12, -0.1);
  }, 1.2);
  dot(ctx, k.gold, -0.12, -0.05, 0.048);
  dot(ctx, k.ink, -0.13, -0.05, 0.024);
  line(ctx, k, k.ink, (c) => {
    c.moveTo(-0.36, 0.03);
    c.quadraticCurveTo(-0.2, 0.09, -0.06, 0.06);
  });
  ctx.restore();
  for (let i = 0; i < 8; i++) {
    shape(ctx, k, i % 2 ? k.gold : k.accent, (c) => traceLeaf(c, 0, 0, (i * TAU) / 8 - Math.PI / 2, i % 2 ? 0.27 : 0.33, 0.13), 0.8);
  }
  shape(ctx, k, k.pale, (c) => c.arc(0, 0, 0.085, 0, TAU), 0.8);
};

const tower: Symbol = (ctx, k) => {
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(0.62, -1.12);
    c.lineTo(0.3, -0.72);
    c.lineTo(0.46, -0.7);
    c.lineTo(0.14, -0.4);
    c.lineTo(0.62, -0.78);
    c.lineTo(0.47, -0.8);
    c.lineTo(0.76, -1.1);
    c.closePath();
  });
  shape(ctx, k, k.dark, (c) => {
    c.moveTo(-0.9, 1.3);
    c.lineTo(-0.7, 0.92);
    c.lineTo(-0.42, 0.76);
    c.lineTo(0.38, 0.78);
    c.lineTo(0.66, 0.96);
    c.lineTo(0.9, 1.3);
  });
  for (const [x, y, w, h] of [[-0.16, -0.5, 0.13, 0.36], [0.12, -0.5, 0.12, 0.3], [-0.02, -0.5, 0.14, 0.46]]) {
    shape(ctx, k, k.accent, (c) => traceFlame(c, x, y, w, h));
  }
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(-0.3, 0.84);
    c.lineTo(-0.23, -0.3);
    c.lineTo(0.23, -0.3);
    c.lineTo(0.3, 0.84);
    c.closePath();
  }, 1.2);
  shape(ctx, k, lerpColor(k.pale, k.ink, 0.28), (c) => {
    c.moveTo(0.06, -0.3);
    c.lineTo(0.23, -0.3);
    c.lineTo(0.3, 0.84);
    c.lineTo(0.08, 0.84);
    c.closePath();
  }, 0);
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(-0.33, -0.28);
    c.lineTo(-0.33, -0.58);
    for (let i = 0; i < 4; i++) {
      const x = -0.33 + i * 0.187;
      c.lineTo(x, -0.58);
      c.lineTo(x + 0.1, -0.58);
      if (i < 3) {
        c.lineTo(x + 0.1, -0.48);
        c.lineTo(x + 0.187, -0.48);
      }
    }
    c.lineTo(0.33, -0.28);
    c.closePath();
  }, 1.2);
  if (k.fine) {
    line(ctx, k, lerpColor(k.pale, k.ink, 0.55), (c) => {
      for (const [x, y] of [[-0.18, -0.14], [0.1, -0.04], [-0.2, 0.18], [0.12, 0.34], [-0.2, 0.52], [0.1, 0.62], [-0.06, 0.38]]) {
        c.moveTo(x, y);
        c.lineTo(x + 0.1, y);
        c.lineTo(x + 0.1, y + 0.06);
      }
    }, 0.8);
  }
  for (const [x, y, r] of [[0, -0.02, 0.085], [0, 0.3, 0.06]]) {
    shape(ctx, k, k.gold, (c) => {
      c.moveTo(x - r, y + r * 1.5);
      c.lineTo(x - r, y);
      c.arc(x, y, r, Math.PI, 0);
      c.lineTo(x + r, y + r * 1.5);
      c.closePath();
    });
  }
  shape(ctx, k, k.ink, (c) => {
    c.moveTo(-0.1, 0.84);
    c.lineTo(-0.1, 0.64);
    c.arc(0, 0.64, 0.1, Math.PI, 0);
    c.lineTo(0.1, 0.84);
    c.closePath();
  }, 0);
  for (const [x, y] of [[-0.5, -0.4], [-0.58, 0.02], [0.52, 0], [-0.46, 0.36], [0.5, 0.36]]) {
    shape(ctx, k, k.accent, (c) => traceFlame(c, x, y, 0.05, 0.13), 0.7);
  }
};

const cup: Symbol = (ctx, k) => {
  mirrored(ctx, () => {
    for (const [reach, fall] of [[0.6, 0.9], [0.45, 0.84]]) {
      line(ctx, k, k.second, (c) => {
        c.moveTo(0.1, -0.3);
        c.bezierCurveTo(reach * 0.7, -0.62, reach, -0.3, reach, fall);
      }, 3.4);
    }
  });
  water(ctx, k, 0.94, k.second);
  shape(ctx, k, k.accent, (c) => {
    c.moveTo(0, -0.44);
    c.bezierCurveTo(-0.44, -0.72, -0.24, -1.02, 0, -0.84);
    c.bezierCurveTo(0.24, -1.02, 0.44, -0.72, 0, -0.44);
  }, 1.2);
  if (k.fine) line(ctx, k, k.pale, (c) => c.arc(-0.13, -0.8, 0.07, Math.PI, Math.PI * 1.5));
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(-0.44, -0.28);
    c.bezierCurveTo(-0.44, 0.22, -0.16, 0.3, -0.07, 0.36);
    c.lineTo(-0.05, 0.56);
    c.quadraticCurveTo(-0.08, 0.68, -0.3, 0.76);
    c.lineTo(-0.3, 0.84);
    c.lineTo(0.3, 0.84);
    c.lineTo(0.3, 0.76);
    c.quadraticCurveTo(0.08, 0.68, 0.05, 0.56);
    c.lineTo(0.07, 0.36);
    c.bezierCurveTo(0.16, 0.3, 0.44, 0.22, 0.44, -0.28);
    c.closePath();
  }, 1.2);
  shape(ctx, k, lerpColor(k.gold, k.ink, 0.3), (c) => {
    c.moveTo(0.16, -0.28);
    c.bezierCurveTo(0.2, 0.1, 0.08, 0.26, 0.05, 0.34);
    c.bezierCurveTo(0.16, 0.3, 0.44, 0.22, 0.44, -0.28);
    c.closePath();
  }, 0);
  shape(ctx, k, k.second, (c) => c.ellipse(0, -0.28, 0.44, 0.09, 0, 0, TAU));
  shape(ctx, k, k.gold, (c) => c.ellipse(0, 0.46, 0.11, 0.055, 0, 0, TAU));
  const gem = contrastingColor(k.gold, [k.accent, k.second, k.ink], 1.4);
  for (const x of [-0.2, 0, 0.2]) shape(ctx, k, gem, (c) => traceStar(c, x, -0.02 + (x === 0 ? 0.04 : 0), 4, 0.085, 0.05), 0.8);
};

const moth: Symbol = (ctx, k) => {
  mirrored(ctx, () => {
    shape(ctx, k, k.accent, (c) => {
      c.moveTo(0.04, 0.02);
      c.bezierCurveTo(0.3, 0.06, 0.6, 0.14, 0.54, 0.4);
      c.bezierCurveTo(0.5, 0.66, 0.26, 0.6, 0.24, 0.78);
      c.bezierCurveTo(0.12, 0.62, 0.06, 0.4, 0.04, 0.02);
    });
    shape(ctx, k, k.pale, (c) => {
      c.moveTo(0.04, -0.16);
      c.bezierCurveTo(0.22, -0.46, 0.5, -0.62, 0.76, -0.56);
      c.quadraticCurveTo(0.68, -0.36, 0.72, -0.2);
      c.quadraticCurveTo(0.62, -0.08, 0.62, 0.08);
      c.bezierCurveTo(0.4, 0.2, 0.18, 0.14, 0.04, 0.06);
      c.closePath();
    }, 1.2);
    shape(ctx, k, k.gold, (c) => {
      c.moveTo(0.44, -0.47);
      c.quadraticCurveTo(0.6, -0.55, 0.76, -0.56);
      c.quadraticCurveTo(0.68, -0.36, 0.72, -0.2);
      c.quadraticCurveTo(0.62, -0.08, 0.62, 0.08);
      c.quadraticCurveTo(0.56, 0.1, 0.52, 0.1);
      c.quadraticCurveTo(0.6, -0.2, 0.44, -0.47);
    }, 0.8);
    shape(ctx, k, k.second, (c) => c.arc(0.35, -0.15, 0.12, 0, TAU), 0.9);
    dot(ctx, k.pale, 0.35, -0.15, 0.07);
    dot(ctx, k.ink, 0.35, -0.15, 0.04);
    shape(ctx, k, k.gold, (c) => c.arc(0.33, 0.36, 0.085, 0, TAU), 0.8);
    dot(ctx, k.ink, 0.33, 0.36, 0.035);
    if (k.fine) {
      line(ctx, k, lerpColor(k.pale, k.ink, 0.5), (c) => {
        for (const [x, y] of [[0.44, -0.45], [0.24, -0.3], [0.5, 0.08], [0.3, 0.1]]) {
          c.moveTo(0.05, -0.06);
          c.quadraticCurveTo(x * 0.5, y * 0.4, x, y);
        }
      }, 0.7);
    }
    line(ctx, k, k.gold, (c) => {
      c.moveTo(0.03, -0.3);
      c.quadraticCurveTo(0.08, -0.56, 0.28, -0.66);
      if (!k.fine) return;
      for (let i = 1; i < 6; i++) {
        const t = i / 5;
        const [x, y] = [0.03 + 0.24 * t * t, -0.3 - 0.4 * t + 0.05 * t * t];
        c.moveTo(x - 0.05, y - 0.05);
        c.lineTo(x, y);
        c.lineTo(x + 0.07, y + 0.02);
      }
    }, 1.2);
  });
  shape(ctx, k, k.gold, (c) => c.ellipse(0, 0.2, 0.085, 0.36, 0, 0, TAU));
  line(ctx, k, k.ink, (c) => {
    for (let i = 0; i < 5; i++) {
      c.moveTo(-0.075, 0.12 + i * 0.09);
      c.lineTo(0.075, 0.12 + i * 0.09);
    }
  });
  shape(ctx, k, k.accent, (c) => c.ellipse(0, -0.12, 0.11, 0.15, 0, 0, TAU));
  shape(ctx, k, k.gold, (c) => c.arc(0, -0.3, 0.08, 0, TAU));
  ctx.save();
  ctx.translate(0, -0.92);
  ctx.rotate(-Math.PI / 2);
  shape(ctx, k, k.gold, (c) => traceCrescent(c, 0, 0, 0.17), 0.8);
  ctx.restore();
  smallStars(ctx, k.gold, [[0.5, 0.86, 0.1], [0, 0.98, 0.11]]);
};

const watcher: Symbol = (ctx, k) => {
  for (let i = -5; i <= 5; i++) {
    const a = -Math.PI / 2 + i * 0.235;
    shape(ctx, k, i % 2 ? k.accent : k.gold, (c) => {
      c.moveTo(Math.cos(a - 0.1) * 0.42, Math.sin(a - 0.1) * 0.38);
      c.lineTo(Math.cos(a) * (i % 2 ? 0.7 : 0.88), Math.sin(a) * (i % 2 ? 0.72 : 0.96));
      c.lineTo(Math.cos(a + 0.1) * 0.42, Math.sin(a + 0.1) * 0.38);
    }, 0.8);
  }
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(-0.78, 0);
    c.quadraticCurveTo(0, -0.92, 0.78, 0);
    c.quadraticCurveTo(0, 0.8, -0.78, 0);
  });
  eye(ctx, k, 0.66, k.second);
  if (k.fine) {
    const pen = contrastingColor(k.second, [k.pale, k.ink], 1.6);
    line(ctx, k, pen, (c) => {
      for (let i = 0; i < 16; i++) {
        const a = (i * TAU) / 16;
        c.moveTo(Math.cos(a) * 0.165, Math.sin(a) * 0.165);
        c.lineTo(Math.cos(a) * 0.235, Math.sin(a) * 0.235);
      }
    }, 0.8);
  }
  for (const [x, y, s] of [[0, 0.56, 1.25], [-0.27, 0.46, 1], [0.27, 0.46, 1], [-0.5, 0.33, 0.8], [0.5, 0.33, 0.8]]) {
    shape(ctx, k, k.accent, (c) => {
      c.moveTo(x, y);
      c.bezierCurveTo(x + 0.04 * s, y + 0.1 * s, x + 0.1 * s, y + 0.28 * s, x, y + 0.29 * s);
      c.bezierCurveTo(x - 0.1 * s, y + 0.28 * s, x - 0.04 * s, y + 0.1 * s, x, y);
    }, 0.8);
  }
};

const wing = (ctx: Ctx, k: Look, fill: string, tip: string) => {
  for (let i = 4; i >= 0; i--) {
    shape(ctx, k, i % 2 ? tip : fill, (c) => traceLeaf(c, 0.1, i * 0.035, -0.62 + i * 0.27, 0.66 - i * 0.085, 0.13), 0.9);
  }
};

const winged: Symbol = (ctx, k) => {
  ctx.save();
  ctx.translate(0, -0.42);
  mirrored(ctx, () => wing(ctx, k, k.pale, k.second));
  ctx.restore();
  shape(ctx, k, k.gold, (c) => {
    c.rect(-0.065, -0.2, 0.13, 1.16);
    c.rect(0.06, 0.56, 0.24, 0.1);
    c.rect(0.06, 0.78, 0.3, 0.12);
    c.rect(0.2, 0.6, 0.1, 0.12);
  }, 1.2);
  ctx.fillStyle = k.gold;
  ctx.fillRect(-0.05, 0.57, 0.24, 0.08);
  ctx.fillRect(-0.05, 0.795, 0.38, 0.09);
  shape(ctx, k, k.accent, (c) => c.ellipse(0, -0.12, 0.13, 0.055, 0, 0, TAU));
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(0, -0.12);
    c.bezierCurveTo(-0.66, -0.46, -0.34, -0.94, 0, -0.68);
    c.bezierCurveTo(0.34, -0.94, 0.66, -0.46, 0, -0.12);
  }, 1.2);
  shape(ctx, k, k.accent, (c) => {
    c.moveTo(0, -0.26);
    c.bezierCurveTo(-0.4, -0.48, -0.22, -0.76, 0, -0.56);
    c.bezierCurveTo(0.22, -0.76, 0.4, -0.48, 0, -0.26);
  });
  shape(ctx, k, k.pale, (c) => traceStar(c, 0, -0.48, 4, 0.1, 0.035), 0.6);
  smallStars(ctx, k.gold, [[0.56, 0.2, 0.12], [0.46, 0.66, 0.08]]);
};

const heart: Symbol = (ctx, k) => {
  for (const [x, w, h] of [[-0.18, 0.13, 0.36], [0.18, 0.13, 0.36], [0, 0.2, 0.58]]) {
    shape(ctx, k, k.gold, (c) => traceFlame(c, x, -0.36, w, h));
  }
  shape(ctx, k, k.accent, (c) => traceFlame(c, 0, -0.36, 0.1, 0.34), 0.8);
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(side, 1);
    ctx.rotate(0.7);
    shape(ctx, k, k.pale, (c) => {
      c.moveTo(-0.045, -0.7);
      c.lineTo(0.045, -0.7);
      c.lineTo(0.045, 0.72);
      c.lineTo(0, 0.88);
      c.lineTo(-0.045, 0.72);
      c.closePath();
    });
    shape(ctx, k, k.gold, (c) => traceRoundRect(c, -0.15, -0.74, 0.3, 0.08, 0.035));
    shape(ctx, k, k.second, (c) => traceRoundRect(c, -0.045, -0.9, 0.09, 0.17, 0.03));
    ctx.restore();
  }
  shape(ctx, k, k.accent, (c) => {
    c.moveTo(0, 0.58);
    c.bezierCurveTo(-0.84, 0.04, -0.52, -0.62, 0, -0.28);
    c.bezierCurveTo(0.52, -0.62, 0.84, 0.04, 0, 0.58);
  }, 1.4);
  if (k.fine) {
    line(ctx, k, contrastingColor(k.accent, [k.pale, k.ink], 1.5), (c) => {
      c.moveTo(-0.36, 0);
      c.quadraticCurveTo(-0.38, -0.2, -0.24, -0.24);
    }, 1.6);
  }
  const band = contrastingColor(k.accent, [k.gold, k.pale, k.ink], 1.4);
  shape(ctx, k, band, (c) => traceStar(c, 0, 0.06, 8, 0.2, 0.1));
  shape(ctx, k, k.pale, (c) => c.arc(0, 0.06, 0.06, 0, TAU), 0.8);
  mirrored(ctx, () => {
    line(ctx, k, k.second, (c) => {
      c.moveTo(0, 0.95);
      c.quadraticCurveTo(0.36, 0.94, 0.6, 0.62);
    }, 1.5);
    for (let i = 0; i < 4; i++) {
      for (const lean of [-0.75, 0.6]) {
        const t = 0.2 + i * 0.22;
        const [x, y] = [0.72 * t * (1 - t) + 0.6 * t * t, 0.95 * (1 - t) ** 2 + 1.88 * t * (1 - t) + 0.62 * t * t];
        shape(ctx, k, k.second, (c) => traceLeaf(c, x, y, -0.1 - t * 0.8 + lean, 0.19, 0.075), 0.7);
      }
    }
  });
};

const orb: Symbol = (ctx, k) => {
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(-0.46, 0.92);
    c.quadraticCurveTo(-0.32, 0.72, -0.34, 0.52);
    c.quadraticCurveTo(-0.46, 0.44, -0.5, 0.26);
    c.lineTo(0.5, 0.26);
    c.quadraticCurveTo(0.46, 0.44, 0.34, 0.52);
    c.quadraticCurveTo(0.32, 0.72, 0.46, 0.92);
    c.quadraticCurveTo(0, 0.76, -0.46, 0.92);
  }, 1.2);
  shape(ctx, k, k.accent, (c) => c.ellipse(0, 0.64, 0.09, 0.075, 0, 0, TAU));
  shape(ctx, k, k.second, (c) => c.arc(0, -0.12, 0.54, 0, TAU), 1.2);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, -0.12, 0.53, 0, TAU);
  ctx.clip();
  dot(ctx, lerpColor(k.second, k.ink, 0.35), 0.18, 0.08, 0.5);
  dot(ctx, k.second, 0.02, -0.12, 0.44);
  const inside = contrastingColor(k.second, [k.pale, k.gold, k.ink], 1.7);
  ctx.beginPath();
  traceCrescent(ctx, -0.04, -0.12, 0.27);
  traceStar(ctx, 0.2, -0.24, 5, 0.12, 0.05);
  traceStar(ctx, 0.18, 0.06, 4, 0.1, 0.03);
  traceStar(ctx, -0.02, -0.48, 4, 0.07, 0.025);
  ctx.fillStyle = inside;
  ctx.fill();
  ctx.restore();
  line(ctx, k, inside, (c) => c.arc(0, -0.12, 0.45, Math.PI * 1.08, Math.PI * 1.36), 1.8);
  smallStars(ctx, k.gold, [[0.66, -0.62, 0.12], [0, -0.92, 0.14], [0.68, 0.42, 0.09]]);
};

const cat: Symbol = (ctx, k) => {
  const eyes = contrastingColor(k.dark, [k.gold, k.pale, k.ink], 2);
  const pen = contrastingColor(k.dark, [k.pale, k.ink], 2);
  const f = { ...k, ink: k.dark === k.ink ? k.dark : k.ink };
  mirrored(ctx, () => {
    shape(ctx, k, k.pale, (c) => c.rect(0.5, 0.42, 0.17, 0.44));
    shape(ctx, k, k.accent, (c) => traceFlame(c, 0.585, 0.38, 0.075, 0.24), 0.8);
    shape(ctx, k, k.gold, (c) => c.rect(0.44, 0.84, 0.29, 0.07));
  });
  line(ctx, k, k.dark, (c) => {
    c.moveTo(0.22, 0.8);
    c.bezierCurveTo(0.62, 0.98, 0.52, 0.42, 0.42, 0.3);
    c.bezierCurveTo(0.34, 0.16, 0.5, 0.06, 0.54, 0.16);
  }, 5.5);
  shape(ctx, f, k.dark, (c) => {
    c.moveTo(-0.13, -0.24);
    c.bezierCurveTo(-0.24, 0.1, -0.44, 0.3, -0.37, 0.78);
    c.quadraticCurveTo(-0.36, 0.9, -0.24, 0.9);
    c.lineTo(0.24, 0.9);
    c.quadraticCurveTo(0.36, 0.9, 0.37, 0.78);
    c.bezierCurveTo(0.44, 0.3, 0.24, 0.1, 0.13, -0.24);
  });
  shape(ctx, f, k.dark, (c) => {
    c.moveTo(-0.27, -0.8);
    c.quadraticCurveTo(-0.17, -0.72, -0.1, -0.61);
    c.quadraticCurveTo(0, -0.64, 0.1, -0.61);
    c.quadraticCurveTo(0.17, -0.72, 0.27, -0.8);
    c.quadraticCurveTo(0.35, -0.54, 0.3, -0.34);
    c.quadraticCurveTo(0.2, -0.14, 0, -0.13);
    c.quadraticCurveTo(-0.2, -0.14, -0.3, -0.34);
    c.quadraticCurveTo(-0.35, -0.54, -0.27, -0.8);
  });
  mirrored(ctx, () => {
    shape(ctx, k, k.accent, (c) => {
      c.moveTo(0.24, -0.72);
      c.quadraticCurveTo(0.29, -0.62, 0.27, -0.53);
      c.lineTo(0.16, -0.6);
      c.closePath();
    }, 0);
    shape(ctx, k, eyes, (c) => {
      c.moveTo(0.05, -0.36);
      c.quadraticCurveTo(0.12, -0.5, 0.25, -0.44);
      c.quadraticCurveTo(0.2, -0.3, 0.05, -0.36);
    }, 0);
    ctx.beginPath();
    ctx.ellipse(0.155, -0.4, 0.022, 0.06, 0, 0, TAU);
    ctx.fillStyle = contrastingColor(eyes, [k.ink, k.dark], 2);
    ctx.fill();
    line(ctx, k, pen, (c) => {
      c.moveTo(0.1, -0.24);
      c.lineTo(0.42, -0.3);
      c.moveTo(0.1, -0.21);
      c.lineTo(0.42, -0.18);
      c.moveTo(0.06, 0.86);
      c.lineTo(0.06, 0.48);
      c.moveTo(0.06, 0.84);
      c.quadraticCurveTo(0.14, 0.76, 0.2, 0.86);
    }, 0.8);
  });
  shape(ctx, k, k.accent, (c) => {
    c.moveTo(-0.04, -0.29);
    c.lineTo(0.04, -0.29);
    c.lineTo(0, -0.24);
    c.closePath();
  }, 0);
  shape(ctx, k, eyes, (c) => traceStar(c, 0, -0.53, 4, 0.075, 0.025), 0);
  shape(ctx, k, k.accent, (c) => {
    c.moveTo(-0.17, -0.13);
    c.quadraticCurveTo(0, 0, 0.17, -0.13);
    c.lineTo(0.19, -0.05);
    c.quadraticCurveTo(0, 0.09, -0.19, -0.05);
    c.closePath();
  }, 0.8);
  ctx.save();
  ctx.translate(0, 0.16);
  ctx.rotate(-Math.PI / 2);
  shape(ctx, k, k.gold, (c) => traceCrescent(c, 0, 0, 0.11), 0.7);
  ctx.restore();
};

const scales: Symbol = (ctx, k) => {
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(-0.04, -0.6);
    c.lineTo(0.04, -0.6);
    c.quadraticCurveTo(0.02, 0.4, 0.07, 0.76);
    c.quadraticCurveTo(0.3, 0.8, 0.34, 0.94);
    c.lineTo(-0.34, 0.94);
    c.quadraticCurveTo(-0.3, 0.8, -0.07, 0.76);
    c.quadraticCurveTo(-0.02, 0.4, -0.04, -0.6);
  }, 1.2);
  mirrored(ctx, () => {
    line(ctx, k, k.gold, (c) => {
      c.moveTo(0.52, -0.52);
      c.lineTo(0.3, 0.2);
      c.moveTo(0.52, -0.52);
      c.lineTo(0.74, 0.2);
    }, 0.9);
    shape(ctx, k, k.accent, (c) => {
      c.moveTo(0.27, 0.2);
      c.lineTo(0.77, 0.2);
      c.quadraticCurveTo(0.72, 0.42, 0.52, 0.42);
      c.quadraticCurveTo(0.32, 0.42, 0.27, 0.2);
    }, 1.2);
    shape(ctx, k, k.gold, (c) => {
      c.moveTo(0, -0.62);
      c.bezierCurveTo(0.2, -0.7, 0.34, -0.42, 0.54, -0.56);
      c.quadraticCurveTo(0.6, -0.52, 0.52, -0.48);
      c.bezierCurveTo(0.34, -0.32, 0.2, -0.54, 0, -0.5);
    });
  });
  shape(ctx, k, k.gold, (c) => traceStar(c, -0.52, 0.06, 8, 0.17, 0.09), 0.9);
  shape(ctx, k, k.pale, (c) => traceCrescent(c, 0.52, 0.04, 0.15), 0.9);
  shape(ctx, k, k.pale, (c) => c.arc(0, -0.56, 0.09, 0, TAU));
  shape(ctx, k, k.accent, (c) => traceLeaf(c, 0, -0.64, -Math.PI / 2, 0.36, 0.13), 1);
  mirrored(ctx, () => shape(ctx, k, k.second, (c) => traceLeaf(c, 0.02, -0.64, -0.85, 0.32, 0.11), 1));
  smallStars(ctx, k.gold, [[0.3, 0.64, 0.09], [0.62, 0.78, 0.12]]);
};

const rose: Symbol = (ctx, k) => {
  line(ctx, k, k.second, (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(0.12, 0.4, -0.12, 0.7, 0, 1.02);
  }, 4);
  mirrored(ctx, () => {
    for (const [y, a, l] of [[0.52, -0.5, 0.48], [0.8, -0.12, 0.44]]) {
      shape(ctx, k, k.second, (c) => traceLeaf(c, 0, y, a, l, 0.16));
      line(ctx, k, lerpColor(k.second, k.ink, 0.6), (c) => {
        c.moveTo(0.04, y + Math.sin(a) * 0.04);
        c.lineTo(Math.cos(a) * l * 0.85, y + Math.sin(a) * l * 0.85);
      }, 0.8);
    }
  });
  const shade = lerpColor(k.accent, k.ink, 0.28);
  ctx.save();
  ctx.translate(0, -0.2);
  for (const [count, r, size, turn] of [[5, 0.32, 0.3, 0], [5, 0.2, 0.24, 0.63], [3, 0.1, 0.17, 0.2]]) {
    for (let i = 0; i < count; i++) {
      const a = turn - Math.PI / 2 + (i * TAU) / count;
      ctx.save();
      ctx.translate(Math.cos(a) * r, Math.sin(a) * r);
      ctx.rotate(a);
      shape(ctx, k, i % 2 ? shade : k.accent, (c) => c.ellipse(0, 0, size * 0.75, size, 0, 0, TAU), 1);
      ctx.restore();
    }
  }
  shape(ctx, k, k.accent, (c) => c.arc(0, 0, 0.14, 0, TAU));
  line(ctx, k, k.ink, (c) => {
    for (let i = 0; i <= 22; i++) {
      const a = i * 0.5;
      c.lineTo(Math.cos(a) * i * 0.0052, Math.sin(a) * i * 0.0052);
    }
  });
  ctx.restore();
  smallStars(ctx, k.gold, [[0.62, -0.72, 0.12], [0, -0.98, 0.1], [0.66, 0.18, 0.08]]);
};

const hourglass: Symbol = (ctx, k) => {
  ctx.save();
  ctx.translate(0, -0.1);
  mirrored(ctx, () => {
    ctx.translate(0.12, 0);
    wing(ctx, k, k.pale, k.accent);
  });
  ctx.restore();
  const glass = lerpColor(k.pale, k.second, 0.25);
  shape(ctx, k, glass, (c) => {
    c.moveTo(-0.28, -0.62);
    c.bezierCurveTo(-0.3, -0.2, -0.05, -0.12, -0.035, 0);
    c.bezierCurveTo(-0.05, 0.12, -0.3, 0.2, -0.28, 0.62);
    c.lineTo(0.28, 0.62);
    c.bezierCurveTo(0.3, 0.2, 0.05, 0.12, 0.035, 0);
    c.bezierCurveTo(0.05, -0.12, 0.3, -0.2, 0.28, -0.62);
    c.closePath();
  }, 1.2);
  const sand = contrastingColor(glass, [k.accent, k.second, k.ink], 1.5);
  shape(ctx, k, sand, (c) => {
    c.moveTo(-0.24, -0.34);
    c.quadraticCurveTo(0, -0.26, 0.24, -0.34);
    c.quadraticCurveTo(0.05, -0.12, 0.02, 0);
    c.lineTo(0.015, 0.36);
    c.quadraticCurveTo(0.16, 0.42, 0.26, 0.6);
    c.lineTo(-0.26, 0.6);
    c.quadraticCurveTo(-0.16, 0.42, -0.015, 0.36);
    c.lineTo(-0.02, 0);
    c.quadraticCurveTo(-0.05, -0.12, -0.24, -0.34);
  }, 0);
  for (const y of [-0.7, 0.7]) {
    shape(ctx, k, k.gold, (c) => traceRoundRect(c, -0.38, y - 0.08, 0.76, 0.16, 0.06), 1.2);
    for (const x of [-0.22, 0, 0.22]) dot(ctx, k.accent, x, y, 0.035);
  }
  mirrored(ctx, () => shape(ctx, k, k.gold, (c) => traceRoundRect(c, 0.29, -0.62, 0.06, 1.24, 0.03)));
  smallStars(ctx, k.gold, [[0.6, 0.66, 0.11], [0, -0.98, 0.12]]);
};

const skull: Symbol = (ctx, k) => {
  mirrored(ctx, () => {
    for (let i = 0; i < 5; i++) {
      const a = 0.1 + i * 0.24;
      const [x, y] = [Math.sin(a) * 0.66, 0.86 - (1 - Math.cos(a)) * 0.9];
      shape(ctx, k, k.second, (c) => traceLeaf(c, x, y, -a + (i % 2 ? 0.7 : -0.9), 0.26, 0.09), 0.8);
    }
  });
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(-0.24, 0.62);
    c.lineTo(-0.26, 0.4);
    c.quadraticCurveTo(-0.5, 0.34, -0.5, 0.1);
    c.bezierCurveTo(-0.62, -0.72, 0.62, -0.72, 0.5, 0.1);
    c.quadraticCurveTo(0.5, 0.34, 0.26, 0.4);
    c.lineTo(0.24, 0.62);
    c.quadraticCurveTo(0, 0.7, -0.24, 0.62);
  }, 1.3);
  mirrored(ctx, () => {
    shape(ctx, k, k.ink, (c) => c.ellipse(0.21, 0.08, 0.14, 0.15, 0.2, 0, TAU), 0);
    shape(ctx, k, k.gold, (c) => traceStar(c, 0.21, 0.08, 4, 0.1, 0.035), 0);
  });
  shape(ctx, k, k.ink, (c) => {
    c.moveTo(0, 0.2);
    c.lineTo(0.06, 0.34);
    c.lineTo(-0.06, 0.34);
    c.closePath();
  }, 0);
  line(ctx, k, k.ink, (c) => {
    c.moveTo(-0.2, 0.5);
    c.lineTo(0.2, 0.5);
    for (const x of [-0.14, -0.07, 0, 0.07, 0.14]) {
      c.moveTo(x, 0.43);
      c.lineTo(x, 0.57);
    }
  });
  for (const [x, y, r, fill] of [[-0.42, -0.36, 0.17, k.accent], [0.42, -0.36, 0.17, k.accent], [0, -0.56, 0.22, k.accent], [-0.22, -0.5, 0.13, k.gold], [0.22, -0.5, 0.13, k.gold]] as const) {
    for (let i = 0; i < 6; i++) {
      const a = (i * TAU) / 6 - Math.PI / 2;
      shape(ctx, k, fill, (c) => c.arc(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55, r * 0.42, 0, TAU), 0.8);
    }
    shape(ctx, k, fill === k.gold ? k.pale : k.gold, (c) => c.arc(x, y, r * 0.34, 0, TAU), 0.7);
  }
  smallStars(ctx, k.gold, [[0.66, -0.78, 0.1], [0, -0.98, 0.1]]);
};

const planet: Symbol = (ctx, k) => {
  const ring = (from: number, to: number) => {
    ctx.save();
    ctx.rotate(-0.36);
    line(ctx, k, k.ink, (c) => c.ellipse(0, 0, 0.74, 0.2, 0, from, to), 6.5);
    line(ctx, k, k.gold, (c) => c.ellipse(0, 0, 0.74, 0.2, 0, from, to), 4.4);
    line(ctx, k, k.accent, (c) => c.ellipse(0, 0, 0.66, 0.155, 0, from, to), 1.4);
    ctx.restore();
  };
  ring(Math.PI, TAU);
  shape(ctx, k, k.accent, (c) => c.arc(0, 0, 0.46, 0, TAU), 1.2);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.45, 0, TAU);
  ctx.clip();
  ctx.rotate(-0.36);
  for (const [y, h, fill] of [[-0.3, 0.1, k.gold], [-0.12, 0.06, k.pale], [0.02, 0.13, k.second], [0.24, 0.07, k.gold]] as const) {
    ctx.fillStyle = fill;
    ctx.fillRect(-0.6, y, 1.2, h);
  }
  ctx.globalAlpha = 0.28;
  ctx.fillStyle = k.ink;
  ctx.beginPath();
  ctx.arc(0, 0, 0.7, 0, TAU);
  ctx.arc(-0.14, -0.1, 0.46, 0, TAU, true);
  ctx.fill();
  ctx.restore();
  ring(0, Math.PI);
  shape(ctx, k, k.gold, (c) => traceStar(c, 0, -0.84, 8, 0.2, 0.08), 0.8);
  mirrored(ctx, () => {
    shape(ctx, k, k.pale, (c) => c.arc(0.42, 0.72, 0.1, 0, TAU), 0.8);
  });
  shape(ctx, k, k.pale, (c) => c.arc(0, 0.84, 0.13, 0, TAU), 0.8);
  smallStars(ctx, k.gold, [[0.6, -0.68, 0.1], [0.22, 0.62, 0.07]]);
};

const sword: Symbol = (ctx, k) => {
  mirrored(ctx, () => {
    for (let i = 0; i < 6; i++) {
      const a = 0.32 + i * 0.36;
      const [x, y] = [Math.sin(a) * 0.52, 0.3 + Math.cos(a) * 0.62];
      for (const lean of [0.75, -0.55]) {
        shape(ctx, k, k.second, (c) => traceLeaf(c, x, y, -a + lean, 0.27, 0.085), 0.8);
      }
    }
  });
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(0, -1.04);
    c.lineTo(0.085, -0.88);
    c.lineTo(0.085, 0.48);
    c.lineTo(-0.085, 0.48);
    c.lineTo(-0.085, -0.88);
    c.closePath();
  }, 1.2);
  shape(ctx, k, lerpColor(k.pale, k.ink, 0.35), (c) => {
    c.moveTo(0, -1.02);
    c.lineTo(0.075, -0.87);
    c.lineTo(0.075, 0.47);
    c.lineTo(0, 0.47);
    c.closePath();
  }, 0);
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(-0.36, 0.42);
    c.quadraticCurveTo(0, 0.56, 0.36, 0.42);
    c.lineTo(0.38, 0.52);
    c.quadraticCurveTo(0, 0.68, -0.38, 0.52);
    c.closePath();
  }, 1.1);
  shape(ctx, k, k.accent, (c) => traceRoundRect(c, -0.065, 0.6, 0.13, 0.26, 0.04));
  shape(ctx, k, k.gold, (c) => c.arc(0, 0.92, 0.1, 0, TAU));
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(-0.34, -0.36);
    c.lineTo(-0.42, -0.72);
    c.lineTo(-0.22, -0.54);
    c.lineTo(0, -0.8);
    c.lineTo(0.22, -0.54);
    c.lineTo(0.42, -0.72);
    c.lineTo(0.34, -0.36);
    c.quadraticCurveTo(0, -0.26, -0.34, -0.36);
  }, 1.2);
  for (const [x, y] of [[-0.42, -0.72], [0, -0.8], [0.42, -0.72]]) shape(ctx, k, k.pale, (c) => c.arc(x, y, 0.05, 0, TAU), 0.8);
  for (const x of [-0.2, 0, 0.2]) shape(ctx, k, k.accent, (c) => traceStar(c, x, -0.42 + (x === 0 ? 0.02 : 0), 4, 0.07, 0.045), 0.7);
};

const candle: Symbol = (ctx, k) => {
  dot(ctx, lerpColor(k.ground, k.gold, 0.4), 0, -0.5, 0.42);
  shape(ctx, k, k.gold, (c) => traceFlame(c, 0, -0.28, 0.17, 0.6), 1.2);
  shape(ctx, k, k.accent, (c) => traceFlame(c, 0, -0.28, 0.08, 0.3), 0.8);
  shape(ctx, k, k.pale, (c) => {
    c.moveTo(-0.2, 0.64);
    c.lineTo(-0.2, -0.2);
    c.quadraticCurveTo(0, -0.3, 0.2, -0.2);
    c.lineTo(0.2, 0.64);
    c.closePath();
  }, 1.2);
  shape(ctx, k, lerpColor(k.pale, k.gold, 0.35), (c) => {
    c.moveTo(-0.23, -0.18);
    c.quadraticCurveTo(0, -0.32, 0.23, -0.18);
    c.lineTo(0.23, 0.1);
    c.quadraticCurveTo(0.18, 0.2, 0.13, 0.08);
    c.quadraticCurveTo(0.08, -0.06, 0.04, 0.12);
    c.lineTo(0.04, 0.32);
    c.quadraticCurveTo(-0.02, 0.42, -0.07, 0.3);
    c.quadraticCurveTo(-0.08, -0.02, -0.14, 0.06);
    c.quadraticCurveTo(-0.2, 0.12, -0.23, 0);
    c.closePath();
  });
  shape(ctx, k, k.gold, (c) => {
    c.moveTo(-0.46, 0.6);
    c.quadraticCurveTo(0, 0.74, 0.46, 0.6);
    c.quadraticCurveTo(0.4, 0.84, 0.12, 0.84);
    c.lineTo(0.2, 0.98);
    c.lineTo(-0.2, 0.98);
    c.lineTo(-0.12, 0.84);
    c.quadraticCurveTo(-0.4, 0.84, -0.46, 0.6);
  }, 1.2);
  shape(ctx, k, k.gold, (c) => {
    c.arc(0.52, 0.72, 0.1, 0, TAU);
    c.moveTo(0.57, 0.72);
    c.arc(0.52, 0.72, 0.05, 0, TAU, true);
  });
  mirrored(ctx, () => {
    for (let i = 0; i < 3; i++) {
      shape(ctx, k, k.second, (c) => traceLeaf(c, 0.3 + i * 0.12, 0.4 - i * 0.2, -0.9 + (i % 2) * 0.9, 0.26, 0.09), 0.8);
    }
    line(ctx, k, k.second, (c) => {
      c.moveTo(0.26, 0.56);
      c.quadraticCurveTo(0.4, 0.3, 0.58, -0.08);
    }, 1.6);
  });
  smallStars(ctx, k.gold, [[0.56, -0.7, 0.13], [0.36, -0.98, 0.08]]);
};

const SYMBOLS: Symbol[] = [
  sun, moth, tower, hand, moon, cup, skull, star, snake, cat, scales, heart, watcher, rose, winged, orb, hourglass, planet, sword, candle,
];

/** Rays, a dotted halo and small stars behind a symbol. */
function backdrop(ctx: Ctx, k: Look, rays: number, kind: number) {
  const soft = lerpColor(k.gold, k.ground, 0.45);
  const count = Math.round(12 + rays * 14) * 2;
  const reach = 0.78 + rays * 0.62;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const a = (i * TAU) / count - Math.PI / 2;
    const long = i % 2 === 0;
    const half = (long ? 0.34 : 0.2) / count;
    const r = long ? reach : 0.72 + (reach - 0.72) * 0.45;
    ctx.moveTo(Math.cos(a - half * 6) * 0.3, Math.sin(a - half * 6) * 0.3);
    ctx.lineTo(Math.cos(a - half * 1.6) * r, Math.sin(a - half * 1.6) * r);
    ctx.lineTo(Math.cos(a + half * 1.6) * r, Math.sin(a + half * 1.6) * r);
    ctx.lineTo(Math.cos(a + half * 6) * 0.3, Math.sin(a + half * 6) * 0.3);
    ctx.closePath();
  }
  ctx.fillStyle = soft;
  ctx.fill();
  if (kind % 3 === 1) dot(ctx, lerpColor(k.ground, k.second, 0.26), 0, 0, 0.7);
  ctx.beginPath();
  const dots = 40;
  for (let i = 0; i < dots; i++) {
    const a = (i * TAU) / dots;
    const r = i % 2 ? 0.014 : 0.024;
    ctx.moveTo(Math.cos(a) * 0.8 + r, Math.sin(a) * 0.8);
    ctx.arc(Math.cos(a) * 0.8, Math.sin(a) * 0.8, Math.max(r, k.lw * 0.5), 0, TAU);
  }
  ctx.fillStyle = k.gold;
  ctx.fill();
}

/** Trace the picture window of a card: an arch, a plain panel or a panel with cut corners. */
function traceWindow(ctx: Ctx, kind: number, grow = 0) {
  const [w, top, bottom] = [0.76 + grow, -1.4 - grow, 1.08 + grow];
  if (kind === 0) {
    ctx.moveTo(-w, bottom);
    ctx.lineTo(-w, top + 0.62);
    ctx.quadraticCurveTo(-w, top, 0, top);
    ctx.quadraticCurveTo(w, top, w, top + 0.62);
    ctx.lineTo(w, bottom);
  } else if (kind === 1) {
    ctx.rect(-w, top, w * 2, bottom - top);
  } else {
    const c = 0.24;
    ctx.moveTo(-w + c, top);
    ctx.lineTo(w - c, top);
    ctx.arc(w, top, c, Math.PI, Math.PI / 2, true);
    ctx.lineTo(w, bottom - c);
    ctx.arc(w, bottom, c, -Math.PI / 2, Math.PI, true);
    ctx.lineTo(-w + c, bottom);
    ctx.arc(-w, bottom, c, 0, -Math.PI / 2, true);
    ctx.lineTo(-w, top + c);
    ctx.arc(-w, top, c, Math.PI / 2, 0, true);
  }
  ctx.closePath();
}

/** A wordless ornament strip under the picture. */
function strip(ctx: Ctx, k: Look, kind: number) {
  const y = 1.32;
  if (kind === 0) {
    for (const [i, r] of [[-2, 0.05], [-1, 0.07], [0, 0.09], [1, 0.07], [2, 0.05]]) {
      const x = i * 0.27;
      dot(ctx, k.gold, x, y, r);
      if (i !== 0) dot(ctx, k.ground, x + Math.sign(i) * r * 0.7, y, r * 0.9);
    }
  } else if (kind === 1) {
    ctx.beginPath();
    for (let i = -3; i <= 3; i++) traceStar(ctx, i * 0.2, y, 4, i % 2 ? 0.06 : 0.1, i % 2 ? 0.03 : 0.035);
    ctx.fillStyle = k.gold;
    ctx.fill();
  } else {
    line(ctx, k, k.gold, (c) => {
      c.moveTo(-0.68, y + 0.05);
      for (let i = 0; i < 6; i++) {
        const x = -0.68 + i * 0.2267;
        c.quadraticCurveTo(x + 0.113, y - (i % 2 ? -0.16 : 0.16), x + 0.2267, y + (i % 2 ? 0.05 : 0.05));
      }
    }, 1.3);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const x = -0.567 + i * 0.2267;
      const at = y + (i % 2 ? -0.03 : 0.06);
      ctx.moveTo(x + 0.028, at);
      ctx.arc(x, at, 0.028, 0, TAU);
    }
    ctx.fillStyle = k.accent;
    ctx.fill();
  }
}

function faceUp(ctx: Ctx, k: Look, frame: string, symbol: number, style: number, rays: number) {
  const window = style % 3;
  // Corner pieces outside an arch or cut corners take the frame colour
  ctx.fillStyle = frame;
  ctx.fillRect(-0.86, -1.52, 1.72, 3.04);
  const trim = contrastingColor(frame, [k.gold, k.pale, k.ink], 1.5);
  ctx.save();
  ctx.beginPath();
  traceWindow(ctx, window);
  ctx.fillStyle = k.ground;
  ctx.fill();
  ctx.clip();
  ctx.translate(0, -0.14);
  backdrop(ctx, k, rays, style);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  SYMBOLS[symbol](ctx, k);
  ctx.restore();
  line(ctx, k, trim, (c) => traceWindow(c, window), 2);
  if (k.fine) line(ctx, k, trim, (c) => traceWindow(c, window, 0.05), 0.7);
  if (window === 0) {
    mirrored(ctx, () => {
      ctx.beginPath();
      ctx.moveTo(0.84, -1.5);
      ctx.arc(0.84, -1.5, 0.2, Math.PI / 2, Math.PI);
      ctx.fillStyle = trim;
      ctx.fill();
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 2 + ((i + 0.5) * Math.PI) / 8;
        line(ctx, k, trim, (c) => {
          c.moveTo(0.84 + Math.cos(a) * 0.24, -1.5 + Math.sin(a) * 0.24);
          c.lineTo(0.84 + Math.cos(a) * 0.34, -1.5 + Math.sin(a) * 0.34);
        });
      }
    });
  } else if (window === 2) {
    ctx.beginPath();
    for (const x of [-0.76, 0.76]) for (const y of [-1.41, 1.09]) traceStar(ctx, x, y, 4, 0.13, 0.05, 0);
    ctx.fillStyle = trim;
    ctx.fill();
  }
  strip(ctx, { ...k, ground: frame, gold: trim, accent: contrastingColor(frame, [k.accent, trim], 1.5) }, (style >> 1) % 3);
}

/** The back of a card reads the same from both ends. */
function faceDown(ctx: Ctx, k: Look) {
  ctx.fillStyle = k.ground;
  ctx.fillRect(-0.86, -1.52, 1.72, 3.04);
  const trim = k.gold;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-0.78, -1.44, 1.56, 2.88);
  ctx.clip();
  line(ctx, k, lerpColor(k.ground, trim, 0.6), (c) => {
    for (let i = -6; i <= 6; i++) {
      c.moveTo(-0.9 + i * 0.36, -1.62);
      c.lineTo(-0.9 + i * 0.36 + 2.16, 1.62);
      c.moveTo(0.9 - i * 0.36, -1.62);
      c.lineTo(0.9 - i * 0.36 - 2.16, 1.62);
    }
  }, 0.9);
  ctx.beginPath();
  for (let row = -6; row <= 6; row++) {
    for (let col = -3; col <= 3; col++) {
      const x = (col + (row % 2 ? 0.5 : 0)) * 0.36;
      traceStar(ctx, x, row * 0.27, 4, 0.07, 0.025);
    }
  }
  ctx.fillStyle = trim;
  ctx.fill();
  ctx.restore();
  line(ctx, k, trim, (c) => c.rect(-0.78, -1.44, 1.56, 2.88), 1.8);
  shape(ctx, k, k.ground, (c) => {
    c.moveTo(0, -0.92);
    c.quadraticCurveTo(0.12, -0.6, 0.6, -0.42);
    c.quadraticCurveTo(0.7, 0, 0.6, 0.42);
    c.quadraticCurveTo(0.12, 0.6, 0, 0.92);
    c.quadraticCurveTo(-0.12, 0.6, -0.6, 0.42);
    c.quadraticCurveTo(-0.7, 0, -0.6, -0.42);
    c.quadraticCurveTo(-0.12, -0.6, 0, -0.92);
  }, 0);
  line(ctx, k, trim, (c) => {
    c.moveTo(0, -0.92);
    c.quadraticCurveTo(0.12, -0.6, 0.6, -0.42);
    c.quadraticCurveTo(0.7, 0, 0.6, 0.42);
    c.quadraticCurveTo(0.12, 0.6, 0, 0.92);
    c.quadraticCurveTo(-0.12, 0.6, -0.6, 0.42);
    c.quadraticCurveTo(-0.7, 0, -0.6, -0.42);
    c.quadraticCurveTo(-0.12, -0.6, 0, -0.92);
  }, 1.8);
  shape(ctx, k, trim, (c) => traceStar(c, 0, 0, 16, 0.46, 0.31), 0);
  dot(ctx, k.ground, 0, 0, 0.27);
  ctx.beginPath();
  traceCrescent(ctx, -0.02, 0, 0.19);
  ctx.fillStyle = trim;
  ctx.fill();
  for (const y of [-0.66, 0.66]) shape(ctx, k, k.accent, (c) => c.arc(0, y, 0.055, 0, TAU), 0);
}

// scheme-mode: semantic — the darkest and lightest colours as engraving ink and card stock, the rest as panel paints, bg as cloth
export const celestialCardSpread: PatternGenerator = {
  name: 'celestial-card-spread',
  displayName: 'Celestial Card Spread',
  description:
    'Ornate picture cards spread on a cloth like a fortune teller’s table: a sun with a face, moon, star, hand with an eye, snake, tower, cup, moth, skull and black cat, with golden rays, dotted halos and patterned card backs',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cardSize = getParam(options, paramDefs, 'cardSize');
    const symbols = getParam(options, paramDefs, 'symbols');
    const rays = getParam(options, paramDefs, 'rays');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const tilt = (place(0)() - 0.5) * 0.5;
    const seen = pictureTest(options, { unit, angle: tilt });

    const onWhite = (color: string) => contrastRatio(color, '#ffffff');
    const tones = [...new Set([bg, ...fgColors])].sort((a, b) => onWhite(a) - onWhite(b));
    const lightest = tones[0];
    const darkest = tones[tones.length - 1];
    const pale = lerpColor(lightest, '#ffffff', onWhite(lightest) > 1.6 ? 0.45 : 0.1);
    const ink = lerpColor(darkest, '#000000', onWhite(darkest) < 8 ? 0.45 : 0.1);
    const paints = tones.filter((color) => contrastRatio(color, pale) > 1.25 && contrastRatio(color, ink) > 1.35);
    // Two-colour palettes get washes between ink and stock
    const inks = paints.length > 2 ? paints : [...paints, ...[0.3, 0.5, 0.7].map((t) => lerpColor(ink, pale, t))];
    const goldPaint = nearestHue(inks, 46);
    const red = nearestHue(withoutColor(inks, goldPaint), 6);
    const blue = nearestHue(withoutColor(withoutColor(inks, goldPaint), red), 215);
    const green = nearestHue(withoutColor(withoutColor(inks, goldPaint), red), 150);
    const night = lerpColor(ink, blue, 0.22);
    const deep = (color: string) => (contrastRatio(color, ink) > 4.2 ? lerpColor(color, ink, 0.5) : color);
    const grounds = [night, pale, deep(red), night, lerpColor(pale, goldPaint, 0.4), deep(blue)];

    const half = HALF_W * cardSize;
    const [colStep, rowStep] = [COL * Math.sqrt(cardSize), ROW * Math.sqrt(cardSize)];
    const lookOn = (ground: string): Look => {
      const pick = (...wanted: string[]) => contrastingColor(ground, [...wanted, pale, ink], 1.55);
      const dark = onWhite(ground) > 4;
      const bright = (color: string) => (dark && contrastRatio(color, ground) < 2.2 ? lerpColor(color, pale, 0.4) : color);
      return {
        ground,
        ink,
        pale,
        gold: pick(bright(goldPaint), bright(red)),
        accent: pick(bright(red), bright(blue)),
        second: pick(bright(blue === red ? green : blue), bright(green)),
        dark: contrastingColor(ground, [ink, bright(blue), pale], 1.9),
        lw: Math.max(0.017, (thin * 0.75) / half),
        fine: half * unit > 40,
      };
    };
    const looks = grounds.map(lookOn);
    const frames = [deep(blue), night, deep(red), deep(green)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(tilt);

    // ── Cloth ──
    const thread = lerpColor(bg, contrastRatio(bg, pale) > contrastRatio(bg, ink) ? pale : ink, 0.17);
    const reach = Math.hypot(width, height) / unit / 2;
    const step = 0.105;
    const count = Math.ceil(reach / step) + 1;
    ctx.beginPath();
    for (let row = -count; row <= count; row++) {
      for (let col = -count; col <= count; col++) {
        const [x, y] = [(col + (row % 2 ? 0.5 : 0)) * step, row * step * 0.62];
        if (!seen(x, y, step)) continue;
        if (row % 2) traceStar(ctx, x, y, 4, 0.017, 0.006);
        else {
          ctx.moveTo(x + 0.005, y);
          ctx.arc(x, y, 0.005, 0, TAU);
        }
      }
    }
    ctx.fillStyle = thread;
    ctx.fill();

    // ── Cards ──
    const [colShift, rowShift, symbolShift, downShift, lookShift] = Array.from({ length: 5 }, (_, i) => place(1, i)());
    const deck = SYMBOLS.map((_, i) => ({ i, sort: place(2, i)() })).sort((a, b) => a.sort - b.sort);
    const cards: { x: number; y: number; turn: number; order: number; draw: () => void }[] = [];
    const radius = half * Math.hypot(1.05, HALF_H + 0.05);
    const cols = Math.ceil(reach / colStep) + 2;
    const rows = Math.ceil(reach / rowStep) + 2;
    const stock = lerpColor(pale, goldPaint, 0.08);
    for (let col = -cols; col <= cols; col++) {
      for (let row = -rows; row <= rows; row++) {
        const random = place(3, col, row);
        const [jx, jy, lean, wild, order, style] = Array.from({ length: 6 }, random);
        const x = (col + (colShift - 0.5) * 0.6) * colStep + (jx - 0.5) * 0.05;
        const y = (row + (wrapIndex(col, 2) ? 0.5 : 0) + (rowShift - 0.5) * 0.5) * rowStep + (jy - 0.5) * 0.09;
        if (!seen(x, y, radius)) continue;
        const turn = (lean - 0.5) * (wild < 0.22 ? 1.1 : 0.34);
        const up = (wrapIndex(col * 2 + row * 3 + Math.floor(downShift * 7), 7) + 0.5) / 7 < symbols;
        const symbol = deck[wrapIndex(col + row * 6 + Math.floor(symbolShift * 20), SYMBOLS.length)].i;
        const theme = wrapIndex(col * 2 + row * 3 + Math.floor(lookShift * 6), grounds.length);
        const k = looks[theme];
        cards.push({
          x,
          y,
          turn,
          order,
          draw: () => {
            if (up) {
              const kind = Math.floor(style * 6);
              const frame = contrastingColor(k.ground, [frames[wrapIndex(kind + theme, frames.length)], frames[0], frames[2], pale], 1.25);
              faceUp(ctx, k, frame, symbol, kind, rays);
            } else {
              faceDown(ctx, lookOn(deep(red)));
            }
          },
        });
      }
    }
    cards.sort((a, b) => a.order - b.order);
    for (const card of cards) {
      ctx.save();
      ctx.translate(card.x, card.y);
      ctx.save();
      // The shadow falls the same way for every card
      ctx.rotate(-tilt);
      ctx.translate(0.008, 0.013);
      ctx.rotate(tilt + card.turn);
      ctx.scale(half, half);
      ctx.beginPath();
      traceRoundRect(ctx, -1.01, -HALF_H - 0.01, 2.02, HALF_H * 2 + 0.02, 0.14);
      ctx.globalAlpha = 0.36;
      ctx.fillStyle = ink;
      ctx.fill();
      ctx.restore();
      ctx.rotate(card.turn);
      ctx.scale(half, half);
      ctx.beginPath();
      traceRoundRect(ctx, -1, -HALF_H, 2, HALF_H * 2, 0.13);
      ctx.fillStyle = stock;
      ctx.fill();
      ctx.lineWidth = looks[0].lw;
      ctx.strokeStyle = lerpColor(ink, stock, 0.25);
      ctx.stroke();
      card.draw();
      ctx.restore();
    }
    ctx.restore();
  },
};
