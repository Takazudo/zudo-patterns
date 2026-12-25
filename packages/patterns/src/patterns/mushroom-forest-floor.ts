import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, lighten, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Rand, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clusterSize', label: 'Cluster Size', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'capVariety', label: 'Cap Variety', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'undergrowth', label: 'Undergrowth', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;

interface Inks {
  cap: string;
  spot: string;
  stem: string;
  gill: string;
  line: string;
}
/** Draws a cap whose rim crosses (0, 0). It is about 2 units wide and grows upwards (negative y). */
type Cap = (ctx: CanvasRenderingContext2D, random: Rand, inks: Inks) => void;

function leafiest(colors: readonly string[]): string {
  const score = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    return Math.abs(h - 125) + (s < 15 ? 120 : 0);
  };
  return colors.reduce((best, color) => (score(color) < score(best) ? color : best));
}

/** The open underside: a shallow oval with gills that run to the stem. */
function drawGills(ctx: CanvasRenderingContext2D, width: number, depth: number, inks: Inks) {
  ctx.fillStyle = inks.stem;
  ctx.strokeStyle = inks.line;
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.ellipse(0, 0, width, depth, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = inks.gill;
  ctx.lineWidth = 0.045;
  ctx.beginPath();
  for (let i = 0; i <= 12; i++) {
    const angle = (i / 12) * Math.PI;
    ctx.moveTo(Math.cos(angle) * width * 0.2, Math.sin(angle) * depth * 0.1);
    ctx.lineTo(Math.cos(angle) * width * 0.94, Math.sin(angle) * depth * 0.92);
  }
  ctx.stroke();
}

function paintCap(ctx: CanvasRenderingContext2D, inks: Inks) {
  ctx.fillStyle = inks.cap;
  ctx.strokeStyle = inks.line;
  ctx.lineWidth = 0.05;
  ctx.lineJoin = 'round';
  ctx.fill();
  ctx.stroke();
}

const toadstool: Cap = (ctx, random, inks) => {
  drawGills(ctx, 0.96, 0.24, inks);
  ctx.beginPath();
  ctx.moveTo(-1, 0.02);
  ctx.bezierCurveTo(-1.02, -0.72, -0.5, -1.05, 0, -1.05);
  ctx.bezierCurveTo(0.5, -1.05, 1.02, -0.72, 1, 0.02);
  ctx.quadraticCurveTo(0, -0.08, -1, 0.02);
  ctx.closePath();
  paintCap(ctx, inks);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = inks.spot;
  for (const [x, y, r] of [[-0.05, -0.72, 0.2], [-0.55, -0.42, 0.16], [0.46, -0.52, 0.17], [0.02, -0.28, 0.12], [0.84, -0.18, 0.13], [-0.88, -0.1, 0.12], [-0.38, -0.88, 0.1], [0.36, -0.9, 0.08], [0.46, -0.15, 0.08]]) {
    ctx.beginPath();
    ctx.ellipse(x + (random() - 0.5) * 0.08, y + (random() - 0.5) * 0.06, r * (1 - Math.abs(x) * 0.3), r * 0.85, x * 0.6, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
};

const bell: Cap = (ctx, _random, inks) => {
  drawGills(ctx, 0.66, 0.16, inks);
  ctx.beginPath();
  ctx.moveTo(-0.76, 0.08);
  ctx.bezierCurveTo(-0.62, -0.5, -0.42, -1.5, 0, -1.55);
  ctx.bezierCurveTo(0.42, -1.5, 0.62, -0.5, 0.76, 0.08);
  ctx.quadraticCurveTo(0, -0.12, -0.76, 0.08);
  ctx.closePath();
  paintCap(ctx, inks);
  ctx.strokeStyle = inks.spot;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) {
    ctx.moveTo(x * 1.12, -0.12);
    ctx.quadraticCurveTo(x * 0.9, -0.5, x * 0.62, -0.78 + Math.abs(x) * 0.2);
  }
  ctx.stroke();
};

const parasol: Cap = (ctx, _random, inks) => {
  drawGills(ctx, 1.12, 0.2, inks);
  ctx.beginPath();
  ctx.moveTo(-1.2, 0.02);
  ctx.bezierCurveTo(-0.95, -0.4, -0.45, -0.42, -0.2, -0.62);
  ctx.quadraticCurveTo(0, -0.78, 0.2, -0.62);
  ctx.bezierCurveTo(0.45, -0.42, 0.95, -0.4, 1.2, 0.02);
  ctx.quadraticCurveTo(0, -0.12, -1.2, 0.02);
  ctx.closePath();
  paintCap(ctx, inks);
  ctx.fillStyle = inks.spot;
  ctx.beginPath();
  for (const [x, y] of [[-0.75, -0.16], [-0.42, -0.26], [-0.1, -0.24], [0.24, -0.24], [0.58, -0.22], [0.86, -0.1], [-0.2, -0.46], [0.12, -0.48]]) {
    ctx.moveTo(x + 0.09, y);
    ctx.ellipse(x, y, 0.09, 0.05, 0, 0, TAU);
  }
  ctx.fill();
};

const chanterelle: Cap = (ctx, _random, inks) => {
  // A funnel: the ridges run down into the stem and the rim is wavy.
  ctx.beginPath();
  ctx.moveTo(-0.95, -0.55);
  ctx.bezierCurveTo(-0.5, -0.2, -0.24, 0.1, -0.2, 0.55);
  ctx.lineTo(0.2, 0.55);
  ctx.bezierCurveTo(0.24, 0.1, 0.5, -0.2, 0.95, -0.55);
  ctx.closePath();
  paintCap(ctx, inks);
  ctx.strokeStyle = inks.spot;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const x of [-0.62, -0.36, -0.12, 0.12, 0.36, 0.62]) {
    ctx.moveTo(x, -0.48);
    ctx.quadraticCurveTo(x * 0.5, -0.1, x * 0.22, 0.42);
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-1, -0.6);
  ctx.bezierCurveTo(-0.95, -0.92, -0.6, -0.78, -0.4, -0.86);
  ctx.bezierCurveTo(-0.15, -0.96, 0.1, -0.78, 0.35, -0.86);
  ctx.bezierCurveTo(0.6, -0.94, 0.98, -0.88, 1, -0.6);
  ctx.bezierCurveTo(0.8, -0.36, 0.5, -0.52, 0.3, -0.44);
  ctx.bezierCurveTo(0.05, -0.34, -0.2, -0.5, -0.45, -0.42);
  ctx.bezierCurveTo(-0.7, -0.36, -0.95, -0.42, -1, -0.6);
  ctx.closePath();
  paintCap(ctx, inks);
};

const bolete: Cap = (ctx, _random, inks) => {
  ctx.beginPath();
  ctx.ellipse(0, 0.02, 0.86, 0.22, 0, 0, TAU);
  ctx.fillStyle = inks.gill;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.92, 0.02);
  ctx.bezierCurveTo(-1.12, -0.5, -0.62, -0.88, 0, -0.88);
  ctx.bezierCurveTo(0.62, -0.88, 1.12, -0.5, 0.92, 0.02);
  ctx.bezierCurveTo(0.5, 0.12, -0.5, 0.12, -0.92, 0.02);
  ctx.closePath();
  paintCap(ctx, inks);
  ctx.strokeStyle = inks.spot;
  ctx.lineWidth = 0.09;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.68, -0.38);
  ctx.quadraticCurveTo(-0.5, -0.64, -0.18, -0.7);
  ctx.stroke();
};

const morel: Cap = (ctx, _random, inks) => {
  ctx.beginPath();
  ctx.moveTo(-0.42, 0.12);
  ctx.bezierCurveTo(-0.85, -0.3, -0.5, -1.4, 0, -1.5);
  ctx.bezierCurveTo(0.5, -1.4, 0.85, -0.3, 0.42, 0.12);
  ctx.quadraticCurveTo(0, 0.24, -0.42, 0.12);
  ctx.closePath();
  paintCap(ctx, inks);
  ctx.fillStyle = inks.spot;
  ctx.beginPath();
  for (const [x, y, r] of [[-0.3, -0.12, 0.13], [0.04, -0.06, 0.14], [0.36, -0.16, 0.12], [-0.42, -0.45, 0.12], [-0.12, -0.4, 0.15], [0.22, -0.46, 0.14], [-0.28, -0.78, 0.13], [0.05, -0.78, 0.14], [0.34, -0.82, 0.1], [-0.1, -1.12, 0.12], [0.16, -1.16, 0.1]]) {
    ctx.moveTo(x + r * 0.8, y);
    ctx.ellipse(x, y, r * 0.8, r * 1.1, 0, 0, TAU);
  }
  ctx.fill();
};

const CAPS: readonly { draw: Cap; stem: number; tall: number }[] = [
  { draw: toadstool, stem: 0.2, tall: 1.35 },
  { draw: bell, stem: 0.11, tall: 1.55 },
  { draw: parasol, stem: 0.11, tall: 1.8 },
  { draw: chanterelle, stem: 0.2, tall: 1.05 },
  { draw: bolete, stem: 0.36, tall: 0.95 },
  { draw: morel, stem: 0.26, tall: 0.75 },
];

function drawMushroom(ctx: CanvasRenderingContext2D, random: Rand, kind: number, inks: Inks) {
  const { draw, stem, tall } = CAPS[kind];
  const height = tall * (0.85 + random() * 0.4);
  const lean = (random() - 0.5) * 0.3;
  ctx.fillStyle = kind === 3 ? inks.cap : inks.stem;
  ctx.strokeStyle = inks.line;
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.moveTo(-stem * 1.5, 0.02);
  ctx.bezierCurveTo(-stem * 1.3, -height * 0.4, lean - stem, -height * 0.6, lean - stem * 0.9, -height);
  ctx.lineTo(lean + stem * 0.9, -height);
  ctx.bezierCurveTo(lean + stem, -height * 0.6, stem * 1.3, -height * 0.4, stem * 1.5, 0.02);
  ctx.quadraticCurveTo(0, 0.14, -stem * 1.5, 0.02);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.save();
  ctx.translate(lean, -height);
  ctx.rotate(lean * 0.7);
  draw(ctx, random, inks);
  ctx.restore();
  if (kind === 0) {
    // The torn skirt on a toadstool's stem
    ctx.fillStyle = inks.stem;
    ctx.strokeStyle = inks.gill;
    ctx.beginPath();
    const y = -height * 0.62;
    const x = lean * 0.6;
    ctx.moveTo(x - stem, y - 0.06);
    ctx.lineTo(x - stem * 1.9, y + 0.16);
    ctx.lineTo(x - stem * 0.9, y + 0.12);
    ctx.lineTo(x, y + 0.2);
    ctx.lineTo(x + stem * 0.9, y + 0.12);
    ctx.lineTo(x + stem * 1.9, y + 0.16);
    ctx.lineTo(x + stem, y - 0.06);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

/** A curved fern frond of length 1 from the origin; angle 0 is up. */
function drawFern(ctx: CanvasRenderingContext2D, angle: number, curl: number, color: string) {
  ctx.save();
  ctx.rotate(angle);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  const at = (t: number) => ({ x: curl * t * t * 0.55, y: -t * (1 - Math.abs(curl) * t * 0.18) });
  ctx.lineWidth = 0.03;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let i = 1; i <= 8; i++) ctx.lineTo(at(i / 8).x, at(i / 8).y);
  ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const t = 0.2 + (i / 9) * 0.78;
    const { x, y } = at(t);
    const size = 0.27 * Math.sin(Math.PI * (0.2 + 0.78 * (1 - t))) + 0.03;
    const turn = curl * t * 0.9;
    for (const side of [-1, 1]) {
      const direction = turn + side * 1.05;
      const tipX = x + Math.sin(direction) * size;
      const tipY = y - Math.cos(direction) * size;
      const nx = Math.cos(direction) * size * 0.24;
      const ny = Math.sin(direction) * size * 0.24;
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo((x + tipX) / 2 - nx, (y + tipY) / 2 - ny, tipX, tipY);
      ctx.quadraticCurveTo((x + tipX) / 2 + nx, (y + tipY) / 2 + ny, x, y);
    }
  }
  ctx.fill();
  ctx.restore();
}

function drawMound(ctx: CanvasRenderingContext2D, random: Rand, reach: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-reach, 0.04);
  const bumps = 6;
  for (let i = 0; i < bumps; i++) {
    const from = -reach + (i / bumps) * reach * 2;
    const to = -reach + ((i + 1) / bumps) * reach * 2;
    const lift = Math.sin(((i + 0.5) / bumps) * Math.PI) * 0.1 + 0.05 + random() * 0.04;
    ctx.quadraticCurveTo((from + to) / 2, -lift, to, 0.04 - (i < bumps - 1 ? lift * 0.35 : 0));
  }
  ctx.quadraticCurveTo(0, 0.24, -reach, 0.04);
  ctx.closePath();
  ctx.fill();
}

// scheme-mode: semantic — caps in all foregrounds, ferns in the greenest one, stems and gills in tints of the cap
export const mushroomForestFloor: PatternGenerator = {
  name: 'mushroom-forest-floor',
  displayName: 'Mushroom Forest Floor',
  description:
    'Woodland clusters of spotted toadstools, bell caps, parasols, chanterelles, boletes and morels with gills and skirts, growing between small ferns, grass and moss',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const clusterSize = getParam(options, paramDefs, 'clusterSize');
    const capVariety = getParam(options, paramDefs, 'capVariety');
    const undergrowth = getParam(options, paramDefs, 'undergrowth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const darkGround = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const green = leafiest(fgColors);
    const caps = withoutColor(fgColors, green);
    const moss = lerpColor(green, bg, 0.55);
    const house = Math.floor(rand() * 2) * 4;
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      tiers: [
        { radius: 0.215, jitter: 0.12 },
        { radius: 0.1, jitter: 0.18 },
        { radius: 0.034, jitter: 0.3, fill: 0.8 },
      ],
    });
    // Lower clusters stand in front.
    items.sort((a, b) => a.y - b.y);

    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const inksFor = (index: number): Inks => {
        const cap = caps[index % caps.length];
        const stem = darkGround ? lighten(cap, 0.62) : lerpColor(cap, bg, 0.66);
        return {
          cap,
          stem,
          gill: contrastingColor(stem, [lerpColor(cap, stem, 0.35), cap], 1.4),
          spot: contrastingColor(cap, [bg, stem, ...caps], 1.7),
          line: bg,
        };
      };
      const lead = Math.floor(random() * caps.length);
      const kindOf = (varied: number, pick: number) => (varied < capVariety ? Math.floor(pick * CAPS.length) : house);
      const tilt = (rotation / Math.PI - 1) * 0.14;
      const planted = random() < 0.25 + undergrowth * 0.75 && undergrowth > 0;

      ctx.save();
      ctx.translate(x, y + r * 0.72);
      ctx.rotate(tilt);
      ctx.scale(r, r);
      if (tier === 0) {
        // Ferns behind, then mushrooms from the outside in so the tallest stands in front.
        const fronds = Math.round(undergrowth * 6);
        for (let i = 0; i < 6; i++) {
          const side = i % 2 ? 1 : -1;
          const angle = side * (0.55 + Math.floor(i / 2) * 0.32 + random() * 0.15);
          const size = 1.25 - Math.floor(i / 2) * 0.2 + random() * 0.15;
          if (i >= fronds) continue;
          ctx.save();
          ctx.translate(side * 0.2, 0);
          ctx.scale(size, size);
          drawFern(ctx, angle, side * 0.7, i % 3 === 1 ? lerpColor(green, bg, 0.3) : green);
          ctx.restore();
        }
        const spread = Math.min(0.78, 0.2 + clusterSize * 0.12);
        const crew = Array.from({ length: 6 }, (_, i) => {
          const side = i % 2 ? 1 : -1;
          const ring = Math.ceil(i / 2) / Math.max(1, Math.ceil((clusterSize - 1) / 2));
          return {
            at: i === 0 ? (random() - 0.5) * 0.2 : side * ring * spread * (0.9 + random() * 0.25),
            size: (i === 0 ? 0.56 : 0.44 - ring * 0.13) * (clusterSize === 1 ? 1.2 : 1) * (0.92 + random() * 0.16),
            kind: kindOf(random(), random()),
            ink: lead + (random() < 0.6 ? 0 : 1),
            lean: side * (i === 0 ? 0.03 : 0.12),
          };
        });
        for (let i = 5; i >= 0; i--) {
          const { at, size, kind, ink, lean } = crew[i];
          if (i >= clusterSize) continue;
          ctx.save();
          ctx.translate(at, i === 0 ? 0.04 : 0);
          ctx.rotate(lean);
          ctx.scale(size, size);
          drawMushroom(ctx, random, kind, inksFor(ink));
          ctx.restore();
        }
        drawMound(ctx, random, 0.95, moss);
      } else if (tier === 1) {
        if (planted && random() < 0.55) {
          for (const [angle, size] of [[-0.75, 1.15], [0.7, 1.1], [0, 1.5]]) {
            ctx.save();
            ctx.scale(size, size);
            drawFern(ctx, angle + (random() - 0.5) * 0.2, angle === 0 ? 0.5 : Math.sign(angle) * 0.6, green);
            ctx.restore();
          }
        } else {
          ctx.scale(0.72, 0.72);
          drawMushroom(ctx, random, kindOf(random(), random()), inksFor(lead));
        }
      } else if (planted) {
        const form = random();
        if (form < 0.5) {
          // Grass tuft
          ctx.strokeStyle = green;
          ctx.lineWidth = 0.16;
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (const lean of [-0.8, -0.25, 0.3, 0.85]) {
            ctx.moveTo(lean * 0.25, 0);
            ctx.quadraticCurveTo(lean * 0.35, -0.8, lean, -1.5 + Math.abs(lean) * 0.6);
          }
          ctx.stroke();
        } else {
          // Spores or a fallen leaf
          ctx.fillStyle = form < 0.75 ? inksFor(lead).cap : moss;
          ctx.beginPath();
          for (const [dx, dy, size] of [[-0.5, -0.5, 0.24], [0.3, -0.9, 0.18], [0.45, -0.2, 0.28]]) {
            ctx.moveTo(dx + size, dy);
            ctx.arc(dx, dy, size, 0, TAU);
          }
          ctx.fill();
        }
      }
      ctx.restore();
    }
  },
};
