// =============================================================================
//   tsuta-creep — Japanese ivy (蔦) — heart-shaped creeping leaves (animated)
//   Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_creep (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   cell hash, same heart-curve test, hard in/out (no mix) in the static branch.
//   The animated branch may anti-alias the leaf edge.

// Creep phase (host-resolved): advances leaves along the stem direction.
uniform float u_creep;
// Cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Leaf size as a fraction of the cell.
uniform float u_leafSize;

float tc_hash21(vec2 p) {
  return fract(sin(p.x * 127.1 + p.y * 311.7) * 43758.5453123);
}

// Heart-curve implicit value; <0 means inside (cordate ivy leaf).
// Mirrors CPU tsutaHeart(): (x^2+y^2-1)^3 - x^2 y^3, with y flipped.
float tc_heart(vec2 lp) {
  float x = lp.x;
  float y = -lp.y;
  float a = x * x + y * y - 1.0;
  return a * a * a - x * x * y * y * y;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cell = max(u_cellSize, 6.0);
  float halfLeaf = u_leafSize * cell * 0.5;

  // Creep advances leaves diagonally (stem direction) by one cell per loop.
  float creepX = u_creep * cell;
  float creepY = u_creep * cell * 0.5;
  vec2 p = fragCoord + vec2(creepX, creepY);

  vec2 c = floor(p / cell);
  float h = tc_hash21(c);

  // Staggered rows via GLSL mod() (matches CPU's non-negative parity).
  float rowParity = mod(c.y, 2.0);
  float stagger = (rowParity < 0.5 ? 0.0 : 0.5) * cell;
  vec2 lraw = vec2(
    p.x - ((c.x + 0.5) * cell + stagger),
    p.y - (c.y + 0.5) * cell
  );

  float rot = (h - 0.5) * 1.2;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 lp = vec2(lraw.x * cs - lraw.y * sn, lraw.x * sn + lraw.y * cs) / halfLeaf;

  float heart = tc_heart(lp);

  int bucket = 1 + int(mod(floor(h * float(PALETTE_SIZE - 1)), float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
  vec3 leafRgb = paletteRGB(bucket);
  vec3 bgRgb = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard in/out test, must match CPU generate() exactly.
    rgb = (heart < 0.0) ? leafRgb : bgRgb;
  } else {
    // Animated branch — anti-alias the leaf edge for smoother creeping.
    float aa = fwidth(heart) + 1e-4;
    float t = smoothstep(0.0, -aa, heart);
    rgb = mix(bgRgb, leafRgb, t);
  }

  outColor = vec4(rgb, 1.0);
}
