import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Check, CircleNotch, Key, MagnifyingGlass } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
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
import {
  canUseModelSelection,
  defaultDraftModelForProvider,
  PROVIDER_KEY_LOCK_NOTE,
} from '@/lib/model-selection';
import { buildProviderCreateInput } from '@/lib/provider-form';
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
    persistSelection,
    setReasoningEffort,
    refreshProviders,
  } = useSessionStore();

  const [query, setQuery] = useState('');
  const [draftProviderId, setDraftProviderId] = useState<string | null>(null);
  const [draftModelId, setDraftModelId] = useState<string | null>(null);
  const [draftEffort, setDraftEffort] = useState<ReasoningEffort>(reasoningEffort);
  const [apiKey, setApiKey] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [savingSelection, setSavingSelection] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addBaseUrl, setAddBaseUrl] = useState('');
  const [addDefaultModel, setAddDefaultModel] = useState('');
  const [addApiKey, setAddApiKey] = useState('');
  const [addIsDefault, setAddIsDefault] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addingProvider, setAddingProvider] = useState(false);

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
    setSavingSelection(false);
    setAddOpen(false);
    setAddName('');
    setAddBaseUrl('');
    setAddDefaultModel('');
    setAddApiKey('');
    setAddIsDefault(false);
    setAddError(null);
    setAddingProvider(false);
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

  function resetAddForm(): void {
    setAddName('');
    setAddBaseUrl('');
    setAddDefaultModel('');
    setAddApiKey('');
    setAddIsDefault(false);
    setAddError(null);
  }

  async function handleAddProvider(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (addingProvider) return;

    const built = buildProviderCreateInput({
      name: addName,
      baseUrl: addBaseUrl,
      defaultModel: addDefaultModel,
      apiKey: addApiKey,
      isDefault: addIsDefault,
    });

    if (!built.input) {
      setAddError(built.error);
      return;
    }

    setAddingProvider(true);
    setAddError(null);

    try {
      const created = await api.providers.create(built.input);
      await refreshProviders();
      resetAddForm();
      setAddOpen(false);
      setDraftProviderId(created.id);
      setDraftModelId(created.default_model);
      selectModel(created.id, created.default_model);
    } catch (caught) {
      setAddError(
        caught instanceof ApiClientError
          ? caught.message
          : 'Could not add the provider. Check the server and retry.',
      );
    } finally {
      setAddingProvider(false);
    }
  }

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

  async function handleApply(): Promise<void> {
    if (
      savingSelection ||
      !draftProvider ||
      !canUseModelSelection(draftProvider, draftModelId) ||
      !draftModelId
    ) {
      return;
    }

    setSavingSelection(true);
    setError(null);

    try {
      await persistSelection(draftProvider.id, draftModelId, draftEffort);
      selectModel(draftProvider.id, draftModelId);
      setReasoningEffort(draftEffort);
      setProviderModalOpen(false);
    } catch (caught) {
      setError(
        caught instanceof ApiClientError
          ? caught.message
          : 'Could not save the model selection. Check the server and retry.',
      );
    } finally {
      setSavingSelection(false);
    }
  }

  function handleOpenChange(open: boolean): void {
    if (!open && providerModalTrigger) providerModalTrigger.focus();
    setProviderModalOpen(open);
  }

  return (
    <Dialog open={providerModalOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        showCloseButton
      >
        <DialogHeader className="border-b border-border px-4 py-3">
          <DialogTitle className="text-section-title">Provider &amp; Model</DialogTitle>
        </DialogHeader>

        <div className="border-b border-line px-4 py-3">
          <label htmlFor={searchId} className="sr-only">
            Search providers and models
          </label>
          <div className="relative">
            <MagnifyingGlass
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
              className="w-full rounded-md border border-input-border bg-background py-2 ps-8 pe-3 text-ui text-ink placeholder:text-ink-secondary transition-colors duration-150 hover:border-ink focus:border-focusring"
            />
          </div>
        </div>

        <div className="border-b border-line px-4 py-3">
          <button
            type="button"
            aria-expanded={addOpen}
            onClick={() => {
              setAddOpen((open) => !open);
              setAddError(null);
            }}
            className="flex items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1.5 text-ui text-ink-secondary transition-colors duration-150 hover:bg-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <span>+ Add Provider</span>
          </button>

          {addOpen ? (
            <form
              onSubmit={(event) => void handleAddProvider(event)}
              className="mt-3 flex flex-col gap-2"
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="flex min-w-0 flex-col gap-1 text-micro text-ink-secondary">
                  Name
                  <input
                    value={addName}
                    disabled={addingProvider}
                    onChange={(event) => setAddName(event.target.value)}
                    placeholder="Local vLLM"
                    className="min-w-0 rounded-md border border-input-border bg-background px-2 py-1 font-mono text-code text-ink placeholder:text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-sidebar"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-micro text-ink-secondary">
                  Base URL
                  <input
                    value={addBaseUrl}
                    disabled={addingProvider}
                    onChange={(event) => setAddBaseUrl(event.target.value)}
                    placeholder="https://api.example.com/v1"
                    className="min-w-0 rounded-md border border-input-border bg-background px-2 py-1 font-mono text-code text-ink placeholder:text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-sidebar"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-micro text-ink-secondary">
                  Default Model ID
                  <input
                    value={addDefaultModel}
                    disabled={addingProvider}
                    onChange={(event) => setAddDefaultModel(event.target.value)}
                    placeholder="qwen3-coder"
                    className="min-w-0 rounded-md border border-input-border bg-background px-2 py-1 font-mono text-code text-ink placeholder:text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-sidebar"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-micro text-ink-secondary">
                  API Key (optional)
                  <input
                    type="password"
                    autoComplete="off"
                    value={addApiKey}
                    disabled={addingProvider}
                    onChange={(event) => setAddApiKey(event.target.value)}
                    placeholder="Encrypted with AES-256-GCM"
                    className="min-w-0 rounded-md border border-input-border bg-background px-2 py-1 font-mono text-code text-ink placeholder:text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-sidebar"
                  />
                </label>
              </div>

              <label className="flex items-center gap-2 text-ui text-ink-secondary">
                <input
                  type="checkbox"
                  checked={addIsDefault}
                  disabled={addingProvider}
                  onChange={(event) => setAddIsDefault(event.target.checked)}
                  className="h-3.5 w-3.5 rounded border border-input-border bg-background accent-cherry"
                />
                <span>Set as default</span>
              </label>

              {addError ? (
                <p role="alert" className="text-[11px] leading-4 text-crimson-text">
                  {addError}
                </p>
              ) : null}

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={addingProvider}
                  className="flex items-center gap-1.5 rounded-md border border-ink-secondary bg-cherry px-3 py-1.5 text-ui font-semibold text-primary-foreground transition-colors duration-150 hover:border-ink hover:bg-cherry-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:border-line disabled:bg-line disabled:text-ink-secondary"
                >
                  {addingProvider ? (
                    <CircleNotch aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                  ) : null}
                  <span>{addingProvider ? 'Adding…' : 'Add Provider'}</span>
                </button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={addingProvider}
                  onClick={() => {
                    setAddOpen(false);
                    resetAddForm();
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : null}
        </div>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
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
                  <button
                    type="button"
                    aria-pressed={draftProviderId === provider.id}
                    onClick={() => {
                      setDraftProviderId(provider.id);
                      setDraftModelId((current) =>
                        draftProviderId === provider.id && current
                          ? current
                          : defaultDraftModelForProvider(provider, current),
                      );
                    }}
                    className="flex w-full items-center rounded-md px-2 py-1.5 text-start label-micro transition-colors duration-150 hover:bg-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="min-w-0 truncate">{provider.name}</span>
                    {provider.is_default ? (
                      <span className="ms-1.5 rounded border border-cherry bg-cherry-surface px-1 py-0.5 text-cherry-text">
                        default
                      </span>
                    ) : null}
                  </button>

                  {!provider.has_api_key ? (
                    <p className="px-2 pb-1 text-micro text-ink-secondary">
                      {PROVIDER_KEY_LOCK_NOTE}
                    </p>
                  ) : null}

                  {models.map((model) => {
                    const locked = !provider.has_api_key;
                    const isSelected = draftProviderId === provider.id && draftModelId === model.id;

                    return (
                      <button
                        key={`${provider.id}:${model.id}`}
                        type="button"
                        disabled={locked}
                        aria-pressed={isSelected}
                        onClick={() => {
                          if (locked) return;
                          setDraftProviderId(provider.id);
                          setDraftModelId(model.id);
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-ui transition-colors duration-150',
                          locked
                            ? 'cursor-not-allowed text-ink-secondary disabled:text-ink-secondary'
                            : isSelected
                              ? 'bg-cherry-surface text-cherry-text'
                              : 'text-ink-secondary hover:bg-elevated hover:text-ink',
                        )}
                      >
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate">{model.label}</span>
                            {model.supportsVision === true ? (
                              <span className="shrink-0 rounded border border-line bg-elevated px-1 py-0.5 font-mono text-micro text-ink-secondary">
                                Vision
                              </span>
                            ) : null}
                          </span>
                          <span className="block truncate font-mono text-code text-ink-secondary">
                            {model.id}
                          </span>
                        </span>
                        {isSelected && !locked ? (
                          <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                        ) : null}
                      </button>
                    );
                  })}
                </section>
              ))
            )}
          </div>

          <div className="w-full border-t border-line px-3 py-3 sm:w-[208px] sm:shrink-0 sm:border-t-0 sm:border-s">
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
                    : 'border-line bg-canvas text-ink-secondary',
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
                className="min-w-0 flex-1 rounded-md border border-input-border bg-background px-3 py-1.5 font-mono text-code text-ink placeholder:text-ink-secondary transition-colors duration-150 hover:border-ink disabled:cursor-not-allowed disabled:bg-sidebar"
              />
              <button
                type="button"
                onClick={() => void handleSaveKey()}
                disabled={savingKey || apiKey.trim().length === 0}
                className="flex items-center gap-1.5 rounded-md border border-ink-secondary bg-elevated px-3 py-1.5 text-ui text-ink transition-colors duration-150 hover:border-ink disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-ink-secondary"
              >
                {savingKey ? (
                  <CircleNotch aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Key aria-hidden="true" className="h-3.5 w-3.5" />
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
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <button
            type="button"
            onClick={() => void handleApply()}
            disabled={
              savingSelection ||
              !draftProvider ||
              !canUseModelSelection(draftProvider, draftModelId)
            }
            className="flex items-center gap-1.5 rounded-md border border-ink-secondary bg-cherry px-3.5 py-1.5 text-ui font-semibold text-primary-foreground transition-colors duration-150 hover:border-ink hover:bg-cherry-hover disabled:cursor-not-allowed disabled:border-line disabled:bg-line disabled:text-ink-secondary"
          >
            {savingSelection ? (
              <CircleNotch aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
            ) : null}
            <span>{savingSelection ? 'Saving…' : 'Use selection'}</span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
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
