import { Provider, computed, signal } from '@angular/core';
import { AuthResult, AuthService, AuthUser } from '../app/core/auth/auth.service';

export const TEST_USER: AuthUser = { id: 'user-1', email: 'ash@example.test', name: 'Ash Ketchum' };

/** A stand-in for AuthService: set `user` to sign someone in or out. */
export class FakeAuth {
  readonly user = signal<AuthUser | null>(null);
  readonly ready = signal(true);
  readonly isAuthenticated = computed(() => this.user() !== null);
  readonly displayName = computed(() => this.user()?.name ?? null);
  readonly init = vi.fn(async () => undefined);
  readonly signIn = vi.fn();
  readonly signOut = vi.fn(async (): Promise<AuthResult> => {
    this.user.set(null);
    return { ok: true };
  });

  constructor(user: AuthUser | null = null) {
    this.user.set(user);
  }
}

export function provideFakeAuth(fake: FakeAuth): Provider {
  return { provide: AuthService, useValue: fake };
}
