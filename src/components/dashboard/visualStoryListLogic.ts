// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const visualStoryListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/visual-stories/${id}`,
    deletedMessage: "Визуальная история удалена",
    failedMessage: "Не удалось удалить. Попробуй ещё раз.",
  });

export default visualStoryListLogic;
