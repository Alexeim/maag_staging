// Delete for its dashboard list; the shared logic is in listDeleteLogic.ts.
import { createListDeleteLogic } from "@/components/dashboard/listDeleteLogic";

const photoOfTheDayListLogic = (initialState: { apiBaseUrl: string }) =>
  createListDeleteLogic(initialState.apiBaseUrl, {
    deletePath: (id) => `/api/photos-of-the-day/${id}`,
    deletedMessage: "Фото дня удалено",
    failedMessage: "Не удалось удалить. Попробуй ещё раз.",
  });

export default photoOfTheDayListLogic;
