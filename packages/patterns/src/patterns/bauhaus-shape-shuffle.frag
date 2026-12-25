// =============================================================================
//   bauhaus-shape-shuffle — Bauhaus shape grid, palette reshuffles (animated)
//   Art Movements & Retro family, batch basic-190 (epic pgen#2960)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel-space
//   coordinates after the layer's pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_shufflePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must byte-match CPU
//   generate(): same grid origin, same floor() cell indices, same hard shape
//   tests, same per-cell color offset.

uniform float u_cell;          // cell size px (BASE_CELL / granularity)
uniform float u_shapeScale;    // shape fill radius / half-cell
uniform float u_shufflePhase;  // host-resolved per-cell color shuffle phase
uniform vec2  u_gridOrigin;    // canvas-center grid anchor (granularity root)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 lp = fragCoord - u_gridOrigin;

  float ci = floor(lp.x / u_cell);
  float ri = floor(lp.y / u_cell);

  float halfCell = u_cell * 0.5;
  float fillRadius = halfCell * u_shapeScale;

  vec2 f = lp - (vec2(ci, ri) * u_cell + halfCell);

  // Per-cell shape index (0,1,2) and color offset — seed-independent.
  float shape = mod(mod(ci + ri, 3.0) + 3.0, 3.0);
  float offset = floor(u_shufflePhase) + ci * 2.0 + ri * 3.0;
  int colorIdx = int(mod(mod(offset, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  bool inside = false;
  if (shape < 0.5) {
    inside = dot(f, f) <= fillRadius * fillRadius;
  } else if (shape < 1.5) {
    inside = abs(f.x) + abs(f.y) <= fillRadius;
  } else {
    inside = (f.y <= fillRadius) && (f.y >= -fillRadius) &&
             (abs(f.x) <= (fillRadius - f.y) * 0.5 + 0.0001);
  }

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: hard bucket on both branches (no mix) so the shape grid
  // stays crisp; static branch byte-matches CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  } else {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  }

  outColor = vec4(rgb, 1.0);
}
