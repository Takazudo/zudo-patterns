import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 10, max: 34, step: 1, defaultValue: 23 },
  { type: 'slider', key: 'lean', label: 'Lean', min: 0, max: 30, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'waveBands', label: 'Wave Bands', min: 3, max: 14, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

interface Look {
  hull: string;
  stripe: string;
  sail: string;
  mark: string;
  jib: string;
  gap: string;
  mast: string;
}

function fillCut(ctx: CanvasRenderingContext2D, color: string, gap: string, width: number) {
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

/** A sailing boat heading right. The water line is y = 0 and the mast is 2 units high. */
function drawBoat(ctx: CanvasRenderingContext2D, look: Look, rand: Rand) {
  const [rig, badge, puff, trim, crew] = Array.from({ length: 5 }, rand);
  const belly = 0.2 + puff * 0.16;
  const top = -2.05;
  const boom = -0.42;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Mainsail: straight along the mast, full along the back edge.
  const mainsail = () => {
    ctx.beginPath();
    ctx.moveTo(-0.02, top + 0.1);
    ctx.quadraticCurveTo(-0.62 - belly, -1.25, -1.0, boom);
    ctx.quadraticCurveTo(-0.5, boom + 0.12, -0.02, boom);
    ctx.closePath();
  };
  mainsail();
  fillCut(ctx, look.sail, look.gap, 0.11);
  ctx.save();
  mainsail();
  ctx.clip();
  ctx.fillStyle = look.mark;
  ctx.strokeStyle = look.mark;
  if (badge < 0.34) {
    // Broad horizontal cloths
    for (const y of [-1.62, -1.12, -0.66]) ctx.fillRect(-1.3, y, 1.4, 0.22);
  } else if (badge < 0.6) {
    ctx.beginPath();
    ctx.arc(-0.36, -0.95, 0.21, 0, TAU);
    ctx.fill();
  } else if (badge < 0.8) {
    // Coloured foot of the sail
    ctx.beginPath();
    ctx.moveTo(-1.4, -0.95);
    ctx.quadraticCurveTo(-0.6, -0.65, 0.1, -1.0);
    ctx.lineTo(0.1, 0);
    ctx.lineTo(-1.4, 0);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    for (const y of [-1.55, -1.15, -0.78]) {
      ctx.moveTo(-1.2, y + 0.16);
      ctx.lineTo(0, y);
    }
    ctx.stroke();
  }
  ctx.restore();

  // Headsail, or a round spinnaker that pulls ahead of the bow.
  ctx.beginPath();
  if (rig < 0.68) {
    ctx.moveTo(0.1, top + 0.32);
    ctx.quadraticCurveTo(0.62, -1.0, 1.02, -0.32);
    ctx.quadraticCurveTo(0.5, -0.24 - belly * 0.3, 0.1, -0.46);
    ctx.quadraticCurveTo(0.26 + belly * 0.4, -1.1, 0.1, top + 0.32);
  } else {
    ctx.moveTo(0.12, top + 0.22);
    ctx.bezierCurveTo(1.05, -1.95, 1.62, -1.15, 1.28, -0.38);
    ctx.quadraticCurveTo(0.76, -0.72, 0.28, -0.46);
    ctx.quadraticCurveTo(0.52, -1.25, 0.12, top + 0.22);
  }
  ctx.closePath();
  fillCut(ctx, look.jib, look.gap, 0.11);
  if (rig >= 0.68) {
    ctx.strokeStyle = contrastingColor(look.jib, [look.mark, look.sail, look.gap], 1.4);
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.moveTo(0.12, top + 0.22);
    ctx.quadraticCurveTo(0.98, -1.5, 0.8, -0.6);
    ctx.stroke();
  }

  // Mast, boom and pennant
  ctx.strokeStyle = look.mast;
  ctx.lineWidth = 0.07;
  ctx.beginPath();
  ctx.moveTo(0.04, -0.1);
  ctx.lineTo(0.04, top);
  ctx.moveTo(0.04, boom + 0.06);
  ctx.lineTo(-1.02, boom + 0.06);
  ctx.stroke();
  ctx.fillStyle = look.mark === look.gap ? look.mast : look.mark;
  ctx.beginPath();
  ctx.moveTo(0.04, top - 0.02);
  ctx.quadraticCurveTo(-0.16, top - 0.1, -0.42, top + 0.06);
  ctx.quadraticCurveTo(-0.16, top + 0.08, 0.04, top + 0.17);
  ctx.closePath();
  ctx.fill();

  if (crew < 0.65) {
    ctx.fillStyle = look.mast;
    for (const x of crew < 0.3 ? [-0.62] : [-0.7, -0.4]) {
      ctx.beginPath();
      ctx.arc(x, -0.36, 0.075, 0, TAU);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, -0.13, 0.13, Math.PI, 0);
      ctx.fill();
    }
  }

  // Hull with a sharp bow and a cut-off stern
  const hull = () => {
    ctx.beginPath();
    ctx.moveTo(-1.08, -0.16);
    ctx.quadraticCurveTo(0.2, -0.06, 1.34, -0.24);
    ctx.quadraticCurveTo(0.98, 0.24, 0.5, 0.34);
    ctx.lineTo(-0.72, 0.34);
    ctx.quadraticCurveTo(-1.0, 0.2, -1.08, -0.16);
    ctx.closePath();
  };
  hull();
  fillCut(ctx, look.hull, look.gap, 0.1);
  if (trim < 0.75) {
    ctx.save();
    hull();
    ctx.clip();
    ctx.strokeStyle = look.stripe;
    ctx.lineWidth = 0.07;
    ctx.beginPath();
    ctx.moveTo(-1.2, -0.02);
    ctx.quadraticCurveTo(0.2, 0.07, 1.4, -0.12);
    ctx.stroke();
    ctx.restore();
  }
}

function drawGull(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.22;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x - r, y - r * 0.15);
  ctx.quadraticCurveTo(x - r * 0.45, y - r * 0.65, x, y);
  ctx.quadraticCurveTo(x + r * 0.45, y - r * 0.65, x + r, y - r * 0.15);
  ctx.stroke();
}

function drawBuoy(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, stripe: string, gap: string) {
  // A round float with a flag on a pole, marking the course
  ctx.beginPath();
  ctx.arc(x, y - r * 0.1, r * 0.62, 0, TAU);
  fillCut(ctx, color, gap, r * 0.3);
  ctx.fillStyle = stripe;
  ctx.fillRect(x - r * 0.6, y - r * 0.38, r * 1.2, r * 0.24);
  ctx.fillStyle = color;
  ctx.fillRect(x - r * 0.07, y - r * 1.9, r * 0.14, r * 1.4);
  ctx.beginPath();
  ctx.moveTo(x, y - r * 1.95);
  ctx.lineTo(x + r * 0.85, y - r * 1.6);
  ctx.lineTo(x, y - r * 1.25);
  ctx.closePath();
  ctx.fill();
}

// scheme-mode: semantic — bg and one foreground mix into the water, the rest colour the boats
export const sailboatRegatta: PatternGenerator = {
  name: 'sailboat-regatta',
  displayName: 'Sailboat Regatta',
  description:
    'A regatta of little sailing boats leaning in the wind: full mainsails, jibs, spinnakers, pennants, buoys and gulls on layered bands of waves. A fresh nautical summer illustration.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize') / 100;
    const lean = (getParam(options, paramDefs, 'lean') * Math.PI) / 180;
    const waveBands = getParam(options, paramDefs, 'waveBands');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const ranked = [...fgColors].sort((a, b) => contrastRatio(b, bg) - contrastRatio(a, bg));
    const ink = ranked[0];
    // Water in the bluest colour of the palette, when there is a choice.
    const water = fgColors.length > 2 ? bluest(fgColors) : ink;
    const boats = fgColors.filter((color) => color !== water && contrastRatio(color, bg) >= 1.5);
    if (boats.length === 0) boats.push(ink);

    const unit = Math.min(width, height) / granularity;
    const band = unit / waveBands;
    const wind = setting() < 0.5 ? -1 : 1;
    const [phaseA, phaseB] = [setting() * TAU, setting() * TAU];
    const scale = boatSize * unit * 0.5;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: boatSize * 0.05,
      tiers: [
        { radius: boatSize * 0.86, jitter: 0.1, fill: 0.62 },
        { radius: boatSize * 0.52, jitter: 0.15, fill: 0.85 },
        { radius: 0.03, jitter: 0.3, fill: 0.27 },
      ],
    });
    // Each motif rides on the band nearest to where it was tossed.
    const onBand = new Map<number, typeof items>();
    const gulls: typeof items = [];
    const footOf = (item: (typeof items)[number]) => item.y + (item.tier === 2 ? 0 : item.r * 0.62);
    const bandOf = (item: (typeof items)[number]) => Math.round((footOf(item) - height / 2) / band);
    // Moving a boat onto its band can push it over a gull or a buoy, which then gives way.
    const boatCircles = items
      .filter((item) => item.tier !== 2)
      .map((item) => ({ x: item.x, y: height / 2 + bandOf(item) * band - item.r * 0.62, r: item.r }));
    const isClear = (x: number, y: number, r: number) =>
      boatCircles.every((boat) => Math.hypot(boat.x - x, boat.y - y) > boat.r + r);
    for (const item of items) {
      if (item.tier === 2 && !isClear(item.x, item.rotation < Math.PI ? item.y : height / 2 + bandOf(item) * band, item.r)) continue;
      if (item.tier === 2 && item.rotation < Math.PI) {
        gulls.push(item);
        continue;
      }
      const index = bandOf(item);
      const riders = onBand.get(index);
      if (riders) riders.push(item);
      else onBand.set(index, [item]);
    }

    const wave = unit * 0.33;
    const swell = Math.min(band * 0.16, unit * 0.018);
    const surface = (index: number, x: number) => {
      const shift = index % 2 === 0 ? phaseA : phaseB + index * 0.7;
      return height / 2 + index * band + Math.sin(((x - width / 2) / wave) * TAU + shift) * swell;
    };
    const half = Math.ceil(height / 2 / band) + Math.ceil((boatSize * 1.4 * unit) / band) + 1;
    const step = Math.max(2, wave / 16);
    for (let index = -half; index <= half; index++) {
      const tone = [0.16, 0.34, 0.24, 0.42][((index % 4) + 4) % 4];
      const color = lerpColor(bg, water, tone);
      for (const item of onBand.get(index) ?? []) {
        const y = surface(index, item.x);
        const [first, second, third, way, tilt] = Array.from({ length: 5 }, item.rand);
        const detail = createRandom(Math.floor(item.rand() * 4294967296));
        const hull = boats[Math.floor(first * boats.length)];
        const sails = [...boats.filter((c) => c !== hull), bg].filter((c) => contrastRatio(c, lerpColor(bg, water, 0.27)) >= 1.3);
        const sail = sails.length > 0 ? sails[Math.floor(second * sails.length)] : hull;
        if (item.tier === 2) {
          drawBuoy(ctx, item.x, y, item.r, hull, contrastingColor(hull, [bg, ink]), color);
          continue;
        }
        const size = scale * (item.tier === 0 ? 1 : 0.6) * (item.r / (unit * boatSize * (item.tier === 0 ? 0.86 : 0.52)));
        const others = boats.filter((c) => contrastRatio(c, sail) >= 1.4);
        const mark = others.length > 0 ? others[Math.floor(third * others.length)] : contrastingColor(sail, [hull, bg]);
        const heading = way < 0.8 ? wind : -wind;
        ctx.save();
        ctx.translate(item.x, y);
        ctx.scale(heading * size, size);
        // The wind blows one way, so every mast leans to the same side.
        ctx.rotate(-heading * wind * lean * (0.7 + tilt * 0.6));
        drawBoat(
          ctx,
          {
            hull,
            stripe: contrastingColor(hull, [mark, bg, ink]),
            sail,
            mark,
            jib: boats[Math.floor(((first + 0.37) % 1) * boats.length)],
            gap: lerpColor(bg, water, 0.2),
            mast: ink,
          },
          detail,
        );
        ctx.restore();
      }

      // This band's water covers the bottom of its own boats.
      if (surface(index, 0) > height + swell * 2) continue;
      ctx.beginPath();
      ctx.moveTo(-step, height + 2);
      for (let x = -step; x <= width + step; x += step) ctx.lineTo(x, surface(index, x));
      ctx.lineTo(width + step, height + 2);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.beginPath();
      for (let x = -step; x <= width + step; x += step) {
        const y = surface(index, x);
        if (x === -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = lerpColor(bg, water, 0.72);
      ctx.lineWidth = unit * 0.0045;
      ctx.stroke();
    }
    for (const gull of gulls) drawGull(ctx, gull.x, gull.y, gull.r, ink);
  },
};

function bluest(colors: readonly string[]): string {
  const blue = (hex: string) => {
    const value = Number.parseInt(hex.slice(1), 16);
    const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
    return (b - r) / Math.max(r, g, b, 1);
  };
  return colors.reduce((best, color) => (blue(color) > blue(best) ? color : best));
}
