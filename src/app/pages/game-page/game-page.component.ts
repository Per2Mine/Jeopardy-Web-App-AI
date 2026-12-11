import { Component, inject, computed, OnInit, OnDestroy, effect, signal, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { P2pService, Player, GameState, GameEvent, AuctionState, AuctionLot } from '../../core/services/p2p.service';
import { ButtonComponent } from '../../shared/components/button/button.component';
import { LogoComponent } from '../../shared/components/logo/logo.component';

import { Category, Question } from '../../core/services/quiz.service';
import { AvatarComponent } from '../../shared/components/avatar/avatar.component';
import { AudioSettingsComponent } from '../../shared/components/audio-settings/audio-settings.component';
import { AudioService } from '../../core/services/audio.service';

interface TeamScoreInfo {
  id: number;
  name: string;
  score: number;
  players: Player[];
}

import { PixelatedImageComponent } from '../../shared/components/pixelated-image/pixelated-image.component';

@Component({
  selector: 'app-game-page',
  standalone: true,
  imports: [CommonModule, ButtonComponent, LogoComponent, AvatarComponent, AudioSettingsComponent, PixelatedImageComponent],
  templateUrl: './game-page.component.html',
  styleUrl: './game-page.component.css'
})
export class GamePageComponent implements OnInit, OnDestroy {
  p2pService = inject(P2pService);
  audioService = inject(AudioService);
  private http = inject(HttpClient);
  private router = inject(Router);
  private turnOverlayTimer: ReturnType<typeof setTimeout> | null = null;
  private fetchedLotMediaIds = new Set<string>();

  showTurnOverlay = signal(false);
  turnOverlayName = signal('');
  turnOverlayColor = signal('#f1b814');
  turnOverlayAvatar = signal('');
  showCancelGameModal = signal(false);

  // Was letzte Preis? UI states
  priceGuessInput = signal<string>('');
  submittedRoundIndex = signal<number | null>(null);
  lastSubmittedGuess = signal<number | null>(null);
  priceInputError = signal<string>('');
  customBidInput = signal<string>('');
  lotMediaImages = signal<Record<string, string>>({});

  // Decorative confetti particles for the summary podium screen
  readonly confettiPieces = [
    { left: 6, delay: 0, duration: 4.2, color: '#f1b814', size: 8 },
    { left: 14, delay: 0.6, duration: 4.8, color: '#38bdf8', size: 7 },
    { left: 22, delay: 1.2, duration: 4.1, color: '#fbbf24', size: 9 },
    { left: 31, delay: 0.3, duration: 5.0, color: '#34d399', size: 7 },
    { left: 40, delay: 1.5, duration: 4.4, color: '#f472b6', size: 8 },
    { left: 49, delay: 0.2, duration: 4.6, color: '#f1b814', size: 9 },
    { left: 58, delay: 1.0, duration: 4.3, color: '#60a5fa', size: 7 },
    { left: 67, delay: 0.5, duration: 4.9, color: '#fcd34d', size: 8 },
    { left: 76, delay: 1.4, duration: 4.2, color: '#34d399', size: 7 },
    { left: 84, delay: 0.8, duration: 4.7, color: '#fb7185', size: 8 },
    { left: 92, delay: 0.1, duration: 4.5, color: '#f1b814', size: 9 }
  ];

  constructor() {
    effect(() => {
      const state = this.p2pService.connectionState();
      if (state === 'disconnected' || state === 'error') {
        this.router.navigate(['/']);
      }
    });

    effect(() => {
      const phase = this.p2pService.gameState().phase;
      if (phase === 'LOBBY') {
        this.router.navigate(['/']);
      }
    });

    // Track active selector change to show custom fly-through animation
    let lastActiveSelector: string | null = null;
    effect(() => {
      const state = this.p2pService.gameState();
      if (state && state.phase === 'BOARD' && state.activeSelectorId) {
        if (lastActiveSelector !== state.activeSelectorId) {
          this.triggerTurnChangeAnimation(state.activeSelectorId);
        }
        lastActiveSelector = state.activeSelectorId;
      } else {
        lastActiveSelector = null;
      }
    });

    // Reset local price guess & custom bid inputs whenever a new Was letzte Preis round begins
    let lastPriceRoundIdx: number | null = null;
    effect(() => {
      const state = this.p2pService.gameState();
      if (state?.gameMode === 'was_letzte_preis' && state.priceGame) {
        const idx = state.priceGame.currentRoundIndex;
        if (lastPriceRoundIdx !== idx) {
          lastPriceRoundIdx = idx;
          this.priceGuessInput.set('');
          this.priceInputError.set('');
          this.lastSubmittedGuess.set(null);
          this.submittedRoundIndex.set(null);
          this.customBidInput.set('');
        }
      } else {
        lastPriceRoundIdx = null;
      }
    });

    // Trigger auction audio cues & hydrate lot media images during AUCTION_REVEAL
    let lastPriceRoundForAudio: number | null = null;
    let lastBidCountForAudio: number | null = null;
    let lastCountdownStageForAudio: number | null = null;
    let lastPriceSubPhaseForAudio: string | null = null;
    let lastRevealIndexForAudio: number | null = null;
    effect(() => {
      const state = this.p2pService.gameState();
      if (state?.gameMode !== 'was_letzte_preis' || !state.priceGame) {
        lastPriceRoundForAudio = null;
        lastBidCountForAudio = null;
        lastCountdownStageForAudio = null;
        lastPriceSubPhaseForAudio = null;
        lastRevealIndexForAudio = null;
        return;
      }

      const pg = state.priceGame;
      const au = pg.auction;

      if (pg.playStyle === 'auction' && au) {
        if (lastPriceRoundForAudio !== pg.currentRoundIndex) {
          lastPriceRoundForAudio = pg.currentRoundIndex;
          lastBidCountForAudio = au.bidCount;
          lastCountdownStageForAudio = au.countdownStage;
        } else {
          if (lastBidCountForAudio !== null && au.bidCount > lastBidCountForAudio) {
            this.audioService.playBidSound();
          }
          lastBidCountForAudio = au.bidCount;

          if (
            lastCountdownStageForAudio !== null &&
            au.countdownStage !== lastCountdownStageForAudio &&
            (au.countdownStage === 1 || au.countdownStage === 2 || au.countdownStage === 3)
          ) {
            this.audioService.playCountdownCallSound(au.countdownStage);
          }
          lastCountdownStageForAudio = au.countdownStage;
        }

        if (
          pg.subPhase === 'AUCTION_SOLD' &&
          lastPriceSubPhaseForAudio !== null &&
          lastPriceSubPhaseForAudio !== 'AUCTION_SOLD'
        ) {
          this.audioService.playGavelSound();
        }

        if (pg.subPhase === 'AUCTION_REVEAL') {
          if (
            lastRevealIndexForAudio !== null &&
            au.revealIndex > lastRevealIndexForAudio &&
            au.revealIndex >= 0
          ) {
            const lot = au.lots[au.revealIndex];
            if (lot && lot.revealed) {
              const isProfit = lot.winnerId ? this.lotProfit(lot) >= 0 : false;
              this.audioService.playProfitRevealSound(isProfit);
            }
          }
          lastRevealIndexForAudio = au.revealIndex;

          // Hydrate any lot images referenced only via mediaId
          for (const lot of au.lots) {
            if (lot.mediaId && !lot.image && !this.fetchedLotMediaIds.has(lot.mediaId)) {
              this.fetchLotMedia(lot.mediaId);
            }
          }
        } else {
          lastRevealIndexForAudio = -1;
        }
      } else {
        lastPriceRoundForAudio = null;
        lastBidCountForAudio = null;
        lastCountdownStageForAudio = null;
        lastRevealIndexForAudio = null;
      }

      lastPriceSubPhaseForAudio = pg.subPhase;
    });
  }

  ngOnDestroy() {
    if (this.turnOverlayTimer !== null) {
      clearTimeout(this.turnOverlayTimer);
      this.turnOverlayTimer = null;
    }
  }

  // Jeopardy Categories loaded dynamically from game state
  get categories(): Category[] {
    return this.p2pService.gameState().categories || [];
  }

  getActiveCategoryName(): string {
    const idx = this.p2pService.gameState().activeQuestion?.categoryIndex ?? 0;
    return this.categories[idx]?.name || 'Kategorie';
  }

  // Row indices (for rendering dynamic number of question cards per category column)
  get rows(): number[] {
    const length = this.categories.reduce((max, cat) => Math.max(max, cat.questions?.length || 0), 0);
    return Array.from({ length }, (_, i) => i);
  }

  // Leaderboard sorted by score descending
  sortedPlayers = computed(() => {
    return this.p2pService.players().filter(p => !p.isHost).sort((a, b) => b.score - a.score);
  });

  topPlayerScore = computed(() => {
    const list = this.sortedPlayers();
    return list.length > 0 ? list[0].score : null;
  });

  // Team-grouped leaderboard sorted by score descending
  sortedTeams = computed<TeamScoreInfo[]>(() => {
    if (!this.p2pService.teamMode()) return [];

    const teamsMap = new Map<number, Player[]>();
    // Group all actual players (excluding the Host) by team
    const activePlayers = this.p2pService.players().filter(p => !p.isHost && p.teamId !== undefined);
    
    // Initialize active teams
    this.p2pService.teamsArray().forEach(teamId => {
      teamsMap.set(teamId, []);
    });

    activePlayers.forEach(p => {
      const list = teamsMap.get(p.teamId!) || [];
      list.push(p);
      teamsMap.set(p.teamId!, list);
    });

    const list: TeamScoreInfo[] = [];
    teamsMap.forEach((players, teamId) => {
      const score = players.reduce((sum, p) => sum + p.score, 0);
      list.push({
        id: teamId,
        name: `Team ${teamId}`,
        score,
        players
      });
    });

    return list.sort((a, b) => b.score - a.score);
  });

  topTeamScore = computed(() => {
    const list = this.sortedTeams();
    return list.length > 0 ? list[0].score : null;
  });

  summaryTab = signal<'leaderboard' | 'stats' | 'chart'>('leaderboard');
  activeTooltip = signal<{ x: number; y: number; text: string } | null>(null);

  getTooltipBoxX(x: number, chartWidth: number): number {
    const halfWidth = 110;
    const minCenter = halfWidth + 8;
    const maxCenter = chartWidth - halfWidth - 8;
    return Math.max(minCenter, Math.min(maxCenter, x));
  }

  getTooltipBoxY(y: number): number {
    return y < 48 ? y + 14 : y - 36;
  }

  buzzerKing = computed(() => {
    const history = this.p2pService.gameState().history || [];
    const players = this.p2pService.players().filter(p => !p.isHost);
    
    // Group buzzer events by player or team (depending on mode)
    const buzzMap = new Map<string, number[]>();
    history.forEach(ev => {
      if (ev.type === 'BUZZ') {
        const key = this.p2pService.teamMode() 
          ? (players.find(p => p.id === ev.playerId)?.teamId?.toString() || '') 
          : ev.playerId;
        if (key) {
          if (!buzzMap.has(key)) buzzMap.set(key, []);
          buzzMap.get(key)!.push(ev.value);
        }
      }
    });

    let bestKey: string | null = null;
    let bestAvg = Infinity;

    buzzMap.forEach((times, key) => {
      const avg = times.reduce((a, b) => a + b, 0) / times.length;
      if (avg < bestAvg) {
        bestAvg = avg;
        bestKey = key;
      }
    });

    if (!bestKey) return null;

    if (this.p2pService.teamMode()) {
      const teamId = parseInt(bestKey, 10);
      return {
        name: `Team ${teamId}`,
        value: `${Math.round(bestAvg)} ms`,
        avatar: '',
        color: this.getTeamColor(teamId)
      };
    } else {
      const p = players.find(player => player.id === bestKey);
      return p ? {
        name: p.name,
        value: `${Math.round(bestAvg)} ms`,
        avatar: p.avatar || '',
        color: p.color
      } : null;
    }
  });

  riskMaster = computed(() => {
    const history = this.p2pService.gameState().history || [];
    const players = this.p2pService.players().filter(p => !p.isHost);
    const lossMap = new Map<string, number>();

    history.forEach(ev => {
      if (ev.type === 'AWARD' && ev.value < 0) {
        const key = this.p2pService.teamMode()
          ? (players.find(p => p.id === ev.playerId)?.teamId?.toString() || '')
          : ev.playerId;
        if (key) {
          lossMap.set(key, (lossMap.get(key) || 0) + Math.abs(ev.value));
        }
      }
    });

    let worstKey: string | null = null;
    let maxLoss = 0;

    lossMap.forEach((loss, key) => {
      if (loss > maxLoss) {
        maxLoss = loss;
        worstKey = key;
      }
    });

    if (!worstKey) return null;

    if (this.p2pService.teamMode()) {
      const teamId = parseInt(worstKey, 10);
      return {
        name: `Team ${teamId}`,
        value: `-${maxLoss} $`,
        avatar: '',
        color: this.getTeamColor(teamId)
      };
    } else {
      const p = players.find(player => player.id === worstKey);
      return p ? {
        name: p.name,
        value: `-${maxLoss} $`,
        avatar: p.avatar || '',
        color: p.color
      } : null;
    }
  });

  categoryChampions = computed(() => {
    const history = this.p2pService.gameState().history || [];
    const players = this.p2pService.players().filter(p => !p.isHost);
    
    // Group: categoryName -> playerKey/teamKey -> netPoints
    const catMap = new Map<string, Map<string, number>>();

    history.forEach(ev => {
      if (ev.type === 'AWARD' && ev.categoryName) {
        const key = this.p2pService.teamMode()
          ? (players.find(p => p.id === ev.playerId)?.teamId?.toString() || '')
          : ev.playerId;
        if (key) {
          if (!catMap.has(ev.categoryName)) {
            catMap.set(ev.categoryName, new Map<string, number>());
          }
          const pMap = catMap.get(ev.categoryName)!;
          pMap.set(key, (pMap.get(key) || 0) + ev.value);
        }
      }
    });

    const champs: { category: string; name: string; score: number; color: string }[] = [];

    catMap.forEach((pMap, category) => {
      let bestKey: string | null = null;
      let maxScore = -Infinity;

      pMap.forEach((score, key) => {
        if (score > maxScore && score > 0) { // Only count positive contributions
          maxScore = score;
          bestKey = key;
        }
      });

      if (bestKey) {
        if (this.p2pService.teamMode()) {
          const teamId = parseInt(bestKey, 10);
          champs.push({
            category,
            name: `Team ${teamId}`,
            score: maxScore,
            color: this.getTeamColor(teamId)
          });
        } else {
          const p = players.find(player => player.id === bestKey);
          if (p) {
            champs.push({
              category,
              name: p.name,
              score: maxScore,
              color: p.color
            });
          }
        }
      }
    });

    return champs;
  });

  chartData = computed(() => {
    const history = this.p2pService.gameState().history || [];
    const players = this.p2pService.players().filter(p => !p.isHost);
    
    // 1. Filter out only AWARD events which affect scores
    const awardEvents = history.filter(ev => ev.type === 'AWARD');
    
    // 2. Identify the series (players or teams)
    interface Series {
      id: string;
      name: string;
      color: string;
      scores: number[]; // cumulative scores at each step
    }

    const seriesList: Series[] = [];

    if (this.p2pService.teamMode()) {
      const limit = this.p2pService.maxTeamsLimit();
      for (let t = 1; t <= limit; t++) {
        // Only include teams that have at least one player
        const hasPlayers = players.some(p => p.teamId === t);
        if (hasPlayers) {
          seriesList.push({
            id: t.toString(),
            name: `Team ${t}`,
            color: this.getTeamColor(t),
            scores: [0] // start at 0
          });
        }
      }
    } else {
      players.forEach(p => {
        seriesList.push({
          id: p.id,
          name: p.name,
          color: p.color,
          scores: [0] // start at 0
        });
      });
    }

    // 3. Populate cumulative scores step-by-step
    awardEvents.forEach(ev => {
      const activePlayer = players.find(p => p.id === ev.playerId);
      const targetId = this.p2pService.teamMode() 
        ? (activePlayer?.teamId?.toString() || '')
        : ev.playerId;

      seriesList.forEach(s => {
        const lastScore = s.scores[s.scores.length - 1];
        if (s.id === targetId) {
          s.scores.push(lastScore + ev.value);
        } else {
          s.scores.push(lastScore); // remains unchanged
        }
      });
    });

    // 4. Calculate bounds for scaling the SVG
    let minVal = 0;
    let maxVal = 1000;
    seriesList.forEach(s => {
      s.scores.forEach(val => {
        if (val < minVal) minVal = val;
        if (val > maxVal) maxVal = val;
      });
    });

    // Pad maxVal and minVal for spacing
    const yRange = maxVal - minVal;
    const yBuffer = yRange > 0 ? yRange * 0.15 : 200;
    maxVal += yBuffer;
    minVal -= yBuffer;

    const totalSteps = awardEvents.length; // number of steps = events + 1 (start)

    // Generate paths for each series
    // SVG width: 800, height: 350
    const width = 800;
    const height = 350;
    const paddingLeft = 60;
    const paddingRight = 30;
    const paddingTop = 30;
    const paddingBottom = 40;

    const chartWidth = width - paddingLeft - paddingRight;
    const chartHeight = height - paddingTop - paddingBottom;

    interface Point {
      x: number;
      y: number;
      score: number;
      stepName: string;
    }

    const svgLines = seriesList.map(s => {
      const points: Point[] = s.scores.map((score, stepIdx) => {
        const x = paddingLeft + (totalSteps > 0 ? (stepIdx / totalSteps) * chartWidth : 0);
        
        // Y scale: inverse because SVG (0,0) is top-left
        const scoreRange = maxVal - minVal;
        const percent = scoreRange > 0 ? (score - minVal) / scoreRange : 0.5;
        const y = paddingTop + chartHeight - (percent * chartHeight);

        let stepName = stepIdx === 0 ? 'Start' : `Frage ${stepIdx}`;
        if (stepIdx > 0 && awardEvents[stepIdx - 1]) {
          const ev = awardEvents[stepIdx - 1];
          stepName = `${ev.playerName}: ${ev.value > 0 ? '+' : ''}${ev.value}$ (${ev.categoryName || 'Quiz'})`;
        }

        return { x, y, score, stepName };
      });

      // Construct path command 'M x0 y0 L x1 y1 ...'
      let d = '';
      if (points.length > 0) {
        d = `M ${points[0].x} ${points[0].y} ` + points.slice(1).map(p => `L ${p.x} ${p.y}`).join(' ');
      }

      return {
        id: s.id,
        name: s.name,
        color: s.color,
        path: d,
        points: points
      };
    });

    // Generate Y-axis grid labels
    const gridLines: { y: number; label: string }[] = [];
    const stepsCount = 4;
    for (let i = 0; i <= stepsCount; i++) {
      const percent = i / stepsCount;
      const score = Math.round(minVal + percent * (maxVal - minVal));
      const y = paddingTop + chartHeight - (percent * chartHeight);
      gridLines.push({ y, label: `${score} $` });
    }

    // Generate X-axis step labels
    const xAxisLabels: { x: number; label: string }[] = [];
    if (totalSteps > 0) {
      const labelInterval = Math.max(1, Math.ceil(totalSteps / 5));
      for (let i = 0; i <= totalSteps; i += labelInterval) {
        const x = paddingLeft + (i / totalSteps) * chartWidth;
        xAxisLabels.push({ x, label: i === 0 ? 'Start' : `F${i}` });
      }
    } else {
      xAxisLabels.push({ x: paddingLeft + chartWidth / 2, label: 'Keine Ereignisse' });
    }

    return {
      svgLines,
      gridLines,
      xAxisLabels,
      totalSteps,
      width,
      height,
      paddingLeft,
      paddingTop,
      chartWidth,
      chartHeight
    };
  });

  // Check if a question is already played
  isQuestionAnswered(categoryIndex: number, questionIndex: number): boolean {
    const key = `${categoryIndex}-${questionIndex}`;
    const state = this.p2pService.gameState();
    return state ? state.answeredQuestions.includes(key) : false;
  }

  // Get player name by ID (used to show who buzzed)
  getBuzzedPlayerName(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.buzzedPlayerId) return '';
    const player = this.p2pService.players().find(p => p.id === state.buzzedPlayerId);
    if (!player) return 'Ein Spieler';
    if (this.p2pService.teamMode() && player.teamId) {
      return `${player.name} (Team ${player.teamId})`;
    }
    return player.name;
  }

  // Get player color by ID (used for custom glow colors)
  getBuzzedPlayerColor(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.buzzedPlayerId) return '#f1b814';
    const player = this.p2pService.players().find(p => p.id === state.buzzedPlayerId);
    return player ? player.color : '#f1b814';
  }

  getBuzzedPlayerAvatar(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.buzzedPlayerId) return '';
    const player = this.p2pService.players().find(p => p.id === state.buzzedPlayerId);
    return player ? (player.avatar || '') : '';
  }

  isBuzzerDisabled(): boolean {
    const state = this.p2pService.gameState();
    const me = this.p2pService.me();
    if (!state || !me) return true;

    // If buzzer is locked (e.g. someone already buzzed)
    if (state.buzzerLocked) return true;

    // Check if I am locked out
    if (state.lockedOutPlayerIds && state.lockedOutPlayerIds.includes(me.id)) {
      return true;
    }

    // Check if my team is locked out
    if (this.p2pService.teamMode() && me.teamId && state.lockedOutTeamIds && state.lockedOutTeamIds.includes(me.teamId)) {
      return true;
    }

    return false;
  }

  getBuzzerSubtext(): string {
    const state = this.p2pService.gameState();
    const me = this.p2pService.me();
    if (!state || !me) return '';

    if (this.p2pService.teamMode() && me.teamId && state.lockedOutTeamIds?.includes(me.teamId)) {
      return 'Dein Team hat bereits falsch geantwortet!';
    }

    if (state.lockedOutPlayerIds?.includes(me.id)) {
      return 'Du hast bereits falsch geantwortet!';
    }

    if (state.buzzerLocked) {
      if (state.buzzedPlayerId === null) {
        return 'Buzzer für diese Frage noch gesperrt...';
      }
      return 'Jemand anderes war schneller!';
    }

    return 'Jetzt buzzern!';
  }

  ngOnInit() {
    // Redirect guard: if not connected and not trying to connect, force send back to lobby
    const state = this.p2pService.connectionState();
    if (state === 'disconnected' || state === 'error') {
      this.p2pService.disconnect();
      this.router.navigate(['/']);
    }
  }

  getTeamColor(teamId: number): string {
    switch (teamId) {
      case 1: return '#3b82f6'; // blue-500
      case 2: return '#ef4444'; // red-500
      case 3: return '#22c55e'; // green-500
      case 4: return '#a855f7'; // purple-500
      case 5: return '#ec4899'; // pink-500
      default: return '#eab308'; // yellow-500
    }
  }

  canISelectOrVote(): boolean {
    const state = this.p2pService.gameState();
    const me = this.p2pService.me();
    if (!state || !state.activeSelectorId || !me) return false;
    if (me.isHost) return false; // Host moderates, doesn't vote

    if (this.p2pService.teamMode()) {
      return me.teamId !== undefined && state.activeSelectorId === `team-${me.teamId}`;
    } else {
      return state.activeSelectorId === me.id;
    }
  }

  canIConfirmSelection(): boolean {
    const state = this.p2pService.gameState();
    if (!state || !state.votes) return false;

    // Check if there are any votes cast
    const votedKeys = Object.keys(state.votes).filter(k => state.votes[k] && state.votes[k].length > 0);
    if (votedKeys.length === 0) return false;

    // Only Host is allowed to confirm/open the question
    return this.p2pService.isHost();
  }

  getQuestionVoters(categoryIndex: number, questionIndex: number): Player[] {
    const state = this.p2pService.gameState();
    if (!state || !state.votes) return [];
    const key = `${categoryIndex}-${questionIndex}`;
    const voterIds = state.votes[key];
    if (!voterIds || voterIds.length === 0) return [];
    return this.p2pService.players().filter(p => voterIds.includes(p.id));
  }

  doesQuestionHaveMyVote(categoryIndex: number, questionIndex: number): boolean {
    const state = this.p2pService.gameState();
    const me = this.p2pService.me();
    if (!state || !state.votes || !me) return false;
    const key = `${categoryIndex}-${questionIndex}`;
    const voterIds = state.votes[key];
    return voterIds ? voterIds.includes(me.id) : false;
  }

  getCardBorderColor(categoryIndex: number, questionIndex: number): string {
    const state = this.p2pService.gameState();
    if (!state || !state.votes) return '';
    const key = `${categoryIndex}-${questionIndex}`;
    const voterIds = state.votes[key];
    if (!voterIds || voterIds.length === 0) return '';

    if (!this.p2pService.teamMode()) {
      const player = this.p2pService.players().find(p => p.id === voterIds[0]);
      return player ? player.color : '';
    } else {
      const activeTeamStr = state.activeSelectorId;
      if (activeTeamStr) {
        const teamId = parseInt(activeTeamStr.replace('team-', ''), 10);
        return this.getTeamColor(teamId);
      }
      return '';
    }
  }

  getActiveSelectorColor(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.activeSelectorId) return '#f1b814';
    if (this.p2pService.teamMode()) {
      const teamId = parseInt(state.activeSelectorId.replace('team-', ''), 10);
      return this.getTeamColor(teamId);
    } else {
      const player = this.p2pService.players().find(p => p.id === state.activeSelectorId);
      return player ? player.color : '#f1b814';
    }
  }

  getActiveSelectorAvatar(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.activeSelectorId || this.p2pService.teamMode()) return '';
    const player = this.p2pService.players().find(p => p.id === state.activeSelectorId);
    return player ? (player.avatar || '') : '';
  }

  getActiveSelectorInitials(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.activeSelectorId) return '?';
    if (this.p2pService.teamMode()) {
      return 'T' + state.activeSelectorId.replace('team-', '');
    } else {
      const player = this.p2pService.players().find(p => p.id === state.activeSelectorId);
      return player ? player.name.slice(0, 2).toUpperCase() : 'H';
    }
  }

  getActiveSelectorName(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.activeSelectorId) return 'Niemand';
    if (this.p2pService.teamMode()) {
      const teamIdStr = state.activeSelectorId.replace('team-', '');
      return `Team ${teamIdStr}`;
    } else {
      const player = this.p2pService.players().find(p => p.id === state.activeSelectorId);
      return player ? player.name : 'Host';
    }
  }

  getSelectionStatusText(): string {
    const state = this.p2pService.gameState();
    if (!state || !state.votes) return 'Warte auf Auswahl...';

    const votedKeys = Object.keys(state.votes).filter(k => state.votes[k] && state.votes[k].length > 0);
    if (votedKeys.length === 0) {
      if (this.canISelectOrVote()) {
        return 'Wähle eine Frage auf dem Feld aus, um abzustimmen.';
      }
      return `${this.getActiveSelectorName()} wählt eine Frage...`;
    }

    if (!this.p2pService.teamMode()) {
      const key = votedKeys[0];
      const parts = key.split('-');
      const catIdx = parseInt(parts[0], 10);
      const rowIdx = parseInt(parts[1], 10);
      const cat = this.categories[catIdx];
      const q = cat?.questions[rowIdx];
      if (!cat || !q) return 'Frage wird ausgewählt...';
      return `Ausgewählt: ${cat.name} für ${q.value} $`;
    }

    let bestKey = '';
    let maxVotes = 0;
    votedKeys.forEach(k => {
      const count = state.votes[k].length;
      if (count > maxVotes) {
        maxVotes = count;
        bestKey = k;
      }
    });

    if (!bestKey) return 'Warte auf Stimmen...';

    const parts = bestKey.split('-');
    const catIdx = parseInt(parts[0], 10);
    const rowIdx = parseInt(parts[1], 10);
    const cat = this.categories[catIdx];
    const q = cat?.questions[rowIdx];
    if (!cat || !q) return 'Stimmen werden gezählt...';

    const activeTeamStr = state.activeSelectorId;
    if (!activeTeamStr) return 'Stimmen werden gezählt...';
    const activeTeamId = parseInt(activeTeamStr.replace('team-', ''), 10);

    const totalTeamPlayers = this.p2pService.players().filter(p => {
      return !p.isHost && !p.isOffline && p.teamId === activeTeamId;
    }).length;

    return `Favorit: ${cat.name} (${q.value} $) mit ${maxVotes} von ${totalTeamPlayers} Stimmen.`;
  }

  getBoardInstructionText(): string {
    if (this.canISelectOrVote()) {
      return 'Du bist an der Reihe! Wähle eine Frage auf dem Spielfeld aus.';
    }
    if (this.p2pService.isHost()) {
      return `Warte auf Auswahl durch ${this.getActiveSelectorName()} oder wähle eine Frage direkt aus.`;
    }
    return `${this.getActiveSelectorName()} wählt als Nächstes eine Frage aus.`;
  }

  onCardClick(categoryIndex: number, questionIndex: number) {
    if (this.p2pService.isHost()) {
      this.onSelectQuestion(categoryIndex, questionIndex);
    } else if (this.canISelectOrVote()) {
      this.p2pService.voteQuestion(categoryIndex, questionIndex);
    }
  }

  onSelectQuestion(categoryIndex: number, questionIndex: number) {
    if (!this.p2pService.isHost()) return;
    
    // Check if already answered
    if (this.isQuestionAnswered(categoryIndex, questionIndex)) return;

    this.p2pService.selectQuestion(categoryIndex, questionIndex);
  }

  onAwardPoints(correct: boolean) {
    const state = this.p2pService.gameState();
    if (!state || !state.buzzedPlayerId) return;
    this.p2pService.awardPoints(state.buzzedPlayerId, correct);
  }

  onSkipQuestion() {
    this.p2pService.skipQuestion();
  }

  onConfirmSelectedQuestion() {
    if (!this.p2pService.isHost()) return;
    const state = this.p2pService.gameState();
    if (!state || !state.votes) return;

    const votedKeys = Object.keys(state.votes).filter(k => state.votes[k] && state.votes[k].length > 0);
    if (votedKeys.length === 0) return;

    // Find the question key with the most votes
    let bestKey = votedKeys[0];
    let maxVotes = 0;
    votedKeys.forEach(k => {
      const count = state.votes[k].length;
      if (count > maxVotes) {
        maxVotes = count;
        bestKey = k;
      }
    });

    const parts = bestKey.split('-');
    const catIdx = parseInt(parts[0], 10);
    const rowIdx = parseInt(parts[1], 10);

    this.p2pService.selectQuestion(catIdx, rowIdx);
  }

  onBackToBoard() {
    this.p2pService.backToBoard();
  }

  onUnlockBuzzer() {
    this.p2pService.unlockBuzzer();
  }

  onStartTimer() {
    this.p2pService.startTimerManually();
  }

  onToggleAudio() {
    this.p2pService.toggleQuestionAudio();
  }

  @HostListener('document:keydown', ['$event'])
  handleKeyboardEvent(event: KeyboardEvent) {
    // 0. Handle cancel-game modal first
    if (this.showCancelGameModal()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeCancelGameModal();
      }
      return;
    }

    // 1. Ignore when audio settings popover is open or user is rebinding buzzer key
    if (this.audioService.isPopoverOpen() || this.audioService.isRebindingKey()) {
      return;
    }

    // 2. Ignore if typing in input fields
    const target = event.target as HTMLElement;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }

    const state = this.p2pService.gameState();
    if (!state || state.gameMode === 'was_letzte_preis') return;

    const isHost = this.p2pService.isHost();
    const isBuzzed = state.buzzedPlayerId !== null;

    if (isHost) {
      // Host Moderation Hotkeys
      if (state.phase === 'QUESTION') {
        if (state.showAnswer) {
          // If answer is shown, Enter/Escape/Space goes back to board
          if (event.key === 'Enter' || event.key === 'Escape' || event.key === ' ') {
            event.preventDefault();
            this.onBackToBoard();
          }
          return;
        }

        if (isBuzzed) {
          // A player has buzzed, award points Richtig (Enter) or Falsch (Backspace)
          if (event.key === 'Enter') {
            event.preventDefault();
            this.onAwardPoints(true);
          } else if (event.key === 'Backspace') {
            event.preventDefault();
            this.onAwardPoints(false);
          }
        } else {
          // Waiting for buzz
          if (state.buzzerLocked) {
            // Buzzer is locked after failure, Space unlocks
            if (event.key === ' ') {
              event.preventDefault();
              this.onUnlockBuzzer();
            }
          }
          
          if (event.key === 'Backspace' || event.key === 'Escape') {
            event.preventDefault();
            this.onSkipQuestion();
          }
        }
      }
    } else {
      // Player Buzzing Hotkey
      if (!event.repeat && state.phase === 'QUESTION' && !isBuzzed && !this.isBuzzerDisabled()) {
        const configuredKey = this.audioService.buzzerKey();
        if (event.code === configuredKey) {
          event.preventDefault();
          this.p2pService.buzz();
        }
      }
    }
  }

  onEndGame() {
    this.p2pService.endGame();
  }

  onLogoClick() {
    if (this.p2pService.isHost()) {
      this.showCancelGameModal.set(true);
    }
  }

  closeCancelGameModal() {
    this.showCancelGameModal.set(false);
  }

  confirmCancelGame() {
    this.showCancelGameModal.set(false);
    this.p2pService.cancelGame();
  }

  onLeaveLobby() {
    this.p2pService.disconnect();
    this.router.navigate(['/']);
  }

  isBoardComplete(): boolean {
    const state = this.p2pService.gameState();
    if (!state || !state.categories) return false;
    const totalQuestions = state.categories.reduce((sum, cat) => sum + (cat.questions?.length || 0), 0);
    return totalQuestions > 0 && state.answeredQuestions.length >= totalQuestions;
  }

  hasNextBoard(): boolean {
    const state = this.p2pService.gameState();
    if (!state || !state.boards || state.currentBoardIndex === undefined) return false;
    return this.isBoardComplete() && (state.currentBoardIndex + 1 < state.boards.length);
  }

  onNextBoard() {
    this.p2pService.nextBoard();
  }

  isTeamActive(teamId: number): boolean {
    const state = this.p2pService.gameState();
    return state ? state.activeSelectorId === `team-${teamId}` : false;
  }

  isPlayerActive(playerId: string): boolean {
    const state = this.p2pService.gameState();
    return state ? state.activeSelectorId === playerId : false;
  }

  getTeamSidebarStyle(teamId: number): { [key: string]: string } {
    const active = this.isTeamActive(teamId);
    if (!active) return {};
    const color = this.getTeamColor(teamId);
    return {
      'border-color': color,
      'box-shadow': `0 0 12px ${color}40`
    };
  }

  getPlayerSidebarStyle(player: any): { [key: string]: string } {
    const active = this.isPlayerActive(player.id);
    if (!active) return {};
    const color = player.color;
    return {
      'border-color': color,
      'box-shadow': `0 0 12px ${color}40`
    };
  }

  triggerTurnChangeAnimation(activeSelectorId: string) {
    let name = '';
    let color = '#f1b814';
    let avatar = '';

    if (activeSelectorId.startsWith('team-')) {
      const teamId = parseInt(activeSelectorId.replace('team-', ''), 10);
      name = `Team ${teamId}`;
      color = this.getTeamColor(teamId);
    } else {
      const player = this.p2pService.players().find(p => p.id === activeSelectorId);
      if (player) {
        name = player.name;
        color = player.color;
        avatar = player.avatar || '';
      } else {
        name = 'Host';
      }
    }

    this.turnOverlayName.set(name);
    this.turnOverlayColor.set(color);
    this.turnOverlayAvatar.set(avatar);

    if (this.turnOverlayTimer !== null) {
      clearTimeout(this.turnOverlayTimer);
    }

    this.showTurnOverlay.set(true);
    this.audioService.playTransition();

    this.turnOverlayTimer = setTimeout(() => {
      this.showTurnOverlay.set(false);
      this.turnOverlayTimer = null;
    }, 2800);
  }

  // --- WAS LETZTE PREIS? HELPERS ---

  isPriceMode(): boolean {
    return this.p2pService.gameState()?.gameMode === 'was_letzte_preis';
  }

  formatCurrency(value: number | undefined | null): string {
    if (value === undefined || value === null || !Number.isFinite(value)) return '—';
    return value.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  }

  getActivePlayers(): Player[] {
    return this.p2pService.players().filter(p => !p.isHost);
  }

  // --- AUCTION (start budget) HELPERS ---

  isAuctionMode(): boolean {
    return this.p2pService.gameState()?.priceGame?.playStyle === 'auction';
  }

  /** Score text for the scoreboard: euros in auction mode, points in guess mode, dollars in Jeopardy. */
  formatScore(score: number): string {
    if (this.isAuctionMode()) {
      return (score ?? 0).toLocaleString('de-DE', { maximumFractionDigits: 2 }) + ' €';
    }
    return `${score} ${this.isPriceMode() ? 'Pkt.' : '$'}`;
  }

  myBudget(au: AuctionState): number | null {
    const id = this.p2pService.myPlayerId();
    if (!id) return null;
    const v = au.budgets[id];
    return v === undefined ? null : v;
  }

  isHighBidder(au: AuctionState): boolean {
    return !!au.highBidderId && au.highBidderId === this.p2pService.myPlayerId();
  }

  /** Minimum valid next bid under the Bazar auction rules. */
  minNextBid(au: AuctionState): number {
    const step = au.step || 1;
    return au.currentBid === 0
      ? Math.min(step, 1)
      : Math.round((au.currentBid + step) * 100) / 100;
  }

  /** Quick-raise amounts: 1x, 2x and 5x the bid step. */
  raiseOptions(au: AuctionState): number[] {
    const step = au.step || 1;
    return [step, step * 2, step * 5];
  }

  canRaise(au: AuctionState, raise: number): boolean {
    const budget = this.myBudget(au);
    if (budget === null || this.isHighBidder(au)) return false;
    const nextBid = Math.round((au.currentBid + raise) * 100) / 100;
    return nextBid >= this.minNextBid(au) && nextBid <= budget;
  }

  onBid(au: AuctionState, raise: number) {
    if (!this.canRaise(au, raise)) return;
    this.p2pService.placeBid(Math.round((au.currentBid + raise) * 100) / 100);
    this.customBidInput.set('');
  }

  parsedCustomBid(): number | null {
    const raw = this.customBidInput().trim().replace(',', '.');
    if (!raw) return null;
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.round(parsed * 100) / 100;
  }

  canCustomBid(au: AuctionState): boolean {
    const budget = this.myBudget(au);
    if (budget === null || this.isHighBidder(au)) return false;
    const amount = this.parsedCustomBid();
    if (amount === null) return false;
    return amount >= this.minNextBid(au) && amount <= budget;
  }

  customBidValidationError(au: AuctionState): string | null {
    const raw = this.customBidInput().trim();
    if (!raw) return null;
    const budget = this.myBudget(au);
    if (budget === null) return null;
    const amount = this.parsedCustomBid();
    if (amount === null) return 'Bitte gib einen gültigen Betrag ein.';
    const min = this.minNextBid(au);
    if (amount < min) return `Mindestgebot liegt bei ${this.formatCurrency(min)}.`;
    if (amount > budget) return `Maximal dein Guthaben von ${this.formatCurrency(budget)}.`;
    return null;
  }

  onCustomBid(au: AuctionState) {
    if (!this.canCustomBid(au)) return;
    const amount = this.parsedCustomBid();
    if (amount === null) return;
    this.p2pService.placeBid(amount);
    this.customBidInput.set('');
  }

  canAllIn(au: AuctionState): boolean {
    const budget = this.myBudget(au);
    if (budget === null || this.isHighBidder(au) || budget <= 0) return false;
    return budget >= this.minNextBid(au);
  }

  onAllIn(au: AuctionState) {
    const budget = this.myBudget(au);
    if (budget === null || !this.canAllIn(au)) return;
    this.p2pService.placeBid(Math.round(budget * 100) / 100);
    this.customBidInput.set('');
  }

  onAdvanceAuctionCountdown() {
    this.p2pService.advanceAuctionCountdown();
  }

  onResetAuctionCountdown() {
    this.p2pService.resetAuctionCountdown();
  }

  getCountdownActionLabel(au: AuctionState): string {
    switch (au.countdownStage) {
      case 0: return '☝️ Zum Ersten!';
      case 1: return '✌️ Zum Zweiten!';
      case 2: return '🔨 Zum Dritten!';
      case 3: return au.highBidderId ? '💰 Verkauft! (Zuschlag)' : '⏭️ Ohne Gebot abschließen';
      default: return '☝️ Zum Ersten!';
    }
  }

  onCloseAuctionLot() {
    this.p2pService.closeAuctionLot();
  }

  onRevealNextAuctionLot() {
    this.p2pService.revealNextAuctionLot();
  }

  spotlightLot(au: AuctionState): AuctionLot | null {
    if (au.revealIndex < 0 || au.revealIndex >= au.lots.length) return null;
    return au.lots[au.revealIndex] ?? null;
  }

  revealedLotsCount(au: AuctionState): number {
    return Math.max(0, Math.min(au.lots.length, au.revealIndex + 1));
  }

  getLotImage(lot: AuctionLot | null | undefined): string | null {
    if (!lot) return null;
    if (lot.image) return lot.image;
    if (lot.mediaId) return this.lotMediaImages()[lot.mediaId] ?? null;
    return null;
  }

  private async fetchLotMedia(mediaId: string) {
    this.fetchedLotMediaIds.add(mediaId);
    try {
      const res = await firstValueFrom(
        this.http.get<{ image?: string }>(`/api/p2p/media/${encodeURIComponent(mediaId)}`)
      );
      if (res?.image) {
        this.lotMediaImages.update((prev) => ({ ...prev, [mediaId]: res.image! }));
      }
    } catch (err) {
      console.warn('Failed to load auction lot image:', err);
    }
  }

  lotProfit(lot: { actualPrice?: number; paid: number }): number {
    return Math.round(((lot.actualPrice ?? 0) - lot.paid) * 100) / 100;
  }

  rankedPlayers(): Player[] {
    return [...this.getActivePlayers()].sort((a, b) => b.score - a.score);
  }

  hasPlayerSubmittedGuess(playerId: string): boolean {
    const ids = this.p2pService.gameState().priceGame?.submittedPlayerIds || [];
    return ids.includes(playerId);
  }

  onSubmitPriceGuess() {
    this.priceInputError.set('');
    const raw = this.priceGuessInput().trim().replace(',', '.');
    if (!raw) {
      this.priceInputError.set('Bitte gib deinen geschätzten Preis ein.');
      return;
    }
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000000) {
      this.priceInputError.set('Bitte gib einen gültigen Betrag zwischen 0 € und 10.000.000 € ein.');
      return;
    }
    const rounded = Math.round(parsed * 100) / 100;
    const roundIdx = this.p2pService.gameState().priceGame?.currentRoundIndex ?? 0;
    this.submittedRoundIndex.set(roundIdx);
    this.lastSubmittedGuess.set(rounded);
    this.p2pService.submitPriceGuess(rounded);
  }

  onRevealPriceGuesses() {
    this.p2pService.revealPriceGuesses();
  }

  onRevealActualPrice() {
    this.p2pService.revealActualPrice();
  }

  onNextPriceRound() {
    this.p2pService.nextPriceRound();
  }

  onAdjustScore(playerId: string, delta: number) {
    this.p2pService.adjustPlayerScore(playerId, delta);
  }
}
