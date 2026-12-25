// =============================================================================
//   momiji-drift — Japanese maple leaves (紅葉) drifting and rotating (animated)
//   Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_drift (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   cell hash, same five-lobed shape test, hard in/out (no mix) in the static
//   branch. The animated branch may soften the leaf edge with smoothstep.

// Downstream drift phase (host-resolved): slides + spins the leaf field.
uniform float u_drift;
// Cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Leaf size as a fraction of the cell.
uniform float u_leafSize;

const float MD_TWO_PI = 6.28318530717958647692;

// Hash a cell coord to [0,1) — mirrors the CPU hash21().
float md_hash21(vec2 p) {
  return fract(sin(p.x * 127.1 + p.y * 311.7) * 43758.5453123);
}

// Signed margin of the five-lobed maple silhouette: r - lobe. <0 means inside.
// Mirrors the CPU momijiShape() boundary (lobe radius).
float md_margin(vec2 lp) {
  float r = length(lp);
  if (r < 0.001) return -1.0;
  float a = atan(lp.y, lp.x);
  float lobe = 0.55 + 0.45 * abs(cos((a * 5.0) / 2.0));
  return r - lobe;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cell = max(u_cellSize, 4.0);
  float halfLeaf = u_leafSize * cell * 0.5;

  // Drift slides the field diagonally by one cell over a loop.
  float driftX = u_drift * cell;
  float driftY = u_drift * cell;
  vec2 p = fragCoord + vec2(driftX, driftY);

  vec2 c = floor(p / cell);
  vec2 lraw = p - (c + 0.5) * cell;

  float h = md_hash21(c);
  float rot = h * MD_TWO_PI + u_drift * MD_TWO_PI;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 lp = vec2(lraw.x * cs - lraw.y * sn, lraw.x * sn + lraw.y * cs) / halfLeaf;

  float margin = md_margin(lp);

  // Leaf color bucket: palette[1..7] by cell hash (mirror CPU).
  int bucket = 1 + int(mod(floor(h * float(PALETTE_SIZE - 1)), float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
  vec3 leafRgb = paletteRGB(bucket);
  vec3 bgRgb = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard in/out test, must match CPU generate() exactly.
    rgb = (margin < 0.0) ? leafRgb : bgRgb;
  } else {
    // Animated branch — soften the leaf edge for smoother tumbling.
    float aa = fwidth(margin) + 1e-4;
    float t = smoothstep(0.0, -aa, margin); // 1 inside, 0 outside
    rgb = mix(bgRgb, leafRgb, t);
  }

  outColor = vec4(rgb, 1.0);
}
