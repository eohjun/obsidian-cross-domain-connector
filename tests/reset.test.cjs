const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Run the shipped settings tab with in-memory storage and no app or network.
async function fixture() {
  const rows = [];
  let focused;
  const containerEl = {
    empty() { rows.length = 0; },
    contains(el) { return rows.includes(el.row ?? el); },
    createEl(tag, options) {
      const row = {
        ...options,
        get isConnected() { return rows.includes(row); },
        remove() { if (row.isConnected) rows.splice(rows.indexOf(row), 1); },
      };
      rows.push(row);
      return row;
    },
  };
  class Setting {
    settingEl = containerEl.createEl('div');
    constructor(parent) { assert.equal(parent, containerEl); }
    setName(text) { this.settingEl.text = text; return this; }
    setDesc(desc) { this.settingEl.desc = desc; return this; }
    addDropdown() { return this; }
    addSlider() { return this; }
    addExtraButton() { return this; }
    addText() { return this; }
    addTextArea() { return this; }
    addToggle() { return this; }
    addButton(render) {
      const button = {
        buttonEl: {
          row: this.settingEl,
          get isConnected() { return this.row.isConnected; },
          focus() { focused = button; },
        },
        setButtonText(label) { this.label = label; return this; },
        setWarning() { return this; }, setCta() { return this; },
        setDisabled(value) { this.buttonEl.disabled = value; return this; },
        onClick(fn) { this.click = fn; return this; },
      };
      render(button);
      (this.settingEl.buttons ??= []).push(button);
      return this;
    }
  }
  const host = {
    Setting, PluginSettingTab: class { containerEl = containerEl; },
    Modal: class {}, ItemView: class {},
    Plugin: class {
      app = { vault: { getMarkdownFiles: () => [], on() {} } };
      registerView() {} addCommand() {} addSettingTab() {} addRibbonIcon() {} registerEvent() {}
    },
  };
  const mod = {};
  const code = readFileSync(join(__dirname, '../main.js'), 'utf8');
  new Function('module', 'require', 'confirm', code)(mod, name => {
    assert.equal(name, 'obsidian');
    return host;
  }, () => assert.fail('global confirm'));
  const plugin = new mod.exports.default();
  const writes = [];
  plugin.loadData = async () => ({
    ai: { apiKeys: { openai: 'fixture-only' }, model: 'custom' },
    discovery: { maxResults: 19, includeFolders: [] },
    advanced: { debugMode: true, domainTagPrefixes: [] },
  });
  plugin.saveData = async value => { writes.push(structuredClone(value)); };
  await plugin.onload();
  const tab = plugin.settingTab;
  tab.display();
  const button = label => {
    const matches = rows.flatMap(row => row.buttons ?? []).filter(b => b.label === label);
    assert.equal(matches.length, 1, label);
    return matches[0];
  };
  return { tab, plugin, button, rows, writes, focus: () => focused };
}

test('Reset defaults to Cancel and ignores decisions from closed or replaced rows', async () => {
  const { tab, plugin, button, rows, writes, focus } = await fixture();
  const original = structuredClone(plugin.settings);
  const reset = button('Reset');
  await reset.click();
  await reset.click();
  const cancel = button('Cancel');
  const approve = button('Confirm reset');
  assert.equal(focus(), cancel);
  await cancel.click();
  assert.equal(focus(), reset);
  await reset.click();
  const next = button('Confirm reset');
  await approve.click();
  await cancel.click();
  assert.equal(button('Confirm reset'), next);
  tab.hide();
  await next.click();
  tab.display();
  await button('Reset').click();
  const old = [button('Cancel'), button('Confirm reset')];
  tab.display();
  await button('Reset').click();
  const current = button('Confirm reset');
  for (const stale of old) await stale.click();
  assert.equal(button('Confirm reset'), current);
  assert.deepEqual(plugin.settings, original);
  assert.deepEqual(writes, []);
  assert.ok(!JSON.stringify(rows.map(r => [r.text, r.desc])).includes('fixture-only'));
  await current.click();
  await current.click();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].discovery.maxResults, 10);
  assert.deepEqual(writes[0].ai.apiKeys, {});
  assert.equal(writes[0].advanced.debugMode, false);
  assert.ok(rows.some(r => r.text === 'Settings reset to default'));
});

test('slow reset completion cannot replace the newly displayed prompt', async () => {
  const { tab, plugin, button, rows } = await fixture();
  let finish, calls = 0;
  plugin.saveData = () => new Promise(resolve => { calls++; finish = resolve; });
  await button('Reset').click();
  const approve = button('Confirm reset');
  const pending = approve.click();
  await approve.click();
  assert.equal(calls, 1);
  tab.display();
  await button('Reset').click();
  const current = button('Confirm reset');
  finish();
  await pending;
  assert.equal(button('Confirm reset'), current);
  assert.ok(!rows.some(r => r.text === 'Settings reset to default'));
});
