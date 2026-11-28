// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const leSaviezVousListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/articles/${id}`,
    deletedMessage: "Материал Le saviez-vous удалён",
    failedMessage: "Не удалось удалить материал. Попробуй ещё раз.",
  });

export default leSaviezVousListLogic;
