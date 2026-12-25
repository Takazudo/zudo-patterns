/**
 * Grid-bucket spatial index over N free-floating seed points (pgen#2366).
 *
 * Replaces the O(W×H×N) per-pixel brute-force nearest-seed scans in
 * voronoi/crystal with an exact expanding-ring search over uniform grid
 * buckets (the bucket-the-existing-seeds variant of worley.ts's
 * one-seed-per-cell grid). EXACTNESS IS THE CONTRACT: for any query the
 * results — including index tie-breaking on equal distances — are
 * bit-identical to scanning all seeds in index order, so rendered pixels
 * are unchanged (same seed = same pixels, the product determinism rule).
 *
 * How exactness is guaranteed: seeds are hashed into cells of side
 * `cellSize`; cell (bx, by) spans [bx·s, (bx+1)·s) × [by·s, (by+1)·s).
 * The query scans cells in expanding Chebyshev rings around the query
 * point's cell. After finishing ring r, every unsearched seed lies outside
 * the square [(cx−r)·s, (cx+r+1)·s) × [(cy−r)·s, (cy+r+1)·s), so its
 * distance is ≥ the distance d from the query point to that square's
 * boundary. The search only stops when the tracked distance is STRICTLY
 * below d² — a seed exactly on the boundary therefore cannot tie or beat
 * any tracked result, which keeps index tie-breaks exact.
 *
 * Precondition: all seeds must lie inside [0, width) × [0, height)
 * (voronoi/crystal generate them as rand()·width / rand()·height). The
 * bucket clamp below is a pure safety net; an out-of-range seed would not
 * crash but would void the exactness guarantee for queries near it.
 */

export interface SeedGrid {
  xs: Float64Array;
  ys: Float64Array;
  cellSize: number;
  cols: number;
  rows: number;
  /** CSR offsets: bucket b holds bucketSeeds[bucketStart[b] .. bucketStart[b+1]) */
  bucketStart: Int32Array;
  /** Seed indices grouped by bucket, ascending within each bucket */
  bucketSeeds: Int32Array;
}

export interface TwoNearestResult {
  /** Index of the nearest seed; lowest index wins exact-distance ties. −1 when the grid is empty. */
  index: number;
  /** Squared distance to the nearest seed (Infinity when the grid is empty). */
  dist1Sq: number;
  /** Squared distance to the second-nearest seed, multiset semantics: equals dist1Sq when two seeds tie for nearest. */
  dist2Sq: number;
}

export function buildSeedGrid(
  xs: Float64Array,
  ys: Float64Array,
  width: number,
  height: number,
): SeedGrid {
  const count = xs.length;
  // ~1 seed per cell on average ≈ expected nearest-neighbor spacing, so the
  // typical query resolves within the first ring or two.
  const cellSize = Math.max(4, Math.sqrt((width * height) / Math.max(1, count)));
  const cols = Math.max(1, Math.ceil(width / cellSize));
  const rows = Math.max(1, Math.ceil(height / cellSize));
  const numBuckets = cols * rows;

  const bucketOf = new Int32Array(count);
  const bucketStart = new Int32Array(numBuckets + 1);
  for (let i = 0; i < count; i++) {
    let bx = Math.floor(xs[i] / cellSize);
    let by = Math.floor(ys[i] / cellSize);
    if (bx < 0) bx = 0;
    else if (bx >= cols) bx = cols - 1;
    if (by < 0) by = 0;
    else if (by >= rows) by = rows - 1;
    const b = by * cols + bx;
    bucketOf[i] = b;
    bucketStart[b + 1]++;
  }
  for (let b = 0; b < numBuckets; b++) {
    bucketStart[b + 1] += bucketStart[b];
  }

  const bucketSeeds = new Int32Array(count);
  const cursor = bucketStart.slice(0, numBuckets);
  for (let i = 0; i < count; i++) {
    bucketSeeds[cursor[bucketOf[i]]++] = i;
  }

  return { xs, ys, cellSize, cols, rows, bucketStart, bucketSeeds };
}

/**
 * Exact two-nearest query (voronoi needs F1 AND F2 for its border test).
 * Mutates `out` instead of allocating — callers reuse one result object
 * across the W×H pixel loop.
 *
 * Replicates the brute-force two-min scan exactly: dist1Sq/dist2Sq are the
 * two smallest squared distances of the multiset, and index is the LOWEST
 * seed index attaining dist1Sq (brute force iterates in index order with a
 * strict `<`, so the first = lowest-index achiever wins ties).
 */
export function findTwoNearestSeeds(
  grid: SeedGrid,
  x: number,
  y: number,
  out: TwoNearestResult,
): void {
  const { xs, ys, cellSize, cols, rows, bucketStart, bucketSeeds } = grid;

  let cx = Math.floor(x / cellSize);
  if (cx < 0) cx = 0;
  else if (cx >= cols) cx = cols - 1;
  let cy = Math.floor(y / cellSize);
  if (cy < 0) cy = 0;
  else if (cy >= rows) cy = rows - 1;

  let best = Infinity;
  let second = Infinity;
  let bestIdx = -1;

  const maxRing = Math.max(cx, cols - 1 - cx, cy, rows - 1 - cy);

  for (let r = 0; r <= maxRing; r++) {
    const gyMin = cy - r < 0 ? 0 : cy - r;
    const gyMax = cy + r >= rows ? rows - 1 : cy + r;
    for (let gy = gyMin; gy <= gyMax; gy++) {
      const rowBase = gy * cols;
      const isEdgeRow = gy === cy - r || gy === cy + r;
      // Edge rows (and the r=0 single cell) scan their full horizontal span;
      // interior rows step directly between the left and right ring columns.
      let gxA: number;
      let gxB: number;
      let gxStep: number;
      if (r === 0 || isEdgeRow) {
        gxA = cx - r < 0 ? 0 : cx - r;
        gxB = cx + r >= cols ? cols - 1 : cx + r;
        gxStep = 1;
      } else {
        gxA = cx - r;
        gxB = cx + r;
        gxStep = 2 * r;
      }
      for (let gx = gxA; gx <= gxB; gx += gxStep) {
        if (gx < 0 || gx >= cols) continue;
        const b = rowBase + gx;
        const end = bucketStart[b + 1];
        for (let k = bucketStart[b]; k < end; k++) {
          const i = bucketSeeds[k];
          const dx = x - xs[i];
          const dy = y - ys[i];
          const dSq = dx * dx + dy * dy;
          if (dSq < best) {
            second = best;
            best = dSq;
            bestIdx = i;
          } else if (dSq === best) {
            if (i < bestIdx) bestIdx = i;
            if (dSq < second) second = dSq;
          } else if (dSq < second) {
            second = dSq;
          }
        }
      }
    }

    // Stop only when the second-nearest found so far is STRICTLY closer than
    // any point outside the searched square could be (see module comment).
    // ε-margin: bucket assignment (floor(x/s)) and this bound each round
    // through a handful of IEEE ops, so a seed can sit sub-ulp outside its
    // nominal cell; shrinking the stop radius by a fixed 1e-7px makes
    // "never stop one seed too early" provable. The margin can only cause
    // (rare, harmless) extra scanning — scanning a superset never changes
    // the two-min result, so exactness is preserved, never weakened.
    const dLeft = x - (cx - r) * cellSize;
    const dRight = (cx + r + 1) * cellSize - x;
    const dTop = y - (cy - r) * cellSize;
    const dBottom = (cy + r + 1) * cellSize - y;
    let d = dLeft < dRight ? dLeft : dRight;
    if (dTop < d) d = dTop;
    if (dBottom < d) d = dBottom;
    const dSafe = d - 1e-7;
    if (dSafe > 0 && second < dSafe * dSafe) break;
  }

  out.index = bestIdx;
  out.dist1Sq = best;
  out.dist2Sq = second;
}

/**
 * Exact nearest-seed query (crystal only needs the cell index).
 * Returns the LOWEST seed index attaining the minimum distance, matching
 * the brute-force strict-`<` scan in index order. −1 when the grid is empty.
 */
export function findNearestSeed(grid: SeedGrid, x: number, y: number): number {
  const { xs, ys, cellSize, cols, rows, bucketStart, bucketSeeds } = grid;

  let cx = Math.floor(x / cellSize);
  if (cx < 0) cx = 0;
  else if (cx >= cols) cx = cols - 1;
  let cy = Math.floor(y / cellSize);
  if (cy < 0) cy = 0;
  else if (cy >= rows) cy = rows - 1;

  let best = Infinity;
  let bestIdx = -1;

  const maxRing = Math.max(cx, cols - 1 - cx, cy, rows - 1 - cy);

  for (let r = 0; r <= maxRing; r++) {
    const gyMin = cy - r < 0 ? 0 : cy - r;
    const gyMax = cy + r >= rows ? rows - 1 : cy + r;
    for (let gy = gyMin; gy <= gyMax; gy++) {
      const rowBase = gy * cols;
      const isEdgeRow = gy === cy - r || gy === cy + r;
      let gxA: number;
      let gxB: number;
      let gxStep: number;
      if (r === 0 || isEdgeRow) {
        gxA = cx - r < 0 ? 0 : cx - r;
        gxB = cx + r >= cols ? cols - 1 : cx + r;
        gxStep = 1;
      } else {
        gxA = cx - r;
        gxB = cx + r;
        gxStep = 2 * r;
      }
      for (let gx = gxA; gx <= gxB; gx += gxStep) {
        if (gx < 0 || gx >= cols) continue;
        const b = rowBase + gx;
        const end = bucketStart[b + 1];
        for (let k = bucketStart[b]; k < end; k++) {
          const i = bucketSeeds[k];
          const dx = x - xs[i];
          const dy = y - ys[i];
          const dSq = dx * dx + dy * dy;
          if (dSq < best || (dSq === best && i < bestIdx)) {
            best = dSq;
            bestIdx = i;
          }
        }
      }
    }

    // Same strict bound + ε-margin as findTwoNearestSeeds (see comment there).
    const dLeft = x - (cx - r) * cellSize;
    const dRight = (cx + r + 1) * cellSize - x;
    const dTop = y - (cy - r) * cellSize;
    const dBottom = (cy + r + 1) * cellSize - y;
    let d = dLeft < dRight ? dLeft : dRight;
    if (dTop < d) d = dTop;
    if (dBottom < d) d = dBottom;
    const dSafe = d - 1e-7;
    if (dSafe > 0 && best < dSafe * dSafe) break;
  }

  return bestIdx;
}
