// =============================================================================
//   path-comet-runner — a comet pulse travels along maze corridors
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
//   NO TIME MATH — motion via host-resolved u_cometRunnerPhase. CPU/GPU parity:
//   u_modActive == 0.0 byte-matches CPU generate() (same hash, hard floor()).

uniform float u_cellScale;         // cells across short edge = base * granularity
uniform float u_baseCellScale;     // pre-granularity scale (granularity-root)
uniform float u_cometRunnerPhase;  // host-resolved pulse position along path (0 = static)
uniform float u_pathWidth;         // corridor stroke half-thickness
uniform float u_cometLength;       // comet head fraction along the path

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  vec2 uv = fragCoord / shortEdge;
  vec2 cc = (0.5 * u_resolution) / shortEdge;
  vec2 wp = (uv - cc) * u_cellScale + cc * u_baseCellScale;

  vec2 cell = floor(wp);
  vec2 f = fract(wp);

  // Each cell hosts a diagonal corridor; bit picks the slope.
  float bit = step(0.5, hash21(cell + vec2(3.0, 41.0)));
  // along: 0..1 position traveling down the corridor.
  float diag = bit > 0.5 ? abs(f.x - f.y) : abs(f.x - (1.0 - f.y));
  float along = bit > 0.5 ? (f.x + f.y) * 0.5 : (f.x + (1.0 - f.y)) * 0.5;
  float onPath = step(diag, u_pathWidth);

  // Comet pulse: a moving window of brightness along the corridor coordinate,
  // offset per cell so the comet hops cell to cell.
  float pos = fract(along + u_cometRunnerPhase + hash21(cell));
  float comet = step(pos, u_cometLength);

  float bucketF = floor(hash21(cell) * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    // Static: corridor body in palette[bucket], comet head one band brighter.
    int head = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    head = clamp(head, 0, PALETTE_SIZE - 1);
    vec3 body = paletteRGB(bucket);
    vec3 pulse = paletteRGB(head);
    vec3 pathRGB = mix(body, pulse, comet);
    rgb = mix(paletteRGB(0), pathRGB, onPath);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 body = mix(paletteRGB(i0), paletteRGB(i1), comet);
    rgb = mix(paletteRGB(0), body, onPath);
  }

  outColor = vec4(rgb, 1.0);
}
