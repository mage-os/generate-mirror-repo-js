const {isVersionGreaterOrEqual, sortObjectKeys} = require('../utils');

// Below this version the published bytes are frozen; see issue #325.
const BASE_LINKS_SORTED_SINCE = '3.2.1';

// First version whose file map leaves out pub/cron.php. Core removes the file in 5.0.0, and releases on
// older lines still contain it. The -0 suffix includes 5.0.0 pre-releases, which sort below 5.0.0.
const CRON_ENTRY_POINT_REMOVED_SINCE = '5.0.0-0';

const LINK_SECTIONS = ['require', 'require-dev', 'suggest', 'replace', 'conflict'];

// Nightly builds set neither a version nor a tag, only a branch name, and always count as newest.
function isBuiltSince(release, since) {
  const version = release.version || release.ref || '';
  return /^\d+\.\d+/.test(version) ? isVersionGreaterOrEqual(version, since) : true;
}

function transformMageOSBaseSortLinks(composerConfig, instruction, release) {
  if (!isBuiltSince(release, BASE_LINKS_SORTED_SINCE)) return composerConfig;

  for (const section of LINK_SECTIONS) {
    if (composerConfig[section]) {
      composerConfig[section] = sortObjectKeys(composerConfig[section]);
    }
  }
  return composerConfig;
}

/**
 * Mage-OS core removes pub/cron.php in 5.0.0. A map entry without a source file makes magento-composer-installer
 * stop there and skip every later entry, pub/index.php included, so the entry has to go first.
 */
function transformMageOSBaseRemoveCronEntryPoint(composerConfig, instruction, release) {
  if (!composerConfig.extra?.map || !isBuiltSince(release, CRON_ENTRY_POINT_REMOVED_SINCE)) return composerConfig;

  composerConfig.extra.map = composerConfig.extra.map.filter(([source]) => source !== 'pub/cron.php');
  return composerConfig;
}

module.exports = {
  transformMageOSBaseSortLinks,
  transformMageOSBaseRemoveCronEntryPoint,
  BASE_LINKS_SORTED_SINCE,
};
