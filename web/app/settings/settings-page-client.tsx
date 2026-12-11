"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  LogOut,
  RotateCcw,
  Search,
  Sparkles,
  Zap,
} from "lucide-react";
import { WaleLogo } from "@/components/wale-logo";
import type { ApiTokenInfo } from "@/lib/auth/api-token";
import type { MemoryState } from "@/lib/assistant/memory";
import type { CatalogModel } from "@/lib/assistant/model-catalog";
import {
  DEFAULT_DEEP_MODEL_ID,
  DEFAULT_FAST_MODEL_ID,
  formatShortModelName,
} from "@/lib/assistant/model-ids";
import { type AppSettings, DEFAULT_APP_SETTINGS } from "@/lib/settings/types";
import { cn } from "@/lib/utils";
import { McpConnectionsSection } from "./mcp-connections-section";
import { ApiTokenSection } from "./api-token-section";
import { MemorySection } from "./memory-section";
import { SkillsSection } from "./skills-section";

function formatPriceAmount(usdPerMillion: number): string {
  if (usdPerMillion === 0) return "Free";
  if (usdPerMillion < 0.1) return `$${usdPerMillion.toFixed(3).replace(/0$/, "")}`;
  return `$${usdPerMillion.toFixed(2)}`;
}

function formatPriceSummary(model?: CatalogModel): string | null {
  if (
    !model ||
    model.inputPricePerMillion === undefined ||
    model.outputPricePerMillion === undefined
  ) {
    return null;
  }
  if (model.inputPricePerMillion === 0 && model.outputPricePerMillion === 0) {
    return "Free";
  }
  return `${formatPriceAmount(model.inputPricePerMillion)}/M in · ${formatPriceAmount(model.outputPricePerMillion)}/M out`;
}

function formatCompactPrice(model: CatalogModel): string | null {
  if (
    model.inputPricePerMillion === undefined ||
    model.outputPricePerMillion === undefined
  ) {
    return null;
  }
  if (model.inputPricePerMillion === 0 && model.outputPricePerMillion === 0) {
    return "Free";
  }
  return `${formatPriceAmount(model.inputPricePerMillion)} / ${formatPriceAmount(model.outputPricePerMillion)}`;
}

function isEditableElement(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * Pill-triggered searchable combobox for choosing an OpenRouter model, modeled
 * after clean two-tier orchestrator settings.
 */
function ModelPicker({
  testId,
  label,
  tier,
  value,
  models,
  onChange,
}: {
  testId: string;
  label: string;
  tier: "fast" | "deep";
  value: string;
  models: CatalogModel[];
  onChange: (modelId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Ensure the currently selected model (and sane defaults) remain visible
  // even if the OpenRouter catalog is temporarily unavailable.
  const allOptions = useMemo(() => {
    const byId = new Map<string, CatalogModel>();
    for (const m of models) {
      byId.set(m.id, m);
    }
    for (const fallbackId of [value, DEFAULT_FAST_MODEL_ID, DEFAULT_DEEP_MODEL_ID]) {
      if (fallbackId && !byId.has(fallbackId)) {
        byId.set(fallbackId, {
          id: fallbackId,
          displayName: formatShortModelName(fallbackId),
          contextLength: 128_000,
          maxOutputTokens: 8_192,
        });
      }
    }
    return Array.from(byId.values()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    );
  }, [models, value]);

  const selectedModel = useMemo(
    () => allOptions.find((m) => m.id === value),
    [allOptions, value],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return allOptions;
    const terms = needle.split(/\s+/);
    return allOptions.filter((m) => {
      const haystack = `${m.displayName} ${m.id}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [allOptions, query]);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => searchInputRef.current?.focus());
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setQuery("");
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      e.preventDefault();
      setOpen(false);
      setQuery("");
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const priceSummary = formatPriceSummary(selectedModel);
  const TierIcon = tier === "deep" ? Sparkles : Zap;

  return (
    <div ref={containerRef} className="relative flex flex-col items-end gap-1.5 max-sm:w-full max-sm:items-stretch">
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((prev) => !prev);
          setQuery("");
        }}
        className="inline-flex max-w-[280px] max-sm:max-w-none cursor-pointer items-center justify-between gap-2 rounded-full border border-border bg-secondary/80 px-3.5 py-2 text-sm font-medium text-foreground shadow-2xs transition-colors hover:border-ring/50 hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <TierIcon
            className={cn(
              "size-3.5 shrink-0",
              tier === "deep" ? "text-[#A83353]" : "text-[#129472]",
            )}
            aria-hidden="true"
          />
          <span className="truncate">
            {formatShortModelName(value, selectedModel?.displayName)}
          </span>
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {priceSummary && (
        <span className="px-1 text-[11px] tabular-nums text-muted-foreground">
          {priceSummary}
        </span>
      )}

      {open && (
        <div
          role="dialog"
          aria-label={`Choose ${label}`}
          className="absolute top-full right-0 z-40 mt-1.5 w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover shadow-[0_12px_36px_rgba(27,40,56,0.14)]"
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <Search
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search OpenRouter models…"
              aria-label={`Search ${label}`}
              data-testid={`${testId}-search`}
              className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
            />
          </div>

          <div
            role="listbox"
            aria-label={label}
            className="max-h-72 overflow-y-auto py-1"
          >
            {filtered.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                No matching models found.
              </p>
            ) : (
              filtered.map((model) => {
                const isSelected = model.id === value;
                const compactPrice = formatCompactPrice(model);
                return (
                  <button
                    key={model.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-model-id={model.id}
                    onClick={() => {
                      onChange(model.id);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-secondary",
                      isSelected && "bg-secondary/75 font-medium text-foreground",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Check
                        className={cn(
                          "size-3.5 shrink-0 text-[#129472]",
                          isSelected ? "opacity-100" : "opacity-0",
                        )}
                        aria-hidden="true"
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-foreground">
                          {model.displayName}
                        </span>
                        <span className="block truncate text-[10px] text-muted-foreground/80">
                          {model.id}
                        </span>
                      </span>
                    </span>
                    {compactPrice && (
                      <span
                        title="Input / Output per 1M tokens"
                        className="shrink-0 text-[10px] tabular-nums text-muted-foreground"
                      >
                        {compactPrice}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type SettingsSaveState = "idle" | "saving" | "saved" | "error";

export function SettingsPageClient({
  initialSettings,
  initialModels,
  initialApiToken,
  initialMemory,
  appUrl,
  backHref,
}: {
  initialSettings: AppSettings;
  initialModels: CatalogModel[];
  initialApiToken: ApiTokenInfo | null;
  initialMemory: MemoryState;
  appUrl: string;
  backHref: string;
}) {
  const router = useRouter();
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [models, setModels] = useState<CatalogModel[]>(initialModels);
  const [saveState, setSaveState] = useState<SettingsSaveState>("idle");

  // Escape returns to the previous screen (usually the editor), unless a
  // nested popover/confirmation handled it or a text field is focused (blur
  // first so unsaved edits aren't discarded on a stray Escape).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      if (isEditableElement(e.target)) {
        e.preventDefault();
        e.target.blur();
        return;
      }
      e.preventDefault();
      router.push(backHref);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [backHref, router]);

  // Retry fetching OpenRouter models client-side if SSR catalog load failed.
  useEffect(() => {
    if (models.length > 0) return;
    let cancelled = false;
    fetch("/api/models")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { models?: CatalogModel[] } | null) => {
        if (!cancelled && Array.isArray(data?.models)) {
          setModels(data.models);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [models.length]);

  const persistAssistantModels = async (nextModels: AppSettings["assistantModels"]) => {
    const nextSettings: AppSettings = {
      ...settings,
      assistantModels: nextModels,
    };
    setSettings(nextSettings);
    setSaveState("saving");

    const url = "/api/settings";
    try {
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assistantModels: nextModels }),
      });
      if (!res.ok) {
        setSaveState("error");
        return;
      }
      const body = (await res.json()) as { settings?: AppSettings };
      if (body.settings) {
        setSettings(body.settings);
      }
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  };

  const isDefault =
    settings.assistantModels.fastModelId ===
      DEFAULT_APP_SETTINGS.assistantModels.fastModelId &&
    settings.assistantModels.deepModelId ===
      DEFAULT_APP_SETTINGS.assistantModels.deepModelId;

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex h-10 max-lg:h-12 shrink-0 items-center justify-between border-b border-border bg-background px-3 select-none">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Link
            href={backHref}
            data-testid="settings-back-link"
            title="Back to editor (Esc)"
            aria-keyshortcuts="Escape"
            className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span className="max-sm:hidden">Back to editor</span>
          </Link>
          <span className="text-muted-foreground/45">/</span>
          <span className="inline-flex items-center gap-1.5 font-semibold tracking-tight text-foreground">
            <WaleLogo className="size-5 shadow-2xs" />
            <span>Settings</span>
          </span>
          {saveState !== "idle" && (
            <span
              data-testid="settings-save-status"
              className={cn(
                "text-[11px]",
                saveState === "error"
                  ? "text-[#D44466]"
                  : "text-muted-foreground/75",
              )}
            >
              {saveState === "saving"
                ? "Saving…"
                : saveState === "error"
                  ? "Save failed"
                  : "Saved"}
            </span>
          )}
        </div>

        <form method="post" action="/api/auth/logout">
          <button
            type="submit"
            aria-label="Sign out"
            title="Sign out"
            className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <LogOut className="size-[15px]" aria-hidden="true" />
          </button>
        </form>
      </header>

      <main className="wale-canvas flex-1 px-6 py-10 max-sm:px-4 max-sm:py-6">
        <div className="mx-auto w-full max-w-[740px]">
          <section aria-labelledby="assistant-models-heading">
            <h1
              id="assistant-models-heading"
              className="text-lg font-semibold tracking-tight text-foreground"
            >
              Assistant Models
            </h1>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              Choose the two models you toggle between in the assistant bar.
              Pairing a top-tier strategic model with a faster, cheaper
              workhorse gives you deep editorial judgment when you need it
              without burning tokens on everyday edits.
            </p>

            <div className="mt-5 divide-y divide-border rounded-xl border border-border bg-card shadow-[0_4px_20px_rgba(38,76,115,0.05)]">
              <div className="flex items-start justify-between gap-6 p-5 max-sm:flex-col max-sm:gap-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-foreground">
                    Deep Model
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Handles big-picture editorial thinking: essay structure,
                    sequencing, argument critique, and voice passes. Pick a
                    top-tier frontier model.
                  </p>
                </div>
                <div className="shrink-0 max-sm:w-full">
                  <ModelPicker
                    testId="deep-model-picker"
                    label="Deep model"
                    tier="deep"
                    value={settings.assistantModels.deepModelId}
                    models={models}
                    onChange={(deepModelId) =>
                      void persistAssistantModels({
                        ...settings.assistantModels,
                        deepModelId,
                      })
                    }
                  />
                </div>
              </div>

              <div className="flex items-start justify-between gap-6 p-5 max-sm:flex-col max-sm:gap-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-foreground">
                    Fast Model
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Handles everyday editing: grammar fixes, tightening prose,
                    quick rewrites, and inline margin comments. Pick a faster,
                    cheaper model.
                  </p>
                </div>
                <div className="shrink-0 max-sm:w-full">
                  <ModelPicker
                    testId="fast-model-picker"
                    label="Fast model"
                    tier="fast"
                    value={settings.assistantModels.fastModelId}
                    models={models}
                    onChange={(fastModelId) =>
                      void persistAssistantModels({
                        ...settings.assistantModels,
                        fastModelId,
                      })
                    }
                  />
                </div>
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-4 px-1 text-xs text-muted-foreground">
              <span>
                Prices shown are per 1M input / output tokens via OpenRouter.
              </span>
              {!isDefault && (
                <button
                  type="button"
                  data-testid="reset-default-models"
                  onClick={() =>
                    void persistAssistantModels(
                      DEFAULT_APP_SETTINGS.assistantModels,
                    )
                  }
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground"
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  Reset defaults
                </button>
              )}
            </div>
          </section>

          <MemorySection initialMemory={initialMemory} />

          <SkillsSection
            initialSkills={initialSettings.skills}
            onSettingsSaved={(nextSettings) => setSettings(nextSettings)}
          />

          <McpConnectionsSection url={`${appUrl}/api/mcp`} />
          <ApiTokenSection initialApiToken={initialApiToken} appUrl={appUrl} />
        </div>
      </main>
    </div>
  );
}
