/**
 * AISection
 * AI 설정 섹션
 */

import { Setting, Notice } from 'obsidian';
import type CrossDomainConnectorPlugin from '../../../main';
import type { AIProvider } from '../../../core/application/services/ai-service';
import { testApiKey } from '../../../core/application/services/ai-service';
import { AI_PROVIDERS } from 'obsidian-llm-shared';
import { PROVIDER_MODELS } from '../../../types';

export class AISection {
  constructor(
    private containerEl: HTMLElement,
    private plugin: CrossDomainConnectorPlugin
  ) {}

  render(): void {
    this.containerEl.createEl('h3', { text: 'AI Settings' });

    // Provider selection
    new Setting(this.containerEl)
      .setName('AI Provider')
      .setDesc('Select the AI provider for analogy generation')
      .addDropdown((dropdown) => {
        dropdown
          .addOption('claude', 'Claude (Anthropic)')
          .addOption('openai', 'OpenAI')
          .addOption('gemini', 'Gemini (Google)')
          .addOption('grok', 'Grok (xAI)')
          .setValue(this.plugin.settings.ai.provider)
          .onChange(async (value) => {
            this.plugin.settings.ai.provider = value as AIProvider;
            this.plugin.settings.ai.model = AI_PROVIDERS[this.plugin.settings.ai.provider].defaultModel;
            delete this.plugin.settings.ai.reasoningEffort;
            await this.plugin.saveSettings();
            // 설정 화면 새로고침
            this.containerEl.empty();
            this.plugin.settingTab?.display();
          });
      });

    // Model selection
    const currentProvider = this.plugin.settings.ai.provider;
    const models = PROVIDER_MODELS[currentProvider] || [];

    new Setting(this.containerEl)
      .setName('Model')
      .setDesc('Select the AI model')
      .addDropdown((dropdown) => {
        models.forEach((model) => {
          dropdown.addOption(model.id, `${model.name}${model.description ? ` - ${model.description}` : ''}`);
        });
        const current = this.plugin.settings.ai.model;
        if (!models.some((model) => model.id === current)) {
          dropdown.addOption(current, current + ' (custom, price unknown)');
        }
        dropdown
          .setValue(current)
          .onChange(async (value) => {
            this.plugin.settings.ai.model = value;
            delete this.plugin.settings.ai.reasoningEffort;
            await this.plugin.saveSettings();
          });
      });

    // API Key with Test Button
    const apiKeyDesc = this.getApiKeyDescription(currentProvider);
    new Setting(this.containerEl)
      .setName(`${this.getProviderName(currentProvider)} API Key`)
      .setDesc(apiKeyDesc)
      .addText((text) => {
        text
          .setPlaceholder('Enter your API key')
          .setValue(this.plugin.settings.ai.apiKeys[currentProvider] || '')
          .onChange(async (value) => {
            this.plugin.settings.ai.apiKeys[currentProvider] = value;
            await this.plugin.saveSettings();
          });
        text.inputEl.type = 'password';
      })
      .addButton((button) => {
        button
          .setButtonText('Test')
          .setCta()
          .onClick(async () => {
            const apiKey = this.plugin.settings.ai.apiKeys[currentProvider];
            if (!apiKey) {
              new Notice('Please enter an API key first');
              return;
            }

            button.setButtonText('Testing...');
            button.setDisabled(true);

            try {
              const result = await testApiKey(
                currentProvider,
                apiKey,
                this.plugin.settings.ai.model
              );

              if (result.success) {
                new Notice(`✅ API key is valid! (${this.getProviderName(currentProvider)})`);
              } else {
                new Notice(`❌ API key test failed: ${result.error?.message || 'Unknown error'}`);
              }
            } catch (error) {
              new Notice(`❌ Test failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
            } finally {
              button.setButtonText('Test');
              button.setDisabled(false);
            }
          });
      });

    // API Key help link
    const helpLink = this.getApiKeyHelpLink(currentProvider);
    if (helpLink) {
      new Setting(this.containerEl)
        .setName('Get API Key')
        .setDesc(`Get your ${this.getProviderName(currentProvider)} API key`)
        .addButton((button) => {
          button
            .setButtonText('Open')
            .onClick(() => {
              window.open(helpLink, '_blank');
            });
        });
    }
  }

  private getProviderName(provider: AIProvider): string {
    const names: Record<AIProvider, string> = {
      claude: 'Anthropic',
      openai: 'OpenAI',
      gemini: 'Google',
      grok: 'xAI',
    };
    return names[provider];
  }

  private getApiKeyDescription(provider: AIProvider): string {
    const descriptions: Record<AIProvider, string> = {
      claude: 'Your Anthropic API key for Claude models',
      openai: 'Your OpenAI API key',
      gemini: 'Your Google AI API key for Gemini models',
      grok: 'Your xAI API key for Grok models',
    };
    return descriptions[provider];
  }

  private getApiKeyHelpLink(provider: AIProvider): string | null {
    const links: Record<AIProvider, string> = {
      claude: 'https://console.anthropic.com/settings/keys',
      openai: 'https://platform.openai.com/api-keys',
      gemini: 'https://aistudio.google.com/app/apikey',
      grok: 'https://console.x.ai',
    };
    return links[provider] || null;
  }
}
