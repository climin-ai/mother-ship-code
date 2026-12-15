import { useEffect, useId, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, KeyRound, Loader2, Search, X } from 'lucide-react';
import {
  MODEL_CATALOGS,
  REASONING_EFFORTS,
  REASONING_EFFORT_LABELS,
  type ModelCatalogEntry,
  type ProviderDto,
  type ProviderSlug,
  type ReasoningEffort,
} from '@mothership/shared';
import { ApiClientError, api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useSessionStore } from '@/store/session-store';

/**
 * Provider & Model selector (DESIGN.md §6.4).
 *
 * `max-w-2xl`, a searchable grouped provider/model list on the left and a fixed
 * `208px` Reasoning Effort column on the right, plus inline API-key management
 * so a preset can be configured without leaving the picker.
 */
export function ModelProviderModal() {
  const {
    providers,
    providerModalOpen,
    setProviderModalOpen,
    providerModalTrigger,
    selectedProvider,
    selectedModelId,
    reasoningEffort,
    selectModel,
    setReasoningEffort,
    refreshProviders,
  } = useSessionStore();

  const [query, setQuery] = useState('');
  const [draftProviderId, setDraftProviderId] = useState<string | null>(null);
  const [draftModelId, setDraftModelId] = useState<string | null>(null);
  const [draftEffort, setDraftEffort] = useState<ReasoningEffort>(reasoningEffort);
  const [apiKey, setApiKey] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const searchId = useId();
  const keyId = useId();
  const errorId = useId();

  // Re-seed the draft every time the modal opens.
  useEffect(() => {
    if (!providerModalOpen) return;
    setDraftProviderId(selectedProvider?.id ?? null);
    setDraftModelId(selectedModelId);
    setDraftEffort(reasoningEffort);
    setQuery('');
    setApiKey('');
    setError(null);
    setSavingKey(false);
  }, [providerModalOpen, selectedProvider, selectedModelId, reasoningEffort]);

  const draftProvider = useMemo(
    () => providers.find((provider) => provider.id === draftProviderId) ?? null,
    [providers, draftProviderId],
  );

  const grouped = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return providers
      .map((provider) => {
        const catalog: ModelCatalogEntry[] =
          MODEL_CATALOGS[provider.slug as ProviderSlug]?.length > 0
            ? MODEL_CATALOGS[provider.slug as ProviderSlug]
            : [{ id: provider.default_model, label: provider.default_model }];

        const models = needle
          ? catalog.filter(
              (model) =>
                model.label.toLowerCase().includes(needle) ||
                model.id.toLowerCase().includes(needle),
            )
          : catalog;

        return { provider, models };
      })
      .filter((group) => {
        if (!needle) return true;
        return group.provider.name.toLowerCase().includes(needle) || group.models.length > 0;
      });
  }, [providers, query]);

  const hasResults = grouped.some((group) => group.models.length > 0);

  async function handleSaveKey(): Promise<void> {
    if (!draftProvider || apiKey.trim().length === 0 || savingKey) return;

    setSavingKey(true);
    setError(null);

    try {
      await api.providers.update(draftProvider.id, { api_key: apiKey.trim() });
      setApiKey('');
      await refreshProviders();
    } catch (caught) {
      setError(
        caught instanceof ApiClientError
          ? caught.message
          : 'Could not save the API key. Check the server and retry.',
      );
    } finally {
      setSavingKey(false);
    }
  }

  function handleApply(): void {
    if (!draftProviderId || !draftModelId) return;
    selectModel(draftProviderId, draftModelId);
    setReasoningEffort(draftEffort);
    setProviderModalOpen(false);
  }

  return (
    <Dialog.Root open={providerModalOpen} onOpenChange={setProviderModalOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-backdrop" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            // Return focus to whichever control opened the picker (DESIGN.md §7).
            if (providerModalTrigger) {
              event.preventDefault();
              providerModalTrigger.focus();
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-drawer"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <Dialog.Title className="text-section-title text-ink">
              Provider &amp; Model
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                className="rounded-md p-1 text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </Dialog.Close>
          </div>

          <div className="border-b border-line px-4 py-3">
            <label htmlFor={searchId} className="sr-only">
              Search providers and models
            </label>
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
              />
              <input
                id={searchId}
                type="search"
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search providers or models…"
                className="w-full rounded-md border border-ink-secondary bg-base py-2 ps-8 pe-3 text-ui text-ink placeholder:text-ink-secondary transition-colors duration-150 hover:border-ink focus:border-focusring"
              />
            </div>
          </div>

          <div className="flex min-h-0 flex-1">
            <div
              role="group"
              aria-label="Providers and models"
              className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
            >
              {!hasResults ? (
                <p className="px-2 py-6 text-center text-ui text-ink-secondary">
                  No providers or models match that search.
                </p>
              ) : (
                grouped.map(({ provider, models }) => (
                  <section key={provider.id} className="mb-2">
                    <p className="label-micro px-2 py-1.5">
                      {provider.name}
                      {provider.is_default ? (
                        <span className="ms-1.5 rounded border border-cherry bg-cherry-surface px-1 py-0.5 text-cherry-text">
                          default
                        </span>
                      ) : null}
                    </p>

                    {models.map((model) => {
                      const isSelected =
                        draftProviderId === provider.id && draftModelId === model.id;

                      return (
                        <button
                          key={`${provider.id}:${model.id}`}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => {
                            setDraftProviderId(provider.id);
                            setDraftModelId(model.id);
                          }}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-ui transition-colors duration-150',
                            isSelected
                              ? 'bg-cherry-surface text-cherry-text'
                              : 'text-ink-secondary hover:bg-elevated hover:text-ink',
                          )}
                        >
                          <span className="min-w-0">
                            <span className="block truncate">{model.label}</span>
                            <span className="block truncate font-mono text-code text-ink-secondary">
                              {model.id}
                            </span>
                          </span>
                          {isSelected ? (
                            <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                          ) : null}
                        </button>
                      );
                    })}
                  </section>
                ))
              )}
            </div>

            <div className="w-[208px] shrink-0 border-s border-line px-3 py-3">
              <p className="label-micro">Reasoning Effort</p>
              <div className="mt-1.5 flex flex-col gap-1">
                {REASONING_EFFORTS.map((effort) => {
                  const isSelected = draftEffort === effort;

                  return (
                    <button
                      key={effort}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setDraftEffort(effort)}
                      className={cn(
                        'flex items-center justify-between rounded-md px-2 py-1.5 text-ui transition-colors duration-150',
                        isSelected
                          ? 'bg-royal text-royal-text'
                          : 'text-ink-secondary hover:bg-elevated hover:text-ink',
                      )}
                    >
                      <span>{REASONING_EFFORT_LABELS[effort]}</span>
                      {isSelected ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : null}
                    </button>
                  );
                })}
              </div>

              {draftProvider ? (
                <div className="mt-4 border-t border-line pt-3">
                  <p className="label-micro">Model Capacity</p>
                  <p className="mt-1 font-mono text-code text-ink">
                    {formatCapacity(draftProvider, draftModelId)}
                  </p>
                </div>
              ) : null}
            </div>
          </div>

          {draftProvider ? (
            <div className="border-t border-line px-4 py-3">
              <label htmlFor={keyId} className="mb-1.5 block text-ui text-ink-secondary">
                {draftProvider.name} API key
                <span
                  className={cn(
                    'ms-2 rounded border px-1 py-0.5 font-mono text-micro',
                    draftProvider.has_api_key
                      ? 'border-emerald-border bg-emerald-bg text-emerald-text'
                      : 'border-line bg-base text-ink-secondary',
                  )}
                >
                  {draftProvider.has_api_key ? 'configured' : 'not configured'}
                </span>
              </label>

              <div className="flex gap-2">
                <input
                  id={keyId}
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  disabled={savingKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder="Paste a key to store it encrypted"
                  className="min-w-0 flex-1 rounded-md border border-ink-secondary bg-base px-3 py-1.5 font-mono text-code text-ink placeholder:text-ink-secondary transition-colors duration-150 hover:border-ink disabled:cursor-not-allowed disabled:bg-sidebar"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveKey()}
                  disabled={savingKey || apiKey.trim().length === 0}
                  className="flex items-center gap-1.5 rounded-md border border-ink-secondary bg-elevated px-3 py-1.5 text-ui text-ink transition-colors duration-150 hover:border-ink disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-ink-muted"
                >
                  {savingKey ? (
                    <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                  <span>Save</span>
                </button>
              </div>

              <p className="mt-1.5 text-[11px] leading-4 text-ink-secondary">
                Encrypted with AES-256-GCM before it touches SQLite. Never returned by any endpoint.
              </p>
            </div>
          ) : null}

          {error ? (
            <p
              id={errorId}
              role="alert"
              className="px-4 pb-2 text-[11px] leading-4 text-crimson-text"
            >
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-line bg-sidebar px-4 py-3">
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-md border border-ink-secondary bg-elevated px-3 py-1.5 text-ui text-ink transition-colors duration-150 hover:border-ink"
              >
                Cancel
              </button>
            </Dialog.Close>
            <button
              type="button"
              onClick={handleApply}
              disabled={!draftProviderId || !draftModelId}
              className="rounded-md border border-ink-secondary bg-cherry px-3.5 py-1.5 text-ui font-semibold text-white transition-colors duration-150 hover:border-ink hover:bg-cherry-hover disabled:cursor-not-allowed disabled:border-line disabled:bg-line disabled:text-ink-secondary"
            >
              Use selection
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Context capacity for the draft model, or an explicit unavailable state. */
function formatCapacity(provider: ProviderDto, modelId: string | null): string {
  if (!modelId) return '—';

  const catalog = MODEL_CATALOGS[provider.slug as ProviderSlug] ?? [];
  const entry = catalog.find((model) => model.id === modelId);

  if (!entry?.contextLimit) return 'unavailable';
  return `${Math.round(entry.contextLimit / 1000).toLocaleString('en-US')}k tokens`;
}
