// =============================================================================
//   rain-lines — GPU port of packages/patterns/src/patterns/rain-lines.ts
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_timeSec, u_seed, u_palette[24], v_uv, outColor
//
//   PARAM MODULATION UNIFICATION (pgen#2055 batch 2)
//
//     This shader was unified from the former animated twin `rain-lines-drift`.
//     The bespoke time math (`timePhase = mod(u_timeSec, DURATION_SEC) / DURATION_SEC`
//     with internal `DURATION_SEC`) has been DELETED. Motion now comes entirely
//     from the modulatable `scrollY` param — a normalized fraction of canvas
//     height [-1, 1] — which the host resolves PER FRAME via the param-
//     modulation engine and passes here as `u_scrollY`. The shader contains
//     NO time math.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS
//
//     Same as former rain-lines-drift (see that file for full documentation).
//     The scroll model is unchanged: the shader translates the per-strip rotY
//     coordinate by `u_scrollY * u_resolution.y` pixels, equivalent to the CPU
//     `((baseY + scrollY*H) mod H + H) mod H` wrapping.

// Pattern-specific uniforms (bound in buildUniforms() in rain-lines.ts).
uniform float u_density;     // Line density (maps to strip pitch)
uniform float u_windAngle;   // Wind angle in radians
uniform float u_depthLayers; // Number of depth layers (1..4)
uniform float u_lineLength;  // Base line length in pixels (granularity-adjusted, pgen#2098)
uniform float u_thickness;   // Base line thickness in pixels (granularity-adjusted, pgen#2098)
// Already-modulated motion param (resolveModulatedParams ran host-side).
// u_scrollY in [-1, 1]: actual scroll = u_scrollY * u_resolution.y pixels.
uniform float u_scrollY;     // normalized vertical scroll (neutral = 0)
// Per-line angle-jitter spread in radians (pgen#2460: was hardcoded TWO_PI/72 = pi/36).
uniform float u_angleJitter;

const float TWO_PI = 6.28318530717958647692;

// Compute a single depth layer's contribution (same logic as rain-lines-drift).
vec4 rainLayer(vec2 fragCoord, float layerT, float stripPitch, float timePhase) {
  float ca = cos(u_windAngle);
  float sa = sin(u_windAngle);

  float rotX = fragCoord.x * ca - fragCoord.y * sa;
  float rotY = fragCoord.x * sa + fragCoord.y * ca;

  float stripIdx = floor(rotX / stripPitch);

  float stripSeed = hash21(vec2(stripIdx + layerT * 47.3, u_seed * 1234.5));
  float stripSeed2 = hash21(vec2(stripIdx + layerT * 47.3 + 9.7, u_seed * 5678.9));
  float stripSeed3 = hash21(vec2(stripIdx + layerT * 47.3 + 23.1, u_seed * 3141.5));

  float stripPhase = stripSeed;
  float lengthFactor = 0.6 + stripSeed2 * 0.8;
  float opacityVar = 0.8 + stripSeed3 * 0.4;
  float widthJitter = 0.7 + hash21(vec2(stripIdx + layerT * 13.7 + 5.0, u_seed * 7919.0)) * 0.6;

  float angleJitter = (hash21(vec2(stripIdx + layerT * 91.3, u_seed * 2718.2)) - 0.5) * u_angleJitter;
  float effectiveAngle = u_windAngle + angleJitter;
  float cae = cos(effectiveAngle);
  float sae = sin(effectiveAngle);
  float rotYJittered = fragCoord.x * sae + fragCoord.y * cae;

  float baseOpacity = 0.15 + layerT * 0.65;
  float lineWidth   = u_thickness * (0.3 + layerT * 0.7);
  float lineLen     = u_lineLength * (0.4 + layerT * 0.6) * lengthFactor;

  float H = u_resolution.y;
  // Replace old timePhase with the pre-computed scrollPhase (= u_scrollY as a
  // fraction of H, passed as `timePhase` parameter). Matches CPU formula:
  // ((baseY + scrollY*H) mod H) / H = ((baseY/H + scrollY) mod 1).
  float animatedRotY = mod(rotYJittered + timePhase * H + stripPhase * H, H);

  float inStreak = step(0.0, animatedRotY) * step(animatedRotY, lineLen);

  if (inStreak < 0.5) {
    return vec4(0.0);
  }

  float stripCenter = (stripIdx + 0.5) * stripPitch;
  float distToCenter = abs(rotX - stripCenter);
  float halfWidth = (lineWidth * widthJitter) * 0.5;
  float fw = fwidth(rotX);
  float alpha = 1.0 - smoothstep(halfWidth - fw, halfWidth + fw, distToCenter);

  if (alpha < 0.001) {
    return vec4(0.0);
  }

  float tailFade = 1.0 - smoothstep(lineLen * 0.8, lineLen, animatedRotY);
  float finalAlpha = alpha * tailFade * min(1.0, baseOpacity * opacityVar);

  int colorIdx = int(layerT * 6.9) + 1;
  vec3 rgb = paletteRGB(colorIdx);

  return vec4(rgb * finalAlpha, finalAlpha);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float basePitch = u_resolution.x / u_density;

  // Use u_scrollY directly as the "time phase" (fraction of canvas height scroll).
  // Neutral u_scrollY=0 → no scroll (identical to old rain-lines static).
  float timePhase = u_scrollY;

  vec3 bg = paletteRGB(0);

  int nLayers = int(u_depthLayers);
  vec4 accumulated = vec4(0.0);

  for (int li = 0; li < 4; li++) {
    if (li >= nLayers) break;

    float layerT = (nLayers > 1) ? float(li) / float(nLayers - 1) : 1.0;
    float layerPitch = basePitch * (1.0 + (1.0 - layerT) * 0.4);

    vec4 layer = rainLayer(fragCoord, layerT, layerPitch, timePhase);

    float srcA = layer.a;
    accumulated = vec4(layer.rgb + accumulated.rgb * (1.0 - srcA),
                       srcA + accumulated.a * (1.0 - srcA));
  }

  vec3 rgb = bg * (1.0 - accumulated.a) + accumulated.rgb;
  outColor = vec4(rgb, 1.0);
}
