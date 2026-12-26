const fs = require('fs');
const {pipeline} = require('stream/promises');
const repo = require('./repository');
const {isVersionGreaterOrEqual} = require('./utils');
const zip = require('jszip');
const {
  createPackagesForRef,
  createPackageForRef,
  createMetaPackageFromRepoDir,
  archiveFilePath,
  createComposerJsonOnlyPackage
} = require('./package-modules');
const repositoryBuildDefinition = require('./type/repository-build-definition');
const packageDefinition = require('./type/package-definition');
const packageReplacement = require('./type/package-replacement');
const buildState = require('./type/build-state');


/**
 *
 * @param {String} url
 * @param {String} fromTag
 * @param {Array<String>} skipTags
 * @returns {Promise<Array<String>>}
 */
async function listTagsFrom(url, fromTag, skipTags) {
  return (await repo.listTags(url))
    .filter(tag => isVersionGreaterOrEqual(tag, fromTag))
    .filter(tag => skipTags && skipTags[tag] ? skipTags[tag]() : true);
}

/**
 * @param {String} archiveDir
 */
async function copyAdditionalPackages(archiveDir) {
  const dir = `${__dirname}/../resource/additional-packages`;
  const dest = `${archiveDir}/additional`

  if (fs.existsSync(dir)) {
    if (!fs.existsSync(dest)) fs.mkdirSync(dest, {recursive: true});

    fs.readdir(dir, (err, files) => {
      if (err) {
        console.log('' + err);
        return;
      }
      const archives = (files || [])
        .filter(file => file.slice(-4) === '.zip')
        .filter(file => ! fs.existsSync(`${dest}/${file}`));
      console.log(`Copying ${archives.length} additional archive(s) into build directory.`);
      archives.map(file => {
        fs.copyFile(`${dir}/${file}`, `${dest}/${file}`, err => err && console.log(err))
      })
    })
  }
}

/**
 * @param {repositoryBuildDefinition} instruction
 * @param {packageDefinition} pkg
 * @returns {Array<String>} Packaged tags
 */
async function createMetaPackagesFromRepoDir(instruction, pkg) {
  const tags = await listTagsFrom(instruction.repoUrl, instruction.fromTag, instruction.skipTags);
  console.log(`Versions to process: ${tags.join(', ')}`);
  const built = [];
  for (const tag of tags) {
    console.log(`Processing ${tag}`);

    let release = new buildState({
      ref: tag,
      fallbackVersion: tag,
      dependencyVersions: (instruction.fixVersions?.[tag] ?? {})
    });

    try {
      await createMetaPackageFromRepoDir(
        instruction,
        pkg,
        release
      );
      built.push(tag);
    } catch (exception) {
      console.log(exception.message || exception);
    }
  }
  return built;
}

/**
 * @param {repositoryBuildDefinition} instruction
 * @param {packageDefinition} pkg
 * @returns {Array<String>} Packaged tags
 */
async function createPackagesSinceTag(instruction, pkg) {
  const tags = await listTagsFrom(instruction.repoUrl, instruction.fromTag, instruction.skipTags);
  console.log(`Versions to process: ${tags.join(', ')}`);
  const built = [];
  for (const tag of tags) {
    console.log(`Processing ${tag}`);

    let release = new buildState({
      ref: tag,
      dependencyVersions: (instruction.fixVersions?.[tag] ?? {})
    });

    try {
      await createPackagesForRef(
        instruction,
        pkg,
        release
      );
      built.push(tag)
    } catch (exception) {
      console.log(exception.message || exception);
    }
  }
  return built;
}

/**
 * @param {repositoryBuildDefinition} instruction
 * @param {packageDefinition} pkg
 * @returns {Array<String>} Packaged tags
 */
async function createPackageSinceTag(instruction, pkg) {
  const tags = await listTagsFrom(instruction.repoUrl, instruction.fromTag, instruction.skipTags);
  const built = [];

  console.log(`Versions to process: ${tags.join(', ')}`);

  for (const tag of tags) {
    console.log(`Processing ${tag}`);

    // Note: if the composerJsonFile ends with the "template.json" the composer dependencies will be calculated
    // This is only used for non-mirror magento2-base-package builds
    pkg.composerJsonFile = null;
    if (pkg.composerJsonPath && pkg.composerJsonPath.length) {
      let composerJsonFile = pkg.composerJsonPath
        .replace('composer-templates', 'history')
        .replace('template.json', `${tag}.json`);
      composerJsonFile = fs.existsSync(composerJsonFile)
        ? composerJsonFile
        : pkg.composerJsonPath;

      pkg.composerJsonFile = composerJsonFile;
    }

    let release = new buildState({
      ref: tag,
      dependencyVersions: (instruction.fixVersions?.[tag] ?? {})
    });

    try {
      await createPackageForRef(
        instruction,
        pkg,
        release
      );
      built.push(tag);
    } catch (exception) {
      console.log(exception.message || exception);
    }
  }
  return built;
}

/**
 * @param {packageReplacement} pkg
 * @return {void}
 */
async function replacePackageFiles(pkg) {
  const packageFilePath = archiveFilePath(pkg.name, pkg.version);
  if (!fs.existsSync(packageFilePath)) {
    throw {message: `Could not find archive ${packageFilePath} for replacement: ${pkg.name}:${pkg.version}.`};
  }

  const contents = await zip.loadAsync(await fs.promises.readFile(packageFilePath));

  for (const file of pkg.files) {
    const replacementFilePath = `${__dirname}/../resource/replace/${pkg.name}/${pkg.version}/${file}`;
    if (!fs.existsSync(replacementFilePath)) {
      throw {message: `Replacement file does not exist: ${replacementFilePath}`};
    }
    contents.file(
      file,
      fs.readFileSync(replacementFilePath),
      {date: new Date('2022-02-22 22:02:22.000Z'), unixPermissions: '644'}
    );
  }

  const stream = contents.generateNodeStream({streamFiles: false, platform: 'UNIX'});
  await pipeline(stream, fs.createWriteStream(packageFilePath));
}

/**
 * @param {repositoryBuildDefinition} instruction
 * @param {Object} metapackage
 * @param {buildState} releaseContext
 * @returns {Array<String>} Packaged tags
 */
async function createMetaPackagesSinceTag(instruction, metapackage, releaseContext) {
  const packageName = `${instruction.vendor}/${metapackage.name}`;
  const tags = await listTagsFrom(
    instruction.repoUrl,
    metapackage.fromTag || instruction.fromTag,
    instruction.skipTags
  );
  console.log(`Versions to process for metapackage ${packageName}: ${tags.join(', ')}`);

  for (const tag of tags) {
    console.log(`Processing ${tag}`);
    let release = new buildState({
      ref: tag,
      composerRepoUrl: releaseContext.composerRepoUrl,
      fallbackVersion: tag,
      dependencyVersions: (instruction.fixVersions?.[tag] ?? {})
    });

    try {
      assertHistory(instruction, metapackage, packageName, tag);
    } catch (exception) {
      console.log(exception.message);
      continue;
    }

    await createComposerJsonOnlyPackage(
      instruction,
      release,
      packageName,
      tag,
      async composerConfig => {
        if (metapackage.transform) {
          for (const fn of metapackage.transform) {
            composerConfig = await fn(composerConfig, instruction, metapackage, release);
          }
        }

        if (instruction.transform[packageName]) {
          for (const fn of instruction.transform[packageName]) {
            composerConfig = await fn(composerConfig, instruction, metapackage, release);
          }
        }

        return composerConfig;
      }
    );
  }
  return tags;
}

/**
 * Without a history file the metapackage requires the newest tag of each
 * dependency in its template, and the version is published and frozen with
 * whatever that was on the day it was built. The metapackages listed in
 * instruction.requireHistory also require each other at the exact version, so
 * none of them is built for a tag until all of the listed files exist.
 *
 * @param {repositoryBuildDefinition} instruction
 * @param {Object} metapackage
 * @param {String} packageName
 * @param {String} tag
 */
function assertHistory(instruction, metapackage, packageName, tag) {
  if (!instruction.requireHistory?.includes(metapackage.name)) return;

  const missing = instruction.requireHistory
    .map(name => `resource/history/${instruction.vendor}/${name}/${tag}.json`)
    .filter(file => !fs.existsSync(`${__dirname}/../${file}`));
  if (missing.length) {
    // An Error rather than a {message} object, so the tag counts as a failure worth retrying.
    throw new Error(`Not building ${packageName} ${tag}: no release history file ${missing.join(', ')}`);
  }
}

/**
 * @param {repositoryBuildDefinition} instruction
 * @param {buildState} releaseContext
 * @returns {Promise<void>}
 */
async function processMirrorInstruction(instruction, releaseContext) {
  let tags = [];

  await Promise.all(
    instruction.extraRefToRelease.map(
      extra => repo.createTagForRef(instruction.repoUrl, extra.ref, extra.release, 'Mage-OS Extra Ref', extra.details)
    )
  );

  for (const pkg of (instruction.packageDirs)) {
    console.log(`Packaging ${pkg.label}`);
    tags = await createPackagesSinceTag(instruction, pkg)
    console.log(pkg.label, tags);
  }

  for (const pkg of (instruction.packageIndividual)) {
    console.log(`Packaging ${pkg.label}`);
    tags = await createPackageSinceTag(instruction, pkg);
    console.log(pkg.label, tags);
  }

  for (const pkg of (instruction.packageMetaFromDirs)) {
    console.log(`Packaging ${pkg.label}`);
    tags = await createMetaPackagesFromRepoDir(instruction, pkg);
    console.log(pkg.label, tags);
  }

  for (const packageReplacement of (instruction.packageReplacements)) {
    await replacePackageFiles(packageReplacement);
  }

  for (const metapackage of instruction.extraMetapackages) {
    console.log(`Packaging ${metapackage.name}`);
    tags = await createMetaPackagesSinceTag(instruction, metapackage, releaseContext);
  }

  repo.clearCache();
}

module.exports = {
  assertHistory,
  copyAdditionalPackages,
  processMirrorInstruction
}
