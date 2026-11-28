// Culture / Paris article lists (ArticleCategoryList.astro): the shared
// delete from listDeleteLogic.ts plus the «Самое читаемое» filter.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

type ArticleFilter = "all" | "hot" | "regular";
type SectionArticleMeta = { id: string; isHotContent?: boolean };

const matchesArticleFilter = (
  filter: ArticleFilter,
  isHotContent: boolean,
) => {
  if (filter === "hot") {
    return isHotContent;
  }
  if (filter === "regular") {
    return !isHotContent;
  }
  return true;
};

const articleListLogic = (initialState: {
  apiBaseUrl: string;
  articles?: SectionArticleMeta[];
}) => ({
  ...createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/articles/${id}`,
    deletedMessage: "Статья удалена",
    failedMessage: "Не удалось удалить статью. Попробуй ещё раз.",
  }),
  hotFilter: "all" as ArticleFilter,
  articles: initialState.articles ?? [],

  matchesFilter(filter: ArticleFilter, isHotContent: boolean) {
    return matchesArticleFilter(filter, Boolean(isHotContent));
  },

  getVisibleCount() {
    return this.articles.filter((article) =>
      this.matchesFilter(this.hotFilter, Boolean(article.isHotContent)),
    ).length;
  },
});

export default articleListLogic;
