// =============================================================================
//   maze-rover-trail — a wandering rover leaves a fading trail across the grid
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
//   NO TIME MATH — motion via host-resolved u_roverTrailPhase. CPU/GPU parity:
//   u_modActive == 0.0 byte-matches CPU generate() (same hash, hard floor()).

uniform float u_cellScale;        // cells across short edge = base * granularity
uniform float u_baseCellScale;    // pre-granularity scale (granularity-root)
uniform float u_roverTrailPhase;  // host-resolved trail advance (0 = static)
uniform float u_cellGap;          // gap between maze cells
uniform float u_trailBands;       // palette bands along the wander order

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  vec2 uv = fragCoord / shortEdge;
  vec2 cc = (0.5 * u_resolution) / shortEdge;
  vec2 wp = (uv - cc) * u_cellScale + cc * u_baseCellScale;

  vec2 cell = floor(wp);
  vec2 f = fract(wp);

  // A square cell body with a configurable gap = the maze cells the rover visits.
  float g = u_cellGap * 0.5;
  float inCell = step(g, f.x) * step(f.x, 1.0 - g) * step(g, f.y) * step(f.y, 1.0 - g);

  // Wander order: a per-cell scalar that defines the rover's visit sequence
  // (a serpentine sweep perturbed by a hash so the path meanders). The trail
  // phase advances which cells are currently lit.
  float order = (cell.x + cell.y * 1.6180339887) * 0.07 + hash21(cell) * 0.5;
  float visit = fract(order + u_roverTrailPhase);
  float band = visit * u_trailBands + hash21(cell) * float(PALETTE_SIZE);
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), inCell);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 cellRGB = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
    rgb = mix(paletteRGB(0), cellRGB, inCell);
  }

  outColor = vec4(rgb, 1.0);
}
