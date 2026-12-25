# Illustrated patterns

Style and quality of patterns that show things: animals, people, objects, places. They come on top of [pattern-spec.md](pattern-spec.md) and [granularity.md](granularity.md). A plain tiling or a texture needs only those two and the last section here.

A lesson from a review belongs in this file, as a rule with its reason.

## Style

- **Big shapes first.** At default settings, 1200×630 shows about 8 to 40 main motifs, not hundreds, so the subject survives in a thumbnail. Landscapes and textures may have more small parts, but still need a few large shapes.
- **Three sizes of thing** in every picture: a hero, a supporting size and small filler. One size alone looks like wallpaper from an icon set.
- **Confident silhouettes in flat colours.** Texture and shading support a shape, they never replace it.
- **Drawn, not hinted at.** Smooth curves, believable poses and proportions, clean overlaps. A shape that could be a placeholder icon is not finished.
- **Small stories and humour count.** Give people something to find when they see the picture large.
- **Seeds change the arrangement and the mix of motifs**, not only the colours.

The helpers in `@takazudo/zudo-patterns-sdk/illustration` cover layout, colour choice, uneven shapes, brush strokes and paper. Read `packages/sdk/src/illustration.ts` before you write your own.

## People and faces

- Clothes stand out clearly from skin in every palette. The same goes for dolls and statues of people. Otherwise figures look undressed.
- Faces have small, simple features in every skin tone. Never round white eyes in a dark face, never a big red mouth, never wild black hair as a joke: at small sizes a funny face can turn into an old racist caricature. Glasses and goggles get tinted glass and coloured rims, because white lenses, and white rings around the eyes, read as such eyes.
- Hands close to the viewer show separate fingers.

## Invented and harmless

- Flags must not have the layout of a national flag: no wedge at the pole with stripes, no plain three stripes, no single cross. The same goes for shields.
- Nothing looks like a brand, a known character, a product or a sacred sign. A crescent with a star beside it is one too.
- Describe a technique or an era, never "in the style of" a named artist.
- No fonts, `fillText`, emoji or image files. Writing is made of strokes that spell nothing, in letters or numbers. Look for letters that nobody drew: a stepped edge or a row of notches can read as an E.
- Look at every outline once with fresh eyes. Nothing may be mistaken for something painful, as a storm cloud can be for a mushroom cloud.

## Colours

- Skin, wood, sky and gold are tints of the palette too. Natural skin tones are allowed only when `hasWarmth(palette)` is true. Beside a grey or blue palette they look foreign. `pnpm check --mono` finds such colours.
- All colours of a palette can be equal, for example all white. A list filtered by contrast can then be empty, and `nearestHue` fails on an empty list. Keep a fallback, and add black or white as a second tone, so that there is still a picture.
- With two colours, separate parts by gaps and lines in the background colour, and keep strong darks. Pale mixes alone look washed out.
- Black legs, hats or cats need an edge or another tone on a dark background.

## Controls

A seed picks from the whole range of every slider, and can pick the low end of all of them at once.

- Choose each minimum where the subject is still clear. No size, count or strength goes near zero.
- The minimum of granularity is between 0.6 and 1: `granularityParam({ min: 0.8 })`. Below that, one cropped motif fills the picture.
- With every slider at its minimum, a 300×200 picture still shows the subject.

## High granularity and small pictures

Seeds often pick granularity 3 to 5, and apps show pictures at 120×90.

- Lines keep a smallest width in pixels. Otherwise the picture becomes a grey mesh.
- The tiniest filler drops out.
- Big motifs never drop out. When they would get too small to draw, stop shrinking them: `Math.min(granularity, (shortSide * radius) / smallestPixels)`.
- A scene stays full and keeps its story. Draw fewer and larger parts instead of empty bands with specks.

`pnpm check --small` finds pictures that go nearly empty. It cannot see a mesh or a lost story, so look at them.

## Wide frames and large canvases

- An endless or turned plane skips everything outside the picture with `pictureTest`. On a banner nearly all of a turned plane is outside. Never thin out what is inside to save time.
- A dense scene also skips early, before it works out details, draws repeated motifs from a cached `Path2D`, and looks for neighbours in a grid instead of comparing all pairs.
- `pnpm check --wide` measures this. A small miss is accepted only when 1500×500 at granularity 4 stays under 1 second, and the pull request states the time. The limit in the check stays as it is.
- The oversample law follows from how the picture is anchored:

  | The picture | Law |
  |---|---|
  | lies on an endless plane around the centre | `mul` |
  | is tied to the edges or to a horizon, and calls `enterVisibleFrame` | `none` |
  | multiplies its own granularity by `getOversampleScale(options)` | `none`, or it would be corrected twice |

## Accepted when

These five points decide about every pattern, illustrated or not. For a tiling or a texture, read "subject" as its structure.

1. The subject is clear in the 300 pixel thumbnail without reading the name.
2. It is clearly different from its nearest neighbours, side by side.
3. Three seeds give three different arrangements, all balanced.
4. It holds up on light, dark, grey, one-hue and 2-colour palettes, at 1200×630 and 600×600, at granularity 1, 3 and its own minimum, and with all controls set by the seed.
5. Every control visibly does what its name says.
