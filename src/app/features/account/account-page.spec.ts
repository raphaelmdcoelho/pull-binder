import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { FakeAuth, TEST_USER, provideFakeAuth } from '../../../testing/fake-auth';
import { provideTestI18n } from '../../../testing/transloco';
import { LanguageService } from '../../core/i18n/language.service';
import { FakeOwnedCards, provideFakeOwnedCards } from '../../../testing/fake-owned-cards';
import { AccountPage } from './account-page';

describe('AccountPage', () => {
  async function setup() {
    localStorage.clear();
    const fake = new FakeAuth(TEST_USER);
    TestBed.configureTestingModule({
      imports: [AccountPage],
      providers: [
        provideRouter([]),
        provideTestI18n(),
        provideFakeAuth(fake),
        provideFakeOwnedCards(new FakeOwnedCards()),
      ],
    });
    await TestBed.inject(LanguageService).set('en');
    const fixture = TestBed.createComponent(AccountPage);
    fixture.detectChanges();
    return { fake, fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows the app version', async () => {
    const { el } = await setup();
    expect(el.querySelector('[data-testid="app-version"]')?.textContent?.trim()).toBe(
      'Version dev',
    );
  });

  it('shows who is signed in', async () => {
    const { el } = await setup();
    expect(el.textContent).toContain('Ash Ketchum');
    expect(el.textContent).toContain('ash@example.test');
  });

  it('signs out and goes to /login', async () => {
    const { fake, fixture, el } = await setup();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    Array.from(el.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Log out'))!
      .click();
    await fixture.whenStable();
    expect(fake.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/login');
  });
});
