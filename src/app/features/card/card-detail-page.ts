import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { GR_DIALOG, GrButton } from '@grass-ds/angular';
import { TranslocoPipe } from '@jsverse/transloco';
import { Card, cardImageUrl } from '../../catalog/card.model';
import { CatalogError, CatalogService, toCatalogLang } from '../../catalog/catalog.service';
import { ConnectivityService } from '../../core/pwa/connectivity.service';
import { LanguageService } from '../../core/i18n/language.service';
import { CollectionStore } from '../../collection/collection.store';
import { CardImage } from '../../shared/ui/card-image/card-image';
import { Spinner } from '../../shared/ui/spinner/spinner';
import { AddOwnedCardDialog } from '../collection/add/add-owned-card-dialog';

@Component({
  selector: 'pb-card-detail-page',
  imports: [TranslocoPipe, RouterLink, GR_DIALOG, GrButton, CardImage, Spinner, AddOwnedCardDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="gr-stack">
      <a routerLink="/search">{{ 'card.back' | transloco }}</a>
      @if (error(); as code) {
        <p role="alert" class="gr-field__error">{{ 'card.errors.' + code | transloco }}</p>
      } @else if (card(); as c) {
        <h1 class="gr-display">
          {{ c.name }}
          <span class="gr-text-muted">{{ numberLabel(c) }}</span>
        </h1>
        <div class="pb-card-detail">
          <div class="pb-card-detail__media">
            <div class="pb-tilt" (pointermove)="tilt($event)" (pointerleave)="untilt($event)">
              <button
                type="button"
                class="pb-tilt__zoom"
                [attr.aria-label]="'card.zoom' | transloco: { name: c.name }"
                (click)="zoomed.set(true)"
              >
                <pb-card-image [src]="image(c)" [alt]="c.name + ' ' + c.number" [eager]="true" />
              </button>
            </div>
            <button
              grButton
              type="button"
              [disabled]="!connectivity.online()"
              [attr.aria-describedby]="connectivity.online() ? null : 'card-offline-note'"
              (click)="add().openFor(c)"
            >
              {{ 'add.open' | transloco }}
            </button>
            @if (!connectivity.online()) {
              <p class="gr-text-small gr-text-muted" id="card-offline-note">
                {{ 'pwa.writeDisabled' | transloco }}
              </p>
            }
          </div>
          <section class="pb-card-detail__info gr-stack">
            <h2>{{ 'card.information' | transloco }}</h2>
            <dl class="gr-stack">
              <div>
                <dt class="gr-text-muted">{{ 'card.set' | transloco }}</dt>
                <dd>{{ c.setName }} · #{{ c.number }}</dd>
              </div>
              @if (c.rarity) {
                <div>
                  <dt class="gr-text-muted">{{ 'card.rarity' | transloco }}</dt>
                  <dd>{{ c.rarity }}</dd>
                </div>
              }
              <div>
                <dt class="gr-text-muted">{{ 'card.finishes' | transloco }}</dt>
                <dd>
                  @for (f of c.finishes; track f; let last = $last) {
                    {{ 'finish.' + f | transloco }}{{ last ? '' : ', ' }}
                  }
                </dd>
              </div>
            </dl>
            @if (owned().length) {
              <h2>{{ 'card.owned' | transloco }}</h2>
              <ul class="gr-stack">
                @for (o of owned(); track o.id) {
                  <li>
                    {{ o.quantity }}× · {{ 'language.' + o.language | transloco }} ·
                    {{ 'condition.' + o.condition | transloco }} ·
                    {{ 'finish.' + o.finish | transloco }}
                  </li>
                }
              </ul>
            }
          </section>
        </div>
      } @else {
        <pb-spinner [label]="'search.loading' | transloco" />
      }
    </div>
    @if (card(); as c) {
      <gr-dialog size="md" [(open)]="zoomed" [label]="c.name">
        @if (zoomed()) {
          <div grDialogBody class="pb-zoom">
            <img class="pb-zoom__img" [src]="image(c)" [alt]="c.name + ' ' + c.number" />
          </div>
          <div grDialogFooter>
            <button grButton variant="secondary" type="button" (click)="zoomed.set(false)">
              {{ 'card.zoomClose' | transloco }}
            </button>
          </div>
        }
      </gr-dialog>
    }
    <pb-add-owned-card-dialog (added)="collection.reload()" />
  `,
})
export class CardDetailPage {
  protected readonly connectivity = inject(ConnectivityService);
  protected readonly collection = inject(CollectionStore);
  private readonly catalog = inject(CatalogService);
  private readonly language = inject(LanguageService);

  /** Bound from the route parameter. */
  readonly id = input.required<string>();
  protected readonly add = viewChild.required(AddOwnedCardDialog);

  protected readonly card = signal<Card | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly zoomed = signal(false);
  /** The user's copies of this card; only what the paged Collection has loaded so far. */
  protected readonly owned = computed(() =>
    this.collection.cards().filter((o) => o.cardId === this.card()?.id),
  );
  protected readonly image = (card: Card) => cardImageUrl(card, 'high');

  /** "048/084" when the set total is known, else just the number. */
  protected numberLabel(card: Card) {
    return card.setTotal
      ? `${card.number}/${String(card.setTotal).padStart(card.number.length, '0')}`
      : card.number;
  }

  protected tilt(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--pb-tilt-x', String((e.clientX - r.left) / r.width - 0.5));
    el.style.setProperty('--pb-tilt-y', String((e.clientY - r.top) / r.height - 0.5));
  }

  protected untilt(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.style.removeProperty('--pb-tilt-x');
    el.style.removeProperty('--pb-tilt-y');
  }

  constructor() {
    void this.collection.ensureLoaded();
    effect(() => {
      const id = this.id();
      const lang = toCatalogLang(this.language.current());
      this.card.set(null);
      this.error.set(null);
      this.catalog.getCard(id, lang).then(
        (card) => {
          if (id === this.id()) this.card.set(card);
        },
        (error: unknown) => {
          if (id === this.id())
            this.error.set(error instanceof CatalogError ? error.code : 'unknown');
        },
      );
    });
  }
}
