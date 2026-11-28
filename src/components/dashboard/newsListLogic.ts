// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const newsListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/news/${id}`,
    deletedMessage: "Новость удалена",
    failedMessage: "Не удалось удалить новость. Попробуй ещё раз.",
  });

export default newsListLogic;
