// =============================================================================
//   pipe-grid-scanline — a pipe-maze grid swept by a highlighting scanline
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
//   NO TIME MATH — motion via host-resolved u_gridScanlinePhase. CPU/GPU parity:
//   u_modActive == 0.0 byte-matches CPU generate() (same hash, hard floor()).

uniform float u_cellScale;          // cells across short edge = base * granularity
uniform float u_baseCellScale;      // pre-granularity scale (granularity-root)
uniform float u_gridScanlinePhase;  // host-resolved scanline position (0 = static)
uniform float u_pipeWidth;          // pipe stroke half-thickness
uniform float u_scanWidth;          // scanline highlight band width

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  vec2 uv = fragCoord / shortEdge;
  vec2 cc = (0.5 * u_resolution) / shortEdge;
  vec2 wp = (uv - cc) * u_cellScale + cc * u_baseCellScale;

  vec2 cell = floor(wp);
  vec2 f = fract(wp) - 0.5;

  // Each cell hosts a pipe junction: an H bar and/or a V bar, selected by hash.
  float hH = hash21(cell + vec2(2.0, 9.0));
  float hV = hash21(cell + vec2(17.0, 4.0));
  float barH = (hH > 0.4) ? step(abs(f.y), u_pipeWidth) : 0.0;
  float barV = (hV > 0.4) ? step(abs(f.x), u_pipeWidth) : 0.0;
  float onPipe = max(barH, barV);

  // Scanline sweep: a normalized x-position band crosses the field; pipes under
  // the band light to the highlight color. wp.x normalized to [0,1) per scan span.
  float scanPos = fract(wp.x * 0.1 - u_gridScanlinePhase);
  float lit = step(scanPos, u_scanWidth);

  float baseBucket = floor(hash21(cell) * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(baseBucket, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    int hi = int(mod(baseBucket + 2.0, float(PALETTE_SIZE)));
    hi = clamp(hi, 0, PALETTE_SIZE - 1);
    vec3 pipeRGB = mix(paletteRGB(bucket), paletteRGB(hi), lit);
    rgb = mix(paletteRGB(0), pipeRGB, onPipe);
  } else {
    int bucket = int(mod(baseBucket, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    int hi = int(mod(baseBucket + 2.0, float(PALETTE_SIZE)));
    hi = clamp(hi, 0, PALETTE_SIZE - 1);
    vec3 pipeRGB = mix(paletteRGB(bucket), paletteRGB(hi), lit);
    rgb = mix(paletteRGB(0), pipeRGB, onPipe);
  }

  outColor = vec4(rgb, 1.0);
}
