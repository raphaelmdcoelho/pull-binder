import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { GrButton } from '@grass-ds/angular';
import { TranslocoPipe } from '@jsverse/transloco';
import { safeReturnUrl } from '../../core/auth/auth.guards';
import { AuthService } from '../../core/auth/auth.service';

/** The one way in is Garmr, the owner's single sign-on. */
@Component({
  selector: 'pb-auth-page',
  imports: [GrButton, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="gr-stack">
      <h1 class="gr-display">{{ 'auth.loginTitle' | transloco }}</h1>
      <p class="gr-text-muted">{{ 'auth.garmrHint' | transloco }}</p>
      @if (error()) {
        <p class="gr-field__error" role="alert">{{ 'auth.errors.signin' | transloco }}</p>
      }
      <button grButton type="button" (click)="signIn()">
        {{ 'auth.signInWithGarmr' | transloco }}
      </button>
    </div>
  `,
})
export class AuthPage {
  private readonly auth = inject(AuthService);

  /** Bound from the query string by the router. */
  readonly returnUrl = input<string | undefined>();
  /** Set by the server when the sign-in did not complete (`?error=signin`). */
  readonly error = input<string | undefined>();

  protected signIn(): void {
    this.auth.signIn(safeReturnUrl(this.returnUrl()) ?? '/collection');
  }
}
