import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'planetSize', label: 'Planet Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 3, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'moons', label: 'Moons', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const disc = (x: number, y: number, r: number): Trace => (ctx) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const polygon = (...points: readonly (readonly [number, number])[]): Trace => (ctx) => {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
};

// ── A ball with its north pole tipped towards the viewer ────────────────────
// `theta` runs from the north pole (0) to the south pole (π). `phi` is 0 at the front.

class Ball {
  readonly sin: number;
  readonly cos: number;
  constructor(readonly tip: number) {
    this.sin = Math.sin(tip);
    this.cos = Math.cos(tip);
  }
  at(theta: number, phi: number, r = 1) {
    const [st, ct] = [Math.sin(theta), Math.cos(theta)];
    return { x: r * st * Math.sin(phi), y: -r * (ct * this.cos - st * Math.cos(phi) * this.sin), z: r * (ct * this.sin + st * Math.cos(phi) * this.cos) };
  }
  /** Where the meridian `phi` goes behind the rim. */
  rim(phi: number) {
    return Math.atan2(this.sin, -Math.cos(phi) * this.cos);
  }
  meridian(ctx: Ctx, phi: number, r: number, down: boolean) {
    const end = this.rim(phi);
    for (let i = 0; i <= 18; i++) {
      const { x, y } = this.at(end * (down ? i / 18 : 1 - i / 18), phi, r);
      ctx.lineTo(x, y);
    }
  }
  rimAngle(phi: number) {
    const { x, y } = this.at(this.rim(phi), phi);
    return Math.atan2(y, x);
  }
  /** The part of the surface that a wedge takes away. */
  opening([from, to]: Wedge, r: number): Trace {
    return (ctx) => {
      const pole = this.at(0, 0, r);
      ctx.moveTo(pole.x, pole.y);
      this.meridian(ctx, from, r, true);
      ctx.arc(0, 0, r, this.rimAngle(from), this.rimAngle(to), true);
      this.meridian(ctx, to, r, false);
      ctx.closePath();
    };
  }
  /** The part of the surface that stays. */
  rest([from, to]: Wedge, r: number): Trace {
    return (ctx) => {
      const pole = this.at(0, 0, r);
      ctx.moveTo(pole.x, pole.y);
      this.meridian(ctx, from, r, true);
      ctx.arc(0, 0, r, this.rimAngle(from), this.rimAngle(to) + TAU, false);
      this.meridian(ctx, to, r, false);
      ctx.closePath();
    };
  }
  /** Everything north of a parallel. */
  north(theta: number, wave = 0, waves = 6): Trace {
    return (ctx) => {
      if (theta <= this.tip) {
        for (let i = 0; i <= 40; i++) {
          const { x, y } = this.at(theta, (i / 40) * TAU);
          ctx.lineTo(x, y);
        }
        ctx.closePath();
        return;
      }
      const limit = Math.acos(Math.max(-1, Math.min(1, (-Math.cos(theta) * this.sin) / (Math.sin(theta) * this.cos))));
      const points = Array.from({ length: 41 }, (_, i) => {
        const phi = mix(-limit, limit, i / 40);
        return this.at(theta + Math.sin(phi * waves + theta * 9) * wave, phi);
      });
      points.forEach(({ x, y }) => ctx.lineTo(x, y));
      ctx.lineTo(2, points[40].y);
      ctx.lineTo(2, -2);
      ctx.lineTo(-2, -2);
      ctx.lineTo(-2, points[0].y);
      ctx.closePath();
    };
  }
  /** An uneven patch on the surface. */
  patch(theta: number, phi: number, size: number, rough: number, seed: number, stretch = 1): Trace {
    return (ctx) => {
      const count = 22;
      for (let i = 0; i < count; i++) {
        const turn = (i / count) * TAU;
        const r = size * (1 + rough * (0.5 * Math.sin(turn * 2 + seed * 11) + 0.32 * Math.sin(turn * 3 + seed * 29) + 0.22 * Math.sin(turn * 5 + seed * 47)));
        const t = Math.max(0.02, Math.min(Math.PI - 0.02, theta + Math.sin(turn) * r));
        const p = this.at(t, phi + (Math.cos(turn) * r * stretch) / Math.max(0.3, Math.sin(theta)));
        const long = Math.hypot(p.x, p.y);
        const push = p.z < 0 && long > 0 ? 1.03 / long : 1;
        ctx.lineTo(p.x * push, p.y * push);
      }
      ctx.closePath();
    };
  }
}
type Wedge = readonly [number, number];

// ── Kinds of planets ────────────────────────────────────────────────────────

type Texture = 'plain' | 'rings' | 'dots' | 'cells' | 'crystals' | 'bricks' | 'swirls' | 'decks' | 'bubbles';
type Tone = 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'violet' | 'pink' | 'pale' | 'dark';
interface Kind {
  ground: Tone;
  mark: Tone;
  /** From the crust to the core. */
  inside: readonly (readonly [Tone, Texture])[];
  surface: (s: Surface) => void;
  rim?: 'peaks' | 'trees' | 'towers' | 'spikes' | 'volcanoes';
  ring?: number;
}
interface Surface {
  ctx: Ctx;
  ball: Ball;
  ground: string;
  mark: string;
  pale: string;
  dark: string;
  tone: (name: Tone) => string;
  roll: readonly number[];
  /** Pixels per planet radius. */
  size: number;
}

const craters = ({ ctx, ball, ground, dark, pale, roll, size }: Surface, count: number) => {
  for (let i = 0; i < count; i++) {
    const r = 0.06 + ((roll[i % 8] * 7 + i * 0.39) % 1) * 0.13;
    if (r * size < 1.5) continue;
    const [theta, phi] = [0.35 + ((roll[(i + 3) % 8] * 3 + i * 0.618) % 1) * 1.9, ((roll[(i + 5) % 8] * 5 + i * 0.382) % 1) * 3.2 - 1.6];
    fill(ctx, lerpColor(ground, pale, 0.3), ball.patch(theta - 0.02, phi - 0.02, r * 1.2, 0.06, i));
    fill(ctx, lerpColor(ground, dark, 0.32), ball.patch(theta, phi, r, 0.06, i));
  }
};
const cracks = ({ ctx, ball, roll, size }: Surface, color: string, width: number) => {
  ctx.lineCap = 'round';
  stroke(ctx, color, Math.max(width, 1 / size), (c) => {
    for (let i = 0; i < 9; i++) {
      let theta = 0.3 + ((roll[i % 8] * 5 + i * 0.618) % 1) * 1.7;
      let phi = -1.7 + (i / 9) * 3.4;
      let turn = roll[(i + 2) % 8] * TAU;
      for (let k = 0; k < 7; k++) {
        const { x, y, z } = ball.at(theta, phi);
        if (k === 0 || z < 0) c.moveTo(x, y);
        else c.lineTo(x, y);
        turn += (((roll[(i + k) % 8] * 9 + k * 0.71) % 1) - 0.5) * 2;
        theta += Math.sin(turn) * 0.17;
        phi += Math.cos(turn) * 0.2;
      }
    }
  });
};

const KINDS: readonly Kind[] = [
  {
    // Sea and land with ice at the pole
    ground: 'blue',
    mark: 'green',
    rim: 'peaks',
    inside: [['green', 'plain'], ['dark', 'dots'], ['red', 'swirls'], ['orange', 'plain'], ['yellow', 'rings'], ['pale', 'plain'], ['yellow', 'plain']],
    surface: ({ ctx, ball, mark, pale, dark, roll }) => {
      for (let i = 0; i < 6; i++) {
        const [theta, phi, size] = [0.75 + ((roll[i] * 3 + i * 0.41) % 1) * 1.3, -1.9 + i * 0.76 + roll[7 - i] * 0.4, 0.26 + roll[(i + 2) % 8] * 0.22];
        fill(ctx, mark, ball.patch(theta, phi, size, 0.42, roll[i] + i));
        fill(ctx, lerpColor(mark, dark, 0.22), ball.patch(theta + 0.04, phi + 0.05, size * 0.42, 0.45, roll[i] + i * 2));
      }
      fill(ctx, pale, ball.patch(0.02, 0, 0.36, 0.2, roll[1]));
      for (let i = 0; i < 4; i++) fill(ctx, withAlpha(pale, 0.85), ball.patch(0.7 + i * 0.42, -1.5 + roll[i] * 3, 0.06, 0.2, i, 4));
    },
  },
  {
    // Bands of gas with a storm
    ground: 'orange',
    mark: 'pale',
    ring: 1,
    inside: [['orange', 'plain'], ['yellow', 'swirls'], ['pink', 'plain'], ['violet', 'bubbles'], ['blue', 'plain'], ['teal', 'plain'], ['pale', 'plain']],
    surface: ({ ctx, ball, ground, mark, dark, tone, roll }) => {
      const bands = [ground, mark, tone('red'), lerpColor(ground, mark, 0.5), tone('yellow'), ground, mark, tone('red'), lerpColor(ground, dark, 0.25)];
      for (let i = bands.length - 1; i >= 0; i--) fill(ctx, bands[i], ball.north(0.3 + (i / bands.length) * 2.45 + roll[i % 8] * 0.12, 0.028, 5 + Math.floor(roll[i % 8] * 4)));
      const [theta, phi] = [1.35 + roll[2] * 0.3, roll[3] < 0.5 ? -1.12 : 1.1];
      fill(ctx, mark, ball.patch(theta, phi, 0.2, 0, 0, 1.7));
      fill(ctx, tone('red'), ball.patch(theta, phi, 0.145, 0, 0, 1.7));
      fill(ctx, lerpColor(tone('red'), dark, 0.3), ball.patch(theta, phi, 0.06, 0, 0, 1.9));
    },
  },
  {
    // Ice over a hidden sea
    ground: 'pale',
    mark: 'teal',
    rim: 'spikes',
    inside: [['pale', 'plain'], ['teal', 'bubbles'], ['blue', 'swirls'], ['dark', 'plain'], ['violet', 'rings'], ['pink', 'plain'], ['yellow', 'plain']],
    surface: (s) => {
      for (let i = 0; i < 5; i++) fill(s.ctx, lerpColor(s.ground, s.mark, 0.24), s.ball.patch(0.5 + i * 0.4, -1.4 + s.roll[i] * 2.8, 0.2 + s.roll[i + 1] * 0.14, 0.3, i, 1.5));
      cracks(s, s.mark, 0.022);
    },
  },
  {
    // Crust that breaks over glowing magma
    ground: 'dark',
    mark: 'orange',
    rim: 'volcanoes',
    inside: [['dark', 'plain'], ['red', 'bubbles'], ['orange', 'plain'], ['yellow', 'swirls'], ['pale', 'rings'], ['orange', 'plain'], ['yellow', 'plain']],
    surface: (s) => {
      cracks(s, s.tone('red'), 0.075);
      cracks(s, s.mark, 0.03);
      for (let i = 0; i < 4; i++) {
        const [theta, phi] = [0.6 + s.roll[i] * 1.2, -1.4 + i * 0.9];
        fill(s.ctx, s.tone('red'), s.ball.patch(theta, phi, 0.12, 0.25, i));
        fill(s.ctx, s.tone('yellow'), s.ball.patch(theta, phi, 0.07, 0.25, i));
      }
    },
  },
  {
    // Honeycomb
    ground: 'yellow',
    mark: 'orange',
    inside: [['orange', 'plain'], ['yellow', 'cells'], ['red', 'plain'], ['orange', 'cells'], ['pale', 'plain'], ['red', 'plain'], ['yellow', 'plain']],
    surface: ({ ctx, ball, mark, dark, size, ground }) => {
      for (let row = 0; row < 9; row++) {
        const theta = 0.25 + row * 0.27;
        const count = Math.max(3, Math.round(Math.sin(theta) * 21));
        for (let i = 0; i < count; i++) {
          const phi = ((i + (row % 2) / 2) / count) * TAU - Math.PI;
          if (ball.at(theta, phi).z < 0.03 || size < 30) continue;
          fill(ctx, (i * 5 + row * 3) % 7 < 2 ? lerpColor(mark, dark, 0.2) : mark, (c) => {
            for (let k = 0; k < 6; k++) {
              const turn = ((k + 0.5) / 6) * TAU;
              const p = ball.at(theta + Math.sin(turn) * 0.125, phi + (Math.cos(turn) * 0.125) / Math.sin(theta));
              c.lineTo(p.x, p.y);
            }
            c.closePath();
          });
        }
      }
      if (size < 30) fill(ctx, lerpColor(ground, mark, 0.5), ball.north(1.2));
    },
  },
  {
    // Rough rock with crystals inside
    ground: 'violet',
    mark: 'pink',
    rim: 'peaks',
    inside: [['violet', 'plain'], ['dark', 'plain'], ['pink', 'crystals'], ['pale', 'crystals'], ['teal', 'crystals'], ['blue', 'plain'], ['pale', 'plain']],
    surface: (s) => craters(s, 13),
  },
  {
    // Woods with roots, soil and a lake inside
    ground: 'green',
    mark: 'teal',
    rim: 'trees',
    inside: [['green', 'plain'], ['orange', 'dots'], ['dark', 'plain'], ['teal', 'bubbles'], ['blue', 'swirls'], ['yellow', 'plain'], ['pale', 'plain']],
    surface: ({ ctx, ball, ground, mark, dark, pale, roll }) => {
      for (let i = 0; i < 7; i++) fill(ctx, lerpColor(ground, i % 2 ? pale : dark, 0.2), ball.patch(0.4 + ((roll[i] * 3 + i * 0.4) % 1) * 1.8, -1.8 + i * 0.6, 0.2 + roll[i] * 0.13, 0.3, i));
      for (let i = 0; i < 3; i++) fill(ctx, mark, ball.patch(0.8 + roll[i] * 1, -1.3 + i * 1.25, 0.11 + roll[i + 3] * 0.09, 0.4, roll[i], 1.5));
      ctx.lineCap = 'round';
      for (let i = 0; i < 26; i++) {
        const { x, y, z } = ball.at(0.3 + ((i * 0.618 + roll[0]) % 1) * 1.9, ((i * 0.382 + roll[1]) % 1) * 3.4 - 1.7);
        if (z > 0.15) fill(ctx, lerpColor(ground, dark, 0.38), polygon([x - 0.035, y + 0.02], [x, y - 0.075], [x + 0.035, y + 0.02]));
      }
    },
  },
  {
    // Decks of a built world
    ground: 'teal',
    mark: 'yellow',
    rim: 'towers',
    inside: [['dark', 'plain'], ['blue', 'decks'], ['violet', 'decks'], ['dark', 'plain'], ['orange', 'rings'], ['yellow', 'plain'], ['pale', 'plain']],
    surface: ({ ctx, ball, ground, mark, dark, pale, roll, size }) => {
      for (const [i, theta] of [2.3, 1.85, 1.4, 0.95, 0.5].entries()) fill(ctx, i % 2 ? ground : lerpColor(ground, dark, 0.22), ball.north(theta));
      const hair = Math.max(0.012, 1 / size);
      stroke(ctx, lerpColor(ground, pale, 0.45), hair, (c) => {
        for (let k = 0; k < 14; k++) {
          const phi = -Math.PI / 2 + (k / 14) * Math.PI;
          for (let i = 0; i <= 14; i++) {
            const { x, y } = ball.at(0.5 + (i / 14) * (ball.rim(phi) - 0.5), phi);
            if (i === 0) c.moveTo(x, y);
            else c.lineTo(x, y);
          }
        }
      });
      for (let i = 0; i < 34; i++) {
        const { x, y, z } = ball.at(0.6 + (i % 5) * 0.4, ((i * 0.618 + roll[0]) % 1) * 3 - 1.5);
        if (z > 0.1) fill(ctx, mark, disc(x, y, 0.022));
      }
    },
  },
  {
    // Dunes and dust
    ground: 'red',
    mark: 'orange',
    rim: 'peaks',
    ring: 0.5,
    inside: [['red', 'plain'], ['orange', 'bricks'], ['violet', 'plain'], ['pink', 'swirls'], ['yellow', 'bubbles'], ['pale', 'plain'], ['orange', 'plain']],
    surface: (s) => {
      for (let i = 6; i >= 0; i--) fill(s.ctx, i % 2 ? s.ground : lerpColor(s.ground, s.mark, 0.45), s.ball.north(0.45 + i * 0.32 + s.roll[i] * 0.1, 0.07, 3 + (i % 3)));
      craters({ ...s, ground: lerpColor(s.ground, s.mark, 0.3) }, 6);
    },
  },
];

// ── One planet ──────────────────────────────────────────────────────────────

interface Sky {
  ctx: Ctx;
  bg: string;
  dark: string;
  pale: string;
  tone: (name: Tone) => string;
  layers: number;
}

const half = (r: number, inner = 0): Trace => (ctx) => {
  ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
  if (inner > 0) ctx.arc(0, 0, inner, Math.PI / 2, -Math.PI / 2, true);
  ctx.closePath();
};

/** Fills a half ring of the cut. Its flat side is the axis of the planet. */
function texture(ctx: Ctx, kind: Texture, r0: number, r1: number, color: string, { dark, pale, size, roll }: { dark: string; pale: string; size: number; roll: readonly number[] }) {
  const deep = r1 - r0;
  if (kind === 'plain' || deep * size < 5) return;
  ctx.save();
  ctx.beginPath();
  half(r1, r0)(ctx);
  ctx.clip();
  const hair = Math.max(0.016, 1.1 / size);
  const [low, high] = [lerpColor(color, dark, 0.3), lerpColor(color, pale, 0.42)];
  const ringOf = (share: number, step: number, draw: (x: number, y: number, turn: number, i: number) => void, shift = 0) => {
    const r = mix(r0, r1, share);
    const count = Math.max(2, Math.round((Math.PI * r) / step));
    for (let i = 0; i < count; i++) {
      const turn = -Math.PI / 2 + ((i + 0.5 + shift) / count) * Math.PI;
      draw(Math.cos(turn) * r, Math.sin(turn) * r, turn, i);
    }
  };
  if (kind === 'rings') {
    const count = Math.max(1, Math.min(3, Math.floor(deep / 0.05)));
    for (let i = 1; i <= count; i++) stroke(ctx, i % 2 ? high : low, hair, half(mix(r0, r1, i / (count + 1))));
  } else if (kind === 'dots') {
    const rows = Math.max(1, Math.round(deep / 0.11));
    for (let row = 0; row < rows; row++) ringOf((row + 0.5) / rows, 0.17, (x, y, _, i) => fill(ctx, i % 3 ? low : high, disc(x, y, Math.min(0.036, deep * 0.24) * (0.7 + roll[(i + row) % 8] * 0.6))), (row % 2) * 0.5 - 0.25);
  } else if (kind === 'bubbles') {
    ringOf(0.32, 0.17, (x, y, _, i) => fill(ctx, high, disc(x, y, deep * (0.1 + roll[i % 8] * 0.12))), 0.2);
    ringOf(0.7, 0.13, (x, y, _, i) => fill(ctx, i % 2 ? high : low, disc(x, y, deep * (0.07 + roll[(i + 3) % 8] * 0.1))));
  } else if (kind === 'bricks') {
    const rows = Math.max(1, Math.round(deep / 0.085));
    stroke(ctx, low, hair, (c) => {
      for (let row = 0; row < rows; row++) {
        const [a, b] = [mix(r0, r1, row / rows), mix(r0, r1, (row + 1) / rows)];
        const count = Math.round((Math.PI * b) / 0.19);
        for (let i = 0; i <= count; i++) {
          const turn = -Math.PI / 2 + ((i + (row % 2) / 2) / count) * Math.PI;
          c.moveTo(Math.cos(turn) * a, Math.sin(turn) * a);
          c.lineTo(Math.cos(turn) * b, Math.sin(turn) * b);
        }
        c.moveTo(0, -a);
        c.arc(0, 0, a, -Math.PI / 2, Math.PI / 2);
      }
    });
  } else if (kind === 'swirls') {
    ctx.lineCap = 'round';
    const step = Math.max(0.16, deep * 1.3);
    ringOf(0.5, step, (x, y, turn, i) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn + (i % 2 ? Math.PI : 0));
      stroke(ctx, i % 2 ? low : high, Math.max(deep * 0.1, 1.1 / size), (c) => {
        const r = deep * 0.3;
        c.moveTo(-r, -step * 0.42);
        c.bezierCurveTo(r * 1.5, -step * 0.4, r * 1.4, step * 0.34, 0, step * 0.26);
        c.bezierCurveTo(-r * 0.9, step * 0.16, -r * 0.4, -step * 0.12, r * 0.25, -step * 0.04);
      });
      ctx.restore();
    });
  } else if (kind === 'crystals') {
    ringOf(0, 0.085, (_x, _y, turn, i) => {
      const long = deep * (0.45 + roll[i % 8] * 0.5);
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const at = (r: number, side: number): readonly [number, number] => [c * r - s * side, s * r + c * side];
      fill(ctx, i % 2 ? high : low, polygon(at(r1, -0.045), at(r1 - long * 0.7, -0.034), at(r1 - long, 0), at(r1 - long * 0.7, 0.034), at(r1, 0.045)));
      fill(ctx, i % 2 ? low : high, polygon(at(r1, 0.01), at(r1 - long * 0.7, 0.008), at(r1 - long, 0), at(r1 - long * 0.7, 0.034), at(r1, 0.045)));
    });
  } else if (kind === 'cells') {
    const cell = Math.max(0.062, 4 / size);
    for (let row = -Math.ceil(r1 / (cell * 1.5)); row * cell * 1.5 <= r1; row++) {
      for (let i = 0; i * cell * 1.732 <= r1 + cell; i++) {
        const [x, y] = [(i + (Math.abs(row) % 2) / 2) * cell * 1.732, row * cell * 1.5];
        const long = Math.hypot(x, y);
        if (long < r0 - cell || long > r1 + cell) continue;
        fill(ctx, (i * 3 + Math.abs(row) * 5) % 4 === 0 ? high : low, (c) => {
          for (let k = 0; k < 6; k++) c.lineTo(x + Math.cos(((k + 0.5) / 6) * TAU) * cell * 0.8, y + Math.sin(((k + 0.5) / 6) * TAU) * cell * 0.8);
          c.closePath();
        });
      }
    }
  } else if (kind === 'decks') {
    const [a, b] = [mix(r0, r1, 0.22), mix(r0, r1, 0.78)];
    ringOf(0.5, Math.max(0.1, deep * 0.9), (_x, _y, turn, i) => {
      const wide = (Math.max(0.1, deep * 0.9) * 0.3) / b;
      fill(ctx, i % 3 === 0 ? high : i % 3 === 1 ? low : lerpColor(color, pale, 0.75), (c) => {
        c.arc(0, 0, b, turn - wide, turn + wide);
        c.arc(0, 0, a, turn + wide, turn - wide, true);
        c.closePath();
      });
    });
  }
  ctx.restore();
}

function rimFeatures(ctx: Ctx, type: NonNullable<Kind['rim']>, ball: Ball, wedge: Wedge, colors: { ground: string; dark: string; pale: string; hot: string }, roll: readonly number[], size: number) {
  const { ground, dark, pale, hot } = colors;
  const [from, to] = [ball.rimAngle(wedge[0]) + 0.12, ball.rimAngle(wedge[1]) + TAU - 0.12];
  const count = type === 'trees' ? 26 : type === 'towers' ? 22 : type === 'volcanoes' ? 7 : 15;
  for (let i = 0; i < count; i++) {
    const r = (roll[i % 8] * 5 + i * 0.618) % 1;
    const turn = mix(from, to, (i + 0.5 + (r - 0.5) * 0.9) / count);
    // Gaps and groups, or the rim would look like a cog.
    if ((type === 'peaks' || type === 'spikes') && (roll[(i + 5) % 8] * 3 + i * 0.27) % 1 < 0.38) continue;
    ctx.save();
    ctx.rotate(turn + Math.PI / 2);
    ctx.translate(0, -0.985);
    if (type === 'peaks') {
      const [w, h] = [0.09 + r * 0.11, 0.045 + r * r * 0.17];
      fill(ctx, lerpColor(ground, dark, 0.35), polygon([-w, 0.03], [0, -h], [w, 0.03]));
      fill(ctx, pale, polygon([-w * 0.32, -h * 0.62], [0, -h], [w * 0.32, -h * 0.62], [w * 0.1, -h * 0.5], [-w * 0.08, -h * 0.68]));
    } else if (type === 'trees') {
      const h = 0.07 + r * 0.055;
      fill(ctx, dark, (c) => c.rect(-0.008, -0.03, 0.016, 0.05));
      if (r > 0.4) {
        fill(ctx, lerpColor(ground, dark, 0.28), polygon([-0.04, -0.018], [0, -h - 0.03], [0.04, -0.018]));
      } else fill(ctx, ground, disc(0, -h * 0.75, 0.042));
    } else if (type === 'towers') {
      const [w, h] = [0.022 + r * 0.024, 0.05 + ((r * 7) % 1) * 0.13];
      fill(ctx, i % 2 ? dark : lerpColor(ground, dark, 0.4), (c) => c.rect(-w, -h, w * 2, h + 0.03));
      if (size > 60) fill(ctx, hot, (c) => {
        for (let k = 0; k * 0.035 < h - 0.02; k++) c.rect(-w * 0.5, -h + 0.014 + k * 0.035, w, 0.013);
      });
    } else if (type === 'spikes') {
      const h = 0.07 + r * 0.12;
      ctx.rotate((r - 0.5) * 0.5);
      fill(ctx, lerpColor(ground, colors.hot, 0.4), polygon([-0.04, 0.03], [-0.026, -h * 0.7], [0, -h], [0.036, 0.03]));
      fill(ctx, pale, polygon([0, 0.03], [0, -h], [0.036, 0.03]));
    } else {
      const h = 0.09 + r * 0.05;
      for (const [dx, up, q] of [[0.03, 0.1, 0.036], [0.075, 0.16, 0.048], [0.05, 0.22, 0.03]]) fill(ctx, lerpColor(ground, pale, 0.35), disc(dx, -h - up, q));
      fill(ctx, hot, polygon([-0.03, -h], [-0.045, -h - 0.075], [-0.008, -h - 0.04], [0.012, -h - 0.1], [0.03, -h]));
      fill(ctx, ground, polygon([-0.17, 0.05], [-0.075, -h * 0.4], [-0.036, -h], [0.036, -h], [0.075, -h * 0.4], [0.17, 0.05]));
      fill(ctx, hot, polygon([-0.02, -h], [0.02, -h], [0.03, -h * 0.4], [0.008, -h * 0.55], [-0.008, -h * 0.25]));
    }
    ctx.restore();
  }
}

function drawPlanet(sky: Sky, kind: Kind, r: number, sun: number, roll: readonly number[], hero: boolean) {
  const { ctx, dark, pale, tone, bg } = sky;
  const ball = new Ball(mix(0.34, 0.56, roll[0]));
  const lean = (roll[1] - 0.5) * 1.1;
  const turn = (roll[2] < 0.5 ? -1 : 1) * mix(0.12, 0.36, (roll[2] * 2) % 1);
  const wedge: Wedge = [turn - 0.76, turn + 0.76];
  const size = r;
  const px = 1 / size;
  // Ice on a pale sky needs a tint of its own.
  const ground = kind.ground === 'pale' && contrastRatio(pale, bg) < 1.6 ? lerpColor(pale, tone(kind.mark), 0.3) : tone(kind.ground);
  const hot = tone(kind.mark);

  ctx.save();
  ctx.scale(r, r);
  ctx.rotate(lean);
  ctx.lineJoin = 'round';
  // The sun's direction in the planet's own frame
  const [lx, ly] = [Math.cos(sun - lean), Math.sin(sun - lean)];

  const ringed = (kind.ring ?? 0) > roll[3] * 0.99;
  const ringTones = [tone('pale'), hot, lerpColor(ground, pale, 0.4), tone('violet')];
  const bands = [[1.3, 1.4], [1.43, 1.6], [1.63, 1.69], [1.75, 1.88]];
  const drawRing = (front: boolean) => {
    ctx.save();
    ctx.scale(1, ball.sin);
    bands.forEach(([a, b], i) => {
      const color = ringTones[(i + Math.floor(roll[4] * 4)) % 4];
      fill(ctx, front ? color : lerpColor(color, dark, 0.22), (c) => {
        c.arc(0, 0, b, front ? 0 : Math.PI, front ? Math.PI : TAU);
        c.arc(0, 0, a, front ? Math.PI : TAU, front ? 0 : Math.PI, true);
        c.closePath();
      });
    });
    ctx.restore();
  };
  if (ringed) drawRing(false);
  if (kind.rim && size > 26 && !ringed) rimFeatures(ctx, kind.rim, ball, wedge, { ground, dark, pale, hot }, roll, size);

  // Skin
  ctx.save();
  ctx.beginPath();
  ball.rest(wedge, 1)(ctx);
  ctx.clip();
  ctx.fillStyle = ground;
  ctx.fillRect(-1.1, -1.1, 2.2, 2.2);
  kind.surface({ ctx, ball, ground, mark: hot, pale, dark, tone, roll, size });
  ctx.beginPath();
  ctx.rect(-1.2, -1.2, 2.4, 2.4);
  disc(lx * 0.3, ly * 0.3, 1.06)(ctx);
  ctx.fillStyle = withAlpha(dark, 0.34);
  ctx.fill('evenodd');
  ctx.beginPath();
  disc(0, 0, 1.01)(ctx);
  disc(-lx * 0.1, -ly * 0.1, 1.0)(ctx);
  ctx.fillStyle = withAlpha(pale, 0.38);
  ctx.fill('evenodd');
  ctx.restore();

  // Cut: two flat faces for every layer, and the round top of the next layer between them.
  const count = hero ? sky.layers : Math.min(4, sky.layers);
  const inside = kind.inside.slice(0, count - 1);
  const core = kind.inside[Math.min(kind.inside.length - 1, count - 1)];
  const all = [...inside, core].map(([name, look], i) => ({ color: tone(name), look: i === count - 1 ? 'plain' as Texture : look }));
  // Two neighbours of one colour would melt together.
  all.forEach((layer, i) => {
    const before = i === 0 ? ground : all[i - 1].color;
    if (contrastRatio(before, layer.color) < 1.16) layer.color = lerpColor(layer.color, i % 2 ? pale : dark, contrastRatio(layer.color, i % 2 ? pale : dark) < 1.3 ? 0.5 : 0.3);
    if (contrastRatio(before, layer.color) < 1.1) layer.color = lerpColor(layer.color, i % 2 ? dark : pale, 0.34);
  });
  const radii = [1, 0.9];
  const heart = 0.27;
  for (let i = 2; i < count; i++) radii.push(mix(0.9, heart, ((i - 1) / (count - 1)) ** 0.94));
  radii[count - 1] = heart + 0.02;
  const step = 0.085;
  const wedgeOf = (i: number): Wedge => {
    const inset = i === 0 ? 0 : step * Math.min(i, 3) * 0.8;
    return [wedge[0] + inset, wedge[1] - inset];
  };
  for (let i = 0; i < count - 1; i++) {
    const [from, to] = wedgeOf(i);
    const outer = radii[i];
    const inner = radii[i + 1];
    const { color, look } = all[i];
    for (const [phi, side] of [[from, 1], [to, -1]] as const) {
      const lit = side * (lx * Math.cos(phi) + ly * 0.2);
      const shade = lit > 0 ? lerpColor(color, pale, 0.1) : lerpColor(color, dark, 0.2);
      ctx.save();
      ctx.transform(Math.sin(phi), Math.cos(phi) * ball.sin, 0, -ball.cos, 0, 0);
      fill(ctx, shade, half(outer));
      texture(ctx, look, inner, outer, shade, { dark, pale, size, roll });
      ctx.restore();
    }
    // The next shell, or the glowing core
    const next = all[i + 1];
    const open = wedgeOf(i);
    const last = i === count - 2;
    ctx.save();
    ctx.beginPath();
    ball.opening(open, inner)(ctx);
    ctx.clip();
    ctx.fillStyle = next.color;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.beginPath();
    ctx.rect(-1.2, -1.2, 2.4, 2.4);
    disc(lx * inner * 0.28, ly * inner * 0.28, inner * 1.04)(ctx);
    ctx.fillStyle = withAlpha(dark, 0.2);
    ctx.fill('evenodd');
    if (last) {
      fill(ctx, withAlpha(pale, 0.55), disc(lx * inner * 0.34, ly * inner * 0.34, inner * 0.5));
      fill(ctx, withAlpha(pale, 0.7), disc(lx * inner * 0.44, ly * inner * 0.44, inner * 0.22));
    }
    ctx.restore();
    if (inner * size > 6) stroke(ctx, lerpColor(next.color, dark, 0.45), Math.max(0.009, px * 0.7), ball.opening(open, inner));
  }
  stroke(ctx, lerpColor(all[0].color, dark, 0.5), Math.max(0.012, px * 0.8), (c) => {
    const pole = ball.at(0, 0);
    c.moveTo(pole.x, pole.y);
    ball.meridian(c, wedge[0], 1, true);
    c.moveTo(pole.x, pole.y);
    ball.meridian(c, wedge[1], 1, true);
  });
  if (ringed) {
    stroke(ctx, bg, Math.max(0.05, px * 2), (c) => c.ellipse(0, 0, 1.275, 1.275 * ball.sin, 0, 0.16, Math.PI - 0.16));
    drawRing(true);
  }
  ctx.restore();
}

// ── Small bodies ────────────────────────────────────────────────────────────

function drawMoon({ ctx, dark, pale }: Sky, r: number, sun: number, color: string, roll: readonly number[]) {
  const px = r;
  ctx.save();
  ctx.scale(r, r);
  ctx.beginPath();
  disc(0, 0, 1)(ctx);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.fillRect(-1, -1, 2, 2);
  if (px > 4) {
    for (let i = 0; i < 6; i++) {
      const [t, d, s] = [i * 2.4 + roll[0] * 6, 0.2 + ((roll[1] + i * 0.37) % 1) * 0.6, 0.12 + ((roll[2] + i * 0.29) % 1) * 0.16];
      fill(ctx, lerpColor(color, dark, 0.28), disc(Math.cos(t) * d, Math.sin(t) * d, s));
    }
  }
  ctx.beginPath();
  ctx.rect(-1.2, -1.2, 2.4, 2.4);
  disc(Math.cos(sun) * 0.42, Math.sin(sun) * 0.42, 1.08)(ctx);
  ctx.fillStyle = withAlpha(dark, 0.42);
  ctx.fill('evenodd');
  fill(ctx, withAlpha(pale, 0.35), disc(Math.cos(sun) * 0.45, Math.sin(sun) * 0.45, 0.24));
  ctx.restore();
}

function drawSatellite({ ctx, dark, pale, tone }: Sky, r: number, roll: readonly number[], line: string) {
  ctx.save();
  ctx.scale(r, r);
  const panel = tone(pick(['blue', 'violet', 'teal'] as const, roll[0]));
  const foil = tone(pick(['yellow', 'orange', 'pale'] as const, roll[1]));
  fill(ctx, line, (c) => c.rect(-0.95, -0.035, 1.9, 0.07));
  for (const s of [-1, 1]) {
    fill(ctx, panel, (c) => c.rect(s > 0 ? 0.36 : -1, -0.23, 0.64, 0.46));
    fill(ctx, lerpColor(panel, pale, 0.45), (c) => {
      for (let i = 1; i < 4; i++) c.rect((s > 0 ? 0.36 : -1) + i * 0.16 - 0.015, -0.23, 0.03, 0.46);
      c.rect(s > 0 ? 0.36 : -1, -0.015, 0.64, 0.03);
    });
  }
  fill(ctx, foil, (c) => c.roundRect(-0.22, -0.32, 0.44, 0.64, 0.06));
  fill(ctx, lerpColor(foil, dark, 0.3), (c) => c.rect(-0.22, 0.04, 0.44, 0.08));
  fill(ctx, line, (c) => c.rect(-0.025, -0.62, 0.05, 0.32));
  fill(ctx, pale, (c) => {
    c.moveTo(-0.24, -0.66);
    c.quadraticCurveTo(0, -0.36, 0.24, -0.66);
    c.closePath();
  });
  ctx.restore();
}

function drawComet({ ctx, tone, pale }: Sky, r: number, away: number, roll: readonly number[]) {
  ctx.save();
  ctx.rotate(away);
  ctx.scale(r, r);
  const color = tone(pick(['teal', 'yellow', 'orange', 'pink'] as const, roll[0]));
  for (const [y, long, w, k] of [[0, 1.9, 0.32, 0], [-0.17, 1.35, 0.11, 0.35], [0.18, 1.55, 0.1, 0.35], [0, 1.1, 0.15, 0.7]]) {
    fill(ctx, lerpColor(color, pale, k), (c) => {
      c.moveTo(-0.75, y - w);
      c.quadraticCurveTo(0.2, y - w * 0.7, long - 0.75, y * 1.6);
      c.quadraticCurveTo(0.2, y + w * 0.7, -0.75, y + w);
      c.closePath();
    });
  }
  fill(ctx, color, disc(-0.75, 0, 0.32));
  fill(ctx, pale, disc(-0.79, -0.04, 0.17));
  ctx.restore();
}

function drawRock({ ctx, dark, pale }: Sky, r: number, color: string, roll: readonly number[]) {
  const points = Array.from({ length: 9 }, (_, i): readonly [number, number] => {
    const long = r * (0.72 + roll[i % 8] * 0.4);
    return [Math.cos((i / 9) * TAU) * long, Math.sin((i / 9) * TAU) * long * 0.82];
  });
  fill(ctx, color, polygon(...points));
  fill(ctx, lerpColor(color, dark, 0.35), disc(r * 0.24, r * 0.1, r * 0.2));
  fill(ctx, lerpColor(color, pale, 0.35), disc(-r * 0.28, -r * 0.22, r * 0.15));
}

const sparkle = (r: number): Trace => (ctx) => {
  for (let i = 0; i < 4; i++) {
    const turn = (i / 4) * TAU;
    if (i === 0) ctx.moveTo(r, 0);
    ctx.quadraticCurveTo(0, 0, Math.cos(turn + TAU / 4) * r, Math.sin(turn + TAU / 4) * r);
  }
  ctx.closePath();
};

// scheme-mode: semantic — bg as space, each layer in the foreground nearest to its natural hue
export const planetCutaways: PatternGenerator = {
  name: 'planet-cutaways',
  displayName: 'Planet Cutaways',
  description:
    'Planets with a wedge cut out, so crust, glowing mantle and core show in layers: a water world, a ringed gas giant, ice, magma, honeycomb, forest and crystal worlds, with mountains, moons, comets, satellites and one sun. Space, astronomy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const planetSize = getParam(options, paramDefs, 'planetSize');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const moons = getParam(options, paramDefs, 'moons');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 8);

    // ── Colours ──
    const glow = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => glow(p) - glow(q));
    let dark = lerpColor(sorted[0], '#000000', 0.1);
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.3);
    for (let i = 0; i < 6 && contrastRatio(dark, pale) < 6; i++) dark = lerpColor(dark, '#000000', 0.25);
    const night = contrastRatio(bg, pale) > contrastRatio(bg, dark);
    const rich = pool.length > 2;
    const HUES: Record<Exclude<Tone, 'pale' | 'dark'>, number> = { red: 6, orange: 24, yellow: 46, green: 135, teal: 178, blue: 212, violet: 285, pink: 345 };
    const SHADES: Record<Exclude<Tone, 'pale' | 'dark'>, number> = { red: 0.72, orange: 0.52, yellow: 0.3, green: 0.6, teal: 0.42, blue: 0.85, violet: 0.7, pink: 0.38 };
    const rock = night ? lerpColor(dark, pale, 0.24) : lerpColor(dark, pale, 0.12);
    const only = lerpColor(pool[0], dark, 0.12);
    const cache = new Map<Tone, string>();
    const tone = (name: Tone): string => {
      const known = cache.get(name);
      if (known) return known;
      const color = name === 'pale' ? pale : name === 'dark' ? rock : rich ? nearestHue(pool, HUES[name]) : lerpColor(night ? dark : pale, night ? pool[0] : only, night ? 1.12 - SHADES[name] : SHADES[name]);
      cache.set(name, color);
      return color;
    };
    const line = night ? pale : dark;
    const sky: Sky = { ctx, bg, dark, pale, tone, layers };

    const unit = Math.min(width, height) / granularity;
    const [cx, cy] = [width / 2, height / 2];

    // ── One sun, on one of the four diagonals, inside a square picture too ──
    const corner = Math.floor(scene[0] * 4);
    const sunX = (corner % 2 ? 1 : -1) * mix(0.4, 0.62, scene[1]) * unit;
    const sunY = (corner < 2 ? -1 : 1) * mix(0.3, 0.38, scene[2]) * unit;
    const sunR = 0.105 * unit;
    const sunColor = rich ? nearestHue(pool, 44) : pool[0];

    const orderOf = (() => {
      const deck = KINDS.map((kind, i) => [scene[3 + (i % 5)] * (i + 3.7) % 1, kind] as const).sort((p, q) => p[0] - q[0]);
      return (roll: number) => pick(deck, roll)[1];
    })();

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.03,
      tiers: [
        { radius: 0.275, jitter: 0.1 },
        { radius: 0.1, jitter: 0.25 },
        { radius: 0.034, jitter: 0.35 },
        { radius: 0.012, jitter: 0.4 },
      ],
      accept: (x, y, r) => Math.hypot(x - cx - sunX, y - cy - sunY) > r + sunR * 1.9,
    });

    // ── Sky ──
    const haze = lerpColor(bg, line, night ? 0.05 : 0.045);
    for (let i = 5; i >= 1; i--) {
      ctx.fillStyle = i % 2 ? haze : bg;
      ctx.beginPath();
      ctx.arc(cx + sunX, cy + sunY, unit * (0.12 + i * 0.27), 0, TAU);
      ctx.fill();
    }
    ctx.save();
    ctx.translate(cx + sunX, cy + sunY);
    for (let i = 0; i < 20; i++) {
      ctx.save();
      ctx.rotate((i / 20) * TAU + scene[4]);
      const long = sunR * (i % 2 ? 1.42 : 1.72);
      fill(ctx, i % 2 ? sunColor : rich ? nearestHue(withoutColor(pool, sunColor), 20) : lerpColor(bg, sunColor, 0.55), polygon([sunR * 1.12, -sunR * 0.1], [long, 0], [sunR * 1.12, sunR * 0.1]));
      ctx.restore();
    }
    fill(ctx, sunColor, disc(0, 0, sunR));
    fill(ctx, lerpColor(sunColor, pale, 0.4), disc(0, 0, sunR * 0.72));
    fill(ctx, lerpColor(sunColor, pale, 0.75), disc(0, 0, sunR * 0.42));
    ctx.restore();

    const stars = withoutColor(pool, dark);
    for (const item of [...items].reverse()) {
      const { x, y, r, rotation, tier } = item;
      const roll = rolls(item.rand, 16);
      const sun = Math.atan2(cy + sunY - y, cx + sunX - x);
      const color = tone(pick(['pale', 'orange', 'violet', 'teal', 'yellow', 'pink'] as const, roll[5]));
      const moonColor = contrastRatio(color, bg) < 1.25 ? lerpColor(color, dark, 0.3) : color;
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) {
        const kind = orderOf(roll[8]);
        const ringed = (kind.ring ?? 0) > roll[3] * 0.99;
        const size = r * (ringed ? 0.7 : 0.88) * planetSize;
        // Moons on a tilted path: some behind the planet, some in front of it.
        const path = { a: size * (ringed ? 2.05 : 1.42), b: size * 0.42, turn: (roll[1] - 0.5) * 1.1 };
        const count = Math.round(moons * 3 * (0.5 + roll[9] * 0.7));
        const bodies = Array.from({ length: 3 }, (_, i) => ({ t: roll[10] * TAU + i * 2.2, size: size * (0.075 + ((roll[11] + i * 0.4) % 1) * 0.07), show: i < count }));
        const orbiter = contrastingColor(tone(kind.ground), [moonColor, tone('yellow'), pale, lerpColor(dark, pale, 0.4)], 1.7);
        const orbit = (front: boolean) => {
          if (count === 0) return;
          ctx.save();
          ctx.rotate(path.turn);
          ctx.setLineDash([Math.max(3, unit * 0.012), Math.max(3, unit * 0.012)]);
          stroke(ctx, lerpColor(bg, line, 0.42), Math.max(1, unit * 0.0026), (c) => c.ellipse(0, 0, path.a, path.b, 0, front ? 0 : Math.PI, front ? Math.PI : TAU));
          ctx.setLineDash([]);
          for (const body of bodies) {
            if (!body.show || Math.sin(body.t) > 0 !== front) continue;
            ctx.save();
            ctx.translate(Math.cos(body.t) * path.a, Math.sin(body.t) * path.b);
            fill(ctx, bg, disc(0, 0, body.size + Math.max(1.2, unit * 0.0042)));
            drawMoon(sky, body.size, sun - path.turn, orbiter, roll);
            ctx.restore();
          }
          ctx.restore();
        };
        if (!ringed) orbit(false);
        drawPlanet(sky, kind, size, sun, roll, true);
        if (!ringed) orbit(true);
      } else if (tier === 1) {
        if (roll[7] < 0.62) {
          const kind = orderOf(roll[8]);
          drawPlanet(sky, kind, r * 0.84 * planetSize * ((kind.ring ?? 0) > roll[3] * 0.99 ? 0.66 : 1), sun, roll, false);
        } else if (roll[7] < 0.62 + moons * 0.3) {
          ctx.rotate((roll[6] - 0.5) * 1.6);
          drawSatellite(sky, r * 0.78, roll, lerpColor(line, bg, 0.2));
        } else drawComet(sky, r * 0.9, sun + Math.PI, roll);
      } else if (tier === 2) {
        if (roll[7] < moons * 0.75) drawMoon(sky, r * 0.8, sun, moonColor, roll);
        else if (roll[7] < 0.86) {
          ctx.rotate(rotation);
          drawRock(sky, r * 0.8, lerpColor(rock, pale, night ? 0.25 : 0.3), roll);
        } else fill(ctx, contrastingColor(bg, [pick(stars, roll[6]), line], 1.4), sparkle(r * 0.95));
      } else if (roll[7] < 0.45) fill(ctx, contrastingColor(bg, [pick(stars, roll[6]), line], 1.4), sparkle(Math.max(r, 1.6)));
      else fill(ctx, lerpColor(bg, line, 0.6), disc(0, 0, Math.max(r * 0.28, 0.7)));
      ctx.restore();
    }
  },
};
