import { Injectable } from '@angular/core';
import {
  AddOwnedCardInput,
  Collection,
  CollectionPage,
  CollectionQuery,
  CollectionSummary,
  OwnedCard,
  OwnedCardUpdate,
  SetOption,
  UpdateResult,
} from './owned-card.model';
import {
  OwnedCardsError,
  OwnedCardsErrorCode,
  OwnedCardsRepository,
} from './owned-cards.repository';

/** The Collection as the pull-binder server stores it (`/api/owned-cards`). All rules live there. */
@Injectable()
export class HttpOwnedCardsRepository extends OwnedCardsRepository {
  add(input: AddOwnedCardInput): Promise<OwnedCard> {
    const { card, language, condition, finish, quantity, collectionId } = input;
    const snapshot = {
      id: card.id,
      name: card.name,
      number: card.number,
      rarity: card.rarity,
      setId: card.setId,
      setName: card.setName,
      imageBase: card.imageBase,
    };
    return this.request('POST', '/api/owned-cards', {
      card: snapshot,
      language,
      condition,
      finish,
      quantity,
      collectionId,
    });
  }

  list(query: CollectionQuery, page: { offset: number; limit: number }): Promise<CollectionPage> {
    return this.request('GET', `/api/owned-cards?${params(query, page)}`);
  }

  summarize(query: CollectionQuery): Promise<CollectionSummary> {
    return this.request('GET', `/api/owned-cards/summary?${params(query)}`);
  }

  listSets(collectionId: string | null): Promise<SetOption[]> {
    return this.request('GET', `/api/owned-cards/sets${scope(collectionId)}`);
  }

  listRarities(collectionId: string | null): Promise<string[]> {
    return this.request('GET', `/api/owned-cards/rarities${scope(collectionId)}`);
  }

  listCollections(): Promise<Collection[]> {
    return this.request('GET', '/api/collections');
  }

  createCollection(name: string): Promise<Collection> {
    return this.request('POST', '/api/collections', { name });
  }

  renameCollection(id: string, name: string): Promise<Collection> {
    return this.request('PATCH', `/api/collections/${encodeURIComponent(id)}`, { name });
  }

  async deleteCollection(id: string): Promise<void> {
    await this.request('DELETE', `/api/collections/${encodeURIComponent(id)}`);
  }

  async reorder(id: string, afterId: string | null): Promise<void> {
    await this.request('PUT', `/api/owned-cards/${encodeURIComponent(id)}/order`, { afterId });
  }

  update(id: string, patch: OwnedCardUpdate): Promise<UpdateResult> {
    return this.request('PATCH', `/api/owned-cards/${encodeURIComponent(id)}`, patch);
  }

  async remove(id: string): Promise<void> {
    await this.request('DELETE', `/api/owned-cards/${encodeURIComponent(id)}`);
  }

  private async request<T>(method: string, url: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      throw new OwnedCardsError('network', { cause });
    }
    if (response.status === 204) return undefined as T;
    if (response.ok) return (await response.json()) as T;
    throw new OwnedCardsError(await errorCode(response));
  }
}

async function errorCode(response: Response): Promise<OwnedCardsErrorCode> {
  if (response.status === 401) return 'unauthenticated';
  // With the service worker in the way, a dead network arrives as a gateway error, not a rejection.
  if ([502, 503, 504].includes(response.status)) return 'network';
  const { error } = (await response.json().catch(() => ({}))) as { error?: string };
  return error === 'quantity-limit' ||
    error === 'not-found' ||
    error === 'name-taken' ||
    error === 'default-collection'
    ? error
    : 'unknown';
}

const scope = (collectionId: string | null): string =>
  collectionId ? `?collectionId=${encodeURIComponent(collectionId)}` : '';

function params(query: CollectionQuery, page?: { offset: number; limit: number }): string {
  const search = new URLSearchParams({ sort: query.sort });
  if (query.collectionId) search.set('collectionId', query.collectionId);
  if (query.text.trim()) search.set('text', query.text.trim());
  for (const key of ['setId', 'condition', 'language', 'finish', 'rarity'] as const) {
    if (query[key]) search.set(key, query[key]);
  }
  if (page) {
    search.set('offset', String(page.offset));
    search.set('limit', String(page.limit));
  }
  return search.toString();
}
