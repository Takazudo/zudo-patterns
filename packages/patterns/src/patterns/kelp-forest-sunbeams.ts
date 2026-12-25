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
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kelpWidth', label: 'Kelp Width', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beams', label: 'Sunbeams', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'sealife', label: 'Sea Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function shape(ctx: Ctx, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

/** Outline of a body from its spine: pairs of a place and a half width, tail first. */
function bodyOutline(spine: readonly (readonly [number, number, number])[]): Point[] {
  const last = spine.length - 1;
  const [left, right]: Point[][] = [[], []];
  spine.forEach(([x, y, r], i) => {
    const [ax, ay] = spine[Math.max(0, i - 1)];
    const [bx, by] = spine[Math.min(last, i + 1)];
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const [nx, ny] = [(-(by - ay) / length) * r, ((bx - ax) / length) * r];
    left.push({ x: x + nx, y: y + ny });
    right.unshift({ x: x - nx, y: y - ny });
  });
  return [...left, ...right];
}

interface Fur {
  coat: string;
  dark: string;
  light: string;
  ink: string;
  pale: string;
}

/** Otter asleep on its back at the surface, head to the right. About 1 long; the waterline is y = 0. */
function drawOtter(ctx: Ctx, { coat, dark, light, ink, pale }: Fur, leaf: string, leafLight: string, pup: boolean) {
  // Tail and hind feet
  shape(ctx, dark, () => {
    ctx.moveTo(-0.36, 0.0);
    ctx.bezierCurveTo(-0.5, 0.0, -0.6, 0.06, -0.68, 0.02);
    ctx.bezierCurveTo(-0.62, 0.12, -0.46, 0.12, -0.34, 0.09);
  });
  for (const [x, lean] of [[-0.42, -0.3], [-0.33, 0.05]]) {
    ctx.save();
    ctx.translate(x, -0.03);
    ctx.rotate(lean);
    shape(ctx, dark, () => {
      ctx.moveTo(-0.035, 0.05);
      ctx.bezierCurveTo(-0.08, -0.08, -0.07, -0.15, -0.02, -0.17);
      ctx.quadraticCurveTo(0.03, -0.19, 0.055, -0.14);
      ctx.bezierCurveTo(0.07, -0.08, 0.05, 0.0, 0.045, 0.05);
    });
    line(ctx, coat, 0.012, () => {
      for (const dx of [-0.018, 0.012]) {
        ctx.moveTo(dx, -0.14);
        ctx.lineTo(dx + 0.004, -0.06);
      }
    });
    ctx.restore();
  }
  const body = () => {
    ctx.moveTo(-0.44, 0.04);
    ctx.bezierCurveTo(-0.4, -0.1, -0.16, -0.17, 0.06, -0.13);
    ctx.bezierCurveTo(0.18, -0.11, 0.24, -0.1, 0.3, -0.1);
    ctx.lineTo(0.38, 0.1);
    ctx.bezierCurveTo(0.2, 0.2, -0.3, 0.2, -0.44, 0.04);
  };
  shape(ctx, coat, body);
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  disc(ctx, light, -0.02, -0.15, 0.34, 0.09);
  ctx.restore();
  if (pup) {
    disc(ctx, dark, -0.1, -0.18, 0.15, 0.075, -0.1);
    disc(ctx, coat, 0.03, -0.22, 0.066);
    disc(ctx, light, 0.05, -0.21, 0.042);
    disc(ctx, ink, 0.062, -0.222, 0.014, 0.01);
    line(ctx, ink, 0.009, () => {
      ctx.arc(0.03, -0.245, 0.014, 0.1 * Math.PI, 0.9 * Math.PI);
      ctx.moveTo(0.098, -0.245);
      ctx.arc(0.084, -0.245, 0.014, 0.1 * Math.PI, 0.9 * Math.PI);
    });
  }
  // The leaf goes round the belly like a seat belt.
  for (const [color, w, dx] of [[leaf, 0.115, 0], [leafLight, 0.035, -0.02]] as const) {
    line(ctx, color, w, () => {
      ctx.moveTo(-0.3 + dx, 0.13);
      ctx.bezierCurveTo(-0.25 + dx, -0.02, -0.21 + dx, -0.12, -0.24 + dx, -0.15);
    });
  }
  line(ctx, leaf, 0.075, () => {
    ctx.moveTo(-0.1, 0.17);
    ctx.bezierCurveTo(-0.02, 0.08, 0.02, -0.04, -0.02, pup ? -0.06 : -0.13);
  });
  // Paws on the chest
  if (!pup) {
    for (const [x, y] of [[0.12, -0.15], [0.2, -0.16]]) {
      line(ctx, dark, 0.055, () => {
        ctx.moveTo(x - 0.02, -0.03);
        ctx.quadraticCurveTo(x - 0.05, -0.12, x, y);
      });
    }
    shape(ctx, pale, () => {
      ctx.moveTo(0.1, -0.18);
      ctx.quadraticCurveTo(0.16, -0.26, 0.23, -0.18);
      ctx.quadraticCurveTo(0.16, -0.15, 0.1, -0.18);
    });
  } else {
    line(ctx, dark, 0.05, () => {
      ctx.moveTo(0.16, -0.03);
      ctx.quadraticCurveTo(0.1, -0.12, 0.02, -0.13);
    });
  }
  // Head tilted back, eyes closed
  ctx.save();
  ctx.translate(0.42, -0.07);
  ctx.rotate(-0.12);
  for (const x of [-0.115, 0.115]) disc(ctx, dark, x, -0.045, 0.032);
  disc(ctx, coat, 0, 0, 0.135, 0.125);
  disc(ctx, light, 0, 0.018, 0.108, 0.095);
  disc(ctx, pale, -0.03, 0.045, 0.042, 0.034);
  disc(ctx, pale, 0.03, 0.045, 0.042, 0.034);
  shape(ctx, ink, () => {
    ctx.moveTo(-0.032, 0.006);
    ctx.quadraticCurveTo(0, -0.012, 0.032, 0.006);
    ctx.quadraticCurveTo(0.02, 0.036, 0, 0.038);
    ctx.quadraticCurveTo(-0.02, 0.036, -0.032, 0.006);
  });
  line(ctx, ink, 0.012, () => {
    for (const x of [-0.06, 0.06]) {
      ctx.moveTo(x + 0.028, -0.028);
      ctx.arc(x, -0.036, 0.028, 0.1 * Math.PI, 0.9 * Math.PI);
    }
  });
  line(ctx, ink, 0.005, () => {
    for (const side of [-1, 1]) {
      for (const dy of [0.036, 0.054]) {
        ctx.moveTo(side * 0.05, dy);
        ctx.lineTo(side * 0.14, dy + (dy - 0.045) * 1.4);
      }
    }
  });
  ctx.restore();
}

/** Seal in a turn; `bend` from -1 (looks up) to 1 (dives). About 1 long. */
function drawSeal(ctx: Ctx, { coat, dark, light, ink, pale }: Fur, bend: number) {
  const at = (t: number): Dot => [mix(-0.42, 0.4, t), bend * 0.2 * (4 * (t - 0.42) ** 2 - 0.25)];
  const radii = [0.022, 0.05, 0.095, 0.13, 0.14, 0.125, 0.095, 0.088, 0.08, 0.045];
  const spine = radii.map((r, i) => [...at(i / 9), r] as const);
  const turn = (t: number) => Math.atan2(at(t + 0.05)[1] - at(t - 0.05)[1], at(t + 0.05)[0] - at(t - 0.05)[0]);
  const attach = (t: number, trace: () => void) => {
    ctx.save();
    ctx.translate(...at(t));
    ctx.rotate(turn(t));
    trace();
    ctx.restore();
  };
  attach(0.0, () => {
    for (const side of [-1, 1]) {
      shape(ctx, dark, () => {
        ctx.moveTo(0.04, side * 0.01);
        ctx.quadraticCurveTo(-0.06, side * 0.015, -0.17, side * 0.1);
        ctx.quadraticCurveTo(-0.1, side * 0.0, 0.03, -side * 0.012);
      });
    }
  });
  attach(0.6, () =>
    shape(ctx, dark, () => {
      ctx.moveTo(0.07, 0.06);
      ctx.quadraticCurveTo(0.02, 0.24, -0.12, 0.3);
      ctx.quadraticCurveTo(-0.1, 0.16, -0.04, 0.06);
    }),
  );
  ctx.beginPath();
  traceClosedPath(ctx, bodyOutline(spine));
  ctx.fillStyle = coat;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.beginPath();
  traceClosedPath(ctx, bodyOutline(spine.map(([x, y, r], i) => [x + 0.01, y + r * 0.85, i > 7 ? r * 0.4 : r * 0.62] as const)));
  ctx.fillStyle = light;
  ctx.fill();
  for (const [t, off, r] of [[0.22, -0.4, 0.016], [0.34, -0.5, 0.02], [0.45, -0.3, 0.015], [0.55, -0.6, 0.019], [0.3, -0.05, 0.014], [0.62, -0.2, 0.016]]) {
    const [x, y] = at(t);
    disc(ctx, dark, x, y + off * 0.13, r);
  }
  ctx.restore();
  attach(0.94, () => {
    disc(ctx, ink, 0.0, -0.035, 0.017);
    disc(ctx, ink, 0.085, -0.008, 0.017);
    disc(ctx, pale, 0.004, -0.04, 0.005);
    line(ctx, ink, 0.005, () => {
      for (const dy of [0.012, 0.028]) {
        ctx.moveTo(0.07, dy);
        ctx.lineTo(0.0, dy + 0.04);
      }
    });
  });
}

/** Bat ray seen a little from above, swimming to the right. About 1 wide. */
function drawRay(ctx: Ctx, { coat, dark, light, ink, pale }: Fur, flap: number) {
  line(ctx, dark, 0.018, () => {
    ctx.moveTo(-0.22, 0.02);
    ctx.bezierCurveTo(-0.45, 0.06, -0.6, -0.06, -0.85, 0.04);
  });
  shape(ctx, dark, () => {
    ctx.moveTo(-0.05, 0.02);
    ctx.bezierCurveTo(-0.02, 0.2, -0.14, 0.32 + flap * 0.08, -0.3, 0.42 + flap * 0.12);
    ctx.bezierCurveTo(-0.02, 0.4, 0.16, 0.24, 0.24, 0.05);
  });
  shape(ctx, coat, () => {
    ctx.moveTo(0.34, 0.0);
    ctx.bezierCurveTo(0.3, -0.08, 0.2, -0.12, 0.13, -0.2);
    ctx.bezierCurveTo(0.04, -0.34, -0.12, -0.46 - flap * 0.1, -0.34, -0.5 - flap * 0.14);
    ctx.bezierCurveTo(-0.24, -0.36, -0.2, -0.2, -0.24, 0.0);
    ctx.quadraticCurveTo(-0.24, 0.06, -0.2, 0.08);
    ctx.quadraticCurveTo(0.0, 0.14, 0.2, 0.09);
    ctx.quadraticCurveTo(0.34, 0.06, 0.34, 0.0);
  });
  shape(ctx, light, () => {
    ctx.moveTo(0.13, -0.2);
    ctx.bezierCurveTo(0.04, -0.34, -0.12, -0.46 - flap * 0.1, -0.34, -0.5 - flap * 0.14);
    ctx.bezierCurveTo(-0.14, -0.42, 0.0, -0.28, 0.08, -0.14);
  });
  for (const [x, y, r] of [[-0.06, -0.14, 0.02], [-0.12, -0.26, 0.016], [0.02, -0.08, 0.016], [-0.14, -0.06, 0.02], [-0.02, -0.22, 0.013], [-0.16, -0.36, 0.012]]) disc(ctx, pale, x, y, r);
  disc(ctx, ink, 0.24, -0.03, 0.02);
}

function drawFish(ctx: Ctx, color: string, fin: string, dark: string) {
  shape(ctx, fin, () => {
    ctx.moveTo(-0.24, 0);
    ctx.quadraticCurveTo(-0.4, -0.22, -0.52, -0.24);
    ctx.quadraticCurveTo(-0.44, 0, -0.52, 0.24);
    ctx.quadraticCurveTo(-0.4, 0.22, -0.24, 0);
  });
  shape(ctx, fin, () => {
    ctx.moveTo(0.18, -0.2);
    ctx.quadraticCurveTo(-0.02, -0.4, -0.26, -0.28);
    ctx.lineTo(-0.18, -0.1);
    ctx.lineTo(-0.18, 0.1);
    ctx.quadraticCurveTo(-0.16, 0.34, -0.24, 0.32);
    ctx.quadraticCurveTo(-0.02, 0.34, 0.1, 0.2);
  });
  shape(ctx, color, () => {
    ctx.moveTo(0.46, 0.02);
    ctx.bezierCurveTo(0.34, -0.26, -0.06, -0.32, -0.3, 0);
    ctx.bezierCurveTo(-0.06, 0.32, 0.34, 0.28, 0.46, 0.02);
  });
  disc(ctx, dark, 0.28, -0.05, 0.035);
}

interface KelpTone {
  leaf: string;
  light: string;
  stem: string;
  float: string;
  rim?: string;
}

/** One wavy blade from the origin; it starts at `angle` and bends into the current. */
function drawBlade(ctx: Ctx, tone: KelpTone, x: number, y: number, long: number, wide: number, angle: number, curl: number, phase: number) {
  const steps = 14;
  const [upper, lower, spine]: Dot[][] = [[], [], []];
  let [px, py] = [x, y];
  // The light comes from above, whichever way the blade points.
  const up = Math.cos(angle) < 0 ? -1 : 1;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const heading = angle + curl * t + Math.sin(t * 5 + phase) * 0.16;
    if (i > 0) {
      px += (Math.cos(heading) * long) / steps;
      py += (Math.sin(heading) * long) / steps;
    }
    const half = wide * Math.sin(Math.PI * t ** 0.72) ** 0.8 * 0.5;
    const frill = Math.sin(t * 24 + phase) * wide * 0.09 * Math.min(1, t * 4) * (1 - t * 0.6);
    const [nx, ny] = [-Math.sin(heading) * up, Math.cos(heading) * up];
    spine.push([px, py]);
    upper.push([px - nx * (half + frill), py - ny * (half + frill)]);
    lower.push([px + nx * (half - frill), py + ny * (half - frill)]);
  }
  const through = (points: readonly Dot[], begin: boolean) => {
    points.forEach(([ax, ay], i) => {
      if (i === 0) {
        if (begin) ctx.moveTo(ax, ay);
        else ctx.lineTo(ax, ay);
      } else {
        const [bx, by] = points[i - 1];
        ctx.quadraticCurveTo(bx, by, (ax + bx) / 2, (ay + by) / 2);
      }
    });
    ctx.lineTo(...points[points.length - 1]);
  };
  shape(ctx, tone.leaf, () => {
    through(upper, true);
    through([...lower].reverse(), false);
  });
  shape(ctx, tone.light, () => {
    through(upper, true);
    through([...spine].reverse(), false);
  });
  if (tone.rim) line(ctx, tone.rim, Math.max(0.8, wide * 0.06), () => through(upper.slice(1, -1), true));
}

// scheme-mode: semantic — the bluest foreground is the water, yellow and green make the kelp
export const kelpForestSunbeams: PatternGenerator = {
  name: 'kelp-forest-sunbeams',
  displayName: 'Kelp Forest Sunbeams',
  description:
    'Tall kelp with wavy blades and small floats rises to the light through slanting sunbeams, with a sleeping otter wrapped in a leaf, seals, spotted rays and orange fish. Underwater, ocean, seaweed, calm.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kelpWidth = getParam(options, paramDefs, 'kelpWidth');
    const beams = getParam(options, paramDefs, 'beams');
    const sealife = getParam(options, paramDefs, 'sealife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const fine = granularity ** 0.6;
    const unit = short / fine;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);
    const current = scene[0] < 0.5 ? -1 : 1;

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.28, 0.45, 0.62].map((t) => lerpColor(ink, pale, t));
    const water = nearestHue(colors, 195);
    const warm = nearestHue(colors, 40);
    const orange = nearestHue(colors, 16);
    const top = lerpColor(lerpColor(water, pale, 0.52), warm, 0.08);
    const floor = lerpColor(water, ink, 0.55);
    const seaAt = (v: number) => (v < 0.45 ? lerpColor(top, water, v / 0.45) : lerpColor(water, floor, (v - 0.45) / 0.55));
    let olive = lerpColor(warm, nearestHue(colors, 125), 0.42);
    for (let i = 0; i < 5 && contrastRatio(olive, water) < 1.3; i++) olive = lerpColor(olive, contrastRatio(water, ink) > contrastRatio(water, pale) ? ink : pale, 0.16);
    const sunny = lerpColor(warm, pale, 0.4);
    const brown = lerpColor(orange, ink, 0.55);
    const tones: KelpTone[] = [
      { leaf: lerpColor(water, olive, 0.3), light: lerpColor(lerpColor(water, olive, 0.38), pale, 0.12), stem: lerpColor(water, olive, 0.36), float: lerpColor(water, olive, 0.42) },
      { leaf: lerpColor(olive, ink, 0.12), light: lerpColor(olive, sunny, 0.42), stem: lerpColor(olive, ink, 0.32), float: lerpColor(olive, sunny, 0.62) },
      { leaf: lerpColor(ink, olive, 0.12), light: lerpColor(ink, olive, 0.26), stem: lerpColor(ink, olive, 0.08), float: lerpColor(ink, olive, 0.36), rim: lerpColor(olive, sunny, 0.45) },
    ];

    // ── Air and water ──
    const line0 = Math.min(height * 0.13, unit * 0.13);
    const deep = height - line0;
    ctx.fillStyle = lerpColor(lerpColor(pale, warm, 0.2), water, 0.08);
    ctx.fillRect(-1, -1, width + 2, line0 + 3);
    const sea = ctx.createLinearGradient(0, line0, 0, height);
    for (let i = 0; i <= 6; i++) sea.addColorStop(i / 6, seaAt(i / 6));
    ctx.fillStyle = sea;
    ctx.fillRect(-1, line0, width + 2, deep + 2);

    // Beams come from one bright spot and widen on the way down.
    const lamp = { x: width * mix(0.34, 0.66, scene[1]), y: line0 - short * 0.75 };
    const shine = (layer: number, strength: number) => {
      const spread = Math.atan2(width * 0.75, height - lamp.y);
      const gap = (0.115 * unit) / short;
      const count = Math.ceil(spread / gap) + 1;
      for (let i = -count; i <= count; i++) {
        const own = rolls(place(1, layer, i), 4);
        const angle = (i + own[0] * 0.8) * gap;
        const half = gap * mix(0.12, 0.42, own[1]) * mix(0.7, 1.15, beams);
        if (own[2] > 0.3 + beams * 0.6) continue;
        const long = deep * mix(0.6, 1.05, own[3]);
        const glow = ctx.createLinearGradient(0, line0, 0, line0 + long);
        const alpha = strength * mix(0.55, 1, beams);
        glow.addColorStop(0, withAlpha(sunny, alpha));
        glow.addColorStop(0.5, withAlpha(sunny, alpha * 0.6));
        glow.addColorStop(1, withAlpha(sunny, 0));
        const at = (a: number, y: number) => lamp.x + Math.tan(a) * (y - lamp.y);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.moveTo(at(angle - half, line0), line0);
        ctx.lineTo(at(angle + half, line0), line0);
        ctx.lineTo(at(angle + half * 1.4, line0 + long), line0 + long);
        ctx.lineTo(at(angle - half * 1.4, line0 + long), line0 + long);
        ctx.fill();
      }
    };

    // ── Kelp ──
    const drawPlant = (x: number, own: readonly number[], random: Rand, scale: number, tone: KelpTone) => {
      const s = unit * scale;
      const lean = current * mix(0.1, 0.26, own[0]) * Math.min(1, (short * 1.1) / deep);
      const [p1, a1] = [own[1] * TAU, s * mix(0.02, 0.06, own[2])];
      const stemX = (y: number) => {
        const up = height - y;
        return x + lean * up * 0.7 + Math.sin((up / s) * 2.6 + p1) * a1 * Math.min(1, up / s);
      };
      const from = height + s * 0.05;
      const to = line0 + (own[3] < 0.75 ? s * 0.01 : deep * mix(0.12, 0.35, own[4]));
      const stems = scale > 0.7 ? [0, 0.022] : [0];
      for (const shift of stems) {
        line(ctx, tone.stem, Math.max(1, s * 0.012), () => {
          for (let i = 0; i <= 26; i++) {
            const y = mix(from, to, i / 26);
            ctx.lineTo(stemX(y) + Math.sin((y / s) * 9 + p1) * s * shift, y);
          }
        });
      }
      const gap = s * 0.088;
      const count = Math.min(90, Math.floor((from - to) / gap));
      for (let i = 0; i <= count; i++) {
        const [a, b, c, d] = rolls(random, 4);
        const y = from - (i + a * 0.35) * gap;
        if (y < to - gap) continue;
        const up = i % 2 === 0;
        const near = clamp01((from - y) / (from - to));
        const crown = near > 0.94;
        const long = s * mix(0.2, 0.31, b) * mix(0.8, 1.1, near) * (0.6 + 0.4 * kelpWidth);
        const wide = s * mix(0.04, 0.056, c) * kelpWidth;
        const rise = crown ? mix(-0.25, 0.05, d) : up ? mix(-1.05, -0.7, d) : mix(-0.25, 0.2, d);
        const angle = current > 0 ? rise : Math.PI - rise;
        const curl = current * (up ? 0.62 : -0.42) * mix(0.6, 1.2, a);
        const bx = stemX(y);
        const grip = s * 0.026;
        drawBlade(ctx, tone, bx + Math.cos(angle) * grip * 1.4, y + Math.sin(angle) * grip * 1.4, long, wide, angle, curl, d * TAU + i);
        // Float at the foot of the blade
        disc(ctx, tone.float, bx + Math.cos(angle) * grip, y + Math.sin(angle) * grip, s * 0.019, s * 0.0115, angle);
      }
    };
    const row = (layer: number, pitch: number, scale: number, tone: KelpTone, keep: (x: number, roll: number) => boolean) => {
      const reach = Math.ceil(width / 2 / pitch) + 3;
      for (let i = -reach; i <= reach; i++) {
        const own = rolls(place(2, layer, i), 8);
        const x = width / 2 + (i + scene[2 + layer] + (own[5] - 0.5) * 0.45) * pitch - current * deep * 0.1;
        if (keep(x, own[6])) drawPlant(x, own, place(3, layer, i), scale, tone);
      }
    };

    // ── Animals ──
    const furAt = (v: number, choices: readonly string[]): Fur => {
      const behind = seaAt(v);
      const coat = contrastingColor(behind, [...choices, pale, ink], 1.7);
      return { coat, dark: lerpColor(coat, ink, 0.32), light: lerpColor(coat, pale, 0.42), ink: contrastRatio(coat, ink) > 1.6 ? ink : lerpColor(ink, '#000000', 0.5), pale };
    };
    const swimmers = tossLayout(rand, {
      width,
      height,
      granularity: fine,
      gap: 0.05,
      tiers: [{ radius: 0.15, jitter: 0.12, fill: 0.62 }, { radius: 0.05, jitter: 0.25, fill: 0.3 }, { radius: 0.075, jitter: 0.25, fill: 0.3 }],
    });
    const open = { x: width / 2 + (scene[5] - 0.5) * width * 0.2, half: Math.min(width * 0.3, unit * 0.62) };
    // One large seal or ray in every open place.
    const heroPitch = unit * 1.7;
    const heroReach = Math.ceil(width / 2 / heroPitch) + 1;
    const heroes = Array.from({ length: heroReach * 2 + 1 }, (_, k) => {
      const own = rolls(place(8, k - heroReach), 8);
      const r = unit * mix(0.17, 0.2, own[0]);
      return { x: open.x + (k - heroReach + (own[1] - 0.5) * 0.24) * heroPitch, y: line0 + Math.max(r * 1.5, Math.min(deep, unit * 1.1) * mix(0.4, 0.62, own[2])), r, own };
    });
    const drawAnimal = (r: number, v: number, own: readonly number[], isSeal: boolean) => {
      ctx.scale(r * 2 * (own[2] < 0.6 ? current : -current), r * 2);
      if (isSeal) {
        ctx.rotate(mix(-0.5, 0.35, own[4]));
        drawSeal(ctx, furAt(v, [lerpColor(brown, pale, 0.12), lerpColor(pale, water, 0.25), lerpColor(pale, brown, 0.3)]), own[5] < 0.5 ? mix(-1.4, -0.5, own[6]) : mix(0.4, 1.1, own[6]));
      } else {
        ctx.rotate(mix(-0.45, 0.2, own[4]));
        drawRay(ctx, furAt(v, [lerpColor(ink, water, 0.18), lerpColor(pale, water, 0.3)]), mix(-0.6, 1, own[5]));
      }
    };
    const drawSwimmers = (behind: boolean) => {
      for (const { x, y, r, tier, rand: random } of swimmers) {
        const own = rolls(random, 14);
        if (own[0] < 0.4 !== behind || own[1] > ((sealife - 0.12) * 1.3) / Math.max(1, fine) ** 0.8) continue;
        if (y < line0 + r * 1.35 || y > height - r * 0.7) continue;
        if (heroes.some((hero) => Math.hypot(hero.x - x, hero.y - y) < hero.r + r)) continue;
        const v = clamp01((y - line0) / deep);
        const face = own[2] < 0.6 ? current : -current;
        ctx.save();
        ctx.translate(x, y);
        if (tier === 0) {
          drawAnimal(r, v, own, own[3] < 0.5);
        } else {
          const color = contrastingColor(seaAt(v), [orange, warm, pale], 1.5);
          const fins = lerpColor(color, contrastRatio(color, ink) > 3 ? ink : pale, 0.25);
          const count = tier === 1 ? 1 : 7;
          for (let i = 0; i < count; i++) {
            const s = tier === 1 ? r * 1.7 : Math.max(5, r * 0.44);
            ctx.save();
            if (tier === 2) ctx.translate(((i % 3) - 1 + (own[4 + i] - 0.5) * 0.5) * r * 0.75 + (Math.floor(i / 3) % 2) * r * 0.3, (Math.floor(i / 3) - 1 + (own[6 + i] - 0.5) * 0.5) * r * 0.55);
            ctx.scale(s * face, s);
            ctx.rotate(mix(-0.25, 0.12, own[3]));
            drawFish(ctx, color, fins, ink);
            ctx.restore();
          }
        }
        ctx.restore();
      }
    };

    shine(0, 0.42);
    row(0, unit * 0.3, 0.5, tones[0], () => true);
    shine(1, 0.24);
    drawSwimmers(true);
    row(1, unit * 0.62, 0.95, tones[1], (_, roll) => roll < 0.86);
    shine(2, 0.16);
    drawSwimmers(false);
    for (const { x, y, r, own } of heroes) {
      ctx.save();
      ctx.translate(x, y);
      drawAnimal(r, clamp01((y - line0) / deep), own, own[3] < 0.68);
      ctx.restore();
    }

    // ── The sea bed ──
    const bed = Math.min(height * 0.12, unit * 0.085);
    const rocks = (color: string, high: number, layer: number, pitch: number) =>
      shape(ctx, color, () => {
        ctx.moveTo(-pitch, height + 2);
        for (let i = -1; (i - 1) * pitch < width; i++) {
          const own = rolls(place(4, layer, i), 2);
          const lift = high * mix(0.35, 1, own[0]);
          ctx.bezierCurveTo((i + 0.1) * pitch, height - lift * 1.3, (i + 0.8) * pitch, height - lift * 1.4, (i + 1) * pitch, height - high * 0.15);
        }
        ctx.lineTo(width + pitch * 2, height + 2);
      });
    rocks(lerpColor(floor, ink, 0.45), bed * 1.25, 0, unit * 0.24);
    rocks(lerpColor(ink, floor, 0.12), bed * 0.72, 1, unit * 0.17);
    const guests = Math.ceil(width / (unit * 0.16)) + 1;
    for (let i = 0; i < guests; i++) {
      const own = rolls(place(5, i), 6);
      const [x, y, r] = [(i + own[0]) * unit * 0.16, height - bed * mix(0.2, 0.62, own[1]), unit * mix(0.014, 0.024, own[2])];
      if (own[3] < 0.42) {
        shape(ctx, own[4] < 0.5 ? orange : warm, () => {
          for (let k = 0; k < 10; k++) {
            const angle = (k / 10) * TAU + own[5] * 2;
            const reach = k % 2 ? r * 0.5 : r * 1.35;
            ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach * 0.8);
          }
        });
      } else if (own[3] < 0.8) {
        const spike = lerpColor(nearestHue(colors, 300), pale, 0.12);
        line(ctx, spike, Math.max(0.8, r * 0.13), () => {
          for (let k = 0; k <= 12; k++) {
            const angle = Math.PI + (k / 12) * Math.PI;
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.cos(angle) * r * 1.5, y + Math.sin(angle) * r * 1.5);
          }
        });
        disc(ctx, lerpColor(spike, ink, 0.35), x, y, r * 0.85, r * 0.7);
      }
    }

    // ── The near plants are dark and frame the picture ──
    row(2, unit * 0.92, 1.55, tones[2], (x, roll) => {
      const middle = x + current * height * 0.1;
      return Math.abs(middle - open.x) > open.half && roll < 0.75;
    });

    // ── Surface with floating blades and otters ──
    const wave = unit * 0.1;
    const surface = (y: number, lift: number, begin: boolean) => {
      if (begin) ctx.moveTo(-wave, y);
      for (let i = 0; (i - 1) * wave < width; i++) ctx.quadraticCurveTo((i - 0.5) * wave, y + lift * (i % 2 ? 1 : -1), i * wave, y);
    };
    ctx.fillStyle = lerpColor(lerpColor(pale, warm, 0.2), water, 0.08);
    ctx.beginPath();
    surface(line0, unit * 0.007, true);
    ctx.lineTo(width + wave * 2, -2);
    ctx.lineTo(-wave, -2);
    ctx.fill();
    line(ctx, lerpColor(pale, '#ffffff', 0.4), Math.max(1.4, unit * 0.007), () => surface(line0, unit * 0.007, true));
    const tuft = unit * 0.21;
    for (let i = -1; i * tuft < width + tuft; i++) {
      const own = rolls(place(6, i), 5);
      if (own[0] > 0.62) continue;
      const x = (i + own[1]) * tuft;
      for (let k = 0; k < 3; k++) {
        const angle = current > 0 ? mix(-0.2, 0.12, own[2 + k]) : Math.PI + mix(-0.12, 0.2, own[2 + k]);
        drawBlade(ctx, tones[1], x + k * unit * 0.018, line0 + unit * 0.004 * k, unit * mix(0.13, 0.2, own[4 - k]), unit * 0.036 * kelpWidth, angle, current * 0.1, k * 2 + own[1] * 6);
        disc(ctx, tones[1].float, x + k * unit * 0.018, line0 + unit * 0.004 * k, unit * 0.013, unit * 0.009, angle);
      }
    }
    const otterPitch = unit * 1.45;
    const otterReach = Math.ceil(width / 2 / otterPitch) + 1;
    const fur: Fur = { coat: lerpColor(brown, pale, 0.08), dark: lerpColor(brown, ink, 0.4), light: lerpColor(brown, pale, 0.52), ink, pale: lerpColor(pale, brown, 0.08) };
    for (let i = -otterReach; i <= otterReach; i++) {
      const own = rolls(place(7, i), 5);
      if (own[0] > 0.45 + sealife * 0.5 && i !== 0) continue;
      const s = Math.min(unit * mix(0.36, 0.42, own[1]), line0 * 3.2);
      const x = width / 2 + (i + (scene[6] - 0.5) * 0.7 + (own[2] - 0.5) * 0.2) * otterPitch;
      // The part below the surface takes the colour of the water.
      for (const [sunk, y, high] of [[false, -2, line0 + 2], [true, line0, s]] as const) {
        const wet = (color: string) => (sunk ? lerpColor(color, seaAt(0.2), 0.45) : color);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - s, y, s * 2, high);
        ctx.clip();
        ctx.translate(x, line0 - s * 0.015);
        ctx.scale(own[3] < 0.5 ? s : -s, s);
        drawOtter(ctx, { coat: wet(fur.coat), dark: wet(fur.dark), light: wet(fur.light), ink: wet(fur.ink), pale: wet(fur.pale) }, wet(lerpColor(olive, ink, 0.18)), wet(lerpColor(olive, sunny, 0.45)), own[4] < 0.4);
        ctx.restore();
      }
      line(ctx, lerpColor(pale, '#ffffff', 0.4), Math.max(1.4, unit * 0.007), () => {
        ctx.moveTo(x - s * 0.74, line0);
        ctx.quadraticCurveTo(x - s * 0.4, line0 + s * 0.022, x, line0 + s * 0.006);
        ctx.quadraticCurveTo(x + s * 0.4, line0 - s * 0.01, x + s * 0.72, line0 + s * 0.008);
      });
    }
    ctx.restore();
  },
};
