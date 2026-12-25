// =============================================================================
//   concentric-sweep-arc — concentric rings lit by a rotating sweep (animated)
//   Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() comes from
//   the `transform` chunk.
//
//   Standard uniforms available: u_resolution, u_seed, u_palette[24], v_uv,
//   outColor, u_modActive. u_timeSec exists but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_sweepPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same radius normalization, same hard floor()
//   ring bucketing, same wrapped angular sweep-window gate.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   concentric-sweep-arc.ts). Uniform list MUST match buildUniforms()'s return.

// Concentric ring band count across the short half-edge (= ringCount * granularity).
uniform float u_ringScale;

// Already-modulated sweep rotation phase in turns (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at sweepPhase=0.
uniform float u_sweepPhase;

// Angular width of the lit sweep arc, as a fraction of a full turn.
uniform float u_sweepWidth;

const float CSA_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;
  float angle = atan(p.y, p.x);

  // Concentric ring band → palette bucket (hard floor — byte-stable).
  float bandF = floor(r * u_ringScale);
  int bucket = int(mod(bandF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // Angular position rotated by the sweep phase, wrapped into [0,1).
  float sweep01Raw = angle / CSA_TWO_PI + 0.5 - u_sweepPhase;
  float sweep01 = sweep01Raw - floor(sweep01Raw);

  vec3 bg = paletteRGB(0);
  vec3 ring = paletteRGB(bucket);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard sweep-window edge, must match CPU generate() exactly.
    rgb = (sweep01 < u_sweepWidth) ? ring : bg;
  } else {
    // Animated branch — soft trailing edge so the sweep arc fades like a radar.
    float edge = smoothstep(u_sweepWidth, u_sweepWidth - 0.15, sweep01);
    rgb = mix(bg, ring, edge);
  }

  outColor = vec4(rgb, 1.0);
}
