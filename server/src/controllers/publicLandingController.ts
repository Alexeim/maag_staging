import { Request, Response } from 'express';
import { getDb } from '../services/firebase';
import { FR_COLLECTION } from '../services/articlesFr';
import { getCalendarToday } from '../utils/calendarDate';
import { normalizeFirstPersonVariant } from '../utils/firstPersonVariant';
import { composeInterviewCardTitle } from '../utils/interviewCardTitle';

type PageLocale = 'ru' | 'fr';
interface PageContent {
  locale: PageLocale;
  frenchArticles?: Promise<Map<string, FirebaseFirestore.DocumentData>>;
}

type LandingContentType =
  | 'article'
  | 'guide'
  | 'interview'
  | 'flipper'
  | 'visual-story'
  | 'news'
  | 'event'
  | 'photo-of-the-day'
  | 'first-person';

interface LandingTarget {
  type: LandingContentType;
  id: string;
}

const db = getDb();
const landingPlacementsRef = db.collection('editorialPlacements').doc('landing');
const culturePagePlacementsRef = db.collection('editorialPlacements').doc('culturePage');
const parisPagePlacementsRef = db.collection('editorialPlacements').doc('parisPage');
const calendarPagePlacementsRef = db.collection('editorialPlacements').doc('calendarPage');

const COLLECTION_BY_TYPE: Record<LandingContentType, string> = {
  article: 'articles',
  guide: 'guides',
  interview: 'interviews',
  flipper: 'flippers',
  'visual-story': 'visual-stories',
  news: 'news',
  event: 'events',
  'photo-of-the-day': 'photosOfTheDay',
  'first-person': 'firstPerson',
};

// "от первого лица" is landing-only, gated entirely by isMaagChoice — it
// never appears on the culture/paris category cards or section pages, so it
// is deliberately absent from CATEGORY_CONTENT_TYPES / SECTION_CONTENT_TYPES.
const LANDING_CONTENT_TYPES: LandingContentType[] = [
  'article',
  'guide',
  'interview',
  'flipper',
  'visual-story',
  'first-person',
];

const CATEGORY_CONTENT_TYPES: LandingContentType[] = [
  'article',
  'guide',
  'flipper',
  'visual-story',
];

const EDITORIAL_FLAG_CONTENT_TYPES: LandingContentType[] = [
  'article',
  'guide',
  'flipper',
  'interview',
  'visual-story',
  'first-person',
];

const EDITORIAL_FLAG_CONTENT_TYPE_SET = new Set<LandingContentType>(
  EDITORIAL_FLAG_CONTENT_TYPES,
);

const DEFAULT_LANDING_PLACEMENTS = {
  mainHero: null,
  newsRail: { mode: 'auto-latest', limit: 4 },
  netlenkaRail: { mode: 'auto-latest', limit: 4 },
  cultureHero: null,
  cultureCards: { mode: 'auto-latest', limit: 3 },
  parisHero: null,
  parisCards: { mode: 'auto-latest', limit: 3 },
  eventCard: { mode: 'auto-nearest' },
  cultureInterviewBlock: { mode: 'auto-latest' },
  leSaviezVousFeature: { mode: 'auto-latest' },
  photoOfTheDayFeature: { mode: 'auto-latest' },
};

const toDate = (value: any): Date | null => {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value.toDate === 'function') {
    const parsed = value.toDate();
    return parsed instanceof Date && !Number.isNaN(parsed.getTime()) ? parsed : null;
  }
  const seconds = value.seconds ?? value._seconds;
  const nanoseconds = value.nanoseconds ?? value._nanoseconds ?? 0;
  if (typeof seconds === 'number') {
    return new Date(seconds * 1000 + nanoseconds / 1_000_000);
  }
  return null;
};

const getTime = (value: any): number => toDate(value)?.getTime() ?? 0;

const normalizeCategory = (value?: string): string => {
  if (!value) return '';
  const normalized = value.trim();
  return normalized === 'hotContent' ? '' : normalized.toLowerCase();
};

const isLeSaviezVousItem = (item: any) => item?.articleType === 'le_saviez_vous';
const isPublished = (data: any) => data?.published === true;

const getHref = (type: LandingContentType, id: string, data: any): string => {
  // Tips articles live in the articles collection but have their own page;
  // /article/:id only redirects there.
  if (type === 'article' && data?.articleType === 'tips') return `/tips/${id}`;
  if (type === 'interview') return `/interviews/${id}`;
  if (type === 'flipper') return `/flippers/${id}`;
  if (type === 'guide') return `/guide/${id}`;
  if (type === 'visual-story') return `/visual-story/${id}`;
  if (type === 'news') return `/news/${id}`;
  if (type === 'event') return `/events/${id}`;
  if (type === 'photo-of-the-day') return `/photo-of-the-day/${id}`;
  if (type === 'first-person') return `/first-person/${id}`;
  return `/article/${id}`;
};

const getImageUrl = (type: LandingContentType, data: any): string | null => {
  if (type === 'flipper') return data.carouselContent?.[0]?.imageUrl ?? data.imageUrl ?? null;
  if (type === 'visual-story') return data.imageUrl ?? data.slides?.[0]?.imageUrl ?? null;
  // "от первого лица": the main image. attachAuthorNames() replaces it with
  // the author's cutout portrait for the "first-person" variant; "opinion"
  // keeps it.
  return data.imageUrl ?? null;
};

// Second main image — only set for article/tips/guide/flipper/visual-story creators,
// currently rendered exclusively in the Paris "2 фото" block.
const getSecondImageUrl = (data: any): string | null => data.secondImageUrl ?? null;

// Fallback headline quote for an interview without `mainQuote`: the first quote
// block, else the first Q&A answer. Pages used to receive the whole `content`
// (tens of KB per interview) only to run this search themselves.
const extractInterviewContentQuote = (content: unknown): string | null => {
  if (!Array.isArray(content)) return null;
  const quoteBlock = content.find((block: any) => block?.type === 'quote' && block.text);
  if (quoteBlock) return quoteBlock.text;
  const qaBlock = content.find((block: any) => block?.type === 'qa' && block.answer);
  return qaBlock ? qaBlock.answer : null;
};

const toLandingItem = (
  doc: FirebaseFirestore.DocumentSnapshot,
  type: LandingContentType,
) => {
  const data = doc.data();
  if (!doc.exists || !data) return null;
  if (!isPublished(data)) return null;

  return {
    id: doc.id,
    type,
    contentType: type,
    href: getHref(type, doc.id, data),
    // Interview cards read "Name: "quote"" (interviewCardTitle.ts); the
    // interview blocks render interviewee + quote from their own fields.
    title: type === 'interview' ? composeInterviewCardTitle(data) : data.title ?? '',
    lead: data.lead ?? '',
    // Rich-text subtitle, rendered only in the Paris page main article.
    subtitle: data.subtitle ?? '',
    subtitleHtml: data.subtitleHtml ?? '',
    cardLead: data.cardLead ?? '',
    cardTitle: data.cardTitle ?? '',
    imageUrl: getImageUrl(type, data),
    secondImageUrl: getSecondImageUrl(data),
    // "от первого лица" only: picks the card (portrait vs main image).
    variant: type === 'first-person' ? normalizeFirstPersonVariant(data.variant) : null,
    category: data.category ?? '',
    tags: Array.isArray(data.tags) ? data.tags : [],
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    published: Boolean(data.published),
    publishedAt: data.publishedAt ?? null,
    authorId: typeof data.authorId === 'string' ? data.authorId : null,
    // Resolved to "First Last" by attachAuthorNames() once the payload is assembled.
    authorName: '',
    isHotContent:
      type !== 'news' &&
      (Boolean(data.isHotContent) || data.category === 'hotContent'),
    isNotebookContent:
      EDITORIAL_FLAG_CONTENT_TYPE_SET.has(type) && Boolean(data.isNotebookContent),
    isMaagChoice:
      EDITORIAL_FLAG_CONTENT_TYPE_SET.has(type) && Boolean(data.isMaagChoice),
    isMainInCategory: Boolean(data.isMainInCategory),
    isNews: type === 'news',
    articleType: data.articleType ?? null,
    paid: Boolean(data.paid),
    mainQuote: data.mainQuote ?? null,
    interviewee: data.interviewee ?? null,
    contentQuote:
      type === 'interview' ? extractInterviewContentQuote(data.content) : undefined,
    startDate: data.startDate ?? null,
    endDate: data.endDate ?? null,
    dateType: data.dateType ?? null,
    caption: data.caption ?? '',
  };
};

// Walks an assembled payload, finds every card object carrying an `authorId`,
// and fills its `authorName` with "First Last" in a single batch of author
// reads (one round trip per unique author). Mutates the payload in place.
const attachAuthorNames = async (payload: unknown): Promise<void> => {
  const cards: Array<{
    authorId?: unknown;
    authorName?: unknown;
    contentType?: unknown;
    imageUrl?: unknown;
    variant?: unknown;
  }> = [];
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node.authorId === 'string') cards.push(node);
    Object.values(node).forEach(visit);
  };
  visit(payload);

  const authorIds = Array.from(
    new Set(cards.map((card) => card.authorId).filter((id): id is string => Boolean(id))),
  );
  if (authorIds.length === 0) return;

  const authorDocs = await Promise.all(
    authorIds.map((authorId) => db.collection('authors').doc(authorId).get()),
  );
  const nameById = new Map<string, string>();
  const noBgAvatarById = new Map<string, string>();
  authorDocs.forEach((doc) => {
    if (!doc.exists) return;
    const data = doc.data() as
      | { firstName?: string; lastName?: string; noBgAvatar?: string }
      | undefined;
    const name = [data?.firstName, data?.lastName].filter(Boolean).join(' ').trim();
    if (name) nameById.set(doc.id, name);
    if (data?.noBgAvatar) noBgAvatarById.set(doc.id, data.noBgAvatar);
  });

  cards.forEach((card) => {
    card.authorName = card.authorId ? (nameById.get(card.authorId as string) ?? '') : '';
    // "от первого лица": the card shows the linked author's cutout portrait
    // instead of the main image. «Мнение» keeps its main image.
    if (card.contentType === 'first-person' && card.variant !== 'opinion') {
      card.imageUrl = card.authorId
        ? (noBgAvatarById.get(card.authorId as string) ?? null)
        : null;
    }
  });
};

// Both the source and its French version must be published. No Russian
// article fallback, including when a translation has been unpublished.
const readPageItem = async (
  context: PageContent,
  doc: FirebaseFirestore.DocumentSnapshot,
  type: LandingContentType,
) => {
  const original = toLandingItem(doc, type);
  if (!original || context.locale === 'ru' || type !== 'article') return original;
  // One projected query per request, shared by all manual and automatic slots.
  context.frenchArticles ??= db.collection(FR_COLLECTION)
    .select('sourceId', 'title', 'lead', 'subtitle', 'subtitleHtml', 'cardLead', 'cardTitle', 'published', 'publishedAt')
    .get()
    .then((snapshot) => {
      const bySource = new Map<string, FirebaseFirestore.DocumentData>();
      for (const translation of snapshot.docs) {
        const data = translation.data();
        if (typeof data.sourceId === 'string') bySource.set(data.sourceId, data);
      }
      return bySource;
    });
  const french = (await context.frenchArticles).get(doc.id);
  if (!french || french.published !== true) return null;
  return {
    ...original,
    title: french.title ?? '',
    lead: french.lead ?? '',
    subtitle: french.subtitle ?? '',
    subtitleHtml: french.subtitleHtml ?? '',
    cardLead: french.cardLead ?? '',
    cardTitle: french.cardTitle ?? '',
    published: true,
    publishedAt: french.publishedAt ?? null,
    href: `/fr${getHref(type, doc.id, doc.data())}`,
  };
};

const fetchByTarget = async (context: PageContent, target: LandingTarget | null) => {
  if (!target?.id || !COLLECTION_BY_TYPE[target.type]) return null;
  const doc = await db.collection(COLLECTION_BY_TYPE[target.type]).doc(target.id).get();
  return readPageItem(context, doc, target.type);
};

const fetchByTargets = async (context: PageContent, targets: LandingTarget[]) => {
  const items = await Promise.all(targets.map((target) => fetchByTarget(context, target)));
  return items.filter(Boolean);
};

const fetchLatest = async (context: PageContent, type: LandingContentType, limit: number) => {
  const snapshot = await db
    .collection(COLLECTION_BY_TYPE[type])
    .orderBy('publishedAt', 'desc')
    .limit(Math.max(limit * 3, 10))
    .get();

  const items = await Promise.all(snapshot.docs.map((doc) => readPageItem(context, doc, type)));
  return items
    // A draft can still carry a publishedAt (published once, then unpublished),
    // so ordering by it is not enough — keep only what is actually published.
    .filter((item) => Boolean(item) && isPublished(item))
    .slice(0, limit);
};

const fetchLatestFromTypes = async (
  context: PageContent,
  types: LandingContentType[],
  perTypeLimit: number,
) => {
  const groups = await Promise.all(types.map((type) => fetchLatest(context, type, perTypeLimit)));
  return groups
    .flat()
    .sort((left, right) => getTime(right?.publishedAt) - getTime(left?.publishedAt));
};

const selectNewsRail = async (context: PageContent, selection: any) => {
  if (!selection) return [];
  if (selection.mode === 'manual') {
    return fetchByTargets(
    context,
      (Array.isArray(selection.ids) ? selection.ids : []).map((id: string) => ({
        type: 'news',
        id,
      })),
    );
  }
  return fetchLatest(context, 'news', selection.limit ?? 4);
};

const selectCategoryItems = async (
  context: PageContent,
  category: 'culture' | 'paris',
  selection: any,
  excludedIds: Set<string>,
) => {
  if (!selection) return [];
  if (selection.mode === 'manual') {
    return (await fetchByTargets(context, Array.isArray(selection.items) ? selection.items : []))
      .filter((item: any) => !item.isMaagChoice);
  }

  const limit = selection.limit ?? 3;
  const candidates = await fetchLatestFromTypes(context, CATEGORY_CONTENT_TYPES, 24);
  return candidates
    .filter((item: any) => normalizeCategory(item?.category) === category)
    .filter((item: any) => !item.isMaagChoice && !isLeSaviezVousItem(item) && !excludedIds.has(item.id))
    .slice(0, limit);
};

const selectNetlenkaItems = async (context: PageContent, selection: any, excludedKeys: Set<string>) => {
  if (!selection) return [];
  if (selection.mode === 'manual') {
    return (await fetchByTargets(context, Array.isArray(selection.items) ? selection.items : []))
      .filter((item: any) => item.isMaagChoice)
      .filter((item: any) => !excludedKeys.has(`${item.type}:${item.id}`));
  }

  const limit = selection.limit ?? 4;
  const candidates = await fetchLatestFromTypes(context, LANDING_CONTENT_TYPES, 24);
  return candidates
    .filter((item: any) => item.isMaagChoice)
    .filter((item: any) => !excludedKeys.has(`${item.type}:${item.id}`))
    // "от первого лица" cards lead the rail — everything else keeps its
    // existing recency order behind them (stable sort).
    .sort((left: any, right: any) =>
      Number(right.type === 'first-person') - Number(left.type === 'first-person'),
    )
    .slice(0, limit);
};

const resetToUtcMidnight = (date: Date) => {
  const normalized = new Date(date);
  normalized.setUTCHours(0, 0, 0, 0);
  return normalized;
};

const normalizeEvents = (events: any[]) =>
  events
    .map((event) => {
      const startDate = toDate(event?.startDate);
      const endDate = toDate(event?.endDate);
      if (!startDate) return null;
      return {
        ...event,
        startDate,
        endDate,
        startDay: resetToUtcMidnight(startDate),
        endDay: resetToUtcMidnight(endDate ?? startDate),
      };
    })
    .filter(Boolean);

const isSingleDayEvent = (event: any) =>
  event.startDay.getTime() === event.endDay.getTime();

const sortByPublishedAtDesc = (left: any, right: any) =>
  getTime(right?.publishedAt) - getTime(left?.publishedAt);

const selectAutoLandingEvent = async (context: PageContent) => {
  const events = await fetchLatest(context, 'event', 100);
  const today = getCalendarToday();
  const normalizedEvents = normalizeEvents(events);

  const singleDayEventsForToday = normalizedEvents
    .filter(
      (event: any) =>
        isSingleDayEvent(event) && event.startDay.getTime() === today.getTime(),
    )
    .sort(sortByPublishedAtDesc);

  if (singleDayEventsForToday[0]) return singleDayEventsForToday[0];

  const activeRangeEvents = normalizedEvents
    .filter(
      (event: any) =>
        !isSingleDayEvent(event) &&
        event.startDay.getTime() <= today.getTime() &&
        event.endDay.getTime() >= today.getTime(),
    )
    .sort(sortByPublishedAtDesc);

  if (activeRangeEvents[0]) return activeRangeEvents[0];

  return (
    normalizedEvents
      .filter((event: any) => event.endDay.getTime() >= today.getTime())
      .sort((left: any, right: any) => left.startDay.getTime() - right.startDay.getTime())[0] ??
    null
  );
};

const selectEventCard = async (context: PageContent, selection: any) => {
  if (!selection) return null;
  if (selection.mode === 'manual') {
    return fetchByTarget(context, { type: 'event', id: selection.id });
  }
  return selectAutoLandingEvent(context);
};

// On the landing, the only disqualifying editorial flag is "Выбор Maag".
// "Самое читаемое" / "Записная книжка" scope to the culture / paris pages
// respectively and must not suppress a material anywhere on the landing.
const isLandingPrimaryExcluded = (item: any) => Boolean(item?.isMaagChoice);

const fetchLandingPrimaryTarget = async (context: PageContent, target: LandingTarget | null) => {
  const item = await fetchByTarget(context, target);
  return item && !isLandingPrimaryExcluded(item) ? item : null;
};

const selectLatestInterview = async (context: PageContent, selection: any) => {
  if (!selection) return null;
  if (selection.mode === 'manual') {
    return fetchLandingPrimaryTarget(context, { type: 'interview', id: selection.id });
  }
  const candidates = await fetchLatest(context, 'interview', 24);
  return candidates.find((item: any) => !isLandingPrimaryExcluded(item)) ?? null;
};

const selectLeSaviezVous = async (context: PageContent, selection: any) => {
  if (!selection) return null;
  if (selection.mode === 'manual') {
    const article = await fetchByTarget(context, { type: 'article', id: selection.id });
    return article && !isLandingPrimaryExcluded(article)
      ? { ...article, articleType: 'le_saviez_vous' }
      : null;
  }

  const candidates = await fetchLatest(context, 'article', 50);
  return (
    candidates.find(
      (item: any) =>
        item.articleType === 'le_saviez_vous' && !isLandingPrimaryExcluded(item),
    ) ??
    candidates.find(
      (item: any) =>
        item.category === 'le_saviez_vous' && !isLandingPrimaryExcluded(item),
    ) ??
    null
  );
};

const selectPhotoOfTheDay = async (context: PageContent, selection: any) => {
  if (!selection) return null;
  if (selection.mode === 'manual') {
    return fetchByTarget(context, { type: 'photo-of-the-day', id: selection.id });
  }
  const [latest] = await fetchLatest(context, 'photo-of-the-day', 1);
  return latest ?? null;
};

const getLandingPlacements = async () => {
  const doc = await landingPlacementsRef.get();
  return {
    ...DEFAULT_LANDING_PLACEMENTS,
    ...(doc.exists ? doc.data() : {}),
  };
};

const DEFAULT_CULTURE_PAGE_PLACEMENTS = {
  schemaVersion: 1,
  hero: null,
  secondaryStories: { mode: 'auto-latest', limit: 4 },
  featuredInterview: { mode: 'auto-latest' },
  sidebarRail: { mode: 'auto-hot', limit: 4 },
};

const DEFAULT_PARIS_PAGE_PLACEMENTS = {
  schemaVersion: 2,
  hero: null,
  twoImageArticle: null,
  interviewFeature: { mode: 'auto-latest' },
  secondaryStories: { mode: 'auto-latest', limit: 2 },
  photoOfTheDayFeature: { mode: 'auto-latest' },
  sidebarRail: { mode: 'auto-hot', limit: 4 },
};

const DEFAULT_CALENDAR_PAGE_PLACEMENTS = {
  schemaVersion: 1,
  mainCards: null,
  secondaryCards: null,
  updatedAt: null,
  updatedBy: null,
};

const SECTION_FETCH_LIMIT_PER_TYPE = 80;
const SECTION_CONTENT_TYPES: LandingContentType[] = [
  'article',
  'guide',
  'flipper',
  'visual-story',
  'news',
];

// EDITORIAL_FLAG_CONTENT_TYPES is merged in for the interviews; "от первого
// лица" is landing-only, so it is dropped — it carries a `category` and would
// otherwise fill every auto slot of the paris page.
const PARIS_PAGE_CONTENT_TYPES = Array.from(
  new Set([...SECTION_CONTENT_TYPES, ...EDITORIAL_FLAG_CONTENT_TYPES]),
).filter((type) => type !== 'first-person');

const normalizeSectionItem = (item: any, category: 'culture' | 'paris') => {
  if (!item) return null;
  if (category === 'culture' && item.contentType === 'interview') {
    return { ...item, category: 'culture' };
  }
  return item;
};

const normalizeSectionCandidates = (
  items: any[],
  category: 'culture' | 'paris',
) =>
  items
    .map((item) => normalizeSectionItem(item, category))
    .filter(Boolean)
    .filter((item: any) => !isLeSaviezVousItem(item))
    .filter((item: any) => normalizeCategory(item.category) === category)
    .sort(
      (left: any, right: any) =>
        getTime(right?.publishedAt) - getTime(left?.publishedAt),
    );

const isMainInCategoryItem = (item: any) =>
  item?.isMainInCategory === true ||
  item?.isMainInCategory === 'true' ||
  item?.isMainInCategory === 1 ||
  item?.isMainInCategory === '1';

const fetchSectionCandidates = async (context: PageContent, category: 'culture' | 'paris') => {
  const types =
    category === 'culture'
      ? [...SECTION_CONTENT_TYPES, 'interview' as LandingContentType]
      : SECTION_CONTENT_TYPES;

  const groups = await Promise.all(
    types.map((type) => fetchLatest(context, type, SECTION_FETCH_LIMIT_PER_TYPE)),
  );

  return normalizeSectionCandidates(groups.flat(), category);
};

const hasAnyFlag = (item: any, flags: string[]) =>
  flags.some((flag) => Boolean(item?.[flag]));

const fetchSectionHero = async (
  context: PageContent,
  selection: any,
  candidates: any[],
  excludedFlags: string[],
) => {
  if (selection?.mode === 'manual') {
    const item = await fetchByTarget(context, { type: selection.type, id: selection.id });
    return item && !hasAnyFlag(item, excludedFlags) ? item : null;
  }

  const topItems = candidates.filter(
    (item) => !hasAnyFlag(item, excludedFlags) && item.contentType !== 'interview',
  );
  return topItems.find(isMainInCategoryItem) ?? topItems[0] ?? null;
};

const selectSectionSecondaryStories = async (
  context: PageContent,
  selection: any,
  candidates: any[],
  primaryItem: any,
  excludedFlags: string[],
) => {
  const topItems = candidates.filter(
    (item) => !hasAnyFlag(item, excludedFlags) && item.contentType !== 'interview',
  );
  const topWithoutPrimary = topItems.filter((item) =>
    primaryItem ? item.id !== primaryItem.id : true,
  );

  if (selection === null) return [];
  if (selection?.mode === 'manual') {
    return (await fetchByTargets(context, Array.isArray(selection.items) ? selection.items : []))
      .filter((item: any) => item && !hasAnyFlag(item, excludedFlags) && item.contentType !== 'interview');
  }

  return topWithoutPrimary.slice(0, selection?.limit ?? 4);
};

const selectSectionSidebarItems = async (
  context: PageContent,
  selection: any,
  candidates: any[],
  excludedIds: Set<string>,
  flag: 'isHotContent' | 'isNotebookContent' = 'isHotContent',
  // Manual picks that may stay in the rail without the flag. Auto mode ignores it.
  acceptsUnflagged: (item: any) => boolean = () => false,
) => {
  if (selection?.mode === 'manual') {
    const items = await fetchByTargets(
      context,
      Array.isArray(selection.items) ? selection.items : [],
    );
    return items.filter((item: any) => item[flag] || acceptsUnflagged(item));
  }

  return candidates
    .filter((item: any) => item[flag] && !excludedIds.has(item.id))
    .slice(0, selection?.limit ?? 4);
};

const selectSectionFeaturedInterview = async (
  context: PageContent,
  selection: any,
  candidates: any[],
  excludedIds: Set<string>,
  excludedFlags: string[],
) => {
  if (selection?.mode === 'manual') {
    const item = await fetchByTarget(context, { type: 'interview', id: selection.id });
    return item && !hasAnyFlag(item, excludedFlags) ? item : null;
  }

  if (selection?.mode === 'auto-latest') {
    return (
      candidates.find(
        (item: any) =>
          item.contentType === 'interview' &&
          !hasAnyFlag(item, excludedFlags) &&
          !excludedIds.has(item.id),
      ) ??
      candidates.find(
        (item: any) =>
          item.contentType === 'interview' && !hasAnyFlag(item, excludedFlags),
      ) ??
      null
    );
  }

  return null;
};

const buildCulturePagePayload = async (context: PageContent) => {
  const [placementsDoc, candidates] = await Promise.all([
    culturePagePlacementsRef.get(),
    fetchSectionCandidates(context, 'culture'),
  ]);
  const culturePagePlacements = {
    ...DEFAULT_CULTURE_PAGE_PLACEMENTS,
    ...(placementsDoc.exists ? placementsDoc.data() : {}),
  };

  const primaryCultureArticle = await fetchSectionHero(
    context,
    culturePagePlacements.hero,
    candidates,
    ['isHotContent'],
  );
  const secondaryStories = await selectSectionSecondaryStories(
    context,
    culturePagePlacements.secondaryStories,
    candidates,
    primaryCultureArticle,
    ['isHotContent'],
  );
  const topIds = new Set(
    [primaryCultureArticle?.id, ...secondaryStories.map((item: any) => item?.id)].filter(Boolean),
  );
  const featuredInterview = await selectSectionFeaturedInterview(
    context,
    culturePagePlacements.featuredInterview,
    candidates,
    topIds,
    ['isHotContent'],
  );
  const excludedIds = new Set([...topIds, featuredInterview?.id].filter(Boolean));
  const editorialSidebarItems = await selectSectionSidebarItems(
    context,
    culturePagePlacements.sidebarRail,
    candidates,
    excludedIds,
    'isHotContent',
    // Owner's call (2026-11-28): any interview can be picked into "Самое
    // читаемое" by hand, flag or not, except the one in the interview block.
    (item: any) => item.contentType === 'interview' && item.id !== featuredInterview?.id,
  );
  const sidebarIds = new Set(editorialSidebarItems.map((item: any) => item.id));
  const cultureFeed = candidates.filter(
    (item: any) =>
      !excludedIds.has(item.id) &&
      !sidebarIds.has(item.id) &&
      !item.isHotContent,
  );

  return {
    culturePagePlacements,
    primaryCultureArticle,
    secondaryStories,
    editorialSidebarItems,
    cultureFeed,
    featuredInterview,
  };
};

const buildParisPagePayload = async (context: PageContent) => {
  const [placementsDoc, allCandidates] = await Promise.all([
    parisPagePlacementsRef.get(),
    fetchLatestFromTypes(context, PARIS_PAGE_CONTENT_TYPES, SECTION_FETCH_LIMIT_PER_TYPE),
  ]);
  const candidates = normalizeSectionCandidates(allCandidates, 'paris');
  const notebookCandidates = allCandidates.filter(
    (item: any) => item.isNotebookContent,
  );
  // Interviews carry no `category`, so they never survive the paris category
  // filter above — pull them straight from the raw fetch, same as landing does.
  const interviewCandidates = allCandidates.filter(
    (item: any) => item.contentType === 'interview',
  );
  const parisPagePlacements = {
    ...DEFAULT_PARIS_PAGE_PLACEMENTS,
    ...(placementsDoc.exists ? placementsDoc.data() : {}),
  };

  const primaryParisArticle = await fetchSectionHero(
    context,
    parisPagePlacements.hero,
    candidates,
    ['isNotebookContent'],
  );

  const twoImageArticle = await fetchSectionHero(
    context,
    parisPagePlacements.twoImageArticle,
    candidates.filter((item: any) => item.id !== primaryParisArticle?.id),
    ['isNotebookContent'],
  );

  const secondaryStories = await selectSectionSecondaryStories(
    context,
    parisPagePlacements.secondaryStories,
    candidates.filter((item: any) => item.id !== twoImageArticle?.id),
    primaryParisArticle,
    ['isNotebookContent'],
  );

  const topIds = new Set(
    [
      primaryParisArticle?.id,
      twoImageArticle?.id,
      ...secondaryStories.map((item: any) => item?.id),
    ].filter(Boolean),
  );

  const interviewFeature = await selectSectionFeaturedInterview(
    context,
    parisPagePlacements.interviewFeature,
    interviewCandidates,
    topIds,
    ['isNotebookContent'],
  );

  const excludedIds = new Set([...topIds, interviewFeature?.id].filter(Boolean));
  const editorialSidebarItems = await selectSectionSidebarItems(
    context,
    parisPagePlacements.sidebarRail,
    notebookCandidates,
    excludedIds,
    'isNotebookContent',
    // Same rule as the culture rail (2026-11-28): any interview can be picked
    // into "Записная книжка" by hand, except the one in the interview block.
    (item: any) => item.contentType === 'interview' && item.id !== interviewFeature?.id,
  );
  const sidebarIds = new Set(editorialSidebarItems.map((item: any) => item.id));
  const parisFeed = candidates.filter(
    (item: any) =>
      !excludedIds.has(item.id) &&
      !sidebarIds.has(item.id) &&
      !item.isNotebookContent,
  );
  const photoOfTheDay = await selectPhotoOfTheDay(context, parisPagePlacements.photoOfTheDayFeature);

  return {
    parisPagePlacements,
    primaryParisArticle,
    twoImageArticle,
    interviewFeature,
    secondaryStories,
    editorialSidebarItems,
    parisFeed,
    photoOfTheDay,
  };
};

const extractDescription = (blocks: any): string => {
  if (!Array.isArray(blocks)) return 'Подробнее скоро.';
  const blockWithText = blocks.find(
    (block) => typeof block?.text === 'string' && block.text.trim().length > 0,
  );
  if (!blockWithText) return 'Подробнее скоро.';
  const text = blockWithText.text.trim();
  return text.length > 180 ? `${text.slice(0, 177).trim()}...` : text;
};

// Paris district codes (e.g. "district-16") live in a separate parisDistrict
// field for dashboard-created content and should never appear as a tag — but
// records written outside the dashboard have been seen with a district code
// as their only "tag", which then got shown as the calendar badge.
const isDistrictTag = (value: unknown): boolean =>
  typeof value === 'string' && /^district-\d+$/i.test(value);

const toPublicCalendarEvent = (doc: FirebaseFirestore.DocumentSnapshot) => {
  const data = doc.data();
  if (!doc.exists || !data) return null;
  if (!isPublished(data)) return null;
  const startDate = toDate(data.startDate);
  if (!startDate) return null;
  const endDate = toDate(data.endDate);
  startDate.setUTCHours(0, 0, 0, 0);
  if (endDate) endDate.setUTCHours(0, 0, 0, 0);

  const realTags = Array.isArray(data.tags)
    ? data.tags.filter((tag: unknown) => typeof tag === 'string' && !isDistrictTag(tag))
    : [];
  const primaryTag = realTags.length > 0 ? realTags[0] : null;

  // A manually typed schedule (e.g. "Пн-Вс 11:00-19:00, ...") lives in
  // additionalInfo under the clock icon — too long for the compact calendar
  // list row, but its presence means "Время уточняется" would be a lie.
  const hasManualTimeInfo = Array.isArray(data.additionalInfo)
    ? data.additionalInfo.some(
        (info: any) => info?.icon === 'clock' && typeof info?.text === 'string' && info.text.trim(),
      )
    : false;

  return {
    id: doc.id,
    title: data.title ?? 'Событие',
    imageUrl: typeof data.imageUrl === 'string' ? data.imageUrl : null,
    startDate: startDate.toISOString(),
    endDate: endDate ? endDate.toISOString() : null,
    dateType: data.dateType === 'duration' ? 'duration' : 'single',
    address: typeof data.address === 'string' ? data.address : '',
    timeMode:
      data.timeMode === 'start' || data.timeMode === 'range' ? data.timeMode : 'none',
    startTime: typeof data.startTime === 'string' ? data.startTime : null,
    endTime: typeof data.endTime === 'string' ? data.endTime : null,
    hasManualTimeInfo,
    category: typeof data.category === 'string' ? data.category : '',
    categoryLabel: primaryTag ?? 'Событие',
    tagLabel: primaryTag ?? 'Событие',
    description: extractDescription(data.content),
    isMainEvent: Boolean(data.isMainEvent),
    url: `/events/${doc.id}`,
  };
};

const fetchCalendarEvents = async () => {
  const snapshot = await db.collection('events').orderBy('startDate', 'desc').get();
  return snapshot.docs
    .map(toPublicCalendarEvent)
    .filter(Boolean)
    .sort(
      (left: any, right: any) =>
        new Date(left.startDate).getTime() - new Date(right.startDate).getTime(),
    );
};

const getComparableCalendarRange = (event: any) => {
  const start = toDate(event?.startDate);
  if (!start) return null;
  const end = toDate(event?.endDate) ?? start;
  return {
    start: resetToUtcMidnight(start),
    end: resetToUtcMidnight(end),
  };
};

const getWeekBounds = (today: Date) => {
  const weekStart = resetToUtcMidnight(today);
  const day = weekStart.getUTCDay();
  weekStart.setUTCDate(weekStart.getUTCDate() - ((day + 6) % 7));
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekStart.getUTCDate() + 6);
  weekEnd.setUTCHours(23, 59, 59, 999);
  return { weekStart, weekEnd };
};

const resolveLastChanceEventIds = (events: any[], limit = 4) => {
  const today = getCalendarToday();
  const cutoff = new Date(today);
  cutoff.setUTCDate(today.getUTCDate() + 7);
  cutoff.setUTCHours(23, 59, 59, 999);

  return events
    .filter((event) => {
      const range = getComparableCalendarRange(event);
      if (!range) return false;
      return range.end.getTime() >= today.getTime() && range.end.getTime() <= cutoff.getTime();
    })
    .sort((left, right) => {
      const leftEnd = getComparableCalendarRange(left)?.end.getTime() ?? 0;
      const rightEnd = getComparableCalendarRange(right)?.end.getTime() ?? 0;
      return leftEnd - rightEnd;
    })
    .slice(0, limit)
    .map((event) => event.id);
};

const resolveAutoSecondaryEventIds = (events: any[], limit = 4) => {
  const today = getCalendarToday();
  const { weekStart, weekEnd } = getWeekBounds(today);
  const currentWeekSingleDay: any[] = [];
  const currentWeekDuration: any[] = [];
  const upcomingSingleDay: any[] = [];
  const upcomingDuration: any[] = [];

  events.forEach((event) => {
    const range = getComparableCalendarRange(event);
    if (!range) return;
    const { start, end } = range;
    const isSingleDay = start.getTime() === end.getTime();

    if (start.getTime() <= weekEnd.getTime() && end.getTime() >= weekStart.getTime()) {
      if (isSingleDay) currentWeekSingleDay.push(event);
      else currentWeekDuration.push(event);
      return;
    }

    if (start.getTime() > weekEnd.getTime()) {
      if (isSingleDay) upcomingSingleDay.push(event);
      else upcomingDuration.push(event);
    }
  });

  const byStartDateAsc = (left: any, right: any) =>
    new Date(left.startDate).getTime() - new Date(right.startDate).getTime();

  return [
    ...currentWeekSingleDay.sort(byStartDateAsc),
    ...currentWeekDuration.sort(byStartDateAsc),
    ...upcomingSingleDay.sort(byStartDateAsc),
    ...upcomingDuration.sort(byStartDateAsc),
  ]
    .slice(0, limit)
    .map((event) => event.id);
};

const buildCalendarPagePayload = async () => {
  const [placementsDoc, events] = await Promise.all([
    calendarPagePlacementsRef.get(),
    fetchCalendarEvents(),
  ]);
  const calendarPagePlacements: any = {
    ...DEFAULT_CALENDAR_PAGE_PLACEMENTS,
    ...(placementsDoc.exists ? placementsDoc.data() : {}),
  };
  const eventMap = new Map(events.map((event: any) => [event.id, event]));
  const resolveEventsByIds = (ids: string[] = []) =>
    ids.map((id) => eventMap.get(id)).filter(Boolean);

  const featuredEventCards =
    calendarPagePlacements.mainCards?.mode === 'manual'
      ? resolveEventsByIds(calendarPagePlacements.mainCards.ids).slice(0, 4)
      : [];

  const secondaryCardEvents =
    calendarPagePlacements.secondaryCards?.mode === 'manual'
      ? resolveEventsByIds(calendarPagePlacements.secondaryCards.ids).slice(0, 4)
      : calendarPagePlacements.secondaryCards?.mode ===
          'auto-current-week-single-day-priority'
        ? resolveAutoSecondaryEventIds(
            events,
            calendarPagePlacements.secondaryCards.limit ?? 4,
          )
            .map((id) => eventMap.get(id))
            .filter(Boolean)
        : [];

  const lastChanceCards = resolveLastChanceEventIds(events)
    .map((id) => eventMap.get(id))
    .filter(Boolean);

  return {
    calendarPagePlacements,
    events,
    featuredEventCards,
    topCards: secondaryCardEvents,
    lastChanceCards,
  };
};

const landingHandler = (locale: PageLocale) => async (_req: Request, res: Response) => {
  try {
    const context: PageContent = { locale };
    if (locale === 'fr') res.setHeader('Cache-Control', 'private, no-store');
    const landingPlacements: any = await getLandingPlacements();
    const mainHeroSelection = landingPlacements.mainHero;
    const mainArticle = mainHeroSelection
      ? await fetchLandingPrimaryTarget(context, {
          type: mainHeroSelection.type,
          id: mainHeroSelection.id,
        })
      : null;

    const [newsArticles, landingEvent, latestInterview] = await Promise.all([
      selectNewsRail(context, landingPlacements.newsRail),
      selectEventCard(context, landingPlacements.eventCard),
      selectLatestInterview(context, landingPlacements.cultureInterviewBlock),
    ]);

    const mainHeroKey = mainArticle ? `${mainArticle.type}:${mainArticle.id}` : null;
    const latestInterviewKey = latestInterview
      ? `${latestInterview.type}:${latestInterview.id}`
      : null;

    const [cultureHero, parisHero] = await Promise.all([
      landingPlacements.cultureHero
        ? fetchLandingPrimaryTarget(context, {
            type: landingPlacements.cultureHero.type,
            id: landingPlacements.cultureHero.id,
          })
        : null,
      landingPlacements.parisHero
        ? fetchLandingPrimaryTarget(context, {
            type: landingPlacements.parisHero.type,
            id: landingPlacements.parisHero.id,
          })
        : null,
    ]);

    const [cultureCardItems, parisCardItems, maagChoiceItems, leSaviezVousArticle, photoOfTheDay] =
      await Promise.all([
        selectCategoryItems(
          context,
          'culture',
          landingPlacements.cultureCards,
          new Set([mainArticle?.id, cultureHero?.id].filter(Boolean) as string[]),
        ),
        selectCategoryItems(
          context,
          'paris',
          landingPlacements.parisCards,
          new Set([mainArticle?.id, parisHero?.id].filter(Boolean) as string[]),
        ),
        selectNetlenkaItems(
          context,
          landingPlacements.netlenkaRail,
          new Set([mainHeroKey, latestInterviewKey].filter(Boolean) as string[]),
        ),
        selectLeSaviezVous(context, landingPlacements.leSaviezVousFeature),
        selectPhotoOfTheDay(context, landingPlacements.photoOfTheDayFeature),
      ]);

    const displayedIds = new Set(
      [
        mainArticle?.id,
        cultureHero?.id,
        ...cultureCardItems.map((item: any) => item?.id),
        parisHero?.id,
        ...parisCardItems.map((item: any) => item?.id),
        latestInterview?.id,
        ...maagChoiceItems.map((item: any) => item?.id),
        leSaviezVousArticle?.id,
        // News is in the carousel too; the ones already in the news rail
        // above must not show up twice.
        ...newsArticles.map((item: any) => item?.id),
      ].filter(Boolean),
    );

    // Bottom carousel: the latest materials not shown higher on the landing,
    // news mixed in by date like on the culture/paris pages.
    const carouselItems = (
      await fetchLatestFromTypes(context, [...CATEGORY_CONTENT_TYPES, 'news'], 24)
    )
      .filter(
        (item: any) =>
          !item.isMaagChoice &&
          !isLeSaviezVousItem(item) &&
          !displayedIds.has(item.id),
      )
      .slice(0, 20)
      // Carousel cards show no lead — don't ship it (it was ~38% of the block).
      .map((item: any) => ({ ...item, lead: undefined }));

    const payload = {
      landingPlacements,
      mainBlock: {
        mainArticle,
        newsArticles,
        landingEvent,
      },
      body: {
        landingPlacements,
        cultureHero,
        cultureCardItems,
        parisHero,
        parisCardItems,
        maagChoiceItems,
        latestInterview,
        carouselItems,
        leSaviezVousArticle,
        photoOfTheDay,
      },
    };
    await attachAuthorNames(payload);
    res.status(200).json(payload);
  } catch (error) {
    console.error('Error getting public landing:', error);
    res.status(500).json({ message: 'Server error while getting public landing' });
  }
};

const cultureHandler = (locale: PageLocale) => async (_req: Request, res: Response) => {
  try {
    const context: PageContent = { locale };
    if (locale === 'fr') res.setHeader('Cache-Control', 'private, no-store');
    const payload = await buildCulturePagePayload(context);
    await attachAuthorNames(payload);
    res.status(200).json(payload);
  } catch (error) {
    console.error('Error getting public culture page:', error);
    res.status(500).json({ message: 'Server error while getting public culture page' });
  }
};

const parisHandler = (locale: PageLocale) => async (_req: Request, res: Response) => {
  try {
    const context: PageContent = { locale };
    if (locale === 'fr') res.setHeader('Cache-Control', 'private, no-store');
    const payload = await buildParisPagePayload(context);
    await attachAuthorNames(payload);
    res.status(200).json(payload);
  } catch (error) {
    console.error('Error getting public paris page:', error);
    res.status(500).json({ message: 'Server error while getting public paris page' });
  }
};

export const getPublicCalendar = async (_req: Request, res: Response) => {
  try {
    res.status(200).json(await buildCalendarPagePayload());
  } catch (error) {
    console.error('Error getting public calendar page:', error);
    res.status(500).json({ message: 'Server error while getting public calendar page' });
  }
};

export const getPublicLanding = landingHandler('ru');
export const getFrenchLanding = landingHandler('fr');
export const getPublicCulture = cultureHandler('ru');
export const getFrenchCulture = cultureHandler('fr');
export const getPublicParis = parisHandler('ru');
export const getFrenchParis = parisHandler('fr');
