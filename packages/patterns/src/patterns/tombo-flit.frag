// =============================================================================
//   tombo-flit — Japanese dragonfly (tombo 蜻蛉) scatter with a darting flit
//   (animated)
//   Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_flit (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   dragonfly field, same hard floor() bucketing, no mix() in the static branch.

// Darting-flit phase: per-cell offset along the dragonfly's body axis.
uniform float u_flit;
// Dragonfly cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Slenderness of the body (length-to-width).
uniform float u_body;
// Wing span as a fraction of the cell.
uniform float u_wing;

const float TF_TWO_PI = 6.28318530717958647692;

// Cheap per-cell hash → [0,1).
float tfHash(vec2 c) {
  return fract(sin(dot(c, vec2(127.1, 311.7)) + u_seed * 53.0) * 43758.5453);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cellSize, 1.0);
  vec2 g = fragCoord / cs;
  vec2 cell = floor(g);
  vec2 f = fract(g) - 0.5;

  // Per-cell random for darting offset + palette index.
  float h = tfHash(cell);
  // Flit: each dragonfly darts back and forth around its cell centre. The
  // host-resolved u_flit phase plus a per-cell offset gives a scattered dart.
  float dart = sin((u_flit + h) * TF_TWO_PI);
  f.x -= dart * 0.22;
  f.y -= dart * 0.10;

  // Body: a slender vertical lozenge (abdomen).
  float body = length(vec2(f.x * u_body, f.y));
  // Wings: two horizontal bars crossing the thorax near the top.
  float wingY = abs(f.y + 0.12);
  float wingBar = max(abs(f.x) - u_wing, wingY * 3.0 - 0.12);
  // Combined silhouette membership (1 inside body or wings, else 0).
  float inBody = step(body, 0.18);
  float inWing = step(wingBar, 0.0);
  float silhouette = max(inBody, inWing);

  // Palette index: foreground colour per cell when inside, bg (0) otherwise.
  float fgIdx = 1.0 + mod(floor(h * 7.0), 7.0);
  float bandRaw = silhouette * fgIdx;
  float bucketF = floor(bandRaw);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(bandRaw));
  }

  outColor = vec4(rgb, 1.0);
}
