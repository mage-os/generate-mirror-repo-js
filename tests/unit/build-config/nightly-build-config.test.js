const {buildConfig: mageosNightly} = require('../../../src/build-config/mageos-nightly-build-config');
const {buildConfig: upstreamNightly} = require('../../../src/build-config/upstream-nightly-build-config');
const {transformMageOSBaseRemoveCronEntryPoint} = require('../../../src/build-package/mage-os-base');

const baseTransforms = (buildConfig, repoUrl) => {
  const instruction = buildConfig.find(instruction => instruction.repoUrl === repoUrl);
  expect(instruction).toBeDefined();
  return instruction.transform['magento/magento2-base'] || [];
};

// Both nightlies build magento2-base from the same template, but only Mage-OS core drops pub/cron.php.
describe('nightly build config wiring', () => {
  test('the Mage-OS nightly stops mapping pub/cron.php', () => {
    expect(baseTransforms(mageosNightly, 'https://github.com/mage-os/mageos-magento2.git'))
      .toContain(transformMageOSBaseRemoveCronEntryPoint);
  });

  test('the upstream nightly keeps mapping pub/cron.php', () => {
    expect(baseTransforms(upstreamNightly, 'https://github.com/mage-os/mirror-magento2.git'))
      .not.toContain(transformMageOSBaseRemoveCronEntryPoint);
  });
});
