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
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coneSize', label: 'Ice Cream Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scoops', label: 'Scoops per Cone', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'toppings', label: 'Toppings', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Flavour {
  mid: string;
  light: string;
  deep: string;
  /** Chips, ripples and other marks inside the ice cream. */
  mark: string;
}

interface Parlour {
  ctx: Ctx;
  flavours: Flavour[];
  wafer: Flavour;
  cherry: Flavour;
  leaf: string;
  cream: Flavour;
  sauce: Flavour;
  bg: string;
  scoops: number;
  toppings: number;
}

/** One ice cream: it fills a box from (-0.55, -1) to (0.55, 1). `px` is the size of 1 in pixels. */
interface Serving extends Parlour {
  rand: Rand;
  px: number;
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function flavourOf(color: string, pale: string, ink: string, marks: readonly string[]): Flavour {
  const dark = contrastRatio(color, ink) < 1.7;
  const mid = dark ? lerpColor(color, pale, 0.14) : color;
  return {
    mid,
    light: lerpColor(color, pale, dark ? 0.42 : 0.5),
    deep: dark ? lerpColor(ink, color, 0.5) : lerpColor(color, ink, 0.34),
    mark: contrastingColor(mid, marks, 2),
  };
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

function clipped(ctx: Ctx, outline: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

// ── Scoops ──────────────────────────────────────────────────────────────────

/** A ball of ice cream with a frilled skirt. (x, y) is the middle of the ball. */
function scoop(serving: Serving, x: number, y: number, r: number, flavour: Flavour, rand: Rand, drips = 0) {
  const { ctx, px } = serving;
  const [style, tilt] = [rand(), (rand() - 0.5) * 0.12];
  const lobes = 5 + Math.floor(rand() * 2);
  const frill = Array.from({ length: lobes }, () => 0.75 + rand() * 0.5);
  const run = Array.from({ length: lobes }, (_, i) => (i > 0 && i < lobes - 1 && rand() < drips ? 0.2 + rand() * 0.62 : 0));
  const total = frill.reduce((sum, width) => sum + width, 0);
  const outline = (dy: number) => {
    ctx.moveTo(-1.06, 0.34 + dy);
    ctx.bezierCurveTo(-1.16, 0.2 + dy, -1, 0.12 + dy, -0.97, 0.02 + dy);
    ctx.bezierCurveTo(-0.95, -0.62 + dy, -0.55, -1 + dy, 0, -1 + dy);
    ctx.bezierCurveTo(0.55, -1 + dy, 0.95, -0.62 + dy, 0.97, 0.02 + dy);
    ctx.bezierCurveTo(1, 0.12 + dy, 1.16, 0.2 + dy, 1.06, 0.34 + dy);
    let at = 1.06;
    for (let i = 0; i < lobes; i++) {
      const wide = (frill[i] / total) * 2.12;
      const next = at - wide;
      const low = 0.5 + 0.16 * Math.sin((Math.PI * (at + next + 2.12)) / 4.24) + run[i];
      if (run[i] > 0) {
        const [a, b] = [at - wide * 0.24, next + wide * 0.24];
        ctx.quadraticCurveTo(at, 0.52 + dy, a, 0.62 + dy);
        ctx.lineTo(a, low + dy);
        ctx.bezierCurveTo(a + 0.03, low + 0.2 + dy, b - 0.03, low + 0.2 + dy, b, low + dy);
        ctx.lineTo(b, 0.62 + dy);
        ctx.quadraticCurveTo(next, 0.52 + dy, next, 0.36 + dy);
      } else ctx.bezierCurveTo(at + 0.02, low + 0.06 + dy, next - 0.02, low + 0.06 + dy, next, 0.36 + dy);
      at = next;
    }
    ctx.closePath();
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  ctx.scale(r, r);
  paint(ctx, flavour.deep, () => outline(0.11));
  paint(ctx, flavour.mid, () => outline(0));
  const size = px * r;
  if (size > 7) {
    clipped(ctx, () => outline(0), () => {
      if (style < 0.26) {
        // Ripples of sauce.
        stroke(ctx, flavour.mark, 0.13, () => {
          for (const dy of [-0.52, 0.02]) {
            ctx.moveTo(-1.1, dy + 0.12);
            ctx.bezierCurveTo(-0.6, dy - 0.32, -0.35, dy + 0.42, 0.05, dy + 0.06);
            ctx.bezierCurveTo(0.4, dy - 0.26, 0.6, dy + 0.3, 1.1, dy - 0.06);
          }
        });
      } else if (style < 0.72) {
        // Chips or berries.
        const round = style < 0.48;
        ctx.fillStyle = flavour.mark;
        for (let i = 0; i < 13; i++) {
          const angle = i * 2.4 + tilt * 20;
          const reach = 0.24 * Math.sqrt(i + 0.6);
          ctx.save();
          ctx.translate(Math.cos(angle) * reach * 0.98, Math.sin(angle) * reach * 0.86 - 0.14);
          ctx.rotate(angle * 3);
          ctx.beginPath();
          if (round) ctx.arc(0, 0, i % 3 === 0 ? 0.075 : 0.05, 0, TAU);
          else ctx.roundRect(-0.085, -0.042, 0.17, 0.084, 0.02);
          ctx.fill();
          ctx.restore();
        }
      } else {
        // Scrape marks of the spoon.
        stroke(ctx, flavour.deep, 0.055, () => {
          for (const [sx, sy, w] of [[0.28, -0.42, 0.34], [0.1, -0.12, 0.5], [0.42, 0.14, 0.3], [-0.44, 0.16, 0.26]]) {
            ctx.moveTo(sx - w / 2, sy + 0.03);
            ctx.quadraticCurveTo(sx, sy - 0.07, sx + w / 2, sy + 0.03);
          }
        });
      }
    });
    stroke(ctx, flavour.light, 0.13, () => ctx.arc(0, 0, 0.74, Math.PI * 1.08, Math.PI * 1.36));
    if (size > 14) stroke(ctx, flavour.light, 0.13, () => ctx.arc(0, 0, 0.74, Math.PI * 1.45, Math.PI * 1.47));
  }
  ctx.restore();
}

/** Sauce that covers the top of a scoop and runs down its sides. */
function sauceCap({ ctx, sauce, px }: Serving, x: number, y: number, r: number, rand: Rand) {
  const runs = Array.from({ length: 4 }, () => 0.1 + rand() * 0.42);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  paint(ctx, sauce.mid, () => {
    ctx.moveTo(-0.9, -0.3);
    ctx.bezierCurveTo(-0.8, -0.78, -0.48, -1.05, 0, -1.05);
    ctx.bezierCurveTo(0.48, -1.05, 0.8, -0.78, 0.9, -0.3);
    let at = 0.9;
    for (const run of runs) {
      const next = at - 0.45;
      ctx.bezierCurveTo(at, -0.12 + run, at - 0.26, -0.12 + run, at - 0.26, -0.24 + run * 0.5);
      ctx.quadraticCurveTo(at - 0.34, -0.42, next, -0.3);
      at = next;
    }
  });
  if (px * r > 10) stroke(ctx, sauce.light, 0.09, () => ctx.arc(0, -0.05, 0.78, Math.PI * 1.16, Math.PI * 1.38));
  ctx.restore();
}

function sprinkles({ ctx, flavours, px }: Serving, x: number, y: number, r: number, ground: string, rand: Rand, toppings: number) {
  if (px * r < 12) return;
  const colors = flavours.map(({ mid }) => mid).filter((color) => contrastRatio(color, ground) > 1.5);
  if (colors.length === 0) colors.push(flavours[0].light);
  for (let i = 0; i < 16; i++) {
    const [turn, tone, dx, dy] = [rand() * TAU, rand(), rand(), rand()];
    if (i > 16 * toppings) continue;
    const angle = i * 2.4;
    const reach = 0.19 * Math.sqrt(i + 0.8);
    const cx = x + (Math.cos(angle) * reach + (dx - 0.5) * 0.08) * r;
    const cy = y + (Math.sin(angle) * reach * 0.62 - 0.45 + (dy - 0.5) * 0.08) * r;
    stroke(ctx, pick(colors, tone), 0.075 * r, () => {
      ctx.moveTo(cx - Math.cos(turn) * 0.065 * r, cy - Math.sin(turn) * 0.065 * r);
      ctx.lineTo(cx + Math.cos(turn) * 0.065 * r, cy + Math.sin(turn) * 0.065 * r);
    });
  }
}

function cherry({ ctx, cherry: { mid, light, deep } }: Pick<Parlour, 'ctx' | 'cherry'>, x: number, y: number, r: number, lean = 0.5) {
  stroke(ctx, deep, r * 0.2, () => {
    ctx.moveTo(x, y - r * 0.6);
    ctx.quadraticCurveTo(x + r * lean * 0.3, y - r * 1.7, x + r * lean * 2, y - r * 2.1);
  });
  paint(ctx, deep, () => ctx.arc(x, y + r * 0.08, r, 0, TAU));
  paint(ctx, mid, () => ctx.arc(x - r * 0.05, y, r * 0.95, 0, TAU));
  stroke(ctx, light, r * 0.22, () => ctx.arc(x, y, r * 0.6, Math.PI * 1.08, Math.PI * 1.4));
}

/** A rolled wafer stick, standing at (x, y) and leaning by `turn`. */
function waferRoll({ ctx, wafer, px }: Serving, x: number, y: number, length: number, turn: number) {
  const w = 0.055;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  paint(ctx, wafer.mid, () => ctx.rect(-w, -length, w * 2, length));
  if (px > 40) {
    clipped(ctx, () => ctx.rect(-w, -length, w * 2, length), () => {
      stroke(ctx, wafer.deep, 0.026, () => {
        for (let at = -length - 0.1; at < 0.1; at += 0.085) {
          ctx.moveTo(-w, at + 0.09);
          ctx.lineTo(w, at);
        }
      });
    });
  }
  paint(ctx, wafer.light, () => ctx.ellipse(0, -length, w, w * 0.45, 0, 0, TAU));
  paint(ctx, wafer.deep, () => ctx.ellipse(0, -length, w * 0.55, w * 0.22, 0, 0, TAU));
  ctx.restore();
}

/** A wafer fan: a quarter of a round biscuit with a point at (x, y). */
function waferFan({ ctx, wafer, px }: Pick<Serving, 'ctx' | 'wafer' | 'px'>, x: number, y: number, r: number, turn: number) {
  const half = 0.5;
  const outline = () => {
    ctx.moveTo(0, 0);
    ctx.lineTo(-Math.sin(half) * r, -Math.cos(half) * r);
    for (let i = 0; i < 5; i++) {
      const a = -half + ((i + 0.5) / 5) * half * 2;
      const b = -half + ((i + 1) / 5) * half * 2;
      ctx.quadraticCurveTo(Math.sin(a) * r * 1.12, -Math.cos(a) * r * 1.12, Math.sin(b) * r, -Math.cos(b) * r);
    }
    ctx.closePath();
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  paint(ctx, wafer.mid, outline);
  if (px * r > 9) {
    clipped(ctx, outline, () => {
      stroke(ctx, wafer.deep, r * 0.035, () => {
        for (let i = 1; i < 5; i++) {
          const a = -half + (i / 5) * half * 2;
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.sin(a) * r * 1.1, -Math.cos(a) * r * 1.1);
        }
        for (const at of [0.42, 0.64, 0.86]) {
          ctx.moveTo(-Math.sin(half) * r * at, -Math.cos(half) * r * at);
          ctx.arc(0, 0, r * at, -Math.PI / 2 - half, -Math.PI / 2 + half);
        }
      });
    });
  }
  ctx.restore();
}

/** Something on the very top. (x, y) is the crown of the topmost scoop. */
function crown(serving: Serving, x: number, y: number, r: number, rand: Rand) {
  const [kind, there, lean] = [rand(), rand(), rand()];
  if (there > serving.toppings) return;
  if (kind < 0.6) cherry(serving, x + (lean - 0.5) * r * 0.3, y - r * 0.12, r * 0.27, lean < 0.5 ? -0.6 : 0.6);
  else {
    paint(serving.ctx, serving.cream.deep, () => serving.ctx.ellipse(x, y + r * 0.05, r * 0.42, r * 0.17, 0, 0, TAU));
    paint(serving.ctx, serving.cream.mid, () => serving.ctx.ellipse(x, y - r * 0.02, r * 0.4, r * 0.16, 0, 0, TAU));
    paint(serving.ctx, serving.cream.mid, () => serving.ctx.ellipse(x, y - r * 0.14, r * 0.27, r * 0.14, 0, 0, TAU));
    cherry(serving, x, y - r * 0.4, r * 0.22, lean < 0.5 ? -0.6 : 0.6);
  }
}

// ── What the ice cream comes in ─────────────────────────────────────────────

/** A waffle cone whose grid winds around it. Rim at `top`, tip at 1. */
function cone({ ctx, wafer, px }: Serving, top: number, half: number) {
  const height = 1 - top;
  const outline = () => {
    ctx.moveTo(-half, top);
    ctx.quadraticCurveTo(0, top + half * 0.36, half, top);
    ctx.lineTo(half * 0.09, 1 - 0.05);
    ctx.quadraticCurveTo(0, 1.02, -half * 0.09, 1 - 0.05);
    ctx.closePath();
  };
  paint(ctx, wafer.mid, outline);
  clipped(ctx, outline, () => {
    paint(ctx, wafer.light, () => {
      ctx.moveTo(-half, top - 0.05);
      ctx.lineTo(-half * 0.42, top - 0.05);
      ctx.lineTo(0, 1);
    });
    if (px < 16) return;
    stroke(ctx, wafer.deep, Math.max(0.02, 0.9 / px), () => {
      const bands = px > 60 ? 9 : 6;
      const steps = 14;
      for (const wind of [-1, 1]) {
        for (let i = -bands; i <= bands; i++) {
          let drawing = false;
          for (let k = 0; k <= steps; k++) {
            const v = k / steps;
            const turn = (i / bands) * Math.PI + wind * v * 2.1;
            if (Math.abs(turn) > Math.PI / 2 + 0.12) {
              drawing = false;
              continue;
            }
            const wide = half * (1 - v);
            const x = Math.sin(turn) * wide;
            const y = top + v * height + Math.cos(turn) * wide * 0.2;
            if (drawing) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
            drawing = true;
          }
        }
      }
    });
  });
}

/** A flat-bottomed wafer cup with a wide collar. */
function cupCone({ ctx, wafer, px }: Serving, top: number, half: number) {
  const collar = top + 0.2;
  const lower = half * 0.66;
  const body = () => {
    ctx.moveTo(-lower, collar);
    ctx.lineTo(lower, collar);
    ctx.lineTo(lower * 0.72, 0.97);
    ctx.quadraticCurveTo(0, 1.03, -lower * 0.72, 0.97);
    ctx.closePath();
  };
  paint(ctx, wafer.mid, body);
  clipped(ctx, body, () => {
    paint(ctx, wafer.deep, () => ctx.rect(-lower, collar, lower * 2, 0.07));
    if (px < 18) return;
    stroke(ctx, wafer.deep, 0.026, () => {
      for (let i = -2; i <= 2; i++) {
        ctx.moveTo(lower * i * 0.38, collar);
        ctx.lineTo(lower * i * 0.28, 1);
      }
      ctx.moveTo(-lower, (collar + 1) / 2 + 0.03);
      ctx.quadraticCurveTo(0, (collar + 1) / 2 + 0.07, lower, (collar + 1) / 2 + 0.03);
    });
  });
  paint(ctx, wafer.mid, () => {
    ctx.moveTo(-half, top);
    ctx.lineTo(half, top);
    ctx.lineTo(half * 0.8, collar);
    ctx.quadraticCurveTo(0, collar + 0.05, -half * 0.8, collar);
    ctx.closePath();
  });
  stroke(ctx, wafer.light, 0.045, () => {
    ctx.moveTo(-half * 0.92, top + 0.06);
    ctx.quadraticCurveTo(0, top + 0.12, half * 0.92, top + 0.06);
  });
}

function stackCone(serving: Serving) {
  const { ctx, rand, flavours, toppings } = serving;
  const [count, first, wear, caps, rollThere, rollSide] = Array.from({ length: 6 }, rand);
  const n = Math.max(1, Math.round(serving.scoops - count * Math.min(1.7, serving.scoops * 0.5)));
  // The stack and the cone share a height of 2, and nothing gets wider than the box.
  const step = 1.12;
  const coneHeight = 2.3;
  const total = 1 + (n - 1) * step + coneHeight + 0.55;
  const r = Math.min(0.47, 2 / total);
  const height = r * total;
  const rim = height / 2 - r * coneHeight;
  const base = Math.floor(first * flavours.length);
  ctx.save();
  // `cone` ends at 1, so move the whole serving down when it is shorter than the box.
  ctx.translate(0, height / 2 - 1);
  const top = rim + 1 - height / 2;
  const middle = (i: number) => top - 0.34 * r - i * step * r;
  if (rollThere < toppings * 0.55) {
    const side = rollSide < 0.5 ? -1 : 1;
    waferRoll(serving, side * r * 0.35, middle(n - 1), r * 1.95, side * 0.42);
  }
  cone(serving, top, r * 0.93);
  for (let i = 0; i < n; i++) {
    const own = forkRand(rand);
    const flavour = flavours[(base + i * (1 + Math.floor(wear * 2))) % flavours.length];
    const x = i === 0 ? 0 : (own() - 0.5) * r * 0.2;
    scoop(serving, x, middle(i), r * (1 - i * 0.035), flavour, own, i === 0 ? 0.36 : 0.1);
    if (i < n - 1) continue;
    if (caps < 0.45) sauceCap(serving, x, middle(i), r * (1 - i * 0.035), own);
    if (caps > 0.3 && caps < 0.8) sprinkles(serving, x, middle(i), r, caps < 0.45 ? serving.sauce.mid : flavour.mid, own, toppings);
    crown(serving, x, middle(i) - r * 0.95, r, own);
  }
  ctx.restore();
}

/** Soft ice cream piled up by a star-shaped nozzle, in one flavour or two. */
function softSwirl(serving: Serving) {
  const { ctx, rand, flavours, px, toppings } = serving;
  const [first, second, twist, base, dip, there] = Array.from({ length: 6 }, rand);
  const a = pick(flavours, first);
  const b = twist < 0.55 ? flavours[(Math.floor(first * flavours.length) + 1 + Math.floor(second * (flavours.length - 1))) % flavours.length] : a;
  const top = 0.16;
  if (base < 0.5) cupCone(serving, top, 0.4);
  else cone(serving, top, 0.4);
  const tiers = [[0.47, 0.08], [0.41, -0.15], [0.32, -0.37], [0.22, -0.56]];
  if (there < toppings * 0.5) waferFan(serving, 0.12, -0.25, 0.62, 0.5);
  tiers.forEach(([rx, y], i) => {
    const ry = 0.155;
    const flavour = i % 2 === 0 ? a : b;
    const tilt = -0.1;
    const band = (dy: number) => ctx.ellipse(0, y + dy, rx, ry, tilt, 0, TAU);
    paint(ctx, flavour.deep, () => band(0.035));
    paint(ctx, flavour.mid, () => band(0));
    if (px * rx < 7) return;
    clipped(ctx, () => band(0), () => {
      stroke(ctx, flavour.deep, 0.032, () => {
        for (let k = -3; k <= 3; k++) {
          const x = (k / 3.4) * rx;
          ctx.moveTo(x + 0.09, y - ry * 1.2);
          ctx.quadraticCurveTo(x + 0.03, y + ry * 0.2, x - 0.1, y + ry * 1.3);
        }
      });
    });
    stroke(ctx, flavour.light, 0.05, () => ctx.ellipse(0, y, rx * 0.84, ry * 0.6, tilt, Math.PI * 1.04, Math.PI * 1.3));
  });
  const tip = tiers.length % 2 === 0 ? a : b;
  paint(ctx, tip.mid, () => {
    ctx.moveTo(-0.155, -0.63);
    ctx.bezierCurveTo(-0.17, -0.8, -0.02, -0.82, 0.03, -0.97);
    ctx.bezierCurveTo(0.09, -1.03, 0.15, -0.95, 0.09, -0.9);
    ctx.bezierCurveTo(0.12, -0.8, 0.18, -0.74, 0.145, -0.66);
    ctx.quadraticCurveTo(0, -0.56, -0.155, -0.63);
  });
  if (px > 26) {
    stroke(ctx, tip.deep, 0.028, () => {
      ctx.moveTo(-0.05, -0.62);
      ctx.quadraticCurveTo(0, -0.74, 0.06, -0.86);
    });
  }
  if (dip < 0.35) sprinkles(serving, 0, -0.02, 0.5, a.mid, rand, toppings);
}

/** Ice on a stick, with a bite out of one corner. */
function lolly(serving: Serving) {
  const { ctx, rand, flavours, wafer, cream, px, toppings } = serving;
  const [first, second, kind, bite, wave, drip] = Array.from({ length: 6 }, rand);
  const a = pick(flavours, first);
  const b = flavours[(Math.floor(first * flavours.length) + 1 + Math.floor(second * (flavours.length - 1))) % flavours.length];
  const w = 0.44;
  const [top, bottom] = [-0.98, 0.42];
  const side = bite < 0.5 ? -1 : 1;
  const bitten = bite < 0.38 || bite > 0.62;
  paint(ctx, wafer.deep, () => ctx.roundRect(-0.085, 0.3, 0.17, 0.7, 0.08));
  paint(ctx, wafer.light, () => ctx.roundRect(-0.085, 0.3, 0.135, 0.69, 0.07));
  const body = () => {
    ctx.moveTo(-w, bottom - 0.07);
    ctx.lineTo(-w, top + w);
    ctx.bezierCurveTo(-w, top + 0.1, -w * 0.55, top, 0, top);
    ctx.bezierCurveTo(w * 0.55, top, w, top + 0.1, w, top + w);
    ctx.lineTo(w, bottom - 0.07);
    ctx.quadraticCurveTo(w, bottom, w - 0.07, bottom);
    if (drip < 0.5) {
      ctx.lineTo(w - 0.14, bottom);
      ctx.bezierCurveTo(w - 0.14, bottom + 0.24, w - 0.28, bottom + 0.24, w - 0.28, bottom);
    }
    ctx.lineTo(-w + 0.07, bottom);
    ctx.quadraticCurveTo(-w, bottom, -w, bottom - 0.07);
    ctx.closePath();
  };
  // Cut three round tooth marks out of the corner, so whatever lies behind shows.
  ctx.save();
  if (bitten) {
    for (const [bx, by, r] of [[0.52, -0.98, 0.27], [0.3, -1.08, 0.2], [0.58, -0.72, 0.17]]) {
      ctx.beginPath();
      ctx.rect(-2, -2, 4, 4);
      ctx.moveTo(side * bx + r, by);
      ctx.arc(side * bx, by, r, 0, TAU);
      ctx.clip('evenodd');
    }
  }
  paint(ctx, a.mid, body);
  clipped(ctx, body, () => {
    if (kind < 0.36) {
      // Three layers of ice.
      const edge = (y: number) => {
        ctx.moveTo(-0.6, y);
        ctx.quadraticCurveTo(-0.25, y + 0.07, 0, y);
        ctx.quadraticCurveTo(0.25, y - 0.07, 0.6, y);
        ctx.lineTo(0.6, 0.8);
        ctx.lineTo(-0.6, 0.8);
      };
      paint(ctx, cream.mid, () => edge(-0.5));
      paint(ctx, b.mid, () => edge(-0.06));
    } else if (kind < 0.76) {
      // Dipped in chocolate.
      paint(ctx, b.mid, () => {
        ctx.moveTo(-0.7, -1.2);
        ctx.lineTo(0.7, -1.2);
        ctx.lineTo(0.7, -0.16);
        ctx.bezierCurveTo(0.4, -0.02 - wave * 0.3, 0.26, -0.34, 0.06, -0.14);
        ctx.bezierCurveTo(-0.16, 0.08, -0.28, -0.24, -0.7, -0.02 - wave * 0.2);
      });
      if (px > 24) sprinkles(serving, 0, -0.18, 0.62, b.mid, rand, toppings);
    } else if (px > 16) {
      // Slices of fruit frozen into the ice.
      for (const [fx, fy, r] of [[-0.18, -0.6, 0.17], [0.2, -0.3, 0.16], [-0.16, 0.06, 0.18]]) {
        paint(ctx, b.mid, () => ctx.arc(fx, fy, r, 0, TAU));
        paint(ctx, cream.mid, () => ctx.arc(fx, fy, r * 0.8, 0, TAU));
        for (let i = 0; i < 6; i++) {
          const turn = (i / 6) * TAU + wave * 2;
          paint(ctx, b.mid, () => {
            ctx.moveTo(fx + Math.cos(turn) * r * 0.12, fy + Math.sin(turn) * r * 0.12);
            ctx.arc(fx, fy, r * 0.68, turn - 0.4, turn + 0.4);
          });
        }
      }
    }
    ctx.globalAlpha = 0.3;
    paint(ctx, a.deep, () => {
      ctx.rect(w - 0.085, -1, 0.2, 2);
      if (px > 14 && kind < 0.36) for (const x of [-0.16, 0.13]) ctx.roundRect(x - 0.025, -0.72, 0.05, 0.98, 0.025);
    });
    ctx.globalAlpha = 1;
    stroke(ctx, kind >= 0.36 && kind < 0.76 ? b.light : a.light, 0.055, () => {
      ctx.moveTo(-w + 0.1, -0.3);
      ctx.lineTo(-w + 0.1, -0.55);
      if (!bitten || side > 0) ctx.quadraticCurveTo(-w + 0.11, -0.72, -w + 0.2, -0.8);
    });
  });
  ctx.restore();
}

/** A tall footed glass with layers, a scoop, cream and a spoon. */
function sundae(serving: Serving) {
  const { ctx, rand, flavours, cream, sauce, bg, px, toppings } = serving;
  const [first, second, roll, spoon] = Array.from({ length: 4 }, rand);
  const a = pick(flavours, first);
  const next = (k: number) => flavours[(Math.floor(first * flavours.length) + k) % flavours.length];
  const glass = lerpColor(bg, a.deep, 0.24);
  const rim = -0.2;
  const half = 0.47;
  const side = spoon < 0.5 ? -1 : 1;
  // Straw behind everything.
  ctx.save();
  ctx.translate(side * 0.24, rim);
  ctx.rotate(side * 0.3);
  paint(ctx, cream.mid, () => ctx.rect(-0.04, -0.78, 0.08, 0.9));
  if (px > 24) {
    paint(ctx, next(2).mid, () => {
      for (let i = 0; i < 5; i++) {
        ctx.moveTo(-0.04, -0.72 + i * 0.16);
        ctx.lineTo(0.04, -0.78 + i * 0.16);
        ctx.lineTo(0.04, -0.7 + i * 0.16);
        ctx.lineTo(-0.04, -0.64 + i * 0.16);
      }
    });
  }
  ctx.restore();
  if (roll < toppings) waferFan(serving, -side * 0.12, rim - 0.1, 0.72, -side * 0.42);
  const own = forkRand(rand);
  scoop(serving, -0.21, rim - 0.12, 0.27, next(1), own);
  scoop(serving, 0.21, rim - 0.12, 0.27, next(2), own);
  scoop(serving, 0, rim - 0.38, 0.28, a, own);
  if (second < 0.6) sauceCap(serving, 0, rim - 0.38, 0.28, own);
  if (second * 2 < toppings * 2) cherry(serving, 0.01, rim - 0.72, 0.085, side * 0.6);

  const bowl = (inset: number) => {
    const w = half - inset;
    ctx.moveTo(-w, rim + inset * 0.4);
    ctx.bezierCurveTo(-w * 0.98, rim + 0.46, -w * 0.36, rim + 0.66, -0.07 + inset * 0.4, rim + 0.86 - inset * 2);
    ctx.lineTo(0.07 - inset * 0.4, rim + 0.86 - inset * 2);
    ctx.bezierCurveTo(w * 0.36, rim + 0.66, w * 0.98, rim + 0.46, w, rim + inset * 0.4);
    ctx.closePath();
  };
  paint(ctx, glass, () => bowl(0));
  paint(ctx, glass, () => ctx.rect(-0.05, rim + 0.8, 0.1, 0.3));
  paint(ctx, glass, () => {
    ctx.moveTo(-0.3, 1);
    ctx.quadraticCurveTo(-0.28, 0.93, -0.05, 0.86);
    ctx.lineTo(0.05, 0.86);
    ctx.quadraticCurveTo(0.28, 0.93, 0.3, 1);
    ctx.closePath();
  });
  clipped(ctx, () => bowl(0.045), () => {
    const layers = [a, cream, next(1), sauce, next(2)];
    layers.forEach((layer, i) => {
      const y = rim - 0.02 + i * 0.165;
      paint(ctx, layer.mid, () => {
        ctx.moveTo(-0.6, y);
        ctx.bezierCurveTo(-0.3, y + 0.07, -0.15, y - 0.05, 0.05, y + 0.02);
        ctx.bezierCurveTo(0.25, y + 0.08, 0.4, y - 0.03, 0.6, y + 0.03);
        ctx.lineTo(0.6, 1);
        ctx.lineTo(-0.6, 1);
      });
      if (px > 34 && i % 2 === 0) {
        ctx.fillStyle = layer.deep;
        for (let k = 0; k < 5; k++) {
          ctx.beginPath();
          ctx.arc(-0.34 + k * 0.17 + (i % 4) * 0.03, y + 0.1 + (k % 2) * 0.025, 0.022, 0, TAU);
          ctx.fill();
        }
      }
    });
  });
  stroke(ctx, lerpColor(glass, cream.light, 0.6), 0.04, () => {
    ctx.moveTo(-half + 0.085, rim + 0.12);
    ctx.quadraticCurveTo(-half + 0.1, rim + 0.34, -half + 0.22, rim + 0.48);
  });
}

/** A paper tub with scoops side by side. */
function tub(serving: Serving) {
  const { ctx, rand, flavours, cream, wafer, px, toppings, scoops } = serving;
  const [first, second, style, spoon, caps] = Array.from({ length: 5 }, rand);
  const at = Math.floor(first * flavours.length);
  const paper = flavours[(at + 3) % flavours.length];
  const top = 0.18;
  const side = spoon < 0.5 ? -1 : 1;
  // A wooden spoon sticks out.
  ctx.save();
  ctx.translate(side * 0.28, 0);
  ctx.rotate(side * 0.42);
  paint(ctx, wafer.deep, () => ctx.roundRect(-0.045, -0.86, 0.09, 0.9, 0.04));
  paint(ctx, wafer.light, () => ctx.roundRect(-0.045, -0.86, 0.065, 0.9, 0.03));
  ctx.restore();
  const own = forkRand(rand);
  if (style < toppings * 0.6) waferRoll(serving, -side * 0.2, 0, 0.88, -side * 0.24);
  if (scoops > 2) {
    scoop(serving, 0, -0.42, 0.33, flavours[(at + 2) % flavours.length], own);
    if (caps < 0.5) sauceCap(serving, 0, -0.42, 0.33, own);
    crown(serving, 0, -0.42 - 0.31, 0.36, own);
  }
  scoop(serving, -0.235, -0.04, 0.32, flavours[at], own);
  scoop(serving, 0.235, -0.04, 0.32, flavours[(at + 1) % flavours.length], own);
  if (scoops <= 2 && second < toppings) cherry(serving, -0.2, -0.42, 0.09, 0.6);
  const cup = () => {
    ctx.moveTo(-0.53, top);
    ctx.quadraticCurveTo(0, top + 0.09, 0.53, top);
    ctx.lineTo(0.38, 0.95);
    ctx.quadraticCurveTo(0, 1.04, -0.38, 0.95);
    ctx.closePath();
  };
  paint(ctx, paper.mid, cup);
  clipped(ctx, cup, () => {
    if (style < 0.5) {
      paint(ctx, cream.mid, () => {
        for (let i = -3; i <= 3; i += 1) {
          const x = i * 0.17;
          ctx.moveTo(x - 0.043, top - 0.05);
          ctx.lineTo(x + 0.043, top - 0.05);
          ctx.lineTo((x + 0.043) * 0.7, 1.05);
          ctx.lineTo((x - 0.043) * 0.7, 1.05);
        }
      });
    } else if (px > 12) {
      paint(ctx, cream.mid, () => {
        for (let row = 0; row < 3; row++) {
          for (let i = -3; i <= 3; i++) {
            const y = top + 0.27 + row * 0.2;
            const x = (i + (row % 2) * 0.5) * 0.19 * (1 - row * 0.09);
            ctx.moveTo(x + 0.045, y);
            ctx.arc(x, y, 0.045, 0, TAU);
          }
        }
      });
    }
    paint(ctx, paper.deep, () => {
      ctx.moveTo(-0.6, top - 0.02);
      ctx.quadraticCurveTo(0, top + 0.07, 0.6, top - 0.02);
      ctx.lineTo(0.6, top + 0.075);
      ctx.quadraticCurveTo(0, top + 0.165, -0.6, top + 0.075);
    });
  });
}

// ── Small things ────────────────────────────────────────────────────────────

function strawberry({ ctx, cherry: { mid, deep, light }, leaf, px }: Serving) {
  paint(ctx, deep, () => {
    ctx.moveTo(-0.72, -0.3);
    ctx.bezierCurveTo(-0.8, 0.3, -0.2, 1, 0.06, 1);
    ctx.bezierCurveTo(0.4, 1, 0.86, 0.3, 0.76, -0.28);
    ctx.bezierCurveTo(0.6, -0.8, -0.56, -0.8, -0.72, -0.3);
  });
  paint(ctx, mid, () => {
    ctx.moveTo(-0.74, -0.32);
    ctx.bezierCurveTo(-0.8, 0.26, -0.26, 0.92, -0.02, 0.92);
    ctx.bezierCurveTo(0.26, 0.92, 0.72, 0.26, 0.64, -0.3);
    ctx.bezierCurveTo(0.5, -0.8, -0.58, -0.8, -0.74, -0.32);
  });
  if (px > 10) {
    stroke(ctx, light, 0.1, () => {
      for (const [x, y] of [[-0.42, -0.1], [-0.02, -0.02], [0.38, -0.1], [-0.24, 0.3], [0.18, 0.3], [-0.03, 0.6]]) {
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + 0.07);
      }
    });
  }
  paint(ctx, leaf, () => {
    for (let i = 0; i < 5; i++) {
      const turn = Math.PI * (0.02 + i * 0.24);
      const [c, s] = [Math.cos(turn), Math.sin(turn) * 0.62];
      ctx.moveTo(0.14 * s, -0.62 - 0.1 * c);
      ctx.quadraticCurveTo(c * 0.4 + 0.16 * s, -0.62 + s * 0.4, c * 0.72, -0.6 + s * 0.72);
      ctx.quadraticCurveTo(c * 0.4 - 0.16 * s, -0.62 + s * 0.3, -0.14 * s, -0.66 + 0.1 * c);
    }
    ctx.rect(-0.05, -0.98, 0.1, 0.34);
  });
}

function cherryPair(serving: Serving) {
  const { ctx, cherry: { deep }, leaf } = serving;
  stroke(ctx, deep, 0.1, () => {
    ctx.moveTo(-0.42, 0.3);
    ctx.quadraticCurveTo(-0.3, -0.4, 0.2, -0.85);
    ctx.quadraticCurveTo(0.42, -0.3, 0.46, 0.42);
  });
  paint(ctx, leaf, () => {
    ctx.moveTo(0.18, -0.84);
    ctx.bezierCurveTo(0.3, -1.16, 0.8, -1.1, 0.98, -0.72);
    ctx.bezierCurveTo(0.7, -0.52, 0.34, -0.56, 0.18, -0.84);
  });
  for (const [x, y] of [[-0.44, 0.42], [0.48, 0.52]]) {
    paint(ctx, deep, () => ctx.arc(x, y + 0.04, 0.4, 0, TAU));
    paint(ctx, serving.cherry.mid, () => ctx.arc(x - 0.02, y, 0.38, 0, TAU));
    stroke(ctx, serving.cherry.light, 0.09, () => ctx.arc(x, y, 0.24, Math.PI * 1.08, Math.PI * 1.4));
  }
}

const HEROES = [stackCone, softSwirl, sundae, stackCone, tub];
const SIDES = [lolly, softSwirl, lolly, stackCone, tub, lolly];

/** Columns come in pairs: a wide one with big servings and a narrow one with small ones. */
const PAIR = 0.69;
const COLUMNS = [
  { x: -0.15, pitch: 0.82, half: 0.355, kinds: HEROES },
  { x: 0.2, pitch: 0.5, half: 0.215, kinds: SIDES },
] as const;

interface Place {
  x: number;
  y: number;
  half: number;
  tilt: number;
  draw: (serving: Serving) => void;
  rand: Rand;
}

// scheme-mode: semantic — flavours from fgColors, wafer and cherry from the closest hues
export const iceCreamParlour: PatternGenerator = {
  name: 'ice-cream-parlour',
  displayName: 'Ice Cream Parlour',
  description:
    'Ice cream in every shape: tall stacks of scoops in waffle cones, soft swirls, lollies with a bite, sundae glasses and paper tubs, with drips, sauce, sprinkles, wafers and cherries. Summer dessert, gelato, popsicle.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coneSize = getParam(options, paramDefs, 'coneSize');
    const scoops = Math.round(getParam(options, paramDefs, 'scoops'));
    const toppings = getParam(options, paramDefs, 'toppings');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = withoutColor(visible.length > 0 ? visible : fgColors, bg);
    // Cream and other pale tones share a hue with wheat, but look like paper as a cone.
    const vivid = pool.filter((color) => rgbToHsl(...hexToRgb(color)).s >= 40 && contrastRatio(color, pale) >= 1.3);
    const wheat = nearestHue(vivid.length > 0 ? vivid : pool, 38);
    const red = nearestHue(vivid.length > 0 ? vivid : pool, 0);
    const marks = [ink, pale, ...pool];
    const flavour = (color: string) => flavourOf(color, pale, ink, marks);
    const tastes = withoutColor(pool, wheat);
    // Few colours: add tints, so scoops on top of each other can be told apart.
    const extra = tastes.length < 4 ? tastes.flatMap((color) => [lerpColor(color, bg, 0.34), lerpColor(color, bg, 0.6)]) : [];
    const creamTone = contrastRatio(pale, bg) < 1.2 ? lerpColor(pale, wheat, 0.26) : pale;
    const parlour: Parlour = {
      ctx,
      flavours: [...tastes, ...extra, ...(tastes.length < 4 ? [] : [creamTone])].map(flavour),
      wafer: flavour(contrastRatio(wheat, ink) < 1.7 ? lerpColor(wheat, bg, 0.45) : lerpColor(wheat, pale, 0.12)),
      cherry: flavour(red),
      leaf: nearestHue(pool, 130),
      cream: flavour(creamTone),
      sauce: flavour(contrastingColor(bg, [ink, red], 1.8)),
      bg,
      scoops,
      toppings,
    };

    const unit = Math.min(width, height) / granularity;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    const place = forkPlaces(rand);
    const servings: Place[] = [];
    /** A serving never keeps small things away from further than this. */
    const REACH = 0.6;
    const nearby = new Map<string, Place[]>();
    const pairs = Math.ceil(reachX / PAIR) + 1;
    for (let pair = -pairs; pair <= pairs; pair++) {
      COLUMNS.forEach(({ x: middle, pitch, half, kinds }, column) => {
        const shift = place(0, pair, column)();
        const rows = Math.ceil(reachY / pitch) + 2;
        const first = Math.floor(place(1, pair, column)() * kinds.length);
        for (let row = -rows; row <= rows; row++) {
          const random = place(2, pair, column, row);
          const [dx, dy, tilt, size, skip] = Array.from({ length: 5 }, random);
          const x = pair * PAIR + middle + (dx - 0.5) * 0.05;
          const y = (row + shift) * pitch + (dy - 0.5) * 0.05;
          const own = half * coneSize * (0.93 + size * 0.12);
          if (Math.abs(x) > reachX + own * 1.2 || Math.abs(y) > reachY + own * 1.25) continue;
          const kind = first + row * (skip < 0.75 ? 1 : 2);
          const serving = { x, y, half: own, tilt: (tilt - 0.5) * 0.34, draw: kinds[((kind % kinds.length) + kinds.length) % kinds.length], rand: random };
          servings.push(serving);
          const key = `${pair},${Math.floor(y / REACH)}`;
          nearby.set(key, [...(nearby.get(key) ?? []), serving]);
        }
      });
    }

    const fillers = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.042, jitter: 0.2 },
        { radius: 0.013, jitter: 0.2, fill: 0.5 },
      ],
      accept: (px, py, pr) => {
        const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
        const [pair, level] = [Math.round(x / PAIR), Math.floor(y / REACH)];
        const close = [-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => nearby.get(`${pair + i},${level + j}`) ?? []));
        return close.every((serving) => {
          const [dx, dy] = [x - serving.x, y - serving.y];
          if (Math.abs(dy) > REACH) return true;
          const [cos, sin] = [Math.cos(serving.tilt), Math.sin(serving.tilt)];
          const across = Math.abs(dx * cos + dy * sin) - serving.half * 0.52;
          const along = Math.abs(dy * cos - dx * sin) - serving.half * 1.02;
          return Math.max(across, along) > r + 0.008;
        });
      },
    });
    for (const { x, y, r, tier, rotation, rand: random } of fillers) {
      const [kind, tone, there] = [random(), random(), random()];
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) {
        const serving: Serving = { ...parlour, rand: random, px: r };
        ctx.rotate((tone - 0.5) * 0.8);
        ctx.scale(r, r);
        if (kind < 0.4) cherryPair(serving);
        else if (kind < 0.7) strawberry(serving);
        else waferFan(serving, 0, 0.85, 1.75, 0);
      } else if (there < toppings && r > 1.6) {
        ctx.rotate(rotation);
        stroke(ctx, pick(parlour.flavours, tone).mid, r * 0.72, () => {
          ctx.moveTo(-r * 0.62, 0);
          ctx.lineTo(r * 0.62, 0);
        });
      }
      ctx.restore();
    }

    for (const { x, y, half, tilt, draw, rand: random } of servings) {
      const px = half * unit;
      ctx.save();
      ctx.translate(width / 2 + x * unit, height / 2 + y * unit);
      ctx.rotate(tilt);
      ctx.scale(px, px);
      draw({ ...parlour, rand: forkRand(random), px });
      ctx.restore();
    }
  },
};
