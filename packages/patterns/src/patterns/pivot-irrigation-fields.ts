import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fieldSize', label: 'Field Size', min: 26, max: 52, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'growth', label: 'Fresh Growth', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'roadGrid', label: 'Road Grid', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Colors {
  bg: string;
  ink: string;
  fresh: string;
  crops: string[];
  roofs: string[];
  water: string;
  road: string;
  shadow: string;
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function disc(ctx: Ctx, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function pie(ctx: Ctx, r: number, from: number, to: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, r, from, to);
  ctx.closePath();
  ctx.fill();
}

/** Planting lines that follow the wheel tracks between two angles. */
function trackArcs(ctx: Ctx, r: number, from: number, to: number, count: number, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let i = 1; i <= count; i++) {
    const at = (r * (i + 0.15)) / (count + 0.7);
    ctx.moveTo(Math.cos(from) * at, Math.sin(from) * at);
    ctx.arc(0, 0, at, from, to);
  }
  ctx.stroke();
}

function parallelRows(ctx: Ctx, x: number, y: number, w: number, h: number, gap: number, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  const count = Math.max(1, Math.round(h / gap));
  for (let i = 0; i < count; i++) {
    const at = y + ((i + 0.5) / count) * h;
    ctx.moveTo(x, at);
    ctx.lineTo(x + w, at);
  }
  ctx.stroke();
}

/** One round field centred on (0, 0). `s` is the section size, so tracks and arms match between fields. */
function drawPivot(ctx: Ctx, r: number, s: number, growth: number, colors: Colors, rand: Rand) {
  const [cropRoll, kindRoll, armRoll, sweepRoll, secondRoll, trackRoll, sliceRoll] = Array.from({ length: 7 }, rand);
  const { bg, fresh } = colors;
  const crop = pick(withoutColor(colors.crops, fresh), cropRoll);
  const arm = armRoll * TAU;
  const fine = s * 0.0065;
  const rings = Math.max(4, Math.round(r / (s * 0.062)));
  const kind = kindRoll < 0.56 ? 'sweep' : kindRoll < 0.72 ? 'split' : kindRoll < 0.86 ? 'mown' : 'sector';
  const furrow = (color: string) => lerpColor(color, contrastingColor(color, [bg, colors.ink], 1.5), 0.3);

  ctx.lineCap = 'butt';
  if (kind === 'sector') {
    // The arm cannot turn all the way round here, so a slice stays wild.
    const open = TAU * (0.16 + sliceRoll * 0.14);
    pie(ctx, r, arm, arm + TAU - open, crop);
    const watered = (TAU - open) * (0.2 + 0.75 * growth * (0.5 + sweepRoll * 0.5));
    pie(ctx, r, arm, arm + watered, fresh);
    trackArcs(ctx, r, arm, arm + watered, rings, furrow(fresh), fine);
    trackArcs(ctx, r, arm + watered, arm + TAU - open, Math.ceil(rings / 2), furrow(crop), fine);
  } else {
    disc(ctx, 0, 0, r, crop);
    if (kind === 'sweep') {
      const sweep = TAU * Math.min(0.94, 0.1 + growth * (0.35 + sweepRoll * 0.6));
      trackArcs(ctx, r, arm, arm + TAU - sweep, Math.ceil(rings / 2), furrow(crop), fine);
      pie(ctx, r, arm - sweep, arm, fresh);
      trackArcs(ctx, r, arm - sweep, arm, rings, furrow(fresh), fine);
      // The soil right behind the arm is still wet.
      const wet = Math.min(sweep * 0.5, 0.5);
      pie(ctx, r, arm - wet, arm, withAlpha(colors.shadow, 0.16));
      pie(ctx, r, arm - wet * 0.45, arm, withAlpha(colors.shadow, 0.2));
    } else if (kind === 'split') {
      const partner = pick(withoutColor(withoutColor(colors.crops, crop), fresh), secondRoll);
      const slices = sliceRoll < 0.5 ? 2 : 4;
      const turn = Math.round(arm / (TAU / 8)) * (TAU / 8);
      for (let i = 0; i < slices; i++) {
        const from = turn + (i / slices) * TAU;
        const grown = i === 0 || (slices === 4 && i === 2 && growth > 0.55);
        const color = grown ? fresh : i % 2 === 1 ? crop : partner;
        pie(ctx, r, from, from + TAU / slices, color);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r, from, from + TAU / slices);
        ctx.closePath();
        ctx.clip();
        if (i % 2 === 0) {
          trackArcs(ctx, r, from, from + TAU / slices, rings, furrow(color), fine);
        } else {
          ctx.rotate(turn + 0.5);
          parallelRows(ctx, -r, -r, r * 2, r * 2, s * 0.045, furrow(color), fine);
        }
        ctx.restore();
      }
      ctx.strokeStyle = bg;
      ctx.lineWidth = s * 0.014;
      ctx.beginPath();
      for (let i = 0; i < slices; i++) {
        const angle = turn + (i / slices) * TAU;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
      }
      ctx.stroke();
    } else {
      // Half harvested: straight passes across the circle.
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.clip();
      ctx.rotate(Math.round(arm / 0.4) * 0.4);
      const edge = r * (growth * 1.5 - 0.75 + (sweepRoll - 0.5) * 0.5);
      const passes = Math.round((r * 2) / (s * 0.075));
      for (let i = 0; i < passes; i++) {
        const y = -r + (i / passes) * r * 2;
        if (y > edge) continue;
        ctx.fillStyle = i % 2 === 0 ? fresh : lerpColor(fresh, colors.shadow, 0.18);
        ctx.fillRect(-r, y, r * 2, (r * 2) / passes + 0.5);
      }
      parallelRows(ctx, -r, edge + s * 0.03, r * 2, r - edge, s * 0.045, furrow(crop), fine);
      ctx.restore();
    }
  }

  // Wheel tracks, access track, then the arm on its towers.
  ctx.strokeStyle = withAlpha(bg, 0.55);
  ctx.lineWidth = s * 0.008;
  ctx.beginPath();
  ctx.arc(0, 0, r * (0.34 + trackRoll * 0.1), 0, TAU);
  ctx.stroke();
  const over = contrastingColor(fresh, [bg, colors.ink], 1.7);
  ctx.strokeStyle = over;
  ctx.lineCap = 'round';
  ctx.lineWidth = s * 0.02;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(arm) * r * 0.985, Math.sin(arm) * r * 0.985);
  ctx.stroke();
  const towers = Math.max(3, Math.round(r / (s * 0.095)));
  ctx.lineWidth = s * 0.011;
  ctx.beginPath();
  for (let i = 1; i <= towers; i++) {
    const at = (i / towers) * r * 0.96;
    const [x, y] = [Math.cos(arm) * at, Math.sin(arm) * at];
    const [nx, ny] = [-Math.sin(arm) * s * 0.021, Math.cos(arm) * s * 0.021];
    ctx.moveTo(x - nx, y - ny);
    ctx.lineTo(x + nx, y + ny);
  }
  ctx.stroke();
  disc(ctx, 0, 0, s * 0.026, over);
  disc(ctx, 0, 0, s * 0.012, colors.ink === over ? bg : colors.ink);
}

function drawTree(ctx: Ctx, x: number, y: number, r: number, colors: Colors, color: string) {
  disc(ctx, x + r * 0.45, y + r * 0.5, r, withAlpha(colors.shadow, 0.35));
  disc(ctx, x, y, r, color);
  disc(ctx, x - r * 0.25, y - r * 0.28, r * 0.45, lerpColor(color, contrastingColor(color, [colors.bg, colors.ink], 1.5), 0.35));
}

/** A barn, a house, silos and a row of trees. Fits in a circle of radius `r`. */
function drawFarm(ctx: Ctx, r: number, colors: Colors, rand: Rand) {
  const [roofRoll, secondRoll, siloRoll, treeRoll, flip] = Array.from({ length: 5 }, rand);
  const building = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = withAlpha(colors.shadow, 0.35);
    ctx.fillRect(x + r * 0.09, y + r * 0.11, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = lerpColor(color, colors.shadow, 0.3);
    if (w > h) ctx.fillRect(x, y + h / 2, w, h / 2);
    else ctx.fillRect(x + w / 2, y, w / 2, h);
  };
  ctx.save();
  if (flip < 0.5) ctx.scale(-1, 1);
  building(-r * 0.7, -r * 0.55, r * 0.95, r * 0.5, pick(colors.roofs, roofRoll));
  building(-r * 0.15, r * 0.2, r * 0.38, r * 0.55, pick(colors.roofs, secondRoll));
  const silos = siloRoll < 0.5 ? 1 : 2;
  for (let i = 0; i < silos; i++) {
    disc(ctx, r * 0.55 + r * 0.07, -r * (0.3 - i * 0.42) + r * 0.09, r * 0.17, withAlpha(colors.shadow, 0.35));
    disc(ctx, r * 0.55, -r * (0.3 - i * 0.42), r * 0.17, contrastingColor(colors.shadow, [colors.bg, colors.ink]));
    disc(ctx, r * 0.55, -r * (0.3 - i * 0.42), r * 0.07, lerpColor(colors.bg, colors.ink, 0.5));
  }
  for (let i = 0; i < 4; i++) drawTree(ctx, -r * 0.82, -r * 0.15 + i * r * 0.28, r * (0.13 + treeRoll * 0.05), colors, colors.fresh);
  ctx.restore();
}

/** A square section of straight crops: strips, orchard dots or a pasture. The origin is its middle. */
function drawPlots(ctx: Ctx, half: number, s: number, growth: number, colors: Colors, rand: Rand) {
  const [countRoll, turnRoll, shareRoll, farmRoll] = Array.from({ length: 4 }, rand);
  const strips = 2 + Math.floor(countRoll * 3);
  ctx.save();
  if (turnRoll < 0.5) ctx.rotate(Math.PI / 2);
  let y = -half;
  for (let i = 0; i < 5; i++) {
    const [colorRoll, styleRoll, sizeRoll, freshRoll] = Array.from({ length: 4 }, rand);
    if (i >= strips) continue;
    const h = i === strips - 1 ? half - y : ((half * 2) / strips) * (0.75 + sizeRoll * 0.4);
    const color = freshRoll < growth * 0.5 ? colors.fresh : pick(colors.crops, colorRoll);
    const pad = s * 0.007;
    ctx.fillStyle = color;
    ctx.fillRect(-half, y + (i === 0 ? 0 : pad), half * 2, h - (i === 0 ? pad : pad * 2) + (i === strips - 1 ? pad : 0));
    const line = lerpColor(color, contrastingColor(color, [colors.bg, colors.ink], 1.5), 0.4);
    if (styleRoll < 0.45) {
      parallelRows(ctx, -half, y, half * 2, h, s * 0.04, line, s * 0.008);
    } else if (styleRoll < 0.72) {
      const cols = Math.round((half * 2) / (s * 0.075));
      const rows = Math.max(1, Math.round(h / (s * 0.075)));
      ctx.fillStyle = line;
      ctx.beginPath();
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const [x, cy] = [-half + ((col + 0.5) / cols) * half * 2, y + ((row + 0.5) / rows) * h];
          ctx.moveTo(x + s * 0.02, cy);
          ctx.arc(x, cy, s * 0.02, 0, TAU);
        }
      }
      ctx.fill();
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-half, y, half * 2, h);
      ctx.clip();
      ctx.translate(0, y + h / 2);
      ctx.rotate(Math.PI / 2);
      parallelRows(ctx, -h, -half, h * 2, half * 2, s * 0.05, line, s * 0.008);
      ctx.restore();
    }
    y += h;
  }
  ctx.restore();
  if (farmRoll < 0.55) {
    ctx.save();
    ctx.translate(half * (shareRoll < 0.5 ? -0.6 : 0.6), half * (farmRoll < 0.28 ? -0.6 : 0.6));
    ctx.fillStyle = colors.road;
    ctx.fillRect(-half * 0.4, -half * 0.4, half * 0.8, half * 0.8);
    drawFarm(ctx, half * 0.34, colors, rand);
    ctx.restore();
  }
}

// scheme-mode: semantic — bg roads and dry land, foreground colours for crops, roofs and water
export const pivotIrrigationFields: PatternGenerator = {
  name: 'pivot-irrigation-fields',
  displayName: 'Pivot Irrigation Fields',
  description:
    'Farmland seen from a plane: round center-pivot crop circles with sweeping sprinkler arms, fresh green wedges and tyre tracks, square plots, farmsteads, country roads and a winding river.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fieldSize = getParam(options, paramDefs, 'fieldSize') / 100;
    const growth = getParam(options, paramDefs, 'growth');
    const roadGrid = getParam(options, paramDefs, 'roadGrid');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);
    const places = forkPlaces(rand);
    const riverAt = forkPlaces(rand);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const dark = contrastRatio(bg, '#000000') < contrastRatio(ink, '#000000') ? bg : ink;
    const fresh = nearestHue(pool, 125);
    const water = pool.length > 2 ? nearestHue(withoutColor(pool, fresh), 210) : ink;
    const dry = withoutColor(withoutColor(pool, fresh), water);
    const colors: Colors = {
      bg,
      ink,
      fresh,
      water,
      crops: [...(pool.length > 2 ? dry : []), lerpColor(bg, dry[0], 0.62), lerpColor(bg, dry[dry.length - 1], 0.36)],
      roofs: [...withoutColor(pool, fresh), bg],
      road: bg,
      shadow: lerpColor(dark, '#000000', 0.35),
    };

    const unit = Math.min(width, height) / granularity;
    const s = fieldSize * unit;
    const tilt = (setting() < 0.5 ? -1 : 1) * (0.06 + setting() * 0.24);
    const [shiftX, shiftY] = [setting(), setting()];
    const riverShift = (setting() < 0.5 ? -1 : 1) * (0.24 + setting() * 0.4);
    const riverLean = (setting() - 0.5) * 0.9;
    const road = s * (0.018 + 0.05 * roadGrid);
    const lane = s * (0.008 + 0.034 * roadGrid);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    const inView = (x: number, y: number, r: number) =>
      Math.abs(x * cos - y * sin) < width / 2 + r && Math.abs(x * sin + y * cos) < height / 2 + r;

    // Sections come in blocks of four. A block is one giant field or four sections.
    const reach = Math.ceil(Math.hypot(width, height) / 2 / (s * 2)) + 1;
    for (let row = -reach; row <= reach; row++) {
      for (let col = -reach; col <= reach; col++) {
        const [bx, by] = [(col + shiftX) * s * 2, (row + shiftY) * s * 2];
        if (!inView(bx + s, by + s, s * 1.5)) continue;
        const block = places(row, col);
        const giant = block() < 0.2;
        const ground = (roll: number) => lerpColor(bg, pick([...dry, fresh], roll), 0.24);
        if (giant) {
          ctx.save();
          ctx.translate(bx + s, by + s);
          ctx.fillStyle = ground(block());
          ctx.fillRect(-s, -s, s * 2, s * 2);
          drawPivot(ctx, s - road * 0.5 - s * 0.03, s, growth, colors, block);
          ctx.rotate(Math.floor(block() * 4) * (Math.PI / 2));
          ctx.translate(-s * 0.8, -s * 0.8);
          drawFarm(ctx, s * 0.13, colors, block);
          ctx.restore();
          continue;
        }
        for (let i = 0; i < 4; i++) {
          const cell = places(row, col, i + 1);
          const [kindRoll, groundRoll, farmRoll, cornerRoll] = Array.from({ length: 4 }, cell);
          const half = s / 2;
          ctx.save();
          ctx.translate(bx + s * ((i % 2) + 0.5), by + s * (Math.floor(i / 2) + 0.5));
          ctx.fillStyle = ground(groundRoll);
          ctx.fillRect(-half, -half, s, s);
          if (kindRoll < 0.68) {
            drawPivot(ctx, half - road * 0.4 - s * 0.015, s, growth, colors, cell);
            ctx.rotate(Math.floor(cornerRoll * 4) * (Math.PI / 2));
            if (farmRoll < 0.4) {
              ctx.translate(-s * 0.415, -s * 0.415);
              drawTree(ctx, 0, 0, s * 0.026, colors, fresh);
              drawTree(ctx, s * 0.06, -s * 0.012, s * 0.02, colors, fresh);
              drawTree(ctx, -s * 0.008, s * 0.062, s * 0.022, colors, fresh);
            }
          } else if (kindRoll < 0.82) {
            for (let q = 0; q < 4; q++) {
              ctx.save();
              ctx.translate(s * ((q % 2) * 0.48 - 0.24), s * (Math.floor(q / 2) * 0.48 - 0.24));
              drawPivot(ctx, s * 0.215, s, growth, colors, places(row, col, i + 1, q));
              ctx.restore();
            }
          } else {
            drawPlots(ctx, half, s, growth, colors, cell);
          }
          ctx.restore();
        }
        // Lanes between the four sections.
        ctx.fillStyle = colors.road;
        ctx.fillRect(bx, by + s - lane / 2, s * 2, lane);
        ctx.fillRect(bx + s - lane / 2, by, lane, s * 2);
      }
    }

    // County roads around every block, with a centre line when they are wide enough.
    const span = reach * s * 2;
    const asphalt = lerpColor(bg, ink, 0.55);
    for (const vertical of [false, true]) {
      for (let i = -reach; i <= reach + 1; i++) {
        const at = (i + (vertical ? shiftX : shiftY)) * s * 2;
        const line = (thick: number, color: string, dash: number[]) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = thick;
          ctx.setLineDash(dash);
          ctx.beginPath();
          const from = -span + (vertical ? shiftY : shiftX) * s * 2;
          if (vertical) {
            ctx.moveTo(at, from);
            ctx.lineTo(at, from + span * 2);
          } else {
            ctx.moveTo(from, at);
            ctx.lineTo(from + span * 2, at);
          }
          ctx.stroke();
        };
        ctx.lineCap = 'butt';
        line(road * 1.5, bg, []);
        line(road * 0.75, asphalt, []);
        line(road * 0.1, bg, [s * 0.05, s * 0.05]);
      }
    }
    ctx.setLineDash([]);

    // Rivers wander across the grid, far enough apart that one picture shows one.
    const period = unit * 3.4;
    const limit = Math.hypot(width, height) / 2 + unit * 0.3;
    const wave = (river: number, layer: number, t: number) => {
      const i = Math.floor(t);
      const at = (k: number) => riverAt(river, k, layer)() - 0.5;
      const f = t - i;
      const ease = f * f * (3 - 2 * f);
      return at(i) * (1 - ease) + at(i + 1) * ease;
    };
    const bends = Math.ceil(limit / (unit * 0.03));
    for (let river = -Math.ceil(limit / period) - 1; river <= Math.ceil(limit / period) + 1; river++) {
      const xAt = (y: number) => river * period + riverShift * unit + y * riverLean + wave(river, 0, y / (unit * 0.36)) * unit * 0.42;
      const halfWidth = (y: number) => unit * (0.046 + wave(river, 1, y / (unit * 0.21)) * 0.03);
      for (const [extra, color] of [
        [0.034, bg],
        [0.022, lerpColor(bg, fresh, 0.55)],
        [0, water],
      ] as const) {
        ctx.beginPath();
        for (const side of [-1, 1]) {
          for (let i = -bends; i <= bends; i++) {
            const y = -side * i * unit * 0.03;
            ctx.lineTo(xAt(y) + side * (halfWidth(y) + unit * extra), y);
          }
        }
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      }
      ctx.strokeStyle = lerpColor(water, bg, 0.45);
      ctx.lineWidth = unit * 0.0055;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = -Math.ceil(bends / 1.6); i <= bends / 1.6; i++) {
        const mark = riverAt(river, i, 3);
        const [side, length, keep] = [(mark() - 0.5) * 1.3, 0.018 + mark() * 0.03, mark()];
        if (keep > 0.7) continue;
        const y = i * unit * 0.045;
        for (let step = 0; step <= 4; step++) {
          const at = y + (step / 4) * length * unit;
          const x = xAt(at) + side * halfWidth(at);
          if (step === 0) ctx.moveTo(x, at);
          else ctx.lineTo(x, at);
        }
      }
      ctx.stroke();
      // Bridges carry the county roads over the water.
      for (let i = -reach; i <= reach + 1; i++) {
        const y = (i + shiftY) * s * 2;
        const x = xAt(y);
        const half = halfWidth(y) + unit * 0.034;
        ctx.fillStyle = withAlpha(colors.shadow, 0.4);
        ctx.fillRect(x - half * 0.8, y + road * 0.5, half * 1.6, road * 0.8);
        ctx.fillStyle = bg;
        ctx.fillRect(x - half, y - road * 0.8, half * 2, road * 1.6);
        ctx.fillStyle = asphalt;
        ctx.fillRect(x - half * 1.4, y - road * 0.375, half * 2.8, road * 0.75);
        ctx.fillStyle = ink;
        ctx.fillRect(x - half, y - road * 0.8, half * 2, road * 0.16);
        ctx.fillRect(x - half, y + road * 0.64, half * 2, road * 0.16);
      }
      for (let i = -Math.ceil(bends / 1.4); i <= bends / 1.4; i++) {
        const spot = riverAt(river, i, 7);
        const [side, away, size, keep] = [spot() < 0.5 ? -1 : 1, spot(), spot(), spot()];
        const y = i * unit * 0.042;
        const x = xAt(y) + side * (halfWidth(y) + unit * (0.012 + away * 0.018));
        if (keep < 0.75 && inView(x, y, unit * 0.05)) drawTree(ctx, x, y, unit * (0.009 + size * 0.01), colors, fresh);
      }
    }
    ctx.restore();
  },
};
