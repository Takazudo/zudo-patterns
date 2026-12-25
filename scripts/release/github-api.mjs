/** GitHub through the `gh` program. It reads GH_TOKEN and GH_REPO. */
import { run } from './lib.mjs';

const REPO = process.env.GH_REPO ?? 'Takazudo/zudo-patterns';

export const github = {
  releases: () =>
    run('gh', ['api', '--paginate', `repos/${REPO}/releases?per_page=100`, '--jq', '.[] | {id, tag_name, draft, assets: [.assets[] | {name}]}'])
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  tagCommit: (tag) => {
    const line = run('git', ['ls-remote', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split('\n').at(-1);
    return line ? line.split('\t')[0] : null;
  },
  remove: (id) => run('gh', ['api', '-X', 'DELETE', `repos/${REPO}/releases/${id}`]),
  createDraft: (tag, sha, notes, files) =>
    run('gh', ['release', 'create', tag, ...files, '--repo', REPO, '--draft', '--target', sha, '--title', tag, '--notes', notes]),
  publish: (tag) => run('gh', ['release', 'edit', tag, '--repo', REPO, '--draft=false', '--latest']),
};
