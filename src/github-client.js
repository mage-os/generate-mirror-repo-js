const API = 'https://api.github.com';

const chunk = (items, size) => items.length ? [items.slice(0, size), ...chunk(items.slice(size), size)] : [];

/**
 * The GitHub API calls needed to comment on released threads. Requires Node.js 18+ for fetch.
 */
class GithubClient {
  constructor(token, fetchFn = fetch) {
    this.token = token;
    this.fetch = fetchFn;
  }

  async request(method, path, body) {
    const response = await this.fetch(`${API}/${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'User-Agent': 'mage-os-release-comments',
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) {
      const error = new Error(`${method} ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async graphql(query) {
    const {data, errors = []} = await this.request('POST', 'graphql', {query});
    // A thread that was deleted or transferred is reported as null, everything else is a failure
    const failures = errors.filter(error => error.type !== 'NOT_FOUND');
    if (failures.length || !data) throw new Error(`GraphQL: ${(failures[0] || {}).message || 'no data'}`);
    return data;
  }

  async paginate(path, pick) {
    const items = [];
    for (let page = 1; ; page++) {
      const batch = pick(await this.request('GET', `${path}?per_page=100&page=${page}`));
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  }

  async listTags(repo) {
    return (await this.paginate(`repos/${repo}/tags`, tags => tags)).map(tag => tag.name);
  }

  async listMergedPullRequests(repo, from, to) {
    const [owner, name] = repo.split('/');
    const commits = await this.paginate(
      `repos/${repo}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}`,
      comparison => comparison.commits
    );
    const released = new Set(commits.map(commit => commit.sha));
    const prs = new Map();
    for (const shas of chunk(commits.map(commit => commit.sha), 25)) {
      const {repository} = await this.graphql(`{repository(owner: "${owner}", name: "${name}") {
        ${shas.map((sha, i) => `c${i}: object(oid: "${sha}") {... on Commit {associatedPullRequests(first: 10) {nodes {
          number title body mergedAt mergeCommit {oid}
          repository {nameWithOwner}
          labels(first: 50) {nodes {name}}
          closingIssuesReferences(first: 50) {nodes {number repository {nameWithOwner}}}
        }}}}`).join('\n')}
      }}`);
      Object.values(repository).flatMap(commit => commit.associatedPullRequests.nodes)
        // A later pull request can contain the same commits, for example when syncing branches
        .filter(pr => pr.mergedAt && pr.mergeCommit && released.has(pr.mergeCommit.oid))
        .filter(pr => pr.repository.nameWithOwner === repo)
        .forEach(pr => prs.set(pr.number, {
          number: pr.number,
          title: pr.title,
          body: pr.body,
          mergedAt: pr.mergedAt,
          labels: pr.labels.nodes.map(label => label.name),
          closingIssues: pr.closingIssuesReferences.nodes.map(i => `${i.repository.nameWithOwner}#${i.number}`),
        }));
    }
    return [...prs.values()];
  }

  /**
   * Return the state of each thread by reference, and whether one of its comments contains the marker.
   */
  async getThreads(refs, marker) {
    const threads = new Map();
    let pending = refs.map(ref => ({ref, before: null}));
    while (pending.length) {
      const older = [];
      for (const batch of chunk(pending, 20)) {
        const data = await this.graphql(`{${batch.map(({ref, before}, i) => {
          const [, owner, name, number] = ref.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
          const fields = `state locked comments(last: 100${before ? `, before: "${before}"` : ''}) {
            nodes {body} pageInfo {hasPreviousPage startCursor}
          }`;
          return `t${i}: repository(owner: "${owner}", name: "${name}") {issueOrPullRequest(number: ${number}) {
            __typename ... on Issue {${fields}} ... on PullRequest {${fields}}
          }}`;
        }).join('\n')}}`);
        batch.forEach(({ref}, i) => {
          const node = data[`t${i}`] && data[`t${i}`].issueOrPullRequest;
          if (!node) return;
          const announced = node.comments.nodes.some(comment => comment.body.includes(marker));
          threads.set(ref, {type: node.__typename, state: node.state, locked: node.locked, announced});
          const {hasPreviousPage, startCursor} = node.comments.pageInfo;
          if (!announced && hasPreviousPage) older.push({ref, before: startCursor});
        });
      }
      pending = older;
    }
    return threads;
  }

  comment(ref, body) {
    const [repo, number] = ref.split('#');
    return this.request('POST', `repos/${repo}/issues/${number}/comments`, {body});
  }
}

module.exports = {GithubClient};
