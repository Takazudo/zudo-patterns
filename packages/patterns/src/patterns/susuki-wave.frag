// =============================================================================
//   susuki-wave — Japanese pampas grass (薄) — tall blades bending in a wind
//   wave (animated)
//   Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_wave (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   blade centerline, hard in/out (no mix) in the static branch. The animated
//   branch may anti-alias the blade edge.

// Traveling wind-wave phase (host-resolved): sends the bend across the grass.
uniform float u_wave;
// Column spacing in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Blade width as a fraction of the column.
uniform float u_bladeWidth;
// Bend amplitude of the blades.
uniform float u_bend;

const float SW_TWO_PI = 6.28318530717958647692;

float sw_hash21(vec2 p) {
  return fract(sin(p.x * 127.1 + p.y * 311.7) * 43758.5453123);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float col = max(u_cellSize, 4.0);
  float halfW = u_bladeWidth * col * 0.5;
  float H = max(u_resolution.y, 1.0);

  // Height fraction from the ground (matches CPU 1 - y/height).
  float up = 1.0 - fragCoord.y / H;
  float tipLean = up * up;

  float ci = floor(fragCoord.x / col);
  float h = sw_hash21(vec2(ci, 0.0));
  float phase = ci * 0.6 + h * SW_TWO_PI;
  float bendShift = u_bend * col * 1.8 * tipLean * sin(phase + u_wave * SW_TWO_PI);
  float center = (ci + 0.5) * col + bendShift;
  float dxc = abs(fragCoord.x - center);
  // Signed margin: <0 means on the blade.
  float margin = dxc - halfW;

  int bucket = 1 + int(mod(floor(h * float(PALETTE_SIZE - 1)), float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
  vec3 bladeRgb = paletteRGB(bucket);
  vec3 bgRgb = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard in/out test, must match CPU generate() exactly.
    rgb = (margin < 0.0) ? bladeRgb : bgRgb;
  } else {
    // Animated branch — anti-alias the blade edge for smoother bending.
    float aa = fwidth(margin) + 1e-4;
    float t = smoothstep(0.0, -aa, margin);
    rgb = mix(bgRgb, bladeRgb, t);
  }

  outColor = vec4(rgb, 1.0);
}
