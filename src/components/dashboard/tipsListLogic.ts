// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const tipsListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/articles/${id}`,
    deletedMessage: "Tips-статья удалена",
    failedMessage: "Не удалось удалить статью. Попробуй ещё раз.",
  });

export default tipsListLogic;
