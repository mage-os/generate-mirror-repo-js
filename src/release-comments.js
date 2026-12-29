const {compareVersions} = require('./utils');

const OWN_OWNER = 'mage-os';
const UPSTREAM_OWNER = 'magento';

// Present in every comment, whatever the release: a thread is only ever commented on once,
// for the first release that contains the change.
const MARKER = '<!-- mage-os-release-comment';

const EXCLUDED_LABELS = ['skip-changelog', 'security'];

const REF = String.raw`(?:[\w.-]+/[\w.-]+)?#\d+\b`;
const REF_LIST = String.raw`${REF}(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*|\s*\(upstream:?\s*)${REF})*`;
const FIXES = String.raw`(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)`;
const BACKPORTS = String.raw`(?:back-?port(?:s|ed)?|port(?:s|ed)?|cherry[- ]?pick(?:s|ed)?)(?:\s+(?:of|from))?`;
const CLAIM = new RegExp(
  String.raw`(\b(?:not|never|partially)\s+|n't\s+)?\b(?:${FIXES}|${BACKPORTS}):?\s+(?:(?:PR|pull request|issue)\s+)?(${REF_LIST})`,
  'gi'
);

/**
 * Drop what is not prose (comments, code), and reduce links to the owner/repo#number form.
 */
function normalizeText(text) {
  return (text || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '')
    .replace(/https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#][^\s)\]]*)?/g, '$1#$2')
    .replace(/\[[^\]\n]*\]\(([\w.-]+\/[\w.-]+#\d+)\)/g, '$1');
}

function toFullRefs(text, defaultRepo) {
  return (text.match(new RegExp(REF, 'g')) || []).map(ref => ref.startsWith('#') ? defaultRepo + ref : ref);
}

const ownerOf = ref => ref.split('/')[0];

/**
 * Return the references a pull request says it fixes or backports.
 *
 * Pull requests also mention threads they do not resolve ("related", "tried and reverted"), so a
 * reference only counts right after a keyword. The other upstream mentions are returned separately,
 * for a maintainer to look at.
 */
function extractReferences(pr, defaultRepo) {
  const text = `${normalizeText(pr.title)}\n\n${normalizeText(pr.body)}`;
  const isKnownOwner = ref => [OWN_OWNER, UPSTREAM_OWNER].includes(ownerOf(ref));

  const claimed = new Set((pr.closingIssues || []).filter(isKnownOwner));
  for (const [, negation, refs] of text.matchAll(CLAIM)) {
    if (negation) continue;
    toFullRefs(refs, defaultRepo).filter(isKnownOwner).forEach(ref => claimed.add(ref));
  }

  const mentioned = new Set(
    toFullRefs(text, defaultRepo).filter(ref => ownerOf(ref) === UPSTREAM_OWNER && !claimed.has(ref))
  );
  return {claimed: [...claimed], mentioned: [...mentioned]};
}

/**
 * Remove reverts together with what they revert. Newest first, so that reverting a revert
 * restores the original pull request.
 */
function dropReverted(prs, defaultRepo) {
  const dropped = new Set();
  [...prs].sort((a, b) => b.mergedAt.localeCompare(a.mergedAt)).forEach(pr => {
    const reverted = [...normalizeText(pr.body).matchAll(new RegExp(String.raw`\breverts\s+(${REF})`, 'gi'))]
      .flatMap(match => toFullRefs(match[1], defaultRepo));
    if (!reverted.length) return;
    if (!dropped.has(pr.number)) {
      reverted.filter(ref => ref.startsWith(`${defaultRepo}#`)).forEach(ref => dropped.add(Number(ref.split('#')[1])));
    }
    dropped.add(pr.number);
  });
  return prs.filter(pr => !dropped.has(pr.number));
}

/**
 * Return the stable release tag that precedes the given release.
 */
function findPreviousRelease(tags, release) {
  const previous = tags
    .filter(tag => /^\d+\.\d+\.\d+$/.test(tag) && compareVersions(tag, release) < 0)
    .sort(compareVersions)
    .pop();
  if (!previous) throw new Error(`Unable to find the release before ${release}`);
  return previous;
}

/**
 * Map every thread to comment on to the pull requests that are the reason for it.
 */
function collectTargets(prs, repo) {
  const targets = new Map();
  const mentions = new Map();
  const add = (map, ref, number) => map.set(ref, [...(map.get(ref) || []), number]);

  dropReverted(prs, repo)
    .filter(pr => !(pr.labels || []).some(label => EXCLUDED_LABELS.includes(label)))
    .sort((a, b) => a.number - b.number)
    .forEach(pr => {
      const {claimed, mentioned} = extractReferences(pr, repo);
      const own = `${repo}#${pr.number}`;
      add(targets, own, pr.number);
      claimed.filter(ref => ref !== own).forEach(ref => add(targets, ref, pr.number));
      mentioned.forEach(ref => add(mentions, ref, pr.number));
    });

  return {
    targets: [...targets].map(([ref, prNumbers]) => ({ref, prNumbers})),
    mentions: [...mentions]
      .filter(([ref]) => !targets.has(ref))
      .map(([ref, prNumbers]) => ({ref, prNumbers})),
  };
}

/**
 * Return why a thread must not be commented on, or an empty string.
 */
function skipReason(target, thread) {
  if (!thread) return 'not found';
  if (thread.announced) return 'already has a release comment';
  if (thread.locked) return 'locked';
  if (thread.type === 'Issue' && thread.state === 'OPEN' && ownerOf(target.ref) === OWN_OWNER) return 'still open';
  return '';
}

function buildComment({target, thread, release, repo}) {
  const verb = thread.type === 'Issue' ? 'fixed' : 'published';
  const via = target.prNumbers.map(number => `${repo}#${number}`).filter(ref => ref !== target.ref);
  return `This was ${verb} in [Mage-OS ${release}](https://github.com/${repo}/releases/tag/${release})`
    + (via.length ? `, via ${via.join(', ')}` : '')
    + `.\n\n${MARKER}: ${release} -->`;
}

module.exports = {
  MARKER,
  buildComment,
  collectTargets,
  dropReverted,
  extractReferences,
  findPreviousRelease,
  skipReason,
};
