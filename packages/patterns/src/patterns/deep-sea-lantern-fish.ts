import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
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
  { type: 'slider', key: 'creatureSize', label: 'Creature Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'creatureMix', label: 'Creature Mix', min: 0.25, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** What a creature is drawn with. Its unit is the radius of its place, it looks to the left. */
interface Life {
  ctx: Ctx;
  rand: Rand;
  /** Colour of its own light, the only light it has. */
  light: string;
  accent: string;
  body: string;
  pale: string;
  ink: string;
  brights: readonly string[];
  glow: number;
  /** Radius in pixels, to leave out what nobody could see. */
  px: number;
}

function disc(ctx: Ctx, color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function shape(ctx: Ctx, color: Paint, path: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  path();
  ctx.fill();
}

function stroke(ctx: Ctx, color: Paint, width: number, path: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  path();
  ctx.stroke();
}

/** Soft light around a point. */
function halo(ctx: Ctx, color: string, x: number, y: number, r: number, strength: number) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, r);
  for (const [at, share] of [[0, 1], [0.12, 0.78], [0.3, 0.45], [0.55, 0.18], [0.8, 0.045], [1, 0]]) {
    light.addColorStop(at, withAlpha(color, clamp01(share * strength)));
  }
  disc(ctx, light, x, y, r);
}

/** Paint for a surface that is lit from one point and gets lost in the dark away from it. */
function lit(ctx: Ctx, color: string, x: number, y: number, r: number, strength = 1): CanvasGradient {
  const paint = ctx.createRadialGradient(x, y, 0, x, y, r);
  for (const [at, share] of [[0, 1], [0.3, 0.94], [0.55, 0.62], [0.8, 0.2], [1, 0]]) {
    paint.addColorStop(at, withAlpha(color, share * strength));
  }
  return paint;
}

/** A light organ: a coloured glow with a pale core. */
function lamp({ ctx, pale, glow }: Life, color: string, x: number, y: number, r: number, spread = 4.5) {
  halo(ctx, color, x, y, r * spread * mix(0.7, 1.15, glow / 1.5), 0.85 * Math.min(1.1, 0.4 + glow * 0.5));
  disc(ctx, lerpColor(color, pale, 0.35), x, y, r);
  disc(ctx, pale, x - r * 0.1, y - r * 0.1, r * 0.55);
}

function eye({ ctx, pale, ink }: Life, color: string, x: number, y: number, r: number, look = -0.2) {
  disc(ctx, ink, x, y, r * 1.18);
  disc(ctx, lerpColor(color, pale, 0.5), x, y, r);
  disc(ctx, ink, x + r * look, y, r * 0.58);
  disc(ctx, pale, x + r * (look - 0.16), y - r * 0.24, r * 0.2);
}

/** Needle teeth along a line. `out` tells to which side they grow. */
function teeth({ ctx, pale }: Life, rand: Rand, from: Dot, bend: Dot, to: Dot, count: number, size: number, out: 1 | -1) {
  const at = (t: number): Dot => [
    (1 - t) ** 2 * from[0] + 2 * t * (1 - t) * bend[0] + t * t * to[0],
    (1 - t) ** 2 * from[1] + 2 * t * (1 - t) * bend[1] + t * t * to[1],
  ];
  shape(ctx, pale, () => {
    for (let i = 0; i < count; i++) {
      const [long, lean] = rolls(rand, 2);
      const t = (i + 0.5) / count;
      const [a, b] = [at(t - 0.3 / count), at(t + 0.3 / count)];
      const high = size * (i % 2 ? 0.55 : 1) * mix(0.7, 1.15, long) * mix(1, 0.45, t);
      ctx.moveTo(...a);
      ctx.quadraticCurveTo(a[0] - high * 0.08, a[1] + out * high * 0.6, (a[0] + b[0]) / 2 + (lean - 0.4) * high * 0.3, a[1] + out * high);
      ctx.quadraticCurveTo(b[0], b[1] + out * high * 0.5, ...b);
    }
  });
}

/** A see-through fan of rays from one root. */
function fan({ ctx }: Life, paint: Paint, ray: Paint, root: Dot, from: number, to: number, r: number, count: number) {
  const tips = Array.from({ length: count + 1 }, (_, i): Dot => {
    const a = mix(from, to, i / count);
    return [root[0] + Math.cos(a) * r * (i % 2 ? 0.92 : 1), root[1] + Math.sin(a) * r * (i % 2 ? 0.92 : 1)];
  });
  shape(ctx, paint, () => {
    ctx.moveTo(...root);
    for (const tip of tips) ctx.lineTo(...tip);
  });
  stroke(ctx, ray, 0.012, () => {
    for (const tip of tips) {
      ctx.moveTo(...root);
      ctx.lineTo(...tip);
    }
  });
}

// ── Creatures ───────────────────────────────────────────────────────────────

const angler = (life: Life) => {
  const { ctx, light, accent, body, pale, ink, glow, rand } = life;
  const own = forkRand(rand);
  const bulb: Dot = [-0.82, -0.3];
  const skin = lerpColor(body, light, 0.42);
  const reach = 1.6;
  halo(ctx, light, ...bulb, 1.15 * mix(0.75, 1.15, glow / 1.5), 0.8 * glow);
  // Fins first: they lie in the dark
  const [veil, ray] = [lit(ctx, lerpColor(accent, body, 0.3), ...bulb, reach * 1.12, 0.7), lit(ctx, lerpColor(accent, pale, 0.3), ...bulb, reach * 1.1, 0.8)];
  fan(life, veil, ray, [0.6, 0.0], -0.75, 0.75, 0.36, 6);
  fan(life, veil, ray, [0.36, -0.36], -1.5, -0.35, 0.3, 5);
  fan(life, veil, ray, [0.36, 0.36], 0.35, 1.4, 0.26, 4);
  const outline = () => {
    ctx.moveTo(-0.6, -0.14);
    ctx.bezierCurveTo(-0.52, -0.52, -0.1, -0.66, 0.2, -0.5);
    ctx.bezierCurveTo(0.42, -0.4, 0.5, -0.14, 0.64, -0.09);
    ctx.lineTo(0.64, 0.09);
    ctx.bezierCurveTo(0.5, 0.16, 0.4, 0.56, 0.04, 0.6);
    ctx.bezierCurveTo(-0.36, 0.66, -0.62, 0.5, -0.74, 0.2);
    ctx.quadraticCurveTo(-0.44, 0.36, -0.1, 0.1);
    ctx.quadraticCurveTo(-0.3, -0.1, -0.6, -0.14);
  };
  shape(ctx, ink, outline);
  shape(ctx, lit(ctx, skin, ...bulb, reach), outline);
  // The open mouth
  shape(ctx, lerpColor(ink, accent, 0.3), () => {
    ctx.moveTo(-0.6, -0.14);
    ctx.quadraticCurveTo(-0.3, -0.1, -0.1, 0.1);
    ctx.quadraticCurveTo(-0.44, 0.36, -0.74, 0.2);
    ctx.quadraticCurveTo(-0.6, 0.06, -0.6, -0.14);
  });
  disc(ctx, withAlpha(accent, 0.55), -0.4, 0.17, 0.18, 0.05, 0.2);
  teeth(life, own, [-0.6, -0.14], [-0.3, -0.1], [-0.12, 0.08], 9, 0.22, 1);
  teeth(life, own, [-0.73, 0.19], [-0.44, 0.35], [-0.14, 0.13], 9, 0.24, -1);
  stroke(ctx, lit(ctx, lerpColor(skin, pale, 0.5), ...bulb, 1.3), 0.03, () => {
    ctx.moveTo(-0.6, -0.14);
    ctx.quadraticCurveTo(-0.3, -0.1, -0.1, 0.1);
    ctx.quadraticCurveTo(-0.44, 0.36, -0.74, 0.2);
  });
  // Warts, gill and near fin
  for (let i = 0; i < 16; i++) {
    const [dx, dy, r] = rolls(own, 3);
    const [x, y] = [mix(-0.3, 0.45, dx), mix(-0.46, 0.48, dy)];
    if ((x / 0.62) ** 2 + (y / 0.52) ** 2 > 0.8 || (x < 0 && y > -0.18 && y < 0.36)) continue;
    disc(ctx, lit(ctx, lerpColor(skin, ink, 0.45), ...bulb, reach, 0.8), x, y, mix(0.014, 0.04, r));
  }
  stroke(ctx, lit(ctx, ink, ...bulb, reach, 0.7), 0.022, () => {
    ctx.moveTo(0.06, -0.2);
    ctx.quadraticCurveTo(0.18, 0.06, 0.04, 0.3);
  });
  fan(life, veil, ray, [0.12, 0.16], -0.25, 0.95, 0.3, 5);
  // Rim of light on the brow
  stroke(ctx, lit(ctx, pale, ...bulb, 1.1, 0.9), 0.022, () => {
    ctx.moveTo(-0.6, -0.15);
    ctx.bezierCurveTo(-0.52, -0.52, -0.1, -0.66, 0.2, -0.5);
  });
  eye(life, light, -0.3, -0.29, 0.085);
  // Rod and lure
  stroke(ctx, lit(ctx, lerpColor(skin, pale, 0.25), ...bulb, 1.1), 0.03, () => {
    ctx.moveTo(-0.12, -0.58);
    ctx.bezierCurveTo(-0.24, -1.02, -0.74, -1.0, -0.82, -0.36);
  });
  stroke(ctx, light, 0.016, () => {
    for (const [dx, dy] of [[-0.12, 0.14], [0, 0.18], [0.1, 0.13]]) {
      ctx.moveTo(...bulb);
      ctx.quadraticCurveTo(bulb[0] + dx * 0.3, bulb[1] + dy * 0.8, bulb[0] + dx, bulb[1] + dy);
    }
  });
  lamp(life, light, ...bulb, 0.085, 5);
};

const jellyfish = (life: Life) => {
  const { ctx, light, accent, pale, body, glow, rand } = life;
  const own = forkRand(rand);
  const [lean, tall] = rolls(own, 2);
  ctx.rotate((lean - 0.5) * 0.5);
  halo(ctx, light, 0, -0.35, 1.15 * mix(0.8, 1.15, glow / 1.5), 0.75 * glow);
  // Strings of light
  const strings = 9;
  for (let i = 0; i < strings; i++) {
    const [long, phase, sway] = rolls(own, 3);
    const x0 = mix(-0.5, 0.5, i / (strings - 1));
    const length = mix(0.75, 1.15, long);
    const at = (t: number): Dot => [x0 * mix(1, 0.8, t) + Math.sin(t * 5 + phase * TAU) * 0.09 * t * (0.5 + sway), -0.2 + t * length];
    const fade = ctx.createLinearGradient(0, -0.2, 0, -0.2 + length);
    fade.addColorStop(0, withAlpha(light, 0.8));
    fade.addColorStop(1, withAlpha(light, 0.1));
    stroke(ctx, fade, 0.012, () => {
      for (let k = 0; k <= 12; k++) ctx.lineTo(...at(k / 12));
    });
    for (let k = 1; k < 8; k++) {
      const [x, y] = at(k / 8);
      const size = 0.02 * (1 - k * 0.07);
      disc(ctx, withAlpha(k % 2 ? light : accent, 0.28 * Math.min(1.2, glow)), x, y, size * 2.6);
      disc(ctx, lerpColor(k % 2 ? light : accent, pale, 0.55), x, y, size);
    }
  }
  // Frilled arms
  for (let i = 0; i < 4; i++) {
    const [phase, long] = rolls(own, 2);
    const x0 = (i - 1.5) * 0.13;
    const length = mix(0.5, 0.78, long);
    const fade = ctx.createLinearGradient(0, -0.25, 0, -0.25 + length);
    fade.addColorStop(0, withAlpha(lerpColor(accent, pale, 0.35), 0.85));
    fade.addColorStop(1, withAlpha(accent, 0.05));
    shape(ctx, fade, () => {
      const edge = (t: number, side: number): Dot => [x0 * (1 + t) + Math.sin(t * 6 + phase * TAU) * 0.05 + side * (0.05 + 0.025 * Math.sin(t * 34 + side)) * (1.1 - t), -0.26 + t * length];
      for (let k = 0; k <= 20; k++) ctx.lineTo(...edge(k / 20, 1));
      for (let k = 20; k >= 0; k--) ctx.lineTo(...edge(k / 20, -1));
    });
  }
  // Bell
  const high = mix(0.62, 0.74, tall);
  const bell = () => {
    ctx.moveTo(-0.6, -0.2);
    ctx.bezierCurveTo(-0.64, -0.2 - high * 1.02, -0.3, -0.24 - high, 0, -0.24 - high);
    ctx.bezierCurveTo(0.3, -0.24 - high, 0.64, -0.2 - high * 1.02, 0.6, -0.2);
    for (let i = 0; i < 8; i++) {
      const x = 0.6 - (i + 1) * 0.15;
      ctx.quadraticCurveTo(x + 0.075, -0.09, x, -0.2);
    }
  };
  const glass = ctx.createRadialGradient(0, -0.3, 0.05, 0, -0.42, 0.72);
  glass.addColorStop(0, withAlpha(lerpColor(light, pale, 0.4), 0.95));
  glass.addColorStop(0.45, withAlpha(light, 0.72));
  glass.addColorStop(1, withAlpha(lerpColor(light, body, 0.35), 0.5));
  shape(ctx, glass, bell);
  stroke(ctx, withAlpha(pale, 0.35), 0.014, () => {
    for (const x of [-0.4, -0.22, 0, 0.22, 0.4]) {
      ctx.moveTo(x * 1.25, -0.2);
      ctx.quadraticCurveTo(x * 1.35, -0.2 - high * 0.65, x * 0.3, -0.24 - high * 0.94);
    }
  });
  for (const [x, y, r] of [[-0.17, -0.44, 0.09], [0.17, -0.44, 0.09], [0, -0.53, 0.1], [0, -0.37, 0.08]]) {
    disc(ctx, withAlpha(accent, 0.75), x, y, r, r * 0.72);
    disc(ctx, withAlpha(lerpColor(accent, pale, 0.65), 0.9), x, y, r * 0.5, r * 0.32);
  }
  stroke(ctx, withAlpha(pale, 0.85), 0.018, bell);
  stroke(ctx, withAlpha(pale, 0.75), 0.04, () => {
    ctx.moveTo(-0.42, -0.52);
    ctx.quadraticCurveTo(-0.36, -0.2 - high * 0.86, -0.18, -0.21 - high * 0.94);
  });
};

const combJelly = (life: Life) => {
  const { ctx, light, pale, brights, glow, rand } = life;
  const own = forkRand(rand);
  const [turn, start] = rolls(own, 2);
  ctx.rotate((turn - 0.5) * 1.1);
  halo(ctx, light, 0, 0, 1.0 * mix(0.8, 1.15, glow / 1.5), 0.55 * glow);
  for (const side of [-1, 1]) {
    const line = (t: number): Dot => [side * (0.16 + 0.3 * Math.sin(t * 3)), 0.55 + t * 0.55];
    stroke(ctx, withAlpha(light, 0.6), 0.014, () => {
      for (let k = 0; k <= 10; k++) ctx.lineTo(...line(k / 10));
    });
    stroke(ctx, withAlpha(light, 0.35), 0.01, () => {
      for (let k = 2; k <= 10; k++) {
        const [x, y] = line(k / 10);
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + side * 0.04, y + 0.06, x + side * 0.1, y + 0.09);
      }
    });
  }
  const outline = () => {
    ctx.moveTo(0, -0.78);
    ctx.bezierCurveTo(0.42, -0.78, 0.62, 0.1, 0.42, 0.52);
    ctx.quadraticCurveTo(0.2, 0.7, 0, 0.52);
    ctx.quadraticCurveTo(-0.2, 0.7, -0.42, 0.52);
    ctx.bezierCurveTo(-0.62, 0.1, -0.42, -0.78, 0, -0.78);
  };
  const glass = ctx.createRadialGradient(0, -0.05, 0.05, 0, -0.05, 0.8);
  glass.addColorStop(0, withAlpha(light, 0.5));
  glass.addColorStop(0.6, withAlpha(light, 0.22));
  glass.addColorStop(1, withAlpha(lerpColor(light, pale, 0.4), 0.42));
  shape(ctx, glass, outline);
  stroke(ctx, withAlpha(pale, 0.55), 0.016, outline);
  shape(ctx, withAlpha(lerpColor(light, pale, 0.4), 0.35), () => ctx.ellipse(0, 0.08, 0.11, 0.36, 0, 0, TAU));
  // Combs beat in waves, and the colours run along them.
  const wave = [...brights];
  for (const [i, u] of [-0.92, -0.58, -0.2, 0.2, 0.58, 0.92].entries()) {
    for (let k = 0; k < 13; k++) {
      const t = k / 12;
      const y = mix(-0.62, 0.42, t);
      const wide = 0.47 * Math.sin(Math.PI * mix(0.14, 0.72, t)) ** 0.8;
      const color = pick(wave, (start + k * 0.085 + i * 0.13) % 1);
      const x = u * wide;
      const size = 0.052 * (1 - Math.abs(u) * 0.45);
      if (life.px > 34) disc(ctx, withAlpha(color, 0.32 * Math.min(1.2, glow)), x, y, size * 2.1, 0.05);
      disc(ctx, lerpColor(color, pale, 0.3), x, y, size, 0.017);
    }
  }
};

const squid = (life: Life) => {
  const { ctx, light, accent, body, pale, ink, glow, rand } = life;
  const own = forkRand(rand);
  const [turn] = rolls(own, 1);
  ctx.rotate((turn - 0.3) * 0.7);
  ctx.translate(0.05, 0);
  halo(ctx, light, -0.1, 0, 1.05 * mix(0.8, 1.15, glow / 1.5), 0.65 * glow);
  const skin = lerpColor(body, accent, 0.62);
  const paint = lit(ctx, skin, -0.12, 0, 1.1);
  // Arms
  for (let i = 0; i < 8; i++) {
    const [phase, long] = rolls(own, 2);
    const u = (i - 3.5) / 3.5;
    const feeler = i === 2 || i === 5;
    const length = feeler ? 0.85 : mix(0.42, 0.56, long);
    const at = (t: number): Dot => [-0.26 - t * length, u * mix(0.09, 0.3, Math.sin(t * 2)) + Math.sin(t * 5 + phase * TAU) * 0.05 * t];
    const steps = 12;
    shape(ctx, lit(ctx, i % 2 ? skin : lerpColor(skin, ink, 0.25), -0.15, 0, 1.15), () => {
      const thick = (t: number) => (feeler ? (t > 0.82 ? 0.045 * Math.sin((t - 0.8) * 15.7) + 0.01 : 0.014) : 0.042 * (1 - t) + 0.004);
      for (let k = 0; k <= steps; k++) ctx.lineTo(at(k / steps)[0], at(k / steps)[1] - thick(k / steps));
      for (let k = steps; k >= 0; k--) ctx.lineTo(at(k / steps)[0], at(k / steps)[1] + thick(k / steps));
    });
    for (let k = 2; k <= 5; k++) {
      const [x, y] = at(k / 6);
      disc(ctx, withAlpha(light, 0.35), x, y, 0.028);
      disc(ctx, lerpColor(light, pale, 0.6), x, y, 0.012);
    }
  }
  // Tail fins and mantle
  shape(ctx, paint, () => {
    ctx.moveTo(0.34, 0);
    ctx.quadraticCurveTo(0.5, -0.42, 0.66, -0.36);
    ctx.quadraticCurveTo(0.78, -0.18, 0.9, 0);
    ctx.quadraticCurveTo(0.78, 0.18, 0.66, 0.36);
    ctx.quadraticCurveTo(0.5, 0.42, 0.34, 0);
  });
  const mantle = () => {
    ctx.moveTo(-0.08, -0.2);
    ctx.bezierCurveTo(0.2, -0.27, 0.55, -0.2, 0.9, 0);
    ctx.bezierCurveTo(0.55, 0.2, 0.2, 0.27, -0.08, 0.2);
    ctx.quadraticCurveTo(-0.02, 0, -0.08, -0.2);
  };
  shape(ctx, lerpColor(ink, body, 0.35), mantle);
  shape(ctx, lit(ctx, lerpColor(skin, light, 0.2), 0.05, 0, 0.95), mantle);
  shape(ctx, lit(ctx, lerpColor(skin, pale, 0.12), -0.15, 0, 0.9), () => ctx.ellipse(-0.17, 0, 0.17, 0.15, 0, 0, TAU));
  stroke(ctx, lit(ctx, pale, -0.1, -0.1, 0.8, 0.7), 0.016, mantle);
  // Rows of light organs
  for (let row = -2; row <= 2; row++) {
    for (let k = 0; k < 7; k++) {
      const x = 0.03 + k * 0.115;
      const y = row * 0.075 * (1 - k * 0.12);
      const size = 0.019 * (1 - k * 0.06) * (row % 2 === 0 ? 1.15 : 0.8);
      disc(ctx, withAlpha(light, 0.3 * Math.min(1.3, glow)), x, y, size * 2.5);
      disc(ctx, lerpColor(light, pale, 0.5), x, y, size);
    }
  }
  eye(life, light, -0.16, -0.02, 0.092, -0.1);
};

const gulper = (life: Life) => {
  const { ctx, light, accent, body, pale, ink, glow, rand } = life;
  const own = forkRand(rand);
  const tip: Dot = [-0.52, -0.62];
  halo(ctx, light, ...tip, 1.25 * mix(0.8, 1.15, glow / 1.5), 0.75 * glow);
  const skin = lerpColor(body, light, 0.35);
  // The tail loops back over the head, with a lamp at its end.
  const spine = (t: number): Dot => {
    const a = mix(Math.PI * 0.42, -Math.PI * 0.86, t);
    return [0.14 + Math.cos(a) * mix(0.42, 0.62, t), -0.22 + Math.sin(a) * mix(0.44, 0.5, t)];
  };
  const steps = 26;
  shape(ctx, lit(ctx, lerpColor(skin, pale, 0.08), -0.35, -0.35, 1.45), () => {
    const thick = (t: number) => 0.15 * (1 - t) ** 1.2 + 0.012;
    const side = (k: number, s: number): Dot => {
      const [p, q] = [spine((k - 0.5) / steps), spine((k + 0.5) / steps)];
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const [x, y] = spine(k / steps);
      return [x - ((q[1] - p[1]) / length) * s * thick(k / steps), y + ((q[0] - p[0]) / length) * s * thick(k / steps)];
    };
    ctx.moveTo(-0.02, 0.0);
    for (let k = 0; k <= steps; k++) ctx.lineTo(...side(k, 1));
    for (let k = steps; k >= 0; k--) ctx.lineTo(...side(k, -1));
  });
  for (let k = 4; k < steps; k += 2) {
    const [x, y] = spine(k / steps);
    disc(ctx, withAlpha(light, 0.35), x, y, 0.03);
    disc(ctx, lerpColor(light, pale, 0.5), x, y, 0.013);
  }
  stroke(ctx, lerpColor(light, pale, 0.2), 0.02, () => {
    ctx.moveTo(...spine(1));
    ctx.quadraticCurveTo(-0.5, -0.52, ...tip);
  });
  // The mouth is larger than the rest of the animal.
  const pouch = () => {
    ctx.moveTo(-0.86, -0.1);
    ctx.bezierCurveTo(-0.94, 0.46, -0.6, 0.72, -0.22, 0.62);
    ctx.bezierCurveTo(0.1, 0.56, 0.28, 0.3, 0.2, 0.06);
    ctx.lineTo(0.06, -0.06);
  };
  shape(ctx, ink, pouch);
  shape(ctx, lit(ctx, lerpColor(accent, body, 0.35), -0.5, -0.1, 1.05, 0.9), pouch);
  shape(ctx, lerpColor(ink, accent, 0.22), () => {
    ctx.moveTo(-0.82, -0.08);
    ctx.bezierCurveTo(-0.84, 0.34, -0.5, 0.44, -0.24, 0.34);
    ctx.quadraticCurveTo(-0.02, 0.24, 0.06, -0.02);
  });
  stroke(ctx, withAlpha(ink, 0.35), 0.016, () => {
    for (const [x, y] of [[-0.62, 0.52], [-0.38, 0.6], [-0.14, 0.56], [0.06, 0.42]]) {
      ctx.moveTo(x * 0.86, y * 0.74);
      ctx.quadraticCurveTo(x * 0.96, y * 0.9, x, y);
    }
  });
  teeth(life, own, [-0.82, -0.06], [-0.76, 0.32], [-0.36, 0.38], 7, 0.1, -1);
  // Upper jaw
  const jaw = () => {
    ctx.moveTo(-0.96, -0.16);
    ctx.bezierCurveTo(-0.9, -0.36, -0.42, -0.34, 0.04, -0.2);
    ctx.quadraticCurveTo(0.2, -0.12, 0.22, 0.08);
    ctx.bezierCurveTo(-0.1, -0.1, -0.5, -0.08, -0.96, -0.16);
  };
  shape(ctx, ink, jaw);
  shape(ctx, lit(ctx, lerpColor(skin, light, 0.2), -0.62, -0.4, 1.1), jaw);
  teeth(life, own, [-0.9, -0.14], [-0.5, -0.08], [-0.05, -0.06], 10, 0.11, 1);
  stroke(ctx, lit(ctx, pale, -0.6, -0.45, 0.9, 0.8), 0.02, () => {
    ctx.moveTo(-0.96, -0.16);
    ctx.bezierCurveTo(-0.9, -0.36, -0.42, -0.34, 0.04, -0.2);
  });
  eye(life, accent, -0.74, -0.24, 0.055);
  lamp(life, light, ...tip, 0.06, 5);
};

const viperfish = (life: Life) => {
  const { ctx, light, accent, body, pale, ink, glow, rand } = life;
  const own = forkRand(rand);
  const [turn, bend] = rolls(own, 2);
  ctx.rotate((turn - 0.5) * 0.4);
  const lure: Dot = [-0.72, -0.62];
  halo(ctx, light, ...lure, 0.85 * mix(0.8, 1.15, glow / 1.5), 0.65 * glow);
  halo(ctx, light, -0.35, 0.05, 0.9, 0.36 * glow);
  const skin = lerpColor(body, accent, 0.5);
  const middle = (x: number) => Math.sin((x + 0.4) * 3) * mix(0.05, 0.12, bend) * clamp01(x + 0.5);
  const thick = (x: number) => 0.17 * (1 - ((x + 0.4) / 1.4) ** 1.3) + 0.012;
  const paint = lit(ctx, lerpColor(skin, light, 0.15), -0.55, -0.15, 1.5);
  const veil = lit(ctx, accent, -0.5, -0.1, 1.55, 0.7);
  fan(life, veil, veil, [0.94, middle(0.94)], -0.7, 0.7, 0.24, 6);
  fan(life, veil, veil, [0.6, middle(0.6) + 0.06], 0.3, 1.2, 0.2, 4);
  const xs = Array.from({ length: 21 }, (_, i) => -0.4 + i * 0.0675);
  const flank = () => {
    ctx.moveTo(-0.4, middle(-0.4) - thick(-0.4));
    for (const x of xs) ctx.lineTo(x, middle(x) - thick(x));
    for (const x of [...xs].reverse()) ctx.lineTo(x, middle(x) + thick(x));
  };
  shape(ctx, ink, flank);
  shape(ctx, paint, flank);
  // Head with a jaw that swings far open
  const head = () => {
    ctx.moveTo(-0.3, -0.17);
    ctx.bezierCurveTo(-0.5, -0.3, -0.76, -0.26, -0.9, -0.1);
    ctx.quadraticCurveTo(-0.62, -0.06, -0.42, 0.04);
    ctx.quadraticCurveTo(-0.66, 0.24, -0.92, 0.34);
    ctx.quadraticCurveTo(-0.6, 0.42, -0.3, 0.17);
  };
  shape(ctx, lerpColor(ink, accent, 0.25), () => {
    ctx.moveTo(-0.86, -0.08);
    ctx.lineTo(-0.4, 0.03);
    ctx.lineTo(-0.88, 0.33);
    ctx.quadraticCurveTo(-0.72, 0.1, -0.86, -0.08);
  });
  shape(ctx, ink, head);
  shape(ctx, lit(ctx, lerpColor(skin, light, 0.3), -0.66, -0.2, 0.95), head);
  teeth(life, own, [-0.88, -0.09], [-0.62, -0.06], [-0.46, 0.02], 6, 0.3, 1);
  teeth(life, own, [-0.9, 0.33], [-0.66, 0.23], [-0.46, 0.07], 6, 0.32, -1);
  stroke(ctx, lit(ctx, pale, -0.7, -0.3, 0.8, 0.85), 0.018, () => {
    ctx.moveTo(-0.9, -0.1);
    ctx.bezierCurveTo(-0.76, -0.26, -0.5, -0.3, -0.3, -0.17);
  });
  stroke(ctx, lit(ctx, ink, -0.4, 0, 0.6, 0.6), 0.02, () => {
    ctx.moveTo(-0.28, -0.12);
    ctx.quadraticCurveTo(-0.2, 0.02, -0.28, 0.14);
  });
  eye(life, light, -0.58, -0.15, 0.07);
  stroke(ctx, lit(ctx, lerpColor(skin, pale, 0.3), ...lure, 0.9), 0.018, () => {
    ctx.moveTo(-0.22, -0.17);
    ctx.bezierCurveTo(-0.2, -0.62, -0.5, -0.86, ...lure);
  });
  lamp(life, light, ...lure, 0.045, 5);
  // Two rows of lamps along the belly
  for (const [row, share] of [[0.72, 1], [0.3, 0.65]]) {
    for (let i = 0; i < 15; i++) {
      const x = -0.3 + i * 0.083;
      const y = middle(x) + thick(x) * row;
      const size = 0.02 * share * (1 - i * 0.035);
      disc(ctx, withAlpha(light, 0.32 * Math.min(1.3, glow)), x, y, size * 2.6);
      disc(ctx, lerpColor(light, pale, 0.55), x, y, size);
    }
  }
};

const dumbo = (life: Life) => {
  const { ctx, light, accent, pale, ink, body, glow, rand } = life;
  const own = forkRand(rand);
  const [turn] = rolls(own, 1);
  ctx.rotate((turn - 0.5) * 0.5);
  halo(ctx, light, 0, 0.1, 1.2 * mix(0.8, 1.15, glow / 1.5), 0.75 * glow);
  const skin = lerpColor(lerpColor(accent, light, 0.3), pale, 0.12);
  const paint = lit(ctx, skin, 0, 0.12, 1.15);
  for (const side of [-1, 1]) {
    shape(ctx, lit(ctx, lerpColor(skin, body, 0.25), 0, 0.1, 1.25), () => {
      ctx.moveTo(side * 0.3, -0.38);
      ctx.bezierCurveTo(side * 0.52, -0.86, side * 0.98, -0.8, side * 0.86, -0.46);
      ctx.bezierCurveTo(side * 0.78, -0.26, side * 0.52, -0.2, side * 0.36, -0.16);
    });
  }
  // Webbed arms with curled tips
  const arms = 7;
  shape(ctx, paint, () => {
    ctx.moveTo(-0.4, -0.05);
    ctx.quadraticCurveTo(-0.62, 0.2, -0.78, 0.5);
    for (let i = 0; i < arms; i++) {
      const [x0, x1] = [mix(-0.78, 0.78, i / arms), mix(-0.78, 0.78, (i + 1) / arms)];
      const y = 0.5 + 0.2 * Math.sin(((i + 1) / arms) * Math.PI);
      ctx.quadraticCurveTo((x0 + x1) / 2, y - 0.2, x1, i === arms - 1 ? 0.5 : y);
    }
    ctx.quadraticCurveTo(0.62, 0.2, 0.4, -0.05);
  });
  for (let i = 0; i <= arms; i++) {
    const u = i / arms;
    const [x, y] = [mix(-0.78, 0.78, u), 0.5 + 0.2 * Math.sin(u * Math.PI)];
    const side = u < 0.5 ? -1 : 1;
    stroke(ctx, lit(ctx, lerpColor(skin, pale, 0.2), 0, 0.12, 1.2), 0.045, () => {
      ctx.moveTo(x * 0.5, 0.08);
      ctx.quadraticCurveTo(x * 0.8, 0.3, x, y);
      ctx.quadraticCurveTo(x + side * 0.05, y + 0.12, x + side * 0.13, y + 0.04);
    });
    for (const t of [0.35, 0.6, 0.85]) disc(ctx, withAlpha(pale, 0.7), mix(x * 0.5, x, t), mix(0.08, y, t), 0.016);
  }
  const head = () => {
    ctx.moveTo(-0.44, 0.06);
    ctx.bezierCurveTo(-0.5, -0.5, -0.32, -0.74, 0, -0.74);
    ctx.bezierCurveTo(0.32, -0.74, 0.5, -0.5, 0.44, 0.06);
    ctx.quadraticCurveTo(0, 0.24, -0.44, 0.06);
  };
  shape(ctx, lerpColor(ink, skin, 0.35), head);
  shape(ctx, lit(ctx, skin, 0, 0.08, 1.05), head);
  stroke(ctx, withAlpha(pale, 0.5), 0.035, () => {
    ctx.moveTo(-0.3, -0.44);
    ctx.quadraticCurveTo(-0.22, -0.62, -0.06, -0.65);
  });
  for (const side of [-1, 1]) {
    eye(life, light, side * 0.23, -0.12, 0.1, 0);
    disc(ctx, withAlpha(lerpColor(accent, pale, 0.2), 0.5), side * 0.31, 0.04, 0.055, 0.03);
  }
  stroke(ctx, ink, 0.018, () => {
    ctx.moveTo(-0.05, 0.0);
    ctx.quadraticCurveTo(0, 0.045, 0.05, 0.0);
  });
};

const smallFish = (life: Life, x: number, y: number, s: number, deep: boolean) => {
  const { ctx, light, body, pale, ink, accent, glow } = life;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  halo(ctx, light, -0.1, 0.25, 1.1, 0.5 * glow);
  const skin = lerpColor(body, accent, 0.5);
  const outline = () => {
    if (deep) {
      ctx.moveTo(-0.72, -0.1);
      ctx.bezierCurveTo(-0.5, -0.5, -0.1, -0.5, 0.2, -0.26);
      ctx.lineTo(0.66, -0.07);
      ctx.lineTo(0.66, 0.07);
      ctx.bezierCurveTo(0.3, 0.1, 0.16, 0.66, -0.2, 0.68);
      ctx.bezierCurveTo(-0.55, 0.66, -0.66, 0.2, -0.72, -0.1);
    } else {
      ctx.moveTo(-0.82, 0);
      ctx.bezierCurveTo(-0.6, -0.36, -0.1, -0.34, 0.62, -0.07);
      ctx.lineTo(0.62, 0.07);
      ctx.bezierCurveTo(0, 0.36, -0.6, 0.36, -0.82, 0);
    }
  };
  const veil = lit(ctx, lerpColor(accent, pale, 0.1), -0.2, 0.2, 1.4, 0.85);
  shape(ctx, veil, () => {
    ctx.moveTo(0.58, 0);
    ctx.quadraticCurveTo(0.8, -0.1, 1, -0.32);
    ctx.quadraticCurveTo(0.86, 0, 1, 0.32);
    ctx.quadraticCurveTo(0.8, 0.1, 0.58, 0);
  });
  shape(ctx, veil, () => {
    ctx.moveTo(-0.15, -0.26);
    ctx.lineTo(0.12, deep ? -0.64 : -0.5);
    ctx.lineTo(0.3, -0.16);
  });
  shape(ctx, ink, outline);
  shape(ctx, lit(ctx, lerpColor(skin, light, 0.25), -0.25, 0.3, 1.15), outline);
  stroke(ctx, lit(ctx, pale, -0.4, -0.2, 0.9, 0.6), 0.03, outline);
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const [lx, ly] = deep ? [mix(-0.5, 0.16, t), mix(0.32, 0.36, t) + 0.2 * Math.sin(t * Math.PI)] : [mix(-0.55, 0.5, t), 0.2 - 0.13 * t ** 2];
    disc(ctx, withAlpha(light, 0.38 * Math.min(1.2, glow)), lx, ly, 0.11);
    if (deep) disc(ctx, lerpColor(light, pale, 0.6), lx, ly, 0.032, 0.085);
    else disc(ctx, lerpColor(light, pale, 0.6), lx, ly, 0.045);
  }
  eye(life, light, deep ? -0.42 : -0.52, deep ? -0.16 : -0.06, deep ? 0.17 : 0.13);
  ctx.restore();
};

const lanternShoal = (life: Life) => {
  const own = forkRand(life.rand);
  const places: Dot[] = [[-0.55, -0.35], [0.1, -0.62], [0.62, -0.2], [0.02, 0.02], [-0.5, 0.42], [0.5, 0.45]];
  for (const [x, y] of places) {
    const [dx, dy, size] = rolls(own, 3);
    smallFish(life, x + (dx - 0.5) * 0.14, y + (dy - 0.5) * 0.14, mix(0.25, 0.34, size), false);
  }
};
const hatchetfish = (life: Life) => smallFish(life, 0, 0, 0.92, true);
const lanternfish = (life: Life) => smallFish(life, 0, 0, 0.95, false);

type Creature = (life: Life) => void;
/** Largest places first. Each list starts with the animals that stay when the mix is low. */
const CAST: readonly (readonly Creature[])[] = [
  [angler, jellyfish, squid, gulper, viperfish, dumbo],
  [jellyfish, lanternShoal, combJelly, viperfish, dumbo, hatchetfish, squid],
  [lanternfish, combJelly, hatchetfish, jellyfish],
];

// ── Visitors ────────────────────────────────────────────────────────────────

/** A small research submarine around the origin, 2 long, looking to the right. */
function drawSubmarine(ctx: Ctx, colors: { hull: string; trim: string; window: string; pale: string; ink: string }) {
  const { hull, trim, window: glass, pale, ink } = colors;
  halo(ctx, glass, 0.5, 0, 1.1, 0.4);
  stroke(ctx, lerpColor(hull, ink, 0.4), 0.07, () => {
    ctx.moveTo(-0.95, 0);
    ctx.lineTo(-0.7, 0);
  });
  for (const side of [-1, 1]) disc(ctx, lerpColor(trim, ink, 0.2), -0.98, side * 0.17, 0.05, 0.17);
  shape(ctx, lerpColor(trim, ink, 0.25), () => {
    ctx.moveTo(-0.72, -0.05);
    ctx.lineTo(-0.9, -0.42);
    ctx.lineTo(-0.62, -0.42);
    ctx.lineTo(-0.34, -0.2);
  });
  shape(ctx, trim, () => ctx.roundRect(-0.28, -0.66, 0.5, 0.36, 0.08));
  stroke(ctx, lerpColor(trim, ink, 0.2), 0.05, () => {
    ctx.moveTo(-0.1, -0.64);
    ctx.lineTo(-0.1, -0.9);
    ctx.lineTo(0.08, -0.9);
  });
  const metal = ctx.createLinearGradient(0, -0.45, 0, 0.45);
  metal.addColorStop(0, lerpColor(hull, pale, 0.35));
  metal.addColorStop(0.45, hull);
  metal.addColorStop(1, lerpColor(hull, ink, 0.6));
  shape(ctx, metal, () => ctx.ellipse(-0.02, 0, 0.8, 0.42, 0, 0, TAU));
  stroke(ctx, withAlpha(ink, 0.4), 0.025, () => {
    ctx.moveTo(-0.3, -0.39);
    ctx.quadraticCurveTo(-0.38, 0, -0.3, 0.39);
  });
  stroke(ctx, trim, 0.07, () => {
    ctx.moveTo(-0.72, 0.17);
    ctx.quadraticCurveTo(-0.1, 0.36, 0.66, 0.2);
  });
  disc(ctx, trim, 0.42, -0.04, 0.31, 0.31);
  disc(ctx, glass, 0.44, -0.04, 0.25, 0.25);
  // The pilot
  disc(ctx, lerpColor(ink, trim, 0.25), 0.42, -0.03, 0.085);
  shape(ctx, lerpColor(ink, trim, 0.25), () => ctx.ellipse(0.4, 0.2, 0.15, 0.13, 0, Math.PI, TAU));
  disc(ctx, withAlpha(pale, 0.7), 0.54, -0.15, 0.06, 0.035, 0.7);
  disc(ctx, trim, -0.14, -0.02, 0.12);
  disc(ctx, glass, -0.14, -0.02, 0.08);
  disc(ctx, trim, -0.48, -0.02, 0.1);
  disc(ctx, glass, -0.48, -0.02, 0.065);
  stroke(ctx, lerpColor(trim, ink, 0.3), 0.06, () => {
    ctx.moveTo(-0.5, 0.52);
    ctx.lineTo(0.45, 0.52);
    ctx.moveTo(-0.3, 0.38);
    ctx.lineTo(-0.3, 0.5);
    ctx.moveTo(0.25, 0.38);
    ctx.lineTo(0.25, 0.5);
  });
}

/** An old wooden ship that sank long ago, 2 long, standing on the origin. */
function drawWreck(ctx: Ctx, colors: { wood: string; gap: string; cloth: string; line: string }) {
  const { wood, gap, cloth, line } = colors;
  ctx.rotate(-0.13);
  stroke(ctx, wood, 0.06, () => {
    ctx.moveTo(-0.32, -0.4);
    ctx.lineTo(-0.46, -1.34);
    ctx.moveTo(0.28, -0.42);
    ctx.lineTo(0.24, -0.98);
    ctx.moveTo(-0.72, -1.02);
    ctx.lineTo(-0.1, -1.1);
  });
  shape(ctx, cloth, () => {
    ctx.moveTo(-0.7, -1.0);
    ctx.lineTo(-0.12, -1.08);
    ctx.quadraticCurveTo(-0.02, -0.8, -0.14, -0.6);
    ctx.lineTo(-0.24, -0.74);
    ctx.lineTo(-0.34, -0.56);
    ctx.lineTo(-0.46, -0.72);
    ctx.lineTo(-0.6, -0.62);
    ctx.quadraticCurveTo(-0.58, -0.84, -0.7, -1.0);
  });
  stroke(ctx, line, 0.016, () => {
    ctx.moveTo(-0.46, -1.32);
    ctx.quadraticCurveTo(-0.76, -0.8, -0.94, -0.5);
    ctx.moveTo(-0.46, -1.32);
    ctx.quadraticCurveTo(0, -0.66, 0.6, -0.4);
  });
  shape(ctx, wood, () => {
    ctx.moveTo(-1.06, -0.66);
    ctx.quadraticCurveTo(-0.8, -0.42, -0.4, -0.42);
    ctx.lineTo(0.62, -0.4);
    ctx.lineTo(0.66, -0.62);
    ctx.lineTo(0.98, -0.66);
    ctx.quadraticCurveTo(1.0, -0.2, 0.8, 0.12);
    ctx.lineTo(-0.7, 0.12);
    ctx.quadraticCurveTo(-0.94, -0.2, -1.06, -0.66);
  });
  // The hull is broken open, and its ribs show.
  shape(ctx, gap, () => {
    ctx.moveTo(0.0, -0.32);
    ctx.lineTo(0.12, -0.24);
    ctx.lineTo(0.24, -0.33);
    ctx.lineTo(0.42, -0.26);
    ctx.lineTo(0.5, -0.02);
    ctx.lineTo(0.38, 0.1);
    ctx.lineTo(0.06, 0.1);
    ctx.lineTo(-0.06, -0.08);
  });
  stroke(ctx, wood, 0.035, () => {
    for (const x of [0.08, 0.2, 0.32]) {
      ctx.moveTo(x, -0.3);
      ctx.quadraticCurveTo(x + 0.07, -0.1, x + 0.02, 0.1);
    }
  });
  stroke(ctx, line, 0.014, () => {
    for (const [i, y] of [-0.3, -0.18, -0.06].entries()) {
      ctx.moveTo(-0.92 + i * 0.05, y);
      ctx.lineTo(-0.06, y + 0.02);
      ctx.moveTo(0.52, y + 0.03);
      ctx.lineTo(0.94 - i * 0.03, y);
    }
  });
  for (const x of [-0.72, -0.5, -0.28]) disc(ctx, gap, x, -0.24, 0.05);
  disc(ctx, gap, 0.8, -0.44, 0.07);
}

// scheme-mode: semantic — the darkest colour becomes the night water whatever the paper is, all foregrounds become living light
export const deepSeaLanternFish: PatternGenerator = {
  name: 'deep-sea-lantern-fish',
  displayName: 'Deep Sea Lantern Fish',
  description:
    'Night in the deep sea: anglerfish with lamps and needle teeth, jellyfish with strings of light, comb jellies, squid and gulper eels lit only by their own glow, and a small submarine whose beam finds a wreck. Dark, magical, luminous.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const creatureSize = getParam(options, paramDefs, 'creatureSize');
    const glow = getParam(options, paramDefs, 'glow');
    const creatureMix = getParam(options, paramDefs, 'creatureMix');
    const [layoutRand, placeRand] = [forkRand(rand), forkRand(rand)];
    const place = forkPlaces(placeRand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    // The big fish stay large enough to be drawn, or a small picture would lose them all.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), short / 31);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, darkest] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, darkest), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.45, 0.6, 0.75].map((t) => lerpColor(darkest, pale, t));
    const blue = nearestHue(colors, 215);
    // Real black swallows the glow, so the night keeps a little colour.
    let ink = lerpColor(darkest, '#000000', 0.45);
    for (let t = 0.55; t < 0.9 && contrastRatio(ink, '#000000') > 1.45; t += 0.07) ink = lerpColor(darkest, '#000000', t);
    const [upper, lower] = [lerpColor(ink, blue, 0.34), lerpColor(ink, blue, 0.08)];
    // Lights have to be brighter than the water.
    const lights = colors.map((color) => {
      let bright = color;
      for (let t = 0.15; t < 0.7 && contrastRatio(bright, lower) < 5; t += 0.1) bright = lerpColor(color, pale, t);
      return bright;
    });
    const body = lerpColor(lerpColor(blue, pale, 0.22), ink, 0.3);

    const water = ctx.createLinearGradient(0, 0, 0, height);
    water.addColorStop(0, upper);
    water.addColorStop(0.7, lower);
    water.addColorStop(1, lerpColor(ink, blue, 0.14));
    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);

    const zoom = granularity ** -0.55;
    const base = short * zoom;

    // ── Sea bed ──
    const ground = (x: number, layer: number) =>
      height - base * (0.075 - layer * 0.028) - base * 0.03 * (Math.sin((x / base) * 3.1 + layer * 2 + 1) + 0.5 * Math.sin((x / base) * 7.7 + layer));
    const dunes = (layer: number, color: Paint) =>
      shape(ctx, color, () => {
        ctx.moveTo(-1, height + 1);
        for (let i = 0; i <= 80; i++) ctx.lineTo((width * i) / 80, ground((width * i) / 80 - width / 2, layer));
        ctx.lineTo(width + 1, height + 1);
      });
    dunes(0, lerpColor(ink, blue, 0.24));

    // ── Submarines, their beams and the wrecks they find ──
    const span = base * 2.6;
    const count = Math.ceil(width / 2 / span) + 1;
    const visitors: { sub: Dot; wreck: Dot; face: 1 | -1; tint: number }[] = [];
    for (let k = -count; k <= count; k++) {
      const [dx, dy, side, tint, apart] = rolls(place(1, k), 5);
      const face = side < 0.5 ? 1 : -1;
      const middle = width / 2 + (k + (dx - 0.5) * 0.22) * span;
      const reach = Math.min(width * 0.3, base * mix(0.36, 0.46, apart));
      const wreck = middle + face * reach * 0.55;
      visitors.push({
        sub: [middle - face * reach, height - base * mix(0.6, 0.72, dy)],
        wreck: [wreck, ground(wreck - width / 2, 0) + base * 0.035],
        face,
        tint,
      });
    }
    const [subSize, wreckSize] = [base * 0.105, base * 0.2];
    const near = visitors.filter(({ sub, wreck }) => Math.min(sub[0], wreck[0]) < width + base * 0.4 && Math.max(sub[0], wreck[0]) > -base * 0.4);
    const beams = near.map(({ sub, wreck, face }) => {
      const from: Dot = [sub[0] + face * subSize * 0.8, sub[1] + subSize * 0.3];
      const aim = Math.atan2(wreck[1] - wreckSize * 0.45 - from[1], wreck[0] - from[0]);
      const far = Math.hypot(wreck[0] - from[0], wreck[1] - from[1]) + wreckSize * 1.1;
      const open = Math.atan2(wreckSize * 1.02, far - wreckSize);
      return { from, aim, far, open };
    });
    near.forEach(({ wreck, face }, i) => {
      const { from, aim, far, open } = beams[i];
      const ship = (wood: string, gap: string, cloth: string, line: string) => {
        ctx.save();
        ctx.translate(...wreck);
        ctx.scale(face * wreckSize, wreckSize);
        drawWreck(ctx, { wood, gap, cloth, line });
        ctx.restore();
      };
      // Outside the beam only a shadow of the ship can be made out.
      const shade = lerpColor(ink, blue, 0.17);
      ship(shade, lerpColor(ink, blue, 0.08), shade, shade);
      const cone = () => {
        ctx.moveTo(...from);
        ctx.lineTo(from[0] + Math.cos(aim - open) * far, from[1] + Math.sin(aim - open) * far);
        ctx.quadraticCurveTo(from[0] + Math.cos(aim) * far * 1.1, from[1] + Math.sin(aim) * far * 1.1, from[0] + Math.cos(aim + open) * far, from[1] + Math.sin(aim + open) * far);
        ctx.closePath();
      };
      const shine = nearestHue(lights, 48);
      const light = ctx.createRadialGradient(...from, 0, ...from, far * 1.08);
      light.addColorStop(0, withAlpha(lerpColor(shine, pale, 0.5), 0.62));
      light.addColorStop(0.5, withAlpha(lerpColor(shine, pale, 0.2), 0.3));
      light.addColorStop(0.85, withAlpha(shine, 0.17));
      light.addColorStop(1, withAlpha(shine, 0));
      ctx.save();
      ctx.beginPath();
      cone();
      ctx.clip();
      const timber = lerpColor(nearestHue(colors, 25), ink, 0.18);
      dunes(0, lerpColor(lerpColor(ink, shine, 0.42), timber, 0.3));
      ship(timber, lerpColor(ink, timber, 0.12), lerpColor(shine, pale, 0.35), lerpColor(timber, ink, 0.5));
      ctx.fillStyle = light;
      ctx.fillRect(from[0] - far * 1.2, from[1] - far * 1.2, far * 2.4, far * 2.4);
      ctx.restore();
    });
    dunes(1, lerpColor(ink, blue, 0.05));

    // ── Chains of light far behind ──
    for (let k = 0; k < Math.ceil(width / span) * 2; k++) {
      const [x0, y0, turn, wave, tint] = rolls(place(2, k), 5);
      const color = pick(lights, tint);
      const beads = 34;
      for (let i = 0; i < beads; i++) {
        const t = i / beads;
        const x = x0 * width + Math.cos(turn * TAU + Math.sin(t * 5 + wave * TAU) * 0.9) * t * base * 0.75;
        const y = y0 * height * 0.8 + Math.sin(turn * TAU + Math.sin(t * 5 + wave * TAU) * 0.9) * t * base * 0.55;
        const r = base * mix(0.0052, 0.0022, t);
        disc(ctx, withAlpha(color, 0.12 * glow), x, y, r * 2.8);
        disc(ctx, withAlpha(color, mix(0.75, 0.25, t)), x, y, r);
      }
    }
    // Marine snow
    const flakes = Math.min(420, Math.round((90 * width * height) / (base * base)));
    for (let i = 0; i < flakes; i++) {
      const [x, y, size, tint] = rolls(place(3, i), 4);
      disc(ctx, withAlpha(lerpColor(blue, pale, tint), mix(0.12, 0.5, size)), x * width, y * height, Math.max(0.5, base * mix(0.0008, 0.0026, size ** 2)));
    }

    // ── Creatures ──
    const clear = (x: number, y: number, r: number) =>
      near.every(({ sub, wreck }) => Math.hypot(sub[0] - x, sub[1] - y) > r * 0.9 + subSize * 1.05 && Math.hypot(wreck[0] - x, wreck[1] - wreckSize * 0.5 - y) > r * 0.9 + wreckSize * 0.95);
    const items = tossLayout(layoutRand, {
      width,
      height,
      granularity: granularity ** 0.8,
      gap: 0.008,
      tiers: [
        { radius: 0.22 * creatureSize, jitter: 0.08 },
        { radius: 0.13 * creatureSize, jitter: 0.14 },
        { radius: 0.058 * creatureSize, jitter: 0.22, fill: 0.7 },
      ],
      accept: (x, y, r) => clear(x, y, r) && y < height - r * 0.62 && y > r * 0.25,
    }).filter((item) => item.r > 7);
    // The middle of the picture shows as many different animals as possible.
    const ranked = items
      .map((item) => ({ item, own: rolls(item.rand, 5) }))
      .sort((p, q) => Math.hypot(p.item.x - width / 2, (p.item.y - height / 2) * 1.6) - Math.hypot(q.item.x - width / 2, (q.item.y - height / 2) * 1.6));
    const next = [0, 0, 0];
    const [offset, hue] = rolls(place(4), 2);
    for (const { item, own } of ranked) {
      const [turn, tint, second, , bob] = own;
      const cast = CAST[item.tier];
      const kinds = cast.slice(0, Math.max(1, Math.round(creatureMix * cast.length)));
      const kind = kinds[(next[item.tier]++ + Math.floor(offset * kinds.length)) % kinds.length];
      const light = pick(lights, (tint + hue) % 1);
      const others = withoutColor(lights, light);
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.scale(turn < 0.5 ? item.r : -item.r, item.r);
      ctx.rotate((bob - 0.5) * 0.24);
      kind({ ctx, rand: item.rand, light, accent: pick(others, second), body, pale, ink, brights: lights, glow, px: item.r });
      ctx.restore();
    }

    near.forEach(({ sub, face, tint }, i) => {
      const { from } = beams[i];
      const hull = nearestHue(lights, tint < 0.5 ? 48 : 15);
      ctx.save();
      ctx.translate(...sub);
      ctx.scale(face * subSize, subSize);
      ctx.rotate(0.1);
      drawSubmarine(ctx, { hull, trim: lerpColor(pick(withoutColor(lights, hull), tint), pale, 0.15), window: lerpColor(nearestHue(lights, 50), pale, 0.55), pale, ink });
      ctx.restore();
      halo(ctx, lerpColor(nearestHue(lights, 48), pale, 0.4), ...from, subSize * 1.1, 0.85);
      disc(ctx, pale, ...from, subSize * 0.1);
    });
    ctx.restore();
  },
};
