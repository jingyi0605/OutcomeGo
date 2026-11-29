import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { translate } from '../../desktop/src/renderer/lib/i18n-catalog';
import { pluginTranslations } from '../../../packages/plugins/src/translations';

const target = resolve(import.meta.dir, '../Sources/Core/Resources/PluginTranslations.json');
const sharedKeys = [
  'Add', 'Added', 'Agent Orchestration', 'All', 'Authorize', 'Continue to browser',
  'Continue to Google', 'Default', 'Disabled', 'Documents and Files', 'Featured', 'Finance and Legal',
  'Inbox and Collaboration', 'Installed', 'Loading plugins', 'Login and Credential Management',
  'MCP', 'No plugins installed yet.', 'Optional', 'Plugins', 'Productivity',
  'Required', 'Results', 'Scheduling', 'Team plugins',
];

const shared = Object.fromEntries(sharedKeys.map((key) => [key, translate('zh-CN', key)]));
const plugins = Object.fromEntries(Object.entries(pluginTranslations).map(([pluginKey, translations]) => {
  const dictionary = { ...translations };
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dir, `../../../packages/plugins/${pluginKey}/plugin.json`), 'utf8'));
  function addDesktopFallback(value: unknown) {
    if (typeof value === 'string') {
      const translation = translate('zh-CN', value);
      if (translation !== value && !Object.hasOwn(dictionary, value)) dictionary[value] = translation;
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(addDesktopFallback);
    }
  }
  addDesktopFallback(manifest);
  return [pluginKey, dictionary];
}));

const output = `${JSON.stringify({ shared, plugins }, null, 2)}\n`;
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== output) {
    throw new Error('Native plugin translations are stale. Run bun apps/ios/scripts/export-plugin-translations.ts.');
  }
} else {
  writeFileSync(target, output);
}
