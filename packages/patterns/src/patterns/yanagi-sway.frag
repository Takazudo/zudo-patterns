// =============================================================================
//   yanagi-sway — Japanese willow (柳) — long drooping strands swaying (animated)
//   Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_sway (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   strand centerline, hard in/out (no mix) in the static branch. The animated
//   branch may anti-alias the strand edge.

// Lateral sway phase (host-resolved): shifts strands sideways, more at the tip.
uniform float u_sway;
// Column spacing in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Strand width as a fraction of the column.
uniform float u_strandWidth;
// Intrinsic curl amplitude of the hanging strands.
uniform float u_curl;

const float YS_TWO_PI = 6.28318530717958647692;

float ys_hash21(vec2 p) {
  return fract(sin(p.x * 127.1 + p.y * 311.7) * 43758.5453123);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float col = max(u_cellSize, 6.0);
  float halfW = u_strandWidth * col * 0.5;

  // Depth fraction from the top (matches CPU y / height).
  float depth = fragCoord.y / max(u_resolution.y, 1.0);
  float swayShift = u_sway * col * 0.9 * depth;

  float ci = floor(fragCoord.x / col);
  float h = ys_hash21(vec2(ci, 0.0));
  float center = (ci + 0.5) * col
                 + u_curl * col * 0.5 * sin(depth * YS_TWO_PI + h * YS_TWO_PI)
                 + swayShift;
  float dxc = abs(fragCoord.x - center);
  // Signed margin: <0 means on the strand.
  float margin = dxc - halfW;

  int bucket = 1 + int(mod(floor(h * float(PALETTE_SIZE - 1)), float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
  vec3 strandRgb = paletteRGB(bucket);
  vec3 bgRgb = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard in/out test, must match CPU generate() exactly.
    rgb = (margin < 0.0) ? strandRgb : bgRgb;
  } else {
    // Animated branch — anti-alias the strand edge for smoother swaying.
    float aa = fwidth(margin) + 1e-4;
    float t = smoothstep(0.0, -aa, margin);
    rgb = mix(bgRgb, strandRgb, t);
  }

  outColor = vec4(rgb, 1.0);
}
