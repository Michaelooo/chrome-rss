import { useTheme } from '@/lib/use-theme';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { getSettings, resetSettings, updateSettings } from '@/lib/storage/db';
import type { AIProviderSettings, Settings } from '@/types';
import type { AIBenchmarkCaseResponse, AIBenchmarkCaseResult, AIBenchmarkTask } from '@/types/messages';
import { median, SUMMARY_BENCHMARK_SAMPLES, TRANSLATION_BENCHMARK_SAMPLES } from '@/lib/ai/benchmark';
import { swapPrimaryWithFallback } from '@/lib/ai/providers';
import { ArrowDown, ArrowUp, BookOpen, ExternalLink, FlaskConical, Languages, Plus, Rss, Settings as SettingsIcon, Sparkles, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import i18n, { setStoredLanguage, type AppLanguage } from '@/lib/i18n';
import { GITHUB_REPO_URL } from '@/lib/utils';
import '@/index.css';

type SettingsSection = 'general' | 'feeds-storage' | 'reading' | 'translation' | 'ai-services' | 'test-lab';

const SETTINGS_SECTIONS = [
  { id: 'general' as const, labelKey: 'settings.navGeneral', descriptionKey: 'settings.navGeneralDesc', icon: SettingsIcon },
  { id: 'feeds-storage' as const, labelKey: 'settings.navFeedsStorage', descriptionKey: 'settings.navFeedsStorageDesc', icon: Rss },
  { id: 'reading' as const, labelKey: 'settings.navReading', descriptionKey: 'settings.navReadingDesc', icon: BookOpen },
  { id: 'translation' as const, labelKey: 'settings.navTranslation', descriptionKey: 'settings.navTranslationDesc', icon: Languages },
  { id: 'ai-services' as const, labelKey: 'settings.navAiServices', descriptionKey: 'settings.navAiServicesDesc', icon: Sparkles },
  { id: 'test-lab' as const, labelKey: 'settings.navTestLab', descriptionKey: 'settings.navTestLabDesc', icon: FlaskConical },
];

const HASH_TO_SECTION: Record<string, SettingsSection> = {
  '#general': 'general',
  '#feeds-storage': 'feeds-storage',
  '#reading': 'reading',
  '#translation': 'translation',
  '#translation-settings': 'translation',
  '#ai-services': 'ai-services',
  '#test-lab': 'test-lab',
};

const Options: React.FC = () => {
  useTheme();
  const { t } = useTranslation();
  const [activeSection, setActiveSection] = useState<SettingsSection>(() => HASH_TO_SECTION[window.location.hash] || 'general');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [benchmarkMode, setBenchmarkMode] = useState<'quick' | 'standard'>('quick');
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkCancelled, setBenchmarkCancelled] = useState(false);
  const [providerSwitching, setProviderSwitching] = useState(false);
  const [benchmarkResults, setBenchmarkResults] = useState<AIBenchmarkCaseResult[]>([]);
  const [benchmarkErrors, setBenchmarkErrors] = useState<Record<string, string>>({});
  const benchmarkCancelRef = React.useRef(false);
  const benchmarkRunIdRef = React.useRef<string | null>(null);

  useEffect(() => {
    loadSettings();
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      setActiveSection(HASH_TO_SECTION[window.location.hash] || 'general');
    };
    handleHashChange();
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const loadSettings = async () => {
    const loaded = await getSettings();
    setSettings(loaded);
    // Sync i18next with the persisted language preference
    if (loaded.language && loaded.language !== i18n.language) {
      i18n.changeLanguage(loaded.language);
      setStoredLanguage(loaded.language);
    }
  };

  const handleLanguageChange = async (lang: AppLanguage) => {
    if (!settings) return;
    const updated = { ...settings, language: lang };
    setSettings(updated);
    i18n.changeLanguage(lang);
    setStoredLanguage(lang);
    // Persist immediately so the choice survives a page reload without pressing Save
    await updateSettings({ language: lang });
  };

  const isValidEndpoint = (value: string) => {
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  };

  const updateFallbackProvider = (id: string, updates: Partial<AIProviderSettings>) => {
    if (!settings) return;
    setSettings({
      ...settings,
      aiFallbackProviders: settings.aiFallbackProviders.map(provider =>
        provider.id === id ? { ...provider, ...updates } : provider
      ),
    });
  };

  const moveFallbackProvider = (index: number, direction: -1 | 1) => {
    if (!settings) return;
    const target = index + direction;
    if (target < 0 || target >= settings.aiFallbackProviders.length) return;
    const providers = [...settings.aiFallbackProviders];
    [providers[index], providers[target]] = [providers[target], providers[index]];
    setSettings({ ...settings, aiFallbackProviders: providers });
  };

  const benchmarkProviders = settings ? [
    {
      id: settings.aiPrimaryProviderId || 'primary',
      name: settings.aiPrimaryProviderName || '主服务商',
      model: settings.aiModel,
    },
    ...settings.aiFallbackProviders
      .filter(provider => provider.enabled && provider.name && provider.endpoint && provider.apiKey && provider.model)
      .map(provider => ({ id: provider.id, name: provider.name, model: provider.model })),
  ] : [];

  const runBenchmark = async () => {
    if (!settings || benchmarkRunning) return;
    await updateSettings(settings);
    const runId = crypto.randomUUID();
    benchmarkRunIdRef.current = runId;
    const attempts = benchmarkMode === 'quick' ? 1 : 3;
    const tasks: Array<{ task: AIBenchmarkTask; sampleId: string; attempt: number }> = [];
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      tasks.push({ task: 'summary', sampleId: SUMMARY_BENCHMARK_SAMPLES[attempt % SUMMARY_BENCHMARK_SAMPLES.length].id, attempt: attempt + 1 });
      tasks.push({ task: 'translation', sampleId: TRANSLATION_BENCHMARK_SAMPLES[attempt % TRANSLATION_BENCHMARK_SAMPLES.length].id, attempt: attempt + 1 });
    }

    setBenchmarkResults([]);
    setBenchmarkErrors({});
    setBenchmarkCancelled(false);
    benchmarkCancelRef.current = false;
    setBenchmarkRunning(true);
    let lastStartedAt = 0;
    try {
      for (const provider of benchmarkProviders) {
        for (const item of tasks) {
          if (benchmarkCancelRef.current) return;
          const waitMs = Math.max(0, 3000 - (Date.now() - lastStartedAt));
          if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
          if (benchmarkCancelRef.current) return;
          lastStartedAt = Date.now();
          const response = await chrome.runtime.sendMessage({
            type: 'RUN_AI_BENCHMARK_CASE',
            payload: { runId, providerId: provider.id, ...item },
          }) as AIBenchmarkCaseResponse;
          if (response.success && response.result) {
            setBenchmarkResults(previous => [...previous, response.result!]);
          } else {
            setBenchmarkErrors(previous => ({
              ...previous,
              [`${provider.id}-${item.task}-${item.attempt}`]: response.error || '测试失败',
            }));
          }
        }
      }
    } finally {
      benchmarkRunIdRef.current = null;
      setBenchmarkRunning(false);
    }
  };

  const cancelBenchmark = async () => {
    benchmarkCancelRef.current = true;
    setBenchmarkCancelled(true);
    if (benchmarkRunIdRef.current) {
      await chrome.runtime.sendMessage({
        type: 'CANCEL_AI_BENCHMARK',
        payload: { runId: benchmarkRunIdRef.current },
      });
    }
    setBenchmarkRunning(false);
  };

  const providerBenchmarkResults = (providerId: string) => benchmarkResults.filter(result => result.providerId === providerId);

  const handleSetPrimaryProvider = async (providerId: string) => {
    if (!settings || benchmarkRunning || providerSwitching) return;
    const nextSettings = swapPrimaryWithFallback(settings, providerId);
    if (nextSettings === settings) return;

    setProviderSwitching(true);
    setSaveError(null);
    setSettings(nextSettings);
    try {
      await updateSettings(nextSettings);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '切换主服务商失败');
      await loadSettings();
    } finally {
      setProviderSwitching(false);
    }
  };

  const selectSection = (section: SettingsSection) => {
    setActiveSection(section);
    window.location.hash = section;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSave = async () => {
    if (!settings) return;
    setSaveError(null);
    if (settings.enableAI) {
      if (!settings.aiPrimaryProviderName.trim() || !settings.aiApiKey.trim() || !settings.aiModel.trim()) {
        setSaveError('请完整填写主服务商名称、API Key 和模型名称');
        return;
      }
      if (!isValidEndpoint(settings.aiApiEndpoint.trim())) {
        setSaveError('主服务商 API 地址必须是有效的 HTTP(S) 地址');
        return;
      }
      const invalidFallback = settings.aiFallbackProviders.find(provider =>
        provider.enabled && (
          !provider.name.trim() ||
          !provider.apiKey.trim() ||
          !provider.model.trim() ||
          !isValidEndpoint(provider.endpoint.trim())
        )
      );
      if (invalidFallback) {
        setSaveError('请完整填写所有已启用备用服务商的名称、API 地址、API Key 和模型');
        return;
      }
    }
    await updateSettings(settings);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleResetDefaults = async () => {
    if (!window.confirm(t('settings.confirmResetDefaults'))) return;
    setSaveError(null);
    try {
      const defaults = await resetSettings();
      setSettings(defaults);
      i18n.changeLanguage(defaults.language);
      setStoredLanguage(defaults.language);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '恢复默认设置失败');
    }
  };

  if (!settings) {
    return <div className="p-8">{t('common.loading')}</div>;
  }

  const currentSection = SETTINGS_SECTIONS.find(section => section.id === activeSection) || SETTINGS_SECTIONS[0];

  return (
    <div className="min-h-screen bg-surface-rail px-4 py-6 text-ink-primary sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl">
        <div className="mb-6 flex items-center justify-between gap-4">
          <h1 className="font-editorial-serif text-3xl font-bold text-ink-primary">
            {t('settings.title')}
          </h1>
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={t('toolbar.githubRepo')}
            className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-editorial-accent/50 hover:text-ink-primary"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 .5C5.73.5.5 5.73.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.2 1.77 1.2 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.2-3.1-.12-.3-.52-1.48.11-3.08 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.18-1.18 3.18-1.18.63 1.6.23 2.78.11 3.08.75.81 1.2 1.84 1.2 3.1 0 4.43-2.7 5.4-5.27 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z" />
            </svg>
            <span>GitHub</span>
            <ExternalLink className="h-3 w-3 opacity-70" />
          </a>
        </div>

        <div className="mb-4 flex gap-2 overflow-x-auto pb-2 lg:hidden">
          {SETTINGS_SECTIONS.map(section => {
            const Icon = section.icon;
            return (
              <button
                key={section.id}
                type="button"
                onClick={() => selectSection(section.id)}
                className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${activeSection === section.id ? 'bg-editorial-accent text-editorial-accent-ink' : 'bg-surface-elevated text-ink-secondary'}`}
              >
                <Icon className="h-4 w-4" />
                {t(section.labelKey)}
              </button>
            );
          })}
        </div>

        <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
          <nav className="hidden self-start rounded-2xl border border-hairline bg-surface-elevated p-2 shadow-sm lg:sticky lg:top-6 lg:block">
            {SETTINGS_SECTIONS.map(section => {
              const Icon = section.icon;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => selectSection(section.id)}
                  className={`mb-1 flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition-colors ${activeSection === section.id ? 'bg-editorial-accent-soft text-editorial-accent' : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'}`}
                >
                  <Icon className="mt-0.5 h-5 w-5 shrink-0" />
                  <span>
                    <span className="block text-sm font-medium">{t(section.labelKey)}</span>
                    <span className="mt-0.5 block text-xs text-ink-muted">{t(section.descriptionKey)}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="min-w-0">
            <div className="rounded-2xl border border-hairline bg-surface-elevated p-5 shadow-sm sm:p-6">
              <div className="mb-6 border-b border-hairline pb-4">
                <h2 className="font-editorial-serif text-xl font-semibold text-ink-primary">{t(currentSection.labelKey)}</h2>
                <p className="mt-1 text-sm text-ink-muted">{t(currentSection.descriptionKey)}</p>
              </div>
              <div className="space-y-6">
          {activeSection === 'general' && (
            <>
          {/* Language */}
          <div>
            <label className="block text-sm font-medium text-ink-secondary mb-2">
              {t('settings.language')}
            </label>
            <select
              value={settings.language ?? 'zh'}
              onChange={(e) => handleLanguageChange(e.target.value as AppLanguage)}
              className="w-full px-3 py-2 border border-hairline-strong rounded-lg bg-surface-paper text-ink-primary"
            >
              <option value="zh">{t('settings.langZh')}</option>
              <option value="en">{t('settings.langEn')}</option>
            </select>
          </div>

          {/* Theme */}
          <div>
            <label className="block text-sm font-medium text-ink-secondary mb-2">
              {t('settings.theme')}
            </label>
            <select
              value={settings.theme}
              onChange={async (e) => {
                const theme = e.target.value as Settings['theme'];
                setSettings({ ...settings, theme });
                await updateSettings({ theme });
              }}
              className="w-full px-3 py-2 border border-hairline-strong rounded-lg bg-surface-paper text-ink-primary"
            >
              <option value="light">{t('settings.themeLight')}</option>
              <option value="sepia">{t('settings.themeSepia')}</option>
              <option value="dark">{t('settings.themeDark')}</option>
              <option value="classic">{t('settings.themeClassic')}</option>
              <option value="auto">{t('settings.themeAuto')}</option>
            </select>
          </div>

          {/* Keyboard Shortcuts */}
          <div className="flex items-center justify-between">
            <div>
              <label className="text-sm font-medium text-ink-secondary">
                {t('settings.enableKeyboardShortcuts')}
              </label>
              <p className="text-xs text-ink-muted">
                {t('settings.enableKeyboardShortcutsDesc')}
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.enableKeyboardShortcuts ?? true}
              onChange={(e) =>
                setSettings({ ...settings, enableKeyboardShortcuts: e.target.checked })
              }
              className="w-4 h-4"
            />
          </div>

          {/* Open Links In New Tab */}
          <div className="flex items-center justify-between">
            <div>
              <label className="text-sm font-medium text-ink-secondary">
                {t('settings.openLinksInNewTab')}
              </label>
              <p className="text-xs text-ink-muted">
                {t('settings.openLinksInNewTabDesc')}
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.openLinksInNewTab ?? true}
              onChange={(e) =>
                setSettings({ ...settings, openLinksInNewTab: e.target.checked })
              }
              className="w-4 h-4"
            />
          </div>
            </>
          )}

          {activeSection === 'feeds-storage' && (
            <>

          {/* Update Interval */}
          <div>
            <label className="block text-sm font-medium text-ink-secondary mb-2">
              {t('settings.updateInterval')}
            </label>
            <Input
              type="number"
              min="5"
              max="1440"
              value={settings.defaultUpdateInterval}
              onChange={(e) => {
                const parsed = parseInt(e.target.value, 10);
                setSettings({
                  ...settings,
                  defaultUpdateInterval: Number.isFinite(parsed) ? Math.max(5, Math.min(1440, parsed)) : 30,
                });
              }}
            />
          </div>
            </>
          )}

          {activeSection === 'general' && (
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('settings.enableNotifications')}
              </label>
              <input
                type="checkbox"
                checked={settings.enableNotifications}
                onChange={(e) =>
                  setSettings({ ...settings, enableNotifications: e.target.checked })
                }
                className="w-4 h-4"
              />
            </div>
          )}

          {activeSection === 'feeds-storage' && (
            <>
          {/* Auto Fetch Full Content */}
          <div className="flex items-center justify-between">
            <div>
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('settings.autoFetchFullContent')}
              </label>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {t('settings.autoFetchFullContentDesc')}
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.autoFetchFullContent ?? false}
              onChange={(e) =>
                setSettings({ ...settings, autoFetchFullContent: e.target.checked })
              }
              className="w-4 h-4"
            />
          </div>

          {/* Max Articles Per Feed */}
          <div>
            <label className="block text-sm font-medium text-ink-secondary mb-2">
              {t('settings.maxArticlesPerFeed')}
            </label>
            <Input
              type="number"
              min="50"
              max="2000"
              value={settings.maxArticlesPerFeed}
              onChange={(e) => {
                const parsed = parseInt(e.target.value, 10);
                setSettings({
                  ...settings,
                  maxArticlesPerFeed: Number.isFinite(parsed) ? Math.max(50, Math.min(2000, parsed)) : 500,
                });
              }}
            />
          </div>

          {/* Article Retention */}
          <div>
            <label className="block text-sm font-medium text-ink-secondary mb-2">
              {t('settings.articleRetentionDays')}
            </label>
            <Input
              type="number"
              min="1"
              max="365"
              value={settings.articleRetentionDays}
              onChange={(e) => {
                const parsed = parseInt(e.target.value, 10);
                setSettings({
                  ...settings,
                  articleRetentionDays: Number.isFinite(parsed) ? Math.max(1, Math.min(365, parsed)) : 30,
                });
              }}
            />
          </div>

          {/* Default Article Filter */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('settings.defaultArticleFilter')}
            </label>
            <select
              value={settings.defaultArticleFilter ?? 'all'}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  defaultArticleFilter: e.target.value as Settings['defaultArticleFilter'],
                })
              }
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800"
            >
              <option value="all">{t('settings.defaultArticleFilterAll')}</option>
              <option value="unread">{t('settings.defaultArticleFilterUnread')}</option>
            </select>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              {t('settings.defaultArticleFilterDesc')}
            </p>
          </div>
            </>
          )}

          {activeSection === 'reading' && (
          /* Reading Style */
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
              {t('settings.readingStyle')}
            </h2>
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {t('settings.markAsReadOnScroll')}
                  </label>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {t('settings.markAsReadOnScrollDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.markAsReadOnScroll}
                  onChange={(e) =>
                    setSettings({ ...settings, markAsReadOnScroll: e.target.checked })
                  }
                  className="w-4 h-4"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {t('settings.removeScrollReadInUnreadMode')}
                  </label>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {t('settings.removeScrollReadInUnreadModeDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.removeScrollReadInUnreadMode ?? false}
                  onChange={(e) =>
                    setSettings({ ...settings, removeScrollReadInUnreadMode: e.target.checked })
                  }
                  className="w-4 h-4"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-ink-secondary">
                    {t('settings.compactView')}
                  </label>
                  <p className="text-xs text-ink-muted">
                    {t('settings.compactViewDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.compactView ?? false}
                  onChange={(e) =>
                    setSettings({ ...settings, compactView: e.target.checked })
                  }
                  className="w-4 h-4"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-ink-secondary">
                    {t('settings.showFeedIcons')}
                  </label>
                  <p className="text-xs text-ink-muted">
                    {t('settings.showFeedIconsDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.showFeedIcons ?? true}
                  onChange={(e) =>
                    setSettings({ ...settings, showFeedIcons: e.target.checked })
                  }
                  className="w-4 h-4"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-ink-secondary mb-2">
                  {t('settings.fontFamily')}
                </label>
                <select
                  value={settings.fontFamily === 'system-ui' ? 'clean-sans' : settings.fontFamily || 'editorial-serif'}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      fontFamily: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 border border-hairline-strong rounded-lg bg-surface-paper text-ink-primary"
                >
                  <option value="editorial-serif">{t('settings.fontSerif')}</option>
                  <option value="clean-sans">{t('settings.fontSans')}</option>
                  <option value="literary-mono">{t('settings.fontMono')}</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-ink-secondary mb-2">
                  {t('settings.fontSize')}
                </label>
                <select
                  value={settings.fontSize}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      fontSize: e.target.value as Settings['fontSize'],
                    })
                  }
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800"
                >
                  <option value="small">{t('settings.fontSizeSmall')}</option>
                  <option value="medium">{t('settings.fontSizeMedium')}</option>
                  <option value="large">{t('settings.fontSizeLarge')}</option>
                  <option value="xlarge">{t('settings.fontSizeXLarge')}</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  {t('settings.contentWidth')}
                </label>
                <select
                  value={settings.contentWidth}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      contentWidth: e.target.value as Settings['contentWidth'],
                    })
                  }
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800"
                >
                  <option value="narrow">{t('settings.contentWidthNarrow')}</option>
                  <option value="standard">{t('settings.contentWidthStandard')}</option>
                  <option value="wide">{t('settings.contentWidthWide')}</option>
                  <option value="xwide">{t('settings.contentWidthXWide')}</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('settings.articleTitleLines')}
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                  {t('settings.articleTitleLinesDesc')}
                </p>
                <select
                  value={settings.articleTitleLines ?? 1}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      articleTitleLines: parseInt(e.target.value) as 1 | 2 | 3,
                    })
                  }
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800"
                >
                  <option value={1}>{t('settings.linesCount1')}</option>
                  <option value={2}>{t('settings.linesCount2')}</option>
                  <option value={3}>{t('settings.linesCount3')}</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('settings.articleExcerptLines')}
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                  {t('settings.articleExcerptLinesDesc')}
                </p>
                <select
                  value={settings.articleExcerptLines ?? 2}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      articleExcerptLines: parseInt(e.target.value) as 1 | 2 | 3,
                    })
                  }
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800"
                >
                  <option value={1}>{t('settings.linesCount1')}</option>
                  <option value={2}>{t('settings.linesCount2')}</option>
                  <option value={3}>{t('settings.linesCount3')}</option>
                </select>
              </div>
            </div>
            <div className="mt-8 border-t border-hairline pt-6 space-y-4">
              <h3 className="text-base font-semibold text-ink-primary">
                {t('settings.popupStyle')}
              </h3>
              <div>
                <label className="block text-sm font-medium text-ink-secondary mb-2">
                  {t('settings.popupUnreadMode')}
                </label>
                <select
                  value={settings.popupUnreadMode ?? 'all'}
                  onChange={e =>
                    setSettings({
                      ...settings,
                      popupUnreadMode: e.target.value as 'all' | 'time' | 'count',
                    })
                  }
                  className="w-full rounded-lg border border-hairline-strong bg-surface-paper px-3 py-2 text-ink-primary"
                >
                  <option value="all">{t('settings.popupUnreadModeAll')}</option>
                  <option value="time">
                    {t('settings.popupUnreadModeTime', {
                      days: settings.popupRecentDays ?? 7,
                    })}
                  </option>
                  <option value="count">
                    {t('settings.popupUnreadModeCount', {
                      count: settings.popupRecentCount ?? 50,
                    })}
                  </option>
                </select>
                <p className="mt-1 text-xs text-ink-muted">
                  {t('settings.popupUnreadModeDesc', {
                    days: settings.popupRecentDays ?? 7,
                    count: settings.popupRecentCount ?? 50,
                  })}
                </p>
              </div>
              {settings.popupUnreadMode === 'count' && (
                <div>
                  <label className="block text-sm font-medium text-ink-secondary mb-2">
                    {t('settings.popupRecentCount')}
                  </label>
                  <Input
                    type="number"
                    min="1"
                    value={settings.popupRecentCount ?? 50}
                    onChange={e =>
                      setSettings({
                        ...settings,
                        popupRecentCount: Math.max(1, parseInt(e.target.value, 10) || 1),
                      })
                    }
                  />
                  <p className="mt-1 text-xs text-ink-muted">
                    {t('settings.popupRecentCountDesc')}
                  </p>
                </div>
              )}
              {settings.popupUnreadMode === 'time' && (
                <div>
                  <label className="block text-sm font-medium text-ink-secondary mb-2">
                    {t('settings.popupRecentDays')}
                  </label>
                  <Input
                    type="number"
                    min="1"
                    value={settings.popupRecentDays ?? 7}
                    onChange={e =>
                      setSettings({
                        ...settings,
                        popupRecentDays: Math.max(1, parseInt(e.target.value, 10) || 1),
                      })
                    }
                  />
                  <p className="mt-1 text-xs text-ink-muted">
                    {t('settings.popupRecentDaysDesc')}
                  </p>
                </div>
              )}
            </div>
          </div>
          )}

          {activeSection === 'test-lab' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-ink-secondary">
                    {t('settings.testLabSidebarTree')}
                  </label>
                  <p className="text-xs text-ink-muted">
                    {t('settings.testLabSidebarTreeDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.experimentalSidebarTree ?? false}
                  onChange={e => {
                    const checked = e.target.checked;
                    setSettings({ ...settings, experimentalSidebarTree: checked });
                    void updateSettings({ experimentalSidebarTree: checked });
                  }}
                  className="w-4 h-4"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-ink-secondary">
                    {t('settings.testLabContextColors')}
                  </label>
                  <p className="text-xs text-ink-muted">
                    {t('settings.testLabContextColorsDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.experimentalSidebarColors ?? false}
                  onChange={e => {
                    const checked = e.target.checked;
                    setSettings({ ...settings, experimentalSidebarColors: checked });
                    void updateSettings({ experimentalSidebarColors: checked });
                  }}
                  className="w-4 h-4"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-ink-secondary">
                    {t('settings.testLabDownloads')}
                  </label>
                  <p className="text-xs text-ink-muted">
                    {t('settings.testLabDownloadsDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.experimentalDownloads ?? false}
                  onChange={e => {
                    const checked = e.target.checked;
                    setSettings({ ...settings, experimentalDownloads: checked });
                    void updateSettings({ experimentalDownloads: checked });
                  }}
                  className="w-4 h-4"
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-medium text-ink-secondary">
                    {t('settings.disableDailyDigest')}
                  </label>
                  <p className="text-xs text-ink-muted">
                    {t('settings.disableDailyDigestDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.disableDailyDigest ?? false}
                  onChange={e => {
                    const checked = e.target.checked;
                    setSettings({ ...settings, disableDailyDigest: checked });
                    void updateSettings({ disableDailyDigest: checked });
                  }}
                  className="w-4 h-4"
                />
              </div>
            </div>
          )}

          {activeSection === 'translation' && (
          /* Translation */
          <div id="translation-settings">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                  {t('settings.translation')}
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {t('settings.translationDesc')}
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings.enableTranslation}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    enableTranslation: e.target.checked,
                  })
                }
                className="w-4 h-4"
              />
            </div>

            {settings.enableTranslation && (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    {t('settings.translationTargetLanguage')}
                  </label>
                  <Input
                    value={settings.translationTargetLanguage}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        translationTargetLanguage: e.target.value,
                      })
                    }
                    placeholder={t('settings.translationTargetPlaceholder')}
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    {t('settings.translationSourceLanguage')}
                  </label>
                  <Input
                    value={settings.translationSourceLanguage ?? ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        translationSourceLanguage: e.target.value,
                      })
                    }
                    placeholder={t('settings.translationSourcePlaceholder')}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    {t('settings.translationAutoFetch')}
                  </label>
                  <input
                    type="checkbox"
                    checked={settings.translationAutoFetch}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        translationAutoFetch: e.target.checked,
                      })
                    }
                    className="w-4 h-4"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">正文翻译方式</label>
                  <select value={settings.bodyTranslationProvider} onChange={(e) => setSettings({ ...settings, bodyTranslationProvider: e.target.value as Settings['bodyTranslationProvider'] })} className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800">
                    <option value="ai">AI 分段翻译</option>
                    <option value="google">Google 机翻</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">默认阅读视图</label>
                  <select value={settings.defaultTranslationView} onChange={(e) => setSettings({ ...settings, defaultTranslationView: e.target.value as Settings['defaultTranslationView'] })} className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md bg-white dark:bg-gray-800">
                    <option value="original">原文</option>
                    <option value="translated">中译</option>
                    <option value="bilingual">双语对照</option>
                  </select>
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">自动翻译英文标题</label>
                    <p className="text-xs text-gray-500 dark:text-gray-400">只处理最近加载且尚未翻译的英文标题。</p>
                  </div>
                  <input type="checkbox" checked={settings.aiAutoTranslateTitles} onChange={(e) => setSettings({ ...settings, aiAutoTranslateTitles: e.target.checked })} className="w-4 h-4" />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">标题翻译批量上限</label>
                  <Input type="number" min="1" max="40" value={settings.aiTitleTranslationBatchLimit} onChange={(e) => setSettings({ ...settings, aiTitleTranslationBatchLimit: Math.max(1, Math.min(40, Number(e.target.value) || 40)) })} />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"><input type="checkbox" checked={settings.showAttentionHighlights} onChange={(e) => setSettings({ ...settings, showAttentionHighlights: e.target.checked })} />显示 AI 重点高亮</label>
                  <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"><input type="checkbox" checked={settings.showArticleQuality} onChange={(e) => setSettings({ ...settings, showArticleQuality: e.target.checked })} />显示文章质量依据</label>
                  <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"><input type="checkbox" checked={settings.aiAutoAnalyzeOnOpen} onChange={(e) => setSettings({ ...settings, aiAutoAnalyzeOnOpen: e.target.checked })} />打开文章时自动分析</label>
                </div>

                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {t('settings.translationNote')}
                </p>
              </div>
            )}
          </div>
          )}

          {activeSection === 'ai-services' && (
          /* AI Summary */
          <div>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">AI 摘要</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  使用 OpenAI 兼容 API 自动生成文章摘要和关键词。支持 OpenAI、DeepSeek、Ollama 等。
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings.enableAI}
                onChange={(e) =>
                  setSettings({ ...settings, enableAI: e.target.checked })
                }
                className="w-4 h-4"
              />
            </div>

            {settings.enableAI && (
              <div className="space-y-5">
                <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-4">
                  <h3 className="font-medium text-gray-900 dark:text-gray-100">主服务商</h3>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">服务商名称</label>
                    <Input
                      value={settings.aiPrimaryProviderName}
                      onChange={(e) => setSettings({ ...settings, aiPrimaryProviderName: e.target.value })}
                      placeholder="Saturday"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">API 地址</label>
                    <Input
                      value={settings.aiApiEndpoint}
                      onChange={(e) => setSettings({ ...settings, aiApiEndpoint: e.target.value })}
                      placeholder="https://api.openai.com/v1"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">API Key</label>
                    <Input
                      type="password"
                      value={settings.aiApiKey}
                      onChange={(e) => setSettings({ ...settings, aiApiKey: e.target.value })}
                      placeholder="sk-..."
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">模型名称</label>
                    <Input
                      value={settings.aiModel}
                      onChange={(e) => setSettings({ ...settings, aiModel: e.target.value })}
                      placeholder="gpt-5.6-terra"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-medium text-gray-900 dark:text-gray-100">备用服务商（可选）</h3>
                      <p className="text-xs text-gray-500 dark:text-gray-400">主服务临时不可用时，按列表顺序尝试。</p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSettings({
                        ...settings,
                        aiFallbackProviders: [
                          ...settings.aiFallbackProviders,
                          {
                            id: crypto.randomUUID(),
                            name: '',
                            endpoint: '',
                            apiKey: '',
                            model: '',
                            enabled: true,
                          },
                        ],
                      })}
                    >
                      <Plus className="w-4 h-4 mr-1" />添加
                    </Button>
                  </div>

                  {settings.aiFallbackProviders.length === 0 && (
                    <div className="rounded-lg border border-dashed border-gray-300 dark:border-gray-700 p-4 text-sm text-gray-500 dark:text-gray-400">
                      未配置备用服务商，主服务失败时会直接返回错误。
                    </div>
                  )}

                  {settings.aiFallbackProviders.map((provider, index) => (
                    <div key={provider.id} className={`rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-3 ${provider.enabled ? '' : 'opacity-60'}`}>
                      <div className="flex items-center justify-between gap-3">
                        <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
                          <input
                            type="checkbox"
                            checked={provider.enabled}
                            onChange={(e) => updateFallbackProvider(provider.id, { enabled: e.target.checked })}
                            className="w-4 h-4"
                          />
                          备用 {index + 1}
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => moveFallbackProvider(index, -1)}
                            className="p-1 text-gray-400 hover:text-gray-700 disabled:opacity-30 dark:hover:text-gray-200"
                            aria-label="上移"
                          ><ArrowUp className="w-4 h-4" /></button>
                          <button
                            type="button"
                            disabled={index === settings.aiFallbackProviders.length - 1}
                            onClick={() => moveFallbackProvider(index, 1)}
                            className="p-1 text-gray-400 hover:text-gray-700 disabled:opacity-30 dark:hover:text-gray-200"
                            aria-label="下移"
                          ><ArrowDown className="w-4 h-4" /></button>
                          <button
                            type="button"
                            onClick={() => setSettings({
                              ...settings,
                              aiFallbackProviders: settings.aiFallbackProviders.filter(item => item.id !== provider.id),
                            })}
                            className="p-1 text-gray-400 hover:text-red-500 dark:hover:text-red-400"
                            aria-label="删除"
                          ><Trash2 className="w-4 h-4" /></button>
                        </div>
                      </div>
                      <Input
                        value={provider.name}
                        onChange={(e) => updateFallbackProvider(provider.id, { name: e.target.value })}
                        placeholder="服务商名称"
                      />
                      <Input
                        value={provider.endpoint}
                        onChange={(e) => updateFallbackProvider(provider.id, { endpoint: e.target.value })}
                        placeholder="https://example.com/v1"
                      />
                      <Input
                        type="password"
                        value={provider.apiKey}
                        onChange={(e) => updateFallbackProvider(provider.id, { apiKey: e.target.value })}
                        placeholder="API Key"
                      />
                      <Input
                        value={provider.model}
                        onChange={(e) => updateFallbackProvider(provider.id, { model: e.target.value })}
                        placeholder="模型名称"
                      />
                    </div>
                  ))}
                </div>

                <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-4">
                  <div>
                    <h3 className="font-medium text-gray-900 dark:text-gray-100">服务商基准测试</h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      使用固定样本分别测试摘要与翻译。请求逐个执行且至少间隔 3 秒，结果不会保存。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <select
                      value={benchmarkMode}
                      onChange={(event) => setBenchmarkMode(event.target.value as 'quick' | 'standard')}
                      disabled={benchmarkRunning}
                      className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-800"
                    >
                      <option value="quick">快速：每个服务商 2 次请求</option>
                      <option value="standard">标准：每个服务商 6 次请求</option>
                    </select>
                    <Button onClick={() => void runBenchmark()} disabled={benchmarkRunning || benchmarkProviders.length === 0}>
                      {benchmarkRunning ? '测试中...' : '开始测试'}
                    </Button>
                    {benchmarkRunning && (
                      <Button variant="outline" onClick={() => void cancelBenchmark()}>取消</Button>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    固定样本分数只检查 JSON、字段完整度、事实锚点及术语保留；请结合输出预览判断表达质量。
                  </p>
                  {benchmarkCancelled && (
                    <p className="text-sm text-amber-600 dark:text-amber-400">测试已取消，已完成结果仍保留。</p>
                  )}
                  <div className="space-y-3">
                    {benchmarkProviders.map(provider => {
                      const results = providerBenchmarkResults(provider.id);
                      const latencies = results.map(result => result.latencyMs);
                      const summaryResults = results.filter(result => result.task === 'summary');
                      const translationResults = results.filter(result => result.task === 'translation');
                      const average = (values: number[]) => values.length
                        ? Math.round(values.reduce((total, value) => total + value, 0) / values.length)
                        : 0;
                      return (
                        <div key={provider.id} className="rounded-md border border-gray-200 p-3 dark:border-gray-700">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-medium text-gray-900 dark:text-gray-100">{provider.name} · {provider.model}</div>
                            <div className="flex items-center gap-2">
                              <div className="text-xs text-gray-500">完成 {results.length} 项</div>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={benchmarkRunning || providerSwitching || provider.id === settings.aiPrimaryProviderId}
                                onClick={() => void handleSetPrimaryProvider(provider.id)}
                              >
                                {provider.id === settings.aiPrimaryProviderId ? '当前主服务商' : '设为主服务商'}
                              </Button>
                            </div>
                          </div>
                          {results.length > 0 && (
                            <div className="mt-2 grid gap-2 text-sm text-gray-600 dark:text-gray-300 sm:grid-cols-2">
                              <div>耗时中位数：{(median(latencies) / 1000).toFixed(2)}s</div>
                              <div>范围：{(Math.min(...latencies) / 1000).toFixed(2)}–{(Math.max(...latencies) / 1000).toFixed(2)}s</div>
                              <div>摘要固定样本：{average(summaryResults.map(result => result.qualityScore))} 分</div>
                              <div>翻译固定样本：{average(translationResults.map(result => result.qualityScore))} 分</div>
                              <div>结构完整度：{average(results.map(result => result.structureScore))}%</div>
                              <div>严格 JSON：{results.filter(result => result.strictJsonPass).length}/{results.length}</div>
                            </div>
                          )}
                          {results.map(result => (
                            <details key={`${result.task}-${result.attempt}`} className="mt-2 text-xs">
                              <summary className="cursor-pointer text-gray-500">
                                {result.task === 'summary' ? '摘要' : '翻译'} #{result.attempt} · {(result.latencyMs / 1000).toFixed(2)}s · 质量 {result.qualityScore}
                              </summary>
                              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-2 text-gray-700 dark:bg-gray-800 dark:text-gray-300">{result.preview}</pre>
                            </details>
                          ))}
                          {Object.entries(benchmarkErrors)
                            .filter(([key]) => key.startsWith(`${provider.id}-`))
                            .map(([key, error]) => <p key={key} className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>)}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <label className="text-sm font-medium text-gray-700 dark:text-gray-300">获取新文章时自动生成摘要</label>
                  <input
                    type="checkbox"
                    checked={settings.aiAutoSummarize}
                    onChange={(e) => setSettings({ ...settings, aiAutoSummarize: e.target.checked })}
                    className="w-4 h-4"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">每天自动生成今日简报</label>
                    <p className="text-xs text-gray-500 dark:text-gray-400">每天自动提炼过去 24 小时精选资讯，并在侧边栏「今日简报」提示未读角标</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.aiAutoDigest ?? true}
                    onChange={(e) => setSettings({ ...settings, aiAutoDigest: e.target.checked })}
                    className="w-4 h-4"
                  />
                </div>

                <p className="text-xs text-gray-500 dark:text-gray-400">
                  网络错误、超时、限流、服务端错误或无效响应会切换到备用服务；鉴权和请求配置错误不会切换。API Key 仅存储在本地 IndexedDB，并只发送到对应的 API 地址。
                </p>
              </div>
            )}
          </div>
          )}
              </div>
            </div>

            <div className="sticky bottom-0 z-20 mt-4 rounded-xl border border-gray-200 bg-white/95 p-4 shadow-sm backdrop-blur dark:border-gray-800 dark:bg-gray-900/95">
              {saveError && (
                <p className="mb-3 text-sm text-red-600 dark:text-red-400">{saveError}</p>
              )}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button
                  variant="outline"
                  onClick={() => void handleResetDefaults()}
                  className="w-full sm:w-auto"
                >
                  {t('settings.resetDefaults')}
                </Button>
                <Button onClick={handleSave} className="w-full sm:w-auto sm:min-w-40">
                  {saved ? t('common.saved') : t('common.save')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Options />
  </React.StrictMode>
);
