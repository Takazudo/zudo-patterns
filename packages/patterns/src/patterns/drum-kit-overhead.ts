import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drumSize', label: 'Drum Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'kitMix', label: 'Kit Mix (small to grand)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'soundRings', label: 'Sound Rings', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

/** One metre at drum size 1, as a share of the canvas's short side. */
const METRE = 0.485;
const COL = 2.14;
const ROW = 1.86;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface Colors {
  bg: string;
  floor: string;
  board: string;
  light: string;
  ink: string;
  metal: string;
  metalDark: string;
  brass: string;
  skin: string;
  rubber: string;
  wood: string;
  sound: string;
  shade: string;
  brights: string[];
  /** Direction of the light in the current kit's own space. */
  sun: number;
  /** One pixel in metres. */
  px: number;
}

// ── Drawing helpers ─────────────────────────────────────────────────────────

function disc(ctx: Ctx, color: string, x: number, y: number, r: number, ry = r, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, r, ry, turn, 0, TAU);
  ctx.fill();
}

function ring(ctx: Ctx, color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, r, from, to);
  ctx.stroke();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function slab(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function at(ctx: Ctx, x: number, y: number, turn: number, draw: () => void, size = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  if (size !== 1) ctx.scale(size, size);
  draw();
  ctx.restore();
}

const away = (sun: number, far: number): Dot => [Math.cos(sun + Math.PI) * far, Math.sin(sun + Math.PI) * far];

// ── Drums and cymbals ───────────────────────────────────────────────────────

interface Finish {
  shell: string;
  second: string;
  hoop: string;
  wrap: number;
}

/** One drum from above. `height` moves its shadow and shows more of the shell. */
function drawDrum(ctx: Ctx, x: number, y: number, r: number, height: number, finish: Finish, rand: Rand, colors: Colors) {
  const [face, wear, turn] = rolls(rand, 3);
  const { sun, px, ink, light } = colors;
  const [sx, sy] = away(sun, 0.05 + height * 0.1);
  const [dx, dy] = away(sun, 0.03 + height * 0.02);
  disc(ctx, colors.shade, x + sx, y + sy, r * 1.04);
  disc(ctx, colors.bg, x + dx * 0.5, y + dy * 0.5, r + 0.026);
  disc(ctx, colors.bg, x, y, r + 0.024);
  disc(ctx, finish.shell, x + dx, y + dy, r);
  const lugs = r > 0.2 ? 10 : r > 0.16 ? 8 : 6;
  for (let i = 0; i < lugs; i++) {
    const angle = turn + (i / lugs) * TAU;
    at(ctx, x + Math.cos(angle) * r, y + Math.sin(angle) * r, angle, () => {
      slab(ctx, colors.bg, -0.012, -0.022, 0.044, 0.044, 0.012);
      slab(ctx, colors.metalDark, -0.01, -0.015, 0.034, 0.03, 0.008);
    });
  }
  // Hoop, skin and the inner edge of the hoop
  disc(ctx, finish.hoop, x, y, r);
  ring(ctx, withAlpha(light, 0.75), Math.max(0.007, px * 0.8), x, y, r - 0.008, sun - 0.8, sun + 0.8);
  ring(ctx, withAlpha(ink, 0.35), 0.008, x, y, r - 0.008, sun + Math.PI - 1, sun + Math.PI + 1);
  const inner = r - 0.028;
  disc(ctx, lerpColor(colors.skin, ink, 0.3), x, y, inner + 0.006);
  disc(ctx, colors.skin, x + dx * 0.12, y + dy * 0.12, inner - 0.004);
  if (face < 0.22) {
    ring(ctx, lerpColor(colors.skin, ink, 0.12), Math.max(0.006, px * 0.8), x, y, inner * 0.8);
    disc(ctx, lerpColor(colors.skin, ink, 0.09), x, y, inner * 0.36, inner * 0.33);
  } else if (face < 0.48) {
    disc(ctx, finish.second, x, y, inner * 0.44);
    ring(ctx, lerpColor(colors.skin, ink, 0.12), Math.max(0.006, px * 0.8), x, y, inner * 0.82);
  } else if (face < 0.74) {
    ring(ctx, finish.second, inner * 0.13, x, y, inner * 0.72);
    disc(ctx, lerpColor(colors.skin, ink, 0.09), x, y, inner * 0.3);
  } else {
    disc(ctx, lerpColor(colors.skin, finish.shell, 0.5), x, y, inner - 0.004);
    ring(ctx, lerpColor(colors.skin, finish.shell, 0.8), Math.max(0.006, px * 0.8), x, y, inner * 0.8);
  }
  // Where the sticks have worn the coating
  if (px < 0.004) {
    ctx.strokeStyle = withAlpha(ink, 0.2);
    ctx.lineWidth = 0.004;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const angle = wear * TAU + i * 2.4;
      const [mx, my] = [x + Math.cos(angle) * inner * 0.2 * (1 + (i % 3) * 0.4), y + Math.sin(angle) * inner * 0.2 * (1 + (i % 3) * 0.4)];
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + Math.cos(angle + 0.7) * 0.03, my + Math.sin(angle + 0.7) * 0.03);
    }
    ctx.stroke();
  }
}

/** Real metal shines in two opposite wedges that point along the light. */
function drawCymbal(ctx: Ctx, x: number, y: number, r: number, height: number, tint: number, rand: Rand, colors: Colors) {
  const [tilt, grooves, turn] = rolls(rand, 3);
  const { sun, px, ink, light, brass } = colors;
  const metal = lerpColor(brass, tint < 0.5 ? light : ink, tint < 0.5 ? 0.22 * (1 - tint * 2) : (tint - 0.5) * 0.36);
  const [sx, sy] = away(sun, 0.07 + height * 0.12);
  disc(ctx, colors.shade, x + sx, y + sy, r * 0.99);
  at(ctx, x, y, turn * TAU, () => {
    ctx.scale(1, 0.95 + tilt * 0.05);
    ctx.rotate(-turn * TAU);
    disc(ctx, colors.bg, 0, 0, r + 0.014);
    disc(ctx, metal, 0, 0, r);
    const wedges = (color: string, angle: number, half: number, strength: number, radius: number) => {
      ctx.fillStyle = withAlpha(color, strength);
      for (const k of [1, 0.72, 0.46, 0.22]) {
        ctx.beginPath();
        for (const flip of [0, Math.PI]) {
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, radius, angle + flip - half * k, angle + flip + half * k);
          ctx.closePath();
        }
        ctx.fill();
      }
    };
    wedges(ink, sun + Math.PI / 2, 0.85, 0.11, r);
    wedges(light, sun, 0.46, 0.33, r);
    const count = Math.min(Math.round(r * (44 + grooves * 14)), Math.floor((r * 0.7) / Math.max(px * 2.6, 0.001)));
    ctx.strokeStyle = withAlpha(ink, 0.2);
    ctx.lineWidth = Math.max(0.0035, px * 0.55);
    ctx.beginPath();
    for (let i = 1; i < count; i++) {
      const radius = mix(r * 0.31, r, i / count);
      ctx.moveTo(radius, 0);
      ctx.arc(0, 0, radius, 0, TAU);
    }
    ctx.stroke();
    ring(ctx, withAlpha(light, 0.6), Math.max(0.006, px * 0.7), 0, 0, r - 0.006, sun - 0.7, sun + 0.7);
    ring(ctx, withAlpha(ink, 0.35), 0.008, 0, 0, r - 0.005, sun + Math.PI - 0.9, sun + Math.PI + 0.9);
    // The bell
    disc(ctx, lerpColor(metal, ink, 0.3), 0, 0, r * 0.27);
    disc(ctx, metal, 0, 0, r * 0.25);
    wedges(ink, sun + Math.PI / 2, 0.8, 0.1, r * 0.25);
    wedges(light, sun, 0.5, 0.34, r * 0.25);
  });
  disc(ctx, colors.rubber, x, y, 0.032);
  at(ctx, x, y, turn * TAU, () => slab(ctx, colors.metal, -0.032, -0.009, 0.064, 0.018, 0.008));
  disc(ctx, colors.metal, x, y, 0.014);
}

/** Tripod and boom arm under a cymbal. */
function drawStand(ctx: Ctx, from: Dot, to: Dot, turn: number, colors: Colors, reach = 0.2) {
  const w = Math.max(0.018, colors.px * 1.4);
  const [sx, sy] = away(colors.sun, 0.03);
  for (const [color, dx, dy, grow] of [[colors.shade, sx, sy, 0], [colors.bg, 0, 0, 0.018], [colors.metalDark, 0, 0, 0]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w + grow;
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const angle = turn + (i / 3) * TAU;
      ctx.moveTo(from[0] + dx, from[1] + dy);
      ctx.lineTo(from[0] + dx + Math.cos(angle) * reach, from[1] + dy + Math.sin(angle) * reach);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 3; i++) {
    const angle = turn + (i / 3) * TAU;
    disc(ctx, colors.rubber, from[0] + Math.cos(angle) * reach, from[1] + Math.sin(angle) * reach, 0.021);
  }
  line(ctx, colors.bg, w * 1.3 + 0.018, [from, to]);
  line(ctx, colors.metal, w * 1.3, [from, to]);
  disc(ctx, colors.metalDark, from[0], from[1], 0.03);
  disc(ctx, colors.metal, from[0], from[1], 0.015);
}

/** The bass drum lies on its side, so its shell with the wrap shows. */
function drawBass(ctx: Ctx, w: number, d: number, finish: Finish, rand: Rand, colors: Colors) {
  const [phase] = rolls(rand, 1);
  const { sun, ink, light } = colors;
  const [sx, sy] = away(sun, 0.09);
  slab(ctx, colors.shade, -w / 2 + sx, -d + sy, w, d, 0.03);
  for (const s of [-1, 1]) {
    line(ctx, colors.bg, 0.042, [[s * w * 0.42, -d * 0.84], [s * (w / 2 + 0.12), -d - 0.03]]);
    line(ctx, colors.metalDark, 0.022, [[s * w * 0.42, -d * 0.84], [s * (w / 2 + 0.12), -d - 0.03]]);
    disc(ctx, colors.rubber, s * (w / 2 + 0.12), -d - 0.03, 0.02);
  }
  slab(ctx, colors.bg, -w / 2 - 0.035, -d - 0.035, w + 0.07, d + 0.07, 0.03);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2, -d, w, d);
  ctx.clip();
  slab(ctx, finish.shell, -w / 2, -d, w, d);
  ctx.fillStyle = finish.second;
  if (finish.wrap < 0.28) {
    for (let i = 0; i < 70; i++) {
      const [x, y] = [((i * 0.618 + phase) % 1) * w - w / 2, -((i * 0.377 + phase * 3) % 1) * d];
      disc(ctx, i % 3 ? finish.second : light, x, y, i % 4 ? 0.008 : 0.012);
    }
  } else if (finish.wrap < 0.52) {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) ctx.rect(-w / 2 + (i + 0.3) * (w / 5), -d, (w / 5) * 0.4, d);
    ctx.fill();
  } else if (finish.wrap < 0.76) {
    ctx.beginPath();
    for (let row = 0; row < 3; row++) {
      for (let col = -1; col < 5; col++) {
        const [x, y] = [-w / 2 + (col + (row % 2) * 0.5 + 0.5) * (w / 4), -d + (row + 0.5) * (d / 3)];
        ctx.moveTo(x, y - d / 6.4);
        ctx.lineTo(x + w / 9.5, y);
        ctx.lineTo(x, y + d / 6.4);
        ctx.lineTo(x - w / 9.5, y);
        ctx.closePath();
      }
    }
    ctx.fill();
  } else {
    ctx.strokeStyle = finish.second;
    ctx.lineWidth = 0.026;
    for (let i = 0; i < 7; i++) {
      ctx.beginPath();
      for (let k = 0; k <= 12; k++) {
        const x = -w / 2 + (k / 12) * w;
        ctx.lineTo(x, -d + (i + 0.2) * (d / 6.4) + 0.028 * Math.sin(k * 0.9 + i * 0.7 + phase * TAU));
      }
      ctx.stroke();
    }
  }
  // A round shell: light along the middle, shade towards both sides
  for (const [from, to, color, strength] of [[-0.5, -0.36, ink, 0.24], [-0.5, -0.24, ink, 0.14], [0.26, 0.5, ink, 0.2], [0.38, 0.5, ink, 0.24], [-0.1, 0.03, light, 0.3]] as const) {
    ctx.fillStyle = withAlpha(color, strength);
    ctx.fillRect(from * w, -d, (to - from) * w, d);
  }
  ctx.restore();
  for (const y of [-d - 0.018, -0.03]) {
    slab(ctx, colors.bg, -w / 2 - 0.034, y - 0.012, w + 0.068, 0.062, 0.016);
    slab(ctx, finish.hoop, -w / 2 - 0.024, y - 0.002, w + 0.048, 0.042, 0.01);
    slab(ctx, withAlpha(light, 0.45), -w * 0.14, y + 0.004, w * 0.18, 0.012, 0.005);
  }
  for (const x of [-0.36, -0.13, 0.13, 0.36]) {
    slab(ctx, colors.metalDark, x * w - 0.012, -d + 0.02, 0.024, d - 0.05, 0.006);
    slab(ctx, colors.metal, x * w - 0.018, -d * 0.62, 0.036, d * 0.24, 0.01);
  }
}

function drawPedal(ctx: Ctx, x: number, y: number, turn: number, beater: boolean, colors: Colors) {
  at(ctx, x, y, turn, () => {
    const [sx, sy] = away(colors.sun - turn, 0.028);
    slab(ctx, colors.shade, -0.055 + sx, -0.02 + sy, 0.11, 0.29, 0.02);
    slab(ctx, colors.bg, -0.066, -0.032, 0.132, 0.314, 0.028);
    slab(ctx, colors.metalDark, -0.055, -0.02, 0.11, 0.29, 0.02);
    slab(ctx, colors.metal, -0.04, 0.0, 0.08, 0.2, 0.014);
    for (let i = 0; i < 4; i++) slab(ctx, colors.rubber, -0.026, 0.02 + i * 0.042, 0.052, 0.018, 0.005);
    slab(ctx, colors.metalDark, -0.04, 0.215, 0.08, 0.04, 0.01);
    if (beater) {
      line(ctx, colors.metal, 0.016, [[0, 0], [0, -0.07]]);
      line(ctx, colors.metalDark, 0.022, [[-0.08, -0.015], [0.08, -0.015]]);
      disc(ctx, colors.bg, 0, -0.085, 0.04, 0.032);
      disc(ctx, colors.skin, 0, -0.085, 0.032, 0.025);
    }
  });
}

function drawStick(ctx: Ctx, x: number, y: number, turn: number, high: number, colors: Colors, color = colors.wood) {
  at(ctx, x, y, turn, () => {
    const shape = (grow: number) => {
      ctx.beginPath();
      ctx.moveTo(-0.2, -0.013 - grow);
      ctx.lineTo(0.12, -0.012 - grow);
      ctx.quadraticCurveTo(0.17, -0.009 - grow, 0.19, -0.006 - grow);
      ctx.arc(0.203, 0, 0.0125 + grow, -2.2, 2.2);
      ctx.quadraticCurveTo(0.17, 0.009 + grow, 0.12, 0.012 + grow);
      ctx.lineTo(-0.2, 0.013 + grow);
      ctx.arc(-0.2, 0, 0.013 + grow, Math.PI / 2, -Math.PI / 2);
      ctx.closePath();
    };
    const [sx, sy] = away(colors.sun - turn, 0.012 + high * 0.03);
    ctx.save();
    ctx.translate(sx, sy);
    shape(0);
    ctx.fillStyle = withAlpha(colors.ink, 0.35);
    ctx.fill();
    ctx.restore();
    shape(0.008);
    ctx.fillStyle = colors.bg;
    ctx.fill();
    shape(0);
    ctx.fillStyle = color;
    ctx.fill();
    line(ctx, withAlpha(colors.light, 0.5), 0.005, [[-0.18, -0.005], [0.1, -0.005]]);
  });
}

function drawThrone(ctx: Ctx, x: number, y: number, finish: Finish, rand: Rand, colors: Colors) {
  const [kind, turn] = rolls(rand, 2);
  drawStand(ctx, [x, y], [x, y], turn * TAU, colors, 0.26);
  const [sx, sy] = away(colors.sun, 0.08);
  disc(ctx, colors.shade, x + sx, y + sy, 0.19);
  disc(ctx, colors.bg, x, y, 0.204);
  disc(ctx, lerpColor(finish.shell, colors.ink, 0.35), x, y, 0.19);
  disc(ctx, finish.shell, x, y, 0.17);
  if (kind < 0.5) {
    ctx.fillStyle = finish.second;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const angle = turn * TAU + (i / 5) * TAU;
      ctx.moveTo(x, y);
      ctx.arc(x, y, 0.17, angle, angle + TAU / 10);
      ctx.closePath();
    }
    ctx.fill();
  } else {
    ring(ctx, finish.second, 0.02, x, y, 0.13);
    ring(ctx, finish.second, 0.012, x, y, 0.07);
  }
  disc(ctx, lerpColor(finish.shell, colors.ink, 0.35), x, y, 0.02);
  ring(ctx, withAlpha(colors.light, 0.4), 0.012, x, y, 0.15, colors.sun - 0.6, colors.sun + 0.6);
}

// ── The rug ─────────────────────────────────────────────────────────────────

function drawRug(ctx: Ctx, w: number, h: number, rand: Rand, colors: Colors) {
  const [a, b, kind, c] = rolls(rand, 4);
  const { floor, px } = colors;
  const first = pick(colors.brights, a);
  const second = pick(withoutColor(colors.brights, first), b);
  const ground = lerpColor(floor, first, 0.46);
  // Close tones keep the rug quiet below the drums.
  const mark = lerpColor(ground, second, 0.36);
  const pale = lerpColor(ground, contrastingColor(ground, [colors.light, colors.ink], 1.5), 0.26);
  const [sx, sy] = away(colors.sun, 0.022);
  slab(ctx, colors.shade, -w / 2 + sx, -h / 2 + sy, w, h);
  ctx.strokeStyle = lerpColor(ground, colors.light, 0.45);
  ctx.lineWidth = Math.max(0.008, px);
  ctx.beginPath();
  for (let y = -h / 2 + 0.012; y < h / 2; y += Math.max(0.028, px * 3)) {
    for (const s of [-1, 1]) {
      ctx.moveTo(s * (w / 2), y);
      ctx.lineTo(s * (w / 2 + 0.055), y + 0.006 * Math.sin(y * 90));
    }
  }
  ctx.stroke();
  slab(ctx, ground, -w / 2, -h / 2, w, h);
  for (const [inset, width, color] of [[0.035, 0.022, mark], [0.17, 0.014, mark], [0.2, 0.01, pale]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, px);
    ctx.strokeRect(-w / 2 + inset, -h / 2 + inset, w - inset * 2, h - inset * 2);
  }
  // Border of diamonds
  const diamond = (x: number, y: number, r: number, ry = r) => {
    ctx.moveTo(x, y - ry);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + ry);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  };
  ctx.fillStyle = mark;
  ctx.beginPath();
  const [nx, ny] = [Math.round((w - 0.2) / 0.12), Math.round((h - 0.2) / 0.12)];
  for (let i = 0; i <= nx; i++) for (const s of [-1, 1]) diamond(-w / 2 + 0.103 + (i / nx) * (w - 0.206), s * (h / 2 - 0.103), 0.036, 0.042);
  for (let i = 1; i < ny; i++) for (const s of [-1, 1]) diamond(s * (w / 2 - 0.103), -h / 2 + 0.103 + (i / ny) * (h - 0.206), 0.036, 0.042);
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2 + 0.22, -h / 2 + 0.22, w - 0.44, h - 0.44);
  ctx.clip();
  if (kind < 0.4) {
    // Medallion
    for (const [r, color] of [[0.62, mark], [0.56, ground], [0.46, pale], [0.38, mark], [0.24, ground], [0.14, pale]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < 48; i++) {
        const angle = (i / 48) * TAU;
        const k = r * (1 + 0.09 * Math.cos(angle * 8 + c * 3));
        ctx.lineTo(Math.cos(angle) * k * 1.2, Math.sin(angle) * k);
      }
      ctx.fill();
    }
  } else if (kind < 0.7) {
    ctx.strokeStyle = mark;
    ctx.lineWidth = 0.014;
    ctx.beginPath();
    for (let i = -9; i <= 9; i++) {
      ctx.moveTo(i * 0.2 - 1, -1);
      ctx.lineTo(i * 0.2 + 1, 1);
      ctx.moveTo(i * 0.2 + 1, -1);
      ctx.lineTo(i * 0.2 - 1, 1);
    }
    ctx.stroke();
    ctx.fillStyle = pale;
    ctx.beginPath();
    for (let row = -9; row <= 9; row++) for (let col = -9; col <= 9; col++) if ((row + col) % 2 !== 0) diamond(col * 0.1, row * 0.1, 0.03);
    ctx.fill();
  } else {
    for (let row = -7; row <= 7; row++) {
      ctx.fillStyle = row % 2 ? mark : pale;
      ctx.beginPath();
      if (row % 2) for (let i = -12; i <= 12; i++) diamond(i * 0.14, row * 0.1, 0.05, 0.036);
      else ctx.rect(-2, row * 0.1 - 0.008, 4, 0.016);
      ctx.fill();
    }
  }
  ctx.restore();
}

// ── Things between the kits ─────────────────────────────────────────────────

const EXTRAS = ['bongos', 'cable', 'tambourine', 'sticks', 'maracas', 'cat', 'cowbell', 'case'] as const;

function drawExtra(ctx: Ctx, kind: (typeof EXTRAS)[number], rand: Rand, colors: Colors) {
  const [a, b, turn] = rolls(rand, 3);
  const { ink, light } = colors;
  const first = pick(colors.brights, a);
  const second = contrastingColor(first, [pick(withoutColor(colors.brights, first), b), light, ink], 1.4);
  const [sx, sy] = away(colors.sun, 0.035);
  if (kind === 'bongos') {
    const finish: Finish = { shell: first, second, hoop: colors.metal, wrap: 0 };
    slab(ctx, colors.bg, -0.09, -0.05, 0.18, 0.1, 0.02);
    slab(ctx, lerpColor(first, ink, 0.3), -0.08, -0.035, 0.16, 0.07, 0.02);
    drawDrum(ctx, -0.13, 0, 0.12, 0.3, finish, forkRand(rand), colors);
    drawDrum(ctx, 0.14, 0, 0.145, 0.3, finish, forkRand(rand), colors);
  } else if (kind === 'cable') {
    const trace = () => {
      ctx.beginPath();
      for (let i = 0; i <= 70; i++) {
        const angle = (i / 70) * TAU * 3.2;
        const r = 0.16 + 0.022 * Math.sin(i * 0.33) + i * 0.0002;
        ctx.lineTo(Math.cos(angle) * r + 0.014 * Math.sin(i * 0.17), Math.sin(angle) * r * 0.94 + 0.012 * Math.cos(i * 0.21));
      }
      ctx.quadraticCurveTo(0.22, 0.2, 0.3, 0.14);
      ctx.stroke();
    };
    for (const [color, w] of [[colors.bg, 0.034], [first, 0.018]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(w, colors.px * 1.2);
      trace();
    }
    at(ctx, 0.3, 0.14, -0.6, () => {
      slab(ctx, ink, 0, -0.017, 0.07, 0.034, 0.01);
      slab(ctx, colors.metal, 0.07, -0.008, 0.05, 0.016, 0.006);
    });
    slab(ctx, second, -0.19, -0.03, 0.06, 0.05, 0.01);
  } else if (kind === 'tambourine') {
    ring(ctx, colors.shade, 0.04, sx, sy, 0.16);
    ring(ctx, colors.bg, 0.066, 0, 0, 0.16);
    ring(ctx, first, 0.044, 0, 0, 0.16);
    disc(ctx, colors.skin, 0, 0, 0.14);
    disc(ctx, second, 0, 0, 0.05);
    for (let i = 0; i < 7; i++) {
      const angle = turn * TAU + (i / 7) * TAU;
      at(ctx, Math.cos(angle) * 0.165, Math.sin(angle) * 0.165, angle, () => {
        slab(ctx, colors.bg, -0.018, -0.04, 0.05, 0.08, 0.012);
        slab(ctx, colors.brass, -0.005, -0.032, 0.012, 0.064, 0.005);
        slab(ctx, colors.brass, 0.013, -0.032, 0.012, 0.064, 0.005);
      });
    }
  } else if (kind === 'sticks') {
    drawStick(ctx, 0.0, 0.0, turn * TAU, 0, colors);
    drawStick(ctx, 0.02, 0.03, turn * TAU + 0.6, 0.1, colors, lerpColor(first, light, 0.1));
  } else if (kind === 'maracas') {
    for (const [s, color, other] of [[-1, first, second], [1, second, first]] as const) {
      at(ctx, s * 0.05, 0, s * 0.45 + turn * TAU, () => {
        disc(ctx, colors.shade, sx, -0.15 + sy, 0.08, 0.1);
        line(ctx, colors.bg, 0.05, [[0, -0.08], [0, 0.18]]);
        line(ctx, colors.wood, 0.03, [[0, -0.08], [0, 0.18]]);
        disc(ctx, colors.bg, 0, -0.14, 0.09, 0.112);
        disc(ctx, color, 0, -0.14, 0.08, 0.102);
        for (const y of [-0.16, -0.12]) line(ctx, other, 0.016, [[-0.07, y], [-0.035, y - 0.015], [0, y], [0.035, y - 0.015], [0.07, y]]);
        disc(ctx, withAlpha(light, 0.5), -0.03, -0.2, 0.014, 0.02);
      });
    }
  } else if (kind === 'cat') {
    // The studio cat sleeps through all of it.
    const fur = contrastingColor(colors.floor, [pick([ink, colors.wood, light], a), ink, light], 1.6);
    const dark = lerpColor(fur, contrastingColor(fur, [ink, light], 1.8), 0.4);
    ctx.rotate(turn * TAU);
    disc(ctx, colors.shade, sx, sy, 0.17, 0.15);
    disc(ctx, colors.bg, 0, 0, 0.182, 0.16);
    disc(ctx, fur, 0, 0, 0.17, 0.148);
    ctx.lineCap = 'round';
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = 0.062;
    ctx.beginPath();
    ctx.arc(0, 0.0, 0.128, 0.15, 2.5);
    ctx.stroke();
    ctx.strokeStyle = fur;
    ctx.lineWidth = 0.044;
    ctx.stroke();
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.016;
    ctx.beginPath();
    for (const angle of [-2.4, -2.0, -1.6, -1.2]) {
      ctx.moveTo(Math.cos(angle) * 0.155, Math.sin(angle) * 0.134);
      ctx.lineTo(Math.cos(angle) * 0.095, Math.sin(angle) * 0.08);
    }
    ctx.stroke();
    at(ctx, -0.075, 0.055, 0.4, () => {
      for (const [color, grow] of [[colors.bg, 0.011], [fur, 0]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(0, 0, 0.074 + grow, 0.062 + grow, 0, 0, TAU);
        for (const s of [-1, 1]) {
          ctx.moveTo(s * (0.066 + grow), -0.012);
          ctx.lineTo(s * (0.066 + grow), -0.084 - grow * 1.5);
          ctx.lineTo(s * 0.012, -0.05 - grow);
        }
        ctx.fill();
      }
      ctx.strokeStyle = dark;
      ctx.lineWidth = 0.009;
      ctx.beginPath();
      for (const s of [-1, 1]) {
        ctx.moveTo(s * 0.03 + 0.015, -0.004);
        ctx.arc(s * 0.03, -0.004, 0.015, 0, Math.PI);
      }
      ctx.stroke();
      disc(ctx, dark, 0, 0.018, 0.009, 0.007);
    });
  } else if (kind === 'cowbell') {
    const shape = (dx: number, dy: number, grow: number) => {
      ctx.beginPath();
      ctx.moveTo(-0.055 - grow + dx, -0.11 - grow + dy);
      ctx.lineTo(0.055 + grow + dx, -0.11 - grow + dy);
      ctx.lineTo(0.09 + grow + dx, 0.11 + grow + dy);
      ctx.lineTo(-0.09 - grow + dx, 0.11 + grow + dy);
      ctx.closePath();
      ctx.fill();
    };
    ctx.rotate(turn * TAU);
    ctx.fillStyle = colors.shade;
    shape(0.03, 0.03, 0);
    ctx.fillStyle = colors.bg;
    shape(0, 0, 0.012);
    ctx.fillStyle = first;
    shape(0, 0, 0);
    slab(ctx, lerpColor(first, ink, 0.45), -0.085, 0.085, 0.17, 0.025, 0.01);
    slab(ctx, withAlpha(light, 0.45), -0.035, -0.09, 0.022, 0.16, 0.01);
    slab(ctx, second, -0.05, -0.02, 0.1, 0.045, 0.006);
    slab(ctx, colors.metalDark, -0.02, -0.15, 0.04, 0.045, 0.01);
  } else {
    // A flight case with metal corners
    ctx.rotate((turn - 0.5) * 0.8);
    slab(ctx, colors.shade, -0.22 + sx * 1.6, -0.15 + sy * 1.6, 0.44, 0.3, 0.02);
    slab(ctx, colors.bg, -0.232, -0.162, 0.464, 0.324, 0.03);
    slab(ctx, first, -0.22, -0.15, 0.44, 0.3, 0.02);
    ctx.strokeStyle = colors.metal;
    ctx.lineWidth = 0.02;
    ctx.strokeRect(-0.21, -0.14, 0.42, 0.28);
    line(ctx, colors.metal, 0.014, [[-0.21, 0.03], [0.21, 0.03]]);
    for (const x of [-1, 1]) for (const y of [-1, 1]) disc(ctx, colors.metalDark, x * 0.2, y * 0.13, 0.03);
    for (const x of [-0.1, 0.1]) slab(ctx, colors.metalDark, x - 0.02, 0.01, 0.04, 0.045, 0.006);
    slab(ctx, second, -0.06, -0.1, 0.12, 0.07, 0.01);
  }
}

// ── The whole kit, about 2 metres wide, with the player's seat at the bottom ─

function drawKit(ctx: Ctx, rand: Rand, kitMix: number, soundRings: number, colors: Colors) {
  const [a, b, wrap, hoop, size, hit, left, swap, sticks, jitter, seated] = rolls(rand, 11);
  const streams = Array.from({ length: 12 }, () => forkRand(rand));
  const shell = pick(colors.brights, a);
  const second = contrastingColor(shell, [pick(withoutColor(colors.brights, shell), b), colors.light, colors.ink], 1.45);
  const finish: Finish = { shell, second, hoop: hoop < 0.45 ? colors.metal : contrastingColor(shell, [second, colors.metal], 1.4), wrap };
  const grand = kitMix * (0.45 + 0.75 * size);
  drawRug(ctx, 1.72, 1.36, streams[0], colors);
  // Left-handed players set everything up the other way round.
  const m = left < 0.4 ? -1 : 1;
  const nudge = (k: number) => (((jitter * 7.3 + k * 0.37) % 1) - 0.5) * 0.06;

  const w = 0.56 + 0.1 * swap;
  const twin = grand > 0.86;
  const bass = twin ? [-0.33, 0.33] : [0];
  drawStand(ctx, [m * -0.72, 0.1], [m * -0.72, 0.1], 0.4, colors, 0.24);
  drawPedal(ctx, m * -0.63, 0.24, m * 0.22, false, colors);
  bass.forEach((x, i) => drawPedal(ctx, x * 0.62 + 0.03 * m, 0.16, x * -0.5, true, forkColors(colors, i)));

  interface Cymbal { x: number; y: number; r: number; high: number; foot: Dot }
  const cymbals: Cymbal[] = [
    { x: m * (-0.52 + nudge(1)), y: -0.4 + nudge(2), r: 0.25, high: 0.75, foot: [m * -0.86, -0.56] },
    { x: m * (0.68 + nudge(3)), y: -0.2 + nudge(4), r: 0.295, high: 0.6, foot: [m * 0.98, -0.42] },
  ];
  if (grand > 0.45) cymbals.push({ x: m * (0.38 + nudge(5)), y: -0.63 + nudge(6), r: 0.23, high: 0.85, foot: [m * 0.66, -0.86] });
  if (grand > 0.62) cymbals.push({ x: m * (-0.1 + nudge(7)), y: -0.6 + nudge(8), r: 0.145, high: 0.9, foot: [m * -0.32, -0.84] });
  if (grand > 0.78) cymbals.push({ x: m * (0.88 + nudge(9)), y: 0.26, r: 0.2, high: 0.7, foot: [m * 1.08, 0.46] });
  for (const { x, y, foot } of cymbals) drawStand(ctx, foot, [x, y], x * 9, colors);

  if (seated < 0.94) drawThrone(ctx, 0.02 * m, 0.66, finish, streams[1], colors);
  for (const x of bass) at(ctx, x, 0, x * -0.24, () => drawBass(ctx, twin ? 0.52 : w, 0.52, finish, streams[2], colors));

  drawDrum(ctx, m * (0.53 + nudge(10)), 0.27, 0.235, 0.35, finish, streams[3], colors);
  if (grand > 0.7) drawDrum(ctx, m * 0.42, 0.68, 0.22, 0.32, finish, streams[4], colors);
  drawDrum(ctx, m * (-0.3 + nudge(11)), 0.26, 0.19, 0.42, { ...finish, hoop: colors.metal }, streams[5], colors);
  const toms: [number, number, number][] = grand > 0.4 ? [[-0.2, -0.16, 0.155], [0.17, -0.17, 0.175]] : [[0.02, -0.17, 0.175]];
  if (grand > 0.55) toms.push([-0.47, -0.05, 0.13]);
  toms.forEach(([x, y, r], i) => drawDrum(ctx, m * x, y, r, 0.7, finish, streams[6 + i], colors));

  // ── Sound spreads from the cymbal that was just struck.
  const struck = cymbals[Math.floor(hit * Math.min(3, cymbals.length))];
  const rings = 2 + Math.round(soundRings * 4);
  const { x, y, r } = struck;
  const ringRand = streams[9];
  for (let i = 0; i < 6; i++) {
    const [turn, arcs, breaks] = rolls(ringRand, 3);
    if (i >= rings) continue;
    const radius = r + 0.065 + i * (0.05 + 0.03 * soundRings);
    const pieces = 3 + Math.floor(arcs * 3);
    const width = Math.max(colors.px * 1.1, (0.019 - i * 0.0022) * (0.7 + soundRings * 0.6));
    for (const [color, grow] of [[colors.bg, 0.014], [colors.sound, 0]] as const) {
      for (let k = 0; k < pieces; k++) {
        const from = turn * TAU + (k / pieces) * TAU;
        ring(ctx, color, width + grow, x, y, radius, from, from + (TAU / pieces) * (0.55 + breaks * 0.28));
      }
    }
  }
  // The hi-hat pair
  const [hx, hy] = [m * (-0.7 + nudge(12)), 0.09];
  disc(ctx, colors.bg, hx + 0.016, hy + 0.016, 0.202);
  drawCymbal(ctx, hx + 0.014, hy + 0.014, 0.19, 0.4, 0.8, streams[10], colors);
  drawCymbal(ctx, hx, hy, 0.19, 0.05, 0.35, streams[10], colors);
  cymbals.forEach((cymbal, i) => drawCymbal(ctx, cymbal.x, cymbal.y, cymbal.r, cymbal.high, ((i * 0.37 + jitter) % 1), streams[11], colors));

  // Sticks: one in the act of striking, one resting on a drum
  const lead = Math.atan2(y - 0.42, x - 0.05);
  drawStick(ctx, x - Math.cos(lead) * (0.17 + r * 0.72), y - Math.sin(lead) * (0.17 + r * 0.72), lead, 1, colors);
  if (sticks < 0.5) drawStick(ctx, m * -0.27, 0.27, m * 0.5 - Math.PI / 2, 0.3, colors);
  else {
    drawStick(ctx, m * 0.5, 0.25, 0.5, 0.3, colors);
    drawStick(ctx, m * 0.54, 0.29, 0.9, 0.35, colors);
  }
}

const forkColors = (colors: Colors, index: number): Colors => (index === 0 ? colors : { ...colors, metal: lerpColor(colors.metal, colors.ink, 0.08) });

// scheme-mode: semantic — floor and rugs are tints of bg, shells and sound use fgColors, cymbals the most golden colour
export const drumKitOverhead: PatternGenerator = {
  name: 'drum-kit-overhead',
  displayName: 'Drum Kit Overhead',
  description:
    'Drum kits from straight above: snare, toms and bass drum, grooved brass cymbals with real metal shine, stands, pedals, sticks and cables on patterned rugs, with sound rings around a struck crash. Music, band, percussion.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drumSize = getParam(options, paramDefs, 'drumSize');
    const kitMix = getParam(options, paramDefs, 'kitMix');
    const soundRings = getParam(options, paramDefs, 'soundRings');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.45);
    const brights = visible.length > 0 ? visible : fgColors;
    const gold = nearestHue(fgColors, 45);
    const single = fgColors.every((color) => color === fgColors[0]);
    const oak = lerpColor(bg, nearestHue(fgColors, 32), single ? 0.06 : 0.2);
    const floor = dark ? lerpColor(bg, light, 0.05) : oak;
    const colorful = withoutColor(withoutColor(brights, gold), ink);
    const base: Colors = {
      bg,
      floor,
      board: lerpColor(floor, dark ? light : ink, 0.08),
      light,
      ink,
      metal: lerpColor(light, ink, 0.24),
      metalDark: lerpColor(light, ink, 0.52),
      brass: single ? lerpColor(gold, light === gold ? ink : light, 0.3) : gold,
      skin: lerpColor(light, ink, dark ? 0.04 : 0.02),
      rubber: lerpColor(ink, light, 0.1),
      wood: single ? lerpColor(light, ink, 0.12) : lerpColor(nearestHue(fgColors, 32), light, 0.45),
      sound: contrastingColor(floor, [nearestHue(colorful, 10), ...colorful, ink, light], 2),
      shade: withAlpha(lerpColor(ink, bg, dark ? 0 : 0.1), dark ? 0.6 : 0.3),
      brights: colorful,
      sun: 0,
      px: 0,
    };

    const unit = (Math.min(width, height) / granularity) * METRE * drumSize;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    ctx.fillStyle = floor;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Stage boards
    ctx.strokeStyle = base.board;
    ctx.lineWidth = Math.max(0.009, px * 0.8);
    ctx.beginPath();
    for (let row = Math.floor(-reachY / 0.24) - 1; row * 0.24 < reachY; row++) {
      ctx.moveTo(-reachX, row * 0.24);
      ctx.lineTo(reachX, row * 0.24);
      const own = place(6, row);
      const from = own() * 2.2;
      for (let k = Math.floor((-reachX - from) / 2.2); from + k * 2.2 < reachX; k++) {
        ctx.moveTo(from + k * 2.2, row * 0.24);
        ctx.lineTo(from + k * 2.2, (row + 1) * 0.24);
      }
    }
    ctx.stroke();

    const [shiftX, shiftY] = [place(0)(), place(1)()];
    const sunAngle = -2.2;
    const shows = pictureTest({ width, height }, { unit });
    const centre = (col: number, row: number): Dot => {
      const [jx, jy] = rolls(place(2, col, row), 2);
      return [(col + shiftX + (row & 1) * 0.5 + (jx - 0.5) * 0.08) * COL, (row + shiftY + (jy - 0.5) * 0.1) * ROW];
    };
    const cells: [number, number][] = [];
    for (let row = Math.floor((-reachY - 1.5) / ROW) - 1; row * ROW < reachY + 1.5; row++) {
      for (let col = Math.floor((-reachX - 1.5) / COL) - 2; col * COL < reachX + 1.5; col++) cells.push([col, row]);
    }

    // Long cables run over the floor from kit to kit.
    for (const [col, row] of cells) {
      const own = place(3, col, row);
      const [bendA, bendB, tone, target] = rolls(own, 4);
      const [x0, y0] = centre(col, row);
      const [x1, y1] = centre(col + 1, row + (target < 0.4 ? 1 : 0));
      const color = pick(base.brights, tone);
      for (const [paint, w] of [[bg, 0.036], [color, 0.018]] as const) {
        ctx.strokeStyle = paint;
        ctx.lineWidth = Math.max(w, px * (paint === bg ? 0 : 1.2));
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(x0 + 0.7, y0 + (bendA - 0.5) * 3.2, x1 - 0.7, y1 + (bendB - 0.5) * 3.2, x1, y1);
        ctx.stroke();
      }
    }
    for (const [col, row] of cells) {
      const [x, y] = centre(col, row);
      const own = place(4, col, row);
      const extraStart = Math.floor(own() * EXTRAS.length);
      [[COL * 0.5, -0.12], [COL * 0.5, 0.5]].forEach(([dx, dy], i) => {
        const itemRand = forkRand(own);
        const [there, turn, jx, jy] = rolls(itemRand, 4);
        const [ex, ey] = [x + dx + (jx - 0.5) * 0.16, y + dy + (jy - 0.5) * 0.14];
        if (there > 0.35 + kitMix * 0.7 || !shows(ex, ey, 0.4)) return;
        const kind = EXTRAS[(extraStart + i * 3) % EXTRAS.length];
        const spin = (turn - 0.5) * 1.2;
        at(ctx, ex, ey, spin, () => drawExtra(ctx, kind, itemRand, { ...base, px, sun: sunAngle - spin }));
      });
    }
    for (const [col, row] of cells) {
      const [x, y] = centre(col, row);
      if (!shows(x, y, 1.25)) continue;
      const own = place(5, col, row);
      // Kits look all ways, but never quite upright.
      const turn = (Math.floor(own() * 4) * Math.PI) / 2 + (own() - 0.5) * 0.9;
      at(ctx, x, y, turn, () => drawKit(ctx, own, kitMix, soundRings, { ...base, px, sun: sunAngle - turn }));
    }
    ctx.restore();
  },
};
