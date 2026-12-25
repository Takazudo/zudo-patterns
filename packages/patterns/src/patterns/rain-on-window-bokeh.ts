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
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dropSize', label: 'Drop Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trails', label: 'Running Trails', min: 0.35, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'cityGlow', label: 'City Glow', min: 0.6, max: 1.3, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

interface Light {
  x: number;
  y: number;
  r: number;
  color: string;
  alpha: number;
}

interface Tones {
  night: string;
  deep: string;
  pale: string;
  haze: string;
}

/** An out-of-focus lamp: an even disc that is a little brighter at its edge. */
function drawBokeh(ctx: Ctx, { x, y, r, color, alpha }: Light) {
  const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
  glow.addColorStop(0, withAlpha(color, alpha * 0.66));
  glow.addColorStop(0.78, withAlpha(color, alpha * 0.78));
  glow.addColorStop(0.92, withAlpha(color, alpha));
  glow.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** Outline of a drop around the origin: heavier at the foot, `long` times as tall as wide. */
function dropOutline(own: readonly number[], r: number, long: number, taper: number): Point[] {
  const count = 12;
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * TAU;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const wobble = 1 + (own[i % own.length] - 0.5) * 0.17;
    const waist = 1 - taper * Math.max(0, -s) ** 1.3 + 0.05 * Math.max(0, s);
    return { x: c * r * wobble * waist, y: s * r * long * (s < 0 ? 1 + taper * 0.4 : 1) * (1 + (own[(i + 5) % own.length] - 0.5) * 0.08) };
  });
}

/** A big drop is a lens: it holds the whole street upside down. */
function drawLens(
  ctx: Ctx,
  drop: { x: number; y: number; r: number; long: number; taper: number; own: readonly number[] },
  lights: readonly Light[],
  tones: Tones,
  local: string,
  reach: number,
) {
  const { x, y, r, long, taper, own } = drop;
  const { night, deep, pale, haze } = tones;
  const outline = dropOutline(own, r, long, taper);
  const trace = () => {
    ctx.beginPath();
    traceClosedPath(ctx, outline);
  };
  const tall = r * long;
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = withAlpha(deep, 0.5);
  ctx.lineWidth = r * 0.12;
  trace();
  ctx.stroke();
  trace();
  ctx.clip();

  const body = ctx.createLinearGradient(0, -tall, 0, tall);
  body.addColorStop(0, deep);
  body.addColorStop(0.45, lerpColor(night, local, 0.22));
  body.addColorStop(0.8, lerpColor(haze, local, 0.5));
  body.addColorStop(1, lerpColor(haze, local, 0.75));
  ctx.fillStyle = body;
  ctx.fillRect(-r * 1.4, -tall * 1.4, r * 2.8, tall * 2.8);

  // Roofs hang down from the top of the drop.
  if (r > 9) {
    const houses = 7;
    const w = (r * 2.2) / houses;
    for (let i = 0; i < houses; i++) {
      const h = tall * mix(0.62, 1.25, own[(i * 3 + 2) % own.length]);
      const left = -r * 1.1 + i * w;
      ctx.fillStyle = lerpColor(deep, night, own[(i * 5 + 1) % own.length] * 0.9);
      ctx.fillRect(left, -tall * 1.1, w * 1.02, h);
      if (r < 20) continue;
      ctx.fillStyle = pick([local, pale, local], own[(i + 7) % own.length]);
      const cell = w / 3;
      for (let row = 1; row < 9; row++) {
        for (let col = 0; col < 2; col++) {
          if ((own[(i + row * 2 + col) % own.length] * 7.7) % 1 > 0.42 || row * cell * 1.5 > h - cell) continue;
          ctx.fillRect(left + cell * (0.55 + col * 1.1), -tall * 1.1 + row * cell * 1.5, cell * 0.75, cell * 0.8);
        }
      }
    }
  }
  const shrink = (r * 0.95) / reach;
  for (const light of lights) {
    const px = (x - light.x) * shrink;
    const py = (y - light.y) * shrink * long + tall * 0.18;
    const pr = Math.max(light.r * shrink * 1.15, r * 0.045);
    if (px * px + (py * py) / (long * long) > r * r) continue;
    ctx.fillStyle = withAlpha(lerpColor(light.color, pale, 0.18), Math.min(1, light.alpha * 1.5));
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, TAU);
    ctx.fill();
  }

  // Dark rim, heavier at the top, and the light that gathers at the foot.
  ctx.save();
  ctx.scale(1, long);
  const rim = ctx.createRadialGradient(0, r * 0.16, r * 0.45, 0, r * 0.05, r * 1.14);
  rim.addColorStop(0, withAlpha(deep, 0));
  rim.addColorStop(0.55, withAlpha(deep, 0.16));
  rim.addColorStop(1, withAlpha(deep, 0.95));
  ctx.fillStyle = rim;
  ctx.fillRect(-r * 1.4, -r * 1.5, r * 2.8, r * 3);
  ctx.restore();
  ctx.lineCap = 'round';
  ctx.strokeStyle = withAlpha(lerpColor(local, pale, 0.55), 0.85);
  ctx.lineWidth = r * 0.085;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.83, tall * 0.84, 0, Math.PI * 0.2, Math.PI * 0.68);
  ctx.stroke();
  ctx.fillStyle = pale;
  ctx.beginPath();
  ctx.ellipse(-r * 0.36, -tall * 0.47, r * 0.15, r * 0.24, 0.6, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-r * 0.12, -tall * 0.64, r * 0.06, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// scheme-mode: semantic — the darkest colour makes the night, the other foregrounds make the lights
export const rainOnWindowBokeh: PatternGenerator = {
  name: 'rain-on-window-bokeh',
  displayName: 'Rain on Window Bokeh',
  description:
    'A rainy night seen through a window pane: glassy water drops with the city upside down inside, running trails that leave small beads, and big blurred street lights behind the glass. Raindrops, bokeh, cosy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dropSize = getParam(options, paramDefs, 'dropSize');
    const trails = getParam(options, paramDefs, 'trails');
    const cityGlow = getParam(options, paramDefs, 'cityGlow');
    // Softened, so that the finest setting still shows drops and not specks.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.6;
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / granularity;
    const place = forkPlaces(rand);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, darkest] = [byLight[0], byLight[byLight.length - 1]];
    const ink = contrastRatio(darkest, '#000000') > 2.4 ? lerpColor(darkest, '#000000', 0.5) : darkest;
    const colors = withoutColor(withoutColor(byLight, darkest), pale);
    const shining = colors.map((color) => (contrastRatio(color, ink) < 3 ? lerpColor(color, pale, 0.22) : color));
    const warm = nearestHue(shining, 38);
    const cool = nearestHue(shining, 220);
    const night = lerpColor(ink, cool, 0.2);
    const tones: Tones = {
      night,
      deep: lerpColor(ink, '#000000', 0.35),
      pale: lerpColor(pale, warm, 0.06),
      haze: lerpColor(night, cool, 0.3),
    };
    const lampColors = [warm, ...shining, warm, lerpColor(warm, pale, 0.45)];

    // ── The city out of focus ──
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, tones.night);
    sky.addColorStop(0.55, lerpColor(tones.night, lerpColor(cool, warm, 0.3), 0.26 * cityGlow));
    sky.addColorStop(0.78, lerpColor(tones.night, warm, 0.3 * cityGlow));
    sky.addColorStop(1, lerpColor(tones.night, cool, 0.12));
    ctx.fillStyle = sky;
    ctx.fillRect(-1, -1, width + 2, height + 2);

    const street = height * 0.8;
    const lights: Light[] = [];
    const block = unit * 0.3;
    const reachX = Math.ceil(width / 2 / block) + 1;
    for (let i = -reachX; i <= reachX; i++) {
      const own = rolls(place(1, i), 4);
      const random = place(2, i);
      const x = width / 2 + (i + (own[0] - 0.5) * 0.4) * block;
      const w = block * mix(0.75, 1.15, own[1]);
      const top = street - Math.max(unit * 0.25, (street * mix(0.42, 1.02, own[2])) / Math.max(1, granularity) ** 0.3);
      const wall = lerpColor(tones.night, tones.deep, 0.75);
      const fade = ctx.createLinearGradient(0, top, 0, street + unit * 0.1);
      fade.addColorStop(0, withAlpha(wall, 0.24));
      fade.addColorStop(0.6, withAlpha(wall, 0.24));
      fade.addColorStop(1, withAlpha(wall, 0));
      for (let k = 0; k < 6; k++) {
        const soft = unit * 0.05 * (1 - k / 3);
        ctx.fillStyle = fade;
        ctx.fillRect(x - w / 2 - soft, top - soft, w + soft * 2, street - top + unit * 0.12);
      }
      const step = unit * 0.062;
      const tint = lerpColor(pick([warm, warm, cool], own[3]), tones.pale, 0.15);
      for (let row = 0; row < 40 && top + (row + 1) * step < street; row++) {
        for (let col = 0; col < 3; col++) {
          const [there, bright] = [random(), random()];
          if (there > 0.36) continue;
          const spot = { x: x + (col - 1) * w * 0.29, y: top + (row + 0.8) * step, r: unit * 0.02, color: tint, alpha: mix(0.2, 0.55, bright) * cityGlow };
          if (spot.r > 1.2) drawBokeh(ctx, spot);
        }
      }
    }
    const tiers = [
      { radius: 0.145, jitter: 0.3, fill: 0.5 },
      { radius: 0.075, jitter: 0.3, fill: 0.3 },
      { radius: 0.034, jitter: 0.3, fill: 0.2 },
    ];
    // Each size is tossed on its own, so that the discs overlap as lamps at different distances do.
    for (const [tier, spec] of tiers.entries()) {
      for (const { x, y, r, rand: random } of tossLayout(rand, { width, height, granularity, gap: 0.02, tiers: [spec] })) {
        const [chance, tone, shine] = rolls(random, 3);
        // Lamps crowd towards the street and thin out in the sky.
        const crowd = mix(0.25, 1, Math.min(1, Math.max(0, (y / height - 0.1) / 0.5)));
        if (chance > crowd) continue;
        lights.push({ x, y, r: r * (0.75 + 0.25 * cityGlow), color: pick(lampColors, tone), alpha: Math.min(0.97, mix(0.74, 1, shine) * [0.78, 1, 1][tier] * (0.3 + 0.75 * cityGlow)) });
      }
    }
    ctx.globalCompositeOperation = 'screen';
    for (const light of lights) drawBokeh(ctx, light);
    ctx.globalCompositeOperation = 'source-over';

    const column = unit * 0.2;
    const byColumn = new Map<number, Light[]>();
    for (const light of lights) {
      const reach = light.r * 1.35;
      for (let i = Math.floor((light.x - reach) / column); i <= Math.floor((light.x + reach) / column); i++) {
        const known = byColumn.get(i);
        if (known) known.push(light);
        else byColumn.set(i, [light]);
      }
    }
    /** Colour of the light that falls on a small place on the glass. */
    const glowAt = (x: number, y: number) => {
      let color = tones.haze;
      for (const light of byColumn.get(Math.floor(x / column)) ?? []) {
        const d = Math.hypot(light.x - x, light.y - y) / light.r;
        if (d < 1.35) color = lerpColor(color, light.color, (d < 1 ? 0.75 : 0.35) * Math.min(1, light.alpha * 1.3));
      }
      return color;
    };

    // ── Runners and the paths they wiped ──
    const lane = unit * 0.27;
    const lanes = Math.ceil(width / 2 / lane) + 1;
    const rows = Math.ceil(height / 2 / (unit * 1.1)) + 1;
    interface Runner {
      x: (y: number) => number;
      from: number;
      to: number;
      r: number;
      own: number[];
    }
    const runners: Runner[] = [];
    for (let row = -rows; row <= rows; row++) {
      for (let i = -lanes; i <= lanes; i++) {
        const own = rolls(place(3, i, row), 14);
        if (own[0] > trails && !(i === 0 && row === 0)) continue;
        const r = unit * mix(0.03, 0.052, own[1]) * dropSize;
        const x0 = width / 2 + (i + (own[2] - 0.5) * 0.5) * lane;
        const to = height / 2 + (row + mix(-0.42, 0.42, own[3])) * unit * 1.1;
        const from = to - unit * mix(0.45, 1.05, own[4]);
        if (from > height + r * 3 || to < -r * 3) continue;
        const [p1, p2, a1, a2] = [own[5] * TAU, own[6] * TAU, own[7] * unit * 0.022, (0.3 + own[8]) * unit * 0.007];
        runners.push({ from, to, r, own, x: (y) => x0 + Math.sin((y / unit) * 5 + p1) * a1 + Math.sin((y / unit) * 19 + p2) * a2 });
      }
    }
    const pathWidth = ({ r }: Runner, t: number) => r * mix(0.62, 0.92, t);
    const steps = 26;
    const traceTrail = (runner: Runner) => {
      const { from, to } = runner;
      for (let i = 0; i <= steps; i++) {
        const y = mix(from, to, i / steps);
        const x = runner.x(y) - pathWidth(runner, i / steps) * Math.min(1, i / 2);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = steps; i >= 0; i--) {
        const y = mix(from, to, i / steps);
        ctx.lineTo(runner.x(y) + pathWidth(runner, i / steps) * Math.min(1, i / 2), y);
      }
      ctx.closePath();
    };
    const onTrail = (x: number, y: number, r: number) =>
      runners.some((runner) => {
        if (y < runner.from - r || y > runner.to + runner.r * 1.6 + r) return false;
        const at = Math.min(y, runner.to);
        const half = y > runner.to - runner.r * 1.6 ? runner.r : pathWidth(runner, (at - runner.from) / (runner.to - runner.from));
        return Math.abs(x - runner.x(at)) < half + r * 0.9;
      });

    // ── Drops that sit still ──
    const drops = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.006,
      tiers: [
        { radius: 0.095 * dropSize, jitter: 0.3, fill: 0.4 },
        { radius: 0.036 * dropSize, jitter: 0.4, fill: 0.24 },
        { radius: 0.0145 * dropSize, jitter: 0.4, fill: 0.36 },
        { radius: 0.0062, jitter: 0.45, fill: 0.5 },
      ],
    });
    const beads: { x: number; y: number; r: number; color: string }[] = [];
    const lenses: Parameters<typeof drawLens>[1][] = [];
    const heroes = drops.filter(({ tier, x, y, r }) => tier === 0 && !onTrail(x, y, r));
    for (const { x, y, r, tier, rand: random } of drops) {
      const own = rolls(random, 14);
      if (tier === 0 ? !heroes.some((hero) => hero.x === x && hero.y === y) : onTrail(x, y, r)) continue;
      if (tier === 3 && r < 1.1) continue;
      if (r < 5.5 || tier >= 2) beads.push({ x, y, r, color: glowAt(x, y) });
      else lenses.push({ x, y, r: r * 0.9, long: mix(1, 1.35, own[12]), taper: mix(0.02, 0.24, own[13]), own });
    }

    // Damp film on the glass; the runners have wiped it away.
    ctx.fillStyle = withAlpha(lerpColor(cool, pale, 0.3), 0.08);
    ctx.beginPath();
    ctx.moveTo(-1, -1);
    ctx.lineTo(-1, height + 1);
    ctx.lineTo(width + 1, height + 1);
    ctx.lineTo(width + 1, -1);
    ctx.closePath();
    for (const runner of runners) traceTrail(runner);
    ctx.fill('evenodd');
    ctx.lineJoin = 'round';
    for (const runner of runners) {
      const [left, right] = [runner.x(runner.to) - runner.r, runner.x(runner.to) + runner.r];
      const wet = ctx.createLinearGradient(left, 0, right, 0);
      const color = lerpColor(glowAt(runner.x(runner.to), runner.to - runner.r * 4), pale, 0.5);
      wet.addColorStop(0, withAlpha(color, 0.02));
      wet.addColorStop(1, withAlpha(color, 0.3));
      ctx.fillStyle = wet;
      ctx.beginPath();
      traceTrail(runner);
      ctx.fill();
    }
    for (const [side, color, alpha] of [[-1, tones.deep, 0.6], [1, tones.pale, 0.5]] as const) {
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.lineWidth = Math.max(0.8, unit * 0.0042);
      ctx.beginPath();
      for (const runner of runners) {
        for (let i = 1; i <= steps; i++) {
          const y = mix(runner.from, runner.to, i / steps);
          const x = runner.x(y) + side * pathWidth(runner, i / steps);
          if (i === 1) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Beads a runner leaves behind: the older, the smaller.
    for (const [index, runner] of runners.entries()) {
      const random = place(4, index);
      let y = runner.to - runner.r * 2.6;
      for (let i = 0; i < 34 && y > runner.from; i++) {
        const t = (y - runner.from) / (runner.to - runner.from);
        const r = runner.r * mix(0.12, 0.36, t) * mix(0.7, 1.3, random());
        const x = runner.x(y) + (random() - 0.5) * pathWidth(runner, t) * 0.8;
        if (r > 0.75) beads.push({ x, y, r, color: glowAt(x, y) });
        y -= r * mix(2.1, 3.6, random()) + runner.r * 0.12;
      }
    }

    // ── Painting the water ──
    const each = (color: string, trace: (bead: (typeof beads)[number]) => void) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const bead of beads) trace(bead);
      ctx.fill();
    };
    each(withAlpha(tones.deep, 0.75), ({ x, y, r }) => {
      ctx.moveTo(x + r * 1.12, y);
      ctx.arc(x, y, r * 1.12, 0, TAU);
    });
    for (const { x, y, r, color } of beads) {
      ctx.fillStyle = lerpColor(color, tones.pale, 0.12);
      ctx.beginPath();
      ctx.arc(x, y + r * 0.2, r * 0.8, 0, TAU);
      ctx.fill();
    }
    each(tones.pale, ({ x, y, r }) => {
      if (r < 1.2) return;
      ctx.moveTo(x - r * 0.04, y - r * 0.34);
      ctx.arc(x - r * 0.28, y - r * 0.34, r * 0.24, 0, TAU);
    });

    const view = unit * 0.62;
    for (const lens of lenses) drawLens(ctx, lens, lights, tones, glowAt(lens.x, lens.y + lens.r), view);
    for (const runner of runners) {
      const { to, r, own } = runner;
      const x = runner.x(to);
      drawLens(ctx, { x, y: to, r: r * 1.1, long: mix(1.35, 1.75, own[9]), taper: mix(0.3, 0.42, own[10]), own }, lights, tones, glowAt(x, to + r), view);
    }
    ctx.restore();
  },
};
