import { expect, test } from 'vitest';
import { composeInterviewCardTitle } from '../src/utils/interviewCardTitle';

test('an editor-filled card title wins as-is', () => {
  expect(composeInterviewCardTitle({
    cardTitle: ' Сюзанн Паже о Гюставе Файе ',
    interviewee: 'Сюзанн Паже',
    mainQuote: 'Больше всего ему нравился процесс приобретения',
  })).toBe('Сюзанн Паже о Гюставе Файе');
});

test('the quote comes first: Name: "quote"', () => {
  expect(composeInterviewCardTitle({
    title: 'Вернер Адриаенссенс: «Ар-нуво - первый собственный стиль Бельгии»',
    interviewee: ' Вернер Адриаенссенс',
    mainQuote: 'Ар-нуво - первый собственный стиль Бельгии\n',
  })).toBe('Вернер Адриаенссенс: "Ар-нуво - первый собственный стиль Бельгии"');
});

test('without a quote the title is used, prefixed only when it lacks the surname', () => {
  expect(composeInterviewCardTitle({
    title: 'Стрит-арт умер в 2000 году',
    interviewee: 'Блек ле Ра',
  })).toBe('Блек ле Ра: Стрит-арт умер в 2000 году');
  expect(composeInterviewCardTitle({
    title: 'Куратор Ален Куефф: Уорхол никогда не переставал рисовать',
    interviewee: 'Куратор Ален Куефф',
    mainQuote: '  ',
  })).toBe('Куратор Ален Куефф: Уорхол никогда не переставал рисовать');
});

test('without an interviewee the title stays as it is', () => {
  expect(composeInterviewCardTitle({ title: 'Заголовок', mainQuote: 'Цитата' })).toBe('Заголовок');
});
