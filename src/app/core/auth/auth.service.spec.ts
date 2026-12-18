import { TestBed } from '@angular/core/testing';
import { AuthService } from './auth.service';

const USER = { id: '1', email: 'ash@example.test', name: 'Ash' };
const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }));

describe('AuthService', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  const service = () => TestBed.inject(AuthService);

  it('signs in whoever the server says is signed in, and remembers them', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => reply(200, USER));
    await service().init();
    expect(service().user()).toEqual(USER);
    expect(service().displayName()).toBe('Ash');
    expect(service().ready()).toBe(true);
    expect(JSON.parse(localStorage.getItem('pb.user')!)).toEqual(USER);
  });

  it('is signed out, and forgets the stored login, when the server answers 401', async () => {
    localStorage.setItem('pb.user', JSON.stringify(USER));
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      reply(401, { error: 'unauthenticated' }),
    );
    await service().init();
    expect(service().isAuthenticated()).toBe(false);
    expect(localStorage.getItem('pb.user')).toBeNull();
  });

  it('starts from the stored login when the server cannot be reached', async () => {
    localStorage.setItem('pb.user', JSON.stringify(USER));
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await service().init();
    expect(service().user()).toEqual(USER);
  });

  it('ignores a malformed stored login', async () => {
    localStorage.setItem('pb.user', '{"id":1}');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await service().init();
    expect(service().user()).toBeNull();
  });

  it('signs out locally even when the server cannot be reached', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => reply(200, USER));
    await service().init();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await service().signOut()).toEqual({ ok: false, code: 'network' });
    expect(service().user()).toBeNull();
    expect(localStorage.getItem('pb.user')).toBeNull();
  });
});
