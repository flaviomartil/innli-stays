import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { chooseInstallationLang, defaultLang } from '../src/i18n/index.ts';

const before = process.env.INNLI_LANG;
after(() => {
  if (before === undefined) delete process.env.INNLI_LANG;
  else process.env.INNLI_LANG = before;
});

test('installation language: a new installation follows the computer, an existing one keeps its own', () => {
  delete process.env.INNLI_LANG;
  assert.equal(chooseInstallationLang([], 'nl-NL'), 'nl');
  assert.equal(chooseInstallationLang([], 'de-AT'), 'de');
  assert.equal(chooseInstallationLang([], 'en-US'), 'en');
  assert.equal(chooseInstallationLang([], 'sv-SE'), 'en', 'English for a language INNLI does not have');
  assert.equal(chooseInstallationLang([{ language: 'fr' }], 'en-US'), 'fr');
  assert.equal(chooseInstallationLang([{}], 'en-US'), 'nl', 'installations from before the language was stored were Dutch');
  assert.equal(defaultLang(), 'nl');
  process.env.INNLI_LANG = 'de';
  assert.equal(defaultLang(), 'de', 'INNLI_LANG always wins');
});
