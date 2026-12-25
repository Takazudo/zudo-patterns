// =============================================================================
//   labyrinth-tide-ring — concentric labyrinth rings that breathe like a tide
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
//   NO TIME MATH — motion via host-resolved u_tideRingPhase. CPU/GPU parity:
//   u_modActive == 0.0 byte-matches CPU generate() (same polar math, hard floor()).

uniform float u_ringScale;       // ring count = base * granularity (radial scale,
                                 // already center-rooted so no base-scale uniform)
uniform float u_tideRingPhase;   // host-resolved ring breath offset (0 = static)
uniform float u_ringWidth;       // ring stroke fraction (wall vs gap)
uniform float u_swirl;           // angular labyrinth swirl per ring

const float LTR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Centered, short edge → 1 unit. Granularity-root: scale radius about center.
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  float r = length(p);
  float ang = atan(p.y, p.x);

  // Ring coordinate: radius scaled by ring count (granularity folded), plus an
  // angular swirl so the rings read as a labyrinth, not plain circles.
  float ringR = r * u_ringScale + ang * u_swirl / LTR_TWO_PI;
  // Tide breath: the whole ring stack expands/contracts with the phase.
  float ring = ringR + u_tideRingPhase;
  float cellF = floor(ring);
  float frac = ring - cellF;

  // Wall band within each ring.
  float onRing = step(frac, u_ringWidth);

  float bucketF = cellF;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), onRing);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 ringRGB = mix(paletteRGB(i0), paletteRGB(i1), frac);
    rgb = mix(paletteRGB(0), ringRGB, onRing);
  }

  outColor = vec4(rgb, 1.0);
}
