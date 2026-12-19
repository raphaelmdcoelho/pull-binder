import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Finish } from '../catalog/card.model';
import { AuthService } from '../core/auth/auth.service';
import { ConnectivityService } from '../core/pwa/connectivity.service';
import { CollectionSnapshots } from './collection-snapshot';
import { applyCollectionQuery, summarizeCards } from './collection-query';
import {
  CardLanguage,
  Collection,
  CollectionFilters,
  CollectionQuery,
  CollectionSort,
  CollectionSummary,
  Condition,
  NO_FILTERS,
  OwnedCard,
  OwnedCardUpdate,
  SetOption,
  UpdateResult,
  activeFilterCount,
  hasActiveFilters,
} from './owned-card.model';
import { OwnedCardsError, OwnedCardsRepository } from './owned-cards.repository';

export type CollectionStatus = 'idle' | 'loading' | 'loaded' | 'error';

export const PAGE_SIZE = 30;

function asError(error: unknown): OwnedCardsError {
  return error instanceof OwnedCardsError
    ? error
    : new OwnedCardsError('unknown', { cause: error });
}

/**
 * The signed-in user's Collection: filters and sort live here and are applied by the server, the
 * list grows page by page, and the summary always describes everything that matches (not only the
 * loaded pages). Lives in root so the view survives tab switches.
 */
@Injectable({ providedIn: 'root' })
export class CollectionStore {
  private readonly repository = inject(OwnedCardsRepository);
  private readonly connectivity = inject(ConnectivityService);
  private readonly snapshots = inject(CollectionSnapshots);
  private readonly auth = inject(AuthService);

  private readonly _filters = signal<CollectionFilters>({ ...NO_FILTERS });
  private readonly _sort = signal<CollectionSort>('updated');
  private readonly _collections = signal<Collection[]>([]);
  /** The Collection on screen; null until the list of Collections says which is the default. */
  private readonly _collectionId = signal<string | null>(null);
  private readonly _cards = signal<OwnedCard[]>([]);
  private readonly _status = signal<CollectionStatus>('idle');
  private readonly _error = signal<OwnedCardsError | null>(null);
  private readonly _loadMoreError = signal<OwnedCardsError | null>(null);
  private readonly _loadingMore = signal(false);
  private readonly _refreshing = signal(false);
  private readonly _hasMore = signal(false);
  private readonly _summary = signal<CollectionSummary | null>(null);
  private readonly _sets = signal<SetOption[]>([]);
  private readonly _rarities = signal<string[]>([]);
  private readonly _cachedAt = signal<number | null>(null);
  private readonly _cachedPartial = signal(false);

  readonly filters = this._filters.asReadonly();
  readonly sort = this._sort.asReadonly();
  readonly collections = this._collections.asReadonly();
  readonly collection = computed(
    () =>
      this._collections().find((c) => c.id === this._collectionId()) ??
      this._collections().find((c) => c.isDefault) ??
      null,
  );
  readonly cards = this._cards.asReadonly();
  readonly status = this._status.asReadonly();
  readonly error = this._error.asReadonly();
  readonly loadMoreError = this._loadMoreError.asReadonly();
  readonly loadingMore = this._loadingMore.asReadonly();
  /** True while a filter or sort change reloads a list that is already on screen. */
  readonly refreshing = this._refreshing.asReadonly();
  readonly hasMore = this._hasMore.asReadonly();
  readonly summary = this._summary.asReadonly();
  readonly sets = this._sets.asReadonly();
  readonly rarities = this._rarities.asReadonly();
  readonly online = this.connectivity.online;
  /** Epoch ms of the saved copy being shown instead of live data, or null when the data is live. */
  readonly cachedAt = this._cachedAt.asReadonly();
  /** The saved copy holds only part of the Collection (the user had not scrolled through it all). */
  readonly cachedPartial = this._cachedPartial.asReadonly();

  readonly filtersActive = computed(() => hasActiveFilters(this._filters()));
  readonly activeFilterCount = computed(() => activeFilterCount(this._filters()));
  /** Nothing owned at all (no filter is hiding anything). */
  readonly isEmpty = computed(
    () => this._status() === 'loaded' && this._cards().length === 0 && !this.filtersActive(),
  );
  /** Something is owned but nothing matches the current filters. */
  readonly isFilteredEmpty = computed(
    () => this._status() === 'loaded' && this._cards().length === 0 && this.filtersActive(),
  );

  private stale = true;
  private requestId = 0;

  constructor() {
    let lastUserId: string | null | undefined;
    effect(() => {
      const userId = this.auth.user()?.id ?? null;
      untracked(() => {
        if (lastUserId !== undefined && userId !== lastUserId) {
          this.reset();
          // Signing out (or switching account) must not leave the previous Collection on the device.
          if (userId === null) void this.snapshots.clear();
        }
        lastUserId = userId;
      });
    });
    // Back online while showing a saved copy: fetch the live Collection.
    effect(() => {
      if (this.connectivity.online() && untracked(() => this._cachedAt() !== null)) {
        untracked(() => void this.reload());
      }
    });
  }

  private query(): CollectionQuery {
    return { ...this._filters(), sort: this._sort(), collectionId: this._collectionId() };
  }

  /** The cards are shown in the order the user set by hand: moving one up or down makes sense. */
  readonly reorderable = computed(
    () => this._sort() === 'manual' && !this.filtersActive() && this._cachedAt() === null,
  );

  /** Loads when never loaded or after a change; otherwise keeps what is shown. */
  async ensureLoaded(): Promise<void> {
    if (this.stale) await this.reload();
  }

  /** First page, summary and set options, for the current filters and sort. */
  async reload(): Promise<void> {
    const id = ++this.requestId;
    const query = this.query();
    // Keep the current list on screen while a filter change reloads it.
    if (this._status() === 'loaded') this._refreshing.set(true);
    else this._status.set('loading');
    this._error.set(null);
    this._loadMoreError.set(null);
    this._loadingMore.set(false);
    if (!this.connectivity.online()) {
      await this.showSavedCopy(id, query, new OwnedCardsError('offline'));
      return;
    }
    try {
      const [page, summary, sets, rarities, collections] = await Promise.all([
        this.repository.list(query, { offset: 0, limit: PAGE_SIZE }),
        this.repository.summarize(query),
        this.repository.listSets(query.collectionId ?? null),
        this.repository.listRarities(query.collectionId ?? null),
        this.repository.listCollections(),
      ]);
      if (id !== this.requestId) return;
      this.applyCollections(collections);
      this._cards.set(page.items);
      this._hasMore.set(page.hasMore);
      this._summary.set(summary);
      this._sets.set(sets);
      this._rarities.set(rarities);
      this._cachedAt.set(null);
      this._cachedPartial.set(false);
      this._status.set('loaded');
      this._refreshing.set(false);
      this.stale = false;
      void this.persist();
    } catch (error) {
      if (id !== this.requestId) return;
      const failure = asError(error);
      if (failure.code === 'not-found' && this._collectionId() !== null) {
        // The Collection was deleted somewhere else: fall back to the default one.
        this._collectionId.set(null);
        await this.reload();
        return;
      }
      if (failure.code === 'network') {
        await this.showSavedCopy(id, query, failure);
        return;
      }
      this._error.set(failure);
      this._refreshing.set(false);
      this._status.set('error');
    }
  }

  async loadMore(): Promise<void> {
    if (this._loadingMore() || !this._hasMore() || this._status() !== 'loaded') return;
    const id = this.requestId;
    this._loadingMore.set(true);
    this._loadMoreError.set(null);
    try {
      const page = await this.repository.list(this.query(), {
        offset: this._cards().length,
        limit: PAGE_SIZE,
      });
      if (id !== this.requestId) return;
      this._cards.update((cards) => [
        ...cards,
        ...page.items.filter((c) => !cards.some((o) => o.id === c.id)),
      ]);
      this._hasMore.set(page.hasMore);
      void this.persist();
    } catch (error) {
      if (id !== this.requestId) return;
      this._loadMoreError.set(asError(error));
    } finally {
      if (id === this.requestId) this._loadingMore.set(false);
    }
  }

  setText(text: string): Promise<void> {
    return this.change(() => this._filters.update((f) => ({ ...f, text })));
  }

  setSet(setId: string | null): Promise<void> {
    return this.change(() => this._filters.update((f) => ({ ...f, setId })));
  }

  setCondition(condition: Condition | null): Promise<void> {
    return this.change(() => this._filters.update((f) => ({ ...f, condition })));
  }

  setLanguage(language: CardLanguage | null): Promise<void> {
    return this.change(() => this._filters.update((f) => ({ ...f, language })));
  }

  setFinish(finish: Finish | null): Promise<void> {
    return this.change(() => this._filters.update((f) => ({ ...f, finish })));
  }

  setRarity(rarity: string | null): Promise<void> {
    return this.change(() => this._filters.update((f) => ({ ...f, rarity })));
  }

  /** Switches the Collection on screen. Filters are cleared: they were about the other one. */
  selectCollection(id: string): Promise<void> {
    return this.change(() => {
      this._collectionId.set(id);
      this._filters.set({ ...NO_FILTERS });
    });
  }

  /** Loads the list of Collections when it is not there yet (for dialogs opened from other pages). */
  async ensureCollections(): Promise<void> {
    if (this._collections().length > 0 || !this.connectivity.online()) return;
    try {
      this.applyCollections(await this.repository.listCollections());
    } catch {
      // The dialog falls back to the default Collection.
    }
  }

  async createCollection(name: string): Promise<Collection> {
    this.assertOnline();
    const created = await this.repository.createCollection(name);
    this._collections.update((all) => [...all, created]);
    return created;
  }

  async renameCollection(collection: Collection, name: string): Promise<void> {
    this.assertOnline();
    const renamed = await this.repository.renameCollection(collection.id, name);
    this._collections.update((all) => all.map((c) => (c.id === renamed.id ? renamed : c)));
  }

  /** Deletes the Collection with its cards; if it was on screen, the default one takes its place. */
  async deleteCollection(collection: Collection): Promise<void> {
    this.assertOnline();
    await this.repository.deleteCollection(collection.id);
    this._collections.update((all) => all.filter((c) => c.id !== collection.id));
    if (this._collectionId() === collection.id) {
      this._collectionId.set(null);
      this._filters.set({ ...NO_FILTERS });
      await this.reload();
    }
  }

  /** Moves a card one place up or down in the manual order. Only while `reorderable()`. */
  async move(card: OwnedCard, direction: 'up' | 'down'): Promise<void> {
    this.assertOnline();
    const cards = this._cards();
    const from = cards.findIndex((c) => c.id === card.id);
    const to = direction === 'up' ? from - 1 : from + 1;
    if (from < 0 || to < 0 || to >= cards.length) return;
    // "After" the neighbour we pass, or first when going to the top.
    const afterId = direction === 'up' ? (cards[to - 1]?.id ?? null) : cards[to].id;
    await this.repository.reorder(card.id, afterId);
    this._cards.update((all) => {
      const next = [...all];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }

  setSort(sort: CollectionSort): Promise<void> {
    return this.change(() => this._sort.set(sort));
  }

  clearFilters(): Promise<void> {
    return this.change(() => this._filters.set({ ...NO_FILTERS }));
  }

  /**
   * Edits an Owned card and patches the list in place (no flicker, no lost scroll). A merge removes
   * the edited row and updates the one that absorbed it. Throws the typed error to the caller.
   */
  async update(card: OwnedCard, patch: OwnedCardUpdate): Promise<UpdateResult> {
    this.assertOnline();
    const result = await this.repository.update(card.id, patch);
    // Moved to another Collection, or merged into a twin: this row is gone from the list.
    const left =
      result.merged ||
      (patch.collectionId !== undefined && patch.collectionId !== card.collectionId);
    this._cards.update((cards) =>
      left
        ? cards
            .filter((c) => c.id !== card.id)
            .map((c) => (c.id === result.card.id ? result.card : c))
        : cards.map((c) => (c.id === card.id ? result.card : c)),
    );
    void this.refreshSummary();
    return result;
  }

  async remove(card: OwnedCard): Promise<void> {
    this.assertOnline();
    try {
      await this.repository.remove(card.id);
    } catch (error) {
      // Already gone elsewhere: the list should still stop showing it.
      if (!(error instanceof OwnedCardsError && error.code === 'not-found')) throw error;
    }
    this._cards.update((cards) => cards.filter((c) => c.id !== card.id));
    void this.refreshSummary();
    void this.refreshSets();
  }

  /** Called after an add so the next visit to the Collection reloads. */
  markStale(): void {
    this.stale = true;
    void this.refreshSnapshot();
  }

  /** Writes need the server (offline writes are not supported yet). */
  assertOnline(): void {
    if (!this.connectivity.online()) throw new OwnedCardsError('offline');
  }

  /** Forget everything (sign-out), including filters. */
  reset(): void {
    this.requestId++;
    this._filters.set({ ...NO_FILTERS });
    this._sort.set('updated');
    this._collections.set([]);
    this._collectionId.set(null);
    this._cards.set([]);
    this._summary.set(null);
    this._sets.set([]);
    this._rarities.set([]);
    this._hasMore.set(false);
    this._cachedAt.set(null);
    this._cachedPartial.set(false);
    this._status.set('idle');
    this._refreshing.set(false);
    this._error.set(null);
    this._loadMoreError.set(null);
    this.stale = true;
  }

  private change(apply: () => void): Promise<void> {
    apply();
    return this.reload();
  }

  private async refreshSummary(): Promise<void> {
    const id = this.requestId;
    try {
      const summary = await this.repository.summarize(this.query());
      if (id === this.requestId) this._summary.set(summary);
    } catch {
      // The numbers are cosmetic; the next reload corrects them.
    }
    if (id !== this.requestId) return;
    // A write done while filtered changed rows the saved copy still holds; rebuild it.
    if (this.isDefaultView()) await this.persist();
    else await this.refreshSnapshot();
  }

  /** Keeps the selection valid (a Collection deleted elsewhere falls back to the default). */
  private applyCollections(collections: Collection[]): void {
    this._collections.set(collections);
    const selected = this._collectionId();
    if (selected !== null && !collections.some((c) => c.id === selected)) {
      this._collectionId.set(null);
    }
  }

  private async refreshSets(): Promise<void> {
    const collectionId = this._collectionId();
    try {
      this._sets.set(await this.repository.listSets(collectionId));
      this._rarities.set(await this.repository.listRarities(collectionId));
      this.applyCollections(await this.repository.listCollections());
    } catch {
      // Keep the options we have.
    }
  }

  private isDefaultView(): boolean {
    return (
      !this.filtersActive() && this._sort() === 'updated' && this.collection()?.isDefault === true
    );
  }

  /** Keeps the unfiltered view on the device so it can be opened offline. */
  private async persist(): Promise<void> {
    const userId = this.auth.user()?.id;
    if (!userId || this._cachedAt() !== null || this._status() !== 'loaded') return;
    if (!this.isDefaultView()) return;
    await this.snapshots.save({
      userId,
      cards: this._cards(),
      hasMore: this._hasMore(),
      summary: this._summary(),
      sets: this._sets(),
    });
  }

  /** Re-reads the unfiltered first page and stores it, without touching what is on screen. */
  private async refreshSnapshot(): Promise<void> {
    const userId = this.auth.user()?.id;
    if (!userId || !this.connectivity.online()) return;
    // The saved copy is always the default Collection's (null asks the server for it).
    const query: CollectionQuery = { ...NO_FILTERS, sort: 'updated', collectionId: null };
    try {
      const [page, summary, sets] = await Promise.all([
        this.repository.list(query, { offset: 0, limit: PAGE_SIZE }),
        this.repository.summarize(query),
        this.repository.listSets(null),
      ]);
      if (this.auth.user()?.id !== userId) return;
      await this.snapshots.save({
        userId,
        cards: page.items,
        hasMore: page.hasMore,
        summary,
        sets,
      });
    } catch {
      // The old copy stays; the next successful load replaces it.
    }
  }

  /** Offline (or unreachable): show the copy saved on this device, or explain there is none. */
  private async showSavedCopy(
    id: number,
    query: CollectionQuery,
    failure: OwnedCardsError,
  ): Promise<void> {
    const userId = this.auth.user()?.id;
    const snapshot = userId ? await this.snapshots.load(userId) : null;
    if (id !== this.requestId) return;
    this._refreshing.set(false);
    if (!snapshot) {
      this._error.set(failure);
      this._status.set('error');
      return;
    }
    // The saved copy is the default Collection's, so that is what an offline user sees.
    this._collectionId.set(this._collections().find((c) => c.isDefault)?.id ?? null);
    const cards = applyCollectionQuery(snapshot.cards, query);
    this._cards.set(cards);
    this._hasMore.set(false);
    this._summary.set(
      hasActiveFilters(query) ? summarizeCards(cards) : (snapshot.summary ?? summarizeCards(cards)),
    );
    this._sets.set(snapshot.sets);
    this._rarities.set(
      [...new Set(snapshot.cards.map((c) => c.rarity).filter((r): r is string => !!r))].sort(),
    );
    this._cachedAt.set(snapshot.savedAt);
    this._cachedPartial.set(snapshot.hasMore);
    this._status.set('loaded');
    this.stale = true;
  }
}
