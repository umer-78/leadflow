/**
 * Knowledge base management, plus a sandbox to test the assistant.
 */
import { Router } from 'express';
import { and, asc, eq } from 'drizzle-orm';
import { requireAuth, requireRole } from '../auth.ts';
import type { AppDeps } from '../app.ts';
import { cloudTurn, receptionistFor, slotFinder } from '../chat.ts';
import { knowledgeArticles } from '../db/schema.ts';
import { HttpError, body, bool, int, nullableStr, oneOf, route, str, uuidParam } from '../http.ts';
import type { ArticleCategory } from '../knowledge/library.ts';
import { logActivity } from '../leads.ts';
import { slugify } from '../orgs.ts';
import { libraryContent, libraryFor } from '../knowledge/sync.ts';
import { ImportError, analyzeSite, crawlSite, fetchPublicPage } from '../knowledge/importer.ts';
import { newChatState, type ChatState } from '../receptionist/engine.ts';

const CATEGORIES: ArticleCategory[] = ['PROCEDURE', 'CONDITION', 'EMERGENCY', 'AFTERCARE', 'FAQ', 'POLICY'];
/** The wording of an article (its prices, case value and publishing are the clinic's settings). */
const CONTENT = ['title', 'summary', 'body', 'category', 'tags', 'service'] as const;

function tagsOf(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null;
  if (!list) throw new HttpError(400, 'tags must be a list.');
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 40);
}

/** Website imports in progress, and recent ones per clinic (each reads up to 15 pages of someone's website). */
const importing = new Set<string>();
const recentImports = new Map<string, number[]>();
const IMPORTS_PER_HOUR = 10;

export function knowledgeRoutes(deps: AppDeps): Router {
  const { db } = deps;
  const r = Router();
  r.use(requireAuth(db));

  /** Read the clinic's own website and suggest prices, policy wording, FAQs and contact details to review. */
  r.post(
    '/import',
    requireRole('ADMIN'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const url = str(body(req), 'url', { required: true, max: 500 })!;
      const now = Date.now();
      const recent = (recentImports.get(org.id) ?? []).filter((t) => now - t < 3_600_000);
      if (importing.has(org.id)) throw new HttpError(429, 'A website import is already running for this clinic.');
      if (recent.length >= IMPORTS_PER_HOUR) throw new HttpError(429, 'That is a lot of imports in one hour. Please try again a little later.');
      recentImports.set(org.id, [...recent, now]);
      importing.add(org.id);
      try {
        const crawl = await crawlSite(url, deps.fetchPage ?? fetchPublicPage);
        const articles = await db.select().from(knowledgeArticles).where(eq(knowledgeArticles.orgId, org.id));
        const suggestions = analyzeSite(crawl, articles);
        await logActivity(db, org.id, 'KNOWLEDGE_IMPORT_SCANNED', 'KNOWLEDGE', null, { site: suggestions.site, pages: crawl.pages.length }, req.auth!.user.id);
        res.json(suggestions);
      } catch (err) {
        if (err instanceof ImportError) throw new HttpError(422, err.message);
        throw err;
      } finally {
        importing.delete(org.id);
      }
    })
  );

  r.get(
    '/',
    route(async (req, res) => {
      const rows = await db
        .select()
        .from(knowledgeArticles)
        .where(eq(knowledgeArticles.orgId, req.auth!.org.id))
        .orderBy(asc(knowledgeArticles.category), asc(knowledgeArticles.title));
      res.json({ items: rows });
    })
  );

  r.post(
    '/',
    requireRole('ADMIN'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const b = body(req);
      const title = str(b, 'title', { required: true, max: 160 })!;
      let slug = slugify(title);
      const [clash] = await db
        .select({ id: knowledgeArticles.id })
        .from(knowledgeArticles)
        .where(and(eq(knowledgeArticles.orgId, org.id), eq(knowledgeArticles.slug, slug)))
        .limit(1);
      if (clash) slug = `${slug}-${Date.now().toString(36)}`;
      const priceMin = int(b, 'priceMin', { min: 0, max: 1_000_000 }) ?? null;
      const priceMax = int(b, 'priceMax', { min: 0, max: 1_000_000 }) ?? null;
      if (priceMin !== null && priceMax !== null && priceMin > priceMax) throw new HttpError(400, 'The minimum price is higher than the maximum.');
      const [article] = await db
        .insert(knowledgeArticles)
        .values({
          orgId: org.id,
          slug,
          title,
          category: oneOf(b, 'category', CATEGORIES) ?? 'FAQ',
          summary: str(b, 'summary', { required: true, max: 1000 })!,
          body: str(b, 'body', { max: 20_000 }) ?? '',
          tags: tagsOf(b.tags) ?? [],
          service: str(b, 'service', { max: 120 }) ?? null,
          priceMin,
          priceMax,
          priceUnit: str(b, 'priceUnit', { max: 80 }) ?? null,
          caseValue: int(b, 'caseValue', { min: 0, max: 1_000_000 }) ?? null,
          published: bool(b, 'published') ?? true,
          source: 'custom',
        })
        .returning();
      await logActivity(db, org.id, 'KNOWLEDGE_CREATED', 'KNOWLEDGE', article.id, { title }, req.auth!.user.id);
      res.status(201).json(article);
    })
  );

  r.patch(
    '/:id',
    requireRole('ADMIN'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const b = body(req);
      const [current] = await db
        .select()
        .from(knowledgeArticles)
        .where(and(eq(knowledgeArticles.id, id), eq(knowledgeArticles.orgId, org.id)))
        .limit(1);
      if (!current) throw new HttpError(404, 'Article not found.');
      const patch: Partial<typeof current> = {};
      const title = str(b, 'title', { max: 160 });
      if (title) patch.title = title;
      const summary = str(b, 'summary', { max: 1000 });
      if (summary) patch.summary = summary;
      if ('body' in b) patch.body = str(b, 'body', { max: 20_000 }) ?? '';
      const category = oneOf(b, 'category', CATEGORIES);
      if (category) patch.category = category;
      const tags = tagsOf(b.tags);
      if (tags) patch.tags = tags;
      for (const key of ['service', 'priceUnit'] as const) {
        const v = nullableStr(b, key, 120);
        if (v !== undefined) patch[key] = v;
      }
      for (const key of ['priceMin', 'priceMax', 'caseValue'] as const) {
        const v = int(b, key, { min: 0, max: 1_000_000 });
        if (v !== undefined) patch[key] = v;
      }
      const min = patch.priceMin !== undefined ? patch.priceMin : current.priceMin;
      const max = patch.priceMax !== undefined ? patch.priceMax : current.priceMax;
      if (min !== null && max !== null && min > max) throw new HttpError(400, 'The minimum price is higher than the maximum.');
      const published = bool(b, 'published');
      if (published !== undefined) patch.published = published;
      // Rewording a library article keeps the clinic's version: library updates no longer replace it.
      if (current.source === 'library' && CONTENT.some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(current[k]))) {
        patch.source = 'edited';
      }
      const [updated] = await db
        .update(knowledgeArticles)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(knowledgeArticles.id, id))
        .returning();
      await logActivity(db, org.id, 'KNOWLEDGE_UPDATED', 'KNOWLEDGE', id, { fields: Object.keys(patch) }, req.auth!.user.id);
      res.json(updated);
    })
  );

  r.delete(
    '/:id',
    requireRole('ADMIN'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const deleted = await db
        .delete(knowledgeArticles)
        .where(and(eq(knowledgeArticles.id, id), eq(knowledgeArticles.orgId, org.id)))
        .returning({ id: knowledgeArticles.id, title: knowledgeArticles.title, slug: knowledgeArticles.slug });
      if (!deleted.length) throw new HttpError(404, 'Article not found.');
      // The slug is kept so library updates don't bring a deleted topic back.
      await logActivity(db, org.id, 'KNOWLEDGE_DELETED', 'KNOWLEDGE', id, { title: deleted[0].title, slug: deleted[0].slug }, req.auth!.user.id);
      res.json({ ok: true });
    })
  );

  /** Put a reworded library article back to the current library version (and keep it updated again). */
  r.post(
    '/:id/restore',
    requireRole('ADMIN'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const [current] = await db
        .select()
        .from(knowledgeArticles)
        .where(and(eq(knowledgeArticles.id, id), eq(knowledgeArticles.orgId, org.id)))
        .limit(1);
      if (!current) throw new HttpError(404, 'Article not found.');
      const original = libraryFor(org.isDemo).find((a) => a.slug === current.slug);
      if (current.source === 'custom' || !original) throw new HttpError(400, 'This article is not from the library.');
      const [restored] = await db
        .update(knowledgeArticles)
        .set({ ...libraryContent(original, org.isDemo), source: 'library', updatedAt: new Date() })
        .where(eq(knowledgeArticles.id, id))
        .returning();
      await logActivity(db, org.id, 'KNOWLEDGE_UPDATED', 'KNOWLEDGE', id, { restored: true }, req.auth!.user.id);
      res.json(restored);
    })
  );

  /** Ask the assistant something without creating conversations, leads or bookings. */
  r.post(
    '/test',
    route(async (req, res) => {
      const org = req.auth!.org;
      const b = body(req);
      const message = str(b, 'message', { required: true, max: 1000 })!;
      const state: ChatState = b.state && typeof b.state === 'object' ? { ...newChatState(), ...(b.state as Partial<ChatState>) } : newChatState();
      const receptionist = await receptionistFor(db, org);
      const now = new Date();
      const result = await receptionist.respond(message, state, {
        findSlots: slotFinder(db, org, now),
        reserve: async () => ({ ok: true, appointmentId: 'preview' }),
      }, now);
      // The same answer a patient would get, the cloud model's included when it's on.
      const improved = await cloudTurn(deps, org, receptionist, result, message, [], now).catch(() => undefined);
      if (improved) {
        const { answer } = improved;
        const llm = { model: answer.model, ms: answer.ms, answered: answer.answered, usage: answer.usage };
        res.json({ reply: improved.reply, meta: { ...result.meta, unanswered: !answer.answered, llm }, state: improved.state, events: result.events });
        return;
      }
      res.json({ reply: result.reply, meta: result.meta, state: result.state, events: result.events });
    })
  );

  return r;
}
