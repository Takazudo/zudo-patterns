import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plantSize', label: 'Plant Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spines', label: 'Spines', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'potPattern', label: 'Pot Pattern (plain to decorated)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two shelves, as a share of the canvas's short side. */
const SHELF = 0.53;
const BOARD = 0.026;

type Ctx = CanvasRenderingContext2D;

interface Look {
  body: string;
  shade: string;
  pale: string;
  /** Spines on the body, and spines seen against the wall */
  spine: string;
  spineOut: string;
  bloom: string;
  bloomHeart: string;
  gap: string;
  gapWidth: number;
  thin: number;
  spines: number;
}

function cut(ctx: Ctx, fill: string, gap: string, width: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** A few spines that fan out from one point. */
function traceSpines(ctx: Ctx, x: number, y: number, angle: number, length: number, count = 3) {
  for (let i = 0; i < count; i++) {
    const a = angle + (i / Math.max(1, count - 1) - 0.5) * 1.7;
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * length, y + Math.sin(a) * length);
  }
}

function strokeSpines(ctx: Ctx, color: string, thin: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.018, thin);
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function drawBloom(ctx: Ctx, look: Look, x: number, y: number, r: number, petals = 7) {
  ctx.save();
  ctx.translate(x, y);
  for (let i = 0; i < petals; i++) {
    ctx.save();
    ctx.rotate(-Math.PI / 2 + ((i + 0.5) / petals - 0.5) * 2.5);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(r * 0.35, -r * 0.42, r * 0.9, -r * 0.3, r * 1.12, 0);
    ctx.bezierCurveTo(r * 0.9, r * 0.3, r * 0.35, r * 0.42, 0, 0);
    ctx.closePath();
    cut(ctx, look.bloom, look.gap, look.gapWidth * 0.7);
    ctx.restore();
  }
  ctx.fillStyle = look.bloomHeart;
  ctx.beginPath();
  ctx.arc(0, -r * 0.12, r * 0.3, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Ribbed stem with a round top along a path. Ribs follow the outline. */
function ribbedStem(ctx: Ctx, look: Look, width: number, trace: () => void) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const line = Math.max(0.035 * width, look.thin * 0.9);
  const strokes: [string, number][] = [
    [look.gap, width + look.gapWidth * 2],
    [look.body, width],
    [look.shade, width * 0.66 + line],
    [look.body, width * 0.66 - line],
    [look.shade, width * 0.27 + line],
    [look.body, width * 0.27 - line],
  ];
  for (const [color, w] of strokes) {
    if (w <= 0) continue;
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    trace();
    ctx.stroke();
  }
}

/** Spines up both sides and on the ribs of an upright stem. */
function stemSpines(ctx: Ctx, look: Look, x: number, bottom: number, top: number, width: number) {
  const step = 0.21 - look.spines * 0.06;
  const long = 0.05 + look.spines * 0.075;
  strokeSpines(ctx, look.spineOut, look.thin, () => {
    for (let y = bottom - step * 0.5; y > top + width * 0.1; y -= step) {
      for (const side of [-1, 1]) traceSpines(ctx, x + side * width * 0.49, y, side > 0 ? -0.15 : Math.PI + 0.15, long, 2);
    }
    for (const a of [-2.5, -1.95, -1.2, -0.65]) traceSpines(ctx, x + Math.cos(a) * width * 0.49, top + width * 0.5 + Math.sin(a) * width * 0.49, a, long, 2);
  });
  strokeSpines(ctx, look.spine, look.thin, () => {
    for (let y = bottom - step; y > top + width * 0.3; y -= step) {
      for (const share of [-0.33, 0, 0.33]) traceSpines(ctx, x + share * width, y - (share === 0 ? step * 0.5 : 0), -Math.PI / 2, long * 0.72);
    }
  });
}

// ── Plants. They grow upwards from (0, 0), the middle of a pot 1 wide. ──────

interface Plant {
  /** Height above the pot and widest half */
  height: number;
  half: number;
  /** Scale of pot and plant */
  size: number;
  draw: (ctx: Ctx, look: Look, random: Rand) => void;
}

const saguaro: Plant = {
  height: 2.1,
  half: 0.78,
  size: 0.15,
  draw(ctx, look, random) {
    const flip = random() < 0.5 ? -1 : 1;
    const [a, b] = [random() * 0.25, random() * 0.2];
    ctx.scale(flip, 1);
    ribbedStem(ctx, look, 0.27, () => {
      ctx.moveTo(-0.1, -0.62 - a);
      ctx.lineTo(-0.36, -0.62 - a);
      ctx.quadraticCurveTo(-0.6, -0.62 - a, -0.6, -0.86 - a);
      ctx.lineTo(-0.6, -1.3 - a);
    });
    ribbedStem(ctx, look, 0.25, () => {
      ctx.moveTo(0.1, -0.92 - b);
      ctx.lineTo(0.34, -0.92 - b);
      ctx.quadraticCurveTo(0.57, -0.92 - b, 0.57, -1.12 - b);
      ctx.lineTo(0.57, -1.4 - b);
    });
    ribbedStem(ctx, look, 0.46, () => {
      ctx.moveTo(0, 0.1);
      ctx.lineTo(0, -1.72);
    });
    stemSpines(ctx, look, 0, 0, -1.95, 0.46);
    strokeSpines(ctx, look.spineOut, look.thin, () => {
      for (const [x, y, side] of [[-0.735, -0.95 - a, -1], [-0.735, -1.2 - a, -1], [0.695, -1.15 - b, 1], [0.695, -1.36 - b, 1]]) {
        traceSpines(ctx, x, y, side > 0 ? 0 : Math.PI, 0.05 + look.spines * 0.06, 2);
      }
    });
    drawBloom(ctx, look, 0, -1.93, 0.17);
    if (a > 0.12) drawBloom(ctx, look, -0.6, -1.43 - a, 0.12, 5);
  },
};

const pricklyPear: Plant = {
  height: 1.75,
  half: 0.85,
  size: 0.17,
  draw(ctx, look, random) {
    const flip = random() < 0.5 ? -1 : 1;
    ctx.scale(flip, 1);
    const long = 0.05 + look.spines * 0.06;
    const paddle = (x: number, y: number, turn: number, w: number, h: number, tone: string, fruits: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      // Fruits sit on the rim
      for (let i = 0; i < fruits; i++) {
        const a = -Math.PI / 2 + (i - (fruits - 1) / 2) * 0.5;
        ctx.save();
        ctx.translate(Math.cos(a) * w * 0.94, -h * 0.55 + Math.sin(a) * h * 0.52);
        ctx.rotate(a + Math.PI / 2);
        ctx.beginPath();
        ctx.ellipse(0, -0.045, 0.062, 0.095, 0, 0, TAU);
        cut(ctx, look.bloom, look.gap, look.gapWidth);
        ctx.restore();
      }
      ctx.beginPath();
      ctx.moveTo(0, 0.04);
      ctx.bezierCurveTo(-w * 0.62, 0, -w * 1.18, -h * 0.5, -w * 0.86, -h * 0.82);
      ctx.bezierCurveTo(-w * 0.55, -h * 1.1, w * 0.55, -h * 1.1, w * 0.86, -h * 0.82);
      ctx.bezierCurveTo(w * 1.18, -h * 0.5, w * 0.62, 0, 0, 0.04);
      ctx.closePath();
      cut(ctx, tone, look.gap, look.gapWidth * 2);
      strokeSpines(ctx, contrastingColor(tone, [look.spine, look.gap], 1.6), look.thin, () => {
        const gap = 0.165;
        for (let row = 0; row * gap < h * 0.86; row++) {
          const py = -h * 0.14 - row * gap;
          const reach = w * Math.sin(Math.min(1, (-py / h) * 0.95 + 0.12) * Math.PI) * 0.95;
          for (let i = -4; i <= 4; i++) {
            const px = (i + (row % 2) * 0.5) * gap;
            if (Math.abs(px) < reach) traceSpines(ctx, px, py, -Math.PI / 2, long);
          }
        }
      });
      ctx.restore();
    };
    const light = lerpColor(look.body, look.pale, 0.28);
    const lean = (random() - 0.5) * 0.2;
    paddle(-0.2, -0.62, -0.72 + lean, 0.27, 0.62, light, 3);
    paddle(0.24, -0.66, 0.62 + lean, 0.3, 0.66, look.shade, 2);
    paddle(0, 0.05, lean * 0.4, 0.4, 0.92, look.body, 0);
    paddle(0.04, -0.8, 0.02 - lean, 0.29, 0.7, light, 3);
  },
};

const barrel: Plant = {
  height: 1.05,
  half: 0.68,
  size: 0.215,
  draw(ctx, look, random) {
    const [cy, rx, ry] = [-0.44, 0.6, 0.54];
    const long = 0.05 + look.spines * 0.07;
    ctx.beginPath();
    ctx.ellipse(0, cy, rx, ry, 0, 0, TAU);
    cut(ctx, look.body, look.gap, look.gapWidth * 2);
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, cy, rx, ry, 0, 0, TAU);
    ctx.clip();
    ctx.fillStyle = lerpColor(look.body, look.pale, 0.22);
    ctx.beginPath();
    const ribs = [-0.94, -0.7, -0.36, 0, 0.36, 0.7, 0.94];
    for (let i = 0; i < 6; i += 2) {
      ctx.moveTo(0, cy - ry);
      ctx.bezierCurveTo(ribs[i] * rx * 1.3, cy - ry * 0.7, ribs[i] * rx * 1.3, cy + ry * 0.7, 0, cy + ry);
      ctx.bezierCurveTo(ribs[i + 1] * rx * 1.3, cy + ry * 0.7, ribs[i + 1] * rx * 1.3, cy - ry * 0.7, 0, cy - ry);
    }
    ctx.fill();
    ctx.strokeStyle = look.shade;
    ctx.lineWidth = Math.max(0.018, look.thin);
    ctx.beginPath();
    for (const rib of ribs) {
      ctx.moveTo(0, cy - ry);
      ctx.bezierCurveTo(rib * rx * 1.3, cy - ry * 0.7, rib * rx * 1.3, cy + ry * 0.7, 0, cy + ry);
    }
    ctx.stroke();
    ctx.restore();
    strokeSpines(ctx, look.spineOut, look.thin, () => {
      for (let i = 0; i <= 16; i++) {
        const a = Math.PI * 0.86 + (i / 16) * Math.PI * 1.28;
        traceSpines(ctx, Math.cos(a) * rx, cy + Math.sin(a) * ry, a, long, 2);
      }
    });
    strokeSpines(ctx, look.spine, look.thin, () => {
      for (const rib of ribs) {
        for (let k = 1; k < 6; k++) {
          const t = k / 6.4;
          const y = cy - ry * Math.cos(t * Math.PI);
          const x = rib * rx * 0.98 * Math.sin(t * Math.PI);
          traceSpines(ctx, x, y, -Math.PI / 2 + rib * 0.6, long * 0.8);
        }
      }
    });
    const blooms = 1 + Math.floor(random() * 3);
    for (const x of [[0], [-0.16, 0.16], [-0.24, 0.24, 0]][blooms - 1]) drawBloom(ctx, look, x, cy - ry * (1 - x * x * 1.2) + 0.02, 0.17, 6);
  },
};

const echeveria: Plant = {
  height: 0.85,
  half: 0.82,
  size: 0.205,
  draw(ctx, look) {
    const rows = [[9, 0.86, 2.9, 0.2], [8, 0.74, 2.3, 0.2], [7, 0.62, 1.7, 0.18], [5, 0.5, 1.05, 0.16], [3, 0.4, 0.42, 0.14]];
    rows.forEach(([count, length, spread, half], row) => {
      const tone = lerpColor(look.body, look.pale, 0.08 + row * 0.13);
      for (let k = 0; k < count; k++) {
        const i = k % 2 ? count - 1 - (k >> 1) : k >> 1;
        const angle = -Math.PI / 2 + (i / (count - 1) - 0.5) * spread;
        ctx.save();
        ctx.translate(0, -0.08);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(0, -half * 0.35);
        ctx.bezierCurveTo(length * 0.4, -half * 1.1, length * 0.82, -half * 1.15, length * 0.93, -half * 0.2);
        ctx.lineTo(length * 1.03, 0);
        ctx.lineTo(length * 0.93, half * 0.2);
        ctx.bezierCurveTo(length * 0.82, half * 1.15, length * 0.4, half * 1.1, 0, half * 0.35);
        ctx.closePath();
        cut(ctx, tone, look.gap, look.gapWidth * 1.4);
        ctx.beginPath();
        ctx.moveTo(length * 0.86, -half * 0.42);
        ctx.lineTo(length * 1.03, 0);
        ctx.lineTo(length * 0.86, half * 0.42);
        ctx.quadraticCurveTo(length * 0.92, 0, length * 0.86, -half * 0.42);
        ctx.fillStyle = look.bloom;
        ctx.fill();
        ctx.restore();
      }
    });
  },
};

const aloe: Plant = {
  height: 1.55,
  half: 0.85,
  size: 0.17,
  draw(ctx, look, random) {
    const count = 9;
    const lift = Array.from({ length: count }, () => random());
    for (let k = 0; k < count; k++) {
      const i = k % 2 ? count - 1 - (k >> 1) : k >> 1;
      const t = i / (count - 1) - 0.5;
      const tall = 1.55 - Math.abs(t) * 0.95 + (lift[i] - 0.5) * 0.18;
      const tip = { x: t * 1.75, y: -tall };
      const w = 0.13;
      const tone = k % 3 === 2 ? lerpColor(look.body, look.pale, 0.25) : look.body;
      const side = (at: number, half: number) => {
        // Point on the leaf's middle line, moved sideways
        const u = 1 - at;
        const c = { x: t * 0.35, y: -tall * 0.62 };
        const x = u * u * t * 0.5 + 2 * u * at * c.x + at * at * tip.x;
        const y = 2 * u * at * c.y + at * at * tip.y;
        const width = half * (1 - at ** 2.2) * (0.75 + at * 0.8);
        const [dx, dy] = [2 * u * (c.x - t * 0.5) + 2 * at * (tip.x - c.x), 2 * u * c.y + 2 * at * (tip.y - c.y)];
        const l = Math.hypot(dx, dy) || 1;
        return { x: x - (dy / l) * width, y: y + (dx / l) * width };
      };
      const steps = 10;
      const leaf = () => {
        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const p = side(s / steps, w);
          ctx.lineTo(p.x, p.y);
        }
        for (let s = steps; s >= 0; s--) {
          const p = side(s / steps, -w);
          ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
      };
      strokeSpines(ctx, look.spineOut, look.thin, () => {
        for (let s = 2; s < 9; s++) {
          for (const edge of [-w, w]) {
            const p = side(s / 10, edge);
            const q = side(s / 10 + 0.03, edge * (1.35 + look.spines * 0.5));
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
          }
        }
      });
      leaf();
      cut(ctx, tone, look.gap, look.gapWidth * 1.6);
      ctx.strokeStyle = look.spine;
      ctx.lineWidth = Math.max(0.028, look.thin);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let s = 2; s < 8; s++) {
        const [p, q] = [side(s / 9, w * 0.55), side(s / 9, -w * 0.55)];
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
      }
      ctx.stroke();
    }
  },
};

const moonCactus: Plant = {
  height: 1.4,
  half: 0.5,
  size: 0.155,
  draw(ctx, look, random) {
    ribbedStem(ctx, look, 0.4, () => {
      ctx.moveTo(0, 0.1);
      ctx.lineTo(0, -0.56);
    });
    stemSpines(ctx, look, 0, 0, -0.7, 0.4);
    const [cy, r] = [-1.0, 0.42];
    const line = contrastingColor(look.bloom, [look.gap, look.shade], 1.4);
    ctx.beginPath();
    const bumps = 9;
    for (let i = 0; i < bumps; i++) {
      const [a, b] = [(i / bumps) * TAU, ((i + 1) / bumps) * TAU];
      if (i === 0) ctx.moveTo(Math.cos(a) * r * 0.94, cy + Math.sin(a) * r * 0.86);
      const mid = (a + b) / 2;
      ctx.quadraticCurveTo(Math.cos(mid) * r * 1.2, cy + Math.sin(mid) * r * 1.1, Math.cos(b) * r * 0.94, cy + Math.sin(b) * r * 0.86);
    }
    ctx.closePath();
    cut(ctx, look.bloom, look.gap, look.gapWidth * 2);
    ctx.strokeStyle = lerpColor(look.bloom, line, 0.45);
    ctx.lineWidth = Math.max(0.026, look.thin);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const rib of [-0.75, -0.3, 0.3, 0.75]) {
      ctx.moveTo(rib * 0.12, cy - r * 0.78);
      ctx.bezierCurveTo(rib * r * 1.1, cy - r * 0.6, rib * r * 1.2, cy + r * 0.5, rib * 0.14, cy + r * 0.74);
    }
    ctx.stroke();
    strokeSpines(ctx, line, look.thin, () => {
      for (const [x, y] of [[-0.24, -0.1], [0, -0.16], [0.24, -0.1], [-0.13, 0.12], [0.13, 0.12], [0, 0.02]]) {
        traceSpines(ctx, x, cy + y, -Math.PI / 2, 0.04 + look.spines * 0.05);
      }
    });
    // Offsets at the neck
    if (random() < 0.6) {
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(side * 0.32, -0.66, 0.13, 0, TAU);
        cut(ctx, look.bloom, look.gap, look.gapWidth * 1.4);
      }
    }
  },
};

const fingers: Plant = {
  height: 1.35,
  half: 0.66,
  size: 0.175,
  draw(ctx, look, random) {
    const stems = [[-0.42, 0.62, -0.2], [0.44, 0.74, 0.2], [-0.2, 1.05, -0.08], [0.22, 0.9, 0.1], [0.0, 0.56, 0]];
    for (const [i, [x, tall, lean]] of stems.entries()) {
      const top = -tall - (random() - 0.5) * 0.24;
      const own = i % 2 ? { ...look, body: lerpColor(look.body, look.pale, 0.2) } : look;
      ribbedStem(ctx, own, 0.3, () => {
        ctx.moveTo(x * 0.7, 0.08);
        ctx.quadraticCurveTo(x * 0.8, top * 0.5, x + lean * 0.4, top);
      });
      strokeSpines(ctx, own.spine, own.thin, () => {
        for (let k = 1; k < 5; k++) {
          const t = k / 5;
          const px = (1 - t) ** 2 * x * 0.7 + 2 * t * (1 - t) * x * 0.8 + t * t * (x + lean * 0.4);
          const py = (1 - t) * t * top + t * t * top;
          for (const dx of [-0.09, 0.09]) traceSpines(ctx, px + dx, py, -Math.PI / 2, 0.035 + look.spines * 0.05);
        }
      });
      strokeSpines(ctx, own.spineOut, own.thin, () => {
        for (const a of [-2.7, -2.1, -1.05, -0.45]) traceSpines(ctx, x + lean * 0.4 + Math.cos(a) * 0.15, top + Math.sin(a) * 0.15, a, 0.04 + look.spines * 0.05, 2);
      });
      if (i !== 4) drawBloom(ctx, look, x + lean * 0.4, top - 0.13, 0.1, 5);
    }
  },
};

const snakePlant: Plant = {
  height: 1.95,
  half: 0.62,
  size: 0.155,
  draw(ctx, look, random) {
    const leaves = [[-0.3, 1.45, -0.5], [0.32, 1.55, 0.52], [-0.12, 1.92, -0.16], [0.16, 1.75, 0.24], [-0.36, 0.95, -0.62], [0.02, 1.2, 0.04]];
    for (const [i, [x, tall, tipX]] of leaves.entries()) {
      const sway = (random() - 0.5) * 0.16;
      const leaf = () => {
        ctx.beginPath();
        ctx.moveTo(x - 0.07, 0.05);
        ctx.bezierCurveTo(x - 0.22 + sway, -tall * 0.35, x - 0.1 - sway, -tall * 0.7, tipX, -tall);
        ctx.bezierCurveTo(x + 0.22 - sway, -tall * 0.72, x + 0.14 + sway, -tall * 0.35, x + 0.09, 0.05);
        ctx.closePath();
      };
      const tone = i % 2 ? look.body : lerpColor(look.body, look.pale, 0.16);
      leaf();
      cut(ctx, look.bloomHeart, look.gap, look.gapWidth * 1.8);
      ctx.save();
      leaf();
      ctx.clip();
      leaf();
      ctx.strokeStyle = look.bloomHeart;
      ctx.fillStyle = tone;
      ctx.fill();
      ctx.lineWidth = 0.075;
      ctx.stroke();
      ctx.strokeStyle = look.shade;
      ctx.lineWidth = 0.045;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let y = 0.1; y < tall; y += 0.16) {
        const mid = x + ((tipX - x) * (y / tall) ** 2);
        ctx.moveTo(mid - 0.2, -y);
        ctx.lineTo(mid - 0.05, -y - 0.05);
        ctx.lineTo(mid + 0.05, -y + 0.02);
        ctx.lineTo(mid + 0.2, -y - 0.04);
      }
      ctx.stroke();
      ctx.restore();
    }
  },
};

const pearls: Plant = {
  height: 0.55,
  half: 0.72,
  size: 0.18,
  draw(ctx, look, random) {
    // Strings hang over the rim, in front of the pot
    const bead = (x: number, y: number, r: number, tone: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      cut(ctx, tone, look.gap, look.gapWidth * 1.2);
      ctx.fillStyle = look.pale;
      ctx.beginPath();
      ctx.arc(x - r * 0.3, y - r * 0.35, r * 0.22, 0, TAU);
      ctx.fill();
    };
    const light = lerpColor(look.body, look.pale, 0.25);
    for (let row = 3; row >= 0; row--) {
      const count = 3 + row * 2;
      for (let i = 0; i < count; i++) {
        const x = ((i + 0.5) / count - 0.5) * (0.5 + row * 0.24);
        bead(x, -0.4 + row * 0.13 + x * x * 0.4, 0.095, (i + row) % 2 ? look.body : light);
      }
    }
    for (let k = 0; k < 7; k++) {
      // Most strings hang at the sides, so the pot stays in view
      const t = [-0.5, 0.5, -0.4, 0.4, -0.28, 0.3, 0.04][k];
      const long = (k < 2 ? 0.95 : k < 4 ? 0.7 : 0.18) + random() * 0.42;
      const x0 = t * 1.08;
      const out = Math.sign(t) * (0.05 + Math.abs(t) * 0.2);
      ctx.strokeStyle = look.shade;
      ctx.lineWidth = Math.max(0.022, look.thin);
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.quadraticCurveTo(x0 + out, 0.05, x0 + out, long);
      ctx.stroke();
      for (let d = 0.02; d < long; d += 0.135) {
        const s = Math.min(1, d / 0.3);
        bead(x0 + out * s + (Math.round(d / 0.135) % 2 ? 0.032 : -0.032), d, 0.07 - (d / long) * 0.02, Math.round(d / 0.135) % 3 ? look.body : light);
      }
    }
  },
};

const livingStones: Plant = {
  height: 0.5,
  half: 0.62,
  size: 0.19,
  draw(ctx, look, random) {
    for (const [i, [x, y, r]] of [[-0.24, -0.16, 0.2], [0.27, -0.17, 0.21], [0.02, -0.06, 0.24], [-0.38, 0.0, 0.16], [0.4, 0.0, 0.16]].entries()) {
      const tone = lerpColor(i % 2 ? look.body : look.bloom, look.pale, 0.3);
      const turn = (random() - 0.5) * 0.4;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(side * r * 0.06, r * 0.7);
        ctx.lineTo(side * r * 0.06, -r * 0.62);
        ctx.bezierCurveTo(side * r * 0.5, -r * 1.1, side * r * 1.15, -r * 0.8, side * r * 1.05, -r * 0.1);
        ctx.quadraticCurveTo(side * r * 0.9, r * 0.6, side * r * 0.06, r * 0.7);
        ctx.closePath();
        cut(ctx, tone, look.gap, look.gapWidth * 1.2);
        ctx.fillStyle = lerpColor(tone, look.shade, 0.6);
        ctx.beginPath();
        for (const [dx, dy] of [[0.35, -0.55], [0.65, -0.62], [0.5, -0.32], [0.82, -0.34], [0.32, -0.12]]) {
          ctx.moveTo(side * r * dx + r * 0.08, r * dy);
          ctx.arc(side * r * dx, r * dy, r * 0.08, 0, TAU);
        }
        ctx.fill();
      }
      ctx.restore();
      if (i === 2) drawBloom(ctx, look, x, y - r * 0.6, 0.17, 9);
    }
  },
};

const candelabra: Plant = {
  height: 1.85,
  half: 0.72,
  size: 0.155,
  draw(ctx, look, random) {
    const shift = (random() - 0.5) * 0.2;
    const arms = [[-0.58, 1.25 + shift, 0.6], [0.58, 1.12 - shift, 0.56], [-0.3, 1.62, 0.36], [0.31, 1.5 + shift, 0.32]];
    for (const [x, tall, from] of arms) {
      ribbedStem(ctx, look, 0.2, () => {
        ctx.moveTo(0, -from * 0.7);
        ctx.bezierCurveTo(x * 0.7, -from * 0.75, x, -from * 0.9, x, -from - 0.3);
        ctx.lineTo(x, -tall);
      });
      strokeSpines(ctx, look.spineOut, look.thin, () => {
        for (let y = from + 0.35; y < tall; y += 0.19) {
          for (const side of [-1, 1]) traceSpines(ctx, x + side * 0.098, -y, side > 0 ? 0 : Math.PI, 0.035 + look.spines * 0.06, 2);
        }
      });
      ctx.fillStyle = look.bloom;
      for (const dx of [-0.06, 0, 0.06]) {
        ctx.beginPath();
        ctx.arc(x + dx, -tall - 0.1 - (dx === 0 ? 0.03 : 0), 0.042, 0, TAU);
        cut(ctx, look.bloom, look.gap, look.gapWidth * 0.6);
      }
    }
    ribbedStem(ctx, look, 0.26, () => {
      ctx.moveTo(0, 0.1);
      ctx.lineTo(0, -1.68);
    });
    stemSpines(ctx, look, 0, 0, -1.81, 0.26);
  },
};

const PLANTS: readonly Plant[] = [saguaro, barrel, pricklyPear, echeveria, snakePlant, fingers, aloe, moonCactus, candelabra, pearls, livingStones];

// ── Pots. The rim is 1 wide at y = 0, the foot stands on y = `tall`. ────────

function drawPot(ctx: Ctx, shape: number, tall: number, pattern: number, random: Rand, colors: { clay: string; trim: string; second: string; gap: string; gapWidth: number }) {
  const { clay, trim, second, gap, gapWidth } = colors;
  const body = () => {
    ctx.beginPath();
    if (shape === 0) {
      // Classic tapered pot
      ctx.moveTo(-0.47, 0.1);
      ctx.lineTo(0.47, 0.1);
      ctx.lineTo(0.34, tall);
      ctx.lineTo(-0.34, tall);
    } else if (shape === 1) {
      // Round bowl
      ctx.moveTo(-0.44, 0.02);
      ctx.lineTo(0.44, 0.02);
      ctx.bezierCurveTo(0.66, tall * 0.3, 0.58, tall, 0.26, tall);
      ctx.lineTo(-0.26, tall);
      ctx.bezierCurveTo(-0.58, tall, -0.66, tall * 0.3, -0.44, 0.02);
    } else if (shape === 2) {
      // Straight cylinder
      ctx.moveTo(-0.5, 0);
      ctx.lineTo(0.5, 0);
      ctx.lineTo(0.48, tall - 0.06);
      ctx.quadraticCurveTo(0.47, tall, 0.41, tall);
      ctx.lineTo(-0.41, tall);
      ctx.quadraticCurveTo(-0.47, tall, -0.48, tall - 0.06);
    } else {
      // Footed goblet
      ctx.moveTo(-0.5, 0);
      ctx.lineTo(0.5, 0);
      ctx.bezierCurveTo(0.5, tall * 0.62, 0.3, tall * 0.8, 0.16, tall * 0.84);
      ctx.lineTo(0.3, tall);
      ctx.lineTo(-0.3, tall);
      ctx.lineTo(-0.16, tall * 0.84);
      ctx.bezierCurveTo(-0.3, tall * 0.8, -0.5, tall * 0.62, -0.5, 0);
    }
    ctx.closePath();
  };
  body();
  cut(ctx, clay, gap, gapWidth * 2);
  ctx.save();
  body();
  ctx.clip();
  ctx.fillStyle = trim;
  ctx.strokeStyle = trim;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  const mid = tall * (shape === 0 ? 0.56 : shape === 3 ? 0.36 : 0.5);
  ctx.beginPath();
  if (pattern === 0) {
    // Zigzag bands
    ctx.lineWidth = 0.07;
    for (const y of [mid - 0.12, mid + 0.12]) {
      for (let i = -5; i <= 5; i++) ctx.lineTo(i * 0.125, y + (i % 2 ? 0.055 : -0.055));
      ctx.moveTo(-0.7, y + 0.24);
    }
    ctx.stroke();
  } else if (pattern === 1) {
    // Upright stripes
    for (let i = -4; i <= 4; i++) ctx.rect(i * 0.17 - 0.042, 0, 0.084, tall);
    ctx.fill();
  } else if (pattern === 2) {
    // Dots
    for (let row = 0; row < 5; row++) {
      for (let i = -4; i <= 4; i++) {
        const [x, y] = [(i + (row % 2) * 0.5) * 0.19, 0.14 + row * 0.155];
        ctx.moveTo(x + 0.045, y);
        ctx.arc(x, y, 0.045, 0, TAU);
      }
    }
    ctx.fill();
  } else if (pattern === 3) {
    // Row of triangles
    for (let i = -4; i <= 4; i++) {
      ctx.moveTo(i * 0.19 - 0.095, mid + 0.14);
      ctx.lineTo(i * 0.19, mid - 0.14);
      ctx.lineTo(i * 0.19 + 0.095, mid + 0.14);
      ctx.closePath();
    }
    ctx.rect(-0.8, mid + 0.17, 1.6, 0.045);
    ctx.fill();
    ctx.fillStyle = second;
    ctx.beginPath();
    ctx.rect(-0.8, mid - 0.24, 1.6, 0.045);
    ctx.fill();
  } else if (pattern === 4) {
    // Scallops
    ctx.lineWidth = 0.042;
    for (let row = 0; row < 5; row++) {
      for (let i = -4; i <= 4; i++) {
        const [x, y] = [(i + (row % 2) * 0.5) * 0.22, 0.06 + row * 0.17];
        ctx.moveTo(x - 0.11, y);
        ctx.arc(x, y, 0.11, Math.PI, 0, true);
      }
    }
    ctx.stroke();
  } else if (pattern === 5) {
    // Diamonds with a second colour inside
    for (let i = -3; i <= 3; i++) {
      ctx.moveTo(i * 0.26, mid - 0.18);
      ctx.lineTo(i * 0.26 + 0.12, mid);
      ctx.lineTo(i * 0.26, mid + 0.18);
      ctx.lineTo(i * 0.26 - 0.12, mid);
      ctx.closePath();
    }
    ctx.fill();
    ctx.fillStyle = second;
    ctx.beginPath();
    for (let i = -3; i <= 3; i++) {
      ctx.moveTo(i * 0.26, mid - 0.08);
      ctx.lineTo(i * 0.26 + 0.055, mid);
      ctx.lineTo(i * 0.26, mid + 0.08);
      ctx.lineTo(i * 0.26 - 0.055, mid);
      ctx.closePath();
    }
    ctx.fill();
  } else if (pattern === 6) {
    // Sleepy face
    ctx.lineWidth = 0.035;
    ctx.lineCap = 'round';
    for (const x of [-0.17, 0.17]) {
      ctx.moveTo(x - 0.065, mid - 0.03);
      ctx.quadraticCurveTo(x, mid + 0.055, x + 0.065, mid - 0.03);
    }
    ctx.moveTo(-0.05, mid + 0.07);
    ctx.quadraticCurveTo(0, mid + 0.13, 0.05, mid + 0.07);
    ctx.stroke();
    ctx.fillStyle = second;
    ctx.beginPath();
    for (const x of [-0.28, 0.28]) {
      ctx.moveTo(x + 0.05, mid + 0.07);
      ctx.ellipse(x, mid + 0.07, 0.05, 0.035, 0, 0, TAU);
    }
    ctx.fill();
  } else if (pattern === 7) {
    // Dipped in glaze
    const slope = (random() - 0.5) * 0.24;
    ctx.moveTo(-0.8, mid - slope);
    ctx.lineTo(0.8, mid + slope);
    ctx.lineTo(0.8, tall + 1);
    ctx.lineTo(-0.8, tall + 1);
    ctx.fill();
  }
  ctx.restore();
  if (shape === 0) {
    ctx.beginPath();
    ctx.rect(-0.54, -0.04, 1.08, 0.2);
    cut(ctx, lerpColor(clay, trim, pattern < 0 ? 0.18 : 0.3), gap, gapWidth * 1.6);
  } else {
    ctx.beginPath();
    ctx.rect(-0.52 + (shape === 1 ? 0.06 : 0), -0.035, 1.04 - (shape === 1 ? 0.12 : 0), 0.075);
    cut(ctx, lerpColor(clay, trim, 0.35), gap, gapWidth * 1.2);
  }
}

/** Watering can, standing on y = 0 and about 1.7 wide. */
function drawCan(ctx: Ctx, color: string, trim: string, gap: string, gapWidth: number) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [stroke, w] of [[gap, 0.09 + gapWidth * 2], [color, 0.09]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(-0.3, -0.72);
    ctx.bezierCurveTo(-0.95, -0.95, -0.86, -0.12, -0.36, -0.2);
    ctx.moveTo(-0.24, -0.74);
    ctx.bezierCurveTo(-0.16, -1.12, 0.22, -1.12, 0.26, -0.74);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(0.36, -0.1);
  ctx.quadraticCurveTo(0.62, -0.3, 0.84, -0.8);
  ctx.lineTo(0.74, -0.86);
  ctx.quadraticCurveTo(0.56, -0.52, 0.3, -0.4);
  ctx.closePath();
  cut(ctx, color, gap, gapWidth * 2);
  ctx.save();
  ctx.translate(0.8, -0.84);
  ctx.rotate(0.55);
  ctx.beginPath();
  ctx.moveTo(-0.07, 0.03);
  ctx.lineTo(0.07, 0.03);
  ctx.lineTo(0.19, -0.13);
  ctx.quadraticCurveTo(0, -0.2, -0.19, -0.13);
  ctx.closePath();
  cut(ctx, trim, gap, gapWidth * 1.4);
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(-0.36, -0.74);
  ctx.lineTo(0.34, -0.74);
  ctx.lineTo(0.42, 0);
  ctx.lineTo(-0.44, 0);
  ctx.closePath();
  cut(ctx, color, gap, gapWidth * 2);
  ctx.fillStyle = trim;
  ctx.fillRect(-0.4, -0.56, 0.78, 0.06);
  ctx.fillRect(-0.42, -0.2, 0.82, 0.06);
}

// scheme-mode: semantic — bg wall and gaps, green and blue foregrounds for plants, warm ones for pots and flowers
export const cactusPotParade: PatternGenerator = {
  name: 'cactus-pot-parade',
  displayName: 'Cactus Pot Parade',
  description:
    'Cacti and succulents in painted pots on uneven shelves: saguaro, prickly pear, barrel cactus, aloe, echeveria, snake plant and string of pearls with spines, flowers and tiny seedlings. Houseplants, desert.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plantSize = getParam(options, paramDefs, 'plantSize');
    const spines = getParam(options, paramDefs, 'spines');
    const potPattern = getParam(options, paramDefs, 'potPattern');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const green = nearestHue(bright, 135);
    const sea = nearestHue(bright, 190);
    const deep = night ? bg : ink;
    const bodies = [green, green, lerpColor(green, deep, 0.28), lerpColor(green, bg, 0.22), lerpColor(sea, green, 0.35)];
    const warm = withoutColor(withoutColor(bright, green), sea);
    const clays = [...withoutColor(bright, green), ink, lerpColor(ink, bg, 0.7)];
    const wood = lerpColor(nearestHue(bright, 24), deep, night ? 0.35 : 0.45);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    interface Item {
      x: number;
      half: number;
      scale: number;
      plant: Plant | undefined;
      tall: number;
      random: Rand;
      picks: number[];
    }

    const rows = Math.ceil(halfH / SHELF) + 1;
    for (let row = -rows; row <= rows; row++) {
      const own = place(0, row);
      const start = own();
      const y0 = (row + 0.86) * SHELF;
      if (y0 - SHELF * 1.3 > halfH || y0 + 0.3 < -halfH) continue;

      // Short boards side by side, each a little higher or lower than the next
      const boards: { from: number; to: number; y: number; items: Item[] }[] = [];
      for (const dir of [1, -1]) {
        let edge = (start - 0.5) * 0.4;
        for (let b = 0; Math.abs(edge) < halfW + 0.7; b++) {
          const plan = place(1, row, dir, b);
          const [count, lift, slip] = [plan(), plan(), plan()];
          let at = 0.03;
          const items: Item[] = [];
          const number = 3 + Math.floor(count * 3);
          for (let i = 0; i < number; i++) {
            const random = place(2, row, dir, b, i);
            const picks = Array.from({ length: 12 }, random);
            // Walk through the plants in steps of 4, so neighbours differ
            const kind = Math.floor(slip * 11) + (i + b * 2) * 4 + Math.floor(picks[0] * 2);
            const baby = picks[1] < 0.2;
            const can = !baby && picks[1] > 0.968;
            const plant = can ? undefined : PLANTS[(baby ? [1, 5, 7, 10, 3][Math.floor(picks[0] * 5)] : kind) % PLANTS.length];
            const scale = (plant ? plant.size : 0.13) * (baby ? 0.5 : 0.88 + picks[2] * 0.22) * plantSize;
            const half = Math.max(plant ? plant.half : 0.92, 0.56) * scale;
            const tall = 0.62 + picks[3] * 0.24;
            items.push({ x: at + half, half, scale, plant, tall, random, picks });
            at += half * 2 + 0.008 + picks[4] * 0.016;
          }
          const length = at + 0.03;
          const from = dir > 0 ? edge : edge - length;
          for (const item of items) item.x += from;
          boards.push({ from, to: from + length, y: y0 + (lift - 0.5) * 0.11, items });
          edge += dir * (length + 0.026);
        }
      }

      for (const { from, to, y } of boards) {
        if (!seen((from + to) / 2, y, (to - from) / 2 + 0.08)) continue;
        // Brackets, board and its shadow side
        ctx.fillStyle = lerpColor(wood, bg, 0.3);
        for (const x of [from + 0.07, to - 0.07]) {
          ctx.beginPath();
          ctx.moveTo(x - 0.011, y);
          ctx.lineTo(x + 0.011, y);
          ctx.lineTo(x + 0.011, y + 0.066);
          ctx.quadraticCurveTo(x, y + 0.078, x - 0.011, y + 0.066);
          ctx.fill();
        }
        ctx.fillStyle = lerpColor(bg, deep, night ? 0.4 : 0.09);
        ctx.fillRect(from + 0.012, y + BOARD, to - from, 0.014);
        ctx.fillStyle = wood;
        ctx.fillRect(from, y, to - from, BOARD);
        ctx.fillStyle = lerpColor(wood, bg, 0.24);
        ctx.fillRect(from, y, to - from, BOARD * 0.26);
      }

      for (const { y, items } of boards) {
        for (const { x, half, scale, plant, tall, random, picks } of items) {
          if (!seen(x, y - 0.22, Math.max(half, 0.34))) continue;
          const gapWidth = Math.max(0.035, 1.1 / (scale * unit));
          const clay = clays[Math.floor(picks[5] * clays.length)];
          const rest = withoutColor(clays, clay);
          const trim = contrastingColor(clay, [rest[Math.floor(picks[6] * rest.length)], bg, ink], 1.7);
          const second = contrastingColor(clay, [rest[Math.floor(picks[7] * rest.length)], bg, ink], 1.5);
          ctx.save();
          ctx.translate(x, y);
          ctx.scale(scale, scale);
          if (!plant) {
            drawCan(ctx, clay, trim, bg, gapWidth);
            ctx.restore();
            continue;
          }
          const body = bodies[Math.floor(picks[8] * bodies.length)];
          const bloom = contrastingColor(bg, [warm[Math.floor(picks[9] * warm.length)], ink], 1.3);
          const pale = night ? ink : bg;
          const look: Look = {
            body,
            shade: lerpColor(body, contrastingColor(body, [deep, pale], 1.6), 0.4),
            pale,
            spine: contrastingColor(body, [pale, deep], 1.7),
            spineOut: lerpColor(bg, contrastingColor(bg, [ink], 1.5), 0.62),
            bloom,
            bloomHeart: contrastingColor(bloom, [nearestHue(bright, 48), pale, deep], 1.35),
            gap: bg,
            gapWidth,
            thin: 0.75 / (scale * unit),
            spines,
          };
          ctx.translate(0, -tall);
          const shallow = plant === livingStones;
          const pattern = picks[10] < potPattern * 1.05 ? Math.floor((picks[10] / (potPattern * 1.05)) * 8) : -1;
          const shape = shallow ? 1 : Math.floor(picks[11] * 4);
          // Hanging strings lie over the pot, every other plant grows out of it
          const pot = () => drawPot(ctx, shape, tall, pattern, random, { clay, trim, second, gap: bg, gapWidth });
          if (plant === pearls) pot();
          ctx.save();
          plant.draw(ctx, look, random);
          ctx.restore();
          if (plant !== pearls) pot();
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
