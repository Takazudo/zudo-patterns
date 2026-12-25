import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dripLength', label: 'Drip Length', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dripWidth', label: 'Drip Width', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Paint Layers', min: 2, max: 4, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Drip {
  x: number;
  /** Where the drip leaves the sheet of paint. */
  top: number;
  /** Centre of the round head. */
  head: number;
  r: number;
  neck: number;
  /** Sideways drift of the neck on its way down. */
  bend: number;
  /** Height of the arch between this drip and the next one. */
  arch: number;
  /** How far the light on the neck reaches up into the sheet, as a share of the pitch. */
  streak: number;
  fallen: number;
}

function traceCurtain(ctx: Ctx, drips: readonly Drip[], ceiling: number): void {
  ctx.beginPath();
  const first = drips[0];
  ctx.moveTo(first.x - first.neck, ceiling);
  drips.forEach((drip, i) => {
    const { x, top, head, r, neck } = drip;
    const previous = drips[i - 1];
    if (previous) {
      const crown = Math.min(previous.top, top) - previous.arch;
      ctx.bezierCurveTo(previous.x + previous.neck, crown, x - neck, crown, x - neck, top);
    } else {
      ctx.lineTo(x - neck, top);
    }
    const waist = Math.max(top, head - r * 2.6);
    // Short drips have no room to get thin or to wander.
    const slack = Math.min(1, (waist - top) / (r * 2.5));
    const thin = neck * (1 - 0.34 * slack);
    const middle = (top + waist) / 2;
    const bend = drip.bend * slack;
    ctx.bezierCurveTo(x - neck, middle, x + bend - thin, middle, x + bend - thin, waist);
    ctx.bezierCurveTo(x + bend - thin, head - r * 1.2, x + bend - r, head - r * 0.95, x + bend - r, head);
    ctx.arc(x + bend, head, r, Math.PI, 0, true);
    ctx.bezierCurveTo(x + bend + r, head - r * 0.95, x + bend + thin, head - r * 1.2, x + bend + thin, waist);
    ctx.bezierCurveTo(x + bend + thin, middle, x + neck, middle, x + neck, top);
  });
  const last = drips[drips.length - 1];
  ctx.lineTo(last.x + last.neck, ceiling);
  ctx.closePath();
}

function traceDrop(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y - r * 2.5);
  ctx.bezierCurveTo(x - r * 0.1, y - r * 1.6, x - r, y - r * 0.9, x - r, y);
  ctx.arc(x, y, r, Math.PI, 0, true);
  ctx.bezierCurveTo(x + r, y - r * 0.9, x + r * 0.1, y - r * 1.6, x, y - r * 2.5);
  ctx.closePath();
}

/** A window reflected in a wet, round surface. */
function drawGloss(ctx: Ctx, x: number, y: number, r: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.24;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.6, Math.PI * 0.72, Math.PI * 1.2);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x + r * 0.42, y + r * 0.42, r * 0.1, 0, TAU);
  ctx.fill();
}

// scheme-mode: semantic — bg wall, one foreground colour per layer of paint
export const paintDripCurtain: PatternGenerator = {
  name: 'paint-drip-curtain',
  displayName: 'Paint Drip Curtain',
  description:
    'Glossy paint poured over the top edge runs down in long drips with thin necks, round shiny heads and a few falling drops. Layered dripping colour with calm space below.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dripLength = getParam(options, paramDefs, 'dripLength');
    const dripWidth = getParam(options, paramDefs, 'dripWidth');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);
    const places = forkPlaces(rand);

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const pitch = (short * 0.135 * dripWidth) / granularity;
    // Finer drips also hang shorter, but the curtain keeps its place in the picture.
    const reach = (height * 0.56 + short * 0.1) * dripLength * granularity ** -0.35;
    /** Bends long runs back before the lower edge. */
    const rein = (y: number) => {
      const over = y / height - 0.7;
      return over > 0 ? height * (0.7 + 0.2 * (1 - Math.exp(-over / 0.2))) : y;
    };

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : [fgColors[0]];
    const tints = Array.from({ length: 4 }, (_, i) => lerpColor(pool[i % pool.length], bg, 0.3 * Math.floor(i / pool.length)));
    const colors = tints.slice(0, layers).reverse();

    const swell = setting() * TAU;
    const swellWidth = 1.1 + setting() * 0.9;
    const swag = (u: number) => Math.sin(u * swellWidth * 2.4 + swell);
    const half = Math.min(4000, Math.ceil(width / 2 / pitch) + 3);

    for (let layer = 0; layer < layers; layer++) {
      const depth = (layers - 1 - layer) / Math.max(1, layers - 1);
      const color = colors[layer];
      const level = height * (0.1 + 0.17 * depth);
      const shift = setting() * pitch;
      const drips: Drip[] = [];
      for (let i = -half; i <= half; i++) {
        const random = places(layer, i);
        const [nudge, size, kind, far, slim, arch, fall, lean] = Array.from({ length: 8 }, random);
        const x = width / 2 + shift + (i + (nudge - 0.5) * 0.36) * pitch;
        const u = (x - width / 2) / short;
        const top = level + swag(u + layer * 0.7) * height * 0.045;
        // One in five runs far, the others stop early.
        const run = kind < 0.2 ? 0.5 + far * 0.5 : kind < 0.62 ? 0.14 + far * 0.26 : 0.03 + far * 0.08;
        const long = kind < 0.2;
        const r = pitch * (kind < 0.06 ? 0.42 : long ? 0.24 + size * 0.13 : 0.15 + size * 0.14);
        drips.push({
          x,
          top,
          head: rein(top + r * 0.8 + run * reach * (0.62 + 0.38 * depth) * (1 + 0.2 * swag(u * 1.7 + 2))),
          r,
          neck: r * (long ? 0.62 + slim * 0.2 : 0.68 + slim * 0.24),
          bend: (lean - 0.5) * r * (long ? 0.7 : 0.35),
          streak: 0.05 + slim * 0.3,
          arch: pitch * (0.16 + arch * 0.4),
          fallen: long && fall < 0.55 ? 1 + fall * 5 : 0,
        });
      }

      const ceiling = -short * 0.1;
      const drop = pitch * 0.09;
      const shade = darken(color, 0.72);
      const shine = lighten(color, contrastRatio(color, '#000000') < 2.2 ? 0.5 : 0.62);
      const paint = (trace: () => void) => {
        ctx.save();
        ctx.translate(drop * 0.9, drop * 1.2);
        trace();
        ctx.fillStyle = withAlpha('#000000', layer === 0 ? 0.13 : 0.26);
        ctx.fill();
        ctx.restore();
        trace();
        ctx.fillStyle = shade;
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.translate(-drop * 0.7, -drop * 0.6);
        trace();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
      };
      paint(() => traceCurtain(ctx, drips, ceiling));

      for (const { x: root, bend, top, head, r, neck, streak, fallen } of drips) {
        const x = root + bend * Math.min(1, Math.max(0, (head - r * 2.6 - top) / (r * 2.5)));
        drawGloss(ctx, x, head, r, shine);
        const to = head - r * 2.4;
        if (to - top > r * 1.2) {
          const inset = neck * 0.34;
          const pause = top + (to - top) * 0.7;
          ctx.lineWidth = neck * 0.24;
          ctx.beginPath();
          ctx.moveTo(root - inset * 1.4, top - streak * pitch);
          ctx.bezierCurveTo(root - inset * 1.4, (top + pause) / 2, x - inset, (top + pause) / 2, x - inset, pause);
          ctx.moveTo(x - inset, top + (to - top) * 0.84);
          ctx.lineTo(x - inset, top + (to - top) * 0.92);
          ctx.stroke();
        }
        if (fallen > 0) {
          const dropRadius = r * (0.5 + 0.1 * fallen * 0.8);
          const y = head + r * 2.4 + fallen * r * 1.5;
          if (y > height * 0.93) continue;
          paint(() => traceDrop(ctx, x, y, dropRadius));
          drawGloss(ctx, x, y, dropRadius, shine);
        }
      }
    }
    ctx.restore();
  },
};
