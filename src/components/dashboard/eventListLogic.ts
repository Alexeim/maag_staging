// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const eventListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/events/${id}`,
    deletedMessage: "Событие удалено",
    failedMessage: "Не удалось удалить событие. Попробуй ещё раз.",
    confirmMessage: (title) => `Удалить событие «${title}»? Это действие необратимо.`,
  });

export default eventListLogic;
