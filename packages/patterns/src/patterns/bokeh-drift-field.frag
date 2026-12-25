// =============================================================================
//   bokeh-drift-field — drifting soft bokeh dots (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords after the pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same per-cell hash, same soft-disc mask.

uniform float u_driftPhase;     // host-resolved field drift (neutral 0 = static)
uniform float u_cellDivisions;  // bokeh cell divisions across the short edge
uniform float u_dotRadius;      // dot radius as a fraction of the cell
uniform float u_granularity;    // B-type zoom — folds into the cell scale

// Per-cell hash in [0,1) — mirrors hash21() in the .ts.
float bdfHash21(vec2 ic) {
  float s = sin(ic.x * 12.9898 + ic.y * 78.233) * 43758.5453;
  return fract(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cells = u_cellDivisions / u_granularity;

  // Drift slides the field diagonally as the phase ramps.
  float fx = (fragCoord.x / shortEdge) * cells + u_driftPhase;
  float fy = (fragCoord.y / shortEdge) * cells + u_driftPhase;
  float cx = floor(fx);
  float cy = floor(fy);
  float lx = fx - cx;
  float ly = fy - cy;

  vec2 dd = vec2(lx - 0.5, ly - 0.5);
  float d = length(dd);

  // Soft disc mask: 1 inside, fading to 0 at dotRadius.
  float edge0 = u_dotRadius - 0.06;
  float mask = 1.0 - smoothstep(edge0, u_dotRadius, d);

  float h = bdfHash21(vec2(cx, cy));
  int bucket = int(floor(h * float(PALETTE_SIZE - 1))) + 1;
  bucket = bucket - PALETTE_SIZE * (bucket / PALETTE_SIZE); // mod PALETTE_SIZE
  vec3 dot = paletteRGB(bucket);
  vec3 bg = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — same dot/bg mix the CPU generate() computes.
    rgb = mix(bg, dot, mask);
  } else {
    // Animated branch — identical mix (motion carried by u_driftPhase).
    rgb = mix(bg, dot, mask);
  }

  outColor = vec4(rgb, 1.0);
}
