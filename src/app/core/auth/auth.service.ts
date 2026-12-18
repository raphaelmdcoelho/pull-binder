import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';

/** Who Garmr says is signed in. `id` is Garmr's `sub`. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export type AuthErrorCode = 'network' | 'unknown';

export type AuthResult = { ok: true } | { ok: false; code: AuthErrorCode };

/** How long start-up waits for the server before it falls back to the stored login. */
export const SESSION_WAIT_MS = 3000;

/** The last user the server confirmed, so the app still opens offline. */
const STORED_USER = 'pb.user';

/**
 * The login lives in an HttpOnly cookie that only the server can read. The browser asks
 * `/api/session` who it is, and signs in by navigating to `/auth/login` (which goes to Garmr).
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly document = inject(DOCUMENT);

  private readonly _user = signal<AuthUser | null>(null);
  private readonly _ready = signal(false);

  readonly user = this._user.asReadonly();
  /** False until the server (or the stored login, offline) has answered. */
  readonly ready = this._ready.asReadonly();
  readonly isAuthenticated = computed(() => this._user() !== null);
  readonly displayName = computed(() => this._user()?.name || this._user()?.email || null);

  /** Restores the login. Awaited at startup so guards see the truth. */
  async init(): Promise<void> {
    try {
      const response = await fetch('/api/session', {
        signal: AbortSignal.timeout(SESSION_WAIT_MS),
      });
      if (response.ok) this.remember((await response.json()) as AuthUser);
      else if (response.status === 401) this.remember(null);
      else this._user.set(this.readStored());
    } catch {
      // Offline or slow: every write needs the network anyway, so start from the stored login.
      this._user.set(this.readStored());
    }
    this._ready.set(true);
  }

  /** Leaves the page for Garmr; the server brings the browser back to `returnUrl` signed in. */
  signIn(returnUrl: string): void {
    this.document.location.assign(`/auth/login?returnUrl=${encodeURIComponent(returnUrl)}`);
  }

  async signOut(): Promise<AuthResult> {
    // The local login is cleared even if the server cannot be reached.
    let result: AuthResult;
    try {
      const response = await fetch('/auth/logout', { method: 'POST' });
      result = response.ok ? { ok: true } : { ok: false, code: 'unknown' };
    } catch {
      result = { ok: false, code: 'network' };
    }
    this.remember(null);
    return result;
  }

  private remember(user: AuthUser | null): void {
    this._user.set(user);
    try {
      const storage = this.document.defaultView?.localStorage;
      if (user) storage?.setItem(STORED_USER, JSON.stringify(user));
      else storage?.removeItem(STORED_USER);
    } catch {
      // Storage can be blocked; the login still works for this visit.
    }
  }

  private readStored(): AuthUser | null {
    try {
      const raw = this.document.defaultView?.localStorage.getItem(STORED_USER);
      const stored = raw ? (JSON.parse(raw) as Partial<AuthUser> | null) : null;
      return stored?.id && stored.email ? (stored as AuthUser) : null;
    } catch {
      return null;
    }
  }
}
