import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'panelSize', label: 'Panel Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'action', label: 'Action', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'tone', label: 'Tone', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a row of panels, as a share of the canvas's short side. */
const ROW = 0.52;
type Ctx = CanvasRenderingContext2D;
type Pt = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function poly(ctx: Ctx, points: readonly Pt[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

const dot = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

/** Brush stroke from one point to another through a bend: thick in the middle, sharp at both ends. */
function brush(ctx: Ctx, [x0, y0]: Pt, [cx, cy]: Pt, [x1, y1]: Pt, thick: number) {
  const long = Math.hypot(x1 - x0, y1 - y0) || 1;
  const [nx, ny] = [(-(y1 - y0) / long) * thick, ((x1 - x0) / long) * thick];
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo(cx + nx, cy + ny, x1, y1);
  ctx.quadraticCurveTo(cx - nx, cy - ny, x0, y0);
}

/** What a panel is drawn with. The box is the panel's: `w` wide and one high, around the origin. */
interface Desk {
  ctx: Ctx;
  w: number;
  ink: string;
  paper: string;
  /** Printed grey: a darker flat colour for the figure's shaded parts */
  shade: string;
  accent: string;
  action: number;
  random: Rand;
  fill(color: string, trace: () => void): void;
  line(width: number, trace: () => void, color?: string): void;
  /** Dot tone inside a shape. `level` 0 to 1 is how dark the grey is. */
  screen(level: number | ((x: number, y: number) => number), trace: () => void): void;
}

// ── Backgrounds ─────────────────────────────────────────────────────────────

/** Lines that rush towards one point. */
function focusLines({ ctx, w, action, random, fill, ink }: Desk, x: number, y: number, clear: number, color = ink) {
  const count = Math.round(mix(20, 110, action));
  const reach = Math.hypot(w, 1) + Math.hypot(x, y);
  fill(color, () => {
    for (let i = 0; i < 110; i++) {
      const [a, b, c] = [random(), random(), random()];
      if (i >= count) continue;
      const t = ((i + a * 0.8) / count) * TAU;
      const near = clear * mix(0.92, 1.5, b * b);
      const wide = mix(0.004, 0.026, c * c) * mix(0.8, 1.5, action);
      ctx.moveTo(x + Math.cos(t) * near * 1.25, y + Math.sin(t) * near);
      ctx.lineTo(x + Math.cos(t - wide) * reach, y + Math.sin(t - wide) * reach);
      ctx.lineTo(x + Math.cos(t + wide) * reach, y + Math.sin(t + wide) * reach);
    }
  });
}

/** Lines that all run one way. */
function speedLines({ ctx, w, action, random, fill, ink }: Desk, angle: number, color = ink, from = -0.8, to = 0.8) {
  const count = Math.round(mix(4, 46, action));
  ctx.save();
  ctx.rotate(angle);
  const half = (w + 1) * 0.62;
  fill(color, () => {
    for (let i = 0; i < 46; i++) {
      const [a, b, c, d] = [random(), random(), random(), random()];
      if (i >= count) continue;
      const y = mix(from, to, (i + a) / count);
      const wide = mix(0.002, 0.011, c * c) * mix(0.8, 1.4, action);
      const left = -half + b * half * 0.8;
      const right = d < 0.4 ? half : mix(left + 0.3, half, d);
      ctx.moveTo(left, y);
      ctx.lineTo(right, y - wide);
      ctx.lineTo(right, y + wide);
    }
  });
  ctx.restore();
}

function burst(ctx: Ctx, x: number, y: number, r: number, points: number, inner: number, rolls: readonly number[], stretch = 1) {
  for (let i = 0; i < points * 2; i++) {
    const a = ((i + (i % 2 ? 0 : (rolls[i % rolls.length] - 0.5) * 0.8)) / (points * 2)) * TAU;
    const far = i % 2 ? inner * mix(0.85, 1.1, rolls[(i * 3) % rolls.length]) : mix(0.72, 1.1, rolls[(i * 5 + 1) % rolls.length]);
    const [px, py] = [x + Math.cos(a) * r * far * stretch, y + Math.sin(a) * r * far];
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

// ── Scenes ──────────────────────────────────────────────────────────────────

interface Scene {
  /** Part that stays inside the panel */
  back(desk: Desk): void;
  /** Figure. It may break out of the frame. */
  front(desk: Desk): void;
  /** Panel is black instead of white */
  black?: boolean;
  /** Side on which the figure may leave the frame. A figure that is cut off by the frame stays inside on that side. */
  free?: 'up' | 'down' | 'all';
  /** Width that suits the drawing, in panel heights */
  wide: number;
}

/** One sharp eye that fills a wide panel. */
const eye: Scene = {
  wide: 1.55,
  back(desk) {
    const { ctx, w, screen, fill, ink } = desk;
    screen((_, y) => 0.12 + Math.max(0, -y) * 0.75, () => ctx.rect(-w, -0.6, w * 2, 1.2));
    speedLines(desk, 0.02, ink, 0.3, 0.6);
    // Hair over the brow
    fill(ink, () => {
      ctx.moveTo(-w, -0.7);
      for (let i = 0; i <= 7; i++) {
        const x = -w * 0.62 + (i / 7) * w * 1.3;
        ctx.lineTo(x - 0.05, -0.46);
        ctx.quadraticCurveTo(x + 0.07, -0.34, x + 0.02 + (i % 3) * 0.02, -0.2 - (i % 2) * 0.12);
        ctx.quadraticCurveTo(x + 0.12, -0.36, x + 0.13, -0.48);
      }
      ctx.lineTo(w, -0.7);
    });
  },
  front({ ctx, w, ink, paper, accent, shade, fill, line, screen }) {
    const s = Math.min(1.25, w / 1.45);
    ctx.save();
    ctx.scale(s, s);
    // White of the eye
    const white = () => {
      ctx.moveTo(-0.5, 0.08);
      ctx.bezierCurveTo(-0.3, -0.18, 0.12, -0.24, 0.5, -0.12);
      ctx.bezierCurveTo(0.42, 0.14, 0.18, 0.26, -0.08, 0.24);
      ctx.bezierCurveTo(-0.28, 0.22, -0.42, 0.16, -0.5, 0.08);
    };
    fill(paper, white);
    ctx.save();
    ctx.beginPath();
    white();
    ctx.clip();
    fill(ink, () => dot(ctx, 0.0, 0.0, 0.235));
    fill(accent, () => dot(ctx, 0.0, 0.0, 0.205));
    line(0.012, () => {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * TAU;
        ctx.moveTo(Math.cos(a) * 0.12, Math.sin(a) * 0.12);
        ctx.lineTo(Math.cos(a) * 0.19, Math.sin(a) * 0.19);
      }
    });
    fill(ink, () => dot(ctx, 0, 0, 0.098));
    fill(paper, () => {
      dot(ctx, -0.085, -0.07, 0.052);
      dot(ctx, 0.09, 0.09, 0.024);
    });
    screen(0.5, () => ctx.rect(-0.6, -0.3, 1.2, 0.2));
    ctx.restore();
    // Upper lid, lashes and brow
    fill(ink, () => {
      ctx.moveTo(-0.6, 0.18);
      ctx.bezierCurveTo(-0.36, -0.24, 0.1, -0.34, 0.64, -0.2);
      ctx.bezierCurveTo(0.12, -0.2, -0.26, -0.12, -0.6, 0.18);
      ctx.moveTo(0.42, -0.2);
      ctx.lineTo(0.66, -0.32);
      ctx.lineTo(0.54, -0.18);
      ctx.moveTo(-0.62, -0.18);
      ctx.bezierCurveTo(-0.34, -0.42, 0.24, -0.5, 0.7, -0.44);
      ctx.bezierCurveTo(0.26, -0.4, -0.2, -0.33, -0.62, -0.18);
      brush(ctx, [-0.24, 0.28], [0.1, 0.36], [0.44, 0.14], 0.022);
      brush(ctx, [-0.5, 0.14], [-0.56, 0.24], [-0.66, 0.26], 0.02);
      brush(ctx, [-0.42, 0.34], [-0.2, 0.42], [0.0, 0.42], 0.012);
    });
    fill(shade, () => undefined);
    ctx.restore();
  },
};

/** Clenched fist that comes straight at the reader. */
const fist: Scene = {
  free: 'up',
  wide: 1.05,
  back(desk) {
    focusLines(desk, 0.02, 0.0, 0.34);
  },
  front({ ctx, ink, paper, accent, fill, line, screen, w }) {
    const s = Math.min(0.95, w * 0.92);
    ctx.save();
    ctx.scale(s, s);
    const edge = 0.022;
    // Forearm behind, with a wrap
    fill(ink, () => poly(ctx, [[0.12, 0.2], [0.42, 0.02], [0.92, 0.52], [0.6, 0.86]]));
    fill(paper, () => poly(ctx, [[0.15, 0.21], [0.4, 0.06], [0.88, 0.53], [0.6, 0.81]]));
    screen(0.55, () => poly(ctx, [[0.15, 0.21], [0.24, 0.16], [0.7, 0.71], [0.6, 0.81]]));
    fill(accent, () => {
      for (let i = 0; i < 3; i++) {
        const t = 0.13 + i * 0.12;
        poly(ctx, [[0.17 + t * 0.95, 0.24 + t * 1.2], [0.42 + t, 0.08 + t], [0.42 + t + 0.075, 0.08 + t + 0.075], [0.17 + t * 0.95 + 0.07, 0.24 + t * 1.2 + 0.085]]);
      }
    });
    line(0.012, () => {
      for (let i = 0; i < 4; i++) {
        const t = 0.1 + i * 0.12;
        ctx.moveTo(0.16 + t * 0.95, 0.23 + t * 1.2);
        ctx.lineTo(0.42 + t, 0.07 + t);
      }
    });
    // Back of the hand, seen past the knuckles
    const hand = () => {
      ctx.moveTo(-0.36, -0.22);
      ctx.lineTo(-0.24, -0.4);
      ctx.quadraticCurveTo(0.1, -0.5, 0.4, -0.36);
      ctx.quadraticCurveTo(0.56, -0.16, 0.5, 0.08);
      ctx.lineTo(0.32, 0.26);
      ctx.closePath();
    };
    line(edge * 2, hand);
    fill(paper, hand);
    screen(0.42, () => {
      ctx.moveTo(0.4, -0.36);
      ctx.quadraticCurveTo(0.56, -0.16, 0.5, 0.08);
      ctx.lineTo(0.34, 0.22);
      ctx.lineTo(0.34, -0.14);
    });
    fill(ink, () => {
      for (let i = 0; i < 3; i++) brush(ctx, [-0.16 + i * 0.18, -0.28], [-0.14 + i * 0.18, -0.35], [-0.08 + i * 0.18, -0.4], 0.012);
    });
    // Four fingers curled in, each a rounded block with its knuckle on top
    for (let i = 3; i >= 0; i--) {
      const x = -0.44 + i * 0.2;
      const y = -0.27 + [0.05, -0.01, 0.0, 0.04][i];
      const [fw, fh] = [0.21, 0.46 - i * 0.03];
      const finger = () => ctx.roundRect(x, y, fw, fh, [0.085, 0.085, 0.06, 0.06]);
      line(edge * 2, finger);
      fill(paper, finger);
      screen(0.5, () => ctx.roundRect(x + 0.02, y + fh * 0.6, fw - 0.035, fh * 0.38, 0.05));
      fill(ink, () => {
        brush(ctx, [x + 0.05, y + 0.07], [x + fw / 2, y + 0.02], [x + fw - 0.05, y + 0.07], 0.014);
        brush(ctx, [x + 0.02, y + fh * 0.5], [x + fw / 2, y + fh * 0.53], [x + fw - 0.02, y + fh * 0.5], 0.012);
      });
    }
    // Thumb across them
    const thumb = () => {
      ctx.moveTo(0.44, 0.14);
      ctx.quadraticCurveTo(0.3, 0.36, 0.0, 0.34);
      ctx.quadraticCurveTo(-0.22, 0.34, -0.21, 0.23);
      ctx.quadraticCurveTo(-0.2, 0.11, -0.02, 0.12);
      ctx.quadraticCurveTo(0.2, 0.14, 0.34, -0.06);
      ctx.closePath();
    };
    line(edge * 2, thumb);
    fill(paper, thumb);
    line(0.012, () => {
      ctx.moveTo(-0.17, 0.17);
      ctx.quadraticCurveTo(-0.1, 0.23, -0.15, 0.3);
      ctx.moveTo(0.1, 0.17);
      ctx.quadraticCurveTo(0.15, 0.22, 0.13, 0.28);
    });
    ctx.restore();
  },
};

/** Legs at full run, seen from the side, with dust behind. */
const runner: Scene = {
  free: 'down',
  wide: 1.45,
  back(desk) {
    const { ctx, w, screen, fill, ink, paper, random } = desk;
    screen((_, y) => 0.1 + Math.max(0, 0.3 - y) * 0.5, () => ctx.rect(-w, -0.6, w * 2, 0.98));
    speedLines(desk, 0, ink, -0.5, 0.36);
    fill(paper, () => ctx.rect(-w, 0.37, w * 2, 0.3));
    fill(ink, () => {
      ctx.rect(-w, 0.37, w * 2, 0.014);
      for (let i = 0; i < 9; i++) brush(ctx, [-w * 0.6 + i * 0.2 + random() * 0.1, 0.42 + random() * 0.06], [-w * 0.6 + i * 0.2 + 0.1, 0.43], [-w * 0.6 + i * 0.2 + 0.26, 0.43 + random() * 0.05], 0.01);
    });
  },
  front({ ctx, w, ink, paper, accent, fill, line, screen }) {
    const s = Math.min(1.02, w * 0.86);
    ctx.save();
    ctx.translate(0.02, 0.02);
    ctx.scale(s, s);
    const part = (color: string, trace: () => void) => {
      line(0.036, trace);
      fill(color, trace);
    };
    // Dust
    part(paper, () => {
      for (const [x, y, r] of [[-0.56, 0.32, 0.07], [-0.46, 0.27, 0.09], [-0.36, 0.33, 0.06], [-0.66, 0.35, 0.05]]) dot(ctx, x, y, r);
    });
    // Rear leg, kicked back
    part(paper, () => {
      ctx.moveTo(-0.04, -0.4);
      ctx.quadraticCurveTo(-0.16, -0.2, -0.26, -0.03);
      ctx.quadraticCurveTo(-0.38, -0.02, -0.52, -0.09);
      ctx.lineTo(-0.56, 0.02);
      ctx.quadraticCurveTo(-0.36, 0.13, -0.18, 0.09);
      ctx.quadraticCurveTo(0.02, -0.08, 0.12, -0.3);
      ctx.closePath();
    });
    screen(0.6, () => {
      ctx.moveTo(-0.04, -0.4);
      ctx.quadraticCurveTo(-0.16, -0.2, -0.26, -0.03);
      ctx.quadraticCurveTo(-0.38, -0.02, -0.52, -0.09);
      ctx.lineTo(-0.56, 0.02);
      ctx.quadraticCurveTo(-0.36, 0.13, -0.18, 0.09);
      ctx.quadraticCurveTo(0.02, -0.08, 0.12, -0.3);
      ctx.closePath();
    });
    // Rear shoe with the sole to the reader
    ctx.save();
    ctx.translate(-0.57, -0.08);
    ctx.rotate(1.95);
    shoe(ctx, part, fill, ink, paper, accent);
    ctx.restore();
    // Front leg, knee up and foot about to land
    part(paper, () => {
      ctx.moveTo(-0.06, -0.42);
      ctx.quadraticCurveTo(0.1, -0.36, 0.3, -0.2);
      ctx.quadraticCurveTo(0.4, -0.12, 0.36, 0.0);
      ctx.quadraticCurveTo(0.34, 0.12, 0.42, 0.24);
      ctx.lineTo(0.32, 0.3);
      ctx.quadraticCurveTo(0.2, 0.14, 0.2, -0.02);
      ctx.quadraticCurveTo(0.08, -0.06, -0.1, -0.14);
      ctx.closePath();
    });
    fill(ink, () => {
      // Shorts
      ctx.moveTo(-0.2, -0.56);
      ctx.lineTo(0.16, -0.56);
      ctx.quadraticCurveTo(0.22, -0.4, 0.28, -0.26);
      ctx.lineTo(0.13, -0.05);
      ctx.quadraticCurveTo(0.02, -0.12, -0.02, -0.15);
      ctx.lineTo(-0.15, -0.09);
      ctx.lineTo(-0.23, -0.2);
      ctx.quadraticCurveTo(-0.22, -0.4, -0.2, -0.56);
      brush(ctx, [0.3, -0.08], [0.26, 0.02], [0.3, 0.1], 0.014);
    });
    fill(accent, () => {
      brush(ctx, [0.12, -0.5], [0.16, -0.34], [0.22, -0.2], 0.035);
    });
    ctx.save();
    ctx.translate(0.36, 0.28);
    ctx.rotate(-0.16);
    shoe(ctx, part, fill, ink, paper, accent);
    ctx.restore();
    ctx.restore();
  },
};

function shoe(ctx: Ctx, part: (color: string, trace: () => void) => void, fill: Desk['fill'], ink: string, paper: string, accent: string) {
  part(paper, () => {
    ctx.moveTo(-0.09, 0.09);
    ctx.lineTo(0.24, 0.09);
    ctx.quadraticCurveTo(0.27, 0.13, 0.22, 0.14);
    ctx.lineTo(-0.08, 0.14);
    ctx.closePath();
  });
  part(accent, () => {
    ctx.moveTo(-0.08, -0.05);
    ctx.quadraticCurveTo(-0.01, -0.01, 0.06, -0.05);
    ctx.quadraticCurveTo(0.1, 0.03, 0.2, 0.03);
    ctx.quadraticCurveTo(0.26, 0.06, 0.24, 0.1);
    ctx.lineTo(-0.09, 0.1);
    ctx.quadraticCurveTo(-0.11, 0.02, -0.08, -0.05);
  });
  fill(ink, () => {
    for (let i = 0; i < 3; i++) brush(ctx, [0.03 + i * 0.045, 0.02 + i * 0.012], [0.06 + i * 0.045, -0.01 + i * 0.012], [0.09 + i * 0.045, 0.0 + i * 0.016], 0.008);
  });
}

/** Hero on a roof edge, seen from behind, with a cape in the wind. */
const cape: Scene = {
  wide: 0.95,
  back(desk) {
    const { ctx, w, screen, fill, ink, paper, random } = desk;
    screen((_, y) => 0.75 - (y + 0.5) * 0.85, () => ctx.rect(-w, -0.6, w * 2, 1.2));
    fill(paper, () => dot(ctx, -w * 0.18, -0.12, 0.27));
    fill(ink, () => {
      let x = -w * 0.6;
      while (x < w * 0.6) {
        const wide = mix(0.07, 0.17, random());
        ctx.rect(x, mix(0.2, 0.38, random()), wide, 0.5);
        x += wide;
      }
    });
    fill(paper, () => {
      for (let i = 0; i < 16; i++) ctx.rect(mix(-w * 0.5, w * 0.5, random()), mix(0.4, 0.48, random()), 0.016, 0.02);
    });
  },
  front({ ctx, w, ink, paper, accent, fill, line, screen }) {
    ctx.save();
    ctx.translate(-Math.min(0.1, w * 0.08), 0.05);
    ctx.scale(1.02, 1.02);
    // Cape
    const cloth = () => {
      ctx.moveTo(-0.07, -0.23);
      ctx.bezierCurveTo(-0.13, -0.08, -0.18, 0.1, -0.16, 0.26);
      ctx.quadraticCurveTo(-0.04, 0.18, 0.05, 0.27);
      ctx.quadraticCurveTo(0.18, 0.36, 0.27, 0.2);
      ctx.quadraticCurveTo(0.42, 0.28, 0.48, 0.09);
      ctx.quadraticCurveTo(0.6, 0.11, 0.66, -0.06);
      ctx.bezierCurveTo(0.48, 0.02, 0.34, -0.14, 0.09, -0.24);
      ctx.closePath();
    };
    // Ledge, legs and boots
    line(0.03, () => ctx.rect(-0.34, 0.4, 0.62, 0.3));
    fill(paper, () => ctx.rect(-0.34, 0.4, 0.62, 0.3));
    line(0.016, () => {
      ctx.moveTo(-0.34, 0.44);
      ctx.lineTo(0.28, 0.44);
    });
    fill(ink, () => {
      poly(ctx, [[-0.08, 0.1], [0.0, 0.1], [-0.04, 0.4], [-0.15, 0.4]]);
      poly(ctx, [[0.0, 0.1], [0.09, 0.1], [0.15, 0.4], [0.04, 0.4]]);
    });
    line(0.034, cloth);
    fill(accent, cloth);
    ctx.save();
    ctx.beginPath();
    cloth();
    ctx.clip();
    fill(ink, () => {
      brush(ctx, [-0.02, -0.2], [0.02, 0.1], [0.02, 0.4], 0.05);
      brush(ctx, [0.04, -0.2], [0.16, 0.06], [0.24, 0.36], 0.05);
      brush(ctx, [0.06, -0.2], [0.3, 0.02], [0.44, 0.26], 0.05);
      brush(ctx, [0.08, -0.22], [0.36, -0.04], [0.62, 0.08], 0.03);
    });
    screen(0.35, () => {
      brush(ctx, [-0.05, -0.2], [-0.08, 0.1], [-0.06, 0.4], 0.05);
      brush(ctx, [0.0, -0.2], [0.09, 0.08], [0.13, 0.4], 0.05);
    });
    ctx.restore();
    // Neck and ears, shoulders and collar, then the hair
    line(0.02, () => ctx.rect(-0.045, -0.32, 0.09, 0.1));
    fill(paper, () => {
      ctx.rect(-0.045, -0.32, 0.09, 0.1);
      dot(ctx, -0.105, -0.35, 0.026);
      dot(ctx, 0.105, -0.35, 0.026);
    });
    line(0.016, () => {
      dot(ctx, -0.105, -0.35, 0.026);
      dot(ctx, 0.105, -0.35, 0.026);
    });
    fill(ink, () => {
      ctx.moveTo(-0.17, -0.18);
      ctx.quadraticCurveTo(-0.13, -0.27, -0.06, -0.28);
      ctx.quadraticCurveTo(0, -0.24, 0.06, -0.28);
      ctx.quadraticCurveTo(0.14, -0.27, 0.18, -0.18);
      ctx.quadraticCurveTo(0, -0.12, -0.17, -0.18);
      ctx.moveTo(-0.05, -0.285);
      for (const [x, y] of [[-0.1, -0.34], [-0.16, -0.4], [-0.12, -0.42], [-0.18, -0.5], [-0.09, -0.49], [-0.09, -0.57], [-0.01, -0.52], [0.05, -0.59], [0.07, -0.51], [0.17, -0.53], [0.12, -0.45], [0.18, -0.42], [0.1, -0.34], [0.05, -0.285], [0.0, -0.31]]) ctx.lineTo(x, y);
      ctx.closePath();
    });
    fill(paper, () => {
      brush(ctx, [-0.08, -0.44], [0.0, -0.49], [0.07, -0.46], 0.014);
      brush(ctx, [-0.05, -0.4], [0.01, -0.42], [0.06, -0.41], 0.008);
    });
    ctx.restore();
  },
};

/** A dark figure of which only the eyes and the rim of light can be seen. */
const glare: Scene = {
  black: true,
  wide: 0.9,
  back(desk) {
    const { ctx, w, screen, fill, paper } = desk;
    fill(paper, () => {
      ctx.moveTo(-w, -0.7);
      ctx.lineTo(w, -0.7);
      ctx.lineTo(w, 0.1);
      ctx.lineTo(0.0, 0.3);
      ctx.lineTo(-w, 0.1);
    });
    screen((_, y) => 0.2 + (y + 0.5) * 0.9, () => ctx.rect(-w, -0.7, w * 2, 1.2));
    focusLines(desk, 0, 0.02, 0.4);
  },
  front({ ctx, w, ink, paper, accent, fill, line }) {
    const s = Math.min(1.1, w * 1.12);
    ctx.save();
    ctx.scale(s, s);
    const figure = () => {
      ctx.moveTo(-0.62, 0.72);
      ctx.quadraticCurveTo(-0.58, 0.34, -0.2, 0.3);
      for (const [x, y] of [[-0.27, 0.14], [-0.4, 0.16], [-0.31, 0.02], [-0.46, -0.04], [-0.31, -0.12], [-0.42, -0.28], [-0.24, -0.25], [-0.24, -0.44], [-0.09, -0.32], [0.0, -0.5], [0.09, -0.32], [0.24, -0.44], [0.24, -0.25], [0.42, -0.28], [0.31, -0.12], [0.46, -0.04], [0.31, 0.02], [0.4, 0.16], [0.27, 0.14], [0.2, 0.3]]) ctx.lineTo(x, y);
      ctx.quadraticCurveTo(0.58, 0.34, 0.62, 0.72);
      ctx.closePath();
    };
    line(0.045, figure, paper);
    fill(ink, figure);
    for (const side of [-1, 1]) {
      const lens = () => {
        ctx.moveTo(side * 0.045, 0.05);
        ctx.lineTo(side * 0.25, -0.05);
        ctx.quadraticCurveTo(side * 0.22, 0.07, side * 0.1, 0.075);
        ctx.closePath();
      };
      fill(accent, lens);
      line(0.012, lens, paper);
      fill(paper, () => dot(ctx, side * 0.135, 0.028, 0.02));
      // Rim of light on the jaw and the shoulder
      fill(paper, () => {
        brush(ctx, [side * 0.22, 0.12], [side * 0.2, 0.22], [side * 0.08, 0.27], 0.012);
        brush(ctx, [side * 0.26, 0.36], [side * 0.46, 0.38], [side * 0.54, 0.56], 0.018);
      });
    }
    fill(paper, () => {
      brush(ctx, [-0.1, 0.175], [0.0, 0.155], [0.1, 0.175], 0.01);
      brush(ctx, [-0.14, -0.2], [-0.12, -0.1], [-0.05, -0.02], 0.01);
      brush(ctx, [0.12, -0.22], [0.1, -0.1], [0.05, -0.02], 0.01);
    });
    ctx.restore();
  },
};

/** Ground that breaks open under a blow. */
const crack: Scene = {
  wide: 1.45,
  back(desk) {
    const { ctx, w, screen, fill, ink, paper, accent, random, action } = desk;
    screen(0.22, () => ctx.rect(-w, -0.6, w * 2, 1.2));
    const [x, y] = [mix(-0.12, 0.12, random()) * w, 0.12];
    speedLines(desk, Math.PI / 2, ink, -0.9, 0.9);
    // Slabs that stand up round the middle
    for (let i = 0; i < 11; i++) {
      const [a, b, c] = [random(), random(), random()];
      const t = Math.PI + (i / 10) * Math.PI;
      const [px, py] = [x + Math.cos(t) * w * 0.44, y + 0.1 + Math.sin(t) * 0.24];
      const [sw, sh] = [mix(0.09, 0.16, a), mix(0.1, 0.26, b) * mix(0.8, 1.25, action)];
      const lean = Math.cos(t) * mix(0.08, 0.16, c);
      const slab: Pt[] = [[px - sw, py + 0.05], [px - sw * 0.7 + lean, py - sh], [px + sw * 0.5 + lean, py - sh * 1.15], [px + sw, py + 0.05]];
      const side: Pt[] = [slab[2], [slab[2][0] + 0.06, slab[2][1] + 0.05], [px + sw + 0.07, py + 0.06], slab[3]];
      desk.line(0.026, () => {
        poly(ctx, slab);
        poly(ctx, side);
      });
      fill(paper, () => poly(ctx, slab));
      fill(ink, () => poly(ctx, side));
      screen(0.5, () => poly(ctx, [slab[0], slab[1], [px - sw * 0.2 + lean * 0.4, py - sh * 0.5], [px - sw * 0.2, py + 0.05]]));
    }
    fill(paper, () => ctx.ellipse(x, y + 0.34, w * 0.66, 0.44, 0, 0, TAU));
    screen((px, py) => 0.75 - Math.hypot((px - x) / w, (py - y - 0.2) * 1.2) * 1.5, () => ctx.ellipse(x, y + 0.34, w * 0.66, 0.44, 0, 0, TAU));
    // Cracks
    fill(ink, () => {
      for (let i = 0; i < 13; i++) {
        const t = ((i + random() * 0.7) / 13) * TAU;
        let [px, py, a, wide] = [x, y + 0.17, t, 0.032];
        const left: Pt[] = [];
        const right: Pt[] = [];
        for (let k = 0; k < 5; k++) {
          const [nx, ny] = [-Math.sin(a) * wide, Math.cos(a) * wide * 0.7];
          left.push([px + nx, py + ny]);
          right.unshift([px - nx, py - ny]);
          a = t + (random() - 0.5) * 1.3;
          const step = mix(0.09, 0.16, random()) * (0.6 + w * 0.3);
          px += Math.cos(a) * step;
          py += Math.sin(a) * step * 0.62;
          wide *= 0.68;
        }
        poly(ctx, [...left, [px, py], ...right]);
      }
      ctx.ellipse(x, y + 0.17, 0.12, 0.06, 0, 0, TAU);
    });
    const rolls = Array.from({ length: 23 }, random);
    fill(accent, () => burst(ctx, x, y + 0.1, 0.23, 11, 0.42, rolls, 1.3));
    desk.line(0.018, () => burst(ctx, x, y + 0.1, 0.23, 11, 0.42, rolls, 1.3));
    fill(paper, () => burst(ctx, x, y + 0.1, 0.12, 9, 0.5, rolls, 1.3));
  },
  front({ ctx, w, ink, paper, fill, line, random }) {
    // Stones in the air
    for (let i = 0; i < 9; i++) {
      const [a, b, c, d] = [random(), random(), random(), random()];
      const [x, y, r] = [mix(-w * 0.46, w * 0.46, (i + a) / 9), mix(-0.42, -0.06, b), mix(0.022, 0.062, c)];
      const stone: Pt[] = Array.from({ length: 6 }, (_, k) => [x + Math.cos((k / 6) * TAU + d * 3) * r * (k % 2 ? 0.8 : 1.15), y + Math.sin((k / 6) * TAU + d * 3) * r]);
      line(0.018, () => poly(ctx, stone));
      fill(paper, () => poly(ctx, stone));
      fill(ink, () => poly(ctx, [stone[0], stone[1], stone[2], [x, y]]));
    }
  },
};

/** Impact: a big star flash with rings. */
const impact: Scene = {
  black: true,
  free: 'all',
  wide: 0.95,
  back(desk) {
    const { paper } = desk;
    focusLines(desk, 0, 0, 0.36, paper);
  },
  front({ ctx, w, ink, paper, accent, fill, line, screen, random }) {
    const rolls = Array.from({ length: 31 }, random);
    const stretch = Math.min(1.5, Math.max(0.8, w * 0.95));
    const s = Math.min(0.52, w * 0.52);
    ctx.save();
    ctx.rotate(-0.12);
    line(0.05, () => burst(ctx, 0, 0, s, 15, 0.56, rolls, stretch));
    fill(paper, () => burst(ctx, 0, 0, s, 15, 0.56, rolls, stretch));
    screen(0.4, () => burst(ctx, 0.012, 0.012, s * 0.84, 15, 0.58, rolls, stretch));
    line(0.02, () => burst(ctx, 0, 0, s * 0.68, 13, 0.56, rolls.slice(7), stretch));
    fill(accent, () => burst(ctx, 0, 0, s * 0.68, 13, 0.56, rolls.slice(7), stretch));
    line(0.014, () => burst(ctx, 0, 0, s * 0.36, 9, 0.52, rolls.slice(3), stretch));
    fill(paper, () => burst(ctx, 0, 0, s * 0.36, 9, 0.52, rolls.slice(3), stretch));
    ctx.restore();
  },
};

/** Blade drawn across the panel with one long flash. */
const slash: Scene = {
  black: true,
  free: 'all',
  wide: 1.35,
  back(desk) {
    const { ctx, w, fill, paper, accent, random } = desk;
    speedLines(desk, -0.5, paper, -0.8, 0.8);
    ctx.save();
    ctx.rotate(-0.5);
    fill(accent, () => {
      ctx.moveTo(-w, 0.12);
      ctx.quadraticCurveTo(0, -0.12, w, -0.02);
      ctx.quadraticCurveTo(0, 0.16, -w, 0.12);
    });
    fill(paper, () => {
      ctx.moveTo(-w, 0.115);
      ctx.quadraticCurveTo(0, -0.05, w, -0.015);
      ctx.quadraticCurveTo(0, 0.07, -w, 0.115);
      for (let i = 0; i < 12; i++) {
        const [x, y, r] = [mix(-w * 0.6, w * 0.6, random()), mix(-0.26, 0.26, random()), mix(0.006, 0.02, random())];
        poly(ctx, [[x - r * 3, y], [x, y - r], [x + r * 3, y], [x, y + r]]);
      }
    });
    ctx.restore();
  },
  front({ ctx, ink, paper, accent, fill, line }) {
    ctx.save();
    ctx.rotate(-0.5);
    ctx.translate(-0.1, 0.1);
    // Sword
    const blade = () => {
      ctx.moveTo(-0.14, -0.045);
      ctx.quadraticCurveTo(0.3, -0.07, 0.72, -0.14);
      ctx.quadraticCurveTo(0.6, -0.02, 0.4, 0.015);
      ctx.quadraticCurveTo(0.12, 0.05, -0.14, 0.045);
      ctx.closePath();
    };
    line(0.034, blade);
    fill(paper, blade);
    fill(ink, () => {
      ctx.moveTo(-0.14, 0.012);
      ctx.quadraticCurveTo(0.24, 0.0, 0.62, -0.06);
      ctx.quadraticCurveTo(0.24, 0.04, -0.14, 0.03);
    });
    line(0.034, () => ctx.roundRect(-0.52, -0.036, 0.36, 0.072, 0.03));
    fill(ink, () => ctx.roundRect(-0.52, -0.036, 0.36, 0.072, 0.03));
    fill(paper, () => {
      for (let i = 0; i < 5; i++) poly(ctx, [[-0.47 + i * 0.062, 0], [-0.445 + i * 0.062, -0.026], [-0.42 + i * 0.062, 0], [-0.445 + i * 0.062, 0.026]]);
    });
    line(0.034, () => ctx.roundRect(-0.18, -0.11, 0.05, 0.22, 0.02));
    fill(accent, () => ctx.roundRect(-0.18, -0.11, 0.05, 0.22, 0.02));
    ctx.restore();
  },
};

/** Face in profile, mouth open in a shout. */
const shout: Scene = {
  free: 'up',
  wide: 1.1,
  back(desk) {
    const { ctx, w, screen } = desk;
    screen((x) => 0.1 + Math.max(0, 0.5 - x / w) * 0.5, () => ctx.rect(-w, -0.6, w * 2, 1.2));
    focusLines(desk, 0.24, 0.12, 0.4);
  },
  front({ ctx, w, ink, paper, accent, shade, fill, line, screen }) {
    const s = Math.min(1.06, w * 1.02);
    ctx.save();
    ctx.translate(-0.06, 0.02);
    ctx.scale(s, s);
    const face = () => {
      ctx.moveTo(-0.24, -0.34);
      ctx.quadraticCurveTo(0.1, -0.42, 0.17, -0.2);
      ctx.lineTo(0.18, -0.1);
      ctx.lineTo(0.31, 0.02);
      ctx.quadraticCurveTo(0.3, 0.06, 0.22, 0.06);
      ctx.lineTo(0.25, 0.11);
      ctx.lineTo(0.08, 0.16);
      ctx.lineTo(0.1, 0.3);
      ctx.lineTo(0.2, 0.34);
      ctx.quadraticCurveTo(0.21, 0.45, 0.1, 0.47);
      ctx.quadraticCurveTo(-0.08, 0.46, -0.2, 0.32);
      ctx.lineTo(-0.2, 0.62);
      ctx.lineTo(-0.5, 0.62);
      ctx.lineTo(-0.44, 0.1);
      ctx.closePath();
    };
    line(0.04, face);
    fill(paper, face);
    ctx.save();
    ctx.beginPath();
    face();
    ctx.clip();
    screen(0.5, () => {
      ctx.moveTo(-0.6, 0.7);
      ctx.lineTo(-0.6, 0.0);
      ctx.lineTo(-0.24, 0.08);
      ctx.quadraticCurveTo(-0.1, 0.36, 0.14, 0.42);
      ctx.lineTo(0.1, 0.7);
    });
    ctx.restore();
    // Inside of the mouth
    fill(ink, () => poly(ctx, [[0.25, 0.11], [-0.06, 0.15], [-0.03, 0.3], [0.2, 0.34], [0.12, 0.24]]));
    fill(paper, () => {
      poly(ctx, [[0.24, 0.112], [0.07, 0.135], [0.09, 0.175], [0.2, 0.15]]);
      poly(ctx, [[0.18, 0.335], [0.05, 0.31], [0.07, 0.28], [0.15, 0.3]]);
    });
    fill(accent, () => ctx.ellipse(0.03, 0.27, 0.06, 0.026, 0.2, 0, TAU));
    // Eye and brow
    fill(paper, () => poly(ctx, [[0.0, -0.14], [0.15, -0.14], [0.12, -0.03], [0.03, -0.05]]));
    fill(ink, () => {
      ctx.ellipse(0.105, -0.085, 0.022, 0.045, 0, 0, TAU);
      ctx.moveTo(-0.05, -0.17);
      ctx.lineTo(0.175, -0.12);
      ctx.lineTo(0.0, -0.13);
      ctx.moveTo(-0.08, -0.27);
      ctx.quadraticCurveTo(0.06, -0.25, 0.18, -0.15);
      ctx.quadraticCurveTo(0.05, -0.2, -0.08, -0.27);
      brush(ctx, [0.02, -0.03], [0.08, -0.0], [0.13, -0.02], 0.01);
      brush(ctx, [-0.02, 0.06], [0.04, 0.1], [0.05, 0.16], 0.012);
    });
    // Ear
    line(0.02, () => {
      ctx.moveTo(-0.2, -0.04);
      ctx.bezierCurveTo(-0.32, -0.16, -0.36, 0.04, -0.22, 0.1);
      ctx.moveTo(-0.22, -0.01);
      ctx.quadraticCurveTo(-0.28, 0.0, -0.24, 0.05);
    });
    // Hair blown back
    fill(ink, () => {
      ctx.moveTo(0.18, -0.2);
      for (const [x, y] of [[0.1, -0.18], [0.12, -0.27], [0.0, -0.2], [0.0, -0.29], [-0.1, -0.16], [-0.12, -0.25], [-0.18, -0.08], [-0.26, -0.12], [-0.3, 0.12], [-0.38, 0.02], [-0.42, 0.2], [-0.64, 0.16], [-0.5, 0.04], [-0.76, -0.02], [-0.54, -0.12], [-0.78, -0.24], [-0.5, -0.26], [-0.64, -0.42], [-0.36, -0.36], [-0.4, -0.52], [-0.16, -0.42], [-0.1, -0.54], [0.06, -0.4], [0.18, -0.44]]) ctx.lineTo(x, y);
      ctx.closePath();
    });
    fill(shade, () => {
      brush(ctx, [-0.14, -0.34], [-0.36, -0.28], [-0.56, -0.3], 0.02);
      brush(ctx, [-0.12, -0.28], [-0.36, -0.16], [-0.6, -0.06], 0.02);
      brush(ctx, [0.04, -0.34], [0.0, -0.4], [-0.1, -0.42], 0.014);
    });
    fill(accent, () => {
      // Headband with two loose ends
      ctx.moveTo(0.16, -0.24);
      ctx.quadraticCurveTo(-0.1, -0.3, -0.34, -0.18);
      ctx.lineTo(-0.33, -0.12);
      ctx.quadraticCurveTo(-0.08, -0.24, 0.17, -0.17);
    });
    ctx.restore();
  },
};

/** A jump against the sky, arms and legs spread, seen from below. */
const leap: Scene = {
  free: 'all',
  wide: 1.2,
  back(desk) {
    const { ctx, w, screen, fill, paper } = desk;
    screen((_, y) => 0.12 + (0.5 - y) * 0.4, () => ctx.rect(-w, -0.6, w * 2, 1.2));
    fill(paper, () => {
      for (const [x, y, r] of [[-0.42, 0.38, 0.17], [-0.24, 0.45, 0.15], [0.3, 0.42, 0.18], [0.48, 0.46, 0.14], [0.05, 0.52, 0.13]]) dot(ctx, x * w, y, r);
    });
    speedLines(desk, -1.1, undefined, -0.8, 0.8);
  },
  front({ ctx, w, ink, paper, accent, fill, line }) {
    const s = Math.min(1, w * 0.95);
    ctx.save();
    ctx.scale(s, s);
    ctx.rotate(-0.15);
    // Limbs as fat brush strokes with a white rim
    const limb = (width: number, points: readonly Pt[]) => {
      const trace = () => {
        ctx.moveTo(...points[0]);
        ctx.quadraticCurveTo(...points[1], ...points[2]);
      };
      line(width + 0.045, trace, paper);
      line(width, trace);
    };
    const scarf = () => {
      ctx.moveTo(-0.02, -0.2);
      ctx.bezierCurveTo(-0.2, -0.34, -0.36, -0.14, -0.62, -0.3);
      ctx.lineTo(-0.56, -0.17);
      ctx.bezierCurveTo(-0.36, -0.04, -0.2, -0.2, 0.0, -0.13);
      ctx.closePath();
    };
    limb(0.085, [[0.05, -0.12], [0.28, -0.1], [0.34, -0.38]]);
    limb(0.085, [[-0.05, -0.1], [-0.24, 0.0], [-0.36, -0.14]]);
    limb(0.11, [[0.05, 0.12], [0.32, 0.02], [0.36, 0.3]]);
    limb(0.11, [[-0.04, 0.12], [-0.1, 0.32], [-0.4, 0.3]]);
    line(0.03, () => poly(ctx, [[-0.11, -0.16], [0.13, -0.17], [0.09, 0.16], [-0.08, 0.16]]), paper);
    fill(ink, () => poly(ctx, [[-0.11, -0.16], [0.13, -0.17], [0.09, 0.16], [-0.08, 0.16]]));
    line(0.034, scarf);
    fill(accent, scarf);
    const head = () => {
      ctx.moveTo(-0.07, -0.2);
      for (const [x, y] of [[-0.14, -0.26], [-0.09, -0.29], [-0.15, -0.37], [-0.06, -0.37], [-0.05, -0.46], [0.02, -0.4], [0.09, -0.46], [0.09, -0.37], [0.17, -0.34], [0.12, -0.27], [0.09, -0.19]]) ctx.lineTo(x, y);
      ctx.closePath();
    };
    line(0.03, head, paper);
    fill(ink, head);
    fill(paper, () => {
      ctx.moveTo(-0.02, -0.29);
      ctx.lineTo(0.09, -0.3);
      ctx.quadraticCurveTo(0.09, -0.2, 0.03, -0.19);
      ctx.quadraticCurveTo(-0.03, -0.21, -0.02, -0.29);
    });
    fill(ink, () => {
      poly(ctx, [[0.0, -0.275], [0.035, -0.26], [0.0, -0.255]]);
      poly(ctx, [[0.085, -0.28], [0.05, -0.26], [0.085, -0.255]]);
    });
    fill(paper, () => {
      dot(ctx, 0.345, -0.4, 0.05);
      dot(ctx, -0.38, -0.17, 0.048);
    });
    line(0.02, () => {
      dot(ctx, 0.345, -0.4, 0.05);
      dot(ctx, -0.38, -0.17, 0.048);
    });
    fill(accent, () => {
      poly(ctx, [[0.29, 0.28], [0.43, 0.26], [0.52, 0.36], [0.3, 0.37]]);
      poly(ctx, [[-0.38, 0.23], [-0.37, 0.37], [-0.48, 0.42], [-0.5, 0.23]]);
    });
    line(0.02, () => {
      poly(ctx, [[0.29, 0.28], [0.43, 0.26], [0.52, 0.36], [0.3, 0.37]]);
      poly(ctx, [[-0.38, 0.23], [-0.37, 0.37], [-0.48, 0.42], [-0.5, 0.23]]);
    });
    ctx.restore();
  },
};

const WIDE: readonly Scene[] = [eye, runner, slash, crack, leap];
const NARROW: readonly Scene[] = [fist, impact, shout, cape, glare];

// scheme-mode: semantic — the ends of the lightness range for paper and ink, a mix of both for the dot tone, one foreground as the only accent
export const mangaActionPanels: PatternGenerator = {
  name: 'manga-action-panels',
  displayName: 'Manga Action Panels',
  description:
    'Slanted comic panels full of action: a sharp eye, a clenched fist, running feet, a blade, a cape in the wind, cracked ground and an impact burst, with speed lines, dot tones and one accent colour. Manga, shonen, no words.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const panelSize = getParam(options, paramDefs, 'panelSize');
    const action = getParam(options, paramDefs, 'action');
    const tone = getParam(options, paramDefs, 'tone');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [paper, ink] = night ? [strongest, bg] : [bg, strongest];
    // One accent for the whole page: the most colourful foreground that shows on both paper and ink.
    const pool = [...new Set(fgColors)].filter((color) => color !== paper && color !== ink && contrastRatio(color, paper) >= 1.35 && contrastRatio(color, ink) >= 1.6);
    const pick = whole();
    const accent = pool.length ? pool[Math.floor(pick * pool.length)] : lerpColor(paper, ink, 0.42);
    const grey = lerpColor(paper, ink, night ? 0.72 : 0.78);

    const unit = Math.min(width, height) / granularity;
    // Panels shrink more slowly once they get small, so the drawings stay readable.
    const size = ROW * panelSize * Math.hypot(unit, 170);
    const px = 1 / size;
    const gutter = 0.045;
    const [slideX, slideY, firstKind, lean] = [whole(), whole(), Math.floor(whole() * 97), mix(-0.12, 0.12, whole())];
    const visible = pictureTest(options, { unit: size });
    const shuffled = (list: readonly Scene[]) => list.map((scene) => ({ scene, roll: whole() })).sort((p, q) => p.roll - q.roll);
    const narrow = shuffled(NARROW);
    /** Wide and narrow drawings by turns, in an order of this seed's own */
    const scenes = shuffled(WIDE).flatMap(({ scene }, i) => [scene, narrow[i].scene]);

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    const pitch = Math.max(3, mix(0.036, 0.024, tone) * size);

    const half = Math.hypot(width, height) / 2 / size;
    const rows = Math.ceil(half) + 2;
    /** A row holds strips of four panels, `STRIP` wide in all. */
    const STRIP = 4.7;
    const strips = Math.ceil(half / STRIP) + 2;
    /** Three steps a row keep the same drawing away from the rows next to it. */
    const sceneAt = (row: number, strip: number, slot: number) => scenes[(((strip * 4 + slot + row * 3 + firstKind) % scenes.length) + scenes.length) % scenes.length];

    interface Panel {
      corners: Pt[];
      x: number;
      y: number;
      w: number;
      h: number;
      scene: Scene;
      row: number;
      col: number;
      slot: number;
    }
    const panels: Panel[] = [];
    for (let row = -rows; row <= rows; row++) {
      const shift = placeOf(0, row)() * 0.16;
      for (let strip = -strips; strip <= strips; strip++) {
        const cuts = (at: number) => {
          const rolls = Array.from({ length: 8 }, placeOf(1, row, at));
          const widths = Array.from({ length: 4 }, (_, slot) => sceneAt(row, at, slot).wide * mix(0.9, 1.12, rolls[slot]));
          const sum = widths.reduce((total, w) => total + w, 0);
          return { widths: widths.map((w) => (w / sum) * STRIP), slants: rolls.slice(4).map((roll, i) => (i % 2 ? 1 : -1) * mix(0.06, 0.2, roll) * mix(0.3, 1.5, action)) };
        };
        const { widths, slants } = cuts(strip);
        const after = cuts(strip + 1).slants[0];
        let x = (strip + shift + slideX * 0.5 - 0.5) * STRIP;
        widths.forEach((w, slot) => {
          const [s0, s1] = [slants[slot], slot + 1 < widths.length ? slants[slot + 1] : after];
          const y = row + slideY - 0.5;
          // The edges between the rows tilt a little, the same for a whole row.
          const tilt = (at: number, edge: number) => at * (((edge % 2) + 2) % 2 ? 0.035 : -0.035) * (1 + lean);
          const g = gutter / 2;
          const corners: Pt[] = [
            [x + s0 / 2 + g, y - 0.5 + g + tilt(x, row)],
            [x + w + s1 / 2 - g, y - 0.5 + g + tilt(x + w, row)],
            [x + w - s1 / 2 - g, y + 0.5 - g + tilt(x + w, row + 1)],
            [x - s0 / 2 + g, y + 0.5 - g + tilt(x, row + 1)],
          ];
          const cx = corners.reduce((sum, [px0]) => sum + px0, 0) / 4;
          const cy = corners.reduce((sum, [, py0]) => sum + py0, 0) / 4;
          const scene = sceneAt(row, strip, slot);
          if (visible(cx, cy, w * 0.75 + 0.5)) panels.push({ corners, x: cx, y: cy, w, h: 1, scene, row, col: strip, slot });
          x += w;
        });
      }
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(size, size);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const deskOf = (panel: Panel, layer: number): Desk => {
      const flip = placeOf(2, panel.row, panel.col, panel.slot)() < 0.5 ? -1 : 1;
      ctx.translate(panel.x, panel.y);
      ctx.scale(flip, 1);
      const fill: Desk['fill'] = (color, trace) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        trace();
        ctx.fill();
      };
      return {
        ctx,
        w: panel.w,
        ink,
        paper,
        shade: grey,
        accent,
        action,
        random: placeOf(3 + layer, panel.row, panel.col, panel.slot),
        fill,
        line: (lineWidth, trace, color = ink) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(lineWidth, 1.1 * px);
          ctx.beginPath();
          trace();
          ctx.stroke();
        },
        screen: (level, trace) => {
          ctx.save();
          ctx.beginPath();
          trace();
          ctx.clip();
          ctx.fillStyle = grey;
          ctx.beginPath();
          // Dots sit on one lattice for the whole page, turned by 45 degrees.
          const step = (pitch * px) / Math.SQRT2;
          const [hw, hh] = [panel.w * 0.5 + 0.3, 0.72];
          const [ox, oy] = [(panel.x - hw) / step, (panel.y - hh) / step];
          for (let j = Math.floor(oy); j * step < panel.y + hh; j++) {
            for (let i = Math.floor(ox); i * step < panel.x + hw; i++) {
              if ((i + j) & 1) continue;
              const [dx, dy] = [(i * step - panel.x) * flip, j * step - panel.y];
              const raw = typeof level === 'number' ? level : level(dx, dy);
              const dark = Math.min(0.92, Math.max(0, raw) * mix(0.5, 1.5, tone));
              if (dark <= 0.02) continue;
              const r = Math.sqrt(dark) * step * 0.82;
              // A dot of a pixel or two looks the same as a square, which is much faster to fill.
              if (r * size < 1.1) ctx.rect(dx - r * 0.89, dy - r * 0.89, r * 1.78, r * 1.78);
              else dot(ctx, dx, dy, r);
            }
          }
          ctx.fill();
          ctx.restore();
        },
      };
    };

    for (const panel of panels) {
      ctx.save();
      ctx.beginPath();
      poly(ctx, panel.corners);
      ctx.fillStyle = panel.scene.black ? ink : paper;
      ctx.fill();
      ctx.save();
      ctx.clip();
      panel.scene.back(deskOf(panel, 0));
      ctx.restore();
      ctx.beginPath();
      poly(ctx, panel.corners);
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.max(0.02, 1.4 * px);
      ctx.lineJoin = 'miter';
      ctx.stroke();
      ctx.restore();
    }
    for (const panel of panels) {
      ctx.save();
      const free = placeOf(9, panel.row, panel.col, panel.slot)() < 0.65 ? panel.scene.free : undefined;
      if (free !== 'all') {
        const [a, b, c, d] = panel.corners;
        const [up, down] = [free === 'up' ? 0.35 : 0, free === 'down' ? 0.35 : 0];
        ctx.beginPath();
        poly(ctx, [[a[0], a[1] - up], [b[0], b[1] - up], [c[0], c[1] + down], [d[0], d[1] + down]]);
        ctx.clip();
      }
      panel.scene.front(deskOf(panel, 1));
      ctx.restore();
      if (!free) {
        ctx.beginPath();
        poly(ctx, panel.corners);
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(0.02, 1.4 * px);
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
