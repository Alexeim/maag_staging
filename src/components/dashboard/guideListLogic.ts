// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const guideListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/guides/${id}`,
    deletedMessage: "Путеводитель удалён",
    failedMessage: "Не удалось удалить путеводитель. Попробуй ещё раз.",
  });

export default guideListLogic;
