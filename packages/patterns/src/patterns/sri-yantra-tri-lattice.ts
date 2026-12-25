import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import {
  centeredGridOrigin,
  colorOffsetParam,
  granularityParam,
  setupPatternColors,
  wrapIndex,
} from '@takazudo/zudo-patterns-sdk/setup';

/**
 * The nine triangles of the Sri Yantra — four upward (Shiva), five downward
 * (Shakti) — in a diameter-1 frame: enclosing circle centred (0, 0.5) with
 * radius 0.5, y up, every triangle isoceles about the shared axis x = 0.
 *
 * Numbers are Kavi Mahesh, "Understanding the geometry of Sri Chakra",
 * Int. J. Sanskrit Research 9(6) 2023, Table 2 — published at d = 360 mm and
 * divided by 360 here. They are not derivable from anything else in this file:
 * placing the nine triangles is a 4-degree-of-freedom Euclidean problem (Huet,
 * "Sri Yantra Geometry", Theoretical Computer Science 281 (2002) 609-628) whose
 * solutions must be solved for numerically or read off a canonical table.
 *
 * `apexOn` carries the classical coincidence conditions: seven of the nine
 * apexes land on the BASE LINE of another triangle, so the apex is stored as an
 * index into this table rather than as a height — which makes the coincidence
 * survive the per-seed nudge exactly. Kuja and Shani are the exceptions: their
 * apexes touch the enclosing circle, and their base corners are the only ones
 * lying on it.
 */
const APEX_CIRCLE_BOTTOM = -1;
const APEX_CIRCLE_TOP = -2;

const SRI_YANTRA_TRIANGLES: { baseY: number; halfWidth: number; apexOn: number }[] = [
  { baseY: 0.888889, halfWidth: 0.268500, apexOn: 5 },                  // Ravi    -> Shukra base
  { baseY: 0.765972, halfWidth: 0.326222, apexOn: 8 },                  // Chandra -> Ketu base
  { baseY: 0.666667, halfWidth: 0.471417, apexOn: APEX_CIRCLE_BOTTOM }, // Kuja    -> circle
  { baseY: 0.601278, halfWidth: 0.166389, apexOn: 7 },                  // Budha   -> Rahu base
  { baseY: 0.550417, halfWidth: 0.114389, apexOn: 6 },                  // Guru    -> Shani base
  { baseY: 0.462500, halfWidth: 0.161028, apexOn: 1 },                  // Shukra  -> Chandra base
  { baseY: 0.400000, halfWidth: 0.489889, apexOn: APEX_CIRCLE_TOP },    // Shani   -> circle
  { baseY: 0.268306, halfWidth: 0.359028, apexOn: 0 },                  // Rahu    -> Ravi base
  { baseY: 0.166667, halfWidth: 0.238694, apexOn: 2 },                  // Ketu    -> Kuja base
];

const TRI_COUNT = SRI_YANTRA_TRIANGLES.length;

/** Bindu height, same source: Shani's base + d/8. */
const BINDU_Y = 0.525;

/**
 * A nudged base line may travel at most this fraction of the way to its
 * canonical neighbour, so the strict top-to-bottom ordering the construction
 * depends on survives any jitter setting (0.4 + 0.4 < 1, so no two can cross).
 */
const GAP_TRAVEL = 0.4;

/**
 * Radii of the rings around the triangle figure, as fractions of the bhupura's
 * outer half-width, so the outermost frame is exactly the tile edge.
 *
 * The ORDER is Huet's chain (triangle circle, 8-petal padma, 16-petal padma,
 * triple circle band, three bhupura frames), and RING_CORE stays near his 50/79
 * so the triangle mosaic keeps the presence it has in the real figure. The band
 * DEPTHS are not his: his appendix draws the 8-petal ring between radius 50 and
 * 57, a 3.5:1 sliver that at pattern scale reads as a wobble in the circle
 * rather than as a lotus, so both bands are widened.
 */
const RING_CORE = 0.56;
const RING_PADMA8_OUT = 0.7;
const RING_PADMA16_IN = 0.715;
const RING_PADMA16_OUT = 0.84;
const RING_BAND = [0.865, 0.885, 0.91];
const RING_BHUPURA = [0.91, 0.955, 1];

/**
 * Circles closing each band: the triangle circle, then one at the outer edge of
 * each lotus (Huet's beta and gamma), then his triple band. Without the first
 * the triangle figure floats; without beta/gamma the two lotuses read as one
 * overlapping mass rather than two bands.
 */
const RING_CIRCLES = [RING_CORE, RING_PADMA8_OUT, RING_PADMA16_OUT, ...RING_BAND];

/**
 * Enclosures across the short axis at granularity 1. Kept modest and folded into
 * granularity alone (rather than a second seed-randomized count slider) so the
 * triangle mosaic — the whole novelty — never shrinks below a readable size and
 * so the tiling density stays within a predictable range across seeds.
 */
const BASE_ENCLOSURES = 2;

const paramDefs: ParamDef[] = [
  {
    key: 'coreRadius',
    label: 'Triangle Core Radius',
    type: 'slider',
    min: 0.44,
    max: 0.68,
    step: 0.01,
    defaultValue: 0.56,
  },
  {
    // Per-seed nudge of every base line and half-width, as a fraction. The
    // classical construction is a solved figure, so this stays small: it varies
    // the 43-cell mosaic without breaking the read.
    key: 'constructionJitter',
    label: 'Construction Jitter',
    type: 'slider',
    min: 0,
    max: 0.03,
    step: 0.002,
    defaultValue: 0.014,
  },
  {
    key: 'cellShading',
    label: 'Cell Shading',
    type: 'select',
    options: [
      { value: 0, label: 'Overlap Depth' },
      { value: 1, label: 'Jewelled' },
    ],
    defaultValue: 0,
  },
  {
    key: 'innerPetals',
    label: 'Inner Lotus Petals',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'edgeWidth',
    label: 'Carved Edge Width',
    type: 'slider',
    min: 0,
    max: 3,
    step: 0.1,
    defaultValue: 0.9,
  },
  {
    key: 'gateDepth',
    label: 'Bhupura Gate Depth',
    type: 'slider',
    min: 0,
    max: 0.09,
    step: 0.005,
    defaultValue: 0.045,
  },
  granularityParam(),
  colorOffsetParam(),
];

/** Number of set bits — the overlap depth of a cell's 9-triangle signature. */
function popcount(code: number): number {
  let n = code;
  let c = 0;
  while (n !== 0) {
    n &= n - 1;
    c++;
  }
  return c;
}

/** Scrambles a 9-bit cell signature so neighbouring cells take unrelated colours. */
function mixCode(code: number): number {
  let h = Math.imul(code ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Position within the tile that (p) falls in, as a 0..1 fraction. */
function tileFrac(p: number, origin: number, size: number): number {
  const m = (p - origin) % size;
  return (m < 0 ? m + size : m) / size;
}

/**
 * Sri Yantra Triangle Lattice — a wall of edge-butted tantric enclosures.
 *
 * The nine interpenetrating triangles cut each other into the classical 43
 * unequal cells. Those cells are never enumerated: each pixel gets a 9-bit
 * signature from nine point-in-triangle tests, and the connected regions of
 * equal signature ARE the cells, so the mosaic falls out of the rasterization
 * for free.
 */
// scheme-mode: indexed — cells index fgColors by overlap depth or by hashed signature
export const sriYantraTriLattice: PatternGenerator = {
  name: 'sri-yantra-tri-lattice',
  displayName: 'Sri Yantra Triangle Lattice',
  description:
    'Nine interpenetrating triangles on one axis cutting a mosaic of 43 unequal cells, ringed by lotus petals inside a gated square enclosure',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    // Full-coverage ImageData pattern: every pixel is written below (cells or
    // bg) and the vector overlay draws on top, so skip the dead background fill.
    const { bg, fgColors } = setupPatternColors(options);

    const coreR = getParam(options, paramDefs, 'coreRadius');
    const jitter = getParam(options, paramDefs, 'constructionJitter');
    const jewelled = Math.round(getParam(options, paramDefs, 'cellShading')) === 1;
    const innerPetals = Math.max(3, Math.round(getParam(options, paramDefs, 'innerPetals')));
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const gateDepth = getParam(options, paramDefs, 'gateDepth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const tileSize = Math.max(24, Math.min(width, height) / (BASE_ENCLOSURES * granularity));

    // Nudge every base line and half-width. Both draws happen for all nine
    // triangles regardless of jitter, so the rand() stream is stable.
    const baseY: number[] = [];
    const halfWidth: number[] = [];
    for (let i = 0; i < TRI_COUNT; i++) {
      const tri = SRI_YANTRA_TRIANGLES[i];
      const nudgedBase = tri.baseY * (1 + (rand() * 2 - 1) * jitter);
      const nudgedWidth = tri.halfWidth * (1 + (rand() * 2 - 1) * jitter);
      const above = i > 0 ? SRI_YANTRA_TRIANGLES[i - 1].baseY : 1;
      const below = i < TRI_COUNT - 1 ? SRI_YANTRA_TRIANGLES[i + 1].baseY : 0;
      const hi = tri.baseY + (above - tri.baseY) * GAP_TRAVEL;
      const lo = tri.baseY - (tri.baseY - below) * GAP_TRAVEL;
      baseY.push(Math.min(hi, Math.max(lo, nudgedBase)));
      halfWidth.push(nudgedWidth);
    }

    // Apexes resolve against the NUDGED base lines, so every apex-on-base-line
    // coincidence still holds exactly after the nudge.
    const apexY: number[] = [];
    const invSpan: number[] = [];
    for (let i = 0; i < TRI_COUNT; i++) {
      const ref = SRI_YANTRA_TRIANGLES[i].apexOn;
      const ay = ref === APEX_CIRCLE_BOTTOM ? 0 : ref === APEX_CIRCLE_TOP ? 1 : baseY[ref];
      apexY.push(ay);
      invSpan.push(1 / (baseY[i] - ay));
    }

    // ── The 43-cell mosaic, by 9-bit signature ──────────────────────────────
    const bgRgb = hexToRgb(bg);
    // Cells shade by overlap depth, which needs several tones. If the palette is
    // too small (e.g. the single-fg 2-colour sweep) the depth read would collapse
    // to a solid blob, so synthesize a value ramp from the one fg instead.
    const fgRgb =
      fgColors.length >= 3
        ? fgColors.map((c) => hexToRgb(c))
        : Array.from({ length: 5 }, (_, i) =>
            hexToRgb(lerpColor(darken(fgColors[0], 0.65), lighten(fgColors[0], 0.5), i / 4)),
          );
    const k = fgRgb.length;
    const yantraScale = 1 / coreR;
    // centeredGridOrigin lands a grid LINE on the canvas centre; back off half a
    // tile so it is an enclosure's CENTRE that sits there instead.
    const grid = centeredGridOrigin(width, height, tileSize);
    const ox = grid.ox - tileSize / 2;
    const oy = grid.oy - tileSize / 2;

    const img = ctx.createImageData(width, height);
    const data = img.data;

    // |x| in the yantra frame depends only on the column.
    const axRow = new Float64Array(width);
    for (let x = 0; x < width; x++) {
      axRow[x] = Math.abs(tileFrac(x, ox, tileSize) - 0.5) * yantraScale;
    }

    // Each triangle's half-width AT THIS ROW, or -1 when the row misses it —
    // so the per-pixel test collapses to one compare per triangle.
    const rowLimit = new Float64Array(TRI_COUNT);

    for (let y = 0; y < height; y++) {
      const yy = 0.5 + (0.5 - tileFrac(y, oy, tileSize)) * yantraScale;
      let rowHitsAny = false;
      for (let i = 0; i < TRI_COUNT; i++) {
        const t = (yy - apexY[i]) * invSpan[i];
        const lim = t >= 0 && t <= 1 ? halfWidth[i] * t : -1;
        rowLimit[i] = lim;
        if (lim >= 0) rowHitsAny = true;
      }

      let idx = y * width * 4;
      if (!rowHitsAny) {
        for (let x = 0; x < width; x++) {
          data[idx] = bgRgb[0];
          data[idx + 1] = bgRgb[1];
          data[idx + 2] = bgRgb[2];
          data[idx + 3] = 255;
          idx += 4;
        }
        continue;
      }

      for (let x = 0; x < width; x++) {
        const ax = axRow[x];
        let code = 0;
        for (let i = 0; i < TRI_COUNT; i++) {
          if (ax <= rowLimit[i]) code |= 1 << i;
        }

        let rgb: [number, number, number];
        if (code === 0) {
          rgb = bgRgb;
        } else {
          const pick = jewelled ? mixCode(code) : popcount(code) - 1;
          rgb = fgRgb[wrapIndex(pick + colorOffset, k)];
        }
        data[idx] = rgb[0];
        data[idx + 1] = rgb[1];
        data[idx + 2] = rgb[2];
        data[idx + 3] = 255;
        idx += 4;
      }
    }
    ctx.putImageData(img, 0, 0);

    // ── Carved edges, lotus bands and bhupura, per enclosure ────────────────
    // Rescale Huet's chain so the lotus/band/bhupura rings keep his relative
    // spacing while the triangle circle honours the coreRadius param.
    const ringAt = (huetFrac: number) =>
      coreR + ((huetFrac - RING_CORE) * (1 - coreR)) / (1 - RING_CORE);

    const lineColor = fgRgb[wrapIndex(colorOffset + 1, k)];
    const strokeStyle = `rgb(${lineColor[0]},${lineColor[1]},${lineColor[2]})`;
    const binduColor = fgRgb[wrapIndex(colorOffset + 2, k)];

    const cols = Math.ceil(width / tileSize) + 2;
    const rows = Math.ceil(height / tileSize) + 2;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const tx = col * tileSize + ox;
        const ty = row * tileSize + oy;
        if (tx > width || ty > height || tx + tileSize < 0 || ty + tileSize < 0) continue;

        ctx.save();
        ctx.translate(tx, ty);
        ctx.scale(tileSize, tileSize);
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = edgeWidth / tileSize;
        ctx.lineJoin = 'miter';

        if (edgeWidth > 0) {
          // All 27 edges of the nine triangles.
          for (let i = 0; i < TRI_COUNT; i++) {
            const bx = halfWidth[i] * coreR;
            const by = 0.5 - (baseY[i] - 0.5) * coreR;
            const ay = 0.5 - (apexY[i] - 0.5) * coreR;
            ctx.beginPath();
            ctx.moveTo(0.5 - bx, by);
            ctx.lineTo(0.5 + bx, by);
            ctx.lineTo(0.5, ay);
            ctx.closePath();
            ctx.stroke();
          }

          // Lotus bands: 8 then 16 petals, each an almond of two quadratics.
          drawPetalRing(ctx, innerPetals, ringAt(RING_CORE) * 0.5, ringAt(RING_PADMA8_OUT) * 0.5);
          drawPetalRing(
            ctx,
            innerPetals * 2,
            ringAt(RING_PADMA16_IN) * 0.5,
            ringAt(RING_PADMA16_OUT) * 0.5,
          );

          for (const circle of RING_CIRCLES) {
            ctx.beginPath();
            ctx.arc(0.5, 0.5, ringAt(circle) * 0.5, 0, Math.PI * 2);
            ctx.stroke();
          }

          drawBhupura(ctx, RING_BHUPURA.map((f) => ringAt(f) * 0.5), gateDepth);
        }

        // Bindu — the point the whole figure radiates from.
        ctx.fillStyle = `rgb(${binduColor[0]},${binduColor[1]},${binduColor[2]})`;
        ctx.beginPath();
        ctx.arc(0.5, 0.5 - (BINDU_Y - 0.5) * coreR, Math.max(0.006, 1.6 / tileSize), 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }
    }
  },
};

/**
 * One lotus band: `n` almond petals spanning the annulus r0..r1.
 *
 * Both of a petal's tips sit on the INNER circle, at the cusps it shares with
 * its two neighbours — so the band reads as a ring of scallops, which is what
 * Huet's own petal data describes (his 8-petal "tip" is at radius R1, angle
 * 22.5°, i.e. halfway between two petal centres). An outward quadratic bulges
 * to r1, an inward one returns along the inner circle.
 */
function drawPetalRing(
  ctx: CanvasRenderingContext2D,
  n: number,
  r0: number,
  r1: number,
): void {
  const half = Math.PI / n;
  const cosHalf = Math.cos(half);
  // A quadratic passes half way to its control point, so place each control at
  // the radius that lands the curve's midpoint exactly on r1 (resp. back on r0).
  const outerCtl = 2 * r1 - r0 * cosHalf;
  const innerCtl = r0 * (2 - cosHalf);
  for (let i = 0; i < n; i++) {
    const a = (i * Math.PI * 2) / n;
    const t0 = a - half;
    const t1 = a + half;
    const x0 = 0.5 + Math.cos(t0) * r0;
    const y0 = 0.5 + Math.sin(t0) * r0;
    const x1 = 0.5 + Math.cos(t1) * r0;
    const y1 = 0.5 + Math.sin(t1) * r0;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(0.5 + Math.cos(a) * outerCtl, 0.5 + Math.sin(a) * outerCtl, x1, y1);
    ctx.quadraticCurveTo(0.5 + Math.cos(a) * innerCtl, 0.5 + Math.sin(a) * innerCtl, x0, y0);
    ctx.closePath();
    ctx.stroke();
  }
}

/** Three nested square frames, each side notched with an outward T-gate. */
function drawBhupura(ctx: CanvasRenderingContext2D, halfWidths: number[], gateDepth: number): void {
  for (const h of halfWidths) {
    ctx.beginPath();
    ctx.rect(0.5 - h, 0.5 - h, h * 2, h * 2);
    ctx.stroke();
  }
  if (gateDepth <= 0) return;

  const inner = halfWidths[0];
  const outer = halfWidths[halfWidths.length - 1];
  const stem = gateDepth;
  for (let side = 0; side < 4; side++) {
    ctx.save();
    ctx.translate(0.5, 0.5);
    ctx.rotate((side * Math.PI) / 2);
    // The gate breaks through all three frames on the side now at +y.
    ctx.beginPath();
    ctx.rect(-stem, inner, stem * 2, outer - inner);
    ctx.stroke();
    // Crossbar — the lintel that makes it a T rather than a plain notch.
    ctx.beginPath();
    ctx.rect(-stem * 2.1, inner - stem * 0.85, stem * 4.2, stem * 0.85);
    ctx.stroke();
    ctx.restore();
  }
}
