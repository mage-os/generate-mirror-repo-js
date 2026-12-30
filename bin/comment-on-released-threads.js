#!/usr/bin/env node

const fs = require('fs');
const parseOptions = require('parse-options');
const {GithubClient} = require('../src/github-client');
const {MARKER, buildComment, collectTargets, findPreviousRelease, skipReason} = require('../src/release-comments');

const options = parseOptions('$repo $release $previousRelease @post @help|h', process.argv);

if (options.help || !options.release) {
  console.log(`Comment "This was fixed/published in Mage-OS x.y.z" on the pull requests in a release, the
issues they fix, and the upstream issues and pull requests they fix or backport.

Usage:
  GITHUB_TOKEN=... node bin/comment-on-released-threads.js --release=x.y.z [OPTIONS]

Options:
  --release=          Mage-OS release, must be tagged
  --previousRelease=  Release to compare with (default: the preceding stable tag)
  --repo=             Repository to read the pull requests from (default: mage-os/mageos-magento2)
  --post              Post the comments. Without it they are only listed.
`);
  process.exit(options.help ? 0 : 1);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const {release, post} = options;
  const repo = options.repo || 'mage-os/mageos-magento2';
  if (!/^\d+\.\d+\.\d+$/.test(release)) throw new Error(`"${release}" is not a stable release version`);
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set');

  const github = new GithubClient(process.env.GITHUB_TOKEN);
  const previous = options.previousRelease || findPreviousRelease(await github.listTags(repo), release);
  const prs = await github.listMergedPullRequests(repo, previous, release);
  const {targets, mentions} = collectTargets(prs, repo);
  const threads = await github.getThreads(targets.map(target => target.ref), MARKER);

  const lines = [];
  const print = line => {
    console.log(line);
    lines.push(line);
  };

  print(`## Release comments for ${repo} ${previous}...${release}${post ? '' : ' (dry run)'}\n`);
  print('| Thread | Pull requests | Comment |\n|---|---|---|');
  let failed = 0;
  let aborted = false;
  for (const target of targets) {
    const thread = threads.get(target.ref);
    const reason = skipReason(target, thread);
    let result = `skipped: ${reason}`;
    if (!reason && aborted) {
      result = 'not posted: stopped after GitHub refused a comment';
    } else if (!reason && !post) {
      // The marker is an HTML comment on its own line, invisible on GitHub
      result = `would post: ${buildComment({target, thread, release, repo}).split('\n')[0]}`;
    } else if (!reason) {
      try {
        const {html_url: url} = await github.comment(target.ref, buildComment({target, thread, release, repo}));
        result = `[posted](${url})`;
        await sleep(3000); // GitHub's secondary rate limit targets bursts of new content
      } catch (error) {
        failed++;
        // Do not keep going against a rate limit or a token that may not comment
        aborted = [401, 403, 429].includes(error.status);
        console.error(error.message);
        result = 'failed';
      }
    }
    print(`| ${target.ref} | ${target.prNumbers.map(number => `${repo}#${number}`).join(', ')} | ${result} |`);
  }

  if (mentions.length) {
    print('\n### Upstream threads that are only mentioned\n');
    print('No comment is posted here. If one of these was fixed or backported, write `Fixes magento/magento2#N`');
    print('or `Backport of magento/magento2#N` in the pull request description and run this again.\n');
    mentions.forEach(({ref, prNumbers}) => print(`- ${ref} in ${prNumbers.map(number => `${repo}#${number}`).join(', ')}`));
  }

  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  if (failed) throw new Error(`${failed} comment(s) failed. Run again to post the missing ones.`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
