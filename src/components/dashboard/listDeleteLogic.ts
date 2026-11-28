// Delete for every dashboard list page: confirmation dialog, DELETE with the
// caller's token, toast, reload. Each *ListLogic.ts calls this with its own
// endpoint and texts, so the lazy registry and the list templates keep their
// component names.
//
// The returned methods are exactly the shared list stubs of the lazy skeleton
// (lazyLoadPlugin.ts: apiBase, buildApiUrl, confirmAndDelete,
// handleDeleteClick) plus two helpers used only after load. Plain methods
// only: the lazy loader merges with Object.assign, which drops getters.
import type { UiStore } from "@/stores/uiStore";
import { getIdToken } from "@/lib/firebase/client";

declare const Alpine: any;

export interface ListDeleteOptions {
  // API path of one item, e.g. (id) => `/api/interviews/${id}`.
  deletePath: (id: string) => string;
  deletedMessage: string;
  failedMessage: string;
  // Defaults to `Удалить «title»? Это действие необратимо.`
  confirmMessage?: (title: string) => string;
}

const defaultConfirmMessage = (title: string) =>
  `Удалить «${title}»? Это действие необратимо.`;

export const createListDeleteLogic = (apiBaseUrl: string, options: ListDeleteOptions) => ({
  apiBase: apiBaseUrl,

  getUiStore(): UiStore | null {
    return Alpine.store("ui");
  },

  notify(message: string, type: "success" | "error" = "success") {
    const store = this.getUiStore();
    if (store?.showToast) {
      store.showToast(message, type);
    } else {
      globalThis.alert(message);
    }
  },

  buildApiUrl(path: string) {
    try {
      // No double slash when apiBase ends with one and path starts with one.
      const combined = `${this.apiBase.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
      return new URL(combined).toString();
    } catch (error) {
      console.error("Invalid API base URL", error);
      return path;
    }
  },

  async confirmAndDelete(id: string) {
    try {
      const token = await getIdToken();
      const response = await fetch(this.buildApiUrl(options.deletePath(id)), {
        method: "DELETE",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      // 204 No Content is a success.
      if (!response.ok && response.status !== 204) {
        throw new Error(`Deletion failed with status: ${response.status}`);
      }
      this.notify(options.deletedMessage);
      // A short delay so the toast is seen before the reload.
      setTimeout(() => {
        globalThis.location.reload();
      }, 1500);
    } catch (error) {
      console.error(error);
      this.notify(options.failedMessage, "error");
    }
  },

  handleDeleteClick(id: string, title: string) {
    if (!id) return;

    const uiStore = this.getUiStore();
    const message = (options.confirmMessage ?? defaultConfirmMessage)(title);
    if (uiStore?.showConfirmation) {
      uiStore.showConfirmation(message, () => this.confirmAndDelete(id));
    } else {
      console.warn("UI store is not available, deleting without confirmation.");
      this.confirmAndDelete(id);
    }
  },
});
