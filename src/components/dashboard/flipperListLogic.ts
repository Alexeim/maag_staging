// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const flipperListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/flippers/${id}`,
    deletedMessage: "Листалка удалена",
    failedMessage: "Не удалось удалить листалку. Попробуй ещё раз.",
  });

export default flipperListLogic;
