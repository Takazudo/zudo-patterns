// =============================================================================
//   truchet-river-flow — Truchet quarter-arc tiles with a flowing current band
//   Mazes, Truchet & Paths +8 (animated) — epic pgen#2956, sub pgen#2966 (basic-156)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2). DO NOT redeclare them. patternFragCoord() comes from the
//   transform chunk.
//
//   Standard uniforms available (from lib/uniforms.glsl, listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_riverFlowPhase. The host
//   runs resolveModulatedParams BEFORE buildUniforms, so the uniform already
//   holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must byte-match the
//   CPU generate() output — same hash, same hard floor() band bucketing.

// Per-pattern uniforms (bound by buildUniforms() in truchet-river-flow.ts).
uniform float u_cellScale;       // tiles across the short edge = base * granularity
uniform float u_baseCellScale;   // pre-granularity cell scale (granularity-root)
uniform float u_riverFlowPhase;  // host-resolved flow offset along the arc (0 = static)
uniform float u_arcWidth;        // band thickness of the current along the arc
uniform float u_bandCount;       // palette bands swept along the current

const float TRF_TWO_PI = 6.28318530717958647692;

// Per-tile orientation bit from a stable integer hash (mirrors CPU hash).
float tileBit(vec2 cell) {
  float h = hash21(cell + vec2(11.0, 23.0));
  return step(0.5, h);
}

// Distance from a point to the nearer quarter-arc center, plus an along-arc
// parameter in [0,1) used to flow the current. Returns vec2(dist01, along01).
vec2 arcCoord(vec2 f, float bit) {
  // bit selects which diagonal pair of corners host the two quarter arcs.
  vec2 c0 = bit > 0.5 ? vec2(0.0, 0.0) : vec2(1.0, 0.0);
  vec2 c1 = bit > 0.5 ? vec2(1.0, 1.0) : vec2(0.0, 1.0);
  float d0 = length(f - c0);
  float d1 = length(f - c1);
  // Nearer arc.
  vec2 c = d0 < d1 ? c0 : c1;
  float d = min(d0, d1);
  // Radial distance from the arc centerline (radius 0.5).
  float dist = abs(d - 0.5) * 2.0;
  // Angle around the chosen corner → along-arc 0..1 over the quarter sweep.
  vec2 rel = f - c;
  float ang = atan(abs(rel.y), abs(rel.x)) / (TRF_TWO_PI * 0.25);
  return vec2(clamp(dist, 0.0, 1.0), fract(ang));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Granularity-root: anchor the scale about the canvas center.
  vec2 uv = fragCoord / shortEdge;
  vec2 cc = (0.5 * u_resolution) / shortEdge;
  vec2 wp = (uv - cc) * u_cellScale + cc * u_baseCellScale;

  vec2 cell = floor(wp);
  vec2 f = fract(wp);

  float bit = tileBit(cell);
  vec2 ac = arcCoord(f, bit);
  float dist = ac.x;
  float along = ac.y;

  // Flow the current along the arc; the band coordinate sweeps palette bands.
  float flow = along + u_riverFlowPhase;
  float band = flow * u_bandCount + hash21(cell) * float(PALETTE_SIZE);
  float bucketF = floor(band);

  // The arc stroke: inside arcWidth = current, outside = background bands.
  float onArc = step(dist, u_arcWidth);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    vec3 arcRGB = paletteRGB(bucket);
    vec3 bgRGB = paletteRGB(0);
    rgb = mix(bgRGB, arcRGB, onArc);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 arcRGB = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
    vec3 bgRGB = paletteRGB(0);
    rgb = mix(bgRGB, arcRGB, onArc);
  }

  outColor = vec4(rgb, 1.0);
}
