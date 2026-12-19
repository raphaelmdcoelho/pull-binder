import { ChangeDetectionStrategy, Component, inject, ViewEncapsulation } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthService } from '../../../core/auth/auth.service';

/** Shim for grass-ds gap 1 (app shell and top bar). Slots: default content, `[banner]` under the top bar, `[nav]` bottom bar. */
@Component({
  selector: 'pb-app-shell',
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="pb-app-shell">
      <header class="pb-app-shell__header">
        <div class="pb-app-shell__bar">
          <p class="pb-app-shell__title">{{ 'app.name' | transloco }}</p>
          @if (auth.displayName(); as name) {
            <p class="pb-app-shell__user">{{ name }}</p>
          }
        </div>
        <ng-content select="[banner]" />
      </header>
      <main class="pb-app-shell__main">
        <div class="gr-container"><ng-content /></div>
      </main>
      <ng-content select="[nav]" />
    </div>
  `,
})
export class AppShell {
  protected readonly auth = inject(AuthService);
}
