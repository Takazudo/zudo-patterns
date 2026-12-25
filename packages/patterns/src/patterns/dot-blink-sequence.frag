// =============================================================================
//   dot-blink-sequence — dot grid blinking on in a chasing sequence (animated)
//   Dots & Spots family, animated batch basic-143 (pgen#2940)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_blinkPhase.
//
//   CPU/GPU PARITY: regular lattice (no hash) + same reading-order sequence. The
//   u_modActive == 0.0 static branch evaluates at blinkPhase=0.
//
//   Uniform list MUST match buildUniforms() in dot-blink-sequence.ts 1:1.

uniform float u_gridDim;   // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius; // dot radius as fraction of cell
uniform float u_litWidth;  // lit duty fraction of the cycle
uniform float u_offLevel;  // dimmed brightness of unlit dots
uniform float u_blinkPhase;// host-resolved sequence playhead, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;
  float dotPx = u_dotRadius * cell;

  float cols = ceil(u_resolution.x / cell);
  float rows = ceil(u_resolution.y / cell);
  float seqLen = max(1.0, cols * rows);

  vec2 cellIdx = floor(fragCoord / cell);
  vec2 dotPos = (cellIdx + 0.5) * cell;
  float dist = length(fragCoord - dotPos) / dotPx;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (dist < 1.0) {
    float seqRaw = mod(cellIdx.x + cellIdx.y * cols, seqLen);
    float seqPos = seqRaw / seqLen;

    float delta;
    if (u_modActive == 0.0) {
      // Static branch — blinkPhase=0 (matches CPU static frame).
      delta = fract(fract(seqPos) + 1.0);
    } else {
      delta = fract(fract(seqPos - u_blinkPhase) + 1.0);
    }

    float lit = delta < u_litWidth ? (1.0 - delta / u_litWidth) : 0.0;
    float bright = u_offLevel + (1.0 - u_offLevel) * lit;

    int ci = int(mod(cellIdx.x * 5.0 + cellIdx.y * 11.0, float(PALETTE_SIZE - 1))) + 1;
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 fg = paletteRGB(ci);
    float disc = (1.0 - dist * dist) * bright;
    rgb = mix(bg, fg, disc);
  }

  outColor = vec4(rgb, 1.0);
}
