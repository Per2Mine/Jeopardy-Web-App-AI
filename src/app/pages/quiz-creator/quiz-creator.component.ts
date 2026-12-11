import { Component, signal, computed, inject, OnInit, OnDestroy, effect, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, ActivatedRoute } from '@angular/router';
import { ButtonComponent } from '../../shared/components/button/button.component';
import { InputComponent } from '../../shared/components/input/input.component';
import { LogoComponent } from '../../shared/components/logo/logo.component';
import { AuthService } from '../../core/services/auth.service';
import { QuizService, Category, Question, GameMode, ProductSuggestion, PRODUCT_CATEGORIES, PRICE_PLATFORMS, PRICE_CONDITIONS } from '../../core/services/quiz.service';
import { AudioService } from '../../core/services/audio.service';

import { PixelatedImageComponent } from '../../shared/components/pixelated-image/pixelated-image.component';
import { ToggleComponent } from '../../shared/components/toggle/toggle.component';
import { CdkDropList, CdkDrag, CdkDragHandle, CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';

@Component({
  selector: 'app-quiz-creator',
  standalone: true,
  imports: [CommonModule, ButtonComponent, InputComponent, LogoComponent, PixelatedImageComponent, ToggleComponent, CdkDropList, CdkDrag, CdkDragHandle],
  templateUrl: './quiz-creator.component.html',
  styleUrl: './quiz-creator.component.css'
})
export class QuizCreatorComponent implements OnInit, OnDestroy {
  private router = inject(Router);
  private authService = inject(AuthService);
  private quizService = inject(QuizService);
  private route = inject(ActivatedRoute);
  private audioService = inject(AudioService);
  private modalSessionToken = 0;
  private pendingAudioObjectUrl: string | null = null;

  editingId = signal<string | null>(null);
  gameMode = signal<GameMode>('jeopardy');
  quizName = signal('');
  quizIcon = signal('📝');
  showIconSelector = signal(false);
  isPublic = signal(false);
  isSaving = signal(false);
  errorMessage = signal('');
  rowValues = signal<number[]>([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);

  // Was letzte Preis? product items list
  priceItems = signal<Question[]>(this.initPriceItems());
  activePriceIndex = signal<number | null>(null);
  modalPriceValue = signal<string>('');
  modalPriceDescription = signal('');
  modalPricePlatform = signal('Kleinanzeigen');
  modalPriceCondition = signal('Gebraucht');
  modalPriceLocation = signal('');
  modalPriceNegotiable = signal(false);
  modalPriceCategory = signal('');

  // Fixed option lists (dropdowns). A legacy value that is not in the list is appended so it is never lost.
  readonly productCategories: readonly string[] = PRODUCT_CATEGORIES;
  platformOptions = computed(() => this.withCurrent(PRICE_PLATFORMS, this.modalPricePlatform()));
  conditionOptions = computed(() => this.withCurrent(PRICE_CONDITIONS, this.modalPriceCondition()));
  private withCurrent(list: readonly string[], current: string): string[] {
    const c = (current || '').trim();
    return c && !list.includes(c) ? [...list, c] : [...list];
  }

  // Product autocomplete (title field)
  suggestions = signal<ProductSuggestion[]>([]);
  suggestOpen = signal(false);
  suggestLoading = signal(false);
  suggestError = signal('');
  suggestIndex = signal(-1);
  suggestProvider = signal<'ebay' | 'demo' | null>(null);
  suggestApplied = signal('');
  suggestImageLoading = signal(false);
  private suggestTimer: any = null;
  private suggestSeq = 0;

  selectableIcons = [
    '📝', '🏷️', '💎', '🛍️', '🎵', '🎮', '🎬', '⚽', '🌍', '🧠', '🔬', '🎨', '🚀',
    '🍿', '🍔', '🐾', '💻', '💡', '📚', '🎖️', '🦸', '🎭', '🔮',
    '🎉', '🔥', '🏆', '🧩', '🎸', '📷', '✈️', '🍕', '🍻', '🪐'
  ];

  // Categories, dynamically editable
  categories = signal<Category[]>(this.initCategories());
  numQuestions = signal(5);
  totalQuestionsCount = computed(() => this.categories().length * this.numQuestions());

  // Modal Editing State
  activeCell = signal<{ cIndex: number; qIndex: number } | null>(null);
  modalQuestionText = signal('');
  modalAnswerText = signal('');
  modalTextError = signal<string | null>(null);
  modalImage = signal<string | null>(null);
  imageError = signal<string | null>(null);
  modalPixelate = signal(false);
  modalPixelateStrength = signal(80);
  modalReducePixelation = signal(false);
  modalReduceAmount = signal(5);
  modalZoom = signal(1.0);
  modalRotation = signal(0);

  // Modal Audio State
  modalAudio = signal<string | null>(null);
  modalAudioStart = signal<number>(0);
  modalAudioEnd = signal<number>(10);
  modalAudioSpeed = signal<number>(1.0);
  modalAudioPitch = signal<number>(0);
  modalAudioDuration = signal<number>(0);
  audioError = signal<string | null>(null);
  modalAudioPlaying = signal<boolean>(false);

  constructor() {
    // Automatically turn off public visibility if quiz becomes incomplete (e.g., adding a row/category)
    effect(() => {
      if (this.isPublic() && !this.isQuizCompleteLocal()) {
        this.isPublic.set(false);
      }
    });
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    if (this.showIconSelector()) {
      this.showIconSelector.set(false);
    } else if (this.activePriceIndex() !== null) {
      this.closePriceItemModal();
    } else if (this.activeCell()) {
      this.closeEditModal();
    }
  }

  async ngOnInit() {
    const id = this.route.snapshot.queryParamMap.get('id');
    const modeParam = this.route.snapshot.queryParamMap.get('mode');
    if (!id) {
      if (modeParam === 'was_letzte_preis') {
        this.gameMode.set('was_letzte_preis');
        this.quizIcon.set('🏷️');
      }
      return;
    }

    await this.authService.whenReady();
    await this.quizService.whenQuizzesLoaded();

    const email = this.authService.currentUser()?.email;
    if (email) {
      const template = this.quizService.getTemplateById(id, email);
      if (template && template.userEmail === email) {
        this.editingId.set(id);
        this.gameMode.set(template.gameMode || 'jeopardy');
        this.quizName.set(template.name);
        this.quizIcon.set(template.icon || (template.gameMode === 'was_letzte_preis' ? '🏷️' : '📝'));

        if (template.gameMode === 'was_letzte_preis') {
          const copiedItems = JSON.parse(JSON.stringify(template.categories[0]?.questions || [])) as Question[];
          this.priceItems.set(copiedItems.length > 0 ? copiedItems : this.initPriceItems());
          this.isPublic.set(template.isPublic || false);
          return;
        }
        
        const count = template.categories[0]?.questions?.length || 5;
        this.numQuestions.set(count);
        
        if (template.categories[0]?.questions) {
          const existingVals = template.categories[0].questions.map(q => q.value);
          const fullVals = [...existingVals];
          for (let i = fullVals.length; i < 10; i++) {
            fullVals.push((i + 1) * 100);
          }
          this.rowValues.set(fullVals);
        }

        // Deep copy the categories so edits do not modify original state until saved
        const copiedCategories = JSON.parse(JSON.stringify(template.categories)) as Category[];
        this.categories.set(copiedCategories);
        this.isPublic.set(template.isPublic || false);
      } else {
        this.router.navigate(['/']);
      }
    } else {
      this.router.navigate(['/']);
    }
  }

  ngOnDestroy() {
    if (this.suggestTimer) clearTimeout(this.suggestTimer);
    this.modalSessionToken++;
    this.audioService.stopPreview();
    if (this.pendingAudioObjectUrl) {
      URL.revokeObjectURL(this.pendingAudioObjectUrl);
      this.pendingAudioObjectUrl = null;
    }
  }

  onNumQuestionsChange(count: number) {
    this.numQuestions.set(count);
    
    this.categories.update(cats => {
      return cats.map(cat => {
        const currentQs = cat.questions;
        if (currentQs.length < count) {
          const newQs = [...currentQs];
          for (let i = newQs.length; i < count; i++) {
            newQs.push({
              text: '',
              answer: '',
              value: this.rowValues()[i] || (i + 1) * 100
            });
          }
          return {
            ...cat,
            questions: newQs
          };
        }
        return cat;
      });
    });
  }

  addCategory() {
    this.errorMessage.set('');
    if (this.categories().length >= 10) {
      this.errorMessage.set('Maximale Anzahl von 10 Kategorien erreicht.');
      return;
    }

    const maxQsInMemory = this.categories()[0]?.questions?.length || this.numQuestions();
    const newQs: Question[] = Array.from({ length: maxQsInMemory }, (_, i) => ({
      text: '',
      answer: '',
      value: this.rowValues()[i] || (i + 1) * 100
    }));

    this.categories.update(cats => [
      ...cats,
      {
        name: '',
        questions: newQs
      }
    ]);
  }

  removeCategory(index: number) {
    this.errorMessage.set('');
    if (this.categories().length <= 1) {
      this.errorMessage.set('Ein Quiz muss mindestens 1 Kategorie besitzen.');
      return;
    }

    this.categories.update(cats => cats.filter((_, i) => i !== index));
  }

  updateRowValue(qIndex: number, newValue: number) {
    if (isNaN(newValue)) return;
    let clampedValue = newValue;
    if (clampedValue < 0) clampedValue = 0;
    if (clampedValue > 10000) clampedValue = 10000;

    this.rowValues.update(vals => {
      const copy = [...vals];
      copy[qIndex] = clampedValue;
      return copy;
    });
    this.categories.update(cats => cats.map(cat => {
      const updatedQs = [...cat.questions];
      if (updatedQs[qIndex]) {
        updatedQs[qIndex] = {
          ...updatedQs[qIndex],
          value: clampedValue
        };
      }
      return {
        ...cat,
        questions: updatedQs
      };
    }));
  }

  private initCategories(): Category[] {
    const cats: Category[] = [];
    for (let c = 0; c < 5; c++) {
      const questions: Question[] = Array.from({ length: 10 }, (_, i) => ({
        text: '',
        answer: '',
        value: this.rowValues()[i]
      }));
      cats.push({
        name: '',
        questions
      });
    }
    return cats;
  }

  // Check if a specific cell is filled (has both question and answer)
  isCellFilled(cIndex: number, qIndex: number): boolean {
    const q = this.categories()[cIndex].questions[qIndex];
    return q.text.trim().length > 0 && q.answer.trim().length > 0;
  }

  // Get total filled cells count
  getFilledCellsCount(): number {
    let count = 0;
    const limit = this.numQuestions();
    this.categories().forEach(cat => {
      cat.questions.slice(0, limit).forEach(q => {
        if (q.text.trim() && q.answer.trim()) {
          count++;
        }
      });
    });
    return count;
  }

  openEditModal(cIndex: number, qIndex: number) {
    this.modalSessionToken++;
    const sessionToken = this.modalSessionToken;
    const q = this.categories()[cIndex].questions[qIndex];
    this.activeCell.set({ cIndex, qIndex });
    this.modalQuestionText.set(q.text);
    this.modalAnswerText.set(q.answer);
    this.modalTextError.set(null);
    this.modalImage.set(q.image || null);
    this.modalPixelate.set(q.pixelate || false);
    this.modalPixelateStrength.set(q.pixelateStrength ?? 80);
    this.modalReducePixelation.set(q.reducePixelationOnWrong || false);
    this.modalReduceAmount.set(q.reducePixelationAmount || 5);
    this.modalZoom.set(q.zoom || 1.0);
    this.modalRotation.set(q.rotation || 0);
    this.imageError.set(null);

    // Audio state
    this.modalAudio.set(q.audio || null);
    this.modalAudioStart.set(q.audioStart || 0);
    this.modalAudioEnd.set(q.audioEnd || 10);
    this.modalAudioSpeed.set(q.audioSpeed || 1.0);
    this.modalAudioPitch.set(q.audioPitch || 0);
    this.modalAudioDuration.set(0);
    this.audioError.set(null);
    this.modalAudioPlaying.set(false);

    if (q.audio) {
      const audio = new Audio(q.audio);
      audio.addEventListener('loadedmetadata', () => {
        if (this.modalSessionToken !== sessionToken) return;
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        this.modalAudioDuration.set(dur);
        if (dur > 0 && this.modalAudioEnd() > dur) {
          this.modalAudioEnd.set(dur);
        }
      });
    }
  }

  saveActiveCell() {
    const cell = this.activeCell();
    if (!cell) return;

    this.modalTextError.set(null);
    this.audioError.set(null);

    const qText = this.modalQuestionText().trim();
    const aText = this.modalAnswerText().trim();

    if (qText.length > 160) {
      this.modalTextError.set('Der Frage-Text darf maximal 160 Zeichen lang sein.');
      return;
    }
    if (aText.length > 100) {
      this.modalTextError.set('Der Antwort-Text darf maximal 100 Zeichen lang sein.');
      return;
    }

    if (this.modalAudio()) {
      const duration = this.modalAudioEnd() - this.modalAudioStart();
      if (duration <= 0) {
        this.audioError.set('Die Endzeit muss größer als die Startzeit sein.');
        return;
      }
      if (duration > 10.1) {
        this.audioError.set('Der ausgewählte Ausschnitt darf maximal 10 Sekunden lang sein (aktuell: ' + duration.toFixed(1) + 's).');
        return;
      }
    }

    this.stopModalAudioPreview();

    this.categories.update(cats => {
      const newCats = [...cats];
      const targetCat = newCats[cell.cIndex];
      const updatedQuestions = [...targetCat.questions];
      updatedQuestions[cell.qIndex] = {
        ...updatedQuestions[cell.qIndex],
        text: qText,
        answer: aText,
        image: this.modalImage() || undefined,
        pixelate: this.modalPixelate(),
        pixelateStrength: this.modalPixelateStrength(),
        reducePixelationOnWrong: this.modalReducePixelation(),
        reducePixelationAmount: this.modalReduceAmount(),
        zoom: this.modalZoom(),
        rotation: this.modalRotation(),
        
        // Save Audio state
        audio: this.modalAudio() || undefined,
        audioStart: this.modalAudio() ? this.modalAudioStart() : undefined,
        audioEnd: this.modalAudio() ? this.modalAudioEnd() : undefined,
        audioSpeed: this.modalAudio() ? this.modalAudioSpeed() : undefined,
        audioPitch: this.modalAudio() ? this.modalAudioPitch() : undefined
      };
      newCats[cell.cIndex] = {
        ...targetCat,
        questions: updatedQuestions
      };
      return newCats;
    });

    this.modalSessionToken++;
    this.activeCell.set(null);
  }

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      const sessionToken = this.modalSessionToken;

      // Validate format
      const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];
      if (!allowedTypes.includes(file.type)) {
        this.imageError.set('Ungültiges Dateiformat. Bitte verwende PNG, JPEG, WEBP oder GIF.');
        return;
      }

      // Validate size (5 MB limit)
      const maxSize = 5 * 1024 * 1024;
      if (file.size > maxSize) {
        this.imageError.set('Die Bilddatei ist zu groß. Maximale Größe ist 5 MB.');
        return;
      }

      this.imageError.set(null);

      const reader = new FileReader();
      reader.onload = () => {
        if (this.modalSessionToken !== sessionToken) return;
        this.modalImage.set(reader.result as string);
      };
      reader.onerror = () => {
        if (this.modalSessionToken !== sessionToken) return;
        this.imageError.set('Fehler beim Lesen der Datei.');
      };
      reader.readAsDataURL(file);
    }
  }

  removeModalImage() {
    this.modalImage.set(null);
    this.modalPixelate.set(false);
    this.modalPixelateStrength.set(80);
    this.modalReducePixelation.set(false);
    this.modalReduceAmount.set(5);
    this.modalZoom.set(1.0);
    this.modalRotation.set(0);
    this.imageError.set(null);
  }

  onAudioFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      const sessionToken = this.modalSessionToken;

      // Validate format (MP3 only)
      if (file.type !== 'audio/mp3' && file.type !== 'audio/mpeg') {
        this.audioError.set('Ungültiges Audio-Dateiformat. Bitte verwende nur MP3.');
        return;
      }

      // Validate size (10 MB limit)
      const maxSize = 10 * 1024 * 1024;
      if (file.size > maxSize) {
        this.audioError.set('Die Audiodatei ist zu groß. Maximale Größe ist 10 MB.');
        return;
      }

      if (this.pendingAudioObjectUrl) {
        URL.revokeObjectURL(this.pendingAudioObjectUrl);
        this.pendingAudioObjectUrl = null;
      }

      const objectUrl = URL.createObjectURL(file);
      this.pendingAudioObjectUrl = objectUrl;
      const audio = new Audio();
      audio.src = objectUrl;

      const cleanupUrl = () => {
        URL.revokeObjectURL(objectUrl);
        if (this.pendingAudioObjectUrl === objectUrl) {
          this.pendingAudioObjectUrl = null;
        }
      };

      audio.addEventListener('loadedmetadata', () => {
        if (this.modalSessionToken !== sessionToken) {
          cleanupUrl();
          return;
        }
        this.audioError.set(null);
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        const reader = new FileReader();
        reader.onload = () => {
          cleanupUrl();
          if (this.modalSessionToken !== sessionToken) return;
          this.modalAudio.set(reader.result as string);
          this.modalAudioStart.set(0);
          this.modalAudioEnd.set(Math.min(10, dur || 10));
          this.modalAudioDuration.set(dur);
          this.modalAudioSpeed.set(1.0);
          this.modalAudioPitch.set(0);
        };
        reader.onerror = () => {
          cleanupUrl();
          if (this.modalSessionToken !== sessionToken) return;
          this.audioError.set('Fehler beim Lesen der Datei.');
        };
        reader.readAsDataURL(file);
      });
      audio.addEventListener('error', () => {
        cleanupUrl();
        if (this.modalSessionToken !== sessionToken) return;
        this.audioError.set('Fehler beim Analysieren der Audiodatei. Eventuell ist die Datei beschädigt.');
      });
    }
  }

  removeModalAudio() {
    this.stopModalAudioPreview();
    this.modalAudio.set(null);
    this.modalAudioStart.set(0);
    this.modalAudioEnd.set(10);
    this.modalAudioSpeed.set(1.0);
    this.modalAudioPitch.set(0);
    this.modalAudioDuration.set(0);
    this.audioError.set(null);
  }

  toggleModalAudioPreview() {
    if (this.modalAudioPlaying()) {
      this.stopModalAudioPreview();
    } else {
      this.startModalAudioPreview();
    }
  }

  startModalAudioPreview() {
    if (!this.modalAudio()) return;
    this.stopModalAudioPreview();

    this.modalAudioPlaying.set(true);
    this.audioService.playPreview(
      this.modalAudio()!,
      this.modalAudioStart(),
      this.modalAudioEnd(),
      this.modalAudioSpeed(),
      this.modalAudioPitch(),
      () => {
        this.modalAudioPlaying.set(false);
      }
    );
  }

  stopModalAudioPreview() {
    this.audioService.stopPreview();
    this.modalAudioPlaying.set(false);
  }

  onAudioStartChange(val: number) {
    this.stopModalAudioPreview();
    if (val >= this.modalAudioEnd()) {
      this.modalAudioStart.set(Math.max(0, this.modalAudioEnd() - 0.1));
    } else {
      this.modalAudioStart.set(val);
    }
  }

  onAudioEndChange(val: number) {
    this.stopModalAudioPreview();
    const maxDur = this.modalAudioDuration();
    if (val <= this.modalAudioStart()) {
      const nextEnd = this.modalAudioStart() + 0.1;
      this.modalAudioEnd.set(maxDur > 0 ? Math.min(maxDur, nextEnd) : nextEnd);
    } else {
      this.modalAudioEnd.set(val);
    }
  }

  onAudioSpeedChange(val: number) {
    this.stopModalAudioPreview();
    this.modalAudioSpeed.set(val);
  }

  onAudioPitchChange(val: number) {
    this.stopModalAudioPreview();
    this.modalAudioPitch.set(val);
  }

  closeEditModal() {
    this.modalSessionToken++;
    this.stopModalAudioPreview();
    this.activeCell.set(null);
  }

  onCategoryNameChange(cIndex: number, value: string) {
    const truncated = value ? value.substring(0, 30) : '';
    this.categories.update(cats => {
      const newCats = [...cats];
      newCats[cIndex] = {
        ...newCats[cIndex],
        name: truncated
      };
      return newCats;
    });
  }

  onSaveQuiz() {
    if (this.isSaving()) return;
    this.errorMessage.set('');

    const email = this.authService.currentUser()?.email;
    if (!email) {
      this.errorMessage.set('Du musst angemeldet sein, um ein Quiz zu erstellen.');
      return;
    }

    if (this.isPublic() && !this.isQuizCompleteLocal()) {
      this.errorMessage.set('Ein unvollständiges Quiz kann nicht öffentlich geschaltet werden.');
      return;
    }

    const activeNum = this.numQuestions();
    const finalCategories = this.categories().map(cat => ({
      ...cat,
      questions: cat.questions.slice(0, activeNum)
    }));

    // Strict validation of all fields before saving
    const qName = this.quizName() ? this.quizName().trim() : '';
    if (!qName) {
      this.errorMessage.set('Bitte gib der Quiz-Vorlage einen Namen.');
      return;
    }
    if (qName.length > 30) {
      this.errorMessage.set('Der Quiz-Name darf maximal 30 Zeichen lang sein.');
      return;
    }

    if (this.gameMode() === 'was_letzte_preis') {
      const items = this.priceItems();
      if (items.length === 0) {
        this.errorMessage.set('Ein „Was letzte Preis?“-Set muss mindestens 1 Produkt enthalten.');
        return;
      }
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx];
        if (item.text && item.text.trim().length > 160) {
          this.errorMessage.set(`Der Produkttitel bei Produkt ${idx + 1} darf maximal 160 Zeichen lang sein.`);
          return;
        }
        if (item.description && item.description.trim().length > 1000) {
          this.errorMessage.set(`Die Beschreibung bei Produkt ${idx + 1} darf maximal 1000 Zeichen lang sein.`);
          return;
        }
        if (item.answer && item.answer.trim().length > 150) {
          this.errorMessage.set(`Die Notiz bei Produkt ${idx + 1} darf maximal 150 Zeichen lang sein.`);
          return;
        }
      }

      const wrappedCategories: Category[] = [{ name: 'Produkte', questions: items }];
      this.isSaving.set(true);
      try {
        this.quizService.saveQuiz(
          qName,
          wrappedCategories,
          email,
          this.editingId() || undefined,
          this.isPublic(),
          this.quizIcon(),
          'was_letzte_preis'
        ).subscribe({
          next: () => {
            this.isSaving.set(false);
            this.router.navigate(['/']);
          },
          error: (err: any) => {
            this.isSaving.set(false);
            this.errorMessage.set(err.error?.error || err.message || 'Speichern fehlgeschlagen.');
          }
        });
      } catch (err: any) {
        this.isSaving.set(false);
        this.errorMessage.set(err.message || 'Speichern fehlgeschlagen.');
      }
      return;
    }

    for (let cIndex = 0; cIndex < finalCategories.length; cIndex++) {
      const cat = finalCategories[cIndex];
      const catName = cat.name ? cat.name.trim() : '';
      if (catName.length > 30) {
        this.errorMessage.set(`Der Name für Kategorie ${cIndex + 1} darf maximal 30 Zeichen lang sein.`);
        return;
      }
      for (let qIndex = 0; qIndex < cat.questions.length; qIndex++) {
        const q = cat.questions[qIndex];
        const qVal = q.value ?? ((qIndex + 1) * 100);
        if (q.text && q.text.trim().length > 160) {
          this.errorMessage.set(`Der Frage-Text in Kategorie "${catName || cIndex + 1}" (${qVal} $) darf maximal 160 Zeichen lang sein.`);
          return;
        }
        if (q.answer && q.answer.trim().length > 100) {
          this.errorMessage.set(`Der Antwort-Text in Kategorie "${catName || cIndex + 1}" (${qVal} $) darf maximal 100 Zeichen lang sein.`);
          return;
        }
      }
    }

    this.isSaving.set(true);
    try {
      this.quizService.saveQuiz(qName, finalCategories, email, this.editingId() || undefined, this.isPublic(), this.quizIcon()).subscribe({
        next: () => {
          this.isSaving.set(false);
          this.router.navigate(['/']);
        },
        error: (err: any) => {
          this.isSaving.set(false);
          this.errorMessage.set(err.error?.error || err.message || 'Speichern fehlgeschlagen.');
        }
      });
    } catch (err: any) {
      this.isSaving.set(false);
      this.errorMessage.set(err.message || 'Speichern fehlgeschlagen.');
    }
  }

  isQuizCompleteLocal(): boolean {
    if (this.gameMode() === 'was_letzte_preis') {
      const items = this.priceItems();
      if (!items || items.length === 0) return false;
      return items.every(item => Boolean(item.text?.trim()) && typeof item.value === 'number' && Number.isFinite(item.value) && item.value > 0);
    }
    const activeNum = this.numQuestions();
    const cats = this.categories();
    if (!cats || cats.length === 0) return false;
    for (const cat of cats) {
      if (!cat.name?.trim()) return false;
      if (!cat.questions || cat.questions.length < activeNum) return false;
      for (let i = 0; i < activeNum; i++) {
        const q = cat.questions[i];
        if (!q || !q.text?.trim() || !q.answer?.trim()) return false;
      }
    }
    return true;
  }

  // --- WAS LETZTE PREIS? EDITOR HELPERS ---

  private initPriceItems(): Question[] {
    return Array.from({ length: 3 }, () => ({
      text: '',
      answer: '',
      value: 0,
      description: '',
      platform: 'Kleinanzeigen',
      condition: 'Gebraucht',
      location: '',
      isNegotiable: false
    }));
  }

  switchCreatorMode(mode: GameMode) {
    if (this.editingId() || this.gameMode() === mode) return;
    this.gameMode.set(mode);
    this.errorMessage.set('');
    this.isPublic.set(false);
    if (mode === 'was_letzte_preis' && this.quizIcon() === '📝') {
      this.quizIcon.set('🏷️');
    } else if (mode === 'jeopardy' && this.quizIcon() === '🏷️') {
      this.quizIcon.set('📝');
    }
  }

  isPriceItemFilled(item: Question): boolean {
    return Boolean(item.text?.trim()) && typeof item.value === 'number' && Number.isFinite(item.value) && item.value > 0;
  }

  getFilledPriceItemsCount(): number {
    return this.priceItems().filter(item => this.isPriceItemFilled(item)).length;
  }

  addPriceItem() {
    this.errorMessage.set('');
    if (this.priceItems().length >= 30) {
      this.errorMessage.set('Ein „Was letzte Preis?“-Set darf maximal 30 Produkte enthalten.');
      return;
    }
    this.priceItems.update(items => [
      ...items,
      {
        text: '',
        answer: '',
        value: 0,
        description: '',
        platform: 'Kleinanzeigen',
        condition: 'Gebraucht',
        location: '',
        isNegotiable: false
      }
    ]);
  }

  removePriceItem(index: number, event?: Event) {
    if (event) event.stopPropagation();
    this.errorMessage.set('');
    if (this.priceItems().length <= 1) {
      this.errorMessage.set('Das Set muss mindestens 1 Produkt enthalten.');
      return;
    }
    this.priceItems.update(items => items.filter((_, i) => i !== index));
  }

  onDropPriceItems(event: CdkDragDrop<Question[]>) {
    this.priceItems.update(items => {
      const copy = [...items];
      moveItemInArray(copy, event.previousIndex, event.currentIndex);
      return copy;
    });
  }

  // --- Product autocomplete ---

  onPriceTitleChange(value: string) {
    this.modalQuestionText.set(value);
    this.suggestApplied.set('');
    this.suggestError.set('');
    if (this.suggestTimer) clearTimeout(this.suggestTimer);
    const q = value.trim();
    if (q.length < 3) {
      this.suggestSeq++;
      this.suggestions.set([]);
      this.suggestOpen.set(false);
      this.suggestLoading.set(false);
      return;
    }
    this.suggestLoading.set(true);
    this.suggestTimer = setTimeout(() => this.runProductSearch(q), 300);
  }

  private runProductSearch(q: string) {
    const seq = ++this.suggestSeq;
    this.quizService.searchProducts(q).subscribe({
      next: res => {
        if (seq !== this.suggestSeq) return; // a newer keystroke superseded this request
        this.suggestLoading.set(false);
        this.suggestProvider.set(res.provider);
        this.suggestions.set(res.items || []);
        this.suggestIndex.set(-1);
        this.suggestOpen.set(res.enabled && (res.items || []).length > 0);
        if (!res.enabled) {
          this.suggestError.set('Produktsuche ist nicht eingerichtet (eBay-API-Keys fehlen). Du kannst alles manuell eingeben.');
        }
      },
      error: err => {
        if (seq !== this.suggestSeq) return;
        this.suggestLoading.set(false);
        this.suggestOpen.set(false);
        this.suggestError.set(err?.error?.error || 'Produktsuche aktuell nicht erreichbar. Du kannst alles manuell eingeben.');
      }
    });
  }

  closeSuggestions() {
    this.suggestOpen.set(false);
    this.suggestIndex.set(-1);
  }

  onSuggestFocusOut(event: FocusEvent, container: HTMLElement) {
    if (!container.contains(event.relatedTarget as Node | null)) this.closeSuggestions();
  }

  onSuggestKeydown(event: KeyboardEvent) {
    const list = this.suggestions();
    if (!this.suggestOpen() || list.length === 0) {
      if (event.key === 'ArrowDown' && list.length > 0) {
        this.suggestOpen.set(true);
        this.suggestIndex.set(0);
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      this.suggestIndex.update(i => (i + 1) % list.length);
      event.preventDefault();
    } else if (event.key === 'ArrowUp') {
      this.suggestIndex.update(i => (i <= 0 ? list.length - 1 : i - 1));
      event.preventDefault();
    } else if (event.key === 'Enter' && this.suggestIndex() >= 0) {
      this.pickSuggestion(list[this.suggestIndex()]);
      event.preventDefault();
    } else if (event.key === 'Escape') {
      this.closeSuggestions();
      event.stopPropagation(); // do not close the whole modal
      event.preventDefault();
    }
  }

  pickSuggestion(s: ProductSuggestion) {
    if (this.suggestTimer) clearTimeout(this.suggestTimer);
    this.suggestSeq++;
    this.closeSuggestions();
    this.suggestLoading.set(false);

    this.modalQuestionText.set(s.title);
    if (s.price !== null && s.price > 0) this.modalPriceValue.set(String(s.price));
    if (s.condition) this.modalPriceCondition.set(s.condition);
    if (s.category && this.productCategories.includes(s.category)) this.modalPriceCategory.set(s.category);
    if (s.location) this.modalPriceLocation.set(s.location);
    if (s.platform) this.modalPricePlatform.set(s.platform);
    this.modalTextError.set(null);
    this.suggestApplied.set(s.source === 'demo'
      ? 'Demo-Vorschlag übernommen – prüfe und passe die Felder an.'
      : 'Vorschlag übernommen – prüfe und passe die Felder an. Der Preis ist ein Marktpreis und nicht zwingend der richtige Wert.');

    if (s.imageUrl) {
      const token = this.modalSessionToken;
      this.suggestImageLoading.set(true);
      this.imageError.set(null);
      this.quizService.fetchProductImage(s.imageUrl).subscribe({
        next: res => {
          this.suggestImageLoading.set(false);
          if (token !== this.modalSessionToken) return; // modal was closed/reopened meanwhile
          this.modalImage.set(res.dataUrl);
        },
        error: () => {
          this.suggestImageLoading.set(false);
          if (token !== this.modalSessionToken) return;
          this.imageError.set('Das Produktbild konnte nicht übernommen werden. Du kannst selbst eines hochladen.');
        }
      });
    }
  }

  openPriceItemModal(index: number) {
    this.modalSessionToken++;
    this.suggestSeq++;
    this.suggestions.set([]);
    this.closeSuggestions();
    this.suggestError.set('');
    this.suggestApplied.set('');
    this.suggestImageLoading.set(false);
    const item = this.priceItems()[index];
    if (!item) return;

    this.activePriceIndex.set(index);
    this.modalQuestionText.set(item.text || '');
    this.modalAnswerText.set(item.answer || '');
    this.modalPriceValue.set(item.value > 0 ? String(item.value) : '');
    this.modalPriceDescription.set(item.description || '');
    this.modalPricePlatform.set(item.platform || 'Kleinanzeigen');
    this.modalPriceCondition.set(item.condition || 'Gebraucht');
    this.modalPriceLocation.set(item.location || '');
    this.modalPriceNegotiable.set(Boolean(item.isNegotiable));
    this.modalPriceCategory.set(item.category || '');
    this.modalTextError.set(null);

    this.modalImage.set(item.image || null);
    this.modalPixelate.set(item.pixelate || false);
    this.modalPixelateStrength.set(item.pixelateStrength ?? 80);
    this.modalZoom.set(item.zoom || 1.0);
    this.modalRotation.set(item.rotation || 0);
    this.imageError.set(null);
  }

  closePriceItemModal() {
    this.modalSessionToken++;
    this.suggestSeq++;
    if (this.suggestTimer) clearTimeout(this.suggestTimer);
    this.closeSuggestions();
    this.activePriceIndex.set(null);
  }

  savePriceItemModal() {
    const idx = this.activePriceIndex();
    if (idx === null) return;

    this.modalTextError.set(null);
    const title = this.modalQuestionText().trim();
    const note = this.modalAnswerText().trim();
    const desc = this.modalPriceDescription().trim();
    const parsedPrice = parseFloat(String(this.modalPriceValue()).replace(',', '.'));

    if (title.length > 160) {
      this.modalTextError.set('Der Produkttitel darf maximal 160 Zeichen lang sein.');
      return;
    }
    if (desc.length > 1000) {
      this.modalTextError.set('Die Beschreibung darf maximal 1000 Zeichen lang sein.');
      return;
    }
    if (note.length > 150) {
      this.modalTextError.set('Die Auflösungs-Notiz darf maximal 150 Zeichen lang sein.');
      return;
    }
    if (this.modalPriceValue().trim() !== '' && (!Number.isFinite(parsedPrice) || parsedPrice < 0 || parsedPrice > 10000000)) {
      this.modalTextError.set('Bitte gib einen gültigen Preis zwischen 0 € und 10.000.000 € ein.');
      return;
    }

    const finalPrice = Number.isFinite(parsedPrice) && parsedPrice > 0
      ? Math.round(parsedPrice * 100) / 100
      : 0;

    this.priceItems.update(items => {
      const next = [...items];
      next[idx] = {
        ...next[idx],
        text: title,
        value: finalPrice,
        description: desc || undefined,
        platform: this.modalPricePlatform().trim() || undefined,
        condition: this.modalPriceCondition().trim() || undefined,
        category: this.productCategories.includes(this.modalPriceCategory()) ? this.modalPriceCategory() : undefined,
        location: this.modalPriceLocation().trim() || undefined,
        isNegotiable: this.modalPriceNegotiable(),
        answer: note,
        image: this.modalImage() || undefined,
        pixelate: this.modalPixelate(),
        pixelateStrength: this.modalPixelateStrength(),
        zoom: this.modalZoom(),
        rotation: this.modalRotation()
      };
      return next;
    });

    this.modalSessionToken++;
    this.activePriceIndex.set(null);
  }

  formatEur(value: number): string {
    return (value || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  }

  onDragHandlePointerDown(event: PointerEvent) {
    const handle = event.currentTarget as HTMLElement;
    const card = handle.closest('.cdk-drag') as HTMLElement;
    if (card) {
      const rect = card.getBoundingClientRect();
      document.documentElement.style.setProperty('--dragged-width', `${rect.width}px`);
      document.documentElement.style.setProperty('--dragged-height', `${rect.height}px`);
    }
  }

  onDropCdk(event: CdkDragDrop<Category[]>) {
    this.categories.update(cats => {
      const updated = [...cats];
      moveItemInArray(updated, event.previousIndex, event.currentIndex);
      return updated;
    });
  }

  onCancel() {
    this.router.navigate(['/']);
  }
}
