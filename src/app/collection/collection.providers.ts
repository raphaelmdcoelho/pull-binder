import { Provider } from '@angular/core';
import { HttpOwnedCardsRepository } from './http-owned-cards.repository';
import { OwnedCardsRepository } from './owned-cards.repository';

/** Wires the Collection port to the pull-binder server. */
export function provideCollection(): Provider[] {
  return [{ provide: OwnedCardsRepository, useClass: HttpOwnedCardsRepository }];
}
