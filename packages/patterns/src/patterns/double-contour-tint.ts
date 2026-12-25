import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, hexToRgb, lighten, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

interface Pt {
  x: number;
  y: number;
}

const paramDefs: ParamDef[] = [
  // Every slider is seed-randomized across its FULL range (pgen#3468), so these bounds — not
  // the defaults — are what the pattern actually looks like. The ceiling is deliberately
  // low: the watercolour effect needs a large enclosed area per cell to flood, and a
  // field of small crowded cells kills it outright.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 8, max: 30, step: 1, defaultValue: 14 },
  // Contour width as a FRACTION of cell pitch, not pixels: the juxtaposed pair has to
  // stay legible at 64x64 and at 1200x1200 alike, and the inward offset below is derived
  // from it — a pixel width would fold small cells inside out.
  { type: 'slider', key: 'contourWidth', label: 'Contour Width', min: 0.04, max: 0.12, step: 0.005, defaultValue: 0.06 },
  { type: 'slider', key: 'wobbleAmp', label: 'Edge Wobble', min: 0.02, max: 0.28, step: 0.01, defaultValue: 0.14 },
  { type: 'slider', key: 'wobbleCycles', label: 'Wobble Cycles', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'cellGap', label: 'Ground Gap', min: 0.06, max: 0.28, step: 0.01, defaultValue: 0.12 },
  // "A few cells reversed" is the concept — enough to show the flip in the same image,
  // not so many that neither reading dominates.
  { type: 'slider', key: 'reverseChance', label: 'Reversed Cells', min: 0.05, max: 0.3, step: 0.01, defaultValue: 0.15 },
  // Narrower than the canonical 0.2–5. Granularity is itself seed-randomized (pgen#3474) and
  // enters the cell count squared, so the canonical range would swing the count 25x and
  // hand roughly half of all seeds a field of cells too small for a tint to flood — which
  // is the entire pattern. 0.6–1.8 is still a 9x count swing, plainly visible on the slider.
  granularityParam({ min: 0.6, max: 1.8 }),
];

/** Clip `poly` to the half-plane of points at least as close to A as to B. */
function clipToBisector(poly: Pt[], ax: number, ay: number, bx: number, by: number): Pt[] {
  const dx = bx - ax;
  const dy = by - ay;
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const out: Pt[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    // f < 0 => strictly on A's side of the perpendicular bisector of AB.
    const fp = (p.x - mx) * dx + (p.y - my) * dy;
    const fq = (q.x - mx) * dx + (q.y - my) * dy;
    if (fp <= 0) out.push(p);
    if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) {
      const t = fp / (fp - fq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out;
}

/** Area-weighted centroid, falling back to the vertex mean on a degenerate polygon. */
function polyCentroid(poly: Pt[]): Pt {
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const cross = p.x * q.y - q.x * p.y;
    a2 += cross;
    cx += (p.x + q.x) * cross;
    cy += (p.y + q.y) * cross;
  }
  if (Math.abs(a2) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  return { x: cx / (3 * a2), y: cy / (3 * a2) };
}

/** Resample a closed polygon boundary into `count` points at equal arc-length steps. */
function resampleRing(poly: Pt[], count: number): { ring: Pt[]; perimeter: number } {
  const n = poly.length;
  const segLen: number[] = [];
  let perimeter = 0;
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    segLen.push(len);
    perimeter += len;
  }
  const ring: Pt[] = [];
  const step = perimeter / count;
  let segIdx = 0;
  let segStart = 0;
  for (let i = 0; i < count; i++) {
    const target = i * step;
    while (segIdx < n - 1 && segStart + segLen[segIdx] < target) {
      segStart += segLen[segIdx];
      segIdx++;
    }
    const p = poly[segIdx];
    const q = poly[(segIdx + 1) % n];
    const len = segLen[segIdx] || 1;
    const t = Math.min(1, Math.max(0, (target - segStart) / len));
    ring.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  }
  return { ring, perimeter };
}

/**
 * Unit outward normal at each ring point, taken from the chord between its two
 * neighbours — on a straight run that IS the edge normal, and across a corner it is
 * the angle bisector. Orientation is resolved against the centroid, so the result is
 * independent of the polygon's winding.
 */
function ringNormals(ring: Pt[], cx: number, cy: number): Pt[] {
  const n = ring.length;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[(i - 1 + n) % n];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const tx = (b.x - a.x) / len;
    const ty = (b.y - a.y) / len;
    let nx = -ty;
    let ny = tx;
    if (nx * (ring[i].x - cx) + ny * (ring[i].y - cy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    out.push({ x: nx, y: ny });
  }
  return out;
}

/** Trace a closed curve through `ring` with quadratics anchored on successive midpoints. */
function traceSmoothRing(ctx: CanvasRenderingContext2D, ring: Pt[]): void {
  const n = ring.length;
  ctx.beginPath();
  ctx.moveTo((ring[n - 1].x + ring[0].x) / 2, (ring[n - 1].y + ring[0].y) / 2);
  for (let i = 0; i < n; i++) {
    const cur = ring[i];
    const nxt = ring[(i + 1) % n];
    ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + nxt.x) / 2, (cur.y + nxt.y) / 2);
  }
  ctx.closePath();
}

function luma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Double-Contour Tint — Pinna's watercolour effect.
 *
 * Amoeboid cells on bare ground, each outlined by a juxtaposed PAIR of flush contours:
 * a dark chromatic line hugged on its inside by a lighter warm one. Nothing inside a
 * cell is ever painted, yet the enclosed ground appears flooded with a soft tint of the
 * inner line's hue and the cell lifts off the page as a solid object. Cells drawn with
 * the pairing reversed (light outside) collapse back into ground, so both readings sit
 * in the same image.
 *
 * The asymmetry of the pair is the whole mechanism: no blur, no gradient, no alpha, no
 * fill. Palette roles are assigned by luminance so the dark/light polarity survives any
 * colour scheme.
 */
// scheme-mode: semantic — bg is the bare ground; contour pairs drawn from the fg pool
export const doubleContourTint: PatternGenerator = {
  name: 'double-contour-tint',
  displayName: 'Double-Contour Tint',
  description:
    'Wiggly outlined cells on bare ground, each ringed by a dark line hugged by a lighter one, so the unpainted interiors appear flooded with colour',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const contourWidth = getParam(options, paramDefs, 'contourWidth');
    const wobbleAmp = getParam(options, paramDefs, 'wobbleAmp');
    const wobbleCycles = Math.round(getParam(options, paramDefs, 'wobbleCycles'));
    const cellGap = getParam(options, paramDefs, 'cellGap');
    const reverseChance = getParam(options, paramDefs, 'reverseChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Count-based granularity: more cells => each one smaller. The floor keeps a field of
    // cells on screen rather than two or three shapes read as abstract thick lines.
    const numCells = Math.max(9, Math.min(1500, Math.round(cellCount * granularity * granularity)));
    const cell = Math.sqrt((width * height) / numCells);

    // Split the fg pool by luminance so the pair always has real dark/light polarity —
    // that polarity, not any particular hue, is what drives the illusion. Within each
    // half, order by the quality Pinna's stimulus wants: chroma for the dark outer line,
    // warmth for the light inner one.
    const byLuma = [...fgColors].sort((a, b) => luma(a) - luma(b));
    // A two-colour scheme leaves exactly ONE foreground — palettes are variable-length,
    // see two-color-render.test.ts. Splitting a single colour by luminance hands both
    // contours the same value: the pair merges into one thick line, reverseChance stops
    // doing anything, and the effect is gone. Synthesize the polarity from that colour.
    const pool =
      byLuma.length < 2 ? [darken(byLuma[0], 0.35), lighten(byLuma[0], 0.5)] : byLuma;
    const half = Math.max(1, Math.floor(pool.length / 2));
    const darkPool = pool.slice(0, half).sort((a, b) => {
      const [ar, ag, ab] = hexToRgb(a);
      const [br, bg, bb] = hexToRgb(b);
      return rgbToHsl(br, bg, bb).s - rgbToHsl(ar, ag, ab).s;
    });
    const lightPool = pool.slice(pool.length - half).sort((a, b) => {
      const [ar, , ab] = hexToRgb(a);
      const [br, , bb] = hexToRgb(b);
      return br - bb - (ar - ab);
    });

    // Poisson-ish seeds: one jittered sample per grid cell keeps a minimum spacing, so
    // the cells come out evenly sized and blobby rather than splintered. Centre-rooted
    // so growing granularity multiplies cells symmetrically about the canvas centre.
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const gw = Math.ceil(width / cell) + 4;
    const gh = Math.ceil(height / cell) + 4;
    const seedX = new Float64Array(gw * gh);
    const seedY = new Float64Array(gw * gh);
    const jitter = 0.38;
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const i = gy * gw + gx;
        seedX[i] = (gx - 2 + 0.5 + (rand() * 2 - 1) * jitter) * cell + ox;
        seedY[i] = (gy - 2 + 0.5 + (rand() * 2 - 1) * jitter) * cell + oy;
      }
    }

    const w = Math.max(0.6, cell * contourWidth);
    // Offset the inner contour by slightly LESS than a full line width so the two
    // strokes overlap a hair. At exactly `w` they abut and leave an anti-aliased
    // hairline of ground between them, which breaks the juxtaposition the effect needs.
    const innerOffset = w * 0.92;

    const bx0 = -2.5 * cell;
    const by0 = -2.5 * cell;
    const bx1 = width + 2.5 * cell;
    const by1 = height + 2.5 * cell;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = w;

    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        // Drawn unconditionally, before any skip, so the stream stays a pure function
        // of the grid dimensions.
        const darkPick = rand();
        const lightPick = rand();
        const reversePick = rand();
        const ampPick = rand();
        const phasePick = rand();
        const cyclePick = rand();

        const i = gy * gw + gx;
        const sx = seedX[i];
        const sy = seedY[i];
        if (sx < -cell || sx > width + cell || sy < -cell || sy > height + cell) continue;

        let poly: Pt[] = [
          { x: bx0, y: by0 },
          { x: bx1, y: by0 },
          { x: bx1, y: by1 },
          { x: bx0, y: by1 },
        ];
        // A jittered-grid seed never has a Voronoi neighbour more than 2 grid steps
        // away (jitter <= 0.5 cell), so the 5x5 neighbourhood is an exact partition.
        for (let ny = gy - 2; ny <= gy + 2 && poly.length >= 3; ny++) {
          if (ny < 0 || ny >= gh) continue;
          for (let nx = gx - 2; nx <= gx + 2; nx++) {
            if (nx < 0 || nx >= gw || (nx === gx && ny === gy)) continue;
            const j = ny * gw + nx;
            poly = clipToBisector(poly, sx, sy, seedX[j], seedY[j]);
            if (poly.length < 3) break;
          }
        }
        if (poly.length < 3) continue;

        const c = polyCentroid(poly);
        const shrunk = poly.map((p) => ({
          x: c.x + (p.x - c.x) * (1 - cellGap),
          y: c.y + (p.y - c.y) * (1 - cellGap),
        }));

        const ringCount = Math.max(36, Math.min(200, shrunk.length * 12));
        const { ring, perimeter } = resampleRing(shrunk, ringCount);
        if (perimeter < w * 6) continue;

        const norms = ringNormals(ring, c.x, c.y);
        // An INTEGER cycle count is what lets the wave close on itself: the boundary is
        // parameterised by arc length over the whole ring, so a non-integer count would
        // leave a step where the ring meets its own start.
        const cycles = Math.max(2, Math.round(2 + cyclePick * (wobbleCycles - 2)));
        // Keep the wave shallow against its own wavelength, otherwise the contour folds
        // through itself and the inward offset inverts — and well before that it stops
        // reading as an amoeba and starts reading as a starfish.
        const maxAmp = perimeter / cycles / 9;
        const amp = Math.min(maxAmp, cell * 0.5 * wobbleAmp * (0.6 + 0.8 * ampPick));
        const phase = phasePick * TAU;

        const outer = ring.map((p, k) => {
          const d = amp * Math.sin(phase + (k / ringCount) * cycles * TAU);
          return { x: p.x + norms[k].x * d, y: p.y + norms[k].y * d };
        });
        const outerNorms = ringNormals(outer, c.x, c.y);
        const inner = outer.map((p, k) => ({
          x: p.x - outerNorms[k].x * innerOffset,
          y: p.y - outerNorms[k].y * innerOffset,
        }));

        // Bias each pick toward the front of its pool, where the most chromatic dark and
        // the warmest light sit — the canonical purple-outside/orange-inside pairing
        // dominates while neighbouring cells still vary.
        const darkColor = darkPool[Math.min(darkPool.length - 1, Math.floor(darkPick * darkPick * darkPool.length))];
        const lightColor = lightPool[Math.min(lightPool.length - 1, Math.floor(lightPick * lightPick * lightPool.length))];
        const reversed = reversePick < reverseChance;

        ctx.strokeStyle = reversed ? lightColor : darkColor;
        traceSmoothRing(ctx, outer);
        ctx.stroke();

        ctx.strokeStyle = reversed ? darkColor : lightColor;
        traceSmoothRing(ctx, inner);
        ctx.stroke();
      }
    }
  },
};
