import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bellSize', label: 'Bell Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'armLength', label: 'Arm Length', min: 0.4, max: 1.8, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'depthSpread', label: 'Depth Spread', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Jelly {
  /** How far the bell is squeezed: 0 relaxed and wide, 1 pumping and tall. */
  pulse: number;
  ribs: number;
  arms: number;
  armLength: number;
  drift: number;
  bell: string;
  rib: string;
  arm: string;
  thread: string;
  gap: string;
  detail: boolean;
  rand: Rand;
}

/** Centre line of a trailing arm: it leaves the bell at `x` and waves more the further it hangs. */
function armLine(x: number, top: number, length: number, phase: number, drift: number, wave: number) {
  return (t: number): [number, number] => [
    x * (1 - t * 0.35) + Math.sin(phase + t * 5.2) * wave * t + drift * t * t,
    top + t * length,
  ];
}

/** Units: the bell is about 2 wide, its rim sits at y = 0 and the arms hang down. */
function drawJelly(ctx: Ctx, jelly: Jelly): void {
  const { pulse, ribs, detail, drift } = jelly;
  const random = forkRand(jelly.rand);
  const half = 1 - pulse * 0.2;
  const crown = -1.05 - pulse * 0.32;
  const phase = random() * TAU;

  // Hair-thin tentacles from the rim.
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = jelly.thread;
  ctx.lineWidth = detail ? 0.045 : 0.075;
  const threads = detail ? 8 : 5;
  ctx.beginPath();
  for (let i = 0; i < threads; i++) {
    const x = ((i + 0.5) / threads) * 2 - 1;
    const line = armLine(x * half * 0.92, 0, jelly.armLength * (1.75 + random() * 0.75), phase + i * 0.55, drift * 1.25, 0.2);
    ctx.moveTo(...line(0));
    for (let s = 1; s <= 18; s++) ctx.lineTo(...line(s / 18));
  }
  ctx.stroke();

  // Frilled mouth arms: ribbons with a ruffled edge that taper to a point.
  for (let i = 0; i < jelly.arms; i++) {
    const x = jelly.arms === 1 ? 0 : ((i / (jelly.arms - 1)) * 2 - 1) * 0.42 * half;
    const length = jelly.armLength * (1.45 + random() * 0.6);
    const line = armLine(x, -0.15, length, phase + 1 + i * 0.9, drift, 0.17);
    const ruffle = random() * TAU;
    const steps = 60;
    const width = (t: number) => 0.15 * (1 - t) ** 0.7 * (0.55 + Math.min(1, t * 5) * 0.45);
    ctx.beginPath();
    for (let s = 0; s <= steps; s++) {
      const [px, py] = line(s / steps);
      ctx.lineTo(px - width(s / steps) * (1 + 0.42 * Math.sin(ruffle + s * 0.72)), py);
    }
    for (let s = steps; s >= 0; s--) {
      const [px, py] = line(s / steps);
      ctx.lineTo(px + width(s / steps) * (1 + 0.42 * Math.sin(ruffle + 2 + s * 0.72)), py);
    }
    ctx.closePath();
    if (detail) {
      ctx.strokeStyle = jelly.gap;
      ctx.lineWidth = 0.09;
      ctx.stroke();
    }
    ctx.fillStyle = jelly.arm;
    ctx.fill();
    if (detail) {
      ctx.strokeStyle = jelly.gap;
      ctx.lineWidth = 0.035;
      ctx.beginPath();
      ctx.moveTo(...line(0.1));
      for (let s = 3; s <= 16; s++) ctx.lineTo(...line(s / 20));
      ctx.stroke();
    }
  }

  // Bell with a scalloped skirt.
  const bell = () => {
    ctx.beginPath();
    ctx.moveTo(-half, -0.05);
    ctx.bezierCurveTo(-half * 1.08, crown * 0.62, -half * 0.62, crown, 0, crown);
    ctx.bezierCurveTo(half * 0.62, crown, half * 1.08, crown * 0.62, half, -0.05);
    for (let i = ribs; i > 0; i--) {
      const from = Math.sin(((i / ribs) * 2 - 1) * (Math.PI / 2)) * half;
      const to = Math.sin((((i - 1) / ribs) * 2 - 1) * (Math.PI / 2)) * half;
      const sag = 0.1 * Math.cos((((i - 0.5) / ribs) * 2 - 1) * (Math.PI / 2));
      ctx.quadraticCurveTo((from + to) / 2, 0.1 + sag * 1.9, to, -0.05 + sag * (i === 1 ? 0 : 0.9));
    }
    ctx.closePath();
  };
  bell();
  if (detail) {
    ctx.strokeStyle = jelly.gap;
    ctx.lineWidth = 0.12;
    ctx.stroke();
  }
  ctx.fillStyle = jelly.bell;
  ctx.fill();

  ctx.save();
  ctx.clip();
  // Lantern panels: every second panel between two ribs glows in the other colour.
  const ribX = (i: number, spread: number) => Math.sin(((i / ribs) * 2 - 1) * (Math.PI / 2)) * spread;
  const top = crown * 0.86;
  const rib = (i: number) => {
    ctx.moveTo(ribX(i, half * 0.2), top);
    ctx.bezierCurveTo(ribX(i, half * 0.82), crown * 0.8, ribX(i, half * 1.08), crown * 0.5, ribX(i, half), 0.2);
  };
  if (detail) {
    ctx.fillStyle = jelly.rib;
    for (let i = 1; i < ribs; i += 2) {
      ctx.beginPath();
      ctx.moveTo(ribX(i, half * 0.2), top);
      ctx.bezierCurveTo(ribX(i, half * 0.82), crown * 0.8, ribX(i, half * 1.08), crown * 0.5, ribX(i, half), 0.3);
      ctx.lineTo(ribX(i + 1, half), 0.3);
      ctx.bezierCurveTo(ribX(i + 1, half * 1.08), crown * 0.5, ribX(i + 1, half * 0.82), crown * 0.8, ribX(i + 1, half * 0.2), top);
      ctx.fill();
    }
  }
  ctx.strokeStyle = detail ? jelly.gap : jelly.rib;
  ctx.lineWidth = detail ? 0.04 : 0.07;
  ctx.beginPath();
  for (let i = 1; i < ribs; i++) rib(i);
  ctx.stroke();
  // Hoop above the skirt.
  if (detail) {
    ctx.lineWidth = 0.055;
    ctx.beginPath();
    ctx.moveTo(-half * 1.05, -0.26);
    ctx.quadraticCurveTo(0, 0.02, half * 1.05, -0.26);
    ctx.stroke();
  }
  // Panels in the background colour need a rim, or the skirt falls apart.
  if (detail && jelly.rib === jelly.gap) {
    bell();
    ctx.strokeStyle = jelly.bell;
    ctx.lineWidth = 0.09;
    ctx.stroke();
  }
  ctx.restore();

  // Four-leaf crown that shines through the top of the bell.
  if (detail) {
    ctx.fillStyle = jelly.bell;
    ctx.beginPath();
    ctx.ellipse(0, crown * 0.8, half * 0.42, -crown * 0.15, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = jelly.gap;
    for (const [x, y, w] of [[-0.21, 0, 0.12], [0.21, 0, 0.12], [0, -0.055, 0.1], [0, 0.065, 0.1]]) {
      ctx.beginPath();
      ctx.ellipse(x * half, crown * (0.8 - y), w * half, 0.042, 0, 0, TAU);
      ctx.fill();
    }
  }
}

// scheme-mode: semantic — bg + all fgColors from palette
export const jellyfishLanterns: PatternGenerator = {
  name: 'jellyfish-lanterns',
  displayName: 'Jellyfish Lanterns',
  description:
    'Large and small jellyfish drift like glowing paper lanterns, with ribbed bells, scalloped skirts, frilly arms and long trailing tentacles. Deep sea, aquarium.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const bellSize = getParam(options, paramDefs, 'bellSize');
    const armLength = getParam(options, paramDefs, 'armLength');
    const depthSpread = getParam(options, paramDefs, 'depthSpread');
    const granularity = getParam(options, paramDefs, 'granularity');

    const scene = forkRand(rand);
    const current = (scene() - 0.5) * 0.9;

    const draw = (jelly: Jelly, x: number, y: number, size: number, tilt: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(tilt);
      ctx.scale(size, size);
      drawJelly(ctx, jelly);
      ctx.restore();
    };
    const pickColors = (random: Rand) => {
      const bell = fgColors[Math.floor(random() * fgColors.length)];
      const others = fgColors.filter((color) => color !== bell);
      const start = Math.floor(random() * Math.max(1, others.length));
      return { bell, others: [...others.slice(start), ...others.slice(0, start)] };
    };

    // Far away: pale shapes without detail.
    const farLayer = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.03,
      tiers: [{ radius: 0.15, jitter: 0.35, fill: 0.8 }],
    });
    for (const item of farLayer) {
      const random = item.rand;
      const { bell } = pickColors(random);
      const tint = lerpColor(bg, bell, 0.5 - depthSpread * 0.45);
      const size = item.r * 0.46 * bellSize * (1.15 - depthSpread * 0.5);
      draw(
        {
          pulse: random(),
          ribs: 6,
          arms: 2,
          armLength,
          drift: current * 0.6,
          bell: tint,
          rib: bg,
          arm: tint,
          thread: tint,
          gap: bg,
          detail: false,
          rand: forkRand(random),
        },
        item.x,
        item.y - item.r * 0.4,
        size,
        current * 0.35 + (random() - 0.5) * 0.3,
      );
    }

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      tiers: [
        { radius: 0.27, jitter: 0.12 },
        { radius: 0.155, jitter: 0.18 },
        { radius: 0.078, jitter: 0.25 },
        { radius: 0.013, jitter: 0.5, fill: 0.09 },
      ],
    });
    // Small ones first, so that the arms of a small jelly never cross a large bell.
    const nearShrink = [0.86 + depthSpread * 0.4, 1.05 - depthSpread * 0.12, 1.3 - depthSpread * 0.75];
    for (const item of [...items].reverse()) {
      const random = item.rand;
      const { bell, others } = pickColors(random);
      if (item.tier === 3) {
        // Plankton and bubbles.
        ctx.beginPath();
        ctx.arc(item.x, item.y, item.r * 0.7, 0, TAU);
        if (random() < 0.5) {
          ctx.fillStyle = bell;
          ctx.fill();
        } else {
          ctx.strokeStyle = bell;
          ctx.lineWidth = item.r * 0.35;
          ctx.stroke();
        }
        continue;
      }
      const ribs = [7, 9, 9, 11][Math.floor(random() * 4)];
      draw(
        {
          pulse: random(),
          ribs: item.tier === 2 ? 7 : ribs,
          arms: item.tier === 2 ? 2 : 3 + Math.floor(random() * 2),
          armLength,
          drift: current + (random() - 0.5) * 0.5,
          bell,
          rib: contrastingColor(bell, [...others, bg], 1.35),
          arm: others[0] ?? bell,
          thread: bell,
          gap: bg,
          detail: true,
          rand: forkRand(random),
        },
        item.x,
        item.y - item.r * 0.22,
        item.r * 0.6 * bellSize * nearShrink[item.tier],
        current * 0.5 + (random() - 0.5) * 0.45,
      );
    }
  },
};
