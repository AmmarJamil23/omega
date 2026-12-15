/**
 * What `/config` (and `/settings`) shows about the model registry overlay: the active model's context window and
 * where it came from, its compaction settings, and the overlay files. Read-only; nothing here prints a key.
 */
import type { ModelProvider } from "@omega/core";
import {
  effectiveCompactionSettings,
  findOverlayModel,
  loadModelRegistry,
  type ResolvedCompactionSettings,
} from "../connect/model-registry-overlay.js";
import { contextWindowForModel } from "./tui/context-ledger.js";

export interface ChatModelRegistryConfigView {
  readonly contextWindow: number;
  /** `overlay` when ~/.omega/models.json or the project file sets the window, else `catalog`. */
  readonly contextWindowSource: "overlay" | "catalog";
  readonly compaction: ResolvedCompactionSettings;
  readonly files: readonly {
    readonly layer: "global" | "project";
    readonly path: string;
    readonly errors: number;
  }[];
  readonly models: number;
  readonly providers: number;
  readonly hidden: number;
}

export function modelRegistryConfigView(
  model: string,
  provider?: ModelProvider,
): ChatModelRegistryConfigView {
  const registry = loadModelRegistry();
  return {
    contextWindow: contextWindowForModel(model, provider),
    contextWindowSource:
      findOverlayModel(model, undefined, registry)?.contextWindow !== undefined
        ? "overlay"
        : "catalog",
    compaction: effectiveCompactionSettings(model, undefined, registry),
    files: registry.files
      .filter((file) => file.exists)
      .map((file) => ({ layer: file.layer, path: file.path, errors: file.errors.length })),
    models: registry.models.length,
    providers: registry.providers.length,
    hidden: registry.hide.length + registry.models.filter((entry) => entry.hidden === true).length,
  };
}
