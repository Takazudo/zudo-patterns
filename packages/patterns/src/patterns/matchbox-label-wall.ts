import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'labelSize', label: 'Label Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'motifMix', label: 'Motif Mix', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'misprint', label: 'Misprint', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a small label, as a share of the canvas's short side. */
const HEIGHT = 0.36;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A label is printed with one plate for each ink. The plates never line up exactly. */
interface Press {
  ctx: Ctx;
  ground: string;
  /** Main ink and second ink of the picture */
  a: string;
  b: string;
  /** Print with one ink, on its own plate */
  print(color: string, trace: () => void): void;
  pen(color: string, width: number, trace: () => void): void;
  /** Cut a line or a shape out of what is printed, so the ground shows */
  cut(width: number, trace: () => void): void;
}

const dot = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

function poly(ctx: Ctx, points: readonly (readonly [number, number])[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

function star(ctx: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45) {
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * TAU - Math.PI / 2;
    const d = i % 2 ? r * inner : r;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
    else ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
  }
  ctx.closePath();
}

/** Pointed leaf from one point to another. */
function leaf(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, wide: number) {
  const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const [nx, ny] = [-(y1 - y0) * wide, (x1 - x0) * wide];
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo(mx + nx, my + ny, x1, y1);
  ctx.quadraticCurveTo(mx - nx, my - ny, x0, y0);
}

const waves = (ctx: Ctx, y: number, rows: number, half = 0.48) => {
  for (let k = 0; k < rows; k++) {
    const shift = (k % 2) * 0.08;
    ctx.moveTo(-half + shift, y + k * 0.085);
    for (let i = 0; i < 6; i++) ctx.quadraticCurveTo(-half + shift + (i + 0.5) * half * 0.31, y + k * 0.085 - 0.06, -half + shift + (i + 1) * half * 0.31, y + k * 0.085);
  }
};

// ── The pictures, each inside a box of one by one around the origin ─────────

type Picture = (press: Press) => void;

const swan: Picture = ({ ctx, a, b, print, pen, cut }) => {
  print(a, () => {
    ctx.moveTo(-0.46, -0.12);
    ctx.quadraticCurveTo(-0.44, 0.26, -0.06, 0.27);
    ctx.quadraticCurveTo(0.3, 0.27, 0.31, 0.06);
    ctx.quadraticCurveTo(0.2, -0.06, 0.06, 0.0);
    ctx.quadraticCurveTo(-0.2, 0.08, -0.46, -0.12);
  });
  pen(a, 0.1, () => {
    ctx.moveTo(0.24, 0.12);
    ctx.bezierCurveTo(0.44, -0.08, 0.0, -0.18, 0.1, -0.36);
    ctx.quadraticCurveTo(0.17, -0.45, 0.25, -0.36);
  });
  print(b, () => poly(ctx, [[0.26, -0.42], [0.42, -0.3], [0.25, -0.3]]));
  cut(0.028, () => {
    ctx.moveTo(-0.33, 0.0);
    ctx.quadraticCurveTo(-0.24, 0.15, 0.06, 0.14);
    ctx.moveTo(-0.23, 0.02);
    ctx.quadraticCurveTo(-0.14, 0.09, 0.08, 0.07);
  });
  cut(0.04, () => dot(ctx, 0.19, -0.375, 0.004));
  pen(b, 0.035, () => waves(ctx, 0.36, 2));
};

const rocket: Picture = ({ ctx, a, b, ground, print, cut }) => {
  ctx.save();
  ctx.rotate(0.42);
  print(b, () => {
    ctx.moveTo(-0.1, 0.2);
    ctx.quadraticCurveTo(-0.1, 0.36, 0, 0.52);
    ctx.quadraticCurveTo(0.1, 0.36, 0.1, 0.2);
    poly(ctx, [[-0.12, 0.0], [-0.28, 0.24], [-0.12, 0.2]]);
    poly(ctx, [[0.12, 0.0], [0.28, 0.24], [0.12, 0.2]]);
  });
  print(a, () => {
    ctx.moveTo(0, -0.52);
    ctx.bezierCurveTo(0.17, -0.32, 0.17, -0.04, 0.11, 0.2);
    ctx.lineTo(-0.11, 0.2);
    ctx.bezierCurveTo(-0.17, -0.04, -0.17, -0.32, 0, -0.52);
  });
  print(ground, () => dot(ctx, 0, -0.17, 0.066));
  print(b, () => dot(ctx, 0, -0.17, 0.038));
  cut(0.026, () => {
    ctx.moveTo(-0.16, 0.0);
    ctx.lineTo(0.16, 0.0);
    ctx.moveTo(-0.15, 0.08);
    ctx.lineTo(0.15, 0.08);
  });
  ctx.restore();
  print(a, () => {
    star(ctx, -0.36, -0.3, 0.075, 4, 0.3);
    star(ctx, 0.38, 0.22, 0.06, 4, 0.3);
    dot(ctx, -0.42, 0.02, 0.02);
    dot(ctx, 0.12, 0.44, 0.02);
    dot(ctx, -0.2, -0.46, 0.02);
  });
};

const fish: Picture = ({ ctx, a, b, ground, print, cut }) => {
  print(b, () => {
    poly(ctx, [[0.22, 0.0], [0.5, -0.24], [0.42, 0.0], [0.5, 0.24]]);
    ctx.moveTo(-0.1, -0.2);
    ctx.quadraticCurveTo(0.06, -0.42, 0.2, -0.3);
    ctx.lineTo(0.12, -0.14);
    ctx.moveTo(-0.06, 0.2);
    ctx.quadraticCurveTo(0.06, 0.38, 0.17, 0.27);
    ctx.lineTo(0.1, 0.14);
  });
  print(a, () => {
    ctx.moveTo(-0.5, 0.02);
    ctx.bezierCurveTo(-0.34, -0.3, 0.06, -0.34, 0.3, 0);
    ctx.bezierCurveTo(0.06, 0.34, -0.34, 0.3, -0.5, 0.02);
  });
  print(ground, () => dot(ctx, -0.3, -0.05, 0.055));
  print(b, () => dot(ctx, -0.3, -0.05, 0.028));
  cut(0.026, () => {
    ctx.moveTo(-0.19, -0.2);
    ctx.quadraticCurveTo(-0.09, 0.0, -0.19, 0.2);
    for (let i = 0; i < 3; i++) {
      for (let j = -1; j < 2; j++) {
        const [x, y] = [-0.05 + i * 0.1, j * (0.12 - i * 0.025)];
        ctx.moveTo(x, y - 0.045);
        ctx.quadraticCurveTo(x + 0.055, y, x, y + 0.045);
      }
    }
    ctx.moveTo(-0.48, 0.04);
    ctx.lineTo(-0.41, 0.05);
  });
  print(b, () => {
    dot(ctx, -0.45, -0.27, 0.035);
    dot(ctx, -0.36, -0.37, 0.022);
    dot(ctx, -0.44, 0.27, 0.026);
  });
};

const torch: Picture = ({ ctx, a, b, print, pen, cut }) => {
  pen(b, 0.026, () => {
    for (let i = 0; i < 9; i++) {
      const angle = Math.PI + (i / 8) * Math.PI;
      ctx.moveTo(Math.cos(angle) * 0.36, -0.14 + Math.sin(angle) * 0.36);
      ctx.lineTo(Math.cos(angle) * (i % 2 ? 0.45 : 0.5), -0.14 + Math.sin(angle) * (i % 2 ? 0.42 : 0.47));
    }
  });
  print(b, () => {
    ctx.moveTo(0.02, -0.5);
    ctx.bezierCurveTo(0.08, -0.34, 0.27, -0.26, 0.2, -0.05);
    ctx.quadraticCurveTo(0.14, 0.06, 0, 0.06);
    ctx.quadraticCurveTo(-0.16, 0.06, -0.2, -0.07);
    ctx.bezierCurveTo(-0.24, -0.2, -0.12, -0.24, -0.1, -0.36);
    ctx.bezierCurveTo(-0.04, -0.3, -0.03, -0.27, -0.02, -0.22);
    ctx.quadraticCurveTo(0.06, -0.34, 0.02, -0.5);
  });
  print(a, () => {
    ctx.moveTo(0.02, -0.24);
    ctx.bezierCurveTo(0.05, -0.12, 0.12, -0.1, 0.09, 0.02);
    ctx.lineTo(-0.09, 0.02);
    ctx.bezierCurveTo(-0.12, -0.1, 0.0, -0.12, 0.02, -0.24);
    ctx.roundRect(-0.21, 0.03, 0.42, 0.09, 0.02);
    poly(ctx, [[-0.15, 0.13], [0.15, 0.13], [0.055, 0.52], [-0.055, 0.52]]);
  });
  cut(0.026, () => {
    for (let i = 0; i < 4; i++) {
      ctx.moveTo(-0.16, 0.2 + i * 0.08);
      ctx.lineTo(0.16, 0.17 + i * 0.08);
    }
  });
};

const tiger: Picture = ({ ctx, a, b, ground, print, pen }) => {
  print(a, () => {
    dot(ctx, -0.29, -0.3, 0.13);
    dot(ctx, 0.29, -0.3, 0.13);
    ctx.moveTo(0, -0.42);
    ctx.bezierCurveTo(0.34, -0.42, 0.45, -0.18, 0.42, 0.06);
    ctx.bezierCurveTo(0.48, 0.12, 0.42, 0.24, 0.34, 0.26);
    ctx.bezierCurveTo(0.24, 0.44, 0.1, 0.47, 0, 0.47);
    ctx.bezierCurveTo(-0.1, 0.47, -0.24, 0.44, -0.34, 0.26);
    ctx.bezierCurveTo(-0.42, 0.24, -0.48, 0.12, -0.42, 0.06);
    ctx.bezierCurveTo(-0.45, -0.18, -0.34, -0.42, 0, -0.42);
  });
  print(b, () => {
    dot(ctx, -0.29, -0.31, 0.06);
    dot(ctx, 0.29, -0.31, 0.06);
    leaf(ctx, 0, -0.42, 0, -0.18, 0.13);
    for (const side of [-1, 1]) {
      leaf(ctx, side * 0.14, -0.4, side * 0.07, -0.22, 0.13);
      leaf(ctx, side * 0.44, -0.06, side * 0.24, -0.02, 0.16);
      leaf(ctx, side * 0.44, 0.08, side * 0.25, 0.08, 0.15);
      leaf(ctx, side * 0.37, 0.24, side * 0.22, 0.17, 0.16);
    }
  });
  print(ground, () => {
    for (const side of [-1, 1]) {
      ctx.ellipse(side * 0.16, -0.07, 0.085, 0.065, side * -0.2, 0, TAU);
      ctx.closePath();
      dot(ctx, side * 0.075, 0.25, 0.1);
    }
  });
  print(b, () => {
    dot(ctx, -0.15, -0.065, 0.036);
    dot(ctx, 0.15, -0.065, 0.036);
    ctx.moveTo(-0.075, 0.11);
    ctx.lineTo(0.075, 0.11);
    ctx.quadraticCurveTo(0.04, 0.19, 0, 0.2);
    ctx.quadraticCurveTo(-0.04, 0.19, -0.075, 0.11);
  });
  pen(b, 0.026, () => {
    ctx.moveTo(0, 0.2);
    ctx.lineTo(0, 0.27);
    ctx.moveTo(-0.09, 0.29);
    ctx.quadraticCurveTo(-0.03, 0.33, 0, 0.27);
    ctx.quadraticCurveTo(0.03, 0.33, 0.09, 0.29);
  });
};

const tractor: Picture = ({ ctx, a, b, ground, print, pen }) => {
  print(a, () => {
    ctx.roundRect(-0.02, -0.1, 0.42, 0.22, 0.03);
    poly(ctx, [[-0.34, 0.12], [-0.34, -0.06], [-0.04, -0.06], [0.0, 0.12]]);
    ctx.rect(-0.38, -0.4, 0.42, 0.055);
    ctx.rect(-0.32, -0.36, 0.035, 0.32);
    ctx.rect(-0.05, -0.36, 0.035, 0.28);
    ctx.rect(0.22, -0.34, 0.045, 0.26);
  });
  print(b, () => {
    ctx.roundRect(-0.24, -0.16, 0.15, 0.05, 0.02);
    for (let i = 0; i < 3; i++) dot(ctx, 0.27 + i * 0.075, -0.39 - i * 0.04, 0.035 + i * 0.012);
  });
  for (const [x, y, r] of [[-0.22, 0.18, 0.24], [0.28, 0.27, 0.15]]) {
    print(ground, () => dot(ctx, x, y, r + 0.03));
    print(b, () => {
      dot(ctx, x, y, r);
      for (let i = 0; i < 14; i++) {
        const t = (i / 14) * TAU;
        dot(ctx, x + Math.cos(t) * r, y + Math.sin(t) * r, r * 0.12);
      }
    });
    print(a, () => dot(ctx, x, y, r * 0.6));
    print(ground, () => {
      for (let i = 0; i < 5; i++) dot(ctx, x + Math.cos((i / 5) * TAU) * r * 0.36, y + Math.sin((i / 5) * TAU) * r * 0.36, r * 0.1);
      dot(ctx, x, y, r * 0.12);
    });
  }
  pen(b, 0.035, () => {
    ctx.moveTo(-0.5, 0.46);
    ctx.lineTo(0.5, 0.46);
  });
};

const tulip: Picture = ({ ctx, a, b, print, pen, cut }) => {
  pen(b, 0.045, () => {
    ctx.moveTo(0, 0.0);
    ctx.lineTo(0, 0.5);
  });
  print(b, () => {
    ctx.moveTo(0, 0.5);
    ctx.bezierCurveTo(-0.12, 0.42, -0.34, 0.3, -0.4, -0.02);
    ctx.bezierCurveTo(-0.2, 0.06, -0.02, 0.24, 0, 0.5);
    ctx.bezierCurveTo(0.12, 0.42, 0.34, 0.34, 0.4, 0.08);
    ctx.bezierCurveTo(0.2, 0.14, 0.02, 0.28, 0, 0.5);
  });
  print(a, () => {
    ctx.moveTo(-0.24, -0.44);
    ctx.quadraticCurveTo(-0.13, -0.38, -0.08, -0.28);
    ctx.quadraticCurveTo(-0.05, -0.42, 0, -0.5);
    ctx.quadraticCurveTo(0.05, -0.42, 0.08, -0.28);
    ctx.quadraticCurveTo(0.13, -0.38, 0.24, -0.44);
    ctx.bezierCurveTo(0.33, -0.18, 0.24, 0.05, 0, 0.06);
    ctx.bezierCurveTo(-0.24, 0.05, -0.33, -0.18, -0.24, -0.44);
  });
  cut(0.03, () => {
    ctx.moveTo(-0.08, -0.29);
    ctx.quadraticCurveTo(-0.16, -0.1, -0.03, 0.03);
    ctx.moveTo(0.08, -0.29);
    ctx.quadraticCurveTo(0.16, -0.1, 0.03, 0.03);
  });
};

const rooster: Picture = ({ ctx, a, b, ground, print, pen, cut }) => {
  print(b, () => {
    leaf(ctx, -0.12, 0.06, -0.5, -0.06, 0.24);
    leaf(ctx, -0.12, 0.04, -0.46, -0.26, 0.22);
    leaf(ctx, -0.12, 0.0, -0.3, -0.42, 0.2);
    for (const [x, y] of [[0.16, -0.42], [0.23, -0.46], [0.3, -0.43]]) dot(ctx, x, y, 0.05);
    ctx.moveTo(0.36, -0.2);
    ctx.quadraticCurveTo(0.42, -0.08, 0.34, -0.06);
    ctx.quadraticCurveTo(0.28, -0.08, 0.32, -0.2);
  });
  print(a, () => {
    ctx.moveTo(0.14, -0.38);
    ctx.quadraticCurveTo(0.34, -0.46, 0.36, -0.26);
    ctx.bezierCurveTo(0.32, -0.12, 0.42, 0.04, 0.28, 0.2);
    ctx.bezierCurveTo(0.12, 0.34, -0.16, 0.3, -0.24, 0.1);
    ctx.bezierCurveTo(-0.28, 0.02, -0.24, -0.06, -0.2, -0.1);
    ctx.bezierCurveTo(-0.04, 0.04, 0.12, -0.04, 0.12, -0.2);
    ctx.quadraticCurveTo(0.1, -0.3, 0.14, -0.38);
  });
  print(b, () => poly(ctx, [[0.35, -0.33], [0.48, -0.26], [0.35, -0.22]]));
  print(ground, () => dot(ctx, 0.26, -0.3, 0.028));
  cut(0.028, () => {
    ctx.moveTo(-0.12, 0.09);
    ctx.quadraticCurveTo(0.02, 0.26, 0.17, 0.1);
    ctx.moveTo(-0.06, 0.05);
    ctx.quadraticCurveTo(0.03, 0.16, 0.13, 0.05);
  });
  pen(b, 0.035, () => {
    for (const x of [-0.02, 0.1]) {
      ctx.moveTo(x, 0.27);
      ctx.lineTo(x + 0.01, 0.44);
      ctx.moveTo(x - 0.06, 0.45);
      ctx.lineTo(x + 0.09, 0.45);
    }
  });
};

const sailboat: Picture = ({ ctx, a, b, print, pen }) => {
  print(b, () => dot(ctx, 0.27, -0.29, 0.13));
  print(a, () => {
    ctx.moveTo(-0.03, -0.48);
    ctx.quadraticCurveTo(-0.08, -0.12, -0.4, 0.13);
    ctx.lineTo(-0.03, 0.13);
    ctx.moveTo(0.03, -0.38);
    ctx.quadraticCurveTo(0.26, -0.14, 0.31, 0.13);
    ctx.lineTo(0.03, 0.13);
    ctx.moveTo(-0.42, 0.18);
    ctx.lineTo(0.43, 0.18);
    ctx.quadraticCurveTo(0.36, 0.36, 0.2, 0.36);
    ctx.lineTo(-0.24, 0.36);
    ctx.quadraticCurveTo(-0.36, 0.34, -0.42, 0.18);
  });
  print(b, () => {
    ctx.moveTo(-0.17, -0.11);
    ctx.quadraticCurveTo(-0.24, 0.0, -0.33, 0.08);
    ctx.lineTo(-0.05, 0.08);
    ctx.lineTo(-0.05, -0.11);
  });
  pen(b, 0.04, () => waves(ctx, 0.41, 1));
};

const owl: Picture = ({ ctx, a, b, ground, print, pen, cut }) => {
  print(a, () => {
    ctx.moveTo(-0.29, -0.46);
    ctx.quadraticCurveTo(-0.14, -0.36, 0, -0.36);
    ctx.quadraticCurveTo(0.14, -0.36, 0.29, -0.46);
    ctx.bezierCurveTo(0.36, -0.2, 0.36, 0.3, 0, 0.36);
    ctx.bezierCurveTo(-0.36, 0.3, -0.36, -0.2, -0.29, -0.46);
  });
  print(ground, () => {
    dot(ctx, -0.125, -0.18, 0.125);
    dot(ctx, 0.125, -0.18, 0.125);
  });
  print(b, () => {
    dot(ctx, -0.12, -0.18, 0.07);
    dot(ctx, 0.12, -0.18, 0.07);
    poly(ctx, [[-0.045, -0.12], [0.045, -0.12], [0, -0.02]]);
  });
  cut(0.026, () => {
    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 4 - row; i++) {
        const [x, y] = [(i - (3 - row) / 2) * 0.115, 0.05 + row * 0.085];
        ctx.moveTo(x - 0.04, y);
        ctx.quadraticCurveTo(x, y + 0.07, x + 0.04, y);
      }
    }
  });
  pen(b, 0.05, () => {
    ctx.moveTo(-0.5, 0.42);
    ctx.quadraticCurveTo(0, 0.36, 0.5, 0.4);
  });
  print(b, () => {
    leaf(ctx, 0.34, 0.4, 0.48, 0.22, 0.24);
    leaf(ctx, -0.36, 0.42, -0.5, 0.26, 0.24);
  });
  print(a, () => {
    for (const x of [-0.12, -0.06, 0.06, 0.12]) ctx.roundRect(x - 0.02, 0.33, 0.04, 0.11, 0.02);
  });
};

const teapot: Picture = ({ ctx, a, b, print, pen, cut }) => {
  pen(a, 0.055, () => {
    ctx.moveTo(-0.22, -0.06);
    ctx.bezierCurveTo(-0.5, -0.12, -0.5, 0.26, -0.2, 0.24);
  });
  print(a, () => {
    ctx.moveTo(-0.17, -0.1);
    ctx.lineTo(0.17, -0.1);
    ctx.bezierCurveTo(0.38, 0.06, 0.3, 0.36, 0.16, 0.38);
    ctx.lineTo(-0.16, 0.38);
    ctx.bezierCurveTo(-0.3, 0.36, -0.38, 0.06, -0.17, -0.1);
    ctx.moveTo(0.24, 0.2);
    ctx.quadraticCurveTo(0.36, 0.14, 0.37, -0.08);
    ctx.lineTo(0.5, -0.1);
    ctx.quadraticCurveTo(0.45, 0.24, 0.24, 0.32);
    ctx.moveTo(-0.15, -0.13);
    ctx.quadraticCurveTo(0, -0.27, 0.15, -0.13);
    dot(ctx, 0, -0.25, 0.042);
  });
  print(b, () => {
    for (let i = 0; i < 6; i++) dot(ctx, Math.cos((i / 6) * TAU) * 0.075, 0.15 + Math.sin((i / 6) * TAU) * 0.075, 0.043);
    ctx.roundRect(-0.22, 0.4, 0.44, 0.045, 0.02);
  });
  cut(0.05, () => dot(ctx, 0, 0.15, 0.006));
  pen(b, 0.032, () => {
    for (const x of [0.36, 0.46]) {
      ctx.moveTo(x, -0.2);
      ctx.bezierCurveTo(x - 0.1, -0.28, x + 0.1, -0.34, x, -0.44);
    }
  });
};

const key: Picture = ({ ctx, a, b, print, pen }) => {
  ctx.save();
  ctx.rotate(-0.5);
  print(a, () => {
    ctx.rect(-0.035, -0.08, 0.07, 0.54);
    ctx.rect(0.03, 0.26, 0.15, 0.06);
    ctx.rect(0.03, 0.37, 0.19, 0.07);
    ctx.roundRect(-0.09, -0.08, 0.18, 0.05, 0.02);
  });
  pen(a, 0.075, () => {
    dot(ctx, -0.115, -0.2, 0.095);
    dot(ctx, 0.115, -0.2, 0.095);
    dot(ctx, 0, -0.36, 0.095);
  });
  print(b, () => dot(ctx, 0, -0.24, 0.04));
  ctx.restore();
  print(b, () => {
    star(ctx, -0.34, 0.28, 0.08, 4, 0.32);
    star(ctx, 0.36, -0.28, 0.08, 4, 0.32);
    dot(ctx, -0.42, 0.04, 0.026);
    dot(ctx, 0.42, 0.02, 0.026);
  });
};

const sun: Picture = ({ ctx, a, b, ground, print, pen }) => {
  print(b, () => {
    for (let i = 0; i < 12; i++) {
      const t = (i / 12) * TAU;
      const far = i % 2 ? 0.42 : 0.5;
      ctx.moveTo(Math.cos(t - 0.16) * 0.3, Math.sin(t - 0.16) * 0.3);
      ctx.lineTo(Math.cos(t) * far, Math.sin(t) * far);
      ctx.lineTo(Math.cos(t + 0.16) * 0.3, Math.sin(t + 0.16) * 0.3);
    }
  });
  print(a, () => dot(ctx, 0, 0, 0.27));
  print(ground, () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.17, -0.05);
      ctx.quadraticCurveTo(side * 0.1, -0.13, side * 0.035, -0.05);
      ctx.quadraticCurveTo(side * 0.1, -0.02, side * 0.17, -0.05);
    }
    ctx.moveTo(-0.11, 0.09);
    ctx.quadraticCurveTo(0, 0.12, 0.11, 0.09);
    ctx.quadraticCurveTo(0, 0.24, -0.11, 0.09);
  });
  print(b, () => {
    dot(ctx, -0.17, 0.06, 0.035);
    dot(ctx, 0.17, 0.06, 0.035);
  });
  pen(ground, 0.026, () => {
    ctx.moveTo(0.0, -0.04);
    ctx.lineTo(-0.02, 0.05);
    ctx.lineTo(0.02, 0.05);
  });
};

const cat: Picture = ({ ctx, a, b, ground, print, pen, cut }) => {
  pen(a, 0.075, () => {
    ctx.moveTo(0.16, 0.38);
    ctx.bezierCurveTo(0.5, 0.42, 0.46, 0.08, 0.34, 0.02);
  });
  print(a, () => {
    ctx.moveTo(-0.22, -0.48);
    ctx.quadraticCurveTo(-0.13, -0.42, -0.08, -0.36);
    ctx.lineTo(0.08, -0.36);
    ctx.quadraticCurveTo(0.13, -0.42, 0.22, -0.48);
    ctx.bezierCurveTo(0.26, -0.26, 0.2, -0.12, 0.09, -0.08);
    ctx.bezierCurveTo(0.24, 0.04, 0.26, 0.3, 0.23, 0.44);
    ctx.lineTo(-0.23, 0.44);
    ctx.bezierCurveTo(-0.26, 0.3, -0.24, 0.04, -0.09, -0.08);
    ctx.bezierCurveTo(-0.2, -0.12, -0.26, -0.26, -0.22, -0.48);
  });
  print(b, () => {
    leaf(ctx, -0.14, -0.24, -0.035, -0.22, 0.3);
    leaf(ctx, 0.035, -0.22, 0.14, -0.24, 0.3);
    ctx.moveTo(-0.1, -0.075);
    ctx.quadraticCurveTo(0, -0.03, 0.1, -0.075);
    ctx.lineTo(0.12, -0.035);
    ctx.quadraticCurveTo(0, 0.02, -0.12, -0.035);
    dot(ctx, 0, 0.03, 0.036);
  });
  print(ground, () => poly(ctx, [[-0.025, -0.175], [0.025, -0.175], [0, -0.145]]));
  cut(0.026, () => {
    ctx.moveTo(-0.06, 0.44);
    ctx.lineTo(-0.06, 0.2);
    ctx.moveTo(0.06, 0.44);
    ctx.lineTo(0.06, 0.2);
  });
  pen(b, 0.03, () => {
    ctx.moveTo(-0.46, 0.48);
    ctx.lineTo(0.46, 0.48);
  });
};

const anchor: Picture = ({ ctx, a, b, print, pen }) => {
  pen(b, 0.05, () => {
    ctx.moveTo(0.02, -0.38);
    ctx.bezierCurveTo(0.5, -0.4, 0.34, -0.02, 0.03, 0.0);
    ctx.bezierCurveTo(-0.32, 0.04, -0.3, 0.28, 0.06, 0.24);
  });
  print(a, () => {
    ctx.rect(-0.04, -0.3, 0.08, 0.72);
    ctx.roundRect(-0.2, -0.2, 0.4, 0.07, 0.03);
  });
  pen(a, 0.055, () => dot(ctx, 0, -0.38, 0.07));
  print(a, () => {
    ctx.moveTo(-0.44, 0.1);
    ctx.bezierCurveTo(-0.38, 0.54, 0.38, 0.54, 0.44, 0.1);
    ctx.lineTo(0.35, 0.16);
    ctx.bezierCurveTo(0.28, 0.4, 0.06, 0.38, 0, 0.38);
    ctx.bezierCurveTo(-0.06, 0.38, -0.28, 0.4, -0.35, 0.16);
    poly(ctx, [[-0.47, 0.03], [-0.25, 0.17], [-0.48, 0.25]]);
    poly(ctx, [[0.47, 0.03], [0.25, 0.17], [0.48, 0.25]]);
  });
};

const butterfly: Picture = ({ ctx, a, b, ground, print, pen }) => {
  for (const side of [-1, 1]) {
    print(a, () => {
      ctx.moveTo(side * 0.03, -0.02);
      ctx.bezierCurveTo(side * 0.12, -0.42, side * 0.46, -0.48, side * 0.48, -0.26);
      ctx.bezierCurveTo(side * 0.48, -0.04, side * 0.24, 0.05, side * 0.03, 0.04);
      ctx.moveTo(side * 0.03, 0.05);
      ctx.bezierCurveTo(side * 0.2, 0.06, side * 0.4, 0.14, side * 0.34, 0.32);
      ctx.bezierCurveTo(side * 0.26, 0.48, side * 0.08, 0.34, side * 0.03, 0.14);
    });
    print(b, () => {
      ctx.moveTo(side * 0.14, -0.08);
      ctx.bezierCurveTo(side * 0.2, -0.3, side * 0.38, -0.36, side * 0.4, -0.25);
      ctx.bezierCurveTo(side * 0.38, -0.1, side * 0.26, -0.04, side * 0.14, -0.08);
      dot(ctx, side * 0.22, 0.24, 0.065);
    });
    print(ground, () => {
      dot(ctx, side * 0.31, -0.22, 0.04);
      dot(ctx, side * 0.22, 0.24, 0.028);
    });
  }
  print(b, () => ctx.ellipse(0, 0.06, 0.035, 0.24, 0, 0, TAU));
  pen(b, 0.024, () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(0, -0.17);
      ctx.quadraticCurveTo(side * 0.03, -0.34, side * 0.13, -0.4);
    }
  });
};

const windmill: Picture = ({ ctx, a, b, ground, print, pen }) => {
  print(a, () => {
    poly(ctx, [[-0.13, -0.1], [0.13, -0.1], [0.21, 0.46], [-0.21, 0.46]]);
    ctx.moveTo(-0.16, -0.11);
    ctx.quadraticCurveTo(-0.12, -0.3, 0, -0.3);
    ctx.quadraticCurveTo(0.12, -0.3, 0.16, -0.11);
  });
  print(ground, () => {
    ctx.roundRect(-0.055, 0.28, 0.11, 0.18, [0.055, 0.055, 0, 0]);
    ctx.rect(-0.04, 0.08, 0.08, 0.09);
  });
  ctx.save();
  ctx.translate(0, -0.14);
  ctx.rotate(0.45);
  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    pen(b, 0.024, () => {
      ctx.moveTo(0, 0);
      ctx.lineTo(0.42, 0);
      for (let k = 0; k < 4; k++) {
        ctx.moveTo(0.13 + k * 0.09, 0.005);
        ctx.lineTo(0.13 + k * 0.09, 0.105);
      }
      ctx.moveTo(0.11, 0.105);
      ctx.lineTo(0.42, 0.105);
    });
  }
  print(b, () => dot(ctx, 0, 0, 0.045));
  ctx.restore();
  pen(b, 0.035, () => {
    ctx.moveTo(-0.48, 0.48);
    ctx.lineTo(0.48, 0.48);
  });
};

const snail: Picture = ({ ctx, a, b, print, pen }) => {
  print(b, () => {
    ctx.moveTo(-0.46, 0.36);
    ctx.quadraticCurveTo(-0.3, 0.2, 0, 0.24);
    ctx.quadraticCurveTo(0.2, 0.24, 0.25, 0.06);
    ctx.quadraticCurveTo(0.28, -0.08, 0.39, -0.06);
    ctx.quadraticCurveTo(0.5, -0.02, 0.46, 0.12);
    ctx.quadraticCurveTo(0.4, 0.36, 0.2, 0.37);
  });
  pen(b, 0.028, () => {
    ctx.moveTo(0.35, -0.04);
    ctx.lineTo(0.3, -0.2);
    ctx.moveTo(0.42, -0.04);
    ctx.lineTo(0.47, -0.2);
  });
  print(b, () => {
    dot(ctx, 0.3, -0.21, 0.03);
    dot(ctx, 0.47, -0.21, 0.03);
  });
  print(a, () => dot(ctx, -0.08, -0.03, 0.29));
  pen(b, 0.05, () => {
    for (let i = 0; i <= 60; i++) {
      const t = i / 60;
      const [r, angle] = [0.24 * (1 - t) + 0.015, t * TAU * 2.1 + 1.2];
      const [x, y] = [-0.08 + Math.cos(angle) * r, -0.03 + Math.sin(angle) * r];
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  });
  pen(a, 0.03, () => {
    ctx.moveTo(-0.48, 0.43);
    ctx.lineTo(0.48, 0.43);
  });
};

const crown: Picture = ({ ctx, a, b, print }) => {
  print(a, () => {
    ctx.moveTo(-0.34, 0.2);
    ctx.lineTo(-0.46, -0.2);
    ctx.quadraticCurveTo(-0.3, -0.02, -0.2, -0.04);
    ctx.quadraticCurveTo(-0.08, -0.12, 0, -0.38);
    ctx.quadraticCurveTo(0.08, -0.12, 0.2, -0.04);
    ctx.quadraticCurveTo(0.3, -0.02, 0.46, -0.2);
    ctx.lineTo(0.34, 0.2);
    ctx.closePath();
    ctx.roundRect(-0.35, 0.24, 0.7, 0.1, 0.02);
  });
  print(b, () => {
    dot(ctx, -0.46, -0.25, 0.05);
    dot(ctx, 0.46, -0.25, 0.05);
    dot(ctx, 0, -0.43, 0.058);
    poly(ctx, [[0, -0.02], [0.06, 0.07], [0, 0.16], [-0.06, 0.07]]);
    dot(ctx, -0.2, 0.1, 0.04);
    dot(ctx, 0.2, 0.1, 0.04);
    for (let i = 0; i < 6; i++) dot(ctx, -0.27 + i * 0.108, 0.29, 0.024);
  });
};

const umbrella: Picture = ({ ctx, a, b, print, pen }) => {
  pen(a, 0.042, () => {
    ctx.moveTo(0, -0.4);
    ctx.lineTo(0, 0.34);
    ctx.quadraticCurveTo(0.02, 0.48, 0.12, 0.42);
    ctx.quadraticCurveTo(0.16, 0.38, 0.14, 0.33);
  });
  print(a, () => {
    ctx.moveTo(-0.46, 0.04);
    ctx.bezierCurveTo(-0.44, -0.44, 0.44, -0.44, 0.46, 0.04);
    for (let i = 2; i >= -1; i--) ctx.quadraticCurveTo((i - 0.5) * 0.23 + 0.0, -0.06, (i - 1) * 0.23, 0.04);
    ctx.closePath();
  });
  print(b, () => {
    ctx.moveTo(0, -0.32);
    ctx.quadraticCurveTo(-0.2, -0.2, -0.23, 0.02);
    ctx.quadraticCurveTo(-0.115, -0.05, 0, 0.02);
    ctx.moveTo(0, -0.32);
    ctx.quadraticCurveTo(0.42, -0.26, 0.45, 0.02);
    ctx.quadraticCurveTo(0.34, -0.05, 0.23, 0.02);
    ctx.quadraticCurveTo(0.2, -0.2, 0, -0.32);
    for (const [x, y] of [[-0.36, 0.2], [-0.2, 0.32], [0.3, 0.2], [0.4, 0.36], [-0.4, 0.42]]) {
      ctx.moveTo(x, y - 0.07);
      ctx.quadraticCurveTo(x + 0.05, y + 0.03, x, y + 0.035);
      ctx.quadraticCurveTo(x - 0.05, y + 0.03, x, y - 0.07);
    }
  });
};

const pear: Picture = ({ ctx, a, b, ground, print, pen, cut }) => {
  print(a, () => {
    ctx.moveTo(0, -0.28);
    ctx.bezierCurveTo(0.16, -0.28, 0.12, -0.08, 0.24, 0.04);
    ctx.bezierCurveTo(0.4, 0.24, 0.24, 0.46, 0, 0.46);
    ctx.bezierCurveTo(-0.24, 0.46, -0.4, 0.24, -0.24, 0.04);
    ctx.bezierCurveTo(-0.12, -0.08, -0.16, -0.28, 0, -0.28);
  });
  print(b, () => {
    leaf(ctx, 0.03, -0.32, 0.36, -0.44, 0.24);
    ctx.moveTo(0, -0.14);
    ctx.bezierCurveTo(0.06, -0.02, 0.18, 0.08, 0.17, 0.2);
    ctx.bezierCurveTo(0.16, 0.36, 0.06, 0.38, 0, 0.38);
    ctx.bezierCurveTo(-0.06, 0.38, -0.16, 0.36, -0.17, 0.2);
    ctx.bezierCurveTo(-0.18, 0.08, -0.06, -0.02, 0, -0.14);
  });
  pen(b, 0.04, () => {
    ctx.moveTo(0, -0.26);
    ctx.quadraticCurveTo(0.0, -0.4, -0.06, -0.48);
  });
  print(ground, () => {
    leaf(ctx, -0.02, 0.1, -0.06, 0.25, 0.3);
    leaf(ctx, 0.02, 0.1, 0.06, 0.25, 0.3);
  });
  cut(0.02, () => {
    ctx.moveTo(0.05, -0.34);
    ctx.lineTo(0.28, -0.42);
  });
};

const bell: Picture = ({ ctx, a, b, print, pen }) => {
  print(b, () => dot(ctx, 0, 0.36, 0.085));
  pen(a, 0.05, () => {
    ctx.moveTo(-0.07, -0.36);
    ctx.quadraticCurveTo(0, -0.52, 0.07, -0.36);
  });
  print(a, () => {
    ctx.moveTo(0, -0.38);
    ctx.bezierCurveTo(0.24, -0.38, 0.2, -0.08, 0.26, 0.1);
    ctx.quadraticCurveTo(0.3, 0.2, 0.4, 0.26);
    ctx.lineTo(0.4, 0.32);
    ctx.lineTo(-0.4, 0.32);
    ctx.lineTo(-0.4, 0.26);
    ctx.quadraticCurveTo(-0.3, 0.2, -0.26, 0.1);
    ctx.bezierCurveTo(-0.2, -0.08, -0.24, -0.38, 0, -0.38);
  });
  print(b, () => {
    ctx.rect(-0.26, 0.09, 0.52, 0.05);
    star(ctx, 0, -0.09, 0.1);
  });
  pen(b, 0.032, () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.36, -0.18);
      ctx.quadraticCurveTo(side * 0.44, -0.04, side * 0.42, 0.1);
      ctx.moveTo(side * 0.3, -0.34);
      ctx.quadraticCurveTo(side * 0.4, -0.3, side * 0.44, -0.24);
    }
  });
};

const PICTURES: readonly Picture[] = [
  swan, rocket, fish, torch, tiger, tractor, tulip, rooster, sailboat, owl,
  teapot, key, sun, cat, anchor, butterfly, windmill, snail, crown, umbrella, pear, bell,
];

// ── Labels ──────────────────────────────────────────────────────────────────

/** Rows of bars in place of the maker's name. */
function bars(press: Press, x: number, y: number, w: number, h: number, parts: readonly number[], color: string) {
  const sum = parts.reduce((s, part) => s + part, 0);
  const gap = h * 0.5;
  press.print(color, () => {
    let at = x;
    for (const part of parts) {
      const long = (part / sum) * (w - gap * (parts.length - 1));
      press.ctx.rect(at, y, long, h);
      at += long + gap;
    }
  });
}

function drawLabel(press: Press, w: number, h: number, picture: Picture, random: Rand) {
  const { ctx, ground, a, b, print, pen } = press;
  const [style, border, partA, partB, partC, ornament] = Array.from({ length: 6 }, random);
  const parts = [0.7 + partA, 0.5 + partB, 0.6 + partC];
  const inset = 0.045;
  const [l, t] = [-w / 2 + inset, -h / 2 + inset];
  const [iw, ih] = [w - inset * 2, h - inset * 2];
  const wide = w > h * 1.1;

  print(ground, () => ctx.rect(l, t, iw, ih));
  // Borders
  if (border < 0.25) pen(a, 0.016, () => ctx.rect(l + 0.035, t + 0.035, iw - 0.07, ih - 0.07));
  else if (border < 0.45) {
    pen(b, 0.024, () => ctx.rect(l + 0.03, t + 0.03, iw - 0.06, ih - 0.06));
    pen(a, 0.008, () => ctx.rect(l + 0.058, t + 0.058, iw - 0.116, ih - 0.116));
  } else if (border < 0.65) {
    print(b, () => {
      const count = Math.round(ih / 0.075);
      for (let i = 0; i < count; i++) {
        if (i % 2) continue;
        ctx.rect(l, t + (i * ih) / count, 0.045, ih / count);
        ctx.rect(l + iw - 0.045, t + (i * ih) / count, 0.045, ih / count);
      }
    });
  } else if (border < 0.85) {
    print(b, () => {
      for (const [x, y] of [[l, t], [l + iw, t], [l, t + ih], [l + iw, t + ih]]) {
        const [sx, sy] = [x < 0 ? 1 : -1, y < 0 ? 1 : -1];
        poly(ctx, [[x, y], [x + sx * 0.13, y], [x, y + sy * 0.13]]);
      }
    });
    pen(a, 0.012, () => ctx.rect(l + 0.035, t + 0.035, iw - 0.07, ih - 0.07));
  }

  const put = (x: number, y: number, size: number, inks: Partial<Pick<Press, 'ground' | 'a' | 'b'>> = {}) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    picture({ ...press, ...inks });
    ctx.restore();
  };

  if (wide) {
    // Picture on one side or in the middle, bars beside it
    const middle = style < 0.4;
    const size = ih * 0.76;
    if (middle) {
      if (style < 0.2) print(b, () => dot(ctx, 0, 0, ih * 0.43));
      else {
        print(b, () => {
          for (let i = 0; i < 18; i++) {
            const angle = (i / 18) * TAU;
            const reach = Math.min(iw / 2 / Math.max(1e-3, Math.abs(Math.cos(angle + 0.087))), ih / 2 / Math.max(1e-3, Math.abs(Math.sin(angle + 0.087)))) * 0.94;
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach);
            ctx.lineTo(Math.cos(angle + 0.174) * reach, Math.sin(angle + 0.174) * reach);
          }
        });
        print(ground, () => dot(ctx, 0, 0, ih * 0.42));
      }
      put(0, 0, size * (style < 0.2 ? 0.84 : 0.9), style < 0.2 ? { ground: b, b: ground } : {});
      if (style < 0.2) {
        for (const side of [-1, 1]) {
          const long = iw / 2 - ih * 0.43 - 0.13;
          bars(press, side < 0 ? l + 0.08 : ih * 0.43 + 0.05, -0.045, long, 0.09, [1], a);
          print(a, () => star(ctx, side * (iw / 2 - 0.08 - long / 2), -0.17, 0.05));
          print(a, () => star(ctx, side * (iw / 2 - 0.08 - long / 2), 0.17, 0.05));
        }
      }
    } else {
      const side = style < 0.7 ? -1 : 1;
      const px = side * (iw / 2 - ih * 0.5);
      print(b, () => ctx.rect(side < 0 ? l : l + iw - ih, t, ih, ih));
      put(px, 0, size * 0.96, { ground: b, b: ground });
      const x = side < 0 ? l + ih + 0.055 : l + 0.075;
      const long = iw - ih - 0.13;
      bars(press, x, -ih * 0.3, long, 0.1, [1], a);
      bars(press, x, -ih * 0.3 + 0.14, long * 0.8, 0.055, parts.slice(0, 2), a);
      bars(press, x, ih * 0.24, long, 0.045, parts, a);
      print(a, () => (ornament < 0.5 ? star(ctx, x + long / 2, ih * 0.08, 0.07) : dot(ctx, x + long / 2, ih * 0.08, 0.055)));
    }
    return;
  }

  const tall = Math.min(iw * 0.86, ih * 0.6);
  if (style < 0.25) {
    // Medallion
    const y = -ih * 0.06;
    print(b, () => dot(ctx, 0, y, iw * 0.43));
    put(0, y, iw * 0.66, { ground: b, b: ground });
    bars(press, -iw * 0.32, t + ih * 0.06 + 0.02, iw * 0.64, 0.05, parts.slice(0, 2), a);
    bars(press, -iw * 0.36, t + ih * 0.84, iw * 0.72, 0.075, [1], a);
  } else if (style < 0.5) {
    // Arch
    const [aw, top, bottom] = [iw * 0.78, t + ih * 0.09, t + ih * 0.76];
    print(b, () => {
      ctx.moveTo(-aw / 2, bottom);
      ctx.lineTo(-aw / 2, top + aw / 2);
      ctx.arc(0, top + aw / 2, aw / 2, Math.PI, 0);
      ctx.lineTo(aw / 2, bottom);
      ctx.closePath();
    });
    put(0, (top + bottom) / 2 + 0.03, iw * 0.68, { ground: b, b: ground });
    bars(press, -iw * 0.36, t + ih * 0.8, iw * 0.72, 0.065, parts.slice(0, 2), a);
    bars(press, -iw * 0.24, t + ih * 0.895, iw * 0.48, 0.032, parts, a);
  } else if (style < 0.75) {
    // Plain ground, a solid band below
    put(0, -ih * 0.07, tall * 0.98);
    print(a, () => ctx.rect(l, t + ih * 0.8, iw, ih * 0.2));
    bars(press, -iw * 0.36, t + ih * 0.8 + ih * 0.06, iw * 0.72, ih * 0.075, parts.slice(0, 2), ground);
    bars(press, -iw * 0.26, t + ih * 0.065 + 0.02, iw * 0.52, 0.045, [1], b);
  } else {
    // Ground split at a slant
    print(b, () => poly(ctx, [[l, t + ih * 0.52], [l + iw, t + ih * 0.3], [l + iw, t + ih], [l, t + ih]]));
    print(ground, () => dot(ctx, 0, -ih * 0.04, iw * 0.41));
    put(0, -ih * 0.04, iw * 0.66);
    bars(press, -iw * 0.36, t + ih * 0.84, iw * 0.72, 0.07, parts.slice(0, 2), ground);
    bars(press, -iw * 0.36, t + ih * 0.065 + 0.02, iw * 0.4, 0.05, [1], a);
  }
}

/** Ways to fill a block of 2.1 by 2 with labels: x, y, width, height. */
const BLOCKS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [[0, 0, 1.4, 2], [1.4, 0, 0.7, 1], [1.4, 1, 0.7, 1]],
  [[0, 0, 0.7, 1], [0, 1, 0.7, 1], [0.7, 0, 1.4, 2]],
  [[0, 0, 0.7, 1], [0.7, 0, 1.4, 1], [0, 1, 1.4, 1], [1.4, 1, 0.7, 1]],
  [[0, 0, 0.7, 1], [0.7, 0, 0.7, 1], [1.4, 0, 0.7, 1], [0, 1, 0.7, 1], [0.7, 1, 1.4, 1]],
  [[0, 0, 1.4, 1], [1.4, 0, 0.7, 1], [0, 1, 0.7, 1], [0.7, 1, 0.7, 1], [1.4, 1, 0.7, 1]],
];

// scheme-mode: semantic — bg for the wall, every foreground as printing ink, a pale tint as label paper
export const matchboxLabelWall: PatternGenerator = {
  name: 'matchbox-label-wall',
  displayName: 'Matchbox Label Wall',
  description:
    'A wall of mid-century matchbox labels: swan, rocket, fish, torch, tiger, tractor, tulip and more, each in two or three inks with bold simple shapes, its own frame and a slightly shifted print. Phillumeny, retro packaging.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const labelSize = getParam(options, paramDefs, 'labelSize');
    const motifMix = getParam(options, paramDefs, 'motifMix');
    const misprint = getParam(options, paramDefs, 'misprint');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const colours = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = colours.length > 1 ? colours : [strongest];
    const wall = pool.length > 1 ? lerpColor(bg, dark, night ? 0 : 0.1) : bg;
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);

    const unit = Math.min(width, height) / granularity;
    // Labels shrink more slowly once they get small, so the pictures stay readable.
    const size = HEIGHT * labelSize * Math.hypot(unit, 190);
    const order = PICTURES.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(whole() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const kinds = Math.max(3, Math.round(motifMix * order.length));
    const [slideX, slideY] = [whole(), whole()];
    const visible = pictureTest(options, { unit: size });
    const cols = Math.ceil(width / size / 2.1 / 2) + 1;
    const rows = Math.ceil(height / size / 2 / 2) + 2;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(size, size);
    for (let col = -cols; col <= cols; col++) {
      const drop = placeOf(0, col)();
      for (let row = -rows; row <= rows; row++) {
        const blockRandom = placeOf(1, row, col);
        const block = BLOCKS[Math.floor(blockRandom() * BLOCKS.length)];
        block.forEach(([bx, by, w, h], slot) => {
          const random = placeOf(2, row, col, slot);
          const [dx, dy, turn, groundRoll, aRoll, bRoll, modeRoll, plateA, plateB, gapRoll] = Array.from({ length: 10 }, random);
          const x = (col + slideX - 0.5) * 2.1 + bx + w / 2 + (dx - 0.5) * 0.025;
          const y = (row + slideY - 0.5 + drop) * 2 + by + h / 2 + (dy - 0.5) * 0.025;
          if (!visible(x, y, Math.hypot(w, h) / 2)) return;
          const kind = order[(((col * 5 + row * 10 + slot) % kinds) + kinds) % kinds];

          // Three inks at most: the ground, the picture and one more. Pale card can take the place of an ink.
          const tint = lerpColor(light, pool[Math.floor(bRoll * pool.length)], pool.length > 1 ? 0.1 : 0);
          const ground = modeRoll < 0.24 ? tint : pool[Math.floor(groundRoll * pool.length)];
          const others = withoutColor(pool, ground);
          const turned = (roll: number) => {
            const start = Math.floor(roll * others.length);
            return [...others.slice(start), ...others.slice(0, start)];
          };
          const choicesA = modeRoll > 0.24 && modeRoll < 0.72 ? [tint, ...turned(aRoll)] : [...turned(aRoll), tint];
          const a = contrastingColor(ground, [...choicesA, dark, light], 2.6);
          const between = turned(bRoll).filter((color) => color !== a && contrastRatio(color, ground) >= 1.5 && contrastRatio(color, a) >= 1.5);
          const b = between[0] ?? lerpColor(ground, a, 0.42);

          const grow = h > 1 ? 1.45 : 1;
          const [lw, lh] = [w / grow, h / grow];
          const trim = mix(0.02, 0.05, gapRoll) / grow;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate((turn - 0.5) * 0.035);
          ctx.scale(grow, grow);
          const [pw, ph] = [lw - trim * 2, lh - trim * 2];
          ctx.fillStyle = withAlpha(night ? '#000000' : dark, 0.3);
          ctx.fillRect(-pw / 2 + 0.008, -ph / 2 + 0.014, pw, ph);
          ctx.fillStyle = tint;
          ctx.fillRect(-pw / 2, -ph / 2, pw, ph);
          ctx.beginPath();
          ctx.rect(-pw / 2, -ph / 2, pw, ph);
          ctx.clip();
          const off = misprint * 0.042;
          const shiftOf = (color: string): [number, number] => {
            const angle = (color === a ? plateA : plateB) * TAU;
            return color === ground || color === tint ? [0, 0] : [Math.cos(angle) * off, Math.sin(angle) * off];
          };
          const plate = (color: string, draw: () => void) => {
            const [sx, sy] = shiftOf(color);
            const { a: ma, b: mb, c, d, e, f } = ctx.getTransform();
            const scale = size * grow;
            ctx.save();
            ctx.setTransform(ma, mb, c, d, e + sx * scale, f + sy * scale);
            draw();
            ctx.restore();
          };
          const press: Press = {
            ctx,
            ground,
            a,
            b,
            print: (color, trace) =>
              plate(color, () => {
                ctx.fillStyle = color;
                ctx.beginPath();
                trace();
                ctx.fill();
              }),
            pen: (color, lineWidth, trace) =>
              plate(color, () => {
                ctx.strokeStyle = color;
                ctx.lineWidth = lineWidth;
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                ctx.beginPath();
                trace();
                ctx.stroke();
              }),
            cut: (lineWidth, trace) => {
              ctx.strokeStyle = ground;
              ctx.lineWidth = lineWidth;
              ctx.lineCap = 'round';
              ctx.beginPath();
              trace();
              ctx.stroke();
            },
          };
          drawLabel(press, pw, ph, PICTURES[kind], random);
          ctx.restore();
        });
      }
    }
    ctx.restore();
  },
};
