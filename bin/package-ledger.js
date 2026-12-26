/**
 * Run with
 *
 * node bin/package-ledger.js verify --ledger=resource/ledger/mirror.tsv --satisOutputDir=build --repoUrl=https://mirror.mage-os.org/
 */

const fs = require('fs');
const path = require('path');
const parseOptions = require('parse-options');
const ledger = require('../src/package-ledger');
const refLedger = require('../src/ref-ledger');

const options = parseOptions(
  `command $ledger $satisOutputDir $packagesDir $repoUrl $baseUrl $mode $expectDiff $times $defaultTime $target $mageosRelease $publishTag $refs $pendingRefs @allowAliasRepoint @incremental @update @checkTimes @help|h`,
  process.argv
);

const commands = {guard, base, seed, verify, audit, bootstrap};

if (options.help || !commands[options.command] || !options.ledger) {
  console.log(`Maintain and check the package ledger of a composer repository.

Usage:
  node bin/package-ledger.js COMMAND --ledger=FILE [OPTIONS]

Commands:
  guard      Check the inputs of a deploy before anything is built
  base       Fetch the packages.json and include files of the live repository into an empty satis output dir,
             for an incremental build, and check them against the ledger
  seed       Write the published-time of every ledger entry into an empty satis output dir, before running satis
  verify     Compare the packages satis was run over against the ledger, before deploying them
  audit      Compare the metadata a live repository serves against the ledger
  bootstrap  Create the ledger of a repository that is already live

Options:
  --ledger=            The ledger file, for example resource/ledger/mirror.tsv
  --satisOutputDir=    base, seed, verify: The satis output dir (default: build)
  --packagesDir=       verify: The dir containing the package archives (default: {satisOutputDir}/packages)
  --repoUrl=           base, verify, audit, bootstrap: Repository base URL (for example https://mirror.mage-os.org/)
  --baseUrl=           base: Where to fetch the live metadata from (default: --repoUrl)
  --mode=              verify: "gate" fails on changed or missing published packages, "report" only lists them (default: gate)
  --expectDiff=        verify: Comma separated globs of archive paths that are expected to differ from the ledger
  --allowAliasRepoint  verify: Accept changed magento/* alias metapackages that require the highest mage-os/* version
                       replacing them in this build
  --incremental        verify: Check versions without an archive in --packagesDir by their metadata,
                       as an incremental build only contains the archives it built
  --update             verify: Write new and changed versions to the ledger if the gate passed
  --refs=              verify: The ref ledger to add the tags in --pendingRefs to on --update,
                       for example resource/ledger/mirror-refs.tsv
  --pendingRefs=       verify: The tags the generator processed (its --refsOut file). Only tags all of whose
                       versions are in the updated ledger are recorded
  --checkTimes         audit: Also check the p2 metadata composer 2 reads, including the published-time of
                       every version (one request per package)
  --target=            guard: "production" or "preview"
  --mageosRelease=     guard: The Mage-OS release the deploy builds, if any
  --publishTag=        guard: "true" if the deploy publishes the release tag, otherwise "false"
  --times=             bootstrap: TSV file with name, version, published-time and source of known publication times
  --defaultTime=       bootstrap: published-time for versions not listed in --times
`);
  process.exit(1);
}

function requireOption(name) {
  if (!options[name]) {
    throw new Error(`--${name} is required for ${options.command}`);
  }
  return options[name];
}

const RETRY_DELAYS = [1000, 5000, 15000];

/** Errors are marked unreachable if the server gave no usable answer, as opposed to one that is wrong. */
async function fetchText(url) {
  for (let attempt = 0; ; attempt++) {
    let error;
    try {
      const response = await fetch(url, {signal: AbortSignal.timeout(60000)});
      if (response.ok) {
        return await response.text();
      }
      error = Object.assign(new Error(`HTTP ${response.status} for ${url}`), {
        status: response.status,
        unreachable: response.status >= 500 || response.status === 429,
      });
    } catch (exception) {
      error = Object.assign(new Error(`${exception.message} for ${url}`), {unreachable: true});
    }
    if (!error.unreachable || attempt === RETRY_DELAYS.length) {
      throw error;
    }
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS[attempt]));
  }
}

async function fetchJson(url) {
  const text = await fetchText(url);
  try {
    return JSON.parse(text);
  } catch (exception) {
    throw new Error(`Invalid JSON in ${url}: ${exception.message}`);
  }
}

function report(results, title) {
  console.log(ledger.formatReport(results, {title}));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ledger.formatReport(results, {title, markdown: true, limit: 2000}) + '\n');
  }
}

function fail(failures) {
  failures.forEach(failure => console.log(`FAILED: ${failure}`));
  process.exitCode = 1;
}

async function guard() {
  const target = requireOption('target');
  if (!['production', 'preview'].includes(target)) {
    throw new Error(`Unknown target "${target}"`);
  }
  if (!['true', 'false'].includes(options.publishTag)) {
    throw new Error('--publishTag must be "true" or "false"');
  }
  const failures = ledger.guardFailures(ledger.readLedger(options.ledger), {
    target,
    mageosRelease: options.mageosRelease || '',
    publishTag: options.publishTag === 'true',
  });
  failures.length > 0 ? fail(failures) : console.log('Deploy inputs are fine');
}

async function base() {
  const repoUrl = requireOption('repoUrl');
  const baseUrl = options.baseUrl || repoUrl;
  const satisOutputDir = options.satisOutputDir || 'build';
  const rows = ledger.readLedger(options.ledger);
  let files;
  try {
    files = await ledger.fetchBaseMetadata(baseUrl, fetchText);
  } catch (exception) {
    return fail([
      exception.message || String(exception),
      `Could not fetch the live metadata of ${baseUrl}. Retry, or deploy with full_rebuild if the repository has no valid metadata`,
    ]);
  }
  const {results, failures} = ledger.baseMetadataFailures(rows, files, repoUrl);
  results && report(results, `Live metadata of ${baseUrl} against ${path.basename(options.ledger)}`);
  if (failures.length > 0) {
    return fail([
      ...failures,
      `The live metadata of ${baseUrl} does not match the ledger, so an incremental build can not be based on it. Deploy with full_rebuild`,
    ]);
  }
  ledger.writeBaseMetadata(files, satisOutputDir);
  console.log(`Wrote the live metadata of ${rows.length} versions to ${satisOutputDir}`);
}

async function seed() {
  const count = ledger.writeSeeds(ledger.readLedger(options.ledger), options.satisOutputDir || 'build');
  console.log(`Seeded published-time for ${count} package metadata files`);
}

async function verify() {
  const mode = options.mode || 'gate';
  if (!['gate', 'report'].includes(mode)) {
    throw new Error(`Unknown mode "${mode}"`);
  }
  if (options.update && mode !== 'gate') {
    throw new Error('--update requires --mode=gate');
  }
  if (options.pendingRefs && !(options.update && options.refs)) {
    throw new Error('--pendingRefs requires --update and --refs');
  }
  const satisOutputDir = options.satisOutputDir || 'build';
  const repoUrl = requireOption('repoUrl');
  const results = await ledger.verifyBuild(ledger.readLedger(options.ledger), {
    satisOutputDir,
    packagesDir: options.packagesDir || path.join(satisOutputDir, 'packages'),
    repoUrl,
    expectDiff: (options.expectDiff || '').split(',').filter(Boolean),
    allowAliasRepoint: options.allowAliasRepoint,
    incremental: options.incremental,
  });
  report(results, `Package ledger ${path.basename(options.ledger)} (${mode})`);

  const failures = [
    ...ledger.packagesJsonProblems(JSON.parse(fs.readFileSync(path.join(satisOutputDir, 'packages.json'), 'utf8')), repoUrl),
    ...ledger.gateFailures(results),
  ];
  // Metadata composer must not read, such as a source to fall back to, also fails a report
  const invalidMetadata = results.some(({entry}) => entry && entry.metadataProblems);
  if (failures.length > 0 && (mode === 'gate' || invalidMetadata)) {
    return fail(failures);
  }
  if (options.update) {
    const rows = ledger.nextRows(results);
    if (options.pendingRefs) {
      const pending = JSON.parse(fs.readFileSync(options.pendingRefs, 'utf8'));
      const merged = refLedger.mergeRefs(refLedger.readRefs(options.refs), pending, rows);
      refLedger.writeRefs(options.refs, merged.rows);
      console.log(`Recorded ${merged.recorded} tags in ${options.refs}`);
      merged.notPublished.forEach(ref => console.log(`Not recorded, it built versions that are not in the ledger: ${ref}`));
    }
    ledger.writeLedger(options.ledger, rows);
    console.log(`Updated ${options.ledger}`);
  }
}

/** Exits 1 if the repository differs from the ledger, 2 if that could not be checked. */
async function audit() {
  try {
    await compareRepository();
  } catch (exception) {
    if (exception.unreachable) {
      throw exception;
    }
    fail([exception.message || String(exception)]);
  }
}

async function compareRepository() {
  const repoUrl = requireOption('repoUrl');
  const rows = ledger.readLedger(options.ledger);
  const packagesJson = await fetchJson(`${repoUrl.replace(/\/$/, '')}/packages.json`);
  const problems = ledger.packagesJsonProblems(packagesJson, repoUrl);
  if (problems.length > 0) {
    fail(problems);
  }
  for (const fromMetadataUrl of options.checkTimes ? [false, true] : [false]) {
    const source = fromMetadataUrl ? 'p2 metadata' : 'include files';
    const entries = await ledger.fetchRepoEntries(repoUrl, fetchJson, {fromMetadataUrl, packagesJson});
    const results = ledger.classify(rows, entries);
    report(results, `Package ledger ${path.basename(options.ledger)} audit of ${repoUrl} ${source}`);

    const {unchanged, problems} = ledger.summarize(results);
    if (unchanged !== results.length || problems > 0) {
      fail([`The ${source} of ${repoUrl} do not match the ledger`]);
    }
  }
}

async function bootstrap() {
  if (fs.existsSync(options.ledger)) {
    throw new Error(`${options.ledger} already exists`);
  }
  const times = options.times ? ledger.parseTimes(fs.readFileSync(options.times, 'utf8')) : new Map();
  const entries = await ledger.fetchRepoEntries(requireOption('repoUrl'), fetchJson);
  const rows = ledger.bootstrapRows(entries, times, {defaultTime: options.defaultTime});
  ledger.writeLedger(options.ledger, rows);

  const bySource = {};
  rows.forEach(row => bySource[row.source] = (bySource[row.source] || 0) + 1);
  console.log(`Wrote ${rows.length} versions to ${options.ledger}`, bySource);
}

commands[options.command]().catch(exception => {
  console.log(exception.message || exception);
  // A difference found before the error still counts
  process.exit(process.exitCode || 2);
});
