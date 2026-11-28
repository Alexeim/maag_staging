// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const interviewListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/interviews/${id}`,
    deletedMessage: "Интервью удалено",
    failedMessage: "Не удалось удалить интервью. Попробуй ещё раз.",
  });

export default interviewListLogic;
