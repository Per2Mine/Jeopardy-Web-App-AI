import { Injectable, signal, effect, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { AuthService } from './auth.service';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

export type GameMode = 'jeopardy' | 'was_letzte_preis';

// Fixed option lists for "Was letzte Preis?" items (keep PRODUCT_CATEGORIES in sync with backend/productSearch.js)
export const PRODUCT_CATEGORIES = [
  'Elektronik',
  'Handy & Tablet',
  'Computer & Konsolen',
  'Haushalt & Garten',
  'Möbel & Wohnen',
  'Mode & Accessoires',
  'Sport & Freizeit',
  'Auto & Fahrrad',
  'Spielzeug & Games',
  'Bücher, Filme & Musik',
  'Sammeln & Antiquitäten',
  'Baby & Kind',
  'Sonstiges'
] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export const PRICE_PLATFORMS = ['Kleinanzeigen', 'eBay', 'Amazon', 'Vinted', 'Facebook Marketplace', 'Sonstiges'] as const;
export const PRICE_CONDITIONS = ['Neu', 'Neuwertig', 'Sehr gut', 'Gut', 'Gebraucht', 'Defekt', 'Eigenbau'] as const;

export interface ProductSuggestion {
  title: string;
  price: number | null;
  currency: string | null;
  imageUrl: string | null;
  condition: string;
  category: string;
  location: string;
  platform: string;
  source: 'ebay' | 'demo';
  url: string | null;
}

export interface ProductSearchResult {
  provider: 'ebay' | 'demo' | null;
  enabled: boolean;
  items: ProductSuggestion[];
}

export interface Question {
  text: string;
  answer: string;
  value: number;
  description?: string;
  platform?: string;
  condition?: string;
  category?: string;
  location?: string;
  isNegotiable?: boolean;
  image?: string;
  pixelate?: boolean;
  pixelateStrength?: number;
  reducePixelationOnWrong?: boolean;
  reducePixelationAmount?: number;
  zoom?: number;
  rotation?: number;
  audio?: string;
  audioStart?: number;
  audioEnd?: number;
  audioSpeed?: number;
  audioPitch?: number;
}

export interface Category {
  name: string;
  questions: Question[];
}

export interface QuizTemplate {
  id: string;
  name: string;
  icon: string;
  gameMode?: GameMode;
  userEmail?: string; // Owned by user if set
  isComplete?: boolean; // Whether all fields are filled
  isPublic?: boolean; // Public visibility
  isFavorited?: boolean; // Favorited by user
  creatorName?: string; // Creator username reference
  categories: Category[];
}

@Injectable({
  providedIn: 'root'
})
export class QuizService {
  private http = inject(HttpClient);
  private authService = inject(AuthService);

  private QUIZZES_KEY = 'jeopardy_custom_quizzes';

  // Custom quizzes fetched from backend
  customQuizzes = signal<QuizTemplate[]>([]);
  temporaryCommunityQuizzes = signal<QuizTemplate[]>([]);
  private quizzesLoadedPromise: Promise<void> = Promise.resolve();

  // Default system templates
  private defaultTemplates: QuizTemplate[] = [];

  searchProducts(query: string) {
    return this.http.get<ProductSearchResult>('/api/products/search', { params: { q: query } });
  }

  fetchProductImage(imageUrl: string) {
    return this.http.get<{ dataUrl: string }>('/api/products/image', { params: { url: imageUrl } });
  }

  constructor() {
    effect(() => {
      const user = this.authService.currentUser();
      if (user) {
        this.loadQuizzes();
        this.syncLegacyQuizzes();
      } else {
        this.customQuizzes.set([]);
        this.temporaryCommunityQuizzes.set([]);
      }
    });
  }

  whenQuizzesLoaded(): Promise<void> {
    return this.quizzesLoadedPromise;
  }

  loadQuizzes() {
    this.quizzesLoadedPromise = new Promise<void>((resolve) => {
      this.http.get<QuizTemplate[]>('/api/quizzes').subscribe({
        next: (quizzes) => {
          this.customQuizzes.set(quizzes);
          resolve();
        },
        error: (err) => {
          console.error('Failed to load custom quizzes from backend:', err);
          resolve();
        }
      });
    });
  }

  private syncLegacyQuizzes() {
    const quizzesStr = localStorage.getItem(this.QUIZZES_KEY);
    if (!quizzesStr) return;

    try {
      const legacyQuizzes = JSON.parse(quizzesStr) || [];
      if (legacyQuizzes.length > 0) {
        this.http.post('/api/quizzes/sync', { quizzes: legacyQuizzes }).subscribe({
          next: () => {
            console.log('Legacy custom quizzes successfully migrated to backend.');
            localStorage.removeItem(this.QUIZZES_KEY);
            this.loadQuizzes();
          },
          error: (err) => {
            console.error('Failed to sync legacy quizzes to backend:', err);
          }
        });
      } else {
        localStorage.removeItem(this.QUIZZES_KEY);
      }
    } catch (e) {
      localStorage.removeItem(this.QUIZZES_KEY);
    }
  }

  /**
   * Get all templates available to a user (defaults + their custom ones + temporary community ones, deduplicated by id)
   */
  getTemplates(userEmail?: string): QuizTemplate[] {
    const base = userEmail
      ? [...this.defaultTemplates, ...this.customQuizzes()]
      : this.defaultTemplates;
    const seen = new Set<string>();
    const combined: QuizTemplate[] = [];
    for (const tmpl of [...base, ...this.temporaryCommunityQuizzes()]) {
      if (!seen.has(tmpl.id)) {
        seen.add(tmpl.id);
        combined.push(tmpl);
      }
    }
    return combined;
  }

  /**
   * Get single template by ID
   */
  getTemplateById(id: string, userEmail?: string): QuizTemplate | null {
    const all = this.getTemplates(userEmail);
    return all.find(q => q.id === id) || null;
  }

  /**
   * Save a new custom quiz via Express API. Returns Observable.
   */
  saveQuiz(
    name: string,
    categories: Category[],
    userEmail: string,
    id?: string,
    isPublic: boolean = false,
    icon: string = '📝',
    gameMode: GameMode = 'jeopardy'
  ): Observable<any> {
    if (!name.trim()) {
      throw new Error('Bitte gib der Quiz-Vorlage einen Namen.');
    }
    if (gameMode === 'jeopardy' && categories.length > 10) {
      throw new Error('Ein Quiz darf maximal 10 Kategorien besitzen.');
    }

    const allowedImageRegex = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;
    const allowedAudioRegex = /^data:audio\/(mp3|mpeg);base64,/i;

    // Validate images and audio if present
    categories.forEach((cat) => {
      cat.questions.forEach((q, idx) => {
        const label = gameMode === 'was_letzte_preis'
          ? `Produkt ${idx + 1}`
          : `Kategorie "${cat.name || 'Unbenannt'}" bei ${q.value} $`;
        if (q.image) {
          if (!allowedImageRegex.test(q.image)) {
            throw new Error(`${label} hat ein ungültiges Bildformat (nur PNG, JPEG, WEBP, GIF).`);
          }
          const base64Body = q.image.split(',')[1] || '';
          const approximateSize = base64Body.length * 0.75;
          if (approximateSize > 5 * 1024 * 1024) {
            throw new Error(`${label} hat ein zu großes Bild (max. 5 MB).`);
          }
        }
        if (q.audio) {
          if (!allowedAudioRegex.test(q.audio)) {
            throw new Error(`${label} hat ein ungültiges Audioformat. Nur MP3 erlaubt.`);
          }
          const base64Body = q.audio.split(',')[1] || '';
          const approximateSize = base64Body.length * 0.75;
          if (approximateSize > 10 * 1024 * 1024) {
            throw new Error(`${label} hat eine zu große Audiodatei (max. 10 MB).`);
          }
          if (q.audioStart !== undefined && q.audioEnd !== undefined && q.audioEnd < q.audioStart) {
            throw new Error(`${label} hat einen ungültigen Audio-Zeitbereich.`);
          }
          if (q.audioSpeed !== undefined && (q.audioSpeed < 0.5 || q.audioSpeed > 2.0)) {
            throw new Error(`${label} hat einen ungültigen Geschwindigkeitswert.`);
          }
          if (q.audioPitch !== undefined && (q.audioPitch < -12 || q.audioPitch > 12)) {
            throw new Error(`${label} hat einen ungültigen Tonhöhenwert.`);
          }
          if (q.audioStart !== undefined && q.audioEnd !== undefined && q.audioEnd - q.audioStart > 10.1) {
            throw new Error(`${label} hat einen zu langen Audio-Ausschnitt (max. 10 Sekunden).`);
          }
        }
      });
    });

    const body = { name: name.trim(), categories, isPublic, icon, gameMode };
    const request$ = id
      ? this.http.put<any>(`/api/quizzes/${encodeURIComponent(id)}`, body)
      : this.http.post<any>('/api/quizzes', body);

    return request$.pipe(
      tap(() => {
        this.loadQuizzes();
      })
    );
  }

  getCommunityQuizzes(
    page: number,
    limit: number,
    search: string = '',
    favoritesOnly: boolean = false,
    mode?: GameMode
  ): Observable<{ quizzes: any[], total: number, page: number, limit: number, totalPages: number }> {
    const params: Record<string, string> = {
      page: page.toString(),
      limit: limit.toString(),
      search,
      favoritesOnly: favoritesOnly.toString()
    };
    if (mode) {
      params['mode'] = mode;
    }
    return this.http.get<any>('/api/community-quizzes', { params });
  }

  /**
   * Fetch the full details of a community quiz and save it temporarily
   */
  loadFullCommunityQuiz(id: string): Observable<QuizTemplate> {
    return this.http.get<QuizTemplate>(`/api/community-quizzes/${encodeURIComponent(id)}`).pipe(
      tap((quiz) => {
        this.temporaryCommunityQuizzes.update((quizzes) => {
          if (quizzes.some((q) => q.id === quiz.id)) {
            return quizzes.map((q) => q.id === quiz.id ? quiz : q);
          }
          return [...quizzes, quiz];
        });
      })
    );
  }

  /**
   * Toggle public visibility of a quiz
   */
  toggleQuizPublic(id: string, isPublic: boolean): Observable<any> {
    return this.http.patch<any>(`/api/quizzes/${encodeURIComponent(id)}/public`, { isPublic }).pipe(
      tap(() => {
        this.loadQuizzes();
      })
    );
  }

  /**
   * Toggle favorite status of a quiz for the current user
   */
  toggleFavorite(id: string, isFavorite: boolean): Observable<any> {
    const safeId = encodeURIComponent(id);
    const request$ = isFavorite
      ? this.http.post<any>(`/api/quizzes/${safeId}/favorite`, {})
      : this.http.delete<any>(`/api/quizzes/${safeId}/favorite`);
    return request$;
  }

  /**
   * Delete a custom quiz via Express API. Returns Observable.
   */
  deleteQuiz(id: string): Observable<any> {
    return this.http.delete<any>(`/api/quizzes/${encodeURIComponent(id)}`).pipe(
      tap(() => {
        this.loadQuizzes();
      })
    );
  }

  /**
   * Check if a quiz template is complete (all fields filled).
   * System templates are always complete.
   */
  isQuizComplete(template: QuizTemplate): boolean {
    // System templates (no userEmail) are always complete
    if (!template.userEmail) {
      return true;
    }
    // If backend provided the flag, use it
    if (template.isComplete !== undefined) {
      return template.isComplete;
    }
    // Fallback: check locally
    if (!template.categories || template.categories.length === 0) return false;
    if (template.gameMode === 'was_letzte_preis') {
      const items = template.categories[0]?.questions;
      if (!items || items.length === 0) return false;
      return items.every(item => Boolean(item.text?.trim()) && typeof item.value === 'number' && item.value > 0);
    }
    for (const cat of template.categories) {
      if (!cat.name?.trim()) return false;
      if (!cat.questions || cat.questions.length === 0) return false;
      for (const q of cat.questions) {
        if (!q.text?.trim()) return false;
        if (!q.answer?.trim()) return false;
      }
    }
    return true;
  }
}
