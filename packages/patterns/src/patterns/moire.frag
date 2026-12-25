// =============================================================================
//   moire — GPU port of packages/patterns/src/patterns/moire.ts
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
//     This shader was unified from the former animated twin `moire-drift`.
//     The bespoke time math (`rotationCycles * 2π * τ` rotation + `translationCycles * τ`
//     translation with internal `u_timeSec` / `DURATION_SEC`) has been DELETED.
//     Motion now comes entirely from two modulatable params — `layerRotation`
//     (radians of rotation added to each non-base layer's angle) and
//     `layerTranslation` (spacing-unit translation along each layer's
//     perpendicular axis) — which the host resolves PER FRAME via the param-
//     modulation engine and passes here as `u_layerRotation` / `u_layerTranslation`.
//     The shader contains NO time math.
//
//   ALGORITHM
//
//     CPU draws each layer as a stack of parallel lines via Canvas2D stroke().
//     On the GPU we render per-fragment: for each pixel, compute its
//     perpendicular distance to each layer's nearest line, and blend the layer's
//     stroke colour over the running result if the pixel is within `lineHalfWidth`
//     of a line centre. Anti-aliasing comes from a 1-pixel `smoothstep` band.
//
//     For each layer:
//       - angle    = baseAngle + driftSign·layerRotation + perLayerDelta
//       - spacing  = baseSpacing · spacingMult
//       - shift    = driftSign · layerTranslation · spacing
//       - perpDist = dot(pixel - center, vec2(cos(angle), sin(angle)))
//       - cyclic   = mod(perpDist - shift + spacing/2, spacing) - spacing/2
//       - inLine   = smoothstep(halfW + 0.5, halfW - 0.5, abs(cyclic))
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS
//
//     Same as former moire-drift:
//     1. Base-seeded layer geometry derived from hashString('moire-drift')
//        JS-side (pattern name hash, not per-slug) — same across all seeds.
//     2. Foreground colour in palette order (no shuffle).
//     3. Anti-aliasing: 1-pixel smoothstep vs Canvas2D stroke AA.
//     4. Slider defaults: buildUniforms reads static defaults (no randomizeDefaults).
//
//   These deltas are within the issue spec ("visually matching", not "pixel-equal").

uniform float u_layerCount;          // 2.0 or 3.0 (cast to int per fragment)
uniform float u_baseAngle;           // base orientation (radians)
uniform float u_baseSpacing;         // CPU lineSpacing / granularity (pre-divided JS-side, pgen#2097)
uniform float u_lineHalfWidth;       // half stroke width, in pixels
// Already-modulated motion params (resolveModulatedParams ran host-side).
// The shader contains NO time math — host resolves per frame.
uniform float u_layerRotation;       // rotation drift in radians (neutral = 0)
uniform float u_layerTranslation;    // translation drift in spacing units (neutral = 0)

// Per-layer base-seeded structural variation. Three components for three
// possible layers (index 0, 1, 2). Layer 0's drift/delta entries are 0 by
// construction.
uniform vec3  u_angleDeltas;         // signed angle offset per layer (rad)
uniform vec3  u_spacingMults;        // 1 + layer*0.05*sign — multiplies baseSpacing
uniform vec3  u_alphas;              // 0.3 + jitter*0.2 — straight-alpha blend
uniform vec3  u_driftSigns;          // 0, +1, -1 — alternating drift direction

const int FG_COUNT = 7;

// Read a per-layer scalar from a vec3 by integer index.
float layerScalar(vec3 v, int i) {
  if (i == 0) return v.x;
  if (i == 1) return v.y;
  return v.z;
}

void main() {
  // Pixel-space coordinate. patternFragCoord() (lib/transform.glsl)
  // applies the inverse pattern-param transform so layer transforms work.
  vec2 fragCoord = patternFragCoord();

  // Coordinates relative to the canvas centre (CPU draws from cx, cy too).
  vec2 p = fragCoord - u_resolution * 0.5;

  // Start with the background colour and blend each layer over it.
  vec3 rgb = paletteRGB(0);

  int layerCount = int(u_layerCount + 0.5);

  for (int layer = 0; layer < 3; ++layer) {
    if (layer >= layerCount) break;

    float driftSign = layerScalar(u_driftSigns, layer);
    float angle = u_baseAngle
                + layerScalar(u_angleDeltas, layer) * float(layer)
                + driftSign * u_layerRotation;
    float spacing = u_baseSpacing * layerScalar(u_spacingMults, layer);
    float shift = driftSign * u_layerTranslation * spacing;

    vec2 dir = vec2(cos(angle), sin(angle));
    float perp = dot(p, dir);

    float halfSpacing = spacing * 0.5;
    float m = mod(perp - shift + halfSpacing, spacing) - halfSpacing;
    float distToLine = abs(m);

    float halfW = u_lineHalfWidth;
    float coverage = 1.0 - smoothstep(halfW - 0.5, halfW + 0.5, distToLine);

    int colorIdx = (layer - (layer / FG_COUNT) * FG_COUNT) + 1;
    vec3 layerColor = paletteRGB(colorIdx);

    float alpha = layerScalar(u_alphas, layer) * coverage;
    rgb = mix(rgb, layerColor, alpha);
  }

  outColor = vec4(rgb, 1.0);
}
