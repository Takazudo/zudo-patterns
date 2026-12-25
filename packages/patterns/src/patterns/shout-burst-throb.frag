// =============================================================================
//   shout-burst-throb — jagged shout balloons throbbing/scaling (animated)
//   Fukidashi family, animated batch #8 (wobble emotion). Issue pgen#3234 / pgen#3226.
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `hash` chunk provides hash21() (bit-exact iqint1 twin used CPU-side too).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive (0.0/1.0 — gates the static byte-match branch).
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_throbPhase uniform.
//
//   VISUAL:
//     A lattice of star-burst "scream" balloons, each an OPEN outline (interior
//     stays at the background color). Every balloon throbs — its radius swells
//     and shrinks on a per-cell-phased sine. u_throbPhase scrolls the pulse.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). The
//     field is seed-INDEPENDENT (no u_seed here) and the outline is a hard
//     ink/no-ink test (|d| < halfWidth) — no mix() in the static branch — so
//     the float32 paths agree at the boundary.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   shout-burst-throb.ts). Listed in the same order as buildUniforms() returns.

// Balloon lattice density after granularity fold (cellScale * granularity).
uniform float u_cellScale;

// Pre-granularity cell scale, for the center-anchored granularity zoom.
uniform float u_baseCellScale;

// Number of big spikes around each burst balloon.
uniform float u_spikes;

// Spike-tip overshoot past the notches, fraction of base radius.
uniform float u_spikeLength;

// Outline half-width as a fraction of the (throbbed) radius.
uniform float u_lineWidth;

// Throb depth — peak radius swell as a fraction of base radius.
uniform float u_throbDepth;

// Already-modulated throb phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate().
uniform float u_throbPhase;

const float SB_TWO_PI = 6.28318530717958647692;

// Star-burst radius for a polar angle. Mirrors starRadius() in the .ts twin.
float sbStarRadius(float angle, float spikes, float spikeLen) {
  float c = cos(spikes * angle);
  float t = 0.5 + 0.5 * c;
  return 1.0 + spikeLen * t;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // ── Granularity Root Point — scale about the canvas CENTER ────────────────
  // Mirrors centeredCoord() in generators/_setup.ts float-for-float so the
  // u_modActive==0.0 static branch byte-matches the CPU twin. At granularity=1,
  // u_cellScale == u_baseCellScale and wp == uv * u_cellScale exactly.
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  // Integer cell id + local cell coordinate centered in [-0.5, 0.5].
  vec2 cellId = floor(wp);
  vec2 local = (wp - cellId) - 0.5;

  // Per-cell random in [0,1) — bit-exact hash21 twin (CPU uses _gpu-parity-hash).
  float cellHash = hash21(cellId);

  // Per-cell throb phase offset so neighbouring balloons pulse out of sync.
  float cellPhase = cellHash * SB_TWO_PI;
  float throbArg = u_throbPhase + cellPhase;
  float throb = 0.5 + 0.5 * sin(throbArg);

  float baseRadius = 0.32;
  float radius = baseRadius * (1.0 + u_throbDepth * throb);

  // Pixel polar coordinates within the cell.
  float dist = sqrt(local.x * local.x + local.y * local.y);
  float angle = atan(local.y, local.x);

  // Star-burst boundary radius at this angle, scaled by the throb radius.
  float sr = radius * sbStarRadius(angle, u_spikes, u_spikeLength);

  // Signed distance to the outline; ink when |d| < halfWidth.
  float d = dist - sr;
  float halfWidth = radius * u_lineWidth;

  // Bright outline color per cell from its hash (palette[1..7]).
  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ink/no-ink test, must match CPU generate() exactly.
    bool inked = abs(d) < halfWidth;
    rgb = inked ? bright : base;
  } else {
    // Animated branch — soft outline falloff for a smoother throbbing glow.
    float aa = halfWidth * 1.5;
    float edge = 1.0 - smoothstep(halfWidth - aa, halfWidth + aa, abs(d));
    rgb = mix(base, bright, clamp(edge, 0.0, 1.0));
  }

  outColor = vec4(rgb, 1.0);
}
