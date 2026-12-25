// =============================================================================
//   orb-lattice — dense offset sphere lattice with bright speculars
//   GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended by the loader — DO NOT redeclare. transform → patternFragCoord().
//
//   Standard uniforms consumed: u_resolution, u_seed, u_palette[24], v_uv,
//     outColor, u_modActive. u_timeSec available but MUST NOT drive motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shiftPhase.
//
//   ANALYTIC SPHERE SHADING (no raymarch): each lattice cell hosts one sphere;
//   inside its circle z = sqrt(1 - r^2), N = (x, y, z), Lambert + a tight
//   specular highlight. Odd rows are offset half a cell (hex-style packing).
//   The whole lattice drifts horizontally by u_shiftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate();
//   the static branch hard-quantizes lit color, the animated branch may mix().

// Pixel→cell normaliser: the pre-granularity cell pitch in pixels (BASE_CELL).
// fragCoord / u_baseCell maps a pixel to cell units at granularity 1.
uniform float u_baseCell;

// Folded lattice scale in cell space (= granularity). Growing it packs more
// cells across the canvas. Mirrors centeredCoord()'s `scale` argument.
uniform float u_latticeScale;

// Pre-granularity lattice scale (u_latticeScale BEFORE * granularity, == 1).
// Used ONLY to anchor the granularity zoom about the canvas center — see the
// "Granularity Root Point" block in main(). At granularity=1, u_latticeScale ==
// u_baseLatticeScale and the recenter term vanishes (identity-at-1, byte-matches
// CPU generate()).
uniform float u_baseLatticeScale;

// Sphere radius as a fraction of the cell half-extent (0..1).
uniform float u_radius;

// Already-modulated horizontal shift in pixels (resolveModulatedParams host-side).
// Neutral = 0 → static output matching CPU generate() at shiftPhase=0.
uniform float u_shiftPhase;

// Structural slider (seedRandomize:false, not modulatable). Specular highlight
// tightness (pow exponent). Default 48.0 reproduces the old constant.
uniform float u_specPower;

// Fixed light direction (normalized), shared with the CPU path.
const vec3 OL_LIGHT = vec3(0.4082482904638631, 0.4082482904638631, 0.8164965809277261);

// Lambert + tight specular for a hemisphere point inside the unit disc.
// Returns -1 outside the ball. Mirrors CPU shadeSphere().
float olShade(vec2 p, float specPower) {
  float r2 = dot(p, p);
  if (r2 > 1.0) return -1.0;
  float z = sqrt(max(0.0, 1.0 - r2));
  vec3 nrm = vec3(p, z);
  float diff = max(0.0, dot(nrm, OL_LIGHT));
  vec3 h = normalize(OL_LIGHT + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(0.0, dot(nrm, h)), specPower);
  return 0.12 + 0.7 * diff + 0.9 * spec;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  // Apply horizontal lattice drift (in pixels) before normalising.
  vec2 shifted = vec2(fragCoord.x + u_shiftPhase, fragCoord.y);

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // The lattice works in CELL units (1 unit = one BASE_CELL). Naively
  // `g = shifted / u_baseCell * u_latticeScale` pins g=0 to the top-left corner,
  // so growing granularity zooms the lattice out of the corner. Anchor the scale
  // about the canvas center: recenter uv by c, scale by u_latticeScale, then add
  // back c * u_baseLatticeScale. The recenter term is (granularity−1)-shaped — at
  // granularity=1, u_latticeScale == u_baseLatticeScale and g == uv * u_latticeScale
  // exactly (identity-at-1, byte-matches CPU generate()). MUST mirror
  // centeredCoord(x+shift, y, w, h, BASE_CELL, 1, granularity) in
  // generators/_setup.ts float-for-float so the u_modActive==0.0 static branch
  // byte-matches the CPU twin.
  vec2 uv = shifted / u_baseCell;
  vec2 c = (0.5 * u_resolution) / u_baseCell;      // canvas-center in cell space
  vec2 g = (uv - c) * u_latticeScale + c * u_baseLatticeScale;

  // Row index first (for hex offset), then column with per-row offset. Cell pitch
  // is 1 unit, so a half-cell offset is 0.5 and cell centers sit at integer+0.5.
  float row = floor(g.y);
  float rowOffset = mod(row, 2.0) * 0.5;
  float col = floor(g.x - rowOffset);

  float cellCenterX = col + rowOffset + 0.5;
  float cellCenterY = row + 0.5;

  vec2 rel = (g - vec2(cellCenterX, cellCenterY)) / (u_radius * 0.5);

  float lit = olShade(rel, u_specPower);

  vec3 rgb;
  if (lit < 0.0) {
    rgb = paletteRGB(0);
  } else {
    float v = clamp(lit, 0.0, 1.0);
    float f = v * 7.0;
    float bucketF = floor(f);
    if (u_modActive == 0.0) {
      int bucket = 1 + int(clamp(bucketF, 0.0, 6.0));
      rgb = paletteRGB(bucket);
    } else {
      int i0 = 1 + int(clamp(bucketF, 0.0, 6.0));
      int i1 = 1 + int(clamp(bucketF + 1.0, 0.0, 6.0));
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
    }
  }

  outColor = vec4(rgb, 1.0);
}
