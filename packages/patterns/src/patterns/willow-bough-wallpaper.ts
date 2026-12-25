import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'twigFlow', label: 'Twig Sway', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'underlayer', label: 'Leaves Behind', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

interface Spot {
  x: number;
  y: number;
  /** Direction of growth; 0 points up */
  lean: number;
}

/** Colours of one layer of twigs */
interface Layer {
  twig: string;
  fronts: readonly string[];
  back: string;
  vein: string;
  outline: string;
}

interface Leaf extends Spot {
  long: number;
  wide: number;
  /** How far the leaf turns on its way from the stalk to the tip */
  bend: number;
  /** Where the leaf twists over and shows its back; above 1 it never does */
  twist: number;
  tone: string;
}

// scheme-mode: semantic — bg wall paper, the greenest colour for both leaf layers, a warm one for twigs and catkins
export const willowBoughWallpaper: PatternGenerator = {
  name: 'willow-bough-wallpaper',
  displayName: 'Willow Bough Wallpaper',
  description:
    'Late 19th-century leaf wallpaper: long willow twigs sway upwards with slim twisting leaves, pale backs and small catkins over a finer, darker layer of foliage. Arts and crafts, botanical, vintage interior.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const twigFlow = getParam(options, paramDefs, 'twigFlow');
    const underlayer = getParam(options, paramDefs, 'underlayer');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const pool = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const seen = pool.length > 0 ? pool : fgColors;
    const ink = seen.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;
    // Small leaves need fewer lines and a quieter layer behind them to stay readable.
    const small = Math.max(0, Math.min(1, (62 - 0.225 * unit) / 30));
    const night = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const green = nearestHue(seen, 125);
    const second = nearestHue(withoutColor(seen, green), 190);
    const warm = seen.filter((color) => hasWarmth([color]));
    const gold = nearestHue(warm.length > 0 ? warm : withoutColor(seen, green), 42);
    const deep = night ? lerpColor(bg, green, 0.3) : lerpColor(green, ink, 0.45);
    const firm = (color: string) => (night ? color : lerpColor(color, green, 0.6 * small));
    const large: Layer = {
      twig: night ? lerpColor(gold, bg, 0.35) : lerpColor(ink, warm.length > 0 ? nearestHue(warm, 22) : green, 0.3),
      fronts: night
        ? [green, lerpColor(green, second, 0.3), lerpColor(green, gold, 0.3)]
        : [lerpColor(bg, green, 0.68), lerpColor(bg, lerpColor(green, second, 0.45), 0.6), lerpColor(bg, lerpColor(green, gold, 0.3), 0.55)].map(firm),
      back: night ? lerpColor(green, ink, 0.62) : lerpColor(bg, green, 0.2),
      vein: night ? lerpColor(green, bg, 0.7) : lerpColor(deep, bg, small > 0.5 ? 0.8 : 0),
      outline: night || small > 0.5 ? bg : deep,
    };
    const quiet = (color: string) => lerpColor(color, bg, 0.55 * small);
    const fine: Layer = {
      twig: quiet(night ? lerpColor(bg, green, 0.24) : lerpColor(bg, deep, 0.8)),
      fronts: [deep, night ? lerpColor(bg, green, 0.4) : lerpColor(bg, deep, 0.84), night ? lerpColor(bg, second, 0.3) : lerpColor(deep, green, 0.5)].map(quiet),
      back: quiet(night ? lerpColor(bg, green, 0.52) : lerpColor(bg, deep, 0.55)),
      vein: bg,
      outline: bg,
    };

    const inPicture = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // One slow current bends all twigs, so they run side by side without crossing much.
    const [p1, p2, p3, p4] = Array.from({ length: 4 }, () => whole() * TAU);
    const mirror = whole() < 0.5 ? 1 : -1;
    const current = (x: number, y: number, shift: number) =>
      mirror *
      twigFlow *
      (0.62 * Math.sin(y * 3.3 + p1 + shift + 0.45 * Math.sin(x * 0.9 + p2)) + 0.32 * Math.sin(y * 1.3 - x * 0.35 + p3) + 0.07 * Math.sin(x * 2.3 + p4));

    const STEP = 0.03;
    const grow = (from: Spot, length: number, own: Rand, shift: number, straighten = 0): Spot[] => {
      const wander = (own() - 0.5) * 0.24;
      const spots: Spot[] = [];
      let { x, y } = from;
      const count = Math.ceil(length / STEP);
      for (let i = 0; i <= count; i++) {
        const along = i / count;
        const lean = current(x, y, shift) + wander * along + from.lean * Math.max(0, 1 - along * straighten);
        spots.push({ x, y, lean });
        x += Math.sin(lean) * STEP;
        y -= Math.cos(lean) * STEP;
      }
      return spots;
    };

    const stem = (spots: readonly Spot[], wide: number, color: string) => {
      ctx.fillStyle = color;
      const every = unit < 90 ? 3 : 1;
      const at = spots.filter((_, i) => i % every === 0 || i === spots.length - 1);
      const half = (i: number) => {
        const t = i / at.length;
        return Math.max(wide * Math.min(1, 0.25 + t * 9) * (1 - 0.75 * t), 0.8 * pixel) / 2;
      };
      ctx.beginPath();
      at.forEach(({ x, y, lean }, i) => ctx.lineTo(x - Math.cos(lean) * half(i), y - Math.sin(lean) * half(i)));
      for (let i = at.length - 1; i >= 0; i--) ctx.lineTo(at[i].x + Math.cos(at[i].lean) * half(i), at[i].y + Math.sin(at[i].lean) * half(i));
      ctx.closePath();
      ctx.fill();
    };

    /** A slim blade along a bent middle line. The width runs through zero where the leaf twists. */
    const blade = (leaf: Leaf, layer: Layer, detailed: boolean) => {
      const { x, y, lean, long, wide, bend, twist, tone } = leaf;
      const n = long * unit > 70 ? 20 : long * unit > 26 ? 10 : 5;
      const mid: number[] = [];
      const side: number[] = [];
      let [px, py] = [x, y];
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const heading = lean + bend * t * t;
        mid.push(px, py);
        const full = Math.sin(Math.PI * Math.pow(t, 0.72)) * wide;
        const turn = twist > 1 ? 1 : Math.tanh((twist - t) * 7);
        side.push(Math.cos(heading) * full * turn, Math.sin(heading) * full * turn);
        px += (Math.sin(heading) * long) / n;
        py -= (Math.cos(heading) * long) / n;
      }
      const trace = (from: number, to: number) => {
        ctx.beginPath();
        for (let i = from; i <= to; i++) ctx.lineTo(mid[i * 2] + side[i * 2], mid[i * 2 + 1] + side[i * 2 + 1]);
        for (let i = to; i >= from; i--) ctx.lineTo(mid[i * 2] - side[i * 2], mid[i * 2 + 1] - side[i * 2 + 1]);
        ctx.closePath();
      };
      const over = twist > 1 ? n : Math.max(1, Math.min(n - 1, Math.round(twist * n)));
      if (detailed) {
        ctx.strokeStyle = layer.outline;
        ctx.lineWidth = Math.max(0.0075, 1.4 * pixel);
        trace(0, n);
        ctx.stroke();
      }
      ctx.fillStyle = tone;
      trace(0, over);
      ctx.fill();
      if (over < n) {
        ctx.fillStyle = layer.back;
        trace(over, n);
        ctx.fill();
      } else if (detailed && small < 0.5) {
        // One half catches the light
        ctx.fillStyle = lerpColor(tone, layer.back, 0.42);
        ctx.beginPath();
        for (let i = 0; i <= n; i++) ctx.lineTo(mid[i * 2] + side[i * 2], mid[i * 2 + 1] + side[i * 2 + 1]);
        for (let i = n; i >= 0; i--) ctx.lineTo(mid[i * 2], mid[i * 2 + 1]);
        ctx.closePath();
        ctx.fill();
      }
      if (wide * unit > 3 && (small < 0.5 || detailed)) {
        ctx.strokeStyle = layer.vein;
        ctx.lineWidth = Math.max(detailed ? 0.0042 : 0.0024, 0.7 * pixel);
        ctx.beginPath();
        const last = Math.ceil(n * 0.9);
        for (let i = 0; i <= last; i++) ctx.lineTo(mid[i * 2], mid[i * 2 + 1]);
        ctx.stroke();
      }
    };

    const catkin = (x: number, y: number, lean: number, long: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean);
      ctx.fillStyle = large.outline;
      ctx.beginPath();
      ctx.ellipse(0, -long * 0.55, long * 0.27, long * 0.6, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = gold;
      ctx.beginPath();
      ctx.ellipse(0, -long * 0.55, long * 0.2, long * 0.53, 0, 0, TAU);
      ctx.fill();
      if (long * unit > 14) {
        ctx.fillStyle = lerpColor(gold, night ? bg : ink, 0.45);
        for (let i = 0; i < 7; i++) {
          ctx.beginPath();
          ctx.arc((i % 2 ? 0.07 : -0.07) * long, -long * (0.2 + i * 0.115), long * 0.045, 0, TAU);
          ctx.fill();
        }
      }
      ctx.restore();
    };

    /** A twig with alternate leaves; `big` is the front layer with outlines and catkins. */
    const bough = (spots: readonly Spot[], own: Rand, layer: Layer, size: number, gap: number, big: boolean) => {
      const before: Leaf[] = [];
      const after: Leaf[] = [];
      const buds: [number, number, number, number][] = [];
      const every = gap / STEP;
      let hand = own() < 0.5 ? 1 : -1;
      const last = spots.length - 1;
      for (let at = every * (0.1 + own() * 0.3); at < last; at += every * (0.8 + own() * 0.4)) {
        const [out, bow, grown, tone, twist, back, bud] = Array.from({ length: 7 }, own);
        const { x, y, lean } = spots[Math.floor(at)];
        hand = -hand;
        const along = at / last;
        const long = size * (0.8 + grown * 0.4) * (along > 0.75 ? 1 - (along - 0.75) * 1.5 : 1);
        if (!inPicture(x, y, long * 1.1)) continue;
        const leaf: Leaf = {
          x,
          y,
          lean: lean + hand * (0.48 + out * 0.5),
          long,
          wide: long * 0.1,
          bend: hand * (bow - 0.38) * 2.2,
          twist: twist < 0.36 ? 0.3 + twist * 0.8 : 2,
          tone: layer.fronts[Math.floor(tone * tone * layer.fronts.length)],
        };
        (back < 0.35 ? before : after).push(leaf);
        if (big && bud < 0.12) buds.push([x, y, lean - hand * 0.6, size * 0.3]);
      }
      const end = spots[last];
      after.push({ ...end, long: size * 0.72, wide: size * 0.07, bend: (own() - 0.5) * 0.9, twist: 2, tone: layer.fronts[0] });
      for (const leaf of before) blade(leaf, layer, big);
      stem(spots, big ? 0.0125 : 0.006, layer.twig);
      for (const [x, y, lean, long] of buds) catkin(x, y, lean, long);
      for (const leaf of after) blade(leaf, layer, big);
    };

    /** Fills the plane with twigs that start on a loose lattice and grow up past the next row. */
    const thicket = (id: number, layer: Layer, column: number, row: number, reach: number, size: number, gap: number, big: boolean, share: number) => {
      const shift = big ? 0 : 1.9;
      const [cols, rows] = [Math.ceil((halfX + 1) / column) + 1, Math.ceil((halfY + reach) / row) + 1];
      for (let cy = rows; cy >= -rows; cy--) {
        for (let cx = -cols; cx <= cols; cx++) {
          const own = place(id, cx, cy);
          const [there, dx, dy, longer, fork, forkSide, forkAt] = Array.from({ length: 7 }, own);
          const stagger = (cx * 0.382 + 0.16 * place(id + 10, cx, 0)()) % 1;
          const from: Spot = { x: (cx + (dx - 0.5) * 0.3) * column, y: (cy + stagger + (dy - 0.5) * 0.3) * row, lean: 0 };
          const length = reach * (0.85 + longer * 0.3);
          if (there > share || !inPicture(from.x, from.y - length / 2, length / 2 + size + 0.4)) continue;
          const spots = grow(from, length, own, shift);
          if (big && fork < 0.62) {
            const joint = spots[Math.floor(spots.length * (0.18 + forkAt * 0.4))];
            const side = forkSide < 0.5 ? 1 : -1;
            const twig = grow({ x: joint.x, y: joint.y, lean: side * 0.62 }, reach * 0.36, own, shift, 0.5);
            bough(twig, own, layer, size * 0.82, gap * 0.92, big);
          }
          bough(spots, own, layer, size, gap, big);
        }
      }
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    thicket(1, fine, 0.115, 0.5, 0.84, 0.1, 0.037, false, 0.12 + underlayer * 0.88);
    thicket(2, large, 0.325, 1.12, 1.46, 0.225 * leafSize, 0.068, true, 1);
    ctx.restore();
  },
};
