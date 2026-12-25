export const toCamelCase = (slug: string): string =>
  slug.replace(/-([a-z0-9])/g, (_, first: string) => first.toUpperCase());

const toDisplayName = (slug: string): string =>
  slug
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

const MAX_LENGTH = 40;

/** Why this cannot be a pattern's name, or null when it can. */
export function nameProblem(slug: string): string | null {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug))
    return `A pattern name is lowercase words and digits joined by hyphens. Got "${slug}"`;
  if (slug.length > MAX_LENGTH) return `A pattern name has at most ${MAX_LENGTH} characters. "${slug}" has ${slug.length}`;
  return null;
}

/** The first version of a new pattern's file. It draws something and passes the lab checks. */
export function patternSource(slug: string): string {
  return `import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

// Three kinds of control: 'slider' (a range), 'select' (a list) and 'toggle' (0 or 1).
// All values are numbers. Every pattern has a granularity control: more of it means smaller parts.
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'density', label: 'Density', min: 4, max: 20, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'thickness', label: 'Thickness', min: 0.05, max: 0.3, step: 0.01, defaultValue: 0.12 },
  granularityParam(),
];

export const ${toCamelCase(slug)}: PatternGenerator = {
  name: '${slug}',
  displayName: '${toDisplayName(slug)}',
  description: 'TODO: say what this pattern looks like',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    // Gives every control that nobody has set a value from the seed.
    // Always pass getStaticParamKeys(paramDefs), never a list of your own.
    options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));
    const { width, height, rand } = options;
    const density = getParam(options, paramDefs, 'density');
    const thickness = getParam(options, paramDefs, 'thickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Fills the background and shuffles the other colours of the palette.
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.min(width, height) / density / granularity;
    const reach = cell * 0.35;
    ctx.lineWidth = cell * thickness;
    ctx.lineCap = 'round';
    for (let y = cell / 2; y < height + cell; y += cell) {
      for (let x = cell / 2; x < width + cell; x += cell) {
        // rand() is the only source of chance. The same seed must draw the same picture.
        ctx.strokeStyle = fgColors[Math.floor(rand() * fgColors.length)];
        const lean = rand() < 0.5 ? reach : -reach;
        ctx.beginPath();
        ctx.moveTo(x - lean, y - reach);
        ctx.lineTo(x + lean, y + reach);
        ctx.stroke();
      }
    }
  },
};
`;
}
