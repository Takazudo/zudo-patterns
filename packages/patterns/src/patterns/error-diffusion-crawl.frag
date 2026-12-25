// =============================================================================
//   error-diffusion-crawl — crawling error-diffusion speckle (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Loader prepends the
//   standard lib chunks — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_crawlPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same cell hash with the same phase offset,
//   same gradient-driven coverage).
//
//   Uniforms — list/order MUST match buildUniforms() in error-diffusion-crawl.ts.

uniform float u_cell;       // speckle cell size px (= BASE_CELL / granularity)
uniform float u_crawlPhase; // host-resolved crawl phase (neutral 0 = static)
uniform float u_coverage;   // base ink coverage

// Deterministic 2D hash → [0,1). CPU twin: hash01() in error-diffusion-crawl.ts.
float hash01(float ix, float iy) {
  float s = sin(ix * 12.9898 + iy * 78.233) * 43758.5453;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cx = floor(fragCoord.x / u_cell);
  float cy = floor(fragCoord.y / u_cell);

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float h = hash01(cx + u_crawlPhase, cy + u_crawlPhase);
  float grad = ((cx * u_cell) + (cy * u_cell)) / (shortEdge * 2.0);
  float localCov = u_coverage + (grad - 0.5) * 0.6;

  vec3 bg = paletteRGB(0);
  vec3 ink = paletteRGB(7);

  // §6 u_modActive gate: static branch hard-thresholds the hash (byte-stable vs
  // CPU); modulated branch softens the speckle edge for a smoother crawl.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = (h < localCov) ? ink : bg;
  } else {
    float edge = smoothstep(localCov + 0.05, localCov - 0.05, h);
    rgb = mix(bg, ink, edge);
  }

  outColor = vec4(rgb, 1.0);
}
