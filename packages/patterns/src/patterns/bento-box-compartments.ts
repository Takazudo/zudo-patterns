import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'variety', label: 'Variety of Dishes', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'garnish', label: 'Garnish', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two lunch boxes, as a share of the canvas's short side. */
const PITCH_X = 0.88;
const PITCH_Y = 0.68;
type Ctx = CanvasRenderingContext2D;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

interface Kitchen {
  rice: Tone;
  egg: Tone;
  leaf: Tone;
  prawn: Tone;
  red: Tone;
  white: Tone;
  brown: Tone;
  purple: Tone;
  /** Seaweed, sesame, eyes. */
  dark: string;
}

/** One compartment. The origin is its centre and sizes are shares of the short side. */
interface Cell extends Kitchen {
  ctx: Ctx;
  w: number;
  h: number;
  /** The shorter of the two. */
  s: number;
  rand: Rand;
  garnish: number;
  /** Size of `s` in pixels. */
  px: number;
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function hueGap(a: string, b: string): number {
  const turn = Math.abs(rgbToHsl(...hexToRgb(a)).h - rgbToHsl(...hexToRgb(b)).h);
  return Math.min(turn, 360 - turn);
}

function paint(ctx: Ctx, color: string, draw: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

const disc = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

/** Draw at a place, with 1 as the size of the thing there. */
function at(ctx: Ctx, x: number, y: number, size: number, turn: number, draw: () => void) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  draw();
  ctx.restore();
}

/** Fill a compartment with rows of equal things, about `size` wide. */
function rows(cell: Cell, size: number, draw: (x: number, y: number, size: number, i: number) => void, aspect = 1) {
  const cols = Math.max(1, Math.round(cell.w / (size * aspect)));
  const lines = Math.max(1, Math.round(cell.h / size));
  const fit = Math.min(cell.w / cols / aspect, cell.h / lines);
  for (let row = 0; row < lines; row++) {
    for (let col = 0; col < cols; col++) {
      draw(((col + 0.5) / cols - 0.5) * cell.w, ((row + 0.5) / lines - 0.5) * cell.h, fit, row * cols + col);
    }
  }
}

// ── Dishes ──────────────────────────────────────────────────────────────────

type Dish = (cell: Cell) => void;

const rice: Dish = ({ ctx, w, h, s, rice: tone, red, leaf, dark, rand, garnish, px }) => {
  paint(ctx, tone.mid, () => ctx.rect(-w / 2, -h / 2, w, h));
  const [topping, sesame] = [rand(), rand()];
  const grains = forkRand(rand);
  if (px > 26) {
    stroke(ctx, tone.deep, 0.0045, () => {
      const count = Math.min(140, Math.round((w * h) / 0.00042));
      for (let i = 0; i < count; i++) {
        const [x, y, turn] = [(grains() - 0.5) * w, (grains() - 0.5) * h, grains() * TAU];
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(turn) * 0.008, y + Math.sin(turn) * 0.008);
      }
    });
  }
  if (topping < 0.6) {
    const seeds = forkRand(rand);
    ctx.fillStyle = dark;
    const count = Math.round(((w * h) / 0.0011) * garnish);
    for (let i = 0; i < count; i++) {
      const [turn, reach, lean] = [seeds() * TAU, Math.sqrt(seeds()), seeds() * TAU];
      const [x, y] = sesame < 0.6 ? [Math.cos(turn) * reach * w * 0.42, Math.sin(turn) * reach * h * 0.42] : [(seeds() - 0.5) * w * 0.9, (seeds() - 0.5) * h * 0.9];
      ctx.beginPath();
      ctx.ellipse(x, y, 0.0052, 0.0032, lean, 0, TAU);
      ctx.fill();
    }
    at(ctx, 0, 0, s * 0.17, 0, () => {
      paint(ctx, red.deep, () => disc(ctx, 0.06, 0.08, 1));
      paint(ctx, red.mid, () => disc(ctx, 0, 0, 0.96));
      stroke(ctx, red.deep, 0.1, () => {
        ctx.moveTo(0.1, -0.5);
        ctx.quadraticCurveTo(0.42, -0.1, 0.16, 0.36);
        ctx.moveTo(-0.3, 0.5);
        ctx.quadraticCurveTo(-0.1, 0.62, 0.2, 0.6);
      });
      stroke(ctx, red.light, 0.17, () => ctx.arc(0, 0, 0.6, Math.PI * 1.05, Math.PI * 1.4));
    });
  } else {
    // A checkerboard or bars of seaweed.
    const bar = 0.052;
    const n = Math.max(2, Math.floor((w * 0.86) / (bar * 1.9)));
    paint(ctx, dark, () => {
      for (let i = 0; i < n; i++) {
        const x = (i - (n - 1) / 2) * bar * 1.9 - bar / 2;
        for (let k = 0; k * bar * 1.9 < h * 0.8; k++) {
          ctx.rect(x + (k % 2) * bar * 0.95 - bar * 0.24, -h * 0.4 + k * bar * 1.9 * 0.98, bar * 0.95, bar * 0.95);
        }
      }
    });
    if (garnish > 0.45) at(ctx, w * 0.3, -h * 0.28, s * 0.13, 0.4, () => sprig(ctx, leaf));
  }
};

function sprig(ctx: Ctx, tone: Tone) {
  paint(ctx, tone.deep, () => {
    for (const [x, y, r] of [[-0.5, 0, 0.5], [0.5, 0, 0.5], [0, -0.55, 0.55]]) disc(ctx, x, y, r);
  });
  paint(ctx, tone.mid, () => {
    for (const [x, y, r] of [[-0.6, -0.08, 0.36], [0.42, -0.1, 0.36], [-0.08, -0.66, 0.4]]) disc(ctx, x, y, r);
  });
}

const rolledEgg: Dish = (cell) => {
  const { ctx, egg, px, rand } = cell;
  const lean = (rand() - 0.5) * 0.12;
  rows(cell, cell.s > 0.17 ? cell.s * 0.52 : cell.s * 0.96, (x, y, size) =>
    at(ctx, x, y, size * 0.47, lean, () => {
      paint(ctx, egg.deep, () => ctx.roundRect(-0.94, -0.86, 1.94, 1.9, 0.5));
      paint(ctx, egg.mid, () => ctx.roundRect(-0.98, -0.98, 1.9, 1.86, 0.5));
      if (px < 18) return;
      stroke(ctx, egg.deep, 0.1, () => {
        ctx.moveTo(0.62, 0.5);
        ctx.bezierCurveTo(0.2, 0.78, -0.72, 0.8, -0.74, 0.1);
        ctx.bezierCurveTo(-0.76, -0.76, 0.6, -0.86, 0.62, -0.06);
        ctx.bezierCurveTo(0.62, 0.5, -0.36, 0.5, -0.36, 0.02);
        ctx.bezierCurveTo(-0.36, -0.36, 0.22, -0.4, 0.22, 0);
      });
      stroke(ctx, egg.light, 0.13, () => {
        ctx.moveTo(-0.78, -0.4);
        ctx.quadraticCurveTo(-0.72, -0.78, -0.34, -0.82);
      });
    }),
  );
};

const broccoli: Dish = (cell) => {
  const { ctx, leaf, rand, px } = cell;
  const lay = forkRand(rand);
  paint(ctx, leaf.deep, () => ctx.rect(-cell.w / 2, -cell.h / 2, cell.w, cell.h));
  rows(cell, cell.s > 0.2 ? cell.s * 0.6 : cell.s * 0.95, (x, y, size) =>
    at(ctx, x, y, size * 0.56, (lay() - 0.5) * 1.1, () => {
      stroke(ctx, leaf.light, 0.34, () => {
        ctx.moveTo(0, 0.9);
        ctx.lineTo(0, 0.2);
        ctx.moveTo(0, 0.5);
        ctx.lineTo(-0.4, 0.05);
        ctx.moveTo(0, 0.5);
        ctx.lineTo(0.4, 0.05);
      });
      const bumps = [[-0.62, 0.02, 0.36], [0.62, 0, 0.37], [-0.44, -0.44, 0.38], [0.42, -0.46, 0.4], [0, -0.66, 0.38], [0, -0.14, 0.46]];
      paint(ctx, lerpColor(leaf.mid, leaf.deep, 0.75), () => bumps.forEach(([bx, by, r]) => disc(ctx, bx + 0.03, by + 0.06, r * 1.06)));
      paint(ctx, leaf.mid, () => bumps.forEach(([bx, by, r]) => disc(ctx, bx, by, r * 0.94)));
      if (px < 24) return;
      paint(ctx, leaf.light, () => {
        for (let i = 0; i < 16; i++) {
          const turn = i * 2.4;
          const reach = 0.2 * Math.sqrt(i + 0.4);
          disc(ctx, Math.cos(turn) * reach * 1.05, -0.28 + Math.sin(turn) * reach * 0.8, i % 3 === 0 ? 0.075 : 0.05);
        }
      });
    }),
  );
};

/** A boiled prawn, curled around the origin. */
function prawnShape(ctx: Ctx, tone: Tone, detail: boolean) {
  const r = 0.62;
  const from = Math.PI * 0.86;
  const to = Math.PI * 2.16;
  const wide = (t: number) => 0.3 * (1 - t * 0.55);
  const edge = (t: number, side: number): [number, number] => {
    const turn = from + (to - from) * t;
    return [Math.cos(turn) * (r + side * wide(t)), Math.sin(turn) * (r + side * wide(t)) + 0.2];
  };
  const [tx, ty] = edge(1, 0);
  paint(ctx, tone.deep, () => {
    for (const lean of [-0.42, 0.42]) {
      ctx.moveTo(tx, ty - 0.08);
      ctx.quadraticCurveTo(tx + lean * 1.05 - 0.05, ty + 0.12, tx + lean * 1.05, ty + 0.5);
      ctx.quadraticCurveTo(tx + lean * 0.2, ty + 0.46, tx, ty + 0.06);
    }
  });
  const body = () => {
    for (let i = 0; i <= 20; i++) ctx.lineTo(...edge(i / 20, 1));
    for (let i = 20; i >= 0; i--) ctx.lineTo(...edge(i / 20, -1));
    const [hx, hy] = edge(0, 0);
    ctx.quadraticCurveTo(hx + 0.02, hy + 0.34, ...edge(0, 1));
    ctx.closePath();
  };
  paint(ctx, tone.light, body);
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  // One curved plate per segment.
  for (let i = 0; i < 6; i++) {
    const t = 0.06 + i * 0.165;
    stroke(ctx, tone.mid, 0.17, () => {
      ctx.moveTo(...edge(t, 1.1));
      ctx.quadraticCurveTo(...edge(t + 0.06, 0.2), ...edge(t + 0.015, -0.7));
    });
  }
  ctx.restore();
  if (detail) stroke(ctx, tone.deep, 0.05, () => {
    for (let i = 0; i <= 14; i++) ctx.lineTo(...edge(0.04 + (i / 14) * 0.9, 1));
  });
}

const prawns: Dish = (cell) => {
  const { ctx, prawn, leaf, rand, px, garnish } = cell;
  if (garnish > 0.35) lettuce(cell);
  const lean = (rand() - 0.5) * 0.4;
  rows(cell, cell.s * 0.92, (x, y, size, i) => at(ctx, x, y, size * 0.52, lean + (i % 2) * 0.14, () => prawnShape(ctx, prawn, px > 24)));
  if (garnish > 0.6) at(ctx, cell.w * 0.4, cell.h * 0.38, cell.s * 0.12, 0, () => sprig(ctx, leaf));
};

/** A leaf of lettuce under the food, with a frilled edge. */
function lettuce({ ctx, w, h, s, leaf, rand }: Cell) {
  const wave = forkRand(rand);
  const [a, b] = [w / 2 - s * 0.04, h / 2 - s * 0.04];
  const steps = Math.max(10, Math.round((w + h) / 0.036));
  const side = Array.from({ length: steps }, (_, i) => {
    const turn = (i / steps) * TAU;
    const [c, d] = [Math.cos(turn), Math.sin(turn)];
    // A squared circle follows the corners of the compartment.
    const k = (Math.abs(c) ** 5 + Math.abs(d) ** 5) ** (-1 / 5);
    const out = 1 + (i % 2 === 0 ? 0.06 : -0.1) + (wave() - 0.5) * 0.05;
    return [c * k * a * out, d * k * b * out];
  });
  const edge = (k: number) =>
    side.forEach(([x, y], i) => {
      const [nx, ny] = side[(i + 1) % steps];
      const [mx, my] = side[(i + 2) % steps];
      if (i === 0) ctx.moveTo(((x + nx) / 2) * k, ((y + ny) / 2) * k);
      ctx.quadraticCurveTo(nx * k, ny * k, ((nx + mx) / 2) * k, ((ny + my) / 2) * k);
    });
  paint(ctx, leaf.mid, () => edge(1));
  paint(ctx, lerpColor(leaf.mid, leaf.deep, 0.55), () => edge(0.8));
}

/** Small sausages cut and fried into octopuses. */
const octopusSausages: Dish = (cell) => {
  const { ctx, red, white, dark, rand, px, garnish } = cell;
  if (garnish > 0.35) lettuce(cell);
  const sway = (rand() - 0.5) * 0.3;
  rows(cell, cell.s > 0.22 ? cell.s * 0.56 : cell.s * 0.92, (x, y, size, i) =>
    at(ctx, x, y - size * 0.03, size * 0.46, sway + (i % 2 ? 0.12 : -0.08), () => {
      const legs = () => {
        for (const leg of [-2, -1, 0, 1, 2]) {
          ctx.moveTo(leg * 0.18, 0.1);
          ctx.quadraticCurveTo(leg * 0.3, 0.62, leg * 0.44, 0.76 - Math.abs(leg) * 0.13);
          ctx.quadraticCurveTo(leg * 0.52, 0.8 - Math.abs(leg) * 0.16, leg * 0.52 + (leg === 0 ? 0.06 : Math.sign(leg) * 0.08), 0.62 - Math.abs(leg) * 0.15);
        }
      };
      stroke(ctx, red.deep, 0.26, legs);
      stroke(ctx, red.mid, 0.18, legs);
      paint(ctx, red.mid, () => {
        ctx.moveTo(-0.56, 0.26);
        ctx.bezierCurveTo(-0.62, -0.5, -0.5, -0.98, 0, -0.98);
        ctx.bezierCurveTo(0.5, -0.98, 0.62, -0.5, 0.56, 0.26);
        ctx.quadraticCurveTo(0, 0.44, -0.56, 0.26);
      });
      stroke(ctx, red.light, 0.13, () => {
        ctx.moveTo(-0.37, -0.42);
        ctx.quadraticCurveTo(-0.34, -0.7, -0.14, -0.79);
      });
      if (px < 16) return;
      for (const eye of [-0.23, 0.23]) {
        paint(ctx, white.light, () => disc(ctx, eye, -0.2, 0.17));
        paint(ctx, dark, () => disc(ctx, eye + 0.02, -0.18, 0.09));
      }
      stroke(ctx, dark, 0.07, () => ctx.arc(0, 0.08, 0.1, 0, Math.PI));
    }),
  );
};

const slices: Dish = (cell) => {
  const { ctx, white, leaf, purple, rand, px } = cell;
  const kind = rand();
  const [rim, flesh] = kind < 0.4 ? [leaf, leaf] : [purple, white];
  const lotus = kind > 0.7;
  const size = cell.s > 0.2 ? cell.s * 0.54 : cell.s * 0.86;
  const cols = Math.max(2, Math.round((cell.w - size * 0.3) / (size * 0.62)));
  const lines = Math.max(1, Math.round(cell.h / (size * 0.98)));
  const fit = Math.min(cell.h / lines, size * 1.15) * 0.52;
  for (let row = 0; row < lines; row++) {
    for (let col = 0; col < cols; col++) {
      const x = (col / Math.max(1, cols - 1) - 0.5) * (cell.w - fit * 1.9);
      const y = ((row + 0.5) / lines - 0.5) * cell.h;
      at(ctx, x, y, fit, col * 0.8 + row, () => {
        paint(ctx, rim.deep, () => disc(ctx, 0, 0, 1.02));
        paint(ctx, rim.mid, () => disc(ctx, 0, 0, 0.93));
        paint(ctx, flesh.light, () => disc(ctx, 0, 0, 0.77));
        if (px < 18) return;
        if (lotus) paint(ctx, rim.deep, () => {
          for (let i = 0; i < 7; i++) {
            const turn = (i / 7) * TAU;
            ctx.moveTo(Math.cos(turn) * 0.48 + 0.15, Math.sin(turn) * 0.48);
            ctx.ellipse(Math.cos(turn) * 0.48, Math.sin(turn) * 0.48, 0.16, 0.12, turn, 0, TAU);
          }
          disc(ctx, 0, 0, 0.1);
        });
        else stroke(ctx, flesh.deep, 0.08, () => {
          for (let i = 0; i < 8; i++) {
            const turn = (i / 8) * TAU;
            ctx.moveTo(Math.cos(turn) * 0.3, Math.sin(turn) * 0.3);
            ctx.lineTo(Math.cos(turn) * 0.46, Math.sin(turn) * 0.46);
          }
        });
      });
    }
  }
};

const strawberries: Dish = (cell) => {
  const { ctx, red, leaf, rand, px } = cell;
  const lay = forkRand(rand);
  rows(cell, cell.s > 0.2 ? cell.s * 0.52 : cell.s * 0.92, (x, y, size) =>
    at(ctx, x, y, size * 0.47, (lay() - 0.5) * 0.9, () => {
      const berry = (k: number) => {
        ctx.moveTo(-0.74 * k, -0.34);
        ctx.bezierCurveTo(-0.84 * k, 0.24, -0.26, 0.98 * k, 0, 0.98 * k);
        ctx.bezierCurveTo(0.26, 0.98 * k, 0.84 * k, 0.24, 0.74 * k, -0.34);
        ctx.bezierCurveTo(0.6 * k, -0.86 * k, -0.6 * k, -0.86 * k, -0.74 * k, -0.34);
      };
      paint(ctx, red.deep, () => berry(1.04));
      paint(ctx, red.mid, () => berry(0.92));
      if (px > 20) stroke(ctx, red.light, 0.1, () => {
        for (const [sx, sy] of [[-0.42, -0.14], [0, -0.06], [0.42, -0.14], [-0.22, 0.26], [0.22, 0.26], [0, 0.56]]) {
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx, sy + 0.07);
        }
      });
      paint(ctx, leaf.mid, () => {
        for (let i = 0; i < 6; i++) {
          const turn = Math.PI * (0.02 + i * 0.192);
          const [c, d] = [Math.cos(turn), Math.sin(turn)];
          ctx.moveTo(0.13 * d, -0.66 - 0.13 * c);
          ctx.quadraticCurveTo(c * 0.4 + 0.1 * d, -0.66 + d * 0.3, c * 0.68, -0.66 + d * 0.42);
          ctx.quadraticCurveTo(c * 0.36 - 0.1 * d, -0.66 + d * 0.2, -0.13 * d, -0.66 + 0.13 * c);
        }
      });
    }),
  );
};

const tomatoes: Dish = (cell) => {
  const { ctx, red, egg, leaf, rand, px } = cell;
  const lay = forkRand(rand);
  rows(cell, cell.s > 0.17 ? cell.s * 0.5 : cell.s * 0.94, (x, y, size, i) =>
    at(ctx, x, y, size * 0.48, lay() * TAU, () => {
      const tone = i % 3 === 1 ? egg : red;
      paint(ctx, tone.deep, () => disc(ctx, 0, 0, 0.98));
      paint(ctx, tone.mid, () => disc(ctx, -0.05, -0.05, 0.86));
      if (px < 14) return;
      stroke(ctx, tone.light, 0.15, () => ctx.arc(-0.05, -0.05, 0.62, Math.PI * 1.02, Math.PI * 1.32));
      stroke(ctx, leaf.mid, 0.15, () => {
        for (let k = 0; k < 5; k++) {
          ctx.moveTo(0.1, 0.1);
          ctx.lineTo(0.1 + Math.cos((k / 5) * TAU) * 0.36, 0.1 + Math.sin((k / 5) * TAU) * 0.36);
        }
      });
    }),
  );
};

const boiledEggs: Dish = (cell) => {
  const { ctx, white, egg, leaf, dark, rand, garnish, px } = cell;
  if (garnish > 0.35) lettuce(cell);
  const lean = (rand() - 0.5) * 0.7;
  rows(cell, cell.s > 0.24 ? cell.s * 0.6 : cell.s * 0.9, (x, y, size, i) =>
    at(ctx, x, y, size * 0.46, lean + i * 0.5, () => {
      const shape = (k: number) => {
        ctx.moveTo(-0.98 * k, 0.04);
        ctx.bezierCurveTo(-0.98 * k, -0.66 * k, -0.3 * k, -0.8 * k, 0.2 * k, -0.68 * k);
        ctx.bezierCurveTo(1.16 * k, -0.44 * k, 1.16 * k, 0.5 * k, 0.2 * k, 0.74 * k);
        ctx.bezierCurveTo(-0.3 * k, 0.84 * k, -0.98 * k, 0.72 * k, -0.98 * k, 0.04);
      };
      paint(ctx, white.deep, () => shape(1.06));
      paint(ctx, white.light, () => shape(0.96));
      paint(ctx, egg.deep, () => disc(ctx, -0.1, 0.04, 0.44));
      paint(ctx, egg.mid, () => disc(ctx, -0.12, 0.01, 0.4));
      if (px > 24) paint(ctx, dark, () => {
        for (const [sx, sy] of [[-0.3, -0.1], [0.02, 0.14], [-0.12, -0.2]]) disc(ctx, sx, sy, 0.04);
      });
    }),
  );
  if (garnish > 0.7) at(ctx, -cell.w * 0.38, cell.h * 0.36, cell.s * 0.11, 0, () => sprig(ctx, leaf));
};

/** Glazed meatballs on picks. */
const skewers: Dish = (cell) => {
  const { ctx, brown, red, leaf, rand, px } = cell;
  const tall = cell.h > cell.w;
  const [long, short] = tall ? [cell.h, cell.w] : [cell.w, cell.h];
  const lines = Math.max(1, Math.round(short / 0.092));
  const pitch = short / lines;
  const count = Math.max(2, Math.floor((long * 0.86) / (pitch * 0.92)));
  const shift = (rand() - 0.5) * 0.06 * long;
  ctx.save();
  if (tall) ctx.rotate(Math.PI / 2);
  for (let line = 0; line < lines; line++) {
    const y = ((line + 0.5) / lines - 0.5) * short;
    const start = -((count - 1) / 2) * pitch * 0.92 + shift * (line % 2 ? 1 : -1) * 0.4;
    stroke(ctx, brown.light, 0.009, () => {
      ctx.moveTo(-long * 0.47, y);
      ctx.lineTo(long * 0.47, y);
    });
    for (let i = 0; i < count; i++) {
      const tone = i % 3 === 1 ? (line % 2 ? red : leaf) : brown;
      at(ctx, start + i * pitch * 0.92, y, pitch * 0.45, 0, () => {
        paint(ctx, tone.deep, () => disc(ctx, 0.03, 0.05, 1));
        paint(ctx, tone.mid, () => disc(ctx, -0.02, -0.03, 0.92));
        if (px < 16) return;
        stroke(ctx, tone.light, 0.16, () => ctx.arc(0, 0, 0.6, Math.PI * 1.06, Math.PI * 1.4));
      });
    }
  }
  ctx.restore();
};

/** A grilled fillet with its white lines. */
const salmon: Dish = (cell) => {
  const { ctx, w, h, prawn, leaf, egg, px, garnish } = cell;
  if (garnish > 0.35) lettuce(cell);
  const [a, b] = [w * 0.43, h * 0.38];
  const shape = (dy: number) => {
    ctx.moveTo(-a, b * 0.5 + dy);
    ctx.bezierCurveTo(-a, -b * 0.9 + dy, -a * 0.4, -b * 1.05 + dy, a * 0.2, -b + dy);
    ctx.bezierCurveTo(a * 0.9, -b * 0.94 + dy, a * 1.04, -b * 0.4 + dy, a, b * 0.3 + dy);
    ctx.bezierCurveTo(a * 0.96, b * 0.94 + dy, a * 0.3, b * 0.96 + dy, -a * 0.2, b + dy);
    ctx.bezierCurveTo(-a * 0.7, b * 1.05 + dy, -a, b * 0.98 + dy, -a, b * 0.5 + dy);
  };
  paint(ctx, prawn.deep, () => shape(cell.s * 0.05));
  paint(ctx, prawn.mid, () => shape(0));
  ctx.save();
  ctx.beginPath();
  shape(0);
  ctx.clip();
  const count = Math.max(3, Math.round(w / 0.045));
  stroke(ctx, prawn.light, 0.0085, () => {
    for (let i = 0; i <= count; i++) {
      const x = -a + (i / count) * a * 2;
      ctx.moveTo(x - 0.02, -b * 1.1);
      ctx.quadraticCurveTo(x + 0.035, 0, x - 0.02, b * 1.1);
    }
  });
  ctx.restore();
  if (garnish > 0.5 && px > 14) lemon(ctx, egg, w * 0.27, h * 0.22, cell.s * 0.2);
  if (garnish > 0.8) at(ctx, -w * 0.32, h * 0.28, cell.s * 0.11, 0, () => sprig(ctx, leaf));
};

function lemon(ctx: Ctx, egg: Tone, x: number, y: number, r: number) {
  at(ctx, x, y, r, -0.5, () => {
    paint(ctx, egg.deep, () => disc(ctx, 0.04, 0.06, 1));
    paint(ctx, egg.mid, () => disc(ctx, 0, 0, 0.98));
    paint(ctx, egg.light, () => disc(ctx, 0, 0, 0.82));
    paint(ctx, egg.mid, () => {
      for (let i = 0; i < 8; i++) {
        const turn = (i / 8) * TAU;
        ctx.moveTo(Math.cos(turn) * 0.12, Math.sin(turn) * 0.12);
        ctx.arc(0, 0, 0.72, turn - 0.3, turn + 0.3);
      }
    });
  });
}

const edamame: Dish = (cell) => {
  const { ctx, leaf, w, h, rand, px } = cell;
  const turn = 0.5 + rand() * 0.5;
  const size = Math.min(0.056, cell.s * 0.3);
  const reach = Math.hypot(w, h) / 2;
  ctx.save();
  ctx.rotate(turn);
  const lines = Math.ceil(reach / (size * 0.82));
  for (let row = -lines; row <= lines; row++) {
    for (let col = -Math.ceil(reach / (size * 3)); col <= reach / (size * 3); col++) {
      at(ctx, (col + (row & 1) * 0.5) * size * 3, row * size * 0.82, size * 0.5, 0, () => {
        const pod = (k: number) => {
          ctx.moveTo(-2.75, 0);
          ctx.bezierCurveTo(-2.1, -1.1 * k, -1.5, -0.9 * k, -0.9, -0.62 * k);
          ctx.bezierCurveTo(-0.5, -1.02 * k, 0.4, -1.02 * k, 0.8, -0.62 * k);
          ctx.bezierCurveTo(1.4, -0.95 * k, 2.1, -0.95 * k, 2.75, 0);
          ctx.bezierCurveTo(2.1, 0.95 * k, 1.4, 0.95 * k, 0.8, 0.62 * k);
          ctx.bezierCurveTo(0.4, 1.02 * k, -0.5, 1.02 * k, -0.9, 0.62 * k);
          ctx.bezierCurveTo(-1.5, 0.9 * k, -2.1, 1.1 * k, -2.75, 0);
        };
        paint(ctx, leaf.deep, () => pod(1.02));
        paint(ctx, leaf.mid, () => pod(0.84));
        if (px < 22) return;
        paint(ctx, leaf.light, () => {
          for (const x of [-1.6, -0.05, 1.55]) {
            ctx.moveTo(x + 0.42, -0.06);
            ctx.ellipse(x, -0.06, 0.42, 0.32, 0, 0, TAU);
          }
        });
      });
    }
  }
  ctx.restore();
};

/** Rice balls with a strip of seaweed. */
const riceBalls: Dish = (cell) => {
  const { ctx, rice: tone, dark, red, rand, px } = cell;
  const lean = (rand() - 0.5) * 0.3;
  const face = rand() < 0.5;
  rows(cell, cell.s > 0.26 ? cell.s * 0.54 : cell.s * 0.94, (x, y, size, i) =>
    at(ctx, x, y, size * 0.48, lean * (i % 2 ? 1 : -1), () => {
      const ball = (dy: number) => {
        ctx.moveTo(-0.26, -0.8 + dy);
        ctx.quadraticCurveTo(0, -1.12 + dy, 0.26, -0.8 + dy);
        ctx.lineTo(0.94, 0.36 + dy);
        ctx.quadraticCurveTo(1.1, 0.82 + dy, 0.62, 0.86 + dy);
        ctx.lineTo(-0.62, 0.86 + dy);
        ctx.quadraticCurveTo(-1.1, 0.82 + dy, -0.94, 0.36 + dy);
        ctx.closePath();
      };
      paint(ctx, tone.deep, () => ball(0.09));
      paint(ctx, tone.mid, () => ball(0));
      paint(ctx, dark, () => ctx.roundRect(-0.4, 0.2, 0.8, 0.72, 0.06));
      if (px < 20) return;
      if (face) {
        paint(ctx, dark, () => [-0.24, 0.24].forEach((ex) => disc(ctx, ex, -0.2, 0.075)));
        paint(ctx, red.mid, () => [-0.46, 0.46].forEach((ex) => disc(ctx, ex, -0.02, 0.1)));
        stroke(ctx, dark, 0.06, () => ctx.arc(0, -0.12, 0.09, 0.15, Math.PI - 0.15));
      } else stroke(ctx, tone.deep, 0.06, () => {
        for (const [gx, gy] of [[-0.1, -0.62], [0.18, -0.4], [-0.32, -0.24], [0.02, -0.12], [0.42, 0.02], [-0.6, 0.3], [0.64, 0.42]]) {
          ctx.moveTo(gx, gy);
          ctx.lineTo(gx + 0.1, gy + 0.05);
        }
      });
    }),
  );
};

/** Green beans with carrots cut into flowers. */
const beansAndCarrots: Dish = (cell) => {
  const { ctx, w, h, leaf, prawn, egg, rand, px } = cell;
  const lay = forkRand(rand);
  const pitch = 0.024;
  const count = Math.ceil((w + h) / pitch);
  for (let i = -1; i <= count; i++) {
    const x = -w / 2 - h / 2 + i * pitch;
    const tone = i % 3 === 1 ? leaf.light : leaf.mid;
    stroke(ctx, leaf.deep, pitch, () => {
      ctx.moveTo(x, h / 2 + 0.02);
      ctx.quadraticCurveTo(x + h * 0.55, 0, x + h, -h / 2 - 0.02);
    });
    stroke(ctx, tone, pitch * 0.7, () => {
      ctx.moveTo(x, h / 2 + 0.02);
      ctx.quadraticCurveTo(x + h * 0.55, 0, x + h, -h / 2 - 0.02);
    });
  }
  const size = Math.min(0.1, cell.s * 0.6);
  rows({ ...cell, w: w * 0.92, h: h * 0.92 }, size * 1.3, (x, y, _fit, i) => {
    const [dx, dy, turn] = [lay(), lay(), lay()];
    if (i % 2 === 1) return;
    at(ctx, x + (dx - 0.5) * 0.02, y + (dy - 0.5) * 0.02, size * 0.5, turn * TAU, () => {
      const flower = (k: number) => {
        for (let p = 0; p < 5; p++) disc(ctx, Math.cos((p / 5) * TAU) * 0.55, Math.sin((p / 5) * TAU) * 0.55, 0.42 * k);
        disc(ctx, 0, 0, 0.5);
      };
      paint(ctx, prawn.deep, () => flower(1.12));
      paint(ctx, prawn.mid, () => flower(0.94));
      if (px > 18) {
        stroke(ctx, prawn.deep, 0.07, () => {
          for (let p = 0; p < 5; p++) {
            const a = ((p + 0.5) / 5) * TAU;
            ctx.moveTo(Math.cos(a) * 0.2, Math.sin(a) * 0.2);
            ctx.lineTo(Math.cos(a) * 0.58, Math.sin(a) * 0.58);
          }
        });
        paint(ctx, egg.light, () => disc(ctx, 0, 0, 0.16));
      }
    });
  });
};

const RICE: readonly Dish[] = [rice, riceBalls, rice];
const DISHES: readonly Dish[] = [
  rolledEgg,
  broccoli,
  octopusSausages,
  prawns,
  strawberries,
  boiledEggs,
  salmon,
  tomatoes,
  slices,
  edamame,
  beansAndCarrots,
  skewers,
];

// ── Boxes, cloths and chopsticks ────────────────────────────────────────────

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Cut a box into uneven compartments, always across the longest side of the largest one. */
function compartments(whole: Rect, count: number, rand: Rand): Rect[] {
  const cells = [whole];
  while (cells.length < count) {
    cells.sort((a, b) => b.w * b.h - a.w * a.h);
    const { x, y, w, h } = cells.shift()!;
    const roll = rand();
    const share = roll < 0.5 ? 0.38 + roll * 0.16 : 0.54 + (roll - 0.5) * 0.16;
    if (w > h * 1.05) cells.push({ x, y, w: w * share, h }, { x: x + w * share, y, w: w * (1 - share), h });
    else cells.push({ x, y, w, h: h * share }, { x, y: y + h * share, w, h: h * (1 - share) });
  }
  return cells.sort((a, b) => b.w * b.h - a.w * a.h);
}

interface BoxLook {
  shell: Tone;
  floor: string;
  shadow: string;
}

function drawBox(ctx: Ctx, kitchen: Kitchen, box: Rect, round: number, look: BoxLook, count: number, dishes: readonly Dish[], rand: Rand, garnish: number, unit: number) {
  const { x, y, w, h } = box;
  const wall = 0.017;
  const outline = (grow: number, dy = 0) => ctx.roundRect(x - grow, y - grow + dy, w + grow * 2, h + grow * 2, Math.min(round + grow, Math.min(w, h) / 2 + grow));
  paint(ctx, look.shadow, () => outline(0.004, 0.022));
  paint(ctx, look.shell.deep, () => outline(0, 0.01));
  paint(ctx, look.shell.mid, () => outline(0));
  stroke(ctx, look.shell.light, 0.005, () => outline(-0.005));
  const inner = { x: x + wall, y: y + wall, w: w - wall * 2, h: h - wall * 2 };
  const inside = () => ctx.roundRect(inner.x, inner.y, inner.w, inner.h, Math.max(0.01, Math.min(round, h / 2) - wall));
  paint(ctx, look.floor, inside);
  ctx.save();
  ctx.beginPath();
  inside();
  ctx.clip();
  const gap = 0.007;
  const cells = compartments(inner, count, rand);
  const first = Math.floor(rand() * dishes.length);
  const starch = rand();
  cells.forEach((cell, i) => {
    const own = forkRand(rand);
    const area = { w: cell.w - gap * 2, h: cell.h - gap * 2 };
    const s = Math.min(area.w, area.h);
    ctx.save();
    ctx.translate(cell.x + cell.w / 2, cell.y + cell.h / 2);
    ctx.beginPath();
    ctx.roundRect(-area.w / 2, -area.h / 2, area.w, area.h, 0.014);
    ctx.clip();
    const dish = i === 0 ? pick(RICE, starch) : dishes[(first + i) % dishes.length];
    dish({ ...kitchen, ctx, ...area, s, rand: own, garnish, px: s * unit });
    ctx.restore();
  });
  // Dividers lie on top of the food, with a thin shadow below them.
  for (const [color, dx, wide] of [[look.floor, 0.004, gap * 1.6], [look.shell.mid, 0, gap * 1.5]] as const) {
    stroke(ctx, color, wide, () => {
      for (const cell of cells) {
        if (cell.x > inner.x + 0.001) {
          ctx.moveTo(cell.x + dx, cell.y + dx);
          ctx.lineTo(cell.x + dx, cell.y + cell.h + dx);
        }
        if (cell.y > inner.y + 0.001) {
          ctx.moveTo(cell.x + dx, cell.y + dx);
          ctx.lineTo(cell.x + cell.w + dx, cell.y + dx);
        }
      }
    });
  }
  ctx.restore();
}

/** A wrapping cloth, opened under its box like a diamond. */
function drawCloth(ctx: Ctx, tone: Tone, mark: string, a: number, b: number, rand: Rand, unit: number) {
  const [kind, bulge] = [rand(), 0.02];
  const outline = (k: number) => {
    const [x, y] = [a * k, b * k];
    ctx.moveTo(-x, 0);
    ctx.quadraticCurveTo(-x * 0.5 + bulge, -y * 0.5 + bulge, 0, -y);
    ctx.quadraticCurveTo(x * 0.5 - bulge, -y * 0.5 + bulge, x, 0);
    ctx.quadraticCurveTo(x * 0.5 - bulge, y * 0.5 - bulge, 0, y);
    ctx.quadraticCurveTo(-x * 0.5 + bulge, y * 0.5 - bulge, -x, 0);
  };
  paint(ctx, tone.mid, () => outline(1));
  ctx.save();
  ctx.beginPath();
  outline(0.94);
  ctx.clip();
  const step = Math.max(0.062, 6 / unit);
  const [cols, lines] = [Math.ceil(a / step), Math.ceil(b / step)];
  const inside = (x: number, y: number) => Math.abs(x) / a + Math.abs(y) / b < 1.12;
  ctx.fillStyle = mark;
  ctx.strokeStyle = mark;
  ctx.lineWidth = Math.max(0.008, 0.8 / unit);
  if (kind < 0.4) {
    ctx.beginPath();
    for (let row = -lines * 2; row <= lines * 2; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [x, y] = [(col + (row & 1) * 0.5) * step, row * step * 0.8];
        if (inside(x, y)) disc(ctx, x, y, step * 0.21);
      }
    }
    ctx.fill();
  } else if (kind < 0.7) {
    for (let i = -cols - lines; i <= cols + lines; i++) {
      for (const lean of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(i * step * 1.4 - lean * b, -b);
        ctx.lineTo(i * step * 1.4 + lean * b, b);
        ctx.stroke();
      }
    }
  } else {
    // Overlapping waves.
    for (let row = -lines * 2; row <= lines * 2; row++) {
      ctx.beginPath();
      for (let col = -cols; col <= cols; col++) {
        const [x, y] = [(col + (row & 1) * 0.5) * step, row * step * 0.5];
        if (!inside(x, y)) continue;
        for (const r of [0.5, 0.32]) {
          ctx.moveTo(x + step * r, y);
          ctx.arc(x, y, step * r, 0, Math.PI, true);
        }
      }
      ctx.stroke();
    }
  }
  ctx.restore();
  stroke(ctx, tone.light, Math.max(0.006, 0.8 / unit), () => outline(0.955));
}

function drawChopsticks(ctx: Ctx, tone: Tone, band: Tone, length: number, rand: Rand) {
  const lean = (rand() - 0.5) * 0.05;
  const rest = rand();
  if (rest < 0.7) {
    paint(ctx, band.deep, () => ctx.roundRect(-length * 0.36 - 0.02, -0.034, 0.042, 0.076, 0.014));
    paint(ctx, band.mid, () => ctx.roundRect(-length * 0.36 - 0.02, -0.037, 0.038, 0.07, 0.014));
  }
  for (const side of [-1, 1]) {
    at(ctx, 0, side * 0.0135, 1, side * 0.022 + lean, () => {
      const stick = (from: number, to: number, dy = 0) => {
        const wide = (x: number) => 0.0048 + 0.0052 * (x / length + 0.5);
        ctx.moveTo(from, -wide(from) + dy);
        ctx.lineTo(to, -wide(to) + dy);
        ctx.lineTo(to, wide(to) + dy);
        ctx.lineTo(from, wide(from) + dy);
        ctx.closePath();
      };
      paint(ctx, tone.deep, () => stick(-length / 2, length / 2, 0.003));
      paint(ctx, tone.mid, () => stick(-length / 2, length / 2));
      paint(ctx, band.mid, () => {
        stick(length * 0.26, length * 0.3);
        stick(length * 0.33, length / 2);
      });
    });
  }
}

/** A tiny sauce bottle in the shape of a fish. */
function drawSauceFish(ctx: Ctx, body: Tone, cap: Tone) {
  paint(ctx, body.deep, () => {
    ctx.moveTo(-0.95, 0.03);
    ctx.bezierCurveTo(-0.6, -0.6, 0.3, -0.6, 0.62, -0.08);
    ctx.lineTo(1, -0.42);
    ctx.quadraticCurveTo(0.88, 0.02, 1, 0.46);
    ctx.lineTo(0.62, 0.14);
    ctx.bezierCurveTo(0.3, 0.66, -0.6, 0.66, -0.95, 0.03);
  });
  paint(ctx, body.mid, () => {
    ctx.moveTo(-0.78, 0);
    ctx.bezierCurveTo(-0.5, -0.44, 0.24, -0.44, 0.5, 0);
    ctx.bezierCurveTo(0.24, 0.44, -0.5, 0.44, -0.78, 0);
  });
  stroke(ctx, body.light, 0.08, () => {
    for (const x of [-0.12, 0.14]) {
      ctx.moveTo(x, -0.2);
      ctx.quadraticCurveTo(x + 0.14, 0, x, 0.2);
    }
  });
  paint(ctx, body.light, () => disc(ctx, -0.46, -0.08, 0.08));
  paint(ctx, cap.mid, () => ctx.roundRect(-1.18, -0.19, 0.3, 0.42, 0.06));
}

function drawSauceDish(ctx: Ctx, dish: Tone, sauce: string, leaf: Tone) {
  paint(ctx, dish.deep, () => disc(ctx, 0.05, 0.09, 1));
  paint(ctx, dish.mid, () => disc(ctx, 0, 0, 0.98));
  paint(ctx, dish.light, () => disc(ctx, 0, 0, 0.8));
  paint(ctx, sauce, () => disc(ctx, 0, 0, 0.68));
  at(ctx, 0.2, 0.16, 0.26, 0.4, () => sprig(ctx, leaf));
}

// scheme-mode: semantic — boxes and cloths from fgColors, food from the closest hues, dark box floors
export const bentoBoxCompartments: PatternGenerator = {
  name: 'bento-box-compartments',
  displayName: 'Bento Box Compartments',
  description:
    'Japanese lunch boxes seen from above, neatly divided: rice with sesame and pickled plum, rolled egg, broccoli, prawns, octopus sausages, salmon, pickles and fruit, with patterned wrapping cloths and chopsticks.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const variety = getParam(options, paramDefs, 'variety');
    const garnish = getParam(options, paramDefs, 'garnish');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = withoutColor(visible.length > 0 ? visible : fgColors, bg);
    const lightBg = contrastRatio(bg, '#000000') > contrastRatio(bg, '#ffffff');
    const tone = (color: string): Tone => ({ mid: color, light: lerpColor(color, pale, 0.5), deep: lerpColor(color, ink, 0.42) });
    const bright = [...pool.filter((color) => contrastRatio(color, ink) >= 2.8), pool[0]];
    /** Food has to stand out from the dark floor of a box. */
    const food = (hue: number, lift = 0): Tone => {
      const closest = nearestHue(pool, hue);
      const brighter = nearestHue(bright, hue);
      let color = lerpColor(hueGap(closest, brighter) < 35 ? brighter : closest, pale, lift);
      for (let i = 0; i < 5 && contrastRatio(color, ink) < 2.8; i++) color = lerpColor(color, pale, 0.16);
      return tone(color);
    };
    const riceTone: Tone = { mid: pale, light: pale, deep: lerpColor(pale, ink, 0.2) };
    const kitchen: Kitchen = {
      rice: riceTone,
      white: riceTone,
      egg: food(46, 0.08),
      // With few colours, greens go darker so that food on lettuce stands out.
      leaf: pool.length < 3 ? tone(lerpColor(food(130).mid, ink, 0.34)) : food(130),
      prawn: food(16, 0.2),
      red: food(4),
      brown: tone(lerpColor(food(24).mid, ink, 0.24)),
      purple: food(310),
      dark: ink,
    };

    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const [turnRoll, shiftX, shiftY] = [place(0)(), place(1)(), place(2)()];
    const angle = (turnRoll - 0.5) * 0.36;
    const shows = pictureTest({ width, height }, { unit, angle });
    const reach = Math.hypot(width, height) / 2 / unit;
    const [cols, lines] = [Math.ceil(reach / PITCH_X) + 1, Math.ceil(reach / PITCH_Y) + 1];
    const menu = place(3);
    const order = DISHES.map((dish) => ({ dish, key: menu() })).sort((a, b) => a.key - b.key);
    const dishes = order.slice(0, Math.max(3, Math.round(DISHES.length * variety))).map(({ dish }) => dish);
    const shadow = lightBg ? lerpColor(bg, ink, 0.16) : lerpColor(bg, ink, 0.6);

    const spots: { col: number; line: number; x: number; y: number }[] = [];
    for (let line = -lines; line <= lines; line++) {
      for (let col = -cols; col <= cols; col++) {
        const x = (col + (line & 1) * 0.5 + shiftX - 0.5) * PITCH_X;
        const y = (line + shiftY - 0.5) * PITCH_Y;
        if (shows(x, y, 0.72)) spots.push({ col, line, x, y });
      }
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(angle);
    for (const { col, line, x, y } of spots) {
      const random = place(4, col, line);
      const [color, there] = [random(), random()];
      const base = pick(pool, color);
      const cloth = tone(lerpColor(base, bg, 0.3));
      ctx.save();
      ctx.translate(x, y);
      if ((col + line) & 1 || there < 0.25) {
        ctx.rotate((random() - 0.5) * 0.12);
        drawCloth(ctx, cloth, contrastingColor(cloth.mid, [lerpColor(cloth.mid, bg, 0.5), lerpColor(cloth.mid, pale, 0.5), ink], 1.35), 0.55, 0.42, random, unit);
      }
      ctx.restore();
    }
    for (const { col, line, x, y } of spots) {
      const random = place(5, col, line);
      const [stickRoll, smallRoll, dx, dy, a, b, c] = Array.from({ length: 7 }, random);
      const [one, two] = [pick(pool, a), pick(withoutColor(pool, pick(pool, a)), b)];
      ctx.save();
      ctx.translate(x + (dx - 0.5) * 0.06, y + PITCH_Y / 2 + (dy - 0.5) * 0.016);
      if (stickRoll < 0.78) drawChopsticks(ctx, tone(one), tone(two), 0.5, random);
      ctx.restore();
      at(ctx, x + PITCH_X / 2, y + (dy - 0.5) * 0.2, 0.052, (c - 0.5) * 1.6, () => {
        if (smallRoll < 0.4) drawSauceDish(ctx, tone(one), contrastingColor(lerpColor(one, pale, 0.5), [ink, pale], 1.5), kitchen.leaf);
        else if (smallRoll < 0.85) drawSauceFish(ctx, tone(two), tone(one));
      });
    }
    for (const { col, line, x, y } of spots) {
      const random = place(6, col, line);
      const [kind, turn, colorRoll, sizeRoll, countRoll] = Array.from({ length: 5 }, random);
      const base = pick(pool, colorRoll);
      const shell = tone(contrastRatio(base, ink) < 1.35 ? lerpColor(base, pale, 0.2) : base);
      const look: BoxLook = { shell, floor: lerpColor(ink, base, 0.2), shadow };
      const count = Math.round(2.4 + variety * 3.2 + countRoll * 1.4);
      const scale = boxSize * (0.96 + sizeRoll * 0.08);
      const own = forkRand(random);
      const box = (rect: Rect, round: number, cells: number) => drawBox(ctx, kitchen, rect, round, look, cells, dishes, own, garnish, unit * scale);
      at(ctx, x, y, scale, (turn - 0.5) * 0.1, () => {
        if (kind < 0.36) box({ x: -0.36, y: -0.255, w: 0.72, h: 0.51 }, 0.06, count);
        else if (kind < 0.58) box({ x: -0.37, y: -0.245, w: 0.74, h: 0.49 }, 0.245, Math.min(count, 5));
        else if (kind < 0.8) {
          box({ x: -0.36, y: -0.265, w: 0.72, h: 0.255 }, 0.08, Math.max(2, Math.round(count * 0.55)));
          box({ x: -0.36, y: 0.012, w: 0.72, h: 0.255 }, 0.08, Math.max(2, Math.round(count * 0.6)));
        } else {
          box({ x: -0.37, y: -0.255, w: 0.51, h: 0.51 }, 0.05, Math.max(3, Math.round(count * 0.8)));
          box({ x: 0.16, y: -0.255, w: 0.215, h: 0.51 }, 0.05, 2);
        }
      });
    }
    ctx.restore();
  },
};
