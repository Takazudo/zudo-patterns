/**
 * packages/patterns/src/dates.ts: the day each pattern was added.
 *
 * The dates are data. A pattern keeps the date it has in the committed file, and
 * a new pattern gets today's. Nothing is read from the git history.
 */
export function readDates(source) {
  return new Map([...source.matchAll(/^\s+'([^']+)': '(\d{4}-\d{2}-\d{2})',$/gm)].map(([, id, date]) => [id, date]));
}

const localDay = (now) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');

export function renderDates(names, known, today = localDay(new Date())) {
  const entries = names.map((id) => [id, known.get(id) ?? today]).sort(([a], [b]) => a.localeCompare(b));
  const days = entries.map(([, date]) => date).sort();
  return `// The day each pattern was added. \`pnpm gen\` adds new patterns with today's
// date and drops removed ones. It never changes a date that is here.
// ${entries.length} patterns | oldest=${days[0]} | newest=${days.at(-1)}

// The null prototype makes a lookup like \`toString\` undefined.
export const PATTERN_CREATED_DATES: Record<string, string> =
  /* @__PURE__ */ Object.assign(Object.create(null) as Record<string, string>, {
${entries.map(([id, date]) => `    '${id}': '${date}',`).join('\n')}
  });

/** Returns the ISO created date for a registered pattern, or undefined (e.g. user:* patterns). */
export function getPatternCreatedDate(patternType: string): string | undefined {
  return PATTERN_CREATED_DATES[patternType];
}
`;
}

export async function run({ read }) {
  const file = 'packages/patterns/src/dates.ts';
  const names = JSON.parse(
    (await read('packages/patterns/src/names.ts')).match(/PATTERN_NAMES: readonly string\[\] = (\[[\s\S]*?\]);/)[1],
  );
  return [[file, renderDates(names, readDates(await read(file)))]];
}
