import type { Request, Response } from 'express';
import { beforeEach, expect, test, vi } from 'vitest';

type Data = Record<string, unknown>;
type Store = Record<string, Record<string, Data>>;
const fake = vi.hoisted(() => {
  const state = { store: {} as Store };
  const doc = (name: string, id: string) => ({
    id, exists: state.store[name]?.[id] !== undefined,
    data: () => state.store[name]?.[id],
  });
  const db = {
    collection: (name: string) => {
      let limit = Infinity;
      const query = {
        doc: (id: string) => ({ get: async () => doc(name, id) }),
        select: (..._fields: string[]) => query,
        orderBy: (_field: string, _direction: string) => query,
        limit: (value: number) => { limit = value; return query; },
        get: async () => ({
          docs: Object.keys(state.store[name] ?? {}).slice(0, limit).map((id) => doc(name, id)),
        }),
      };
      return query;
    },
  };
  return { state, db };
});
vi.mock('../src/services/firebase', () => ({ getDb: () => fake.db }));
import { getPublicCulture, getPublicParis } from '../src/controllers/publicLandingController';

const callPage = async (
  handler: (req: Request, res: Response) => Promise<void>,
): Promise<Data> => {
  let result: Data = {};
  const response = {
    setHeader: vi.fn(),
    status: (code: number) => { expect(code).toBe(200); return response; },
    json: (payload: Data) => { result = payload; },
  };
  await handler({} as Request, response as unknown as Response);
  return result;
};
const callCulture = () => callPage(getPublicCulture);
const callParis = () => callPage(getPublicParis);

const sidebarIds = (payload: Data) =>
  (payload.editorialSidebarItems as Array<{ id: string }>).map((item) => item.id);

const material = (extra: Data): Data => ({
  title: 'Материал', category: 'culture', published: true, publishedAt: 100, ...extra,
});

const sidebarRail = {
  mode: 'manual',
  items: [
    { type: 'interview', id: 'plainInterview' },
    { type: 'interview', id: 'featuredInterview' },
    { type: 'article', id: 'plainArticle' },
    { type: 'article', id: 'hotArticle' },
  ],
};

beforeEach(() => {
  fake.state.store = {
    interviews: {
      // Newest first in the store, so auto-latest picks this one.
      featuredInterview: material({ publishedAt: 300 }),
      plainInterview: material({ publishedAt: 200 }),
    },
    articles: {
      plainArticle: material({}),
      hotArticle: material({ isHotContent: true }),
    },
    editorialPlacements: {
      culturePage: {
        hero: null,
        secondaryStories: null,
        featuredInterview: { mode: 'manual', id: 'featuredInterview' },
        sidebarRail,
      },
      parisPage: {
        hero: null,
        twoImageArticle: null,
        secondaryStories: null,
        interviewFeature: { mode: 'manual', id: 'featuredInterview' },
        sidebarRail,
      },
    },
  };
});

test('a manual "Самое читаемое" keeps any interview but the one in the interview block', async () => {
  const payload = await callCulture();

  expect((payload.featuredInterview as Data).id).toBe('featuredInterview');
  // Interviews need no flag; other types still do.
  expect(sidebarIds(payload)).toEqual(['plainInterview', 'hotArticle']);
});

test('the interview block on auto-latest is excluded from the rail too', async () => {
  fake.state.store.editorialPlacements.culturePage.featuredInterview = { mode: 'auto-latest' };

  const payload = await callCulture();

  expect((payload.featuredInterview as Data).id).toBe('featuredInterview');
  expect(sidebarIds(payload)).toEqual(['plainInterview', 'hotArticle']);
});

test('a manual "Записная книжка" keeps any interview but the one in the interview block', async () => {
  fake.state.store.articles.hotArticle = material({ category: 'paris', isNotebookContent: true });
  fake.state.store.articles.plainArticle = material({ category: 'paris' });

  const payload = await callParis();

  expect((payload.interviewFeature as Data).id).toBe('featuredInterview');
  expect(sidebarIds(payload)).toEqual(['plainInterview', 'hotArticle']);
});

test('the paris interview block on auto-latest is excluded from the rail too', async () => {
  fake.state.store.articles.hotArticle = material({ category: 'paris', isNotebookContent: true });
  fake.state.store.editorialPlacements.parisPage.interviewFeature = { mode: 'auto-latest' };

  const payload = await callParis();

  expect((payload.interviewFeature as Data).id).toBe('featuredInterview');
  expect(sidebarIds(payload)).toEqual(['plainInterview', 'hotArticle']);
});
