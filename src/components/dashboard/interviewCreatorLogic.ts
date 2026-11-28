import {
  interviewsApi,
  authorsApi,
} from "@/lib/api/api";
import {
  getInitialRichTextHtml,
  normalizeStoredRichTextHtml,
} from "@/lib/utils/richText";
import { interviewHeaderParts } from "@/lib/utils/interviewHeader";
import {
  MATERIAL_LINK_TYPE_OPTIONS,
  RELATED_CONTENT_TYPE_OPTIONS,
  createEmptyRelatedContent,
  createEmptyRelatedContentLists,
  fetchRelatedContentLists,
  sanitizeRelatedContent,
  type MaterialLinkContentType,
  type RelatedContentType,
} from "@/lib/utils/relatedContent";
import {
  detectVideoProvider,
  getDirectVideoUrl as resolveVideoDirectUrl,
  getVideoEmbedUrl as resolveVideoEmbedUrl,
  getVideoRenderMode as resolveVideoRenderMode,
  normalizeVideoBlock,
} from "@/lib/utils/video";
import {
  getBlockSummary as buildBlockSummary,
  getBlockTypeLabel as resolveBlockTypeLabel,
  getColumnTypeLabel as resolveColumnTypeLabel,
  getLinkedBlockTitle as resolveLinkedBlockTitle,
  getLinkedContentTypeLabel as resolveLinkedContentTypeLabel,
  truncatePreviewText,
} from "@/lib/utils/contentBlockPreview";
import {
  reindexContentBlocks,
  sortAndNormalizeContentBlocks,
  withBlockMeta,
  type EditorBlock,
} from "@/lib/utils/contentBlocks";
import type { EditorAuthor, LoadedAuthorFields } from "@/lib/utils/editorAuthors";
import { createContentCollectionEditorState } from "@/lib/utils/contentCollectionEditor";
import { normalizeContentCollectionId } from "@/lib/utils/contentCollections";
import { app } from "../../lib/firebase/client";
import {
  getStorage,
  ref,
  uploadBytesResumable,
  getDownloadURL,
} from "firebase/storage";
import { createLandingPlacementManager } from "@/components/dashboard/landingPlacementManager";
import { compressImage } from "@/lib/images/compressImage";
import {
  clearDashboardPreview,
  openDashboardPreview,
  readDashboardPreview,
} from "@/lib/utils/dashboardPreview";
import {
  createUnsavedChangesGuard,
  type UnsavedChangesGuard,
} from "@/lib/utils/unsavedChangesGuard";

const PREVIEW_KEY = "interviewPreview";

const storage = getStorage(app);

// Helper to create a new block object
const createBlock = (
  type: string,
  data: Record<string, any>,
  position = 0,
) =>
  withBlockMeta({ type, ...data }, position);

export default function interviewCreatorLogic(initialState = {}) {
  const {
    initialInterview = null,
    initialAuthors = [],
    interviewId = null,
    isEditMode = false,
    isPreview = false,
    ...restInitialState
  } = initialState as {
    initialInterview?: Record<string, unknown> | null;
    initialAuthors?: EditorAuthor[];
    interviewId?: string | null;
    isEditMode?: boolean;
    isPreview?: boolean;
  };

  const normalizeTags = (tags?: string[]) => {
    if (!Array.isArray(tags)) {
      return [];
    }
    const deduped = new Set<string>();
    const normalized: string[] = [];

    for (const rawTag of tags) {
      if (typeof rawTag !== "string") {
        continue;
      }
      const trimmed = rawTag.trim();
      if (!trimmed) {
        continue;
      }
      if (!deduped.has(trimmed)) {
        deduped.add(trimmed);
        normalized.push(trimmed);
      }
    }
    return normalized;
  };

  const normalizeLoadedInterview = (data: any) => {
    if (!data || typeof data !== "object") {
      return null;
    }
    const copy = JSON.parse(JSON.stringify(data));
    const blocks = Array.isArray(copy.content) ? copy.content : [];
    copy.contentBlocks = sortAndNormalizeContentBlocks(blocks).map((block: any) =>
      block?.type === "video"
        ? withBlockMeta(
            normalizeVideoBlock(block) as Record<string, unknown>,
            Number(block.position) || 0,
          )
        : block,
    );
    copy.content = copy.contentBlocks;
    copy.tags = normalizeTags(copy.tags);
    copy.imageCaption = copy.imageCaption ?? "";
    copy.heroOrientation = copy.heroOrientation === "image-right" ? "image-right" : "image-left";
    copy.lead = copy.lead ?? "";
    copy.leadHtml = normalizeStoredRichTextHtml(copy.leadHtml);
    copy.cardLead = copy.cardLead ?? "";
    copy.cardTitle = copy.cardTitle ?? "";
    copy.mainQuote = copy.mainQuote ?? "";
    copy.isHotContent = Boolean(copy.isHotContent);
    copy.isNotebookContent = Boolean(copy.isNotebookContent);
    copy.isMaagChoice = Boolean(copy.isMaagChoice);
    copy.paid = Boolean(copy.paid);
    copy.published = Boolean(copy.published);
    copy.publishedAt = copy.publishedAt ?? null;
    copy.relatedContent = sanitizeRelatedContent(copy.relatedContent);
    copy.contentCollectionId = normalizeContentCollectionId(copy.contentCollectionId);
    return copy;
  };

  const normalizeEditableInterviewBlocks = (blocks?: unknown) => {
    const reindexedBlocks = reindexContentBlocks(blocks);
    return reindexedBlocks.map((block: any) =>
      block?.type === "video"
        ? withBlockMeta(
            normalizeVideoBlock(block) as Record<string, unknown>,
            Number(block.position) || 0,
          )
        : block,
    );
  };

  let unsavedGuard: UnsavedChangesGuard | null = null;

  return {
    interview: {
      title: "",
      interviewee: "",
      lead: "",
      leadHtml: "",
      cardLead: "",
      cardTitle: "",
      mainQuote: "",
      isHotContent: false,
      isNotebookContent: false,
      isMaagChoice: false,
      paid: false,
      published: false,
      publishedAt: null,
      imageUrl: "",
      imageCaption: "",
      heroOrientation: "image-left" as "image-left" | "image-right",
      contentBlocks: [] as EditorBlock[],
      tags: [] as string[],
      relatedContent: createEmptyRelatedContent(),
      contentCollectionId: null as string | null,
    },

    showBlockOptions: false,
    editingIndex: null as number | null,
    editingBlock: null as EditorBlock | null,
    draggedBlockId: null as string | null,
    dragOverBlockId: null as string | null,
    isEditingTitle: false,
    editingTitleText: "",
    isEditingCaption: false,
    editingCaptionText: "",
    uploading: false,
    uploadProgress: 0,
    isSaving: false,
    interviewId,
    isEditMode,

    // State for managing content lists for link blocks
    contentListsLoading: false,
    relatedContentLists: createEmptyRelatedContentLists(),
    relatedContentTypeOptions: RELATED_CONTENT_TYPE_OPTIONS,
    materialLinkTypeOptions: MATERIAL_LINK_TYPE_OPTIONS,
    selectedRelatedContentType: "article" as RelatedContentType | "",
    selectedRelatedContentId: "",
    ...createContentCollectionEditorState("interview"),
    authorsLoading: false,
    authors: initialAuthors,
    selectedAuthorId: "",
    useNewAuthor: false,
    newAuthorFirstName: "",
    newAuthorLastName: "",
    previewAuthorDisplay: {
      name: "",
      avatarUrl: "",
    },
    ...createLandingPlacementManager({
      getEntityId() {
        return this.interviewId;
      },
      getMainHeroTarget() {
        return this.interviewId ? { type: "interview", id: this.interviewId } : null;
      },
      supportsCultureInterviewBlock: true,
    }),
    getRichTextInitialHtml(block: { html?: unknown; text?: unknown } | null) {
      return getInitialRichTextHtml(block);
    },
    getColumnRichTextInitialHtml(
      column: { html?: unknown; content?: unknown } | null | undefined,
    ) {
      return getInitialRichTextHtml({
        html: column?.html,
        text: column?.content,
      });
    },
    getBlockTypeLabel(type?: string) {
      return resolveBlockTypeLabel(type);
    },
    getLinkedContentTypeLabel(type?: string) {
      return resolveLinkedContentTypeLabel(type);
    },
    getColumnTypeLabel(type?: string) {
      return resolveColumnTypeLabel(type);
    },
    getPreviewText(value?: string, maxLength = 120) {
      return truncatePreviewText(value, maxLength);
    },
    getLinkedBlockTitle(block: Record<string, any>) {
      return resolveLinkedBlockTitle(block, (currentBlock) => {
        const contentType =
          typeof currentBlock.linkedContentType === "string"
            ? currentBlock.linkedContentType
            : "";
        const contentId =
          typeof currentBlock.linkedContentId === "string"
            ? currentBlock.linkedContentId
            : "";
        if (!contentType || !contentId) {
          return "";
        }
        return this.getRelatedContentItemLabel(contentType, contentId);
      });
    },
    getBlockSummary(block: EditorBlock) {
      return buildBlockSummary(block, {
        resolveLinkedTitle: (currentBlock) => this.getLinkedBlockTitle(currentBlock),
      });
    },

    isTagSelected(value: string) {
      return this.interview.tags.includes(value);
    },
    syncContentBlockOrder(blocks?: EditorBlock[]) {
      this.interview.contentBlocks = reindexContentBlocks(
        blocks ?? this.interview.contentBlocks,
      );
    },
    getVideoProvider(url: string, sourceType = "embed") {
      return detectVideoProvider(url, sourceType);
    },
    getVideoEmbedUrl(url: string) {
      return resolveVideoEmbedUrl(url);
    },
    getVideoDirectUrl(url: string) {
      return resolveVideoDirectUrl(url);
    },
    getVideoRenderMode(url: string, sourceType = "embed") {
      return resolveVideoRenderMode(url, sourceType);
    },
    validateVideoBlock(block: EditorBlock, showToast = true) {
      if (!block || block.type !== "video") {
        return true;
      }
      const normalized = normalizeVideoBlock(block);
      if (!normalized.url) {
        if (showToast) {
          globalThis.Alpine?.store("ui")?.showToast?.(
            "Для видео-блока добавь файл или ссылку.",
            "error",
          );
        }
        return false;
      }
      if (
        normalized.sourceType === "embed" &&
        resolveVideoRenderMode(normalized.url, normalized.sourceType) ===
          "unknown"
      ) {
        if (showToast) {
          globalThis.Alpine?.store("ui")?.showToast?.(
            "Нужна прямая ссылка на видеофайл или готовая ссылка для встраивания, а не обычная страница с видео.",
            "error",
          );
        }
        return false;
      }
      return true;
    },
    toggleTag(value: string) {
      const idx = this.interview.tags.indexOf(value);
      if (idx >= 0) {
        this.interview.tags.splice(idx, 1);
      } else {
        this.interview.tags.push(value);
      }
      this.interview.tags = normalizeTags(this.interview.tags);
    },
    removeTag(value: string) {
      const idx = this.interview.tags.indexOf(value);
      if (idx >= 0) {
        this.interview.tags.splice(idx, 1);
      }
    },
    async fetchContentLists() {
      this.contentListsLoading = true;
      try {
        this.relatedContentLists = await fetchRelatedContentLists();
      } catch (error) {
        console.error("Failed to fetch content lists:", error);
        globalThis.Alpine?.store("ui")?.showToast?.(
          "Не удалось загрузить списки контента.",
          "error",
        );
      } finally {
        this.contentListsLoading = false;
      }
    },

    // Also serves in-body link blocks, whose type may be photoOfTheDay or any
    // string read from a stored block; an unknown key falls back to [].
    getFilteredContentList(contentType: string) {
      return (
        this.relatedContentLists[contentType as MaterialLinkContentType] ?? []
      );
    },
    getAvailableRelatedContentItems() {
      if (!this.selectedRelatedContentType) {
        return [];
      }
      return this.relatedContentLists[this.selectedRelatedContentType] ?? [];
    },
    getSelectedEntityRelatedContent(type: RelatedContentType) {
      return this.interview?.relatedContent?.[type] ?? [];
    },
    getRelatedContentItemLabel(type: string, id: string) {
      const list: Array<{ id: string; title?: string }> =
        this.relatedContentLists[type as MaterialLinkContentType] ?? [];
      const item = list.find((entry) => entry.id === id);
      return item?.title || id;
    },
    addRelatedContent() {
      const type = this.selectedRelatedContentType;
      const id = this.selectedRelatedContentId;

      if (!type || !id) {
        return;
      }

      const normalized = sanitizeRelatedContent(this.interview.relatedContent);
      const currentIds = normalized[type] ?? [];

      if (this.interviewId && type === "interview" && id === this.interviewId) {
        globalThis.Alpine?.store("ui")?.showToast?.(
          "Нельзя привязать текущее интервью к самому себе.",
          "error",
        );
        return;
      }

      if (currentIds.includes(id)) {
        globalThis.Alpine?.store("ui")?.showToast?.(
          "Этот материал уже добавлен.",
          "info",
        );
        return;
      }

      normalized[type] = [...currentIds, id];
      this.interview.relatedContent = normalized;
      this.selectedRelatedContentId = "";
    },
    removeRelatedContent(type: RelatedContentType, id: string) {
      const normalized = sanitizeRelatedContent(this.interview.relatedContent);
      normalized[type] = normalized[type].filter((itemId) => itemId !== id);
      this.interview.relatedContent = normalized;
    },
    getAuthorLabel(author: any) {
      const firstName =
        typeof author?.firstName === "string" ? author.firstName.trim() : "";
      const lastName =
        typeof author?.lastName === "string" ? author.lastName.trim() : "";
      return `${firstName} ${lastName}`.trim();
    },
    getAuthorAvatarUrl(author: any) {
      if (typeof author?.avatarUrl === "string" && author.avatarUrl.trim()) {
        return author.avatarUrl.trim();
      }
      if (typeof author?.avatar === "string" && author.avatar.trim()) {
        return author.avatar.trim();
      }
      return "";
    },
    getSelectedAuthorDisplay() {
      if (this.useNewAuthor) {
        return {
          name: `${this.newAuthorFirstName.trim()} ${this.newAuthorLastName.trim()}`.trim(),
          avatarUrl: "",
        };
      }

      const selectedAuthor = this.authors.find(
        (author: any) => author.id === this.selectedAuthorId,
      );
      if (selectedAuthor) {
        return {
          name: this.getAuthorLabel(selectedAuthor),
          avatarUrl: this.getAuthorAvatarUrl(selectedAuthor),
        };
      }

      const fallbackAuthor = (this.interview as LoadedAuthorFields)?.author;
      if (fallbackAuthor?.firstName || fallbackAuthor?.lastName) {
        return {
          name: this.getAuthorLabel(fallbackAuthor),
          avatarUrl: this.getAuthorAvatarUrl(fallbackAuthor),
        };
      }

      return {
        name: "",
        avatarUrl: "",
      };
    },
    getPreviewAuthorName() {
      const currentDisplay = this.getSelectedAuthorDisplay();
      return currentDisplay.name || this.previewAuthorDisplay.name || "Автор";
    },
    // The preview header, by the same rule as the public page (InterviewHero).
    getPreviewHeader() {
      return interviewHeaderParts(this.interview);
    },
    ensureSelectedAuthorPresent() {
      if (!this.selectedAuthorId) {
        return;
      }
      const exists = this.authors.some(
        (author: any) => author.id === this.selectedAuthorId,
      );
      if (exists) {
        return;
      }
      const fallbackAuthor = (this.interview as LoadedAuthorFields)?.author;
      if (fallbackAuthor?.firstName || fallbackAuthor?.lastName) {
        this.authors.unshift({
          id: this.selectedAuthorId,
          firstName: fallbackAuthor.firstName || "",
          lastName: fallbackAuthor.lastName || "",
          role: fallbackAuthor.role || "author",
          avatar: fallbackAuthor.avatar || "",
        });
      }
    },
    async loadAuthors() {
      this.authorsLoading = true;
      try {
        const authors = await authorsApi.list();
        this.authors = Array.isArray(authors) ? authors : [];
        this.ensureSelectedAuthorPresent();
      } catch (error) {
        console.error("Failed to fetch authors:", error);
      } finally {
        this.authorsLoading = false;
      }
    },
    async resolveAuthorId() {
      if (this.useNewAuthor) {
        const firstName = this.newAuthorFirstName.trim();
        const lastName = this.newAuthorLastName.trim();
        if (!firstName || !lastName) {
          throw new Error("Заполни имя и фамилию нового автора.");
        }
        const createdAuthor = await authorsApi.create({ firstName, lastName });
        this.authors.unshift(createdAuthor);
        this.selectedAuthorId = createdAuthor.id;
        this.useNewAuthor = false;
        this.newAuthorFirstName = "";
        this.newAuthorLastName = "";
        return createdAuthor.id;
      }
      if (!this.selectedAuthorId) {
        throw new Error("Выбери автора из списка или создай нового.");
      }
      return this.selectedAuthorId;
    },

    init() {
      type PreviewState = {
        interview?: unknown;
        interviewId?: string | null;
        isEditMode?: boolean;
        selectedAuthorId?: string;
        useNewAuthor?: boolean;
        newAuthorFirstName?: string;
        newAuthorLastName?: string;
        authorDisplay?: {
          name?: string;
          avatarUrl?: string;
        };
      };

      const previewState = readDashboardPreview<PreviewState>(PREVIEW_KEY);
      let restoredPreviewAuthorState = false;

      if (initialInterview) {
        const normalizedInitial = normalizeLoadedInterview(initialInterview);
        if (normalizedInitial) {
          this.interview = normalizedInitial;
        }
      }
      if (interviewId) {
        this.interviewId = interviewId;
        this.isEditMode = true;
      }
      if (typeof isEditMode === "boolean") {
        this.isEditMode = isEditMode;
      }

      // The draft is only for the preview tab. The editor tab never unloads
      // while previewing, so it must not overlay a stored draft on itself.
      const shouldApplyPreview = isPreview && Boolean(previewState?.interview);

      if (shouldApplyPreview && previewState?.interview) {
        const normalizedPreview = normalizeLoadedInterview(previewState.interview);
        if (normalizedPreview) {
          this.interview = normalizedPreview;
          this.interviewId =
            typeof previewState.interviewId === "string"
              ? previewState.interviewId
              : null;
          this.isEditMode = Boolean(previewState.isEditMode);
        }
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
          previewState.authorDisplay && typeof previewState.authorDisplay === "object"
            ? {
                name:
                  typeof previewState.authorDisplay.name === "string"
                    ? previewState.authorDisplay.name
                    : "",
                avatarUrl:
                  typeof previewState.authorDisplay.avatarUrl === "string"
                    ? previewState.authorDisplay.avatarUrl
                    : "",
              }
            : { name: "", avatarUrl: "" };
        restoredPreviewAuthorState = true;
      } else if (previewState) {
        // Opening the editor drops any leftover snapshot so it can't go stale.
        clearDashboardPreview(PREVIEW_KEY);
      }

      this.interview.tags = this.interview.tags ?? [];
      this.interview.heroOrientation = this.interview.heroOrientation === "image-right" ? "image-right" : "image-left";
      this.interview.isHotContent = Boolean(this.interview.isHotContent);
      this.interview.isNotebookContent = Boolean(this.interview.isNotebookContent);
      this.interview.isMaagChoice = Boolean(this.interview.isMaagChoice);
      this.interview.relatedContent = sanitizeRelatedContent(
        this.interview.relatedContent,
        "interview",
        this.interviewId,
      );
      this.interview.contentBlocks = Array.isArray(this.interview.contentBlocks)
        ? normalizeEditableInterviewBlocks(this.interview.contentBlocks)
        : [];
      if (!restoredPreviewAuthorState) {
        const loadedAuthorId = (this.interview as LoadedAuthorFields).authorId;
        this.selectedAuthorId =
          typeof loadedAuthorId === "string" ? loadedAuthorId : "";
      }
      this.ensureSelectedAuthorPresent();
      this.fetchContentLists();
      this.loadAuthors();
      this.syncCurrentContentCollection();
      this.loadContentCollections();
      this.loadLandingPlacements();

      if (!isPreview) {
        // @ts-ignore Alpine magic $el is available at runtime.
        unsavedGuard = createUnsavedChangesGuard(this.$el, () => ({
          interview: this.interview,
          selectedAuthorId: this.selectedAuthorId,
          useNewAuthor: this.useNewAuthor,
          newAuthorFirstName: this.newAuthorFirstName,
          newAuthorLastName: this.newAuthorLastName,
        }));
      }
    },

    previewInterview() {
      if (this.editingIndex !== null) {
        this.updateBlock();
        if (this.editingIndex !== null) return;
      }

      if (this.uploading) {
        globalThis.Alpine.store("ui").showToast(
          "Подожди — загрузка файла ещё не завершилась.",
          "error",
        );
        return;
      }

      const authorDisplay = this.getSelectedAuthorDisplay();
      const previewState = {
        interview: this.interview,
        interviewId: this.interviewId,
        isEditMode: this.isEditMode,
        selectedAuthorId: this.selectedAuthorId,
        useNewAuthor: this.useNewAuthor,
        newAuthorFirstName: this.newAuthorFirstName,
        newAuthorLastName: this.newAuthorLastName,
        authorDisplay,
      };
      if (!openDashboardPreview(PREVIEW_KEY, "/dashboard/interview/preview", previewState)) {
        globalThis.Alpine.store("ui").showToast("Не удалось открыть предпросмотр.", "error");
      }
    },

    editTitle() {
      this.isEditingTitle = true;
      this.editingTitleText = this.interview.title;
    },
    saveTitle() {
      this.interview.title = this.editingTitleText;
      this.isEditingTitle = false;
    },
    cancelEditTitle() {
      this.isEditingTitle = false;
    },

    editCaption() {
      this.isEditingCaption = true;
      this.editingCaptionText = this.interview.imageCaption;
    },
    saveCaption() {
      this.interview.imageCaption = this.editingCaptionText;
      this.isEditingCaption = false;
    },
    cancelEditCaption() {
      this.isEditingCaption = false;
    },

    async handleImageUpload(
      event: Event,
      isCover = true,
      blockIndex: number | null = null,
      column: string | null = null,
      imageField: string | null = null,
    ) {
      const raw = (event.target as HTMLInputElement).files?.[0];
      if (!raw) return;

      this.uploading = true;
      this.uploadProgress = 0;

      const file = await compressImage(raw);
      const storageRef = ref(storage, `interviews/${Date.now()}-${file.name}`);
      const uploadTask = uploadBytesResumable(storageRef, file);

      uploadTask.on(
        "state_changed",
        (snapshot) => {
          this.uploadProgress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
        },
        (error) => {
          console.error("Upload failed:", error);
          globalThis.Alpine.store("ui").showToast(`Проблема загрузки картинки: ${error.message}`, "error");
          this.uploading = false;
        },
        () => {
          getDownloadURL(uploadTask.snapshot.ref).then((downloadURL) => {
            if (isCover) {
              this.interview.imageUrl = downloadURL;
            } else if (
              column &&
              this.editingBlock &&
              ["two-columns", "three-columns"].includes(this.editingBlock.type)
            ) {
              this.editingBlock[column].content = downloadURL;
              this.editingBlock[column].type = "image";
            } else if (
              imageField &&
              this.editingBlock?.type === "one-big-one-small"
            ) {
              this.editingBlock[imageField] = downloadURL;
            } else if (blockIndex !== null && this.editingIndex !== null && this.interview.contentBlocks[this.editingIndex]?.type === "image") {
              this.interview.contentBlocks[this.editingIndex].url = downloadURL;
              // Also update editingBlock to reflect this change
              if (this.editingBlock && this.editingBlock.type === "image") {
                this.editingBlock.url = downloadURL;
              }
            }
            this.uploading = false;
            globalThis.Alpine.store("ui").showToast("Картинка успешно загружена!");
          });
        },
      );
    },

    handleVideoUpload(event: Event, blockIndex: number | null = null) {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (!file) return;

      this.uploading = true;
      this.uploadProgress = 0;

      const storageRef = ref(storage, `interviews/${Date.now()}-${file.name}`);
      const uploadTask = uploadBytesResumable(storageRef, file);

      uploadTask.on(
        "state_changed",
        (snapshot) => {
          this.uploading = true;
          this.uploadProgress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
        },
        (error) => {
          console.error("Upload failed:", error);
          globalThis.Alpine.store("ui").showToast(`Проблема загрузки видео: ${error.message}`, "error");
          this.uploading = false;
        },
        () => {
          getDownloadURL(uploadTask.snapshot.ref).then((downloadURL) => {
            if (blockIndex !== null && this.editingBlock?.type === "video") {
              this.editingBlock.sourceType = "upload";
              this.editingBlock.url = downloadURL;
              this.editingBlock.provider = "upload";
            }
            this.uploading = false;
            globalThis.Alpine.store("ui").showToast("Видео успешно загружено!");
          });
        },
      );
    },

    // Uploads a slide image for a flipper block being edited
    async handleFlipperSlideUpload(event: Event, slideIndex: number) {
      const raw = (event.target as HTMLInputElement).files?.[0];
      if (!raw) return;

      this.uploading = true;
      this.uploadProgress = 0;

      const file = await compressImage(raw);
      const storageRef = ref(storage, `interviews/${Date.now()}-${file.name}`);
      const uploadTask = uploadBytesResumable(storageRef, file);

      uploadTask.on(
        "state_changed",
        (snapshot) => {
          this.uploadProgress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
        },
        (error) => {
          console.error("Upload failed:", error);
          globalThis.Alpine.store("ui").showToast(`Проблема загрузки картинки: ${error.message}`, "error");
          this.uploading = false;
        },
        () => {
          getDownloadURL(uploadTask.snapshot.ref).then((downloadURL) => {
            if (this.editingBlock?.slides?.[slideIndex] !== undefined) {
              this.editingBlock.slides[slideIndex].imageUrl = downloadURL;
            }
            this.uploading = false;
            globalThis.Alpine.store("ui").showToast("Картинка успешно загружена!");
          });
        },
      );
    },

    openBlockSelector() {
      this.showBlockOptions = true;
    },

    addBlock(type: string) {
      let newBlockData = {};
      switch (type) {
        case "paragraph":
        case "first-paragraph":
          newBlockData = { text: "", html: "" };
          break;
        case "h2":
        case "h3":
        case "quote":
          newBlockData = { text: "", quoteAuthor: "" };
          break;
        case "image":
          newBlockData = { url: "", caption: "" };
          break;
        case "video":
          newBlockData = {
            sourceType: "embed",
            url: "",
            caption: "",
            provider: "unknown",
          };
          break;
        case "two-columns":
          newBlockData = {
            left: { type: "text", content: "", html: "", caption: "", quoteAuthor: "" },
            right: { type: "text", content: "", html: "", caption: "", quoteAuthor: "" },
          };
          break;
        case "three-columns":
          newBlockData = {
            left: { type: "text", content: "", html: "", caption: "", quoteAuthor: "" },
            center: { type: "text", content: "", html: "", caption: "", quoteAuthor: "" },
            right: { type: "text", content: "", html: "", caption: "", quoteAuthor: "" },
          };
          break;
        case "qa":
          newBlockData = { question: "", answer: "", answerHtml: "" };
          break;
        case "link":
          newBlockData = {
            text: "",
            linkedContentType: "article", // Default to article
            linkedContentId: "",
            linkedContentTitle: "",
          };
          break;
        case "url-link":
          newBlockData = { text: "", url: "" };
          break;
        case "flipper":
          newBlockData = {
            slides: [{ imageUrl: "", caption: "" }],
          };
          break;
        case "one-big-one-small":
          newBlockData = {
            portraitImageUrl: "",
            portraitImageCaption: "",
            landscapeImageUrl: "",
            landscapeImageCaption: "",
          };
          break;
        default:
          break;
      }

      const newBlock = createBlock(
        type,
        newBlockData,
        this.interview.contentBlocks.length,
      );
      this.interview.contentBlocks.push(newBlock);
      this.syncContentBlockOrder();
      this.showBlockOptions = false;
      this.editBlock(this.interview.contentBlocks.length - 1);
    },

    editBlock(index: number) {
      this.editingIndex = index;
      this.editingBlock = JSON.parse(JSON.stringify(this.interview.contentBlocks[index]));
      if (this.editingBlock?.type === "video") {
        this.editingBlock = normalizeVideoBlock(this.editingBlock);
      }
    },

    updateBlock() {
      if (this.editingIndex !== null && this.editingBlock) {
        if (this.editingBlock?.type === "video") {
          this.editingBlock = normalizeVideoBlock(this.editingBlock);
          if (!this.validateVideoBlock(this.editingBlock)) {
            return;
          }
        }
        this.interview.contentBlocks[this.editingIndex] = this.editingBlock;
        this.syncContentBlockOrder();
        this.cancelEdit();
      }
    },

    cancelEdit() {
      this.editingIndex = null;
      this.editingBlock = null;
    },

    startBlockDrag(index: number) {
      if (this.editingIndex !== null || this.uploading) {
        return;
      }
      const block = this.interview.contentBlocks[index];
      if (!block?.id) {
        return;
      }
      this.draggedBlockId = block.id;
      this.dragOverBlockId = block.id;
    },

    setBlockDropTarget(index: number) {
      if (!this.draggedBlockId) {
        return;
      }
      const block = this.interview.contentBlocks[index];
      if (!block?.id) {
        return;
      }
      this.dragOverBlockId = block.id;
    },

    dropBlock(targetIndex: number) {
      if (!this.draggedBlockId || this.editingIndex !== null) {
        this.resetBlockDrag();
        return;
      }

      const fromIndex = this.interview.contentBlocks.findIndex(
        (block) => block?.id === this.draggedBlockId,
      );

      if (fromIndex < 0 || fromIndex === targetIndex) {
        this.resetBlockDrag();
        return;
      }

      const reorderedBlocks = [...this.interview.contentBlocks];
      const [movedBlock] = reorderedBlocks.splice(fromIndex, 1);

      if (!movedBlock) {
        this.resetBlockDrag();
        return;
      }

      reorderedBlocks.splice(targetIndex, 0, movedBlock);
      this.syncContentBlockOrder(reorderedBlocks);
      this.resetBlockDrag();
    },

    resetBlockDrag() {
      this.draggedBlockId = null;
      this.dragOverBlockId = null;
    },

    deleteBlock(index: number) {
      const removeBlock = () => {
        this.interview.contentBlocks.splice(index, 1);
        this.syncContentBlockOrder();
      };
      const uiStore = globalThis.Alpine?.store?.("ui");
      if (uiStore?.showConfirmation) {
        uiStore.showConfirmation("Ты точно хочешь удалить этот блок?", removeBlock);
      } else {
        removeBlock();
      }
    },

    async saveInterview() {
      // Auto-commit any open block — prevents losing unsaved flipper/image/text edits
      if (this.editingIndex !== null) {
        this.updateBlock();
        if (this.editingIndex !== null) return;
      }

      // Block save while a file upload is still in progress
      if (this.uploading) {
        globalThis.Alpine.store("ui").showToast(
          "Подожди — загрузка файла ещё не завершилась.",
          "error",
        );
        return;
      }

      // Guard against double-submit
      if (this.isSaving) return;
      this.isSaving = true;

      this.interview.tags = normalizeTags(this.interview.tags);
      this.interview.contentBlocks = normalizeEditableInterviewBlocks(
        this.interview.contentBlocks,
      );

      const hasInvalidVideoBlock = this.interview.contentBlocks.some(
        (block: any) => !this.validateVideoBlock(block),
      );
      if (hasInvalidVideoBlock) {
        this.isSaving = false;
        return;
      }

      if (!this.interview.title) {
        globalThis.Alpine.store("ui").showToast("Добавь заголовок.", "error");
        this.isSaving = false;
        return;
      }
      if (!this.interview.interviewee) {
        globalThis.Alpine.store("ui").showToast("Добавь имя интервьюируемого.", "error");
        this.isSaving = false;
        return;
      }
      if (!this.interview.imageUrl) {
        globalThis.Alpine.store("ui").showToast("Загрузи обложку.", "error");
        this.isSaving = false;
        return;
      }
      try {
        const resolvedAuthorId = await this.resolveAuthorId();
        const payload = {
          title: this.interview.title,
          interviewee: this.interview.interviewee,
          lead: this.interview.lead,
          leadHtml: normalizeStoredRichTextHtml(this.interview.leadHtml),
          cardLead: this.interview.cardLead,
          cardTitle: this.interview.cardTitle,
          mainQuote: this.interview.mainQuote,
          isHotContent: Boolean(this.interview.isHotContent),
          isNotebookContent: Boolean(this.interview.isNotebookContent),
          isMaagChoice: Boolean(this.interview.isMaagChoice),
          paid: Boolean(this.interview.paid),
          published: Boolean(this.interview.published),
          imageUrl: this.interview.imageUrl,
          imageCaption: this.interview.imageCaption,
          heroOrientation:
            this.interview.heroOrientation === "image-right"
              ? ("image-right" as const)
              : ("image-left" as const),
          authorId: resolvedAuthorId,
          content: this.interview.contentBlocks,
          tags: this.interview.tags,
          relatedContent: sanitizeRelatedContent(
            this.interview.relatedContent,
            "interview",
            this.interviewId,
          ),
          contentCollectionId: normalizeContentCollectionId(
            this.interview.contentCollectionId,
          ),
        };

        if (this.isEditMode && this.interviewId) {
          await interviewsApi.update(this.interviewId, payload);
          clearDashboardPreview(PREVIEW_KEY);
          unsavedGuard?.markSaved();
          globalThis.Alpine.store("ui").showToast("Интервью успешно обновлено!");
          setTimeout(() => { globalThis.location.href = "/dashboard/interviews"; }, 1500);
        } else {
          await interviewsApi.create(payload);
          clearDashboardPreview(PREVIEW_KEY);
          unsavedGuard?.markSaved();
          globalThis.Alpine.store("ui").showToast("Интервью успешно создано!");
          setTimeout(() => { globalThis.location.href = `/dashboard/interviews`; }, 1500);
        }
      } catch (error) {
        console.error("Ошибка сохранения интервью:", error);
        const message = error instanceof Error ? error.message : "Во время сохранения интервью возникла ошибка.";
        globalThis.Alpine.store("ui").showToast(message, "error");
        this.isSaving = false;
      }
    },

    deleteInterview(redirectUrl?: string) {
      if (!this.interviewId) {
        return;
      }

      const performDelete = async () => {
        try {
          await interviewsApi.delete(this.interviewId as string);
          unsavedGuard?.markSaved();
          globalThis.Alpine.store("ui").showToast("Интервью удалено");
          setTimeout(() => {
            globalThis.location.href = redirectUrl || "/dashboard/interviews";
          }, 1500);
        } catch (error) {
          console.error(error);
          globalThis.Alpine.store("ui").showToast(
            "Не получилось удалить интервью.",
            "error",
          );
        }
      };

      const uiStore = globalThis.Alpine?.store?.("ui");
      if (uiStore?.showConfirmation) {
        uiStore.showConfirmation(
          `Удалить интервью «${this.interview.title || "без названия"}»? Это действие необратимо.`,
          performDelete,
        );
      } else if (globalThis.confirm("Удалить интервью? Это действие необратимо.")) {
        performDelete();
      }
    },

    ...restInitialState,
  };
}
