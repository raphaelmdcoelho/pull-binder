import { HttpOwnedCardsRepository } from './http-owned-cards.repository';
import { NO_FILTERS } from './owned-card.model';
import { OwnedCardsError } from './owned-cards.repository';

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }));

describe('HttpOwnedCardsRepository', () => {
  afterEach(() => vi.restoreAllMocks());
  const repo = new HttpOwnedCardsRepository();

  it('sends only the active filters, the sort and the page', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => reply(200, { items: [], hasMore: false }));
    await repo.list(
      { ...NO_FILTERS, text: ' char ', setId: 'base1', sort: 'name' },
      { offset: 30, limit: 30 },
    );
    expect(fetchSpy.mock.calls[0][0]).toBe(
      '/api/owned-cards?sort=name&text=char&setId=base1&offset=30&limit=30',
    );
  });

  it('turns the server error codes into OwnedCardsError codes', async () => {
    const codeOf = async (status: number, body?: unknown) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(() => reply(status, body));
      return repo.remove('x').catch((error: OwnedCardsError) => error.code);
    };
    expect(await codeOf(401, { error: 'unauthenticated' })).toBe('unauthenticated');
    expect(await codeOf(404, { error: 'not-found' })).toBe('not-found');
    expect(await codeOf(422, { error: 'quantity-limit' })).toBe('quantity-limit');
    expect(await codeOf(504)).toBe('network');
    expect(await codeOf(500, { error: 'unknown' })).toBe('unknown');
  });

  it('reports a dead network as network', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(repo.listSets(null)).rejects.toMatchObject({ code: 'network' });
  });

  it('treats 204 as success', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => reply(204));
    await expect(repo.remove('x')).resolves.toBeUndefined();
  });
});
