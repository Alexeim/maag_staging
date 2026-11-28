// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const authorListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/authors/${id}`,
    deletedMessage: "Автор удалён",
    failedMessage: "Не удалось удалить автора. Попробуй ещё раз.",
  });

export default authorListLogic;
