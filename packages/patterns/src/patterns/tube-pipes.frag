// =============================================================================
//   tube-pipes — 3D-pipes maze of lit metal tubes (animated)
//   GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   `hash` provides hash21(); `helpers2` provides rot2().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output matches CPU generate(): same per-
//     cell hash → pipe type, same centerline distance, same round metal shade +
//     specular and highlight formula at flowPhase. The animated branch adds a
//     glossier moving highlight via mix().
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   tube-pipes.ts). Uniform list MUST match buildUniforms().

// Number of pipe cells across the short edge = BASE_CELLS * granularity.
uniform float u_cells;

// Pipe radius as a fraction of cell size (TUBE_RADIUS_FRAC * tubeRadius).
uniform float u_tubeRadius;

// Already-modulated flow phase in radians. Neutral = 0 → static. NO time math.
uniform float u_flowPhase;

// Specular-streak angular frequency (FLOW_FREQ). Structural slider, default 6.0.
uniform float u_flowFreq;

const float TP_HALF_PI = 1.57079632679489661923;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cellPx = shortEdge / u_cells;

  vec2 g = fragCoord / cellPx;
  vec2 cell = floor(g);
  vec2 c = g - cell;

  float h = hash21(cell);
  int ptype = int(floor(h * 6.0));

  float d;
  float along;
  if (ptype == 0) {
    d = abs(c.y - 0.5);   // horizontal run
    along = c.x;
  } else if (ptype == 1) {
    d = abs(c.x - 0.5);   // vertical run
    along = c.y;
  } else {
    // Elbow: quarter arc of radius 0.5 from one of the 4 corners.
    vec2 cc;
    if (ptype == 2) cc = vec2(0.0, 0.0);
    else if (ptype == 3) cc = vec2(1.0, 0.0);
    else if (ptype == 4) cc = vec2(1.0, 1.0);
    else cc = vec2(0.0, 1.0);
    float rr = length(c - cc);
    d = abs(rr - 0.5);
    along = atan(c.y - cc.y, c.x - cc.x) / TP_HALF_PI;
  }

  float t = d / u_tubeRadius;
  float shade = t < 1.0 ? sqrt(1.0 - t * t) : 0.0;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (shade > 0.0) {
    int ci = 1 + int(mod(cell.x * 5.0 + cell.y * 3.0 + float(ptype), 7.0));
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 base = paletteRGB(ci);

    float hi = 0.5 + 0.5 * cos(along * u_flowFreq - u_flowPhase);
    float spec = pow(shade, 6.0) * 0.6;
    float lit = shade * (0.5 + 0.3 * hi) + spec;
    vec3 col = min(base * lit + vec3(spec * 0.235), vec3(1.0));

    if (u_modActive == 0.0) {
      // Static branch — matches CPU generate() exactly.
      rgb = col;
    } else {
      // Animated branch — glossier moving highlight.
      rgb = mix(col, vec3(1.0), shade * hi * 0.35);
    }
  }

  outColor = vec4(rgb, 1.0);
}
