// =============================================================================
//   truchet-pinwheel-spin — Truchet tiles whose diagonal bars spin in place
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
//   NO TIME MATH — motion via host-resolved u_pinwheelSpinPhase. CPU/GPU parity:
//   u_modActive == 0.0 byte-matches CPU generate() (same hash, hard floor()).

uniform float u_cellScale;          // cells across short edge = base * granularity
uniform float u_baseCellScale;      // pre-granularity scale (granularity-root)
uniform float u_pinwheelSpinPhase;  // host-resolved per-tile spin angle (0 = static)
uniform float u_barWidth;           // diagonal bar half-thickness
uniform float u_spinSpread;         // per-tile spin offset spread

const float PWS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  vec2 uv = fragCoord / shortEdge;
  vec2 cc = (0.5 * u_resolution) / shortEdge;
  vec2 wp = (uv - cc) * u_cellScale + cc * u_baseCellScale;

  vec2 cell = floor(wp);
  vec2 f = fract(wp) - 0.5;

  float h = hash21(cell);
  // Each tile spins about its center; base orientation + host phase + per-tile spread.
  float ang = h * PWS_TWO_PI + u_pinwheelSpinPhase + h * u_spinSpread;
  float ca = cos(ang);
  float sa = sin(ang);
  vec2 r = vec2(f.x * ca - f.y * sa, f.x * sa + f.y * ca);

  // A bar through the rotated tile (a spinning Truchet stroke).
  float bar = abs(r.y);
  float onBar = step(bar, u_barWidth);

  float bucketF = floor(h * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), onBar);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 barRGB = mix(paletteRGB(i0), paletteRGB(i1), fract(h * float(PALETTE_SIZE)));
    rgb = mix(paletteRGB(0), barRGB, onBar);
  }

  outColor = vec4(rgb, 1.0);
}
