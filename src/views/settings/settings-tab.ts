/**
 * CDCSettingTab
 * Cross-Domain Connector 설정 탭
 */

import { PluginSettingTab, App, type ButtonComponent } from 'obsidian';
import type CrossDomainConnectorPlugin from '../../main';
import { AISection } from './sections/ai-section';
import { DiscoverySection } from './sections/discovery-section';
import { AdvancedSection } from './sections/advanced-section';

export class CDCSettingTab extends PluginSettingTab {
  plugin: CrossDomainConnectorPlugin;
  private resetting = false;

  constructor(app: App, plugin: CrossDomainConnectorPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  hide(): void {
    // Detach pending actions even if the host reuses the tab container.
    this.containerEl.empty();
  }

  async resetFromButton(button: ButtonComponent): Promise<void> {
    if (this.resetting) return;
    this.resetting = true;
    button.setDisabled(true);
    const current = () => this.plugin.settingTab === this && button.buttonEl.isConnected &&
      this.containerEl.contains(button.buttonEl);
    try {
      await this.plugin.resetSettings();
    } catch {
      if (current()) {
        button.setDisabled(false);
        this.containerEl.createEl('p', { text: 'Could not reset settings.', attr: { role: 'alert' } });
      }
      return;
    } finally {
      this.resetting = false;
    }
    if (!current()) return;
    this.display();
    this.containerEl.createEl('p', { text: 'Settings reset to default', attr: { role: 'status' } });
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'Cross-Domain Connector Settings' });

    // AI Section
    new AISection(containerEl, this.plugin).render();

    // Discovery Section
    new DiscoverySection(containerEl, this.plugin).render();

    // Advanced Section
    new AdvancedSection(containerEl, this.plugin).render();
  }
}
