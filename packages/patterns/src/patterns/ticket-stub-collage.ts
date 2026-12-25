import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ticketSize', label: 'Ticket Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'overlap', label: 'Overlap', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'marks', label: 'Stamps & Punch Holes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Length of a middling ticket, as a share of the canvas's short side. */
const LENGTH = 0.44;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface Print {
  ctx: Ctx;
  paper: string;
  ink: string;
  accent: string;
  /** Ink that is thinned until it nearly blends with the paper */
  faint: string;
  random: Rand;
  /** Leave out what would be smaller than a pixel or two */
  plain: boolean;
}

function fill({ ctx }: Print, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.fill();
}

function line({ ctx }: Print, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

const dot = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const box = (ctx: Ctx, x: number, y: number, w: number, h: number, r = 0) => ctx.roundRect(x, y, w, h, r);

function traceStar(ctx: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45) {
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * TAU - Math.PI / 2;
    const d = i % 2 ? r * inner : r;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
    else ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
  }
  ctx.closePath();
}

/** A headline shown as a row of heavy bars, like words that nobody can read. */
function words(print: Print, x: number, y: number, w: number, h: number, count: number, color = print.ink) {
  const parts = Array.from({ length: count }, () => 0.6 + print.random());
  const sum = parts.reduce((a, b) => a + b, 0);
  const gap = h * 0.55;
  const room = w - gap * (count - 1);
  fill(print, color, () => {
    let at = x;
    for (const part of parts) {
      const long = (part / sum) * room;
      box(print.ctx, at, y, long, h, h * 0.3);
      at += long + gap;
    }
  });
}

function dotRows(print: Print, x: number, y: number, w: number, rows: number, step: number, color = print.ink) {
  const cuts = Array.from({ length: rows }, () => 0.6 + print.random() * 0.4);
  if (print.plain) return;
  fill(print, color, () => {
    cuts.forEach((cut, row) => {
      for (let i = 0; i * step < w * cut; i++) if ((i * 7 + row * 3) % 11 !== 5) dot(print.ctx, x + (i + 0.5) * step, y + row * step * 1.7, step * 0.3);
    });
  });
}

function barCode(print: Print, x: number, y: number, w: number, h: number, upright = false) {
  const widths = Array.from({ length: 22 }, () => 0.3 + print.random() * 1.2);
  const sum = widths.reduce((a, b) => a + b, 0);
  fill(print, print.ink, () => {
    let at = 0;
    widths.forEach((width, i) => {
      const [from, size] = [(at / sum) * (upright ? h : w), (width / sum) * (upright ? h : w)];
      if (i % 2 === 0) {
        if (upright) print.ctx.rect(x, y + from, w, size);
        else print.ctx.rect(x + from, y, size, h);
      }
      at += width;
    });
  });
}

/** Engraved flower of interlaced wavy rings. */
function rosette(print: Print, x: number, y: number, r: number, petals: number, color: string, width: number) {
  if (print.plain) return;
  line(print, color, width, () => {
    for (let k = 0; k < 5; k++) {
      for (let i = 0; i <= 90; i++) {
        const a = (i / 90) * TAU;
        const d = r * (0.35 + k * 0.13 + 0.1 * Math.sin(a * petals + (k % 2) * Math.PI));
        if (i === 0) print.ctx.moveTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
        else print.ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
      }
    }
  });
}

function sunburst(print: Print, x: number, y: number, r: number, rays: number, color: string) {
  fill(print, color, () => {
    for (let i = 0; i < rays; i++) {
      const [a, b] = [(i / rays) * TAU, ((i + 0.5) / rays) * TAU];
      print.ctx.moveTo(x, y);
      print.ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      print.ctx.lineTo(x + Math.cos(b) * r, y + Math.sin(b) * r);
    }
  });
}

const dashes = (print: Print, x: number, y0: number, y1: number, color = print.ink) => {
  const step = 0.032;
  fill(print, color, () => {
    for (let y = y0 + step * 0.6; y < y1; y += step) dot(print.ctx, x, y, 0.008);
  });
};

// ── Small pictures, each about 1 wide and 0.8 tall around the origin ────────

type Picture = (print: Print) => void;

const locomotive: Picture = (print) => {
  const { ctx, ink, paper, accent } = print;
  fill(print, accent, () => {
    for (const [x, y, r] of [[-0.42, -0.4, 0.07], [-0.3, -0.44, 0.09], [-0.14, -0.46, 0.075], [-0.52, -0.33, 0.045]]) dot(ctx, x + 0.62, y, r);
  });
  fill(print, ink, () => {
    box(ctx, -0.46, -0.3, 0.3, 0.44, 0.02);
    box(ctx, -0.5, -0.35, 0.38, 0.07, 0.02);
    box(ctx, -0.2, -0.14, 0.52, 0.28, 0.06);
    ctx.moveTo(0.15, -0.12);
    ctx.lineTo(0.12, -0.33);
    ctx.lineTo(0.28, -0.33);
    ctx.lineTo(0.25, -0.12);
    dot(ctx, -0.0, -0.15, 0.065);
    ctx.moveTo(0.3, 0.14);
    ctx.lineTo(0.5, 0.31);
    ctx.lineTo(0.28, 0.31);
    box(ctx, -0.48, 0.12, 0.84, 0.07);
  });
  fill(print, paper, () => {
    box(ctx, -0.39, -0.22, 0.15, 0.15, 0.02);
    for (const x of [-0.04, 0.08]) box(ctx, x, -0.14, 0.025, 0.26);
  });
  for (const [x, r] of [[-0.32, 0.12], [-0.05, 0.12], [0.2, 0.09]]) {
    fill(print, paper, () => dot(ctx, x, 0.32 - r, r + 0.03));
    fill(print, ink, () => dot(ctx, x, 0.32 - r, r));
    fill(print, paper, () => dot(ctx, x, 0.32 - r, r * 0.55));
    fill(print, ink, () => dot(ctx, x, 0.32 - r, r * 0.26));
  }
  line(print, ink, 0.03, () => {
    ctx.moveTo(-0.55, 0.36);
    ctx.lineTo(0.55, 0.36);
  });
};

const projector: Picture = (print) => {
  const { ctx, ink, paper, accent } = print;
  fill(print, accent, () => {
    ctx.moveTo(0.22, 0.05);
    ctx.lineTo(0.62, -0.18);
    ctx.lineTo(0.62, 0.32);
    ctx.lineTo(0.22, 0.15);
  });
  fill(print, ink, () => {
    box(ctx, -0.32, -0.02, 0.44, 0.27, 0.03);
    box(ctx, 0.1, 0.04, 0.13, 0.13, 0.02);
    ctx.moveTo(-0.16, 0.24);
    ctx.lineTo(-0.3, 0.42);
    ctx.lineTo(-0.22, 0.42);
    ctx.lineTo(-0.08, 0.24);
    ctx.moveTo(-0.04, 0.24);
    ctx.lineTo(0.08, 0.42);
    ctx.lineTo(0.16, 0.42);
    ctx.lineTo(0.06, 0.24);
  });
  for (const [x, y, r] of [[-0.28, -0.2, 0.19], [0.08, -0.19, 0.16]]) {
    fill(print, ink, () => dot(ctx, x, y, r));
    fill(print, paper, () => {
      for (let i = 0; i < 5; i++) dot(ctx, x + Math.cos((i / 5) * TAU) * r * 0.58, y + Math.sin((i / 5) * TAU) * r * 0.58, r * 0.24);
      dot(ctx, x, y, r * 0.12);
    });
  }
};

const tent: Picture = (print) => {
  const { ctx, ink, accent, paper } = print;
  const roof = () => {
    ctx.moveTo(0, -0.34);
    ctx.quadraticCurveTo(0.12, -0.08, 0.46, 0.02);
    ctx.lineTo(-0.46, 0.02);
    ctx.quadraticCurveTo(-0.12, -0.08, 0, -0.34);
    ctx.closePath();
  };
  fill(print, ink, roof);
  fill(print, ink, () => box(ctx, -0.4, 0.06, 0.8, 0.32));
  fill(print, accent, () => {
    for (const x of [-0.4, -0.16, 0.08, 0.32]) box(ctx, x, 0.06, x === 0.32 ? 0.08 : 0.12, 0.32);
    ctx.moveTo(0, -0.32);
    ctx.quadraticCurveTo(-0.07, -0.08, -0.26, 0.02);
    ctx.lineTo(-0.1, 0.02);
    ctx.moveTo(0, -0.32);
    ctx.quadraticCurveTo(0.03, -0.1, 0.08, 0.02);
    ctx.lineTo(0.26, 0.02);
    ctx.quadraticCurveTo(0.07, -0.08, 0, -0.32);
  });
  fill(print, paper, () => {
    ctx.moveTo(0, 0.1);
    ctx.quadraticCurveTo(-0.03, 0.28, -0.13, 0.38);
    ctx.lineTo(0.13, 0.38);
    ctx.quadraticCurveTo(0.03, 0.28, 0, 0.1);
  });
  fill(print, ink, () => {
    for (let i = 0; i < 9; i++) dot(ctx, -0.4 + i * 0.1, 0.045, 0.045);
    ctx.moveTo(-0.01, -0.32);
    ctx.lineTo(-0.01, -0.5);
    ctx.lineTo(0.17, -0.44);
    ctx.lineTo(0.012, -0.39);
    ctx.lineTo(0.012, -0.32);
  });
};

const ferry: Picture = (print) => {
  const { ctx, ink, accent, paper } = print;
  fill(print, ink, () => {
    ctx.moveTo(-0.52, 0.04);
    ctx.lineTo(0.54, 0.04);
    ctx.quadraticCurveTo(0.48, 0.24, 0.36, 0.28);
    ctx.lineTo(-0.42, 0.28);
    ctx.quadraticCurveTo(-0.5, 0.2, -0.52, 0.04);
    box(ctx, -0.38, -0.12, 0.7, 0.12, 0.02);
    box(ctx, -0.26, -0.25, 0.44, 0.1, 0.02);
  });
  fill(print, accent, () => {
    ctx.moveTo(-0.16, -0.26);
    ctx.lineTo(-0.13, -0.46);
    ctx.lineTo(0.02, -0.46);
    ctx.lineTo(0.01, -0.26);
  });
  fill(print, ink, () => box(ctx, -0.14, -0.48, 0.17, 0.06));
  fill(print, paper, () => {
    for (let i = 0; i < 7; i++) dot(ctx, -0.31 + i * 0.095, -0.06, 0.026);
    for (let i = 0; i < 4; i++) box(ctx, -0.2 + i * 0.095, -0.225, 0.055, 0.045);
    box(ctx, -0.44, 0.1, 0.88, 0.022);
  });
  line(print, accent, 0.035, () => {
    for (const [y, shift] of [[0.33, 0], [0.42, 0.06]]) {
      ctx.moveTo(-0.55 + shift, y);
      for (let i = 0; i < 5; i++) ctx.quadraticCurveTo(-0.49 + shift + i * 0.21, y - 0.07, -0.34 + shift + i * 0.21, y);
    }
  });
};

const temple: Picture = (print) => {
  const { ctx, ink, accent, paper } = print;
  fill(print, ink, () => {
    ctx.moveTo(0, -0.42);
    ctx.lineTo(0.5, -0.17);
    ctx.lineTo(-0.5, -0.17);
    box(ctx, -0.46, -0.15, 0.92, 0.07);
    box(ctx, -0.46, 0.27, 0.92, 0.06);
    box(ctx, -0.53, 0.35, 1.06, 0.06);
    for (let i = 0; i < 6; i++) box(ctx, -0.42 + i * 0.151, -0.06, 0.085, 0.31);
  });
  fill(print, accent, () => {
    ctx.moveTo(0, -0.36);
    ctx.lineTo(0.3, -0.21);
    ctx.lineTo(-0.3, -0.21);
  });
  fill(print, paper, () => {
    dot(ctx, 0, -0.255, 0.035);
    for (let i = 0; i < 6; i++) box(ctx, -0.385 + i * 0.151, -0.04, 0.015, 0.27);
  });
};

const masks: Picture = (print) => {
  const { ctx, ink, accent } = print;
  for (const [x, y, turn, color, happy] of [[0.17, 0.02, 0.18, accent, -1], [-0.16, -0.02, -0.16, ink, 1]] as const) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    const face = () => {
      ctx.moveTo(-0.24, -0.3);
      ctx.quadraticCurveTo(0, -0.22, 0.24, -0.3);
      ctx.bezierCurveTo(0.3, 0.1, 0.14, 0.34, 0, 0.38);
      ctx.bezierCurveTo(-0.14, 0.34, -0.3, 0.1, -0.24, -0.3);
      ctx.closePath();
    };
    line(print, print.paper, 0.07, face);
    fill(print, color, face);
    const cut = contrastingColor(color, [print.paper, print.ink], 1.8);
    fill(print, cut, () => {
      for (const side of [-1, 1]) {
        ctx.moveTo(side * 0.045, -0.09);
        ctx.quadraticCurveTo(side * 0.11, -0.09 - happy * 0.08, side * 0.19, -0.07);
        ctx.quadraticCurveTo(side * 0.11, -0.05 + (happy > 0 ? -0.03 : 0.05), side * 0.045, -0.09);
      }
      ctx.moveTo(-0.13, 0.14 - (happy > 0 ? 0.04 : -0.06));
      ctx.quadraticCurveTo(0, 0.14 + happy * 0.06, 0.13, 0.14 - (happy > 0 ? 0.04 : -0.06));
      ctx.quadraticCurveTo(0, 0.14 + happy * 0.24, -0.13, 0.14 - (happy > 0 ? 0.04 : -0.06));
    });
    ctx.restore();
  }
};

const tram: Picture = (print) => {
  const { ctx, ink, accent, paper } = print;
  line(print, ink, 0.025, () => {
    ctx.moveTo(-0.08, -0.28);
    ctx.lineTo(0.06, -0.42);
    ctx.moveTo(-0.5, -0.43);
    ctx.lineTo(0.5, -0.43);
  });
  fill(print, ink, () => {
    box(ctx, -0.46, -0.28, 0.92, 0.1, 0.04);
    box(ctx, -0.43, -0.18, 0.86, 0.45, 0.03);
  });
  fill(print, accent, () => box(ctx, -0.43, 0.06, 0.86, 0.12));
  fill(print, paper, () => {
    for (let i = 0; i < 5; i++) box(ctx, -0.385 + i * 0.158, -0.14, 0.125, 0.15, 0.015);
    for (const x of [-0.22, 0.22]) dot(ctx, x, 0.3, 0.105);
  });
  fill(print, ink, () => {
    for (const x of [-0.22, 0.22]) dot(ctx, x, 0.3, 0.08);
    box(ctx, -0.52, 0.385, 1.04, 0.025);
  });
};

const elephant: Picture = (print) => {
  const { ctx, ink, accent, paper } = print;
  fill(print, ink, () => {
    ctx.moveTo(-0.46, 0.0);
    ctx.bezierCurveTo(-0.46, -0.32, -0.14, -0.34, 0.06, -0.26);
    ctx.bezierCurveTo(0.14, -0.4, 0.42, -0.38, 0.44, -0.12);
    ctx.bezierCurveTo(0.46, 0.06, 0.42, 0.16, 0.46, 0.24);
    ctx.bezierCurveTo(0.48, 0.31, 0.55, 0.28, 0.54, 0.2);
    ctx.lineTo(0.6, 0.2);
    ctx.bezierCurveTo(0.62, 0.38, 0.4, 0.42, 0.36, 0.26);
    ctx.bezierCurveTo(0.33, 0.14, 0.34, 0.08, 0.28, 0.06);
    ctx.quadraticCurveTo(0.2, 0.08, 0.16, 0.08);
    ctx.lineTo(0.17, 0.4);
    ctx.lineTo(0.02, 0.4);
    ctx.lineTo(0.0, 0.17);
    ctx.quadraticCurveTo(-0.12, 0.2, -0.22, 0.16);
    ctx.lineTo(-0.24, 0.4);
    ctx.lineTo(-0.4, 0.4);
    ctx.quadraticCurveTo(-0.4, 0.2, -0.46, 0.0);
  });
  const ear = () => {
    ctx.moveTo(0.16, -0.24);
    ctx.bezierCurveTo(-0.02, -0.3, -0.1, -0.08, 0.02, 0.05);
    ctx.bezierCurveTo(0.12, 0.08, 0.2, -0.04, 0.16, -0.24);
  };
  line(print, paper, 0.03, ear);
  fill(print, accent, ear);
  fill(print, paper, () => dot(ctx, 0.3, -0.14, 0.022));
  line(print, ink, 0.03, () => {
    ctx.moveTo(-0.45, -0.04);
    ctx.quadraticCurveTo(-0.55, 0.06, -0.5, 0.18);
  });
};

const plane: Picture = (print) => {
  const { ctx, ink, accent } = print;
  ctx.save();
  ctx.rotate(-0.35);
  line(print, accent, 0.022, () => {
    for (const y of [-0.12, 0, 0.12]) {
      ctx.moveTo(-0.62, y);
      ctx.lineTo(-0.44 - Math.abs(y), y);
    }
  });
  fill(print, ink, () => {
    ctx.moveTo(0.5, 0);
    ctx.quadraticCurveTo(0.42, -0.065, 0.24, -0.065);
    ctx.lineTo(0.12, -0.065);
    ctx.lineTo(-0.12, -0.42);
    ctx.lineTo(-0.22, -0.42);
    ctx.lineTo(-0.1, -0.06);
    ctx.lineTo(-0.3, -0.045);
    ctx.lineTo(-0.4, -0.17);
    ctx.lineTo(-0.47, -0.17);
    ctx.lineTo(-0.42, 0);
    ctx.lineTo(-0.47, 0.17);
    ctx.lineTo(-0.4, 0.17);
    ctx.lineTo(-0.3, 0.045);
    ctx.lineTo(-0.1, 0.06);
    ctx.lineTo(-0.22, 0.42);
    ctx.lineTo(-0.12, 0.42);
    ctx.lineTo(0.12, 0.065);
    ctx.lineTo(0.24, 0.065);
    ctx.quadraticCurveTo(0.42, 0.065, 0.5, 0);
  });
  ctx.restore();
};

const bigWheel: Picture = (print) => {
  const { ctx, ink, accent, paper } = print;
  line(print, ink, 0.035, () => {
    ctx.moveTo(0, -0.06);
    ctx.lineTo(-0.2, 0.42);
    ctx.moveTo(0, -0.06);
    ctx.lineTo(0.2, 0.42);
    ctx.moveTo(-0.32, 0.42);
    ctx.lineTo(0.32, 0.42);
  });
  line(print, ink, 0.025, () => {
    dot(ctx, 0, -0.06, 0.32);
    dot(ctx, 0, -0.06, 0.24);
    for (let i = 0; i < 4; i++) {
      const [x, y] = [Math.cos((i / 8) * TAU) * 0.32, Math.sin((i / 8) * TAU) * 0.32];
      ctx.moveTo(-x, -0.06 - y);
      ctx.lineTo(x, -0.06 + y);
    }
  });
  for (let i = 0; i < 8; i++) {
    const [x, y] = [Math.cos((i / 8) * TAU) * 0.32, -0.06 + Math.sin((i / 8) * TAU) * 0.32];
    fill(print, paper, () => dot(ctx, x, y, 0.085));
    fill(print, i % 2 ? accent : ink, () => {
      ctx.moveTo(x - 0.065, y);
      ctx.arc(x, y, 0.065, Math.PI, 0);
      box(ctx, x - 0.05, y + 0.015, 0.1, 0.05, 0.015);
    });
  }
  fill(print, accent, () => dot(ctx, 0, -0.06, 0.06));
};

function picture(print: Print, draw: Picture, x: number, y: number, size: number) {
  print.ctx.save();
  print.ctx.translate(x, y);
  print.ctx.scale(size, size);
  draw(print);
  print.ctx.restore();
}

// ── Edges ───────────────────────────────────────────────────────────────────

type Edge = 'straight' | 'zigzag' | 'scallop';

/** Outline from corner to corner; `corner` is a radius, negative for corners that are bitten out. */
function traceSheet(ctx: Ctx, w: number, h: number, corner: number, edges: { x: Edge; y: Edge }, notch = 0) {
  const [a, b] = [w / 2, h / 2];
  const c = Math.abs(corner);
  const run = (fromX: number, fromY: number, toX: number, toY: number, kind: Edge, bite: number) => {
    const long = Math.hypot(toX - fromX, toY - fromY);
    const [dx, dy] = [(toX - fromX) / long, (toY - fromY) / long];
    // The sheet lies on the right of the direction of travel.
    const [nx, ny] = [-dy, dx];
    if (kind !== 'straight') {
      const teeth = Math.max(4, Math.round(long / 0.058));
      const step = long / teeth;
      for (let i = 0; i < teeth; i++) {
        const [sx, sy] = [fromX + dx * step * i, fromY + dy * step * i];
        if (kind === 'zigzag') {
          ctx.lineTo(sx + dx * step * 0.5 + nx * step * 0.55, sy + dy * step * 0.5 + ny * step * 0.55);
          ctx.lineTo(sx + dx * step, sy + dy * step);
        } else {
          ctx.lineTo(sx + dx * step * 0.18, sy + dy * step * 0.18);
          const [mx, my] = [sx + dx * step * 0.5, sy + dy * step * 0.5];
          const angle = Math.atan2(-dy, -dx);
          ctx.arc(mx, my, step * 0.32, angle, angle - Math.PI, true);
          ctx.lineTo(sx + dx * step, sy + dy * step);
        }
      }
    } else if (bite > 0) {
      const [mx, my] = [(fromX + toX) / 2, (fromY + toY) / 2];
      const angle = Math.atan2(-dy, -dx);
      ctx.lineTo(mx - dx * bite, my - dy * bite);
      ctx.arc(mx, my, bite, angle, angle - Math.PI, true);
      ctx.lineTo(toX, toY);
    } else ctx.lineTo(toX, toY);
  };
  const turn = (x: number, y: number, start: number) => {
    if (c === 0) return;
    if (corner > 0) ctx.arc(x - Math.sign(x) * c, y - Math.sign(y) * c, c, start, start + Math.PI / 2);
    else ctx.arc(x, y, c, start + Math.PI * 1.5, start + Math.PI, true);
  };
  ctx.moveTo(-a + c, -b);
  run(-a + c, -b, a - c, -b, edges.x, 0);
  turn(a, -b, -Math.PI / 2);
  run(a, -b + c, a, b - c, edges.y, notch);
  turn(a, b, 0);
  run(a - c, b, -a + c, b, edges.x, 0);
  turn(-a, b, Math.PI / 2);
  run(-a, b - c, -a, -b + c, edges.y, notch);
  turn(-a, -b, Math.PI);
  ctx.closePath();
}

// ── The tickets ─────────────────────────────────────────────────────────────

interface Ticket {
  w: number;
  h: number;
  corner?: number;
  edgeX?: Edge;
  edgeY?: Edge;
  notch?: number;
  /** Share of colour in the paper: pale card or coloured stock */
  stock: 'pale' | 'colour';
  draw(print: Print, w: number, h: number): void;
}

const frame = (print: Print, w: number, h: number, inset: number, width: number, r = 0.02, color = print.ink) =>
  line(print, color, width, () => box(print.ctx, -w / 2 + inset, -h / 2 + inset, w - inset * 2, h - inset * 2, r));

const TICKETS: readonly Ticket[] = [
  {
    // Railway card
    w: 0.98, h: 0.6, corner: 0.03, stock: 'pale',
    draw(print, w, h) {
      const { ctx, accent, ink, paper } = print;
      fill(print, accent, () => ctx.rect(-w / 2, -0.055, w, 0.36));
      fill(print, paper, () => ctx.rect(-w / 2, -0.035, w, 0.012));
      picture({ ...print, paper: accent, accent: contrastingColor(accent, [paper, ink], 1.6) }, locomotive, -0.2, 0.11, 0.33);
      words(print, -w / 2 + 0.06, -h / 2 + 0.05, w - 0.12, 0.062, 3);
      dotRows(print, -w / 2 + 0.06, -h / 2 + 0.155, 0.55, 2, 0.028);
      words(print, 0.24, -h / 2 + 0.145, 0.18, 0.05, 1);
      const on = contrastingColor(accent, [paper, ink], 1.8);
      words(print, 0.08, 0.03, 0.34, 0.045, 2, on);
      dotRows(print, 0.08, 0.12, 0.34, 3, 0.028, on);
    },
  },
  {
    // Cinema strip with film edges and a stub
    w: 1.3, h: 0.56, notch: 0.06, stock: 'colour',
    draw(print, w, h) {
      const { ctx, ink, paper, accent } = print;
      fill(print, ink, () => {
        ctx.rect(-w / 2, -h / 2, w, 0.085);
        ctx.rect(-w / 2, h / 2 - 0.085, w, 0.085);
      });
      fill(print, paper, () => {
        for (let i = 0; i < 20; i++) for (const y of [-h / 2 + 0.022, h / 2 - 0.063]) box(ctx, -w / 2 + 0.02 + i * 0.065, y, 0.034, 0.041, 0.008);
      });
      picture(print, projector, -0.36, 0, 0.36);
      fill(print, accent, () => {
        for (const x of [-0.05, 0.08, 0.21]) traceStar(ctx, x, -0.1, 0.045);
      });
      words(print, -0.11, -0.025, 0.4, 0.07, 2);
      dotRows(print, -0.11, 0.09, 0.4, 2, 0.028);
      dashes(print, 0.38, -h / 2 + 0.085, h / 2 - 0.085);
      ctx.save();
      ctx.translate(0.515, 0);
      ctx.rotate(-Math.PI / 2);
      words(print, -0.13, -0.05, 0.26, 0.07, 2);
      dotRows(print, -0.13, 0.06, 0.26, 1, 0.028);
      ctx.restore();
    },
  },
  {
    // Circus bill, upright
    w: 0.76, h: 1.04, corner: -0.09, stock: 'pale',
    draw(print, w, h) {
      const { ctx, accent, faint } = print;
      ctx.save();
      ctx.beginPath();
      ctx.rect(-w / 2 + 0.075, -h / 2 + 0.075, w - 0.15, h - 0.15);
      ctx.clip();
      sunburst(print, 0, 0.0, 0.8, 18, faint);
      ctx.restore();
      line(print, print.ink, 0.018, () => traceSheet(ctx, w - 0.07, h - 0.07, -0.09, { x: 'straight', y: 'straight' }));
      line(print, accent, 0.009, () => traceSheet(ctx, w - 0.12, h - 0.12, -0.09, { x: 'straight', y: 'straight' }));
      words(print, -0.2, -h / 2 + 0.12, 0.4, 0.075, 1, accent);
      words(print, -0.25, -h / 2 + 0.225, 0.5, 0.045, 3);
      picture(print, tent, 0, 0.03, 0.5);
      fill(print, accent, () => {
        for (const x of [-0.18, 0, 0.18]) traceStar(ctx, x, 0.315, x === 0 ? 0.05 : 0.035);
      });
      words(print, -0.2, h / 2 - 0.145, 0.4, 0.04, 2);
    },
  },
  {
    // Ferry ticket with a wavy edge
    w: 1.16, h: 0.62, edgeX: 'scallop', stock: 'colour',
    draw(print, w, h) {
      const { ctx, ink, paper, accent, faint } = print;
      line(print, faint, 0.012, () => {
        for (let k = 0; k < (print.plain ? 0 : 7); k++) {
          for (let i = 0; i <= 40; i++) {
            const [x, y] = [-w / 2 + (i / 40) * w, -h / 2 + 0.09 + k * 0.075 + Math.sin(i * 0.65 + k * 0.7) * 0.02];
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        }
      });
      fill(print, paper, () => dot(ctx, -0.27, 0, 0.225));
      line(print, ink, 0.016, () => dot(ctx, -0.27, 0, 0.225));
      picture(print, ferry, -0.27, 0.01, 0.34);
      fill(print, ink, () => box(ctx, 0.04, -0.2, 0.46, 0.15, 0.02));
      words(print, 0.075, -0.16, 0.39, 0.07, 2, paper);
      dotRows(print, 0.05, 0.02, 0.44, 2, 0.028);
      fill(print, accent, () => box(ctx, 0.04, 0.12, 0.2, 0.09, 0.02));
      words(print, 0.28, 0.135, 0.2, 0.06, 1);
    },
  },
  {
    // Museum card
    w: 0.8, h: 0.8, corner: 0.02, stock: 'pale',
    draw(print, w, h) {
      const { ctx, accent, ink } = print;
      fill(print, accent, () => ctx.rect(-w / 2 + 0.05, -h / 2 + 0.05, w - 0.1, 0.45));
      const on = contrastingColor(accent, [print.paper, ink], 1.8);
      picture({ ...print, ink: on, paper: accent, accent }, temple, 0, -0.115, 0.44);
      words(print, -w / 2 + 0.05, 0.145, 0.5, 0.06, 2);
      dotRows(print, -w / 2 + 0.05, 0.25, 0.36, 2, 0.028);
      barCode(print, 0.16, 0.235, 0.18, 0.11);
    },
  },
  {
    // Theatre seat with rosettes and a stub
    w: 1.26, h: 0.6, corner: 0.05, notch: 0.045, stock: 'colour',
    draw(print, w, h) {
      const { ctx, ink, paper, accent, faint } = print;
      rosette(print, -0.36, 0, 0.34, 12, faint, 0.012);
      frame(print, w, h, 0.045, 0.018, 0.03);
      frame(print, w, h, 0.072, 0.007, 0.02);
      picture(print, masks, -0.36, 0, 0.36);
      words(print, -0.1, -0.17, 0.44, 0.075, 2);
      dotRows(print, -0.1, -0.055, 0.42, 1, 0.028);
      for (const [x, wide] of [[-0.1, 0.12], [0.05, 0.12], [0.2, 0.14]]) {
        fill(print, accent, () => box(ctx, x, 0.0, wide, 0.15, 0.015));
        fill(print, contrastingColor(accent, [paper, ink], 1.8), () => {
          for (const dx of [-0.022, 0.022]) dot(ctx, x + wide / 2 + dx, 0.075, 0.014);
        });
      }
      dashes(print, 0.39, -h / 2 + 0.08, h / 2 - 0.08);
      ctx.save();
      ctx.translate(0.485, 0);
      ctx.rotate(Math.PI / 2);
      words(print, -0.17, -0.03, 0.34, 0.06, 2);
      ctx.restore();
    },
  },
  {
    // Tram ticket torn from a roll, with a table to punch
    w: 0.46, h: 1.12, edgeX: 'zigzag', stock: 'pale',
    draw(print, w, h) {
      const { ctx, ink, accent, faint } = print;
      fill(print, faint, () => ctx.rect(-w / 2, -h / 2, w, h * 0.32));
      picture(print, tram, 0, -h / 2 + 0.2, 0.35);
      words(print, -w / 2 + 0.05, -0.16, w - 0.1, 0.06, 1, accent);
      line(print, ink, 0.01, () => {
        for (let i = 0; i <= 5; i++) {
          ctx.moveTo(-w / 2 + 0.05, -0.06 + i * 0.083);
          ctx.lineTo(w / 2 - 0.05, -0.06 + i * 0.083);
        }
        for (let i = 0; i <= 3; i++) {
          ctx.moveTo(-w / 2 + 0.05 + i * 0.12, -0.06);
          ctx.lineTo(-w / 2 + 0.05 + i * 0.12, 0.355);
        }
      });
      fill(print, ink, () => {
        for (let i = 0; i < 15; i++) box(ctx, -w / 2 + 0.085 + (i % 3) * 0.12, -0.035 + Math.floor(i / 3) * 0.083, 0.05, 0.033, 0.01);
      });
      words(print, -w / 2 + 0.05, 0.4, w - 0.1, 0.05, 2);
    },
  },
  {
    // Zoo ticket with bitten corners
    w: 1.02, h: 0.68, corner: -0.07, stock: 'colour',
    draw(print, w, h) {
      const { ctx, ink, paper, accent } = print;
      line(print, ink, 0.016, () => traceSheet(ctx, w - 0.075, h - 0.075, -0.07, { x: 'straight', y: 'straight' }));
      fill(print, paper, () => box(ctx, -w / 2 + 0.07, -0.2, 0.46, 0.4, 0.2));
      fill(print, accent, () => {
        ctx.ellipse(-w / 2 + 0.3, 0.165, 0.2, 0.025, 0, 0, TAU);
      });
      picture(print, elephant, -w / 2 + 0.29, 0.0, 0.4);
      words(print, 0.07, -0.2, 0.34, 0.085, 1);
      dotRows(print, 0.07, -0.075, 0.34, 2, 0.028);
      fill(print, ink, () => box(ctx, 0.07, 0.05, 0.34, 0.15, 0.02));
      words(print, 0.11, 0.095, 0.26, 0.06, 2, paper);
    },
  },
  {
    // Boarding pass
    w: 1.42, h: 0.58, corner: 0.06, stock: 'pale',
    draw(print, w, h) {
      const { ctx, ink, paper, accent } = print;
      fill(print, accent, () => ctx.rect(-w / 2, -h / 2, w, 0.15));
      const on = contrastingColor(accent, [paper, ink], 1.8);
      words(print, -w / 2 + 0.06, -h / 2 + 0.045, 0.42, 0.06, 2, on);
      words(print, 0.42, -h / 2 + 0.045, 0.22, 0.06, 1, on);
      picture(print, plane, 0.02, 0.05, 0.3);
      words(print, -w / 2 + 0.06, -0.07, 0.28, 0.12, 1);
      words(print, 0.18, -0.07, 0.14, 0.12, 1);
      dotRows(print, -w / 2 + 0.06, 0.1, 0.42, 2, 0.03);
      words(print, -w / 2 + 0.06, 0.2, 0.3, 0.035, 3);
      dashes(print, 0.37, -h / 2, h / 2);
      barCode(print, 0.42, -0.08, 0.23, 0.2);
      dotRows(print, 0.42, 0.17, 0.23, 2, 0.028);
    },
  },
  {
    // Two funfair tickets from a roll, still joined
    w: 1.24, h: 0.5, edgeY: 'scallop', stock: 'colour',
    draw(print, w, h) {
      const { ctx, ink, accent, paper } = print;
      dashes(print, 0, -h / 2, h / 2);
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(side * w * 0.25, 0);
        line(print, ink, 0.018, () => box(ctx, -0.25, -0.2, 0.5, 0.4, 0.03));
        fill(print, accent, () => {
          for (const [x, y] of [[-0.21, -0.16], [0.21, -0.16], [-0.21, 0.16], [0.21, 0.16]]) dot(ctx, x, y, 0.02);
        });
        if (side < 0) {
          picture(print, bigWheel, 0, 0.01, 0.4);
        } else {
          fill(print, ink, () => traceStar(ctx, 0, -0.045, 0.12));
          fill(print, paper, () => dot(ctx, 0, -0.04, 0.035));
          words(print, -0.16, 0.095, 0.32, 0.055, 2);
        }
        ctx.restore();
      }
    },
  },
];

type Hole = (ctx: Ctx, x: number, y: number, r: number) => void;
const HOLES: readonly Hole[] = [
  dot,
  (ctx, x, y, r) => traceStar(ctx, x, y, r * 1.45, 5, 0.5),
  (ctx, x, y, r) => {
    ctx.moveTo(x, y + r * 1.15);
    ctx.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.5);
    ctx.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r * 1.15);
    ctx.closePath();
  },
  (ctx, x, y, r) => {
    for (let i = 0; i < 4; i++) dot(ctx, x + Math.cos((i / 4) * TAU) * r * 0.62, y + Math.sin((i / 4) * TAU) * r * 0.62, r * 0.6);
  },
];

/** Cancel mark: two rings with bars between them, a date bar across and wavy lines to one side. */
function drawStamp(print: Print, color: string, r: number) {
  const { ctx } = print;
  line(print, color, r * 0.09, () => dot(ctx, 0, 0, r));
  line(print, color, r * 0.05, () => dot(ctx, 0, 0, r * 0.62));
  line(print, color, r * 0.13, () => {
    for (let i = 0; i < 14; i++) {
      if (i === 0 || i === 7) continue;
      const a = (i / 14) * TAU;
      ctx.moveTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
      ctx.lineTo(Math.cos(a + 0.22) * r * 0.8, Math.sin(a + 0.22) * r * 0.8);
    }
  });
  fill(print, color, () => {
    box(ctx, -r * 0.46, -r * 0.13, r * 0.26, r * 0.26, r * 0.04);
    box(ctx, -r * 0.13, -r * 0.13, r * 0.26, r * 0.26, r * 0.04);
    box(ctx, r * 0.2, -r * 0.13, r * 0.26, r * 0.26, r * 0.04);
  });
}

// scheme-mode: semantic — bg for the album page, every foreground for paper stock, the strongest one as printing ink
export const ticketStubCollage: PatternGenerator = {
  name: 'ticket-stub-collage',
  displayName: 'Ticket Stub Collage',
  description:
    'Layers of old tickets: train, cinema, circus, ferry, museum, theatre, tram, zoo and funfair stubs with perforated edges, notches, punch holes, stamps, bar codes and small pictures. Travel ephemera, scrapbook, vintage paper.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ticketSize = getParam(options, paramDefs, 'ticketSize');
    const overlap = getParam(options, paramDefs, 'overlap');
    const marks = getParam(options, paramDefs, 'marks');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const pool = withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.3);
    const stock = pool.length > 0 ? pool : [strongest];

    const unit = Math.min(width, height) / granularity;
    // Tickets shrink more slowly once they get small, so their print stays readable.
    const size = LENGTH * ticketSize * Math.hypot(unit, 170);
    const step = { x: mix(1.28, 0.82, overlap), y: mix(0.92, 0.56, overlap) };
    const [slideX, slideY, first] = [whole(), whole(), Math.floor(whole() * 10)];
    const visible = pictureTest(options, { unit: size });

    const drawTicket = (x: number, y: number, ticket: Ticket, random: Rand) => {
      const [turnRoll, uprightRoll, stockRoll, paleRoll, accentRoll, holeRoll, holeKind, holeX, holeY, stampRoll, stampX, stampY, stampTurn, foldRoll, sizeRoll] =
        Array.from({ length: 15 }, random);
      const { w, h, corner = 0, edgeX = 'straight', edgeY = 'straight', notch = 0 } = ticket;
      const grow = mix(0.88, 1.16, sizeRoll);
      const colour = stock[Math.floor(stockRoll * stock.length)];
      const paper = ticket.stock === 'pale' ? lerpColor(light, colour, mix(0.06, 0.24, paleRoll)) : colour;
      const ink = contrastingColor(paper, [dark, light], 3.2);
      const rest = withoutColor(stock, colour);
      const from = Math.floor(accentRoll * rest.length);
      const accent = contrastingColor(paper, [...rest.slice(from), ...rest.slice(0, from), ...(stock.length > 1 ? [] : [lerpColor(paper, ink, 0.55)]), ink], 1.7);
      const print: Print = { ctx, paper, ink, accent, faint: lerpColor(paper, accent, 0.28), random, plain: size * grow < 70 };

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((turnRoll - 0.5) * 0.9 + (uprightRoll < 0.14 ? Math.PI / 2 : 0));
      ctx.scale(grow, grow);
      const sheet = () => traceSheet(ctx, w, h, corner, { x: edgeX, y: edgeY }, notch);
      const holes = () => {
        if (holeRoll > marks * 0.75) return;
        const kind = HOLES[Math.floor(holeKind * HOLES.length)];
        kind(ctx, (holeX - 0.5) * w * 0.7, (holeY < 0.5 ? -1 : 1) * h * 0.33, 0.036);
        if (holeRoll < marks * 0.25) kind(ctx, (holeX - 0.5) * w * 0.7 + 0.12, (holeY < 0.5 ? -1 : 1) * h * 0.33, 0.036);
      };
      // Shadow, then the sheet with its holes, so the ticket below shows through
      for (const [shift, alpha] of [[0.028, 0.16], [0.012, 0.22]]) {
        ctx.save();
        ctx.translate(shift * 0.6, shift);
        ctx.fillStyle = withAlpha(night ? '#000000' : dark, alpha);
        ctx.beginPath();
        sheet();
        holes();
        ctx.fill('evenodd');
        ctx.restore();
      }
      ctx.beginPath();
      sheet();
      holes();
      ctx.fillStyle = paper;
      ctx.fill('evenodd');
      ctx.clip('evenodd');
      ticket.draw(print, w, h);

      if (stampRoll < marks * 0.62) {
        ctx.save();
        ctx.translate((stampX - 0.5) * w * 0.7, (stampY - 0.5) * h * 0.6);
        ctx.rotate((stampTurn - 0.5) * 1.6);
        ctx.globalAlpha = 0.72;
        drawStamp(print, contrastingColor(paper, [...withoutColor(rest, accent), dark, light], 2), 0.16);
        ctx.restore();
      }
      // Creases and worn corners
      if (foldRoll < 0.45) {
        const at = (foldRoll / 0.45 - 0.5) * w * 0.7;
        for (const [shift, color] of [[0, light], [0.008, dark]] as const) {
          ctx.strokeStyle = withAlpha(color, 0.3);
          ctx.lineWidth = 0.008;
          ctx.beginPath();
          ctx.moveTo(at + shift, -h);
          ctx.lineTo(at + shift + (stampTurn - 0.5) * 0.3, h);
          ctx.stroke();
        }
      }
      ctx.fillStyle = lerpColor(paper, light, 0.6);
      ctx.beginPath();
      for (const [sx, sy, roll] of [[-1, -1, holeX], [1, 1, stampX], [1, -1, stampY]]) {
        const worn = 0.02 + roll * 0.05;
        ctx.moveTo((sx * w) / 2, (sy * h) / 2);
        ctx.lineTo((sx * w) / 2 - sx * worn * 1.3, (sy * h) / 2);
        ctx.quadraticCurveTo((sx * w) / 2 - sx * worn * 0.4, (sy * h) / 2 - sy * worn * 0.3, (sx * w) / 2, (sy * h) / 2 - sy * worn);
      }
      ctx.fill();
      ctx.strokeStyle = withAlpha(ink, 0.22);
      ctx.lineWidth = 0.012;
      ctx.beginPath();
      sheet();
      holes();
      ctx.stroke();
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(size, size);
    for (const layer of [0, 1]) {
      const spread = layer === 0 ? 1 : 1.55;
      const rows = Math.ceil(height / size / (step.y * spread) / 2) + 2;
      const cols = Math.ceil(width / size / (step.x * spread) / 2) + 2;
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          const random = placeOf(layer, row, col);
          const x = (col + slideX + (Math.abs(row) % 2) * 0.5 + layer * 0.35 + (random() - 0.5) * 0.4) * step.x * spread;
          const y = (row + slideY + layer * 0.5 + (random() - 0.5) * 0.4) * step.y * spread;
          if (!visible(x, y, 0.95)) continue;
          const kind = (((col * 3 + row * 4 + layer * 5 + first) % 10) + 10) % 10;
          drawTicket(x, y, TICKETS[kind], random);
        }
      }
    }
    // Bits that the punch has cut out
    const chip = 0.36;
    const chipRows = size < 90 ? -1 : Math.ceil(height / size / chip / 2) + 1;
    const chipCols = Math.ceil(width / size / chip / 2) + 1;
    for (let row = -chipRows; row <= chipRows; row++) {
      for (let col = -chipCols; col <= chipCols; col++) {
        const [chance, dx, dy, kind, colour, turn, scale] = Array.from({ length: 7 }, placeOf(2, row, col));
        if (chance > 0.12 + marks * 0.3) continue;
        ctx.save();
        ctx.translate((col + dx) * chip, (row + dy) * chip);
        ctx.rotate(turn * TAU);
        const shape = HOLES[Math.floor(kind * HOLES.length)];
        const r = mix(0.026, 0.044, scale);
        ctx.beginPath();
        shape(ctx, 0.008, 0.01, r);
        ctx.fillStyle = withAlpha(night ? '#000000' : dark, 0.3);
        ctx.fill();
        ctx.beginPath();
        shape(ctx, 0, 0, r);
        ctx.fillStyle = [...stock, light][Math.floor(colour * (stock.length + 1))];
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
