// =============================================================================
//   truchet-hue-drift — static Truchet arcs whose colors drift through the palette
//   Mazes, Truchet & Paths +8 (animated) — epic pgen#2956, sub pgen#2966 (basic-156)
// =============================================================================
//
//   User-source half. Loader prepends precision/uniforms/transform/hash/noise2d/
//   fbm/palette/helpers2 — DO NOT redeclare. patternFragCoord() from transform.
//
//   Standard uniforms available (from lib/uniforms.glsl, listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion via host-resolved u_hueDriftPhase. CPU/GPU parity:
//   u_modActive == 0.0 byte-matches CPU generate() (same hash, hard floor()).

uniform float u_cellScale;       // tiles across short edge = base * granularity
uniform float u_baseCellScale;   // pre-granularity scale (granularity-root)
uniform float u_hueDriftPhase;   // host-resolved palette drift offset (0 = static)
uniform float u_arcWidth;        // arc stroke half-thickness
uniform float u_driftSpread;     // spatial gradient of the drift across the field

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  vec2 uv = fragCoord / shortEdge;
  vec2 cc = (0.5 * u_resolution) / shortEdge;
  vec2 wp = (uv - cc) * u_cellScale + cc * u_baseCellScale;

  vec2 cell = floor(wp);
  vec2 f = fract(wp);

  // Quarter-arc Truchet geometry (stable; only the color drifts).
  float bit = step(0.5, hash21(cell + vec2(13.0, 5.0)));
  vec2 c0 = bit > 0.5 ? vec2(0.0, 0.0) : vec2(1.0, 0.0);
  vec2 c1 = bit > 0.5 ? vec2(1.0, 1.0) : vec2(0.0, 1.0);
  float d0 = abs(length(f - c0) - 0.5);
  float d1 = abs(length(f - c1) - 0.5);
  float d = min(d0, d1);
  float onArc = step(d, u_arcWidth);

  // Color drift: palette index advances with phase plus a spatial gradient so the
  // hue appears to flow across the field while the arcs hold still.
  float drift = u_hueDriftPhase + (cell.x + cell.y) * u_driftSpread + hash21(cell);
  float bucketF = floor(drift * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), onArc);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 arcRGB = mix(paletteRGB(i0), paletteRGB(i1), fract(drift * float(PALETTE_SIZE)));
    rgb = mix(paletteRGB(0), arcRGB, onArc);
  }

  outColor = vec4(rgb, 1.0);
}
