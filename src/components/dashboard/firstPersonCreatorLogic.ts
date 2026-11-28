import { firstPersonApi, type FirstPersonVariant } from "@/lib/api/api";
import articleCreatorLogic from "@/components/article/creatorLogic";
import { reindexContentBlocks } from "@/lib/utils/contentBlocks";
import {
  clearDashboardPreview,
  openDashboardPreview,
  readDashboardPreview,
} from "@/lib/utils/dashboardPreview";
import {
  createUnsavedChangesGuard,
  type UnsavedChangesGuard,
} from "@/lib/utils/unsavedChangesGuard";

const PREVIEW_KEY = "firstPersonPreview";

// "От первого лица" reuses the article block editor/category/tags/author
// machinery wholesale (via articleCreatorLogic), including the main image
// upload (article.imageUrl). It is never eligible to become a landing
// main/category hero. article.variant switches it between "first-person"
// (portrait card) and "opinion" («мнение», main-image card).
export default function firstPersonCreatorLogic(initialState = {}) {
  // First-person reads its own preview snapshot in init(). The article base
  // must not act as an article preview, or it would load the article's snapshot.
  const baseLogic = articleCreatorLogic({
    ...initialState,
    isPreview: false,
    watchUnsavedChanges: false,
  });

  // initialVariant: the create page passes "opinion" for ?variant=opinion
  // (the «Мнения» list's "Создать"). Edit mode loads the variant from the document.
  const { isPreview = false, initialVariant } = initialState as {
    isPreview?: boolean;
    initialVariant?: FirstPersonVariant;
  };

  let unsavedGuard: UnsavedChangesGuard | null = null;

  return {
    ...baseLogic,

    // Kept inside `article` on purpose: the preview snapshot and the
    // unsaved-changes guard both take `article` whole, so the switch reaches
    // them without extra wiring.
    article: {
      ...baseLogic.article,
      variant: (initialVariant === "opinion" ? "opinion" : "first-person") as FirstPersonVariant,
    },

    // Widens previewAuthorDisplay beyond baseLogic's {name, avatarUrl} shape
    // so assigning the extra noBgAvatarUrl field below type-checks.
    previewAuthorDisplay: { name: "", avatarUrl: "", noBgAvatarUrl: "" },

    loadLandingPlacements() {},
    getMainHeroTarget() {
      return null;
    },
    getCategoryHeroTarget() {
      return null;
    },

    init() {
      baseLogic.init.call(this);

      // Documents saved before the switch have no variant. Normalize before
      // the unsaved-changes guard takes its baseline, or opening an old
      // material would already count as an edit.
      this.article.variant =
        this.article.variant === "opinion" ? "opinion" : "first-person";

      if (!isPreview) {
        // Opening the editor drops any leftover snapshot so it can't go stale.
        clearDashboardPreview(PREVIEW_KEY);
        // @ts-ignore Alpine magic $el is available at runtime.
        unsavedGuard = createUnsavedChangesGuard(this.$el, () => ({
          article: this.article,
          selectedAuthorId: this.selectedAuthorId,
          useNewAuthor: this.useNewAuthor,
          newAuthorFirstName: this.newAuthorFirstName,
          newAuthorLastName: this.newAuthorLastName,
        }));
        return;
      }

      try {
        const previewState = readDashboardPreview<any>(PREVIEW_KEY);
        if (!previewState?.article) return;

        this.article = { ...this.article, ...previewState.article };
        this.article.contentBlocks = Array.isArray(
          previewState.article.contentBlocks,
        )
          ? previewState.article.contentBlocks
          : [];
        this.articleId =
          typeof previewState.articleId === "string"
            ? previewState.articleId
            : this.articleId;
        this.isEditMode = Boolean(previewState.isEditMode);
        this.selectedAuthorId =
          typeof previewState.selectedAuthorId === "string"
            ? previewState.selectedAuthorId
            : "";
        this.useNewAuthor = Boolean(previewState.useNewAuthor);
        this.newAuthorFirstName =
          typeof previewState.newAuthorFirstName === "string"
            ? previewState.newAuthorFirstName
            : "";
        this.newAuthorLastName =
          typeof previewState.newAuthorLastName === "string"
            ? previewState.newAuthorLastName
            : "";
        this.previewAuthorDisplay =
          previewState.authorDisplay &&
          typeof previewState.authorDisplay === "object"
            ? {
                name:
                  typeof previewState.authorDisplay.name === "string"
                    ? previewState.authorDisplay.name
                    : "",
                avatarUrl:
                  typeof previewState.authorDisplay.avatarUrl === "string"
                    ? previewState.authorDisplay.avatarUrl
                    : "",
                noBgAvatarUrl:
                  typeof previewState.authorDisplay.noBgAvatarUrl === "string"
                    ? previewState.authorDisplay.noBgAvatarUrl
                    : "",
              }
            : { name: "", avatarUrl: "", noBgAvatarUrl: "" };
      } catch (error) {
        console.error("Failed to load first-person preview draft:", error);
      }
    },

    getSelectedAuthorNoBgAvatar() {
      const selectedAuthor = this.authors.find(
        (author: any) => author.id === this.selectedAuthorId,
      );
      return selectedAuthor?.noBgAvatar || "";
    },

    previewFirstPerson() {
      if (!this.prepareBlocksForAction()) return;

      const authorDisplay = {
        ...this.getSelectedAuthorDisplay(),
        noBgAvatarUrl: this.getSelectedAuthorNoBgAvatar(),
      };
      const previewState = {
        article: this.article,
        articleId: this.articleId,
        isEditMode: this.isEditMode,
        selectedAuthorId: this.selectedAuthorId,
        useNewAuthor: this.useNewAuthor,
        newAuthorFirstName: this.newAuthorFirstName,
        newAuthorLastName: this.newAuthorLastName,
        authorDisplay,
      };
      if (!openDashboardPreview(PREVIEW_KEY, "/dashboard/first-person/preview", previewState)) {
        (globalThis as any).Alpine.store("ui").showToast("Не удалось открыть предпросмотр.", "error");
      }
    },

    async saveFirstPerson() {
      if (!this.prepareBlocksForAction()) return;
      if (this.isSaving) return;
      this.isSaving = true;

      const toast = (msg: string) =>
        (globalThis as any).Alpine.store("ui").showToast(msg, "error");

      // baseLogic infers `article.contentBlocks` as `never[]` from its empty
      // literal default (nothing here widens it the way eventCreatorLogic's
      // article-override spread does) — cast to unblock the real runtime array.
      this.article.contentBlocks = reindexContentBlocks(
        this.article.contentBlocks,
      ) as any;

      if (
        this.article.contentBlocks.some(
          (block: any) => !this.validateVideoBlock(block),
        )
      ) {
        this.isSaving = false;
        return;
      }
      if (
        this.article.contentBlocks.some(
          (block: any) => !this.validateTweetBlock(block),
        )
      ) {
        this.isSaving = false;
        return;
      }

      if (!this.article.title?.trim()) {
        toast("Напиши заголовок материала.");
        this.isSaving = false;
        return;
      }

      if (!this.article.imageUrl) {
        toast(
          "Теперь у каждого материала «от первого лица» должна быть главная картинка — загрузи её, чтобы сохранить.",
        );
        this.isSaving = false;
        return;
      }

      if (!this.article.category) {
        toast("Выбери категорию — без неё материал не сохранится.");
        this.isSaving = false;
        return;
      }

      const selectedCategoryTags = this.getSelectedCategoryTags();
      if (
        !Array.isArray(selectedCategoryTags) ||
        selectedCategoryTags.length === 0
      ) {
        toast("Добавь хотя бы один тег — без него материал не сохранится.");
        this.isSaving = false;
        return;
      }

      try {
        const resolvedAuthorId = await this.resolveAuthorId();
        const isParisCategory = this.isParisCategory();
        const payload = {
          title: this.article.title,
          authorId: resolvedAuthorId,
          imageUrl: this.article.imageUrl,
          variant: this.article.variant,
          content: this.article.contentBlocks,
          category: this.article.category,
          tags: selectedCategoryTags,
          parisSubCategories: isParisCategory
            ? this.article.parisSubCategories
            : [],
          parisDistrict: isParisCategory
            ? this.article.parisDistrict || null
            : null,
          isMaagChoice: Boolean(this.article.isMaagChoice),
          published: Boolean(this.article.published),
        };

        if (this.isEditMode && this.articleId) {
          await firstPersonApi.update(this.articleId, payload);
          clearDashboardPreview(PREVIEW_KEY);
          unsavedGuard?.markSaved();
          (globalThis as any).Alpine.store("ui").showToast("Материал обновлён!");
          setTimeout(() => {
            globalThis.location.href = "/dashboard";
          }, 1500);
        } else {
          const created = await firstPersonApi.create(payload);
          this.articleId = created.id;
          clearDashboardPreview(PREVIEW_KEY);
          unsavedGuard?.markSaved();
          (globalThis as any).Alpine.store("ui").showToast(
            "Материал «от первого лица» создан!",
          );
          setTimeout(() => {
            globalThis.location.href = "/dashboard";
          }, 1500);
        }
      } catch (error) {
        console.error("First-person save error:", error);
        const message =
          error instanceof Error
            ? error.message
            : "Что-то пошло не так при сохранении материала.";
        (globalThis as any).Alpine.store("ui").showToast(message, "error");
        this.isSaving = false;
      }
    },

    deleteFirstPerson(redirectUrl: string) {
      if (!this.articleId) return;

      const performDelete = async () => {
        try {
          await firstPersonApi.delete(this.articleId as string);
          unsavedGuard?.markSaved();
          (globalThis as any).Alpine.store("ui").showToast("Материал удалён");
          setTimeout(() => {
            globalThis.location.href = redirectUrl || "/dashboard";
          }, 1500);
        } catch (error) {
          console.error(error);
          (globalThis as any).Alpine.store("ui").showToast(
            "Не удалось удалить материал.",
            "error",
          );
        }
      };

      const uiStore = (globalThis as any).Alpine?.store?.("ui");
      if (uiStore?.showConfirmation) {
        uiStore.showConfirmation(
          `Удалить материал «${this.article.title || "без названия"}»? Это необратимо.`,
          performDelete,
        );
      } else if (globalThis.confirm("Удалить материал?")) {
        performDelete();
      }
    },
  };
}
