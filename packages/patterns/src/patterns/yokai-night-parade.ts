import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  nearestHue,
  tossLayout,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'spookiness', label: 'Spookiness (sleepy to wild)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'flames', label: 'Spirit Flames', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a spirit in the front row, as a share of the canvas's short side. */
const HEIGHT = 0.42;
type Ctx = CanvasRenderingContext2D;

interface Look {
  body: string;
  trim: string;
  /** Paler version of the body */
  pale: string;
  skin: string;
  ink: string;
  tongue: string;
  gap: string;
  glow: string;
  /** 0 is sleepy, 1 is wild */
  wild: number;
  /** Walking phase */
  step: number;
}

function cut(ctx: Ctx, fill: string, gap: string, width = 0.045) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Round-ended line with a gap line under it: arms, legs, tails. */
function limb(ctx: Ctx, color: string, gap: string, width: number, trace: () => void) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [stroke, extra] of [[gap, 0.045], [color, 0]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width + extra;
    ctx.beginPath();
    trace();
    ctx.stroke();
  }
}

function drawEye(ctx: Ctx, look: Look, x: number, y: number, r: number, on: string) {
  const line = contrastingColor(on, [look.ink, look.gap], 1.8);
  if (look.wild < 0.18) {
    ctx.strokeStyle = line;
    ctx.lineWidth = r * 0.36;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y - r * 0.25, r * 0.8, 0.14 * Math.PI, 0.86 * Math.PI);
    ctx.stroke();
    return;
  }
  const size = r * (0.86 + look.wild * 0.3);
  const white = contrastingColor(look.ink, [look.gap], 1.5);
  ctx.beginPath();
  ctx.arc(x, y, size, 0, TAU);
  ctx.fillStyle = white;
  ctx.strokeStyle = line;
  ctx.lineWidth = size * 0.3;
  ctx.stroke();
  ctx.fill();
  ctx.fillStyle = look.ink;
  ctx.beginPath();
  ctx.arc(x + size * 0.24, y + size * 0.08, size * (0.62 - look.wild * 0.24), 0, TAU);
  ctx.fill();
  if (look.wild < 0.6) {
    // Heavy lid
    ctx.fillStyle = on;
    ctx.beginPath();
    ctx.arc(x, y, size * 1.02, Math.PI * (1.06 + look.wild * 0.35), Math.PI * (1.94 - look.wild * 0.35));
    ctx.closePath();
    ctx.fill();
  }
}

/** Open grin with a hanging tongue. */
function drawMouth(ctx: Ctx, look: Look, x: number, y: number, half: number, long: number) {
  const open = half * (0.42 + look.wild * 0.55);
  ctx.fillStyle = look.ink;
  ctx.beginPath();
  ctx.moveTo(x - half, y);
  ctx.quadraticCurveTo(x, y + half * 0.22, x + half, y);
  ctx.bezierCurveTo(x + half * 0.8, y + open * 1.3, x - half * 0.8, y + open * 1.3, x - half, y);
  ctx.fill();
  const drop = long * (0.45 + look.wild * 0.85);
  const w = half * 0.36;
  const sway = half * 0.35;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.2, y + open * 0.34);
  ctx.bezierCurveTo(x - w * 0.4, y + drop * 0.6, x + sway - w, y + drop * 0.7, x + sway - w * 0.9, y + drop);
  ctx.arc(x + sway, y + drop, w * 0.9, Math.PI, 0, true);
  ctx.bezierCurveTo(x + sway + w, y + drop * 0.6, x + w * 1.6, y + drop * 0.5, x + w * 1.6, y + open * 0.34);
  ctx.closePath();
  cut(ctx, look.tongue, look.ink, 0.014);
  ctx.strokeStyle = lerpColor(look.tongue, look.ink, 0.35);
  ctx.lineWidth = 0.011;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x + w * 0.7, y + open * 0.7);
  ctx.quadraticCurveTo(x + w * 0.6, y + drop * 0.6, x + sway, y + drop * 0.94);
  ctx.stroke();
  if (look.wild > 0.4) {
    const fang = half * 0.24;
    ctx.fillStyle = contrastingColor(look.ink, [look.gap], 1.5);
    ctx.beginPath();
    for (const side of [-0.62, 0.72]) {
      ctx.moveTo(x + side * half - fang * 0.5, y + half * 0.07);
      ctx.lineTo(x + side * half + fang * 0.5, y + half * 0.07);
      ctx.lineTo(x + side * half, y + half * 0.07 + fang * (0.6 + look.wild));
    }
    ctx.fill();
  }
}

/** Two walking legs with bare feet, from hip height down to the ground at y = 0. */
function drawLegs(ctx: Ctx, look: Look, hip: number, apart: number, color: string, width = 0.055) {
  const swing = Math.sin(look.step) * 0.075;
  for (const [side, move] of [[-1, -swing], [1, swing]] as const) {
    const lift = Math.max(0, side * Math.cos(look.step)) * 0.045;
    limb(ctx, color, look.gap, width, () => {
      ctx.moveTo(side * apart, hip);
      ctx.quadraticCurveTo(side * apart + move * 0.7 + 0.025, hip * 0.5 - lift, side * apart + move, -0.03 - lift);
      ctx.lineTo(side * apart + move + 0.07, -0.026 - lift);
    });
  }
}

/** Wooden sandal under one foot */
function drawClog(ctx: Ctx, look: Look, x: number, y: number) {
  ctx.beginPath();
  ctx.moveTo(x - 0.1, y - 0.075);
  ctx.lineTo(x + 0.14, y - 0.075);
  ctx.lineTo(x + 0.14, y - 0.045);
  ctx.lineTo(x + 0.1, y - 0.045);
  ctx.lineTo(x + 0.1, y);
  ctx.lineTo(x + 0.055, y);
  ctx.lineTo(x + 0.055, y - 0.045);
  ctx.lineTo(x - 0.02, y - 0.045);
  ctx.lineTo(x - 0.02, y);
  ctx.lineTo(x - 0.065, y);
  ctx.lineTo(x - 0.065, y - 0.045);
  ctx.lineTo(x - 0.1, y - 0.045);
  ctx.closePath();
  cut(ctx, look.ink, look.gap, 0.035);
}

// ── The spirits. Feet at (0, 0), about 1 tall, walking right. ───────────────

type Spirit = (ctx: Ctx, look: Look) => void;

const umbrella: Spirit = (ctx, look) => {
  const { body, trim, skin, ink, gap, wild } = look;
  const hop = 0.03 + 0.06 * wild * Math.abs(Math.sin(look.step));
  ctx.translate(0, -hop);
  limb(ctx, skin, gap, 0.075, () => {
    ctx.moveTo(0, -0.42);
    ctx.quadraticCurveTo(0.05, -0.24, 0.0, -0.1);
    ctx.lineTo(0.09, -0.095);
  });
  drawClog(ctx, look, 0.0, 0);
  for (const side of [-1, 1]) {
    limb(ctx, skin, gap, 0.045, () => {
      ctx.moveTo(side * 0.17, -0.5);
      ctx.quadraticCurveTo(side * 0.32, -0.46, side * 0.33, -0.56 - wild * 0.12);
    });
  }
  const rim = [-0.28, -0.17, -0.055, 0.055, 0.17, 0.28];
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(0, -1.0);
    ctx.bezierCurveTo(0.09, -0.86, 0.23, -0.62, 0.28, -0.36);
    for (let i = 4; i >= 0; i--) ctx.quadraticCurveTo((rim[i] + rim[i + 1]) / 2, -0.4, rim[i], -0.355 + (i === 0 ? -0.005 : 0.02));
    ctx.bezierCurveTo(-0.23, -0.62, -0.09, -0.86, 0, -1.0);
    ctx.closePath();
  };
  outline();
  cut(ctx, body, gap);
  ctx.save();
  outline();
  ctx.clip();
  ctx.fillStyle = trim;
  for (const i of [0, 2, 4]) {
    ctx.beginPath();
    ctx.moveTo(0, -1.02);
    ctx.quadraticCurveTo(rim[i] * 0.72, -0.72, rim[i], -0.3);
    ctx.lineTo(rim[i + 1], -0.3);
    ctx.quadraticCurveTo(rim[i + 1] * 0.72, -0.72, 0, -1.02);
    ctx.fill();
  }
  ctx.fillStyle = ink;
  ctx.fillRect(-0.3, -0.875, 0.6, 0.026);
  ctx.restore();
  limb(ctx, ink, gap, 0.035, () => {
    ctx.moveTo(0, -1.0);
    ctx.lineTo(0, -1.06);
  });
  // Pale patch behind the face, so the eye reads on striped paper
  ctx.beginPath();
  ctx.ellipse(0.02, -0.585, 0.128, 0.115, 0, 0, TAU);
  ctx.fillStyle = body;
  ctx.fill();
  drawEye(ctx, look, 0.02, -0.6, 0.085, body);
  drawMouth(ctx, look, 0.02, -0.475, 0.1, 0.2);
};

const lantern: Spirit = (ctx, look) => {
  const { body, pale, trim, skin, ink, gap, wild } = look;
  drawLegs(ctx, look, -0.24, 0.085, skin);
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.13, -0.88);
    ctx.bezierCurveTo(-0.34, -0.8, -0.34, -0.3, -0.13, -0.22);
    ctx.lineTo(0.13, -0.22);
    ctx.bezierCurveTo(0.34, -0.3, 0.34, -0.8, 0.13, -0.88);
    ctx.closePath();
  };
  outline();
  cut(ctx, body, gap);
  ctx.save();
  outline();
  ctx.clip();
  ctx.fillStyle = pale;
  ctx.beginPath();
  ctx.ellipse(0, -0.52, 0.15, 0.42, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = trim;
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  for (let i = 1; i < 9; i++) {
    const y = -0.88 + i * 0.074;
    ctx.moveTo(-0.32, y);
    ctx.quadraticCurveTo(0, y + 0.035, 0.32, y);
  }
  ctx.stroke();
  ctx.restore();
  for (const y of [-0.93, -0.255]) {
    ctx.beginPath();
    ctx.rect(-0.15, y, 0.3, 0.06);
    cut(ctx, ink, gap, 0.03);
  }
  limb(ctx, ink, gap, 0.024, () => {
    ctx.moveTo(-0.08, -0.94);
    ctx.quadraticCurveTo(0, -1.1, 0.08, -0.94);
  });
  drawEye(ctx, look, -0.085, -0.66, 0.062, pale);
  drawEye(ctx, look, 0.105, -0.69, 0.062 + wild * 0.02, pale);
  drawMouth(ctx, look, 0.02, -0.54, 0.15, 0.27);
};

const cat: Spirit = (ctx, look) => {
  const { body, pale, trim, ink, gap, wild } = look;
  // Two tails
  for (const [side, reach] of [[-1, 0.2], [1, 0.08]]) {
    const top = -0.58 - reach * 0.7 - wild * 0.1;
    limb(ctx, body, gap, 0.058, () => {
      ctx.moveTo(-0.1, -0.14);
      ctx.bezierCurveTo(-0.42 - reach * 0.5, -0.06, -0.2 - reach, -0.4, -0.27 - reach * 0.9, top);
    });
    limb(ctx, trim, trim, 0.012, () => {
      ctx.moveTo(-0.27 - reach * 0.9, top);
      ctx.lineTo(-0.265 - reach * 0.88, top + 0.05 * Math.abs(side));
    });
  }
  drawLegs(ctx, look, -0.16, 0.085, body, 0.075);
  ctx.beginPath();
  ctx.moveTo(-0.09, -0.6);
  ctx.bezierCurveTo(-0.22, -0.42, -0.22, -0.1, -0.06, -0.09);
  ctx.lineTo(0.09, -0.09);
  ctx.bezierCurveTo(0.22, -0.1, 0.2, -0.42, 0.11, -0.6);
  ctx.closePath();
  cut(ctx, body, gap);
  ctx.fillStyle = pale;
  ctx.beginPath();
  ctx.ellipse(0.045, -0.29, 0.085, 0.165, 0, 0, TAU);
  ctx.fill();
  // Dancing paws
  limb(ctx, body, gap, 0.07, () => {
    ctx.moveTo(0.09, -0.47);
    ctx.quadraticCurveTo(0.26, -0.42, 0.29, -0.55 - wild * 0.1);
  });
  limb(ctx, body, gap, 0.07, () => {
    ctx.moveTo(-0.09, -0.46);
    ctx.quadraticCurveTo(-0.17, -0.32, -0.05, -0.31);
  });
  // Head
  ctx.beginPath();
  ctx.moveTo(-0.185, -0.98);
  ctx.quadraticCurveTo(-0.11, -0.95, -0.065, -0.895);
  ctx.quadraticCurveTo(0.02, -0.91, 0.105, -0.895);
  ctx.quadraticCurveTo(0.15, -0.95, 0.225, -0.98);
  ctx.bezierCurveTo(0.25, -0.88, 0.25, -0.8, 0.235, -0.73);
  ctx.bezierCurveTo(0.2, -0.58, -0.16, -0.58, -0.195, -0.73);
  ctx.bezierCurveTo(-0.21, -0.8, -0.21, -0.88, -0.185, -0.98);
  ctx.closePath();
  cut(ctx, body, gap);
  ctx.fillStyle = trim;
  ctx.beginPath();
  ctx.moveTo(0.02, -0.905);
  ctx.quadraticCurveTo(0.16, -0.93, 0.225, -0.98);
  ctx.quadraticCurveTo(0.25, -0.86, 0.232, -0.79);
  ctx.quadraticCurveTo(0.1, -0.8, 0.02, -0.905);
  ctx.fill();
  drawEye(ctx, look, -0.07, -0.775, 0.047, body);
  drawEye(ctx, look, 0.115, -0.775, 0.047, trim);
  const line = contrastingColor(body, [ink, gap], 1.8);
  ctx.fillStyle = look.tongue === body ? line : look.tongue;
  ctx.beginPath();
  ctx.moveTo(-0.002, -0.722);
  ctx.lineTo(0.048, -0.722);
  ctx.lineTo(0.023, -0.698);
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.013;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.025, -0.678);
  ctx.quadraticCurveTo(0.01, -0.662, 0.023, -0.694);
  ctx.quadraticCurveTo(0.036, -0.662, 0.071, -0.678);
  for (const side of [-1, 1]) {
    for (const lift of [0, 0.035]) {
      ctx.moveTo(0.023 + side * 0.13, -0.7 - lift * 0.6);
      ctx.lineTo(0.023 + side * 0.255, -0.7 - lift * 1.7);
    }
  }
  ctx.stroke();
  // Collar and bell
  limb(ctx, trim, trim, 0.012, () => {
    ctx.moveTo(-0.075, -0.6);
    ctx.quadraticCurveTo(0.02, -0.56, 0.11, -0.6);
  });
  ctx.beginPath();
  ctx.arc(0.03, -0.555, 0.034, 0, TAU);
  cut(ctx, look.glow, gap, 0.02);
};

const sandal: Spirit = (ctx, look) => {
  const { body, pale, trim, skin, ink, gap, wild } = look;
  drawLegs(ctx, look, -0.24, 0.08, skin);
  for (const side of [-1, 1]) {
    limb(ctx, skin, gap, 0.045, () => {
      ctx.moveTo(side * 0.17, -0.48);
      ctx.quadraticCurveTo(side * 0.34, -0.44, side * (0.35 - side * 0.02), -0.56 - (side > 0 ? wild * 0.16 : -0.12));
    });
  }
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(0, -0.95);
    ctx.bezierCurveTo(0.24, -0.95, 0.25, -0.72, 0.2, -0.55);
    ctx.bezierCurveTo(0.17, -0.44, 0.22, -0.2, 0, -0.17);
    ctx.bezierCurveTo(-0.22, -0.2, -0.17, -0.44, -0.2, -0.55);
    ctx.bezierCurveTo(-0.25, -0.72, -0.24, -0.95, 0, -0.95);
    ctx.closePath();
  };
  outline();
  cut(ctx, body, gap);
  ctx.save();
  outline();
  ctx.clip();
  // Woven straw
  ctx.strokeStyle = pale;
  ctx.lineWidth = 0.02;
  ctx.beginPath();
  for (let i = 0; i < 12; i++) {
    const y = -0.92 + i * 0.068;
    for (let k = -2; k < 3; k++) {
      const x = k * 0.1 + (i % 2) * 0.05;
      ctx.moveTo(x - 0.03, y - 0.012);
      ctx.lineTo(x + 0.03, y + 0.012);
    }
  }
  ctx.stroke();
  ctx.restore();
  limb(ctx, trim, gap, 0.055, () => {
    ctx.moveTo(-0.165, -0.55);
    ctx.quadraticCurveTo(-0.1, -0.76, 0, -0.82);
    ctx.quadraticCurveTo(0.1, -0.76, 0.165, -0.55);
  });
  ctx.fillStyle = trim;
  ctx.beginPath();
  ctx.arc(0, -0.835, 0.034, 0, TAU);
  ctx.fill();
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.ellipse(0.01, -0.47, 0.145, 0.15, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = ink;
  drawEye(ctx, look, 0.01, -0.54, 0.075, body);
  drawMouth(ctx, look, 0.01, -0.42, 0.095, 0.15);
};

const river: Spirit = (ctx, look) => {
  const { body, pale, trim, ink, gap, glow, wild } = look;
  drawLegs(ctx, look, -0.18, 0.075, body, 0.075);
  // Shell on the back
  ctx.beginPath();
  ctx.ellipse(-0.13, -0.37, 0.17, 0.25, 0.12, 0, TAU);
  cut(ctx, trim, gap);
  ctx.strokeStyle = contrastingColor(trim, [pale, ink], 1.3);
  ctx.lineWidth = 0.018;
  ctx.beginPath();
  ctx.moveTo(-0.28, -0.44);
  ctx.lineTo(-0.16, -0.4);
  ctx.lineTo(-0.27, -0.27);
  ctx.moveTo(-0.16, -0.4);
  ctx.lineTo(-0.14, -0.6);
  ctx.moveTo(-0.16, -0.36);
  ctx.lineTo(-0.12, -0.14);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(0.03, -0.35, 0.145, 0.235, 0, 0, TAU);
  cut(ctx, body, gap);
  ctx.beginPath();
  ctx.ellipse(0.07, -0.34, 0.09, 0.17, 0, 0, TAU);
  ctx.fillStyle = pale;
  ctx.fill();
  limb(ctx, body, gap, 0.06, () => {
    ctx.moveTo(0.05, -0.45);
    ctx.quadraticCurveTo(0.23, -0.36, 0.3, -0.5 - wild * 0.08);
  });
  // Head, fringe, water dish and beak
  ctx.beginPath();
  ctx.ellipse(0.03, -0.735, 0.19, 0.165, 0, 0, TAU);
  cut(ctx, body, gap);
  ctx.beginPath();
  const teeth = 9;
  for (let i = 0; i <= teeth; i++) {
    const t = i / teeth;
    const x = 0.03 + (t * 2 - 1) * 0.215;
    const y = -0.8 + Math.sin(t * Math.PI) * -0.02;
    if (i === 0) ctx.moveTo(x, y);
    else {
      ctx.lineTo(x - 0.215 / teeth, y + 0.075);
      ctx.lineTo(x, y);
    }
  }
  ctx.quadraticCurveTo(0.2, -0.95, 0.03, -0.95);
  ctx.quadraticCurveTo(-0.14, -0.95, -0.185, -0.8);
  ctx.closePath();
  cut(ctx, ink, gap, 0.03);
  ctx.beginPath();
  ctx.ellipse(0.03, -0.925, 0.115, 0.04, 0, 0, TAU);
  cut(ctx, pale, gap, 0.03);
  ctx.beginPath();
  ctx.moveTo(0.0, -0.69);
  ctx.quadraticCurveTo(0.13, -0.76, 0.27, -0.67);
  ctx.quadraticCurveTo(0.17, -0.61 + wild * 0.03, 0.0, -0.63);
  ctx.closePath();
  cut(ctx, glow === body ? pale : glow, gap, 0.025);
  drawEye(ctx, look, -0.045, -0.715, 0.04, body);
  drawEye(ctx, look, 0.135, -0.735, 0.04, body);
};

const kettle: Spirit = (ctx, look) => {
  const { body, pale, trim, skin, ink, gap, wild } = look;
  ctx.translate(0, -0.02);
  drawLegs(ctx, look, -0.24, 0.12, skin);
  limb(ctx, ink, gap, 0.035, () => {
    ctx.moveTo(-0.2, -0.58);
    ctx.bezierCurveTo(-0.24, -0.96, 0.24, -0.96, 0.2, -0.58);
  });
  // Spout
  ctx.beginPath();
  ctx.moveTo(0.2, -0.42);
  ctx.quadraticCurveTo(0.33, -0.44, 0.34, -0.63);
  ctx.lineTo(0.43, -0.6);
  ctx.quadraticCurveTo(0.43, -0.34, 0.2, -0.27);
  ctx.closePath();
  cut(ctx, body, gap);
  const pot = () => {
    ctx.beginPath();
    ctx.moveTo(-0.15, -0.65);
    ctx.bezierCurveTo(-0.42, -0.6, -0.38, -0.17, -0.12, -0.17);
    ctx.lineTo(0.12, -0.17);
    ctx.bezierCurveTo(0.38, -0.17, 0.42, -0.6, 0.15, -0.65);
    ctx.closePath();
  };
  pot();
  cut(ctx, body, gap);
  ctx.save();
  pot();
  ctx.clip();
  ctx.fillStyle = trim;
  ctx.beginPath();
  for (let i = -4; i < 5; i++) {
    for (const [row, y] of [-0.235, -0.195].entries()) {
      const x = (i + row * 0.5) * 0.075;
      ctx.moveTo(x + 0.014, y);
      ctx.arc(x, y, 0.014, 0, TAU);
    }
  }
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.ellipse(0, -0.655, 0.165, 0.045, 0, 0, TAU);
  cut(ctx, trim, gap, 0.03);
  ctx.beginPath();
  ctx.arc(0, -0.715, 0.035, 0, TAU);
  cut(ctx, ink, gap, 0.025);
  drawEye(ctx, look, -0.09, -0.49, 0.06, body);
  drawEye(ctx, look, 0.1, -0.49, 0.06, body);
  drawMouth(ctx, look, 0.0, -0.385, 0.1, 0.13);
  // Steam
  limb(ctx, pale, gap, 0.03, () => {
    ctx.moveTo(0.4, -0.7);
    ctx.bezierCurveTo(0.5, -0.78, 0.32, -0.84, 0.42, -0.94 - wild * 0.04);
  });
};

const monk: Spirit = (ctx, look) => {
  const { body, pale, trim, skin, ink, gap, glow } = look;
  const swing = Math.sin(look.step) * 0.05;
  for (const side of [-1, 1]) {
    limb(ctx, skin, gap, 0.05, () => {
      ctx.moveTo(side * 0.07, -0.2);
      ctx.lineTo(side * (0.07 + swing), -0.1);
    });
    drawClog(ctx, look, side * (0.07 + swing) - 0.02, 0);
  }
  // Lantern on a pole
  limb(ctx, ink, gap, 0.024, () => {
    ctx.moveTo(0.16, -0.36);
    ctx.quadraticCurveTo(0.3, -0.6, 0.43, -0.6);
    ctx.lineTo(0.43, -0.53);
  });
  ctx.beginPath();
  ctx.ellipse(0.43, -0.42, 0.075, 0.1, 0, 0, TAU);
  cut(ctx, glow, gap, 0.035);
  ctx.strokeStyle = lerpColor(glow, ink, 0.45);
  ctx.lineWidth = 0.011;
  ctx.beginPath();
  for (const y of [-0.46, -0.42, -0.38]) {
    ctx.moveTo(0.362, y);
    ctx.quadraticCurveTo(0.43, y + 0.02, 0.498, y);
  }
  ctx.stroke();
  // Robe
  const robe = () => {
    ctx.beginPath();
    ctx.moveTo(-0.1, -0.6);
    ctx.quadraticCurveTo(-0.2, -0.34, -0.23, -0.15);
    ctx.quadraticCurveTo(0, -0.11, 0.21, -0.15);
    ctx.quadraticCurveTo(0.19, -0.36, 0.12, -0.6);
    ctx.closePath();
  };
  robe();
  cut(ctx, body, gap);
  ctx.save();
  robe();
  ctx.clip();
  ctx.fillStyle = trim;
  ctx.beginPath();
  for (let row = 0; row < 5; row++) {
    for (let i = -3; i < 4; i++) {
      const [x, y] = [(i + (row % 2) * 0.5) * 0.1, -0.2 - row * 0.085];
      ctx.moveTo(x + 0.019, y);
      ctx.arc(x, y, 0.019, 0, TAU);
    }
  }
  ctx.fill();
  ctx.restore();
  limb(ctx, body, gap, 0.085, () => {
    ctx.moveTo(-0.02, -0.46);
    ctx.quadraticCurveTo(0.06, -0.33, 0.15, -0.37);
  });
  ctx.beginPath();
  ctx.arc(0.175, -0.375, 0.035, 0, TAU);
  cut(ctx, skin, gap, 0.02);
  // Head with one eye under a straw hat
  ctx.beginPath();
  ctx.ellipse(0.02, -0.68, 0.165, 0.15, 0, 0, TAU);
  cut(ctx, skin, gap);
  drawEye(ctx, look, 0.05, -0.68, 0.075, skin);
  if (look.wild > 0.35) drawMouth(ctx, look, 0.05, -0.59, 0.05, 0.1);
  ctx.beginPath();
  ctx.moveTo(-0.29, -0.735);
  ctx.quadraticCurveTo(-0.08, -0.98, 0.02, -1.0);
  ctx.quadraticCurveTo(0.12, -0.98, 0.33, -0.735);
  ctx.quadraticCurveTo(0.02, -0.82, -0.29, -0.735);
  ctx.closePath();
  const straw = contrastingColor(body, [glow, trim, pale], 1.2);
  cut(ctx, straw, gap);
  ctx.strokeStyle = lerpColor(straw, ink, 0.4);
  ctx.lineWidth = 0.012;
  ctx.beginPath();
  for (const x of [-0.16, -0.05, 0.02, 0.09, 0.2]) {
    ctx.moveTo(0.02 + (x - 0.02) * 0.12, -0.97);
    ctx.lineTo(x * 1.05, -0.79 + Math.abs(x - 0.02) * 0.12);
  }
  ctx.stroke();
};

const SPIRITS: readonly Spirit[] = [umbrella, cat, lantern, river, sandal, monk, kettle];

/** Spirit flame with its tail blown back; its round end fits radius 1. */
function drawFlame(ctx: Ctx, outer: string, inner: string, gap: string, face: string | undefined) {
  const trace = (s: number) => {
    ctx.beginPath();
    ctx.moveTo(0.95 * s, 0.1 * s);
    ctx.bezierCurveTo(1.0 * s, 1.15 * s, -0.95 * s, 1.25 * s, -1.0 * s, 0.1 * s);
    ctx.bezierCurveTo(-1.05 * s, -0.8 * s, -1.2 * s, -1.3 * s, -2.1 * s, -1.9 * s);
    ctx.bezierCurveTo(-1.0 * s, -2.0 * s, 0.85 * s, -1.4 * s, 0.95 * s, 0.1 * s);
    ctx.closePath();
  };
  trace(1);
  cut(ctx, outer, gap, 0.32);
  ctx.save();
  ctx.translate(0.06, 0.2);
  trace(0.6);
  ctx.fillStyle = inner;
  ctx.fill();
  ctx.restore();
  if (!face) return;
  ctx.fillStyle = face;
  ctx.beginPath();
  for (const x of [-0.18, 0.36]) {
    ctx.moveTo(x + 0.13, 0.18);
    ctx.ellipse(x, 0.18, 0.13, 0.2, 0, 0, TAU);
  }
  ctx.fill();
}

// scheme-mode: semantic — bg night sky and gaps, the most yellow foreground for the moon, cool tints for hills
export const yokaiNightParade: PatternGenerator = {
  name: 'yokai-night-parade',
  displayName: 'Yokai Night Parade',
  description:
    'Friendly folk spirits walk over low hills under a huge moon: a one-eyed umbrella, a paper lantern with a tongue, a two-tailed cat, a sandal with a face and drifting flames. Japanese yokai, Halloween.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crowd = getParam(options, paramDefs, 'crowd');
    const spookiness = getParam(options, paramDefs, 'spookiness');
    const flames = getParam(options, paramDefs, 'flames');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const clear = pool.filter((color) => contrastRatio(color, bg) >= (night ? 2.3 : 1.6));
    const bright = withoutColor(clear.length > 1 ? clear : pool, ink);
    const moonColor = nearestHue(bright, 46);
    const cool = nearestHue(bright, 235);
    const fleshy = nearestHue(bright, 16);
    const skin = lerpColor(fleshy, bg, 0.3);

    const { width, height } = enterVisibleFrame(ctx, options);
    const marginX = ((oversample - 1) * width) / 2;
    const marginY = ((oversample - 1) * height) / 2;
    const short = Math.min(width, height);
    const unit = short / granularity;
    const heading = whole() < 0.5 ? 1 : -1;

    // ── Moon, stars and bands of mist
    const moonX = width * (0.26 + whole() * 0.48);
    const moonR = short * (0.31 + whole() * 0.04);
    const moonY = Math.max(moonR * 0.9, height * 0.36);
    const stars = tossLayout(rand, {
      width: width * oversample,
      height: height * oversample,
      granularity: granularity * oversample,
      gap: 0.05,
      tiers: unit < 260 ? [] : [{ radius: 0.012, jitter: 0.4, fill: 0.35 }],
      accept: (x, y) => Math.hypot(x - marginX - moonX, y - marginY - moonY) > moonR * 1.12,
    });
    ctx.fillStyle = lerpColor(bg, moonColor, 0.8);
    ctx.beginPath();
    for (const { x, y, r } of stars) {
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * TAU;
        const d = i % 2 ? r * 0.36 : r;
        if (i === 0) ctx.moveTo(x - marginX + d, y - marginY);
        else ctx.lineTo(x - marginX + Math.cos(angle) * d, y - marginY + Math.sin(angle) * d);
      }
      ctx.closePath();
    }
    ctx.fill();
    ctx.fillStyle = lerpColor(bg, moonColor, 0.22);
    ctx.beginPath();
    ctx.arc(moonX, moonY, moonR * 1.13, 0, TAU);
    ctx.fill();
    ctx.fillStyle = lerpColor(moonColor, bg, night ? 0.06 : 0);
    ctx.beginPath();
    ctx.arc(moonX, moonY, moonR, 0, TAU);
    ctx.fill();
    ctx.fillStyle = lerpColor(moonColor, bg, 0.26);
    ctx.beginPath();
    for (const [x, y, r] of [[-0.42, -0.3, 0.19], [0.32, -0.5, 0.12], [0.5, 0.06, 0.2], [-0.12, 0.16, 0.13], [-0.6, 0.22, 0.09]]) {
      ctx.moveTo(moonX + (x + r) * moonR, moonY + y * moonR);
      ctx.arc(moonX + x * moonR, moonY + y * moonR, r * moonR, 0, TAU);
    }
    ctx.fill();

    const mist = lerpColor(bg, cool, night ? 0.32 : 0.24);
    for (let i = 0; i < 4; i++) {
      const x = moonX + (i % 2 ? 1 : -1) * short * (0.2 + whole() * 0.45);
      const y = height * (0.09 + i * 0.075) + whole() * height * 0.03;
      const bar = short * 0.034;
      const length = short * (0.32 + whole() * 0.3);
      const step = (whole() - 0.5) * length * 0.7;
      ctx.fillStyle = mist;
      ctx.beginPath();
      for (const [dx, dy, part] of [[0, 0, 1], [step, bar * 0.98, 0.62]]) {
        const [left, right] = [x + dx - (length * part) / 2, x + dx + (length * part) / 2];
        ctx.moveTo(left, y + dy - bar / 2);
        ctx.lineTo(right, y + dy - bar / 2);
        ctx.arc(right, y + dy, bar / 2, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(left, y + dy + bar / 2);
        ctx.arc(left, y + dy, bar / 2, Math.PI / 2, Math.PI * 1.5);
      }
      ctx.fill();
    }

    // ── Rows of hills, planned from the front row up
    const crest = height * 0.41;
    const front = height * 0.95;
    const nearOf = (y: number) => Math.max(0, Math.min(1, (y - crest) / (front - crest)));
    const rows: { y: number; near: number }[] = [];
    for (let y = front; y > crest - 0.02 * unit; y -= (0.15 + 0.18 * nearOf(y)) * unit) rows.push({ y, near: nearOf(y) });
    rows.reverse();
    const firstRow = rows.length;

    const drawSpiritFlame = (x: number, y: number, r: number, random: Rand) => {
      const color = random() < 0.55 ? nearestHue(bright, 205) : bright[Math.floor(random() * bright.length)];
      const inner = lerpColor(color, bg, night ? 0.45 : 0.6);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((random() - 0.5) * 0.5);
      ctx.scale(r * heading, r);
      drawFlame(ctx, color, inner, bg, random() < 0.6 ? contrastingColor(inner, [ink, color], 1.8) : undefined);
      ctx.restore();
    };

    for (const [index, { y: base, near }] of rows.entries()) {
      // Count rows from the front, so a row keeps its spirits when more rows fit behind it.
      const row = firstRow - index;
      const own = place(0, row);
      const [a, b, slide, shift] = [own() * TAU, own() * TAU, own(), Math.floor(own() * 7)];
      // Any step from 2 to 5 brings on all seven spirits in turn, in another order.
      const cast = 2 + Math.floor(own() * 4);
      const swell = (0.018 + 0.02 * near) * unit;
      const ground = (x: number) => base + Math.sin((x / unit) * 1.9 + a) * swell + Math.sin((x / unit) * 4.3 + b) * swell * 0.3;
      const tint = night ? 0.18 + 0.3 * near : 0.22 + 0.5 * near;
      const hill = lerpColor(bg, cool, tint);
      const size = HEIGHT * unit * (0.42 + 0.58 * near);

      ctx.fillStyle = hill;
      ctx.beginPath();
      ctx.moveTo(-marginX, height + marginY);
      const slice = Math.max(2, 0.03 * unit);
      for (let i = Math.floor(-marginX / slice); i * slice <= width + marginX + slice; i++) ctx.lineTo(i * slice, ground(i * slice));
      ctx.lineTo(width + marginX, height + marginY);
      ctx.fill();

      // Pampas grass on the hill
      const blade = 0.17 * size;
      ctx.lineCap = 'round';
      const grass = lerpColor(hill, contrastingColor(hill, [night ? ink : cool, ink, bg], 1.25), 0.45);
      for (let i = Math.floor(-marginX / blade) - 1; i * blade <= width + marginX + blade; i++) {
        const random = place(1, row, i);
        if (random() > 0.34) continue;
        const x = (i + random()) * blade;
        const y = ground(x) + 0.012 * unit;
        ctx.strokeStyle = grass;
        for (let k = 0; k < 3; k++) {
          const lean = (random() - 0.3) * 0.2 * size * heading;
          const tall = (0.14 + random() * 0.18) * size;
          ctx.lineWidth = 0.011 * size;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(x + lean * 0.2, y - tall * 0.7, x + lean, y - tall);
          ctx.stroke();
          ctx.lineWidth = 0.03 * size;
          ctx.beginPath();
          ctx.moveTo(x + lean * 0.62, y - tall * 0.86);
          ctx.quadraticCurveTo(x + lean * 0.85, y - tall * 1.0, x + lean * 1.35, y - tall * 0.98);
          ctx.stroke();
        }
      }

      // The procession
      const gap = 0.74 * size;
      for (let i = Math.floor(-marginX / gap - slide) - 1; (i + slide) * gap <= width + marginX + gap; i++) {
        const random = place(2, row, i);
        const [chance, dx, scalePick, bodyPick, trimPick, step, mood, extra] = Array.from({ length: 8 }, random);
        const x = (i + slide + (dx - 0.5) * 0.16) * gap;
        const y = ground(x) + 0.02 * size;
        const kind = (((i * cast + shift) % 7) + 7) % 7;
        if (extra < 0.32 * flames + 0.06) {
          drawSpiritFlame(x + gap * 0.5, y - size * (0.62 + random() * 0.3), size * (0.075 + random() * 0.03), random);
        }
        if (chance > crowd && ((i % 3) + 3) % 3 !== 0) continue;
        const body = bright[Math.floor(bodyPick * bright.length)];
        const rest = withoutColor(bright, body);
        const trim = contrastingColor(body, [rest[Math.floor(trimPick * rest.length)], bg, ink], 1.35);
        const scale = size * (0.82 + scalePick * 0.26);
        const look: Look = {
          body,
          trim,
          pale: lerpColor(body, bg, 0.62),
          skin: body === fleshy && bright.length > 1 ? lerpColor(rest[0], bg, 0.35) : skin,
          ink,
          tongue: nearestHue(withoutColor(bright, body), 0),
          gap: bg,
          glow: contrastingColor(bg, [moonColor], 1.2),
          wild: Math.max(0, Math.min(1, spookiness + (mood - 0.5) * 0.36)),
          step: step * TAU,
        };
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(scale * heading, scale);
        ctx.rotate((mood - 0.35) * 0.16 * (0.4 + spookiness));
        SPIRITS[kind](ctx, look);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
