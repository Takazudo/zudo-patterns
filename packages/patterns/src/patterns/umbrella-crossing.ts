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
  { type: 'slider', key: 'umbrellaSize', label: 'Umbrella Size', min: 8, max: 26, step: 1, defaultValue: 15 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'ribCount', label: 'Ribs', min: 6, max: 12, step: 1, defaultValue: 8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

interface Look {
  main: string;
  second: string;
  line: string;
  /** 0 plain, 1 two-tone panels, 2 border band, 3 dots, 4 clear plastic */
  style: number;
}

/** Trace the canopy: rib tips on the rim, cloth pulled in between them. */
function traceCanopy(ctx: CanvasRenderingContext2D, r: number, ribs: number, tipX: number, tipY: number, scale = 1) {
  ctx.beginPath();
  for (let i = 0; i <= ribs; i++) {
    const at = rim(r, ribs, i, tipX, tipY, scale);
    if (i === 0) {
      ctx.moveTo(at.x, at.y);
      continue;
    }
    const mid = rim(r * 0.84, ribs, i - 0.5, tipX, tipY, scale);
    ctx.quadraticCurveTo(mid.x, mid.y, at.x, at.y);
  }
  ctx.closePath();
}

/** A place on the canopy, `scale` of the way from the tip to the rim. */
function rim(r: number, ribs: number, i: number, tipX: number, tipY: number, scale = 1) {
  const angle = (i / ribs) * TAU;
  return {
    x: tipX + (Math.cos(angle) * r - tipX) * scale,
    y: tipY + (Math.sin(angle) * r - tipY) * scale,
  };
}

function shoe(ctx: CanvasRenderingContext2D, x: number, y: number, length: number, width: number) {
  ctx.beginPath();
  ctx.moveTo(x - length * 0.5, y - width * 0.36);
  ctx.quadraticCurveTo(x, y - width * 0.3, x + length * 0.2, y - width * 0.5);
  ctx.quadraticCurveTo(x + length * 0.62, y - width * 0.45, x + length * 0.58, y);
  ctx.quadraticCurveTo(x + length * 0.62, y + width * 0.45, x + length * 0.2, y + width * 0.5);
  ctx.quadraticCurveTo(x, y + width * 0.3, x - length * 0.5, y + width * 0.36);
  ctx.quadraticCurveTo(x - length * 0.68, y, x - length * 0.5, y - width * 0.36);
  ctx.closePath();
}

/** One walker under an umbrella, seen from above and heading to the right. */
function drawWalker(
  ctx: CanvasRenderingContext2D,
  r: number,
  ribs: number,
  look: Look,
  shadow: string,
  bg: string,
  shoes: string,
  turn: number,
  rand: Rand,
) {
  const [step, lean, bag] = [rand() < 0.5 ? 1 : -1, rand() * TAU, rand()];
  // Tilting the tip away from the middle makes it a dome rather than a disc.
  const tipX = Math.cos(lean) * r * 0.17;
  const tipY = Math.sin(lean) * r * 0.17;

  ctx.fillStyle = shoes;
  shoe(ctx, r * 0.98, step * r * 0.24, r * 0.4, r * 0.2);
  ctx.fill();
  shoe(ctx, -r * 0.88, -step * r * 0.24, r * 0.4, r * 0.2);
  ctx.fill();
  if (bag < 0.2) {
    ctx.beginPath();
    ctx.rect(-r * 0.25, -step * r * 1.12, r * 0.5, r * 0.4);
    ctx.fill();
  }

  const spokes = (scaleFrom: number, scaleTo: number) => {
    ctx.beginPath();
    for (let i = 0; i < ribs; i++) {
      const from = rim(r, ribs, i, tipX, tipY, scaleFrom);
      const to = rim(r, ribs, i, tipX, tipY, scaleTo);
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();
  };
  const panel = (i: number) => {
    const from = rim(r, ribs, i, tipX, tipY);
    const mid = rim(r * 0.84, ribs, i + 0.5, tipX, tipY);
    const to = rim(r, ribs, i + 1, tipX, tipY);
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(from.x, from.y);
    ctx.quadraticCurveTo(mid.x, mid.y, to.x, to.y);
    ctx.closePath();
  };

  ctx.save();
  ctx.rotate(turn);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  traceCanopy(ctx, r, ribs, tipX, tipY);
  ctx.strokeStyle = bg;
  ctx.lineWidth = r * 0.1;
  ctx.stroke();

  if (look.style === 4) {
    ctx.fillStyle = lerpColor(bg, look.main, 0.22);
    ctx.fill();
    // Someone is visible through the plastic.
    ctx.save();
    ctx.rotate(-turn);
    ctx.fillStyle = look.main;
    ctx.beginPath();
    // Shoulders as wide as the canopy allows, then a round hat with a brim.
    ctx.moveTo(-r * 0.2, -r * 0.38);
    ctx.bezierCurveTo(-r * 0.12, -r * 0.62, r * 0.24, -r * 0.6, r * 0.24, -r * 0.34);
    ctx.lineTo(r * 0.24, r * 0.34);
    ctx.bezierCurveTo(r * 0.24, r * 0.6, -r * 0.12, r * 0.62, -r * 0.2, r * 0.38);
    ctx.closePath();
    ctx.fill();
    const hat = contrastingColor(look.main, [look.second, bg]);
    for (const [radius, color] of [[0.3, hat], [0.2, look.main], [0.15, hat]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(r * 0.06, 0, r * radius, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    ctx.strokeStyle = look.main;
    ctx.lineWidth = r * 0.055;
    traceCanopy(ctx, r, ribs, tipX, tipY);
    ctx.stroke();
    ctx.lineWidth = r * 0.035;
    spokes(0.1, 1);
  } else {
    ctx.fillStyle = look.main;
    ctx.fill();
    // Light falls from the upper left, so each panel facing away is darker.
    for (let i = 0; i < ribs; i++) {
      const facing = Math.cos((i + 0.5) * (TAU / ribs) + turn - Math.PI * 0.25);
      const base = look.style === 1 && i % 2 === 1 ? look.second : look.main;
      ctx.fillStyle = lerpColor(base, shadow, Math.max(0, facing) * 0.32);
      panel(i);
      ctx.fill();
    }
    if (look.style === 2) {
      for (const [scale, color] of [[0.86, look.second], [0.66, look.main]] as const) {
        ctx.fillStyle = color;
        traceCanopy(ctx, r, ribs, tipX, tipY, scale);
        ctx.fill();
      }
    } else if (look.style === 3) {
      ctx.fillStyle = look.second;
      for (let i = 0; i < ribs; i++) {
        const outer = rim(r * 0.88, ribs, i + 0.5, tipX, tipY, 0.74);
        ctx.beginPath();
        ctx.arc(outer.x, outer.y, (r * 0.72) / ribs, 0, TAU);
        ctx.fill();
      }
    }
    ctx.strokeStyle = look.line;
    ctx.lineWidth = r * 0.04;
    spokes(0.08, 0.97);
  }
  // Rib ends and the metal tip
  ctx.fillStyle = look.style === 4 ? look.main : look.line === bg ? look.main : look.line;
  for (let i = 0; i < ribs; i++) {
    const end = rim(r, ribs, i, tipX, tipY, 1.03);
    ctx.beginPath();
    ctx.arc(end.x, end.y, r * 0.04, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = look.style === 4 ? look.main : look.line;
  ctx.beginPath();
  ctx.arc(tipX, tipY, r * 0.09, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// scheme-mode: semantic — bg street, one foreground for the stripes, the rest for umbrellas
export const umbrellaCrossing: PatternGenerator = {
  name: 'umbrella-crossing',
  displayName: 'Umbrella Crossing',
  description:
    'A rainy pedestrian crossing from above: plain, two-tone, dotted and clear umbrellas with ribs, hurrying shoes, zebra stripes, puddles and raindrops. A lively wet-day street scene.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const umbrellaSize = getParam(options, paramDefs, 'umbrellaSize') / 100;
    const crowding = getParam(options, paramDefs, 'crowding');
    const ribs = getParam(options, paramDefs, 'ribCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const dark = contrastRatio(bg, '#000000') < contrastRatio(ink, '#000000') ? bg : ink;
    const unit = Math.min(width, height) / granularity;

    // Zebra crossing: wide stripes across the whole street, at a slant.
    const slant = (setting() < 0.5 ? -1 : 1) * (0.2 + setting() * 0.35);
    const stripe = unit * 0.17;
    const reach = Math.hypot(width, height) / 2 + stripe * 2;
    const phase = setting() * stripe * 2;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(slant);
    ctx.fillStyle = lerpColor(bg, ink, 0.17);
    for (let i = -Math.ceil(reach / stripe / 2) - 1; i * stripe * 2 < reach; i++) {
      ctx.fillRect(i * stripe * 2 + phase, -reach, stripe, reach * 2);
    }
    ctx.restore();

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: umbrellaSize * 0.16,
      tiers: [
        { radius: umbrellaSize * 1.12, jitter: 0.12, fill: crowding * 0.75 },
        { radius: umbrellaSize * 0.72, jitter: 0.12, fill: crowding },
        { radius: 0.024, jitter: 0.4, fill: 0.5 },
      ],
    });

    // Rain first, so no drop lands on top of an umbrella.
    ctx.lineCap = 'round';
    for (const item of items) {
      if (item.tier !== 2) continue;
      const kind = item.rand();
      ctx.strokeStyle = lerpColor(bg, ink, 0.62);
      ctx.lineWidth = item.r * 0.24;
      ctx.beginPath();
      if (kind < 0.28) {
        // Ripples where a drop has landed.
        ctx.ellipse(item.x, item.y, item.r, item.r * 0.8, 0, 0, TAU);
        ctx.moveTo(item.x + item.r * 0.4, item.y);
        ctx.ellipse(item.x, item.y, item.r * 0.4, item.r * 0.32, 0, 0, TAU);
      } else {
        ctx.moveTo(item.x + item.r * 0.45, item.y - item.r);
        ctx.lineTo(item.x - item.r * 0.45, item.y + item.r);
      }
      ctx.stroke();
    }

    // Most people walk along the crossing, one way or the other.
    const shadow = lerpColor(bg, dark === bg ? '#000000' : ink, 0.38);
    for (const item of items) {
      if (item.tier === 2) continue;
      const walker = createRandom(Math.floor(item.rand() * 4294967296));
      const [mainRoll, secondRoll, styleRoll, wayRoll, driftRoll] = Array.from({ length: 5 }, walker);
      const main = pool[Math.floor(mainRoll * pool.length)];
      const partners = pool.filter((color) => contrastRatio(color, main) >= 1.4);
      const second = partners.length > 0 ? partners[Math.floor(secondRoll * partners.length)] : bg;
      const r = item.r * 0.88;
      const heading = slant + (wayRoll < 0.5 ? 0 : Math.PI) + (driftRoll - 0.5) * 0.9;
      const style = styleRoll < 0.26 ? 0 : styleRoll < 0.5 ? 1 : styleRoll < 0.68 ? 2 : styleRoll < 0.84 ? 3 : 4;
      ctx.fillStyle = shadow;
      ctx.save();
      ctx.translate(item.x + r * 0.16, item.y + r * 0.2);
      ctx.rotate(item.rotation);
      traceCanopy(ctx, r, ribs, 0, 0);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate(heading);
      drawWalker(
        ctx,
        r,
        ribs,
        { main, second, line: contrastingColor(main, [bg, ink], 1.6), style },
        dark,
        bg,
        ink,
        item.rotation - heading,
        walker,
      );
      ctx.restore();
    }
  },
};
