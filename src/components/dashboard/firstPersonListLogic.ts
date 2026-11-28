// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const firstPersonListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/first-person/${id}`,
    deletedMessage: "Материал удалён",
    failedMessage: "Не удалось удалить материал. Попробуй ещё раз.",
  });

export default firstPersonListLogic;
