// =============================================================================
//   maze-ink-reveal — maze corridors drawn on as ink sweeps across the grid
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
//   NO TIME MATH — motion via host-resolved u_inkRevealPhase. CPU/GPU parity:
//   u_modActive == 0.0 byte-matches CPU generate() (same hash, hard floor()).

uniform float u_cellScale;       // cells across short edge = base * granularity
uniform float u_baseCellScale;   // pre-granularity scale (granularity-root)
uniform float u_inkRevealPhase;  // host-resolved reveal sweep position (0 = static)
uniform float u_wallWidth;       // corridor wall thickness
uniform float u_bandCount;       // palette bands along the reveal

// Per-cell wall configuration bit (mirrors CPU hash21).
float wallBit(vec2 cell) {
  return step(0.5, hash21(cell + vec2(7.0, 19.0)));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  vec2 uv = fragCoord / shortEdge;
  vec2 cc = (0.5 * u_resolution) / shortEdge;
  vec2 wp = (uv - cc) * u_cellScale + cc * u_baseCellScale;

  vec2 cell = floor(wp);
  vec2 f = fract(wp);

  // Each cell draws one diagonal wall corridor; bit flips its slope.
  float bit = wallBit(cell);
  float diag = bit > 0.5 ? abs(f.x - f.y) : abs(f.x - (1.0 - f.y));
  float onWall = step(diag, u_wallWidth);

  // Reveal sweep: a diagonal wavefront crosses the field; cells "ink in" as the
  // front passes. The band coordinate advances along that front.
  float sweep = (cell.x + cell.y) * 0.15 + u_inkRevealPhase;
  float band = sweep * u_bandCount + hash21(cell) * float(PALETTE_SIZE);
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), onWall);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 wallRGB = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
    rgb = mix(paletteRGB(0), wallRGB, onWall);
  }

  outColor = vec4(rgb, 1.0);
}
