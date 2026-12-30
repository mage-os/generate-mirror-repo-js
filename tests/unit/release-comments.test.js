const {
  MARKER, buildComment, collectTargets, dropReverted, extractReferences, findPreviousRelease, skipReason,
} = require('../../src/release-comments');
const {GithubClient} = require('../../src/github-client');

const repo = 'mage-os/mageos-magento2';
const pr = (number, title, body = '', extra = {}) => ({
  number, title, body, mergedAt: `2026-12-01T00:00:${String(number % 60).padStart(2, '0')}Z`, labels: [], closingIssues: [], ...extra,
});
const claimed = (title, body) => extractReferences(pr(1, title, body), repo).claimed;

describe('extractReferences', () => {
  test.each([
    ['Backport magento/magento2#41138: fix watermark', ['magento/magento2#41138']],
    ['Port of magento/magento2#41772. The files are identical', ['magento/magento2#41772']],
    ['Route media requests (cherry-pick magento/magento2#41655)', ['magento/magento2#41655']],
    ['1. Fixes magento/magento2#41137 (AC-18000)', ['magento/magento2#41137']],
    ['Fixes https://github.com/magento/magento2/issues/123#issuecomment-9', ['magento/magento2#123']],
    ['Fixes [the bug](https://github.com/magento/inventory/issues/12)', ['magento/inventory#12']],
    ['Fixes mage-os/mageos-magento2#417 (upstream: magento/magento2#41883)', [`${repo}#417`, 'magento/magento2#41883']],
    ['Backport of magento/magento2#1, magento/magento2#2 and magento/magento2#3',
      ['magento/magento2#1', 'magento/magento2#2', 'magento/magento2#3']],
    ['Fix #468: Send a domain', [`${repo}#468`]],
  ])('claims %s', (text, expected) => {
    expect(claimed(text)).toEqual(expected);
    expect(claimed('Title', text)).toEqual(expected);
  });

  test.each([
    'Related upstream reports: magento/magento2#15828, magento/magento2#32278',
    'was tried upstream (magento/magento2#22123) and reverted',
    'This does not fix magento/magento2#5',
    "This doesn't fix magento/magento2#5",
    '<!-- Fixes magento/magento2#5 -->',
    '```\nFixes magento/magento2#5\n```',
    'Fixes mage-os/mageos-magento2#<issue_number>',
    'Fixes someone/else#5',
    'A prefix magento/magento2#5',
  ])('does not claim %s', text => expect(claimed('Title', text)).toEqual([]));

  test('returns unclaimed upstream mentions, and issues linked on GitHub', () => {
    const result = extractReferences(
      pr(1, 'Title', 'Fixes magento/magento2#1. See magento/magento2#2 and #3', {closingIssues: [`${repo}#9`]}), repo
    );
    expect(result).toEqual({claimed: [`${repo}#9`, 'magento/magento2#1'], mentioned: ['magento/magento2#2']});
  });
});

test('dropReverted drops a revert and its target, and restores a reverted revert', () => {
  const original = pr(1, 'Change');
  const revert = pr(2, 'Revert "Change"', `Reverts ${repo}#1`);
  const reapply = pr(3, 'Revert "Revert "Change""', `Reverts ${repo}#2`);
  expect(dropReverted([original, revert], repo)).toEqual([]);
  expect(dropReverted([original, revert, reapply], repo)).toEqual([original]);
});

test('findPreviousRelease compares versions and ignores prereleases', () => {
  const tags = ['4.10.0', '4.9.1', '4.9.0', '4.10.0-rc1', '3.6.0', '5.0.0'];
  expect(findPreviousRelease(tags, '4.10.0')).toBe('4.9.1');
  expect(findPreviousRelease(tags, '4.9.0')).toBe('3.6.0');
  expect(() => findPreviousRelease(tags, '3.6.0')).toThrow();
});

test('collectTargets groups by thread and leaves out excluded labels', () => {
  const result = collectTargets([
    pr(12, 'Second part', 'Fixes magento/magento2#1'),
    pr(11, 'Backport magento/magento2#2', 'Fixes magento/magento2#1'),
    pr(13, 'Third', 'See magento/magento2#2, magento/magento2#7'),
    pr(14, 'Tests', 'Fixes magento/magento2#8', {labels: ['skip-changelog']}),
  ], repo);
  expect(result.targets).toEqual([
    {ref: `${repo}#11`, prNumbers: [11]},
    {ref: 'magento/magento2#2', prNumbers: [11]},
    {ref: 'magento/magento2#1', prNumbers: [11, 12]},
    {ref: `${repo}#12`, prNumbers: [12]},
    {ref: `${repo}#13`, prNumbers: [13]},
  ]);
  expect(result.mentions).toEqual([{ref: 'magento/magento2#7', prNumbers: [13]}]);
});

test('skipReason', () => {
  const thread = {type: 'Issue', state: 'OPEN', locked: false, announced: false};
  expect(skipReason({ref: 'magento/magento2#1'}, thread)).toBe('');
  expect(skipReason({ref: `${repo}#1`}, thread)).toBe('still open');
  expect(skipReason({ref: `${repo}#1`}, {...thread, state: 'CLOSED'})).toBe('');
  expect(skipReason({ref: 'magento/magento2#1'}, {...thread, locked: true})).toBe('locked');
  expect(skipReason({ref: 'magento/magento2#1'}, {...thread, announced: true})).toMatch('already');
  expect(skipReason({ref: 'magento/magento2#1'}, undefined)).toBe('not found');
});

test('buildComment', () => {
  const build = (ref, type) => buildComment({target: {ref, prNumbers: [11, 12]}, thread: {type}, release: '4.2.0', repo});
  const link = `[Mage-OS 4.2.0](https://github.com/${repo}/releases/tag/4.2.0)`;
  expect(build('magento/magento2#1', 'Issue')).toBe(`This was fixed in ${link}, via ${repo}#11, ${repo}#12.\n\n${MARKER}: 4.2.0 -->`);
  expect(build('magento/magento2#2', 'PullRequest')).toMatch(`This was published in ${link}`);
  expect(buildComment({target: {ref: `${repo}#11`, prNumbers: [11]}, thread: {type: 'PullRequest'}, release: '4.2.0', repo}))
    .toMatch(`${link}.\n`);
});

describe('GithubClient.getThreads', () => {
  const node = (bodies, hasPreviousPage = false) => ({issueOrPullRequest: {
    __typename: 'Issue', state: 'OPEN', locked: false,
    comments: {nodes: bodies.map(body => ({body})), pageInfo: {hasPreviousPage, startCursor: 'CURSOR'}},
  }});
  const clientFor = (...answers) => {
    const fetchFn = jest.fn();
    answers.forEach(answer => fetchFn.mockResolvedValueOnce({ok: true, json: async () => answer}));
    return {fetchFn, client: new GithubClient('token', fetchFn)};
  };

  test('looks for the marker in older comments', async () => {
    const {client, fetchFn} = clientFor({data: {t0: node(['new'], true)}}, {data: {t0: node([`x ${MARKER}: 4.1.0 -->`])}});
    expect((await client.getThreads(['magento/magento2#1'], MARKER)).get('magento/magento2#1').announced).toBe(true);
    expect(fetchFn.mock.calls[1][1].body).toContain('CURSOR');
  });

  test('tolerates missing threads but no other error', async () => {
    const missing = clientFor({data: {t0: {issueOrPullRequest: null}}, errors: [{type: 'NOT_FOUND', message: 'gone'}]});
    expect((await missing.client.getThreads(['magento/magento2#1'], MARKER)).size).toBe(0);
    const broken = clientFor({data: {t0: null}, errors: [{type: 'FORBIDDEN', message: 'denied'}]});
    await expect(broken.client.getThreads(['magento/magento2#1'], MARKER)).rejects.toThrow('denied');
  });
});

test('listMergedPullRequests only returns pull requests merged within the release', async () => {
  const node = (number, oid, mergedAt = '2026-12-01T00:00:00Z', nameWithOwner = repo) => ({
    number, title: 'T', body: '', mergedAt, mergeCommit: oid && {oid}, repository: {nameWithOwner},
    labels: {nodes: [{name: 'bug'}]}, closingIssuesReferences: {nodes: [{number: 9, repository: {nameWithOwner: repo}}]},
  });
  const nodes = [node(1, 'aaa'), node(2, 'later'), node(3, null, null), node(4, 'aaa', undefined, 'someone/fork')];
  const answers = [{commits: [{sha: 'aaa'}]}, {data: {repository: {c0: {associatedPullRequests: {nodes}}}}}];
  const client = new GithubClient('token', async () => ({ok: true, json: async () => answers.shift()}));
  expect(await client.listMergedPullRequests(repo, '4.1.0', '4.2.0')).toEqual([
    expect.objectContaining({number: 1, labels: ['bug'], closingIssues: [`${repo}#9`]}),
  ]);
});
