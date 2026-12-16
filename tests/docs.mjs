import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TOOLS } from '../server/agent-tools.mjs';

const root = path.resolve(import.meta.dirname, '..');
for (const file of ['README.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'PRIVACY.md', 'SUPPORT.md', 'TERMS.md']) {
  test(`${file} has valid local links and assets`, () => {
    const doc = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [, href] of doc.matchAll(/(?:\]\(|(?:src|srcset|href)=")([^"\s)]+)/g)) {
      if (href.startsWith('https://')) continue;
      if (href.startsWith('#')) {
        const anchors = [...doc.matchAll(/^## (.+)$/gm)].map(([, title]) => '#' + title.toLowerCase().replaceAll(' ', '-'));
        assert.ok(anchors.includes(href), href);
        continue;
      }
      const target = path.resolve(root, href.split(/[?#]/)[0]);
      assert.ok(target.startsWith(root + path.sep) && fs.statSync(target).size > 0, href);
    }
    if (file.startsWith('README')) {
      assert.match(doc, /Minimal-DAW/);
      assert.match(doc, /demo --video/);
      assert.ok(doc.includes(`MCP-${TOOLS.length}%20tools`));
      const lang = file === 'README.md' ? 'en' : 'zh';
      for (const section of ['studio', 'mixer']) {
        for (const theme of ['light', 'dark']) {
          const asset = `docs/media/${section}-${lang}-${theme}.png`;
          assert.ok(doc.includes(asset), asset);
          const png = fs.readFileSync(path.join(root, asset));
          assert.equal(png.toString('ascii', 1, 4), 'PNG');
          assert.ok(png.readUInt32BE(16) > 500 && png.readUInt32BE(20) > 300);
        }
      }
    }
  });
}

test('Minimal-DAW registers a discoverable Codex plugin and retains the legacy CLI', () => {
  const json = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const plugin = json('plugin/.codex-plugin/plugin.json');
  assert.equal(plugin.interface.displayName, 'Minimal-DAW');
  assert.match(plugin.interface.shortDescription, /video/i);
  assert.equal(plugin.name, 'minimal-daw');
  assert.equal(plugin.version, json('package.json').version);
  assert.equal(json('.agents/plugins/marketplace.json').name, 'minimal-daw-local');
  assert.ok(json('plugin/codex-mcp.json').mcpServers[plugin.name]);
  assert.ok(fs.existsSync(path.join(root, 'plugin/skills/minimal-daw/SKILL.md')));
  assert.equal(json('package.json').bin['minimal-daw'], 'bin/minimal-daw.mjs');
  assert.equal(json('.agents/plugins/marketplace.json').plugins[0].name, plugin.name);
  assert.equal(json('package.json').bin['soundframes-web'], 'bin/soundframes-web.mjs');
});

test('plugin directory assets, links and review cases match the shipped tools', () => {
  const json = name => JSON.parse(fs.readFileSync(path.join(root, 'plugin', name), 'utf8'));
  const { interface: ui, repository } = json('.codex-plugin/plugin.json');
  for (const key of ['displayName', 'shortDescription']) assert.ok(ui[key].length > 0 && ui[key].length <= 30);
  assert.ok(ui.defaultPrompt.length <= 3 && ui.defaultPrompt.every(prompt => prompt.length <= 128));
  for (const key of ['composerIcon', 'logo']) {
    assert.match(ui[key], /^\.\/assets\//);
    assert.deepEqual(fs.readFileSync(path.join(root, 'plugin', ui[key])), fs.readFileSync(path.join(root, 'web/mark.svg')));
  }
  assert.equal(ui.websiteURL, repository);
  for (const [key, file] of Object.entries({ supportURL: 'SUPPORT.md', privacyPolicyURL: 'PRIVACY.md', termsOfServiceURL: 'TERMS.md' })) {
    assert.equal(ui[key], repository + '/blob/main/' + file);
    assert.ok(fs.statSync(path.join(root, file)).size);
  }
  const { positive, negative } = json('review.json').test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  for (const entry of [...positive, ...negative]) assert.ok(entry.description && entry.prompt);
  for (const entry of positive) {
    assert.ok(entry.expected_behavior);
    for (const name of entry.tools_triggered.split(', ')) assert.ok(TOOLS.some(t => t.name === name), name);
  }
});
