// Recipe suggestions from TheMealDB's free public API (test key "1"; no account, no cost, no AI).
// Everything is cached on the device so the Recipes tab works offline after the first load.
import type { Item, RecipeDetail, RecipeSummary } from './types';
import './store'; // ensures persistent net cache is registered
import { fetchJSON, mapWithConcurrency } from './net';
import { Candidate, ingredientQueries, parseMeal, pantryNames, rankByCategory } from './logic';

const API = 'https://www.themealdb.com/api/json/v1/1/';
const DAY = 86400000;
const toSummary = (m: any, category = ''): RecipeSummary => ({ id: String(m.idMeal), name: String(m.strMeal), thumb: String(m.strMealThumb || ''), category });

export async function categories(): Promise<string[]> {
  return fetchJSON<string[]>(API + 'list.php?c=list', {
    timeoutMs: 15000,
    ttlMs: 30 * DAY,
    cacheKey: 'mdb:cats',
    staleOnError: true,
    transform: j => (j.meals || []).map((c: any) => String(c.strCategory)).filter(Boolean),
  });
}
export async function categoryMeals(cat: string): Promise<RecipeSummary[]> {
  return fetchJSON<RecipeSummary[]>(API + 'filter.php?c=' + encodeURIComponent(cat), {
    timeoutMs: 15000,
    ttlMs: 14 * DAY,
    cacheKey: 'mdb:cat:' + cat,
    staleOnError: true,
    transform: j => (j.meals || []).map((m: any) => toSummary(m, cat)),
  });
}
async function ingredientMealIds(q: string): Promise<string[]> {
  return fetchJSON<string[]>(API + 'filter.php?i=' + encodeURIComponent(q), {
    timeoutMs: 15000,
    ttlMs: 14 * DAY,
    cacheKey: 'mdb:ing:' + q,
    staleOnError: true,
    transform: j => (j.meals || []).map((m: any) => String(m.idMeal)),
  });
}
export async function recipeDetail(id: string): Promise<RecipeDetail | null> {
  return fetchJSON<RecipeDetail | null>(API + 'lookup.php?i=' + encodeURIComponent(id), {
    timeoutMs: 15000,
    ttlMs: 60 * DAY,
    cacheKey: 'mdb:meal:' + id,
    staleOnError: true,
    transform: j => parseMeal((j.meals || [])[0]),
  });
}

/** Build ranked candidates per category: hits = how many different pantry items appear in the recipe (per TheMealDB's ingredient index). */
export async function buildCandidates(items: Item[], dismissed: string[]): Promise<{ byCat: Record<string, Candidate[]>; cats: string[] }> {
  const cats = await categories();
  const lists = await mapWithConcurrency(cats, 4, c => categoryMeals(c).catch(() => [] as RecipeSummary[]));
  const all = new Map<string, Candidate>();
  lists.forEach((l, i) => l.forEach(m => all.set(m.id, { ...m, category: cats[i], hits: 0 })));
  const names = Array.from(new Set(pantryNames(items).map(n => n.trim().toLowerCase()).filter(Boolean)));
  await mapWithConcurrency(names, 4, async name => {
    const ids = new Set<string>();
    for (const q of ingredientQueries(name)) {
      try { const r = await ingredientMealIds(q); r.forEach(x => ids.add(x)); if (r.length) break; } catch { break; }
    }
    ids.forEach(id => { const c = all.get(id); if (c) c.hits++; });
  });
  return { byCat: rankByCategory(Array.from(all.values()), dismissed), cats };
}
