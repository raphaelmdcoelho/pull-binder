import { TestBed } from '@angular/core/testing';
import {
  DEFAULT_COLLECTION,
  FakeOwnedCards,
  ownedCard,
  provideFakeOwnedCards,
} from '../../testing/fake-owned-cards';
import { CollectionStore } from './collection.store';

function setup(rows = [] as ReturnType<typeof ownedCard>[]) {
  const fake = new FakeOwnedCards();
  fake.rows = rows;
  TestBed.configureTestingModule({ providers: [provideFakeOwnedCards(fake)] });
  return { fake, store: TestBed.inject(CollectionStore) };
}

const names = (store: CollectionStore) => store.cards().map((c) => c.cardName);

describe('CollectionStore collections', () => {
  it('starts on the default collection and shows only its cards', async () => {
    const { store } = setup([
      ownedCard({ id: '1', cardName: 'In default' }),
      ownedCard({ id: '2', cardName: 'Elsewhere', collectionId: 'c-other' }),
    ]);
    await store.ensureLoaded();
    expect(store.collection()?.id).toBe(DEFAULT_COLLECTION);
    expect(names(store)).toEqual(['In default']);
  });

  it('creates a collection, which starts empty, and switching clears the filters', async () => {
    const { store } = setup([ownedCard({ id: '1' })]);
    await store.ensureLoaded();
    await store.setText('zzz');
    const created = await store.createCollection('Trades');
    await store.selectCollection(created.id);
    expect(store.collection()?.name).toBe('Trades');
    expect(store.isEmpty()).toBe(true);
    expect(store.filters().text).toBe('');
  });

  it('rejects a duplicate name and keeps the list as it was', async () => {
    const { store } = setup();
    await store.ensureLoaded();
    await expect(store.createCollection('DEFAULT')).rejects.toMatchObject({ code: 'name-taken' });
    expect(store.collections()).toHaveLength(1);
  });

  it('renames a collection', async () => {
    const { store } = setup();
    await store.ensureLoaded();
    const created = await store.createCollection('Box');
    await store.renameCollection(created, 'Binder');
    expect(store.collections().map((c) => c.name)).toEqual(['default', 'Binder']);
  });

  it('falls back to the default collection after deleting the one on screen', async () => {
    const { fake, store } = setup([ownedCard({ id: '1', cardName: 'Kept' })]);
    await store.ensureLoaded();
    const box = await store.createCollection('Box');
    await store.selectCollection(box.id);
    await store.deleteCollection(box);
    expect(store.collection()?.id).toBe(DEFAULT_COLLECTION);
    expect(names(store)).toEqual(['Kept']);
    expect(fake.collections.map((c) => c.name)).toEqual(['default']);
  });

  it('refuses to delete the default collection', async () => {
    const { store } = setup();
    await store.ensureLoaded();
    await expect(store.deleteCollection(store.collection()!)).rejects.toMatchObject({
      code: 'default-collection',
    });
  });

  it('removes a card from the list once it is moved to another collection', async () => {
    const { store } = setup([ownedCard({ id: '1', cardName: 'Mover' })]);
    await store.ensureLoaded();
    const box = await store.createCollection('Box');
    await store.update(store.cards()[0], { collectionId: box.id });
    expect(store.cards()).toEqual([]);
    await store.selectCollection(box.id);
    expect(names(store)).toEqual(['Mover']);
  });

  it('merges a moved card into its twin in the target collection', async () => {
    const { store } = setup([
      ownedCard({ id: '1', quantity: 2 }),
      ownedCard({ id: '2', quantity: 1, collectionId: 'c-box' }),
    ]);
    await store.ensureLoaded();
    const result = await store.update(store.cards()[0], { collectionId: 'c-box' });
    expect(result.merged).toBe(true);
    expect(result.card.quantity).toBe(3);
    expect(store.cards()).toEqual([]);
  });

  it('moves a card up and down in the manual order', async () => {
    const { fake, store } = setup([
      ownedCard({ id: 'a', cardName: 'A' }),
      ownedCard({ id: 'b', cardName: 'B' }),
      ownedCard({ id: 'c', cardName: 'C' }),
    ]);
    await store.ensureLoaded();
    await store.setSort('manual');
    expect(store.reorderable()).toBe(true);
    await store.move(store.cards()[2], 'up');
    expect(names(store)).toEqual(['A', 'C', 'B']);
    await store.move(store.cards()[1], 'up');
    expect(names(store)).toEqual(['C', 'A', 'B']);
    await store.move(store.cards()[0], 'down');
    expect(names(store)).toEqual(['A', 'C', 'B']);
    // up to the top sends null, otherwise the card that must come before it
    expect(fake.reordered).toEqual([
      { id: 'c', afterId: 'a' },
      { id: 'c', afterId: null },
      { id: 'c', afterId: 'a' },
    ]);
  });

  it('is not reorderable under another sort or while filtering', async () => {
    const { store } = setup([ownedCard({ id: 'a' })]);
    await store.ensureLoaded();
    expect(store.reorderable()).toBe(false);
    await store.setSort('manual');
    await store.setText('x');
    expect(store.reorderable()).toBe(false);
  });
});
