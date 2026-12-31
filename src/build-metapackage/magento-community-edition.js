const {
  getVersionStability,
  setDependencyVersions,
  getAdditionalConfiguration
} = require('../package-modules');
const buildState = require('../type/build-state');
const metapackageDefinition = require('../type/metapackage-definition');
const repositoryBuildDefinition = require('../type/repository-build-definition');

// A path inside a module of the monorepo, such as app/code/Magento/Wishlist/BackwardCompatibility/Customer/
const MODULE_PATH = /^app\/code\/[^/]+\/[^/]+(\/|$)/;

/**
 * Remove PSR-4 paths that point into a module of the monorepo.
 *
 * The project copies its autoload rules from the monorepo's root composer.json. A root rule can point into a
 * module, for example to load classes that a module keeps under another module's namespace. A project installs
 * that module in vendor/, where the module's own composer.json declares the rule, so the copied path never exists.
 *
 * @param {{}} autoload
 * @returns {{}}
 */
function removeModulePaths(autoload) {
  const psr4 = autoload['psr-4'];
  if (!psr4) {
    return autoload;
  }
  const isOutsideModules = path => !MODULE_PATH.test(path);
  const rules = Object.entries(psr4)
    .map(([prefix, paths]) => [prefix, Array.isArray(paths) ? paths.filter(isOutsideModules) : paths])
    .filter(([, paths]) => Array.isArray(paths) ? paths.length > 0 : isOutsideModules(paths));

  return {...autoload, 'psr-4': Object.fromEntries(rules)};
}

/**
 * @param {{}} composerConfig
 * @param {repositoryBuildDefinition} instruction
 * @param {metapackageDefinition} metapackage
 * @param {buildState} release
 */
async function transformMagentoCommunityEditionProject(composerConfig, instruction, metapackage, release) {
  const packageName = `${instruction.vendor}/${metapackage.name}`;
  const productName = `${instruction.vendor}/` + metapackage.name.replace('project-', 'product-');
  const version = release.version || release.dependencyVersions[packageName] || release.ref;

  // read release history or dependencies-template for project metapackage
  const additionalConfig = await getAdditionalConfiguration(packageName, release.ref, release.dependencyPins, release.baselineRef)

  // If this is not a new release, and additionalConfig looks like a full composer config, use it directly.
  if (release.dependencyVersions['*'] === undefined && additionalConfig['prefer-stable'] !== undefined) {
    return additionalConfig;
  }

  composerConfig = Object.assign({}, composerConfig, additionalConfig, {
    name: packageName,
    description: 'Community-built eCommerce Platform for Growth',
    extra: {'magento-force': 'override'},
    repositories: [{type: 'composer', url: release.composerRepoUrl}],
    'minimum-stability': getVersionStability(version),
    require: Object.assign(
      {[`${productName}`]: version},
      additionalConfig.require
    )
  });

  for (const k of ['replace', 'suggest']) {
    delete composerConfig[k];
  }

  if (composerConfig.autoload) {
    composerConfig.autoload = removeModulePaths(composerConfig.autoload);
  }

  setDependencyVersions(instruction, release, composerConfig);

  return composerConfig;
}

/**
 * @param {{}} composerConfig
 * @param {repositoryBuildDefinition} instruction
 * @param {metapackageDefinition} metapackage
 * @param {buildState} release
 */
async function transformMagentoCommunityEditionProduct(composerConfig, instruction, metapackage, release) {
  const packageName = `${instruction.vendor}/${metapackage.name}`;

  // This method is in package-modules, and checks history and falls back to composer-templates
  // We should find a way to consolidate or abstract this for other instances
  const additionalConfig = await getAdditionalConfiguration(packageName, release.ref, release.dependencyPins, release.baselineRef)

  // If this is not a new release, and additionalConfig looks like a full composer config, use it directly.
  if (release.dependencyVersions['*'] === undefined && additionalConfig['prefer-stable'] !== undefined) {
    return additionalConfig;
  }

  delete composerConfig.extra;

  // For all entries in composerConfig.replace, pull all first-party replacements (magento/ modules) for requirements.
  const replace = composerConfig?.replace ?? {};
  const vendorReplacements = Object.fromEntries(
    Object.entries(replace).filter(([pkg]) => pkg.startsWith(`${instruction.vendor}/`) || pkg.startsWith('magento/'))
  );

  composerConfig = Object.assign({}, composerConfig, additionalConfig, {
    name: packageName,
    description: 'eCommerce Platform for Growth (Community Edition)',
    type: 'metapackage',
    require: Object.assign(
      {},
      composerConfig.require,
      vendorReplacements,
      additionalConfig.require,
      {[`${instruction.vendor}/magento2-base`]: release.version || composerConfig.version}
    ),
  });

  for (const k of ['autoload', 'autoload-dev', 'config', 'conflict', 'minimum-stability', 'replace', 'require-dev', 'suggest']) {
    delete composerConfig[k];
  }

  // A history file from 4.1.0 on keeps the replace the release shipped with. It goes
  // before extra, where a new release puts it, so the archive stays byte-identical.
  if (additionalConfig.replace) {
    const {extra, ...rest} = composerConfig;
    composerConfig = Object.assign(rest, {replace: additionalConfig.replace}, extra && {extra});
  }

  setDependencyVersions(instruction, release, composerConfig);

  return composerConfig;
}

module.exports = {
  transformMagentoCommunityEditionProject,
  transformMagentoCommunityEditionProduct,
};
