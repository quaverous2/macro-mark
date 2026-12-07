import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';

type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'macro-mark-theme';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly window = this.document.defaultView;
  private readonly systemPreference = this.window?.matchMedia?.('(prefers-color-scheme: dark)');
  private preference = this.readPreference();
  private readonly darkMode = signal(
    this.preference ? this.preference === 'dark' : (this.systemPreference?.matches ?? false),
  );

  readonly isDark = this.darkMode.asReadonly();

  constructor() {
    this.applyTheme(this.darkMode());

    const followSystem = (event: MediaQueryListEvent): void => {
      if (this.preference === null) this.applyTheme(event.matches);
    };
    this.systemPreference?.addEventListener('change', followSystem);
    inject(DestroyRef).onDestroy(() =>
      this.systemPreference?.removeEventListener('change', followSystem),
    );
  }

  toggle(): void {
    this.preference = this.darkMode() ? 'light' : 'dark';
    this.applyTheme(this.preference === 'dark');
    try {
      this.window?.localStorage.setItem(THEME_STORAGE_KEY, this.preference);
    } catch {
      // The toggle still works when browser storage is unavailable.
    }
  }

  private readPreference(): Theme | null {
    try {
      const saved = this.window?.localStorage.getItem(THEME_STORAGE_KEY);
      return saved === 'light' || saved === 'dark' ? saved : null;
    } catch {
      return null;
    }
  }

  private applyTheme(dark: boolean): void {
    this.darkMode.set(dark);
    this.document.documentElement.dataset['theme'] = dark ? 'dark' : 'light';
  }
}
