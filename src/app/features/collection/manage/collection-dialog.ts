import { ChangeDetectionStrategy, Component, inject, signal, viewChild } from '@angular/core';
import { GR_DIALOG, GrButton, GrDialog } from '@grass-ds/angular';
import { GrTextField } from '@grass-ds/angular/text-field';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { CollectionStore } from '../../../collection/collection.store';
import { Collection, MAX_COLLECTION_NAME } from '../../../collection/owned-card.model';
import { OwnedCardsError } from '../../../collection/owned-cards.repository';
import { ConnectivityService } from '../../../core/pwa/connectivity.service';
import { StatusService } from '../../../shared/ui/status-region/status.service';

type Mode = 'create' | 'rename' | 'delete';

/** Creates, renames or deletes a Collection. Deleting also deletes its cards, so it asks first. */
@Component({
  selector: 'pb-collection-dialog',
  imports: [GR_DIALOG, GrButton, GrTextField, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <gr-dialog size="sm" [(open)]="isOpen" [label]="'collections.' + mode() + '.title' | transloco">
      @if (isOpen()) {
        <div grDialogHeader>
          <h2 grDialogTitle>{{ 'collections.' + mode() + '.title' | transloco }}</h2>
        </div>
        <form (submit)="$event.preventDefault(); confirm()" novalidate>
          <div grDialogBody class="gr-stack">
            @if (mode() === 'delete') {
              <p>
                {{
                  'collections.delete.body'
                    | transloco: { name: target()?.name, count: target()?.entries }
                }}
              </p>
              <p class="gr-text-muted">{{ 'collections.delete.permanent' | transloco }}</p>
            } @else {
              <div class="gr-field">
                <label class="gr-field__label" for="collection-name">{{
                  'collections.name' | transloco
                }}</label>
                <input
                  grTextField
                  id="collection-name"
                  type="text"
                  autocomplete="off"
                  [attr.maxlength]="maxName"
                  [value]="name()"
                  (input)="name.set($any($event.target).value)"
                />
              </div>
            }
            @if (!connectivity.online()) {
              <p class="gr-text-muted" role="status">{{ 'pwa.writeDisabled' | transloco }}</p>
            }
            @if (error(); as code) {
              <p role="alert" class="gr-field__error">
                {{ 'collections.errors.' + code | transloco }}
              </p>
            }
          </div>
          <div grDialogFooter>
            <!-- Focus Cancel first in a destructive confirmation (grass-ds Dialog guidance). -->
            <!-- eslint-disable-next-line @angular-eslint/template/no-autofocus -->
            <button grButton variant="secondary" type="button" autofocus (click)="close()">
              {{ 'add.cancel' | transloco }}
            </button>
            <button
              grButton
              [variant]="mode() === 'delete' ? 'danger' : 'primary'"
              type="submit"
              [disabled]="
                busy() || !connectivity.online() || (mode() !== 'delete' && !name().trim())
              "
            >
              {{ 'collections.' + mode() + '.confirm' | transloco }}
            </button>
          </div>
        </form>
      }
    </gr-dialog>
  `,
})
export class CollectionDialog {
  private readonly dialog = viewChild.required(GrDialog);
  protected readonly connectivity = inject(ConnectivityService);
  private readonly store = inject(CollectionStore);
  private readonly status = inject(StatusService);
  private readonly transloco = inject(TranslocoService);

  protected readonly maxName = MAX_COLLECTION_NAME;
  protected readonly isOpen = signal(false);
  protected readonly mode = signal<Mode>('create');
  protected readonly target = signal<Collection | null>(null);
  protected readonly name = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  openFor(mode: Mode, target: Collection | null = null): void {
    this.mode.set(mode);
    this.target.set(target);
    this.name.set(mode === 'rename' ? (target?.name ?? '') : '');
    this.error.set(null);
    this.busy.set(false);
    this.isOpen.set(true);
  }

  protected close(): void {
    this.dialog().close('cancel');
  }

  protected async confirm(): Promise<void> {
    const target = this.target();
    const name = this.name().trim();
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      switch (this.mode()) {
        case 'create': {
          const created = await this.store.createCollection(name);
          await this.store.selectCollection(created.id);
          break;
        }
        case 'rename':
          await this.store.renameCollection(target!, name);
          break;
        case 'delete':
          await this.store.deleteCollection(target!);
          break;
      }
      this.status.announce(
        this.transloco.translate(`collections.${this.mode()}.done`, { name: name || target?.name }),
      );
      this.dialog().close('done');
    } catch (error) {
      this.error.set(error instanceof OwnedCardsError ? error.code : 'unknown');
    } finally {
      this.busy.set(false);
    }
  }
}
