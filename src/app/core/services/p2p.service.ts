import { Injectable, signal, computed, inject, effect } from '@angular/core';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Peer, DataConnection } from 'peerjs';
import { Category, Question, GameMode } from './quiz.service';

export interface Player {
  id: string;
  name: string;
  color: string;
  avatar?: string;
  isHost: boolean;
  score: number;
  teamId?: number; // 1-indexed team identifier
  isOffline?: boolean;
  ping?: number;
}

export interface GameEvent {
  type: 'BUZZ' | 'AWARD';
  timestamp: number;
  playerId: string;
  playerName: string;
  value: number; // reactionTime in ms for BUZZ, score delta for AWARD
  categoryName?: string;
}

export type GamePhase = 'LOBBY' | 'BOARD' | 'QUESTION' | 'SUMMARY';

export type PriceSubPhase = 'GUESSING' | 'REVEAL_GUESSES' | 'REVEAL_PRICE' | 'AUCTION_BIDDING' | 'AUCTION_SOLD' | 'AUCTION_REVEAL';

// "Was letzte Preis?" can be played as classic price guessing or as an auction with a start budget (PietSmiet style)
export type PricePlayStyle = 'guess' | 'auction';

export interface AuctionLot {
  roundIndex: number;
  title: string;
  image?: string;
  mediaId?: string;
  hasImage?: boolean;
  winnerId: string | null; // null = unsold
  winnerName: string;
  winnerColor: string;
  winnerAvatar?: string;
  paid: number;
  actualPrice?: number; // ONLY populated once revealed === true
  revealed: boolean;
}

export interface AuctionState {
  startBudget: number;
  step: number;
  currentBid: number;
  highBidderId: string | null;
  highBidderName: string;
  highBidderColor: string;
  highBidderAvatar?: string;
  bidCount: number;
  countdownStage: 0 | 1 | 2 | 3; // 0 = normal bidding, 1 = "Zum Ersten!", 2 = "Zum Zweiten!", 3 = "Zum Dritten!"
  lastBidTimestamp?: number;
  budgets: { [playerId: string]: number }; // remaining budget per player
  lots: AuctionLot[];
  revealIndex: number; // -1 initially, 0..lots.length-1 as each lot is revealed
}

export interface PriceGuess {
  playerId: string;
  playerName: string;
  playerColor: string;
  playerAvatar?: string;
  guess: number;
  diff: number;
  isOverbid: boolean;
  pointsAwarded: number;
  isWinner: boolean;
  isExact: boolean;
}

export interface PriceItemState {
  roundIndex: number;
  totalRounds: number;
  title: string;
  description?: string;
  platform?: string;
  condition?: string;
  category?: string;
  location?: string;
  isNegotiable?: boolean;
  note?: string;
  actualPrice?: number;
  image?: string;
  pixelate?: boolean;
  pixelateStrength?: number;
  zoom?: number;
  rotation?: number;
  mediaId?: string;
  hasImage?: boolean;
}

export interface PriceGameState {
  subPhase: PriceSubPhase;
  currentRoundIndex: number;
  totalRounds: number;
  currentItem: PriceItemState | null;
  submittedPlayerIds: string[];
  revealedGuesses: PriceGuess[];
  allOverbid: boolean;
  roundWinners: string[];
  overbidRule: boolean;
  exactBonus: number;
  playStyle?: PricePlayStyle;
  auction?: AuctionState | null;
}

export interface GameState {
  phase: GamePhase;
  gameMode?: GameMode;
  activeQuestion: {
    categoryIndex: number;
    questionIndex: number;
    value: number;
    text: string;
    answer: string;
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
    mediaId?: string;
    hasImage?: boolean;
    hasAudio?: boolean;
  } | null;
  buzzedPlayerId: string | null;
  buzzerLocked: boolean;
  answeredQuestions: string[];
  lockedOutPlayerIds: string[];
  lockedOutTeamIds: number[];
  categories: Category[];
  activeSelectorId: string | null;
  votes: { [questionKey: string]: string[] };
  showAnswer: boolean;
  lastAnswerResult: {
    correct: boolean;
    playerName: string;
    value: number;
  } | null;
  buzzerTimeout: number;
  deductPointsOnTimeout: boolean;
  deductPointsOnWrong?: boolean;
  timerSeconds: number | null;
  autoStartTimer?: boolean;
  timerActive?: boolean;
  isInitialTurn: boolean;
  audioPlaying: boolean;
  boards?: Category[][];
  currentBoardIndex?: number;
  totalBoardsCount?: number;
  history?: GameEvent[];
  priceGame?: PriceGameState | null;
  selectedQuizzes?: {
    id: string;
    name: string;
    icon: string;
    gameMode?: GameMode;
    categoriesCount: number;
    questionsCount: number;
  }[];
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  senderAvatar?: string;
  text: string;
  timestamp: number;
  teamId?: number;
}

export interface P2pMessage {
  type: 'JOIN_ACK' | 'PLAYER_LIST' | 'GAME_STATE' | 'SYNC_STATE' | 'TIMER_TICK' | 'KICK' | 'BUZZ' | 'START_GAME' | 'SELECT_TEAM' | 'CHAT_MSG' | 'VOTE_QUESTION' | 'SUBMIT_PRICE_GUESS' | 'SUBMIT_BID' | 'JOIN_REQ' | 'HEARTBEAT' | 'PING' | 'PONG' | 'FORCE_RECONNECT';
  senderId: string;
  payload: any;
}

export class HttpRelayConnection {
  open = true;
  private listeners: { [key: string]: Function[] } = {};

  constructor(
    public peer: string,
    private myPeerId: string,
    private http: HttpClient,
    public metadata?: any
  ) {}

  send(data: any) {
    if (!this.open) return;
    this.http.post('/api/p2p/send', {
      senderId: this.myPeerId,
      receiverId: this.peer,
      message: data
    }).subscribe({
      error: (err) => console.error('Failed to send HTTP relay message:', err)
    });
  }

  close(silent: boolean = false) {
    if (!this.open) return;
    this.open = false;
    if (!silent) {
      this.trigger('close');
    }
    this.listeners = {};
  }

  removeAllListeners() {
    this.listeners = {};
  }

  on(event: 'open' | 'data' | 'close' | 'error', callback: (data?: any) => void) {
    if (event === 'open') {
      setTimeout(() => {
        if (this.open) callback();
      }, 0);
      return;
    }
    if (!this.listeners[event]) {
      this.listeners[event] = [];
    }
    this.listeners[event].push(callback);
  }

  trigger(event: string, data?: any) {
    const list = this.listeners[event];
    if (list) {
      [...list].forEach(cb => cb(data));
    }
  }
}

@Injectable({
  providedIn: 'root'
})
export class P2pService {
  private router = inject(Router);
  private http = inject(HttpClient);
  private peer: Peer | null = null;
  private hostConnectionMap = new Map<string, any>(); // Host only: playerId -> DataConnection or HttpRelayConnection
  private clientConnection: any = null; // Client only: connection to host
  private hostFullBoards: Category[][] = []; // Host only: complete local copy of quiz templates/boards
  private playerReconnectTokens = new Map<string, string>(); // Host only: secret per-player reconnect tokens
  private myReconnectToken: string | null = null; // Client only: secret token for seamless reconnect
  private maxPlayersLimit = 8;

  private connectionAttemptId = 0;
  private isIntentionalDisconnect = false;
  private isReconnecting = false;
  private lastHostMessageAt = 0;
  private lastHeartbeatCheckTime = 0;
  private selectQuestionSeq = 0;
  private hostPriceGuesses = new Map<string, number>();

  // Client-side ephemeral media cache (mediaId -> { image?, audio? })
  private mediaCache = new Map<string, { image?: string; audio?: string }>();
  private pendingMediaFetches = new Map<string, Promise<{ image?: string; audio?: string } | null>>();

  private iceServersReady: Promise<void> = Promise.resolve();
  private iceServers: any[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    // Open Relay Project (Free STUN/TURN servers powered by Metered.ca)
    { urls: 'stun:openrelay.metered.ca:80' },
    {
      urls: 'turn:openrelay.metered.ca:80',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    },
    {
      urls: 'turn:openrelay.metered.ca:443',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    },
    {
      urls: 'turn:openrelay.metered.ca:443?transport=tcp',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    }
  ];


  // State Signals
  roomCode = signal<string | null>(null);
  isHost = signal<boolean>(false);
  connectionState = signal<'disconnected' | 'connecting' | 'connected' | 'error'>(
    sessionStorage.getItem('jeopardy_p2p_session') ? 'connecting' : 'disconnected'
  );
  players = signal<Player[]>([]);
  errorMessage = signal<string>('');
  wasKicked = signal<boolean>(false);
  myPing = signal<number>(0);
  hostDisconnected = signal<boolean>(false);
  private createInitialGameState(): GameState {
    return {
      phase: 'LOBBY',
      gameMode: 'jeopardy',
      activeQuestion: null,
      buzzedPlayerId: null,
      buzzerLocked: false,
      answeredQuestions: [],
      lockedOutPlayerIds: [],
      lockedOutTeamIds: [],
      categories: [],
      activeSelectorId: null,
      votes: {},
      showAnswer: false,
      lastAnswerResult: null,
      buzzerTimeout: 20,
      deductPointsOnTimeout: false,
      deductPointsOnWrong: true,
      timerSeconds: null,
      autoStartTimer: true,
      timerActive: false,
      isInitialTurn: false,
      audioPlaying: false,
      history: [],
      priceGame: null
    };
  }

  private sanitizeColor(color: any, fallback: string = '#f1b814'): string {
    return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color.trim())
      ? color.trim()
      : fallback;
  }

  private sanitizeAvatar(avatar: any): string {
    if (typeof avatar !== 'string') return 'b2e0m0a0';
    const trimmed = avatar.trim();
    return /^b\d{1,2}e\d{1,2}m\d{1,2}a\d{1,2}$/.test(trimmed) ? trimmed : 'b2e0m0a0';
  }

  private generateUniqueId(prefix: string = ''): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return prefix + crypto.randomUUID();
    }
    const rand = Math.random().toString(36).substring(2, 10) + Math.random().toString(36).substring(2, 10);
    return prefix + rand + Date.now().toString(36);
  }

  sanitizeGameStateForClient(state: GameState, stripMediaForStorage: boolean = false): GameState {
    if (!state) return state;
    let next = state;

    if (state.activeQuestion) {
      const aq = state.activeQuestion;
      const shouldStripMedia = stripMediaForStorage || Boolean(aq.mediaId);
      const shouldHideAnswer = !state.showAnswer;

      if (shouldStripMedia || shouldHideAnswer) {
        next = {
          ...next,
          activeQuestion: {
            ...aq,
            answer: shouldHideAnswer ? '' : aq.answer,
            ...(shouldStripMedia ? { image: undefined, audio: undefined } : {})
          }
        };
      }
    }

    if (state.gameMode === 'was_letzte_preis' && state.priceGame) {
      const pg = state.priceGame;
      let nextPg = pg;

      if (pg.currentItem) {
        const item = pg.currentItem;
        const shouldStripItemMedia = stripMediaForStorage || Boolean(item.mediaId);
        const playStyle = pg.playStyle ?? 'guess';
        // Classic 'guess' mode reveals actualPrice & note ONLY in REVEAL_PRICE; description stays host-only always.
        const shouldRevealClassicPrice = playStyle === 'guess' && pg.subPhase === 'REVEAL_PRICE';

        const sanitizedItem: PriceItemState = { ...item };
        delete sanitizedItem.description;
        if (!shouldRevealClassicPrice) {
          delete sanitizedItem.actualPrice;
          delete sanitizedItem.note;
        }
        if (shouldStripItemMedia) {
          delete sanitizedItem.image;
        }
        nextPg = {
          ...nextPg,
          currentItem: sanitizedItem
        };
      }

      if (pg.auction?.lots?.length) {
        const sanitizedLots = pg.auction.lots.map((lot) => {
          const sanitizedLot: AuctionLot = { ...lot };
          if (!lot.revealed) {
            delete sanitizedLot.actualPrice;
          }
          if (stripMediaForStorage || Boolean(lot.mediaId)) {
            delete sanitizedLot.image;
          }
          return sanitizedLot;
        });
        nextPg = {
          ...nextPg,
          auction: {
            ...pg.auction,
            lots: sanitizedLots
          }
        };
      }

      if (nextPg !== pg) {
        next = {
          ...next,
          priceGame: nextPg
        };
      }
    }

    return next;
  }

  private getFlattenedPriceItems(boards: Category[][] = this.hostFullBoards): Question[] {
    const items: Question[] = [];
    for (const board of boards || []) {
      for (const cat of board || []) {
        for (const q of cat.questions || []) {
          items.push(q);
        }
      }
    }
    return items;
  }

  private hydrateHostActiveQuestion(state: GameState): GameState {
    if (!state || state.phase !== 'QUESTION') {
      return state;
    }

    let next = state;

    if (state.gameMode === 'was_letzte_preis' && state.priceGame) {
      let pg = state.priceGame;
      const items = this.getFlattenedPriceItems();
      if (pg.currentItem) {
        const item = pg.currentItem;
        const fullItem = items[item.roundIndex];
        if (fullItem) {
          pg = {
            ...pg,
            currentItem: {
              ...item,
              description: item.description ?? fullItem.description,
              note: item.note ?? fullItem.answer,
              actualPrice: item.actualPrice ?? fullItem.value,
              image: item.image || fullItem.image || undefined
            }
          };
        }
      }
      if (pg.auction?.lots?.length) {
        pg = {
          ...pg,
          auction: {
            ...pg.auction,
            lots: pg.auction.lots.map(lot => {
              if (lot.image) return lot;
              const fullItem = items[lot.roundIndex];
              return fullItem?.image ? { ...lot, image: fullItem.image } : lot;
            })
          }
        };
      }
      if (pg !== state.priceGame) {
        next = {
          ...next,
          priceGame: pg
        };
      }
      return next;
    }

    if (!state.activeQuestion) {
      return next;
    }
    const aq = state.activeQuestion;
    if (aq.image || aq.audio) {
      return next;
    }
    const boardIdx = state.currentBoardIndex || 0;
    const fullQ = this.hostFullBoards[boardIdx]?.[aq.categoryIndex]?.questions?.[aq.questionIndex];
    if (!fullQ) return next;
    return {
      ...next,
      activeQuestion: {
        ...aq,
        image: fullQ.image || aq.image,
        audio: fullQ.audio || aq.audio
      }
    };
  }

  private fetchClientMedia(mediaId: string): Promise<{ image?: string; audio?: string } | null> {
    if (this.mediaCache.has(mediaId)) {
      return Promise.resolve(this.mediaCache.get(mediaId)!);
    }
    if (this.pendingMediaFetches.has(mediaId)) {
      return this.pendingMediaFetches.get(mediaId)!;
    }

    const req = firstValueFrom(
      this.http.get<{ image?: string; audio?: string }>(`/api/p2p/media/${encodeURIComponent(mediaId)}`)
    ).then((res) => {
      const entry = { image: res?.image, audio: res?.audio };
      if (this.mediaCache.size >= 40) {
        const oldestKey = this.mediaCache.keys().next().value;
        if (oldestKey) this.mediaCache.delete(oldestKey);
      }
      this.mediaCache.set(mediaId, entry);
      this.pendingMediaFetches.delete(mediaId);
      return entry;
    }).catch((err) => {
      console.warn('Failed to fetch P2P question media:', err);
      this.pendingMediaFetches.delete(mediaId);
      return null;
    });

    this.pendingMediaFetches.set(mediaId, req);
    return req;
  }

  private applyClientGameState(incomingState: GameState) {
    if (!incomingState) return;
    const aq = incomingState.activeQuestion;

    if (incomingState.phase === 'QUESTION' && incomingState.gameMode === 'was_letzte_preis' && incomingState.priceGame) {
      let patchedState = incomingState;
      const pg = incomingState.priceGame;
      const pendingFetches: { mediaId: string; kind: 'item' | 'lot'; roundIndex: number }[] = [];

      if (pg.currentItem && pg.currentItem.mediaId && !pg.currentItem.image) {
        const item = pg.currentItem;
        const cached = this.mediaCache.get(item.mediaId!);
        if (cached) {
          patchedState = {
            ...patchedState,
            priceGame: {
              ...patchedState.priceGame!,
              currentItem: { ...item, image: cached.image }
            }
          };
        } else {
          pendingFetches.push({ mediaId: item.mediaId!, kind: 'item', roundIndex: item.roundIndex });
        }
      }

      if (pg.auction?.lots?.length) {
        let lotsUpdated = false;
        const hydratedLots = pg.auction.lots.map(lot => {
          if (lot.mediaId && !lot.image) {
            const cached = this.mediaCache.get(lot.mediaId);
            if (cached?.image) {
              lotsUpdated = true;
              return { ...lot, image: cached.image };
            }
            pendingFetches.push({ mediaId: lot.mediaId, kind: 'lot', roundIndex: lot.roundIndex });
          }
          return lot;
        });
        if (lotsUpdated) {
          patchedState = {
            ...patchedState,
            priceGame: {
              ...patchedState.priceGame!,
              auction: {
                ...patchedState.priceGame!.auction!,
                lots: hydratedLots
              }
            }
          };
        }
      }

      this.gameState.set(patchedState);

      for (const req of pendingFetches) {
        this.fetchClientMedia(req.mediaId).then((media) => {
          if (!media?.image) return;
          this.gameState.update((current) => {
            if (current.phase !== 'QUESTION' || current.gameMode !== 'was_letzte_preis' || !current.priceGame) {
              return current;
            }
            if (req.kind === 'item') {
              if (
                current.priceGame.currentItem?.mediaId !== req.mediaId ||
                current.priceGame.currentItem?.roundIndex !== req.roundIndex
              ) {
                return current;
              }
              return {
                ...current,
                priceGame: {
                  ...current.priceGame,
                  currentItem: {
                    ...current.priceGame.currentItem,
                    image: media.image ?? current.priceGame.currentItem.image
                  }
                }
              };
            } else {
              const lots = current.priceGame.auction?.lots;
              if (!lots?.some(l => l.mediaId === req.mediaId && l.roundIndex === req.roundIndex && !l.image)) {
                return current;
              }
              return {
                ...current,
                priceGame: {
                  ...current.priceGame,
                  auction: {
                    ...current.priceGame.auction!,
                    lots: lots.map(l =>
                      l.mediaId === req.mediaId && l.roundIndex === req.roundIndex && !l.image
                        ? { ...l, image: media.image }
                        : l
                    )
                  }
                }
              };
            }
          });
        });
      }
      return;
    }

    if (incomingState.phase === 'QUESTION' && aq && aq.mediaId && !aq.image && !aq.audio) {
      const cached = this.mediaCache.get(aq.mediaId);
      if (cached) {
        this.gameState.set({
          ...incomingState,
          activeQuestion: {
            ...aq,
            image: cached.image,
            audio: cached.audio
          }
        });
        return;
      }

      // Apply question text & state immediately while fetching media in parallel
      this.gameState.set(incomingState);
      const targetMediaId = aq.mediaId;
      this.fetchClientMedia(targetMediaId).then((media) => {
        if (!media) return;
        this.gameState.update((current) => {
          if (current.phase !== 'QUESTION' || current.activeQuestion?.mediaId !== targetMediaId) {
            return current;
          }
          return {
            ...current,
            activeQuestion: {
              ...current.activeQuestion,
              image: media.image ?? current.activeQuestion.image,
              audio: media.audio ?? current.activeQuestion.audio
            }
          };
        });
      });
      return;
    }

    this.gameState.set(incomingState);
  }

  private getFilteredChatForPlayer(teamId?: number): ChatMessage[] {
    return this.chatMessages().filter(m => m.teamId === undefined || (teamId !== undefined && m.teamId === teamId));
  }

  gameState = signal<GameState>(this.createInitialGameState());
  chatMessages = signal<ChatMessage[]>([]);

  // Team Mode Signals
  teamMode = signal<boolean>(false);
  maxTeamsLimit = signal<number>(4);
  maxPlayersPerTeam = signal<number>(2);
  teamsArray = computed(() => {
    const limit = this.maxTeamsLimit();
    const arr = [];
    for (let i = 1; i <= limit; i++) {
      arr.push(i);
    }
    return arr;
  });

  // Current user's player ID (peer.id)
  myPlayerId = signal<string | null>(null);

  // Helper signal to get the current player's profile
  me = computed(() => {
    const myId = this.myPlayerId();
    return this.players().find(p => p.id === myId) || null;
  });

  private getPeerOptions(): any {
    const host = window.location.hostname;
    const secure = window.location.protocol === 'https:';
    const port = window.location.port
      ? parseInt(window.location.port, 10)
      : (secure ? 443 : 80);

    return {
      host,
      port,
      path: '/peerjs',
      secure,
      debug: 1,
      config: {
        iceServers: this.iceServers
      }
    };
  }

  private fetchIceServers() {
    this.iceServersReady = new Promise<void>((resolve) => {
      const timeout = setTimeout(() => resolve(), 600);
      this.http.get<{ iceServers: any[] }>('/api/webrtc/ice-servers').subscribe({
        next: (res) => {
          clearTimeout(timeout);
          if (res && res.iceServers) {
            this.iceServers = res.iceServers;
          }
          resolve();
        },
        error: (err) => {
          clearTimeout(timeout);
          console.warn('Could not fetch custom ICE servers from backend, using default STUN', err);
          resolve();
        }
      });
    });
  }

  private stripCategories(categories: Category[]): Category[] {
    return categories.map(cat => ({
      name: cat.name,
      questions: (cat.questions || []).map(q => ({
        value: q.value,
        text: '',
        answer: '',
      }))
    }));
  }

  private stripBoards(boards: Category[][]): Category[][] {
    return boards.map(board => this.stripCategories(board));
  }

  // Debounce timer for broadcastPlayerList during rapid joins
  private broadcastPlayerListTimer: any = null;
  private readonly BROADCAST_DEBOUNCE_MS = 300;
  private buzzerActiveTime: number = 0; // Host: tracks when buzzer was activated for current question/unlock

  // HTTP Polling Fallback System
  private isPolling = false;
  private pollOwnerId: string | null = null;
  private pollTimer: any = null;
  private reconnectingOldIds = new Set<string>();

  private startPolling(myId: string) {
    if (this.isPolling && this.pollOwnerId === myId) return;
    this.stopPolling();
    this.isPolling = true;
    this.pollOwnerId = myId;
    this.pollNext(myId);
  }

  private stopPolling() {
    this.isPolling = false;
    this.pollOwnerId = null;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private pollNext(myId: string) {
    if (!this.isPolling || this.pollOwnerId !== myId) return;

    this.http.get<{ messages: Array<{ senderId: string, message: any }> }>(`/api/p2p/poll/${encodeURIComponent(myId)}`).subscribe({
      next: (res) => {
        if (!this.isPolling || this.pollOwnerId !== myId) return;
        if (res && res.messages) {
          for (const item of res.messages) {
            this.handleRelayedMessage(item.senderId, item.message);
          }
        }
        this.pollTimer = setTimeout(() => this.pollNext(myId), 50);
      },
      error: (err) => {
        if (!this.isPolling || this.pollOwnerId !== myId) return;
        console.warn('HTTP poll failed, retrying in 1.5s...', err);
        this.pollTimer = setTimeout(() => this.pollNext(myId), 1500);
      }
    });
  }

  private handleRelayedMessage(senderId: string, msg: any) {
    if (!msg || typeof msg !== 'object') return;
    if (this.isHost()) {
      if (msg.type === 'JOIN_REQ') {
        const relayConn = new HttpRelayConnection(
          senderId,
          this.myPlayerId()!,
          this.http,
          msg.payload
        );
        this.handleIncomingConnection(relayConn);
      } else {
        const conn = this.hostConnectionMap.get(senderId);
        if (conn && conn instanceof HttpRelayConnection) {
          conn.trigger('data', msg);
        }
      }
    } else {
      if (this.clientConnection && this.clientConnection instanceof HttpRelayConnection && senderId === this.clientConnection.peer) {
        this.clientConnection.trigger('data', msg);
      }
    }
  }

  private handleIncomingConnection(conn: any) {
    const metadata = conn.metadata || {};
    const playerId = conn.peer;
    const rawName = typeof metadata.name === 'string' ? metadata.name : 'Unbekannt';
    const playerName = rawName.trim() || 'Unbekannt';
    const playerColor = this.sanitizeColor(metadata.color, '#0052cc');
    const playerAvatar = this.sanitizeAvatar(metadata.avatar);

    // Validate player name length and characters (Host authority validation — applies to all joins and reconnects)
    const nameRegex = /^[a-zA-Z0-9_\-\säöüÄÖÜß]+$/;
    if (playerName.length < 2 || playerName.length > 14 || !nameRegex.test(playerName)) {
      conn.send({
        type: 'JOIN_ACK',
        senderId: this.myPlayerId()!,
        payload: { success: false, reason: 'invalid_name' }
      });
      setTimeout(() => conn.close(true), 500);
      return;
    }

    const originalPlayerId = typeof metadata.originalPlayerId === 'string' ? metadata.originalPlayerId : '';
    const reconnectToken = typeof metadata.reconnectToken === 'string' ? metadata.reconnectToken : '';
    let existingPlayerIndex = -1;

    // 1. Authenticated fast reconnect via secret reconnectToken (works even before Host heartbeat marks offline!)
    if (originalPlayerId && reconnectToken) {
      const expectedToken = this.playerReconnectTokens.get(originalPlayerId);
      if (expectedToken && expectedToken === reconnectToken) {
        existingPlayerIndex = this.players().findIndex(
          p => !p.isHost && p.id === originalPlayerId
        );
      }
    }

    // 2. Fallback reconnect for OFFLINE players by ID or name
    if (existingPlayerIndex === -1 && originalPlayerId) {
      existingPlayerIndex = this.players().findIndex(
        p => !p.isHost && p.isOffline && p.id === originalPlayerId
      );
    }

    if (existingPlayerIndex === -1 && playerName) {
      existingPlayerIndex = this.players().findIndex(
        p => !p.isHost && p.isOffline && p.name.trim().toLowerCase() === playerName.toLowerCase()
      );
    }

    if (existingPlayerIndex !== -1) {
      const existingPlayer = this.players()[existingPlayerIndex];
      const oldPlayerId = existingPlayer.id;

      // Mark old ID as reconnecting so closing oldConn doesn't wipe votes/selector
      this.reconnectingOldIds.add(oldPlayerId);

      const oldConn = this.hostConnectionMap.get(oldPlayerId);
      this.hostConnectionMap.delete(oldPlayerId);
      this.hostConnectionMap.set(playerId, conn);

      this.lastSeenMap.delete(oldPlayerId);
      this.lastSeenMap.set(playerId, Date.now());

      const nextReconnectToken = this.playerReconnectTokens.get(oldPlayerId) || this.generateUniqueId('rt_');
      this.playerReconnectTokens.delete(oldPlayerId);
      this.playerReconnectTokens.set(playerId, nextReconnectToken);

      if (oldConn && oldConn !== conn) {
        try {
          if (oldConn instanceof HttpRelayConnection) {
            oldConn.close(true);
          } else {
            oldConn.close();
          }
        } catch (e) {
          console.warn('Error closing old connection during reconnect:', e);
        }
      }
      setTimeout(() => this.reconnectingOldIds.delete(oldPlayerId), 1000);

      // Update player list with new Peer ID, clear isOffline
      const updatedPlayers = [...this.players()];
      updatedPlayers[existingPlayerIndex] = {
        ...existingPlayer,
        id: playerId,
        name: playerName,
        color: playerColor,
        avatar: playerAvatar,
        isOffline: false
      };
      this.players.set(updatedPlayers);

      // Migrate ALL game state references from oldPlayerId -> playerId
      const currentGameState = this.gameState();
      let stateChanged = false;
      let updatedBuzzedPlayerId = currentGameState.buzzedPlayerId;
      let updatedLockedOutPlayerIds = [...currentGameState.lockedOutPlayerIds];
      let updatedActiveSelectorId = currentGameState.activeSelectorId;
      const updatedVotes: { [key: string]: string[] } = {};
      let updatedHistory = currentGameState.history || [];

      if (currentGameState.buzzedPlayerId === oldPlayerId) {
        updatedBuzzedPlayerId = playerId;
        stateChanged = true;
      }
      if (currentGameState.lockedOutPlayerIds.includes(oldPlayerId)) {
        updatedLockedOutPlayerIds = currentGameState.lockedOutPlayerIds.map(id => id === oldPlayerId ? playerId : id);
        stateChanged = true;
      }
      if (currentGameState.activeSelectorId === oldPlayerId) {
        updatedActiveSelectorId = playerId;
        stateChanged = true;
      }
      for (const [k, voters] of Object.entries(currentGameState.votes || {})) {
        if (voters.includes(oldPlayerId)) {
          updatedVotes[k] = voters.map(id => id === oldPlayerId ? playerId : id);
          stateChanged = true;
        } else {
          updatedVotes[k] = voters;
        }
      }
      if (updatedHistory.some(ev => ev.playerId === oldPlayerId)) {
        updatedHistory = updatedHistory.map(ev => ev.playerId === oldPlayerId ? { ...ev, playerId } : ev);
        stateChanged = true;
      }

      let updatedPriceGame = currentGameState.priceGame;
      if (updatedPriceGame) {
        let pgChanged = false;
        let nextSubmitted = updatedPriceGame.submittedPlayerIds;
        if (nextSubmitted?.includes(oldPlayerId)) {
          nextSubmitted = nextSubmitted.map(id => id === oldPlayerId ? playerId : id);
          pgChanged = true;
        }
        if (this.hostPriceGuesses.has(oldPlayerId)) {
          const guessVal = this.hostPriceGuesses.get(oldPlayerId)!;
          this.hostPriceGuesses.delete(oldPlayerId);
          this.hostPriceGuesses.set(playerId, guessVal);
        }
        let nextAuction = updatedPriceGame.auction;
        if (nextAuction) {
          let auctionChanged = false;
          const nextBudgets = { ...nextAuction.budgets };
          if (Object.prototype.hasOwnProperty.call(nextBudgets, oldPlayerId)) {
            nextBudgets[playerId] = nextBudgets[oldPlayerId];
            delete nextBudgets[oldPlayerId];
            auctionChanged = true;
          }
          let nextHighBidderId = nextAuction.highBidderId;
          if (nextHighBidderId === oldPlayerId) {
            nextHighBidderId = playerId;
            auctionChanged = true;
          }
          let nextLots = nextAuction.lots;
          if (nextLots.some(l => l.winnerId === oldPlayerId)) {
            nextLots = nextLots.map(l => l.winnerId === oldPlayerId ? { ...l, winnerId: playerId } : l);
            auctionChanged = true;
          }
          if (auctionChanged) {
            nextAuction = {
              ...nextAuction,
              budgets: nextBudgets,
              highBidderId: nextHighBidderId,
              lots: nextLots
            };
            pgChanged = true;
          }
        }
        if (pgChanged) {
          updatedPriceGame = {
            ...updatedPriceGame,
            submittedPlayerIds: nextSubmitted,
            auction: nextAuction
          };
          stateChanged = true;
        }
      }

      if (stateChanged) {
        this.gameState.set({
          ...currentGameState,
          buzzedPlayerId: updatedBuzzedPlayerId,
          lockedOutPlayerIds: updatedLockedOutPlayerIds,
          activeSelectorId: updatedActiveSelectorId,
          votes: updatedVotes,
          history: updatedHistory,
          priceGame: updatedPriceGame
        });
      }

      // Acknowledge the connection with assigned ID, secret reconnectToken, players list, sanitized gameState, and chatHistory
      const ackMessage: P2pMessage = {
        type: 'JOIN_ACK',
        senderId: this.myPlayerId()!,
        payload: {
          success: true,
          assignedPlayerId: playerId,
          reconnectToken: nextReconnectToken,
          players: updatedPlayers,
          teamMode: this.teamMode(),
          maxTeamsLimit: this.maxTeamsLimit(),
          maxPlayersPerTeam: this.maxPlayersPerTeam(),
          gameState: this.sanitizeGameStateForClient(this.gameState()),
          chatHistory: this.getFilteredChatForPlayer(existingPlayer.teamId)
        }
      };
      conn.send(ackMessage);

      this.debouncedBroadcastPlayerList();
      this.debouncedBroadcastGameState();
      this.setupMessageListener(conn, playerId);
      return;
    }

    // Check if there is an ACTIVE player with the same name (case-insensitive)
    const isNameTaken = this.players().some(
      p => !p.isOffline && p.name.trim().toLowerCase() === playerName.toLowerCase()
    );

    if (isNameTaken) {
      conn.send({
        type: 'JOIN_ACK',
        senderId: this.myPlayerId()!,
        payload: { success: false, reason: 'name_taken' }
      });
      setTimeout(() => conn.close(true), 500);
      return;
    }

    // Check if player limit is reached (excludes the host/owner)
    const maxAllowed = this.teamMode()
      ? this.maxTeamsLimit() * this.maxPlayersPerTeam()
      : this.maxPlayersLimit;

    if (this.hostConnectionMap.size >= maxAllowed) {
      conn.send({
        type: 'JOIN_ACK',
        senderId: this.myPlayerId()!,
        payload: { success: false, reason: 'lobby_full' }
      });
      setTimeout(() => conn.close(true), 500);
      return;
    }

    // 1. Add connection to host map & generate secret reconnect token
    this.hostConnectionMap.set(playerId, conn);
    this.lastSeenMap.set(playerId, Date.now());
    const newReconnectToken = this.generateUniqueId('rt_');
    this.playerReconnectTokens.set(playerId, newReconnectToken);

    // 2. Assign to first team with empty slot if in team mode
    let teamId: number | undefined = undefined;
    if (this.teamMode()) {
      for (let t = 1; t <= this.maxTeamsLimit(); t++) {
        const teamCount = this.players().filter(p => p.teamId === t).length;
        if (teamCount < this.maxPlayersPerTeam()) {
          teamId = t;
          break;
        }
      }
      if (teamId === undefined) teamId = 1;
    }

    // 3. Add player to the list (and initialize auction starting budget if in Bazar/Auction mode)
    const activeState = this.gameState();
    const isAuctionMode =
      activeState.gameMode === 'was_letzte_preis' &&
      activeState.priceGame?.playStyle === 'auction' &&
      Boolean(activeState.priceGame?.auction);
    let initialScore = 0;
    let joinedMidAuction = false;

    if (isAuctionMode && activeState.priceGame?.auction) {
      const startBudget = activeState.priceGame.auction.startBudget;
      initialScore = startBudget;
      joinedMidAuction = activeState.phase !== 'LOBBY';
      this.gameState.set({
        ...activeState,
        priceGame: {
          ...activeState.priceGame,
          auction: {
            ...activeState.priceGame.auction,
            budgets: {
              ...activeState.priceGame.auction.budgets,
              [playerId]: startBudget
            }
          }
        }
      });
    }

    const updatedPlayers = [
      ...this.players(),
      { id: playerId, name: playerName, color: playerColor, avatar: playerAvatar, isHost: false, score: initialScore, teamId, isOffline: false, ping: 0 }
    ];
    this.players.set(updatedPlayers);

    // 4. Acknowledge the connection with assigned ID, reconnectToken, players, sanitized gameState, and chatHistory
    const ackMessage: P2pMessage = {
      type: 'JOIN_ACK',
      senderId: this.myPlayerId()!,
      payload: {
        success: true,
        assignedPlayerId: playerId,
        reconnectToken: newReconnectToken,
        players: updatedPlayers,
        teamMode: this.teamMode(),
        maxTeamsLimit: this.maxTeamsLimit(),
        maxPlayersPerTeam: this.maxPlayersPerTeam(),
        gameState: this.sanitizeGameStateForClient(this.gameState()),
        chatHistory: this.getFilteredChatForPlayer(teamId)
      }
    };
    conn.send(ackMessage);

    // 5. Broadcast updated player list (and updated auction budgets if late-joining)
    this.debouncedBroadcastPlayerList();
    if (joinedMidAuction) {
      this.debouncedBroadcastGameState();
    }

    // 6. Handle messages from this client
    this.setupMessageListener(conn, playerId);
  }




  constructor() {
    this.fetchIceServers();

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        const state = this.connectionState();
        if (state !== 'connected') return;

        if (this.isHost()) {
          // Grant connected clients a grace window when Host tab wakes from browser throttling
          const now = Date.now();
          this.lastHeartbeatCheckTime = now;
          this.lastSeenMap.forEach((seen, id) => {
            this.lastSeenMap.set(id, Math.max(seen, now - 10000));
          });
          if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
            try {
              this.peer.reconnect();
            } catch (e) {
              console.warn('Host peer reconnect on visibility failed:', e);
            }
          }
        } else {
          // Client woke up: verify connection or immediately trigger reconnect
          const connDead = !this.clientConnection || !this.clientConnection.open;
          const staleMs = this.lastHostMessageAt > 0 ? Date.now() - this.lastHostMessageAt : 0;
          if (connDead || staleMs > 15000) {
            this.triggerClientReconnect();
          } else {
            this.sendPingToHost();
          }
        }
      });
    }

    // Attempt session restoration if there is a saved session
    if (sessionStorage.getItem('jeopardy_p2p_session')) {
      this.tryRestoreSession();
    }

    // Automatically save session state whenever relevant signals change
    effect(() => {
      const state = this.connectionState();
      const code = this.roomCode();
      const isHost = this.isHost();
      const myId = this.myPlayerId();
      const playersList = this.players();
      const gState = this.gameState();
      const tMode = this.teamMode();
      const maxTeams = this.maxTeamsLimit();
      const maxPerTeam = this.maxPlayersPerTeam();

      if (state === 'connected' && code) {
        const me = playersList.find(p => p.id === myId) || null;
        const sessionData = {
          role: isHost ? 'host' : 'client',
          roomCode: code,
          playerName: me ? me.name : (isHost ? 'Host' : 'Spieler'),
          playerColor: me ? me.color : '#f1b814',
          playerAvatar: me ? (me.avatar || '') : '',
          myPlayerId: myId,
          reconnectToken: !isHost ? this.myReconnectToken : undefined,
          teamMode: tMode,
          maxPlayers: this.maxPlayersLimit,
          maxTeamsLimit: maxTeams,
          maxPlayersPerTeam: maxPerTeam,
          players: playersList,
          // Strip large base64 media from sessionStorage to avoid QuotaExceededError across browsers
          gameState: this.sanitizeGameStateForClient(gState, true)
        };
        try {
          sessionStorage.setItem('jeopardy_p2p_session', JSON.stringify(sessionData));
        } catch (err) {
          console.warn('Could not persist session to sessionStorage (quota exceeded):', err);
        }
      } else if (state === 'disconnected' || state === 'error') {
        sessionStorage.removeItem('jeopardy_p2p_session');
      }
    });

    // Ping/Pong & liveness monitor for Clients
    let pingInterval: any = null;
    effect(() => {
      const state = this.connectionState();
      const isHost = this.isHost();

      if (state === 'connected' && !isHost) {
        if (this.lastHostMessageAt === 0) {
          this.lastHostMessageAt = Date.now();
        }
        if (!pingInterval) {
          pingInterval = setInterval(() => {
            if (this.connectionState() !== 'connected' || this.isHost()) return;
            const silenceMs = this.lastHostMessageAt > 0 ? Date.now() - this.lastHostMessageAt : 0;
            if (silenceMs > 15000 || !this.clientConnection || !this.clientConnection.open) {
              console.warn(`Client detected stale/silent host connection (${silenceMs}ms), reconnecting...`);
              this.triggerClientReconnect();
              return;
            }
            this.sendPingToHost();
          }, 3000);
        }
      } else {
        if (pingInterval) {
          clearInterval(pingInterval);
          pingInterval = null;
          this.myPing.set(0);
        }
      }
    });
  }

  private triggerClientReconnect() {
    if (this.isHost() || this.isIntentionalDisconnect || this.wasKicked() || this.isReconnecting) {
      return;
    }
    const hasSavedSession = sessionStorage.getItem('jeopardy_p2p_session');
    if (!hasSavedSession) {
      this.disconnect();
      this.hostDisconnected.set(true);
      return;
    }

    this.isReconnecting = true;
    this.stopHeartbeat();
    this.connectionState.set('connecting');

    this.tryRestoreSession().then((success) => {
      this.isReconnecting = false;
      if (!success) {
        const hadJoinError = Boolean(this.errorMessage());
        this.disconnect();
        if (!hadJoinError && !this.wasKicked()) {
          this.hostDisconnected.set(true);
        }
      }
    }).catch(() => {
      this.isReconnecting = false;
      this.disconnect();
      if (!this.wasKicked()) {
        this.hostDisconnected.set(true);
      }
    });
  }

  /**
   * Attempt to restore session from sessionStorage
   */
  tryRestoreSession(): Promise<boolean> {
    const dataStr = sessionStorage.getItem('jeopardy_p2p_session');
    this.logDebug('tryRestoreSession called. Session data from storage:', dataStr);
    if (!dataStr) return Promise.resolve(false);

    try {
      const session = JSON.parse(dataStr);
      if (!session || !session.roomCode) {
        this.logDebug('Session data invalid, removing session.');
        sessionStorage.removeItem('jeopardy_p2p_session');
        this.connectionState.set('disconnected');
        return Promise.resolve(false);
      }

      this.connectionState.set('connecting');

      if (session.role === 'host') {
        this.logDebug('Restoring host room...');
        return this.restoreHostRoom(session);
      } else {
        this.logDebug('Restoring client room...');
        return this.restoreClientRoom(session);
      }
    } catch (e: any) {
      this.logDebug('Failed to parse saved session, error:', e.message);
      console.error('Failed to parse saved session:', e);
      sessionStorage.removeItem('jeopardy_p2p_session');
      this.connectionState.set('disconnected');
      return Promise.resolve(false);
    }
  }

  private restoreHostRoom(session: any): Promise<boolean> {
    const attemptId = ++this.connectionAttemptId;
    return new Promise(async (resolve) => {
      this.cleanupForReconnection();
      await this.iceServersReady;
      if (attemptId !== this.connectionAttemptId) {
        resolve(false);
        return;
      }

      // Restore hostFullBoards
      const fullBoardsStr = sessionStorage.getItem('jeopardy_host_full_boards');
      if (fullBoardsStr) {
        try {
          this.hostFullBoards = JSON.parse(fullBoardsStr);
        } catch (e) {
          console.warn('Failed to parse hostFullBoards from sessionStorage', e);
        }
      }

      this.maxPlayersLimit = session.maxPlayers;
      this.teamMode.set(session.teamMode);
      this.maxTeamsLimit.set(session.maxTeamsLimit);
      this.maxPlayersPerTeam.set(session.maxPlayersPerTeam);
      this.wasKicked.set(false);
      this.hostDisconnected.set(false);
      this.connectionState.set('connecting');
      this.errorMessage.set('');

      const formattedCode = session.roomCode.toUpperCase().trim();
      let settled = false;

      // Initialize Peer with host room code
      this.peer = new Peer(formattedCode, this.getPeerOptions());

      this.peer.on('open', (id) => {
        if (attemptId !== this.connectionAttemptId) return;
        settled = true;
        this.isHost.set(true);
        this.roomCode.set(id);
        this.myPlayerId.set(id);
        this.startPolling(id);

        // Restore players, marking non-host players offline until they reconnect
        const restoredPlayers = (session.players || []).map((p: Player) => {
          if (p.id === id) {
            return p;
          }
          return { ...p, isOffline: true };
        });
        this.players.set(restoredPlayers);

        // Restore game state (re-hydrating question media from hostFullBoards if stripped)
        if (session.gameState) {
          this.gameState.set(this.hydrateHostActiveQuestion(session.gameState));
        }

        this.connectionState.set('connected');
        this.setupHostListeners();
        this.startHostHeartbeatCheck();

        if (this.gameState().phase !== 'LOBBY') {
          this.router.navigate(['/game']);
        }
        resolve(true);
      });

      this.peer.on('disconnected', () => {
        if (attemptId !== this.connectionAttemptId || this.isIntentionalDisconnect) return;
        if (this.peer && !this.peer.destroyed && this.connectionState() === 'connected') {
          setTimeout(() => {
            if (this.peer && !this.peer.destroyed && this.peer.disconnected && this.connectionState() === 'connected') {
              try {
                this.peer.reconnect();
              } catch (e) {
                console.warn('Host peer signaling reconnect failed:', e);
              }
            }
          }, 1000);
        }
      });

      this.peer.on('error', (err: any) => {
        if (attemptId !== this.connectionAttemptId) return;
        const isNonFatal = err.type === 'negotiation-failed' ||
                            err.type === 'webrtc' ||
                            err.type === 'connection-closed' ||
                            err.type === 'network' ||
                            err.type === 'socket-error' ||
                            (err.message && (err.message.includes('Negotiation') || err.message.includes('ICE') || err.message.includes('WebRTC')));
        if (settled || isNonFatal) {
          console.warn('Ignoring non-fatal PeerJS Restore Host error:', err);
          return;
        }

        settled = true;
        console.error('PeerJS Restore Host Error:', err);
        this.connectionState.set('error');
        if (err.type === 'unavailable-id') {
          this.errorMessage.set(`Wiederherstellung fehlgeschlagen: Raumcode "${formattedCode}" belegt.`);
        } else {
          this.errorMessage.set('Verbindung zum Signalisierungsserver bei Wiederherstellung fehlgeschlagen.');
        }
        sessionStorage.removeItem('jeopardy_p2p_session');
        resolve(false);
      });
    });
  }

  private restoreClientRoom(session: any): Promise<boolean> {
    this.logDebug('[Client] restoreClientRoom started with session:', session);
    const formattedCode = session.roomCode.toUpperCase().trim();
    const savedToken = typeof session.reconnectToken === 'string'
      ? session.reconnectToken
      : (this.myReconnectToken || '');
    if (savedToken) {
      this.myReconnectToken = savedToken;
    }

    return this.connectToHostWithFallback(
      formattedCode,
      {
        name: session.playerName,
        color: session.playerColor,
        avatar: session.playerAvatar || '',
        originalPlayerId: session.myPlayerId,
        reconnectToken: savedToken
      },
      true
    ).then(() => true).catch(() => false);
  }

  /**
   * Unified client connection flow: tries WebRTC first, seamlessly falls back to HTTP Relay
   * even if PeerJS signaling WebSocket fails/hangs or WebRTC DataChannel times out.
   */
  private connectToHostWithFallback(formattedCode: string, metadata: any, isRestore: boolean): Promise<void> {
    const attemptId = ++this.connectionAttemptId;
    return new Promise(async (resolve, reject) => {
      if (isRestore) {
        this.cleanupForReconnection();
      } else {
        this.disconnect();
        // disconnect() incremented connectionAttemptId; capture new id? Actually check below via local attemptId after disconnect
      }

      const activeAttemptId = ++this.connectionAttemptId;
      this.wasKicked.set(false);
      this.hostDisconnected.set(false);
      this.connectionState.set('connecting');
      this.errorMessage.set('');

      await this.iceServersReady;
      if (activeAttemptId !== this.connectionAttemptId) {
        reject(new Error('Superseded'));
        return;
      }

      let settled = false;
      let fallbackStarted = false;
      let webrtcAbandoned = false;
      let webrtcConn: DataConnection | null = null;
      let webrtcFallbackTimer: any = null;
      let overallTimeout: any = null;

      const clearTimers = () => {
        if (webrtcFallbackTimer) {
          clearTimeout(webrtcFallbackTimer);
          webrtcFallbackTimer = null;
        }
        if (overallTimeout) {
          clearTimeout(overallTimeout);
          overallTimeout = null;
        }
      };

      const finishSuccess = () => {
        if (settled || activeAttemptId !== this.connectionAttemptId) return;
        settled = true;
        clearTimers();
        this.lastHostMessageAt = Date.now();
        resolve();
      };

      const finishError = (err: any) => {
        if (settled || activeAttemptId !== this.connectionAttemptId) return;
        settled = true;
        clearTimers();
        if (isRestore && !this.errorMessage()) {
          // Keep errorMessage clean unless JOIN_ACK explicitly rejected
        }
        reject(err);
      };

      const startHttpRelayFallback = (reason: string) => {
        if (settled || fallbackStarted || activeAttemptId !== this.connectionAttemptId) return;
        fallbackStarted = true;
        webrtcAbandoned = true;
        if (webrtcFallbackTimer) {
          clearTimeout(webrtcFallbackTimer);
          webrtcFallbackTimer = null;
        }

        console.warn(`Falling back to HTTP relay (${reason})...`);

        if (webrtcConn) {
          try {
            webrtcConn.close();
          } catch (e) {}
          webrtcConn = null;
        }

        // Use a dedicated relay peer ID so an abandoned WebRTC DataConnection can never collide on Host
        const relayId = this.generateUniqueId('relay_');
        this.myPlayerId.set(relayId);

        const relayConn = new HttpRelayConnection(
          formattedCode,
          relayId,
          this.http,
          metadata
        );

        this.clientConnection = relayConn;
        this.startPolling(relayId);
        this.setupClientListeners(relayConn as any, formattedCode, finishSuccess, finishError, activeAttemptId);

        relayConn.send({
          type: 'JOIN_REQ',
          senderId: relayId,
          payload: metadata
        });
      };

      // Overall 15s connection budget
      overallTimeout = setTimeout(() => {
        if (!settled && activeAttemptId === this.connectionAttemptId && this.connectionState() === 'connecting') {
          // IMPORTANT: reject BEFORE disconnect(). disconnect() bumps connectionAttemptId, which makes
          // finishError() a silent no-op - the caller's promise would never settle and the user
          // would get no error message at all.
          const message = isRestore
            ? 'Wiederverbindung fehlgeschlagen: Der Spielraum antwortet nicht mehr.'
            : 'Spielraum nicht gefunden oder der Host antwortet nicht. Bitte prüfe den Raumcode.';
          finishError(new Error('Timeout connecting to host'));
          this.disconnect();
          this.errorMessage.set(message);
        }
      }, 15000);

      // Start WebRTC fallback deadline immediately (covers signaling socket stall OR WebRTC ICE failure)
      webrtcFallbackTimer = setTimeout(() => {
        startHttpRelayFallback('WebRTC timeout');
      }, isRestore ? 2200 : 1800);

      try {
        this.peer = new Peer(this.getPeerOptions());
      } catch (e) {
        startHttpRelayFallback('Peer init error');
        return;
      }

      this.peer.on('open', (myId) => {
        if (settled || fallbackStarted || activeAttemptId !== this.connectionAttemptId) return;
        this.myPlayerId.set(myId);

        try {
          webrtcConn = this.peer!.connect(formattedCode, {
            metadata,
            reliable: true
          });
        } catch (e) {
          startHttpRelayFallback('Peer.connect exception');
          return;
        }

        if (!webrtcConn) {
          startHttpRelayFallback('Peer.connect returned null');
          return;
        }

        // Attach data/message listener immediately BEFORE open so early JOIN_ACK is never lost
        this.setupClientMessageListener(webrtcConn, finishSuccess, finishError, activeAttemptId, () => !webrtcAbandoned);

        webrtcConn.on('open', () => {
          if (webrtcAbandoned || fallbackStarted || settled || activeAttemptId !== this.connectionAttemptId) {
            try { webrtcConn?.close(); } catch (e) {}
            return;
          }
          if (webrtcFallbackTimer) {
            clearTimeout(webrtcFallbackTimer);
            webrtcFallbackTimer = null;
          }
          this.clientConnection = webrtcConn;
          this.setupClientLifecycleListeners(webrtcConn!, finishError, activeAttemptId);
          this.startHeartbeat();
        });

        webrtcConn.on('error', () => {
          if (!webrtcAbandoned && !fallbackStarted && !settled && this.connectionState() === 'connecting') {
            startHttpRelayFallback('WebRTC connection error');
          }
        });

        webrtcConn.on('close', () => {
          if (!webrtcAbandoned && !fallbackStarted && !settled && this.connectionState() === 'connecting') {
            startHttpRelayFallback('WebRTC closed before open');
          }
        });
      });

      this.peer.on('error', (err: any) => {
        if (settled || fallbackStarted || activeAttemptId !== this.connectionAttemptId) return;
        const isTransient = err.type === 'negotiation-failed' ||
                            err.type === 'webrtc' ||
                            err.type === 'connection-closed';
        if (isTransient) {
          console.warn('Ignoring transient PeerJS Client Error:', err);
          return;
        }
        // Any signaling / peer-unavailable / network error triggers immediate HTTP Relay fallback
        startHttpRelayFallback(`PeerJS error: ${err.type || err.message || 'unknown'}`);
      });

      void attemptId;
    });
  }

  /**
   * Initialize a new room as Host
   */
  hostRoom(
    roomCode: string,
    hostName: string,
    hostColor: string,
    hostAvatar: string,
    maxPlayers: number,
    teamMode: boolean,
    maxPlayersPerTeam: number,
    buzzerTimeout: number,
    deductPointsOnTimeout: boolean,
    autoStartTimer: boolean,
    selectedQuizzes: { id: string; name: string; icon: string; gameMode?: GameMode; categoriesCount: number; questionsCount: number; }[],
    deductPointsOnWrong: boolean = true,
    gameMode: GameMode = 'jeopardy',
    priceOverbidRule: boolean = true,
    priceStyle: PricePlayStyle = 'guess',
    auctionBudget: number = 1100,
    auctionStep: number = 10
  ): Promise<void> {
    return new Promise(async (resolve, reject) => {
      this.disconnect();
      const attemptId = ++this.connectionAttemptId;

      this.maxPlayersLimit = maxPlayers;
      this.teamMode.set(gameMode === 'was_letzte_preis' ? false : teamMode);
      this.maxTeamsLimit.set(maxPlayers);
      this.maxPlayersPerTeam.set(maxPlayersPerTeam);

      this.gameState.set({
        ...this.createInitialGameState(),
        gameMode,
        buzzerTimeout,
        deductPointsOnTimeout,
        deductPointsOnWrong,
        autoStartTimer,
        timerActive: false,
        selectedQuizzes,
        priceGame: gameMode === 'was_letzte_preis' ? {
          subPhase: 'GUESSING',
          currentRoundIndex: 0,
          totalRounds: 0,
          currentItem: null,
          submittedPlayerIds: [],
          revealedGuesses: [],
          allOverbid: false,
          roundWinners: [],
          overbidRule: priceOverbidRule,
          exactBonus: 1,
          playStyle: priceStyle,
          auction: priceStyle === 'auction' ? this.freshAuction({
            startBudget: Number.isFinite(auctionBudget) && auctionBudget > 0 ? Math.max(10, Math.min(1000000, this.round2(auctionBudget))) : 1100,
            step: Number.isFinite(auctionStep) && auctionStep > 0 ? Math.max(0.01, Math.min(100000, this.round2(auctionStep))) : 10
          }) : null
        } : null
      });

      this.wasKicked.set(false);
      this.hostDisconnected.set(false);
      this.connectionState.set('connecting');
      this.errorMessage.set('');

      await this.iceServersReady;
      if (attemptId !== this.connectionAttemptId) {
        reject(new Error('Superseded'));
        return;
      }

      const formattedCode = roomCode.toUpperCase().trim();
      const safeHostColor = this.sanitizeColor(hostColor, '#f1b814');
      const safeHostAvatar = this.sanitizeAvatar(hostAvatar);
      let settled = false;

      // Initialize Peer with the custom room code
      this.peer = new Peer(formattedCode, this.getPeerOptions());

      this.peer.on('open', (id) => {
        if (attemptId !== this.connectionAttemptId) return;
        settled = true;
        this.isHost.set(true);
        this.roomCode.set(id);
        this.myPlayerId.set(id);

        // Log lobby creation on the backend
        this.http.post('/api/lobby/create', { roomCode: id, gameMode }).subscribe({
          error: (err) => console.warn('Failed to log lobby creation:', err)
        });

        this.startPolling(id);
        this.connectionState.set('connected');
        this.startHostHeartbeatCheck();

        // Add host as the first player in the list
        this.players.set([{
          id: id,
          name: hostName,
          color: safeHostColor,
          avatar: safeHostAvatar,
          isHost: true,
          score: 0,
          ping: 0
        }]);

        // Listen for incoming player connections
        this.setupHostListeners();
        resolve();
      });

      this.peer.on('disconnected', () => {
        if (attemptId !== this.connectionAttemptId || this.isIntentionalDisconnect) return;
        if (this.peer && !this.peer.destroyed && this.connectionState() === 'connected') {
          setTimeout(() => {
            if (this.peer && !this.peer.destroyed && this.peer.disconnected && this.connectionState() === 'connected') {
              try {
                this.peer.reconnect();
              } catch (e) {
                console.warn('Host peer signaling reconnect failed:', e);
              }
            }
          }, 1000);
        }
      });

      this.peer.on('error', (err: any) => {
        if (attemptId !== this.connectionAttemptId) return;
        const isNonFatal = err.type === 'negotiation-failed' ||
                            err.type === 'webrtc' ||
                            err.type === 'connection-closed' ||
                            err.type === 'network' ||
                            err.type === 'socket-error' ||
                            (err.message && (err.message.includes('Negotiation') || err.message.includes('ICE') || err.message.includes('WebRTC')));
        if (settled || isNonFatal) {
          console.warn('Ignoring non-fatal PeerJS Host error:', err);
          return;
        }

        settled = true;
        console.error('PeerJS Host Error:', err);
        this.connectionState.set('error');
        if (err.type === 'unavailable-id') {
          this.errorMessage.set(`Raumcode "${formattedCode}" wird bereits verwendet.`);
        } else {
          this.errorMessage.set('Verbindung zum Signalisierungsserver fehlgeschlagen.');
        }
        reject(err);
      });
    });
  }

  /**
   * Connect to an existing room as Client
   */
  joinRoom(roomCode: string, playerName: string, playerColor: string, playerAvatar: string): Promise<void> {
    const formattedCode = roomCode.toUpperCase().trim();
    return this.connectToHostWithFallback(
      formattedCode,
      { name: playerName, color: playerColor, avatar: playerAvatar },
      false
    );
  }

  /**
   * Disconnect and cleanup all connections
   */
  disconnect() {
    this.connectionAttemptId++;
    this.isIntentionalDisconnect = true;
    this.isReconnecting = false;
    this.lastHostMessageAt = 0;
    this.selectQuestionSeq++;

    try {
      this.stopHostTimer();
      this.stopPolling();
      this.stopHeartbeat();
      this.stopHostHeartbeatCheck();
      if (this.broadcastPlayerListTimer) {
        clearTimeout(this.broadcastPlayerListTimer);
        this.broadcastPlayerListTimer = null;
      }
      if (this.broadcastGameStateTimer) {
        clearTimeout(this.broadcastGameStateTimer);
        this.broadcastGameStateTimer = null;
      }

      sessionStorage.removeItem('jeopardy_p2p_session');
      sessionStorage.removeItem('jeopardy_host_full_boards');

      // Reset state before closing connections so close handlers never trigger auto-reconnect
      this.roomCode.set(null);
      this.isHost.set(false);
      this.connectionState.set('disconnected');
      this.players.set([]);
      this.myPlayerId.set(null);
      this.myReconnectToken = null;
      this.teamMode.set(false);
      this.maxTeamsLimit.set(4);
      this.maxPlayersPerTeam.set(2);
      this.chatMessages.set([]);
      this.gameState.set(this.createInitialGameState());
      this.hostFullBoards = [];
      this.hostPriceGuesses.clear();
      this.playerReconnectTokens.clear();
      this.mediaCache.clear();
      this.pendingMediaFetches.clear();

      // Client disconnect
      if (this.clientConnection) {
        try {
          if (this.clientConnection instanceof HttpRelayConnection) {
            this.clientConnection.close(true);
          } else {
            this.clientConnection.close();
          }
        } catch (e) {}
        this.clientConnection = null;
      }

      // Host disconnect
      this.hostConnectionMap.forEach(conn => {
        try {
          if (conn instanceof HttpRelayConnection) {
            conn.close(true);
          } else {
            conn.close();
          }
        } catch (e) {}
      });
      this.hostConnectionMap.clear();
      this.reconnectingOldIds.clear();

      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (e) {}
        this.peer = null;
      }
    } finally {
      this.isIntentionalDisconnect = false;
    }
  }

  cleanupForReconnection() {
    this.isIntentionalDisconnect = true;
    try {
      this.stopHostTimer();
      this.stopPolling();
      this.stopHeartbeat();
      this.stopHostHeartbeatCheck();

      // Client disconnect
      if (this.clientConnection) {
        try {
          if (this.clientConnection instanceof HttpRelayConnection) {
            this.clientConnection.close(true);
          } else {
            this.clientConnection.close();
          }
        } catch (e) {}
        this.clientConnection = null;
      }

      // Host disconnect
      this.hostConnectionMap.forEach(conn => {
        try {
          if (conn instanceof HttpRelayConnection) {
            conn.close(true);
          } else {
            conn.close();
          }
        } catch (e) {}
      });
      this.hostConnectionMap.clear();

      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (e) {}
        this.peer = null;
      }
    } finally {
      this.isIntentionalDisconnect = false;
    }
  }

  /**
   * Host Connection Listener: handle incoming guests
   */
  private setupHostListeners() {
    if (!this.peer) return;

    this.peer.on('connection', (conn) => {
      if (conn.open) {
        this.handleIncomingConnection(conn);
      } else {
        conn.on('open', () => {
          this.handleIncomingConnection(conn);
        });
      }
    });
  }

  /**
   * Client Connection Listener: handle connection to Host (used for HttpRelayConnection)
   */
  private setupClientListeners(
    conn: DataConnection,
    _targetRoomCode: string,
    resolve: () => void,
    reject: (err: any) => void,
    attemptId: number
  ) {
    this.clientConnection = conn;

    const setup = () => {
      if (attemptId !== this.connectionAttemptId) return;
      this.setupClientMessageListener(conn, resolve, reject, attemptId);
      this.setupClientLifecycleListeners(conn, reject, attemptId);
      this.startHeartbeat();
    };

    if (conn.open) {
      setup();
    } else {
      conn.on('open', setup);
    }
  }

  private setupClientLifecycleListeners(
    conn: DataConnection,
    reject: (err: any) => void,
    attemptId: number
  ) {
    conn.on('close', () => {
      if (this.isIntentionalDisconnect || attemptId !== this.connectionAttemptId || this.clientConnection !== conn) {
        return;
      }
      this.stopHeartbeat();
      if (this.wasKicked() || this.errorMessage()) {
        this.disconnect();
        return;
      }
      if (this.connectionState() === 'connecting') {
        // Still establishing connection; overall timeout or fallback will handle it
        return;
      }
      this.triggerClientReconnect();
    });

    conn.on('error', (err) => {
      if (this.isIntentionalDisconnect || attemptId !== this.connectionAttemptId || this.clientConnection !== conn) {
        return;
      }
      this.stopHeartbeat();
      console.error('DataConnection Error:', err);
      if (this.connectionState() === 'connected' && sessionStorage.getItem('jeopardy_p2p_session')) {
        this.triggerClientReconnect();
      } else if (this.connectionState() === 'connecting') {
        reject(err);
      }
    });
  }

  /**
   * Message handling for Host
   */
  private setupMessageListener(conn: DataConnection, playerId: string) {
    conn.on('data', (data: any) => {
      if (this.hostConnectionMap.get(playerId) !== conn) return;

      const msg = data as P2pMessage;
      if (!msg || typeof msg !== 'object') return;
      const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};

      this.lastSeenMap.set(playerId, Date.now());

      if ((msg.type as any) === 'HEARTBEAT' || (msg.type as any) === 'PING' || (msg.type as any) === 'PONG') {
        if (msg.type === 'PING' && typeof payload.timestamp === 'number') {
          const pongMsg: P2pMessage = {
            type: 'PONG' as any,
            senderId: this.myPlayerId() || 'HOST',
            payload: { timestamp: payload.timestamp }
          };
          conn.send(pongMsg);

          if (typeof payload.lastPing === 'number' && Number.isFinite(payload.lastPing)) {
            const safePing = Math.max(0, Math.min(9999, Math.round(payload.lastPing)));
            const existing = this.players().find(p => p.id === playerId);
            const prevPing = existing?.ping ?? 0;
            if (Math.abs(prevPing - safePing) >= 5) {
              const updatedPlayers = this.players().map(p => {
                if (p.id === playerId) {
                  return { ...p, ping: safePing };
                }
                return p;
              });
              this.players.set(updatedPlayers);
              this.debouncedBroadcastPlayerList();
            }
          }
        }
        return;
      }

      switch (msg.type) {
        case 'BUZZ':
          this.handleHostBuzzer(playerId);
          break;
        case 'SELECT_TEAM':
          if (typeof payload.teamId === 'number') {
            this.handleHostSelectTeam(playerId, payload.teamId);
          }
          break;
        case 'CHAT_MSG':
          this.handleHostChatMessage(playerId, msg);
          break;
        case 'VOTE_QUESTION':
          if (typeof payload.categoryIndex === 'number' && typeof payload.questionIndex === 'number') {
            this.handleHostVoteQuestion(playerId, payload.categoryIndex, payload.questionIndex);
          }
          break;
        case 'SUBMIT_PRICE_GUESS':
          if (typeof payload.guess === 'number' && Number.isFinite(payload.guess)) {
            this.handleHostPriceGuess(playerId, payload.guess);
          }
          break;
        case 'SUBMIT_BID':
          if (typeof payload.amount === 'number' && Number.isFinite(payload.amount)) {
            this.handleHostBid(playerId, payload.amount);
          }
          break;
        default:
          break;
      }
    });

    conn.on('close', () => {
      if (this.isIntentionalDisconnect || this.reconnectingOldIds.has(playerId)) {
        return;
      }
      if (this.hostConnectionMap.get(playerId) !== conn) {
        return;
      }
      this.lastSeenMap.delete(playerId);
      this.hostConnectionMap.delete(playerId);
      const updatedPlayers = this.players().map(p => {
        if (p.id === playerId) {
          return { ...p, isOffline: true };
        }
        return p;
      });
      this.players.set(updatedPlayers);
      this.broadcastPlayerList();
      this.handlePlayerDisconnect(playerId);
    });
  }

  /**
   * Message handling for Client
   */
  private setupClientMessageListener(
    conn: DataConnection,
    resolve: () => void,
    reject: (err: any) => void,
    attemptId: number,
    isConnectionActive?: () => boolean
  ) {
    conn.on('data', (data: any) => {
      if (attemptId !== this.connectionAttemptId) return;
      if (isConnectionActive && !isConnectionActive()) return;
      if (this.clientConnection && this.clientConnection !== conn) return;
      const msg = data as P2pMessage;
      if (!msg || typeof msg !== 'object') return;

      this.lastHostMessageAt = Date.now();

      if ((msg.type as any) === 'HEARTBEAT' || (msg.type as any) === 'PONG') {
        if (msg.type === 'PONG' && msg.payload && typeof msg.payload.timestamp === 'number') {
          const rtt = Math.max(0, Date.now() - msg.payload.timestamp);
          this.myPing.set(Math.round(rtt / 2));
        }
        return;
      }

      switch (msg.type) {
        case 'JOIN_ACK':
          if (msg.payload?.success) {
            if (typeof msg.payload.assignedPlayerId === 'string' && msg.payload.assignedPlayerId) {
              this.myPlayerId.set(msg.payload.assignedPlayerId);
            }
            if (typeof msg.payload.reconnectToken === 'string' && msg.payload.reconnectToken) {
              this.myReconnectToken = msg.payload.reconnectToken;
            }
            if (Array.isArray(msg.payload.players)) {
              this.players.set(msg.payload.players as Player[]);
            }
            this.clientConnection = conn;
            this.connectionState.set('connected');
            this.roomCode.set(this.clientConnection?.peer || null);
            this.teamMode.set(msg.payload.teamMode || false);
            this.maxTeamsLimit.set(msg.payload.maxTeamsLimit || 4);
            this.maxPlayersPerTeam.set(msg.payload.maxPlayersPerTeam || 2);
            if (msg.payload.gameState) {
              this.applyClientGameState(msg.payload.gameState);
              if (msg.payload.gameState.phase !== 'LOBBY') {
                this.router.navigate(['/game']);
              }
            }
            if (msg.payload.chatHistory) {
              this.chatMessages.set(msg.payload.chatHistory);
            }
            resolve();
          } else {
            if (msg.payload?.reason === 'lobby_full') {
              this.errorMessage.set('Diese Lobby ist leider bereits voll.');
            } else if (msg.payload?.reason === 'name_taken') {
              this.errorMessage.set('Dieser Name ist in dieser Lobby bereits vergeben.');
            } else if (msg.payload?.reason === 'invalid_name') {
              this.errorMessage.set('Der Name ist ungültig (2-14 Zeichen, nur Buchstaben, Zahlen, Leerzeichen, _ und -).');
            } else {
              this.errorMessage.set('Verbindung von der Lobby abgelehnt.');
            }
            const errMsg = this.errorMessage();
            // reject() first: disconnect() bumps connectionAttemptId and would turn it into a no-op
            reject(new Error(msg.payload?.reason || 'declined'));
            this.disconnect();
            this.errorMessage.set(errMsg);
          }
          break;
        case 'PLAYER_LIST':
          this.players.set(msg.payload as Player[]);
          break;
        case 'START_GAME':
          this.applyClientGameState(msg.payload as GameState);
          this.router.navigate(['/game']);
          break;
        case 'GAME_STATE':
        case 'SYNC_STATE':
          this.applyClientGameState(msg.payload as GameState);
          break;
        case 'TIMER_TICK':
          if (msg.payload && typeof msg.payload === 'object') {
            this.gameState.update(s => ({
              ...s,
              timerSeconds: msg.payload.timerSeconds !== undefined ? msg.payload.timerSeconds : s.timerSeconds,
              timerActive: msg.payload.timerActive !== undefined ? msg.payload.timerActive : s.timerActive
            }));
          }
          break;
        case 'FORCE_RECONNECT':
          this.triggerClientReconnect();
          break;
        case 'KICK':
          this.wasKicked.set(true);
          this.disconnect();
          this.router.navigate(['/']);
          break;
        case 'CHAT_MSG':
          if (msg.payload) {
            this.chatMessages.update(msgs => [...msgs.slice(-199), msg.payload as ChatMessage]);
          }
          break;
        default:
          break;
      }
    });
  }

  private sendPingToHost() {
    if (!this.clientConnection || !this.clientConnection.open) return;
    const msg: P2pMessage = {
      type: 'PING' as any,
      senderId: this.myPlayerId() || '',
      payload: {
        timestamp: Date.now(),
        lastPing: this.myPing()
      }
    };
    this.clientConnection.send(msg);
  }

  /**
   * Host: Debounced broadcast of the player list.
   * When many players join in rapid succession, this batches all updates
   * into a single broadcast after a 300ms quiet period, avoiding O(n²) message storms.
   */
  private debouncedBroadcastPlayerList() {
    if (this.broadcastPlayerListTimer) {
      clearTimeout(this.broadcastPlayerListTimer);
    }
    this.broadcastPlayerListTimer = setTimeout(() => {
      this.broadcastPlayerListTimer = null;
      this.broadcastPlayerList();
    }, this.BROADCAST_DEBOUNCE_MS);
  }

  /**
   * Host: Debounced broadcast of the game state.
   * Same debounce logic as player list to batch rapid reconnection state updates.
   */
  private broadcastGameStateTimer: any = null;
  private debouncedBroadcastGameState() {
    if (this.broadcastGameStateTimer) {
      clearTimeout(this.broadcastGameStateTimer);
    }
    this.broadcastGameStateTimer = setTimeout(() => {
      this.broadcastGameStateTimer = null;
      this.broadcast({
        type: 'GAME_STATE',
        senderId: this.myPlayerId()!,
        payload: this.gameState()
      });
    }, this.BROADCAST_DEBOUNCE_MS);
  }

  /**
   * Host: Broadcast player list to all connected clients
   */
  private broadcastPlayerList() {
    this.broadcast({
      type: 'PLAYER_LIST',
      senderId: this.myPlayerId()!,
      payload: this.players()
    });
  }

  /**
   * Host: Send a message to all connected clients
   */
  broadcast(message: P2pMessage) {
    if (!this.isHost()) return;

    const outboundMessage: P2pMessage =
      (message.type === 'GAME_STATE' || message.type === 'START_GAME' || message.type === 'SYNC_STATE') && message.payload
        ? { ...message, payload: this.sanitizeGameStateForClient(message.payload as GameState) }
        : message;

    // Collect HTTP relay receivers for batch sending
    const httpRelayReceivers: string[] = [];

    this.hostConnectionMap.forEach((conn) => {
      if (conn.open) {
        if (conn instanceof HttpRelayConnection) {
          httpRelayReceivers.push(conn.peer);
        } else {
          try {
            conn.send(outboundMessage);
          } catch (err) {
            console.warn(`Failed to send WebRTC message to peer ${conn.peer}:`, err);
          }
        }
      }
    });

    // Batch send to all HTTP relay players in a single request
    if (httpRelayReceivers.length > 0) {
      this.http.post('/api/p2p/send-batch', {
        senderId: this.myPlayerId()!,
        receiverIds: httpRelayReceivers,
        message: outboundMessage
      }).subscribe({
        error: (err) => console.error('Failed to send batch HTTP relay message:', err)
      });
    }
  }

  broadcastToTeam(message: P2pMessage, teamId: number) {
    if (!this.isHost()) return;

    const httpRelayReceivers: string[] = [];
    const teamPlayerIds = this.players()
      .filter(p => !p.isHost && p.teamId === teamId)
      .map(p => p.id);

    this.hostConnectionMap.forEach((conn) => {
      if (conn.open && teamPlayerIds.includes(conn.peer)) {
        if (conn instanceof HttpRelayConnection) {
          httpRelayReceivers.push(conn.peer);
        } else {
          try {
            conn.send(message);
          } catch (err) {
            console.warn(`Failed to send team WebRTC message to peer ${conn.peer}:`, err);
          }
        }
      }
    });

    if (httpRelayReceivers.length > 0) {
      this.http.post('/api/p2p/send-batch', {
        senderId: this.myPlayerId()!,
        receiverIds: httpRelayReceivers,
        message: message
      }).subscribe({
        error: (err) => console.error('Failed to send team batch HTTP relay message:', err)
      });
    }
  }

  /**
   * Client: Send a message to the Host
   */
  sendToHost(message: P2pMessage) {
    if (this.isHost() || !this.clientConnection || !this.clientConnection.open) return;
    try {
      this.clientConnection.send(message);
    } catch (err) {
      console.warn('Failed to send message to host:', err);
    }
  }

  /**
   * Client: Trigger buzzer
   */
  buzz() {
    this.sendToHost({
      type: 'BUZZ',
      senderId: this.myPlayerId()!,
      payload: {}
    });
  }

  /**
   * Host: Kick a player from the lobby
   */
  kickPlayer(playerId: string) {
    if (!this.isHost()) return;
    const conn = this.hostConnectionMap.get(playerId);
    this.hostConnectionMap.delete(playerId);
    this.lastSeenMap.delete(playerId);
    this.playerReconnectTokens.delete(playerId);

    // Handle disconnect/selector advance BEFORE removing the player from players() so teamId is still visible
    this.handlePlayerDisconnect(playerId, true);

    this.players.set(this.players().filter(p => p.id !== playerId));
    this.broadcastPlayerList();

    if (conn) {
      try {
        conn.send({
          type: 'KICK',
          senderId: this.myPlayerId()!,
          payload: {}
        });
        setTimeout(() => {
          try {
            if (conn instanceof HttpRelayConnection) {
              conn.close(true);
            } else {
              conn.close();
            }
          } catch (e) {}
        }, 300);
      } catch (e) {
        console.warn('Error sending KICK message or closing connection:', e);
      }
    }
  }

  private timerId: any = null;

  unlockBuzzer() {
    if (!this.isHost()) return;
    this.buzzerActiveTime = Date.now();
    const current = this.gameState();
    const nextState: GameState = {
      ...current,
      buzzerLocked: false,
      audioPlaying: false
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  toggleQuestionAudio() {
    if (!this.isHost()) return;
    const current = this.gameState();
    if (!current.activeQuestion) return;

    const nextState: GameState = {
      ...current,
      audioPlaying: !current.audioPlaying
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  startHostTimer() {
    this.stopHostTimer(false);
    const current = this.gameState();

    // If buzzerTimeout is 0 (disabled), do not start interval/timer
    if (current.buzzerTimeout === 0) {
      const nextState = {
        ...current,
        timerSeconds: null,
        timerActive: false
      };
      this.gameState.set(nextState);
      this.broadcast({
        type: 'GAME_STATE',
        senderId: this.myPlayerId()!,
        payload: nextState
      });
      return;
    }

    // Set initial timer seconds
    const nextState = {
      ...current,
      timerSeconds: current.buzzerTimeout,
      timerActive: true
    };
    this.gameState.set(nextState);

    this.timerId = setInterval(() => {
      const state = this.gameState();
      if (state.timerSeconds !== null && state.timerSeconds > 0) {
        const nextSeconds = state.timerSeconds - 1;
        const updatedState = {
          ...state,
          timerSeconds: nextSeconds,
          timerActive: true
        };
        this.gameState.set(updatedState);

        if (nextSeconds <= 0) {
          this.handleHostTimerTimeout();
        } else {
          // Broadcast lightweight TIMER_TICK instead of the full GameState every second
          this.broadcast({
            type: 'TIMER_TICK',
            senderId: this.myPlayerId()!,
            payload: { timerSeconds: nextSeconds, timerActive: true }
          });
        }
      } else {
        this.stopHostTimer();
      }
    }, 1000);

    // Initial broadcast of starting timer state
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  stopHostTimer(resetState: boolean = true) {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (!resetState) return;
    const current = this.gameState();
    if (current.timerSeconds !== null || current.timerActive) {
      const nextState = {
        ...current,
        timerSeconds: null,
        timerActive: false
      };
      this.gameState.set(nextState);
    }
  }

  startTimerManually() {
    if (!this.isHost()) return;
    this.startHostTimer();
  }

  private handleHostTimerTimeout() {
    this.stopHostTimer();
    const current = this.gameState();
    if (current.gameMode === 'was_letzte_preis' && current.phase === 'QUESTION' && current.priceGame?.subPhase === 'GUESSING') {
      this.revealPriceGuesses();
      return;
    }
    if (current.gameMode === 'was_letzte_preis' && current.phase === 'QUESTION' && current.priceGame?.subPhase === 'AUCTION_BIDDING') {
      this.closeAuctionLot();
      return;
    }
    const playerId = current.buzzedPlayerId;
    if (!playerId || !current.activeQuestion || current.showAnswer) return;

    const allowDeduction = current.deductPointsOnWrong !== false;
    const shouldDeduct = allowDeduction && (!current.isInitialTurn || current.deductPointsOnTimeout);
    const value = current.activeQuestion.value;

    if (shouldDeduct && value > 0) {
      const updatedPlayers = this.players().map(p => {
        if (p.id === playerId) {
          return { ...p, score: p.score - value };
        }
        return p;
      });
      this.players.set(updatedPlayers);
      this.broadcastPlayerList();
    }

    // Reduce pixelation if enabled on wrong/timeout
    let updatedActiveQuestion = current.activeQuestion;
    if (updatedActiveQuestion.pixelate && updatedActiveQuestion.reducePixelationOnWrong) {
      const currentStrength = updatedActiveQuestion.pixelateStrength ?? 80;
      const amount = updatedActiveQuestion.reducePixelationAmount ?? 5;
      updatedActiveQuestion = {
        ...updatedActiveQuestion,
        pixelateStrength: Math.max(1, currentStrength - amount)
      };
    }

    // Add to lock out lists
    const lockedOutPlayers = [...(current.lockedOutPlayerIds || [])];
    if (!lockedOutPlayers.includes(playerId)) {
      lockedOutPlayers.push(playerId);
    }

    const lockedOutTeams = [...(current.lockedOutTeamIds || [])];
    const player = this.players().find(p => p.id === playerId);
    if (this.teamMode() && player && player.teamId !== undefined) {
      if (!lockedOutTeams.includes(player.teamId)) {
        lockedOutTeams.push(player.teamId);
      }
    }

    const activePlayers = this.players().filter(p => !p.isHost && !p.isOffline);
    const allLockedOut = this.teamMode()
      ? this.teamsArray().every(teamId => {
          const teamPlayers = activePlayers.filter(p => p.teamId === teamId);
          if (teamPlayers.length === 0) return true;
          return lockedOutTeams.includes(teamId);
        })
      : activePlayers.every(p => lockedOutPlayers.includes(p.id));

    let nextState: GameState;
    if (allLockedOut) {
      const questionKey = `${current.activeQuestion.categoryIndex}-${current.activeQuestion.questionIndex}`;
      const answeredQuestions = current.answeredQuestions.includes(questionKey)
        ? current.answeredQuestions
        : [...current.answeredQuestions, questionKey];
      nextState = {
        ...current,
        activeQuestion: updatedActiveQuestion,
        showAnswer: true,
        buzzedPlayerId: null,
        buzzerLocked: true,
        timerSeconds: null,
        isInitialTurn: false,
        lockedOutPlayerIds: lockedOutPlayers,
        lockedOutTeamIds: lockedOutTeams,
        answeredQuestions,
        lastAnswerResult: {
          correct: false,
          playerName: '',
          value
        }
      };
    } else {
      if (!current.isInitialTurn) {
        this.buzzerActiveTime = Date.now();
      }
      nextState = {
        ...current,
        activeQuestion: updatedActiveQuestion,
        buzzedPlayerId: null,
        buzzerLocked: current.isInitialTurn,
        timerSeconds: null,
        isInitialTurn: false,
        lockedOutPlayerIds: lockedOutPlayers,
        lockedOutTeamIds: lockedOutTeams,
        audioPlaying: false
      };
    }

    if (shouldDeduct && value > 0) {
      const categoryName = current.categories[current.activeQuestion.categoryIndex]?.name || 'Unbekannt';
      const timeoutEvent: GameEvent = {
        type: 'AWARD',
        timestamp: Date.now(),
        playerId,
        playerName: player ? player.name : 'Spieler',
        value: -value,
        categoryName
      };

      nextState = {
        ...nextState,
        history: [...(nextState.history || []), timeoutEvent]
      };
    }

    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  private handleHostBuzzer(playerId: string) {
    if (!this.isHost()) return;
    const current = this.gameState();

    if (current.isInitialTurn || current.buzzerLocked) return;

    if (current.lockedOutPlayerIds && current.lockedOutPlayerIds.includes(playerId)) {
      return;
    }

    const player = this.players().find(p => p.id === playerId);
    if (this.teamMode() && player && player.teamId && current.lockedOutTeamIds && current.lockedOutTeamIds.includes(player.teamId)) {
      return;
    }

    if (current.phase === 'QUESTION' && current.buzzedPlayerId === null) {
      const reactionTime = Date.now() - this.buzzerActiveTime;
      const buzzEvent: GameEvent = {
        type: 'BUZZ',
        timestamp: Date.now(),
        playerId,
        playerName: player ? player.name : 'Spieler',
        value: reactionTime
      };

      const nextState: GameState = {
        ...current,
        buzzedPlayerId: playerId,
        buzzerLocked: true,
        audioPlaying: true,
        history: [...(current.history || []), buzzEvent]
      };
      this.gameState.set(nextState);

      // Start countdown timer (which updates gameState and broadcasts with timerSeconds set)
      if (current.buzzerTimeout > 0) {
        this.startHostTimer();
      } else {
        this.broadcast({
          type: 'GAME_STATE',
          senderId: this.myPlayerId()!,
          payload: this.gameState()
        });
      }
    }
  }

  getNextSelectorId(currentState: GameState): string | null {
    const activePlayers = this.players().filter(p => !p.isHost && !p.isOffline);
    if (activePlayers.length === 0) return this.myPlayerId(); // Fallback to host

    if (this.teamMode()) {
      // Rotate through teams that have active players
      const activeTeams = [...new Set(activePlayers.filter(p => p.teamId !== undefined).map(p => p.teamId!))].sort((a, b) => a - b);
      if (activeTeams.length === 0) return this.myPlayerId();

      const currentSelector = currentState.activeSelectorId;
      if (!currentSelector || !currentSelector.startsWith('team-')) {
        return `team-${activeTeams[0]}`;
      }

      const currentTeamId = parseInt(currentSelector.replace('team-', ''), 10);
      const currentIndex = activeTeams.indexOf(currentTeamId);
      if (currentIndex === -1) {
        return `team-${activeTeams[0]}`;
      }
      const nextIndex = (currentIndex + 1) % activeTeams.length;
      return `team-${activeTeams[nextIndex]}`;
    } else {
      // Rotate through active players
      const currentSelector = currentState.activeSelectorId;
      const currentIndex = activePlayers.findIndex(p => p.id === currentSelector);
      if (currentIndex === -1) {
        return activePlayers[0].id;
      }
      const nextIndex = (currentIndex + 1) % activePlayers.length;
      return activePlayers[nextIndex].id;
    }
  }

  handlePlayerDisconnect(playerId: string, isKicked: boolean = false) {
    if (!this.isHost()) return;
    const current = this.gameState();

    // Remove their votes
    const nextVotes = { ...current.votes };
    let votesChanged = false;
    for (const key in nextVotes) {
      if (nextVotes[key] && nextVotes[key].includes(playerId)) {
        nextVotes[key] = nextVotes[key].filter(id => id !== playerId);
        votesChanged = true;
      }
    }

    let nextSelector = current.activeSelectorId;
    let selectorChanged = false;

    if (this.teamMode()) {
      const player = this.players().find(p => p.id === playerId);
      if (player && player.teamId !== undefined) {
        const teamPlayers = this.players().filter(
          p => p.id !== playerId && !p.isHost && !p.isOffline && p.teamId === player.teamId
        );
        if (teamPlayers.length === 0 && current.activeSelectorId === `team-${player.teamId}`) {
          nextSelector = this.getNextSelectorId(current);
          selectorChanged = true;
        }
      }
    } else {
      if (current.activeSelectorId === playerId) {
        nextSelector = this.getNextSelectorId(current);
        selectorChanged = true;
      }
    }

    let buzzedChanged = false;
    let nextBuzzedPlayerId = current.buzzedPlayerId;
    let nextBuzzerLocked = current.buzzerLocked;
    let nextIsInitialTurn = current.isInitialTurn;
    let nextTimerSeconds = current.timerSeconds;
    let nextTimerActive = current.timerActive;

    if (isKicked && current.phase === 'QUESTION' && current.buzzedPlayerId === playerId) {
      this.stopHostTimer(false);
      nextBuzzedPlayerId = null;
      nextBuzzerLocked = false;
      nextIsInitialTurn = false;
      nextTimerSeconds = null;
      nextTimerActive = false;
      buzzedChanged = true;
    }

    if (votesChanged || selectorChanged || buzzedChanged) {
      const nextState: GameState = {
        ...current,
        activeSelectorId: nextSelector,
        votes: nextVotes,
        buzzedPlayerId: nextBuzzedPlayerId,
        buzzerLocked: nextBuzzerLocked,
        isInitialTurn: nextIsInitialTurn,
        timerSeconds: nextTimerSeconds,
        timerActive: nextTimerActive
      };
      this.gameState.set(nextState);
      this.broadcast({
        type: 'GAME_STATE',
        senderId: this.myPlayerId()!,
        payload: nextState
      });
    }
  }

  private handleHostVoteQuestion(playerId: string, categoryIndex: number, questionIndex: number) {
    if (!this.isHost()) return;
    const current = this.gameState();
    if (current.phase !== 'BOARD') return;

    // Validate integer bounds against active categories
    if (
      !Number.isInteger(categoryIndex) ||
      !Number.isInteger(questionIndex) ||
      categoryIndex < 0 ||
      categoryIndex >= current.categories.length ||
      questionIndex < 0 ||
      questionIndex >= (current.categories[categoryIndex]?.questions?.length || 0)
    ) {
      return;
    }

    const player = this.players().find(p => p.id === playerId);
    if (!player) return;

    let authorized = false;
    if (this.teamMode()) {
      const activeTeamStr = current.activeSelectorId;
      if (activeTeamStr) {
        const activeTeamId = parseInt(activeTeamStr.replace('team-', ''), 10);
        authorized = player.teamId === activeTeamId;
      }
    } else {
      authorized = current.activeSelectorId === playerId;
    }

    if (!authorized) return;

    const questionKey = `${categoryIndex}-${questionIndex}`;
    if (current.answeredQuestions.includes(questionKey)) return;

    const nextVotes = { ...current.votes };

    if (this.teamMode()) {
      for (const key in nextVotes) {
        if (nextVotes[key] && nextVotes[key].includes(playerId)) {
          nextVotes[key] = nextVotes[key].filter(id => id !== playerId);
        }
      }
      if (!nextVotes[questionKey]) {
        nextVotes[questionKey] = [];
      }
      if (!nextVotes[questionKey].includes(playerId)) {
        nextVotes[questionKey].push(playerId);
      }
    } else {
      for (const key in nextVotes) {
        delete nextVotes[key];
      }
      nextVotes[questionKey] = [playerId];
    }

    const nextState: GameState = {
      ...current,
      votes: nextVotes
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  voteQuestion(categoryIndex: number, questionIndex: number) {
    this.sendToHost({
      type: 'VOTE_QUESTION',
      senderId: this.myPlayerId()!,
      payload: { categoryIndex, questionIndex }
    });
  }

  startGame(boards: Category[][]) {
    if (!this.isHost()) return;
    
    // Save host full boards (wrapped in try/catch to avoid QuotaExceededError with large media)
    this.hostFullBoards = boards;
    try {
      sessionStorage.setItem('jeopardy_host_full_boards', JSON.stringify(boards));
    } catch (err) {
      console.warn('Could not persist full boards to sessionStorage (quota exceeded):', err);
    }

    const current = this.gameState();

    if (current.gameMode === 'was_letzte_preis') {
      this.hostPriceGuesses.clear();
      const items = this.getFlattenedPriceItems(boards);
      if (items.length === 0) return;

      const isAuction = (current.priceGame?.playStyle ?? 'guess') === 'auction' && Boolean(current.priceGame?.auction);
      if (!isAuction) {
        const resetPlayers = this.players().map(p => ({ ...p, score: 0 }));
        this.players.set(resetPlayers);
        this.broadcastPlayerList();
      }

      const initPriceState: GameState = {
        ...current,
        phase: 'QUESTION',
        gameMode: 'was_letzte_preis',
        activeQuestion: null,
        categories: [],
        boards: [],
        answeredQuestions: [],
        lockedOutPlayerIds: [],
        lockedOutTeamIds: [],
        votes: {},
        history: [],
        priceGame: {
          subPhase: 'GUESSING',
          currentRoundIndex: 0,
          totalRounds: items.length,
          currentItem: null,
          submittedPlayerIds: [],
          revealedGuesses: [],
          allOverbid: false,
          roundWinners: [],
          overbidRule: current.priceGame?.overbidRule ?? true,
          exactBonus: current.priceGame?.exactBonus ?? 1,
          playStyle: current.priceGame?.playStyle ?? 'guess',
          auction: this.buildAuctionStart(current.priceGame)
        }
      };
      this.gameState.set(initPriceState);
      if (isAuction) {
        this.applyAuctionStartBudgets();
      }
      this.loadPriceRound(0, true);
      this.router.navigate(['/game']);
      return;
    }

    // Reset all player scores to 0
    const resetPlayers = this.players().map(p => ({ ...p, score: 0 }));
    this.players.set(resetPlayers);
    this.broadcastPlayerList();

    const categories = boards[0] || [];

    // Strip categories and boards to keep the network payload tiny
    const strippedCategories = this.stripCategories(categories);
    const strippedBoards = this.stripBoards(boards);

    const tempStateForSelector: GameState = {
      phase: 'BOARD',
      activeQuestion: null,
      buzzedPlayerId: null,
      buzzerLocked: false,
      answeredQuestions: [],
      lockedOutPlayerIds: [],
      lockedOutTeamIds: [],
      categories: strippedCategories,
      activeSelectorId: null,
      votes: {},
      showAnswer: false,
      lastAnswerResult: null,
      buzzerTimeout: current.buzzerTimeout,
      deductPointsOnTimeout: current.deductPointsOnTimeout,
      deductPointsOnWrong: current.deductPointsOnWrong !== false,
      autoStartTimer: current.autoStartTimer,
      timerActive: false,
      timerSeconds: null,
      isInitialTurn: false,
      audioPlaying: false,
      boards: strippedBoards,
      currentBoardIndex: 0,
      history: []
    };
    const firstSelector = this.getNextSelectorId(tempStateForSelector);

    const initialState: GameState = {
      ...tempStateForSelector,
      activeSelectorId: firstSelector
    };
    this.gameState.set(initialState);
    
    this.broadcast({
      type: 'START_GAME',
      senderId: this.myPlayerId()!,
      payload: initialState
    });

    this.router.navigate(['/game']);
  }

  updateSelectedQuizzes(quizzes: { id: string; name: string; icon: string; gameMode?: GameMode; categoriesCount: number; questionsCount: number; }[]) {
    if (!this.isHost()) return;
    const current = this.gameState();
    const nextState = {
      ...current,
      selectedQuizzes: quizzes
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  nextBoard() {
    if (!this.isHost()) return;
    
    const current = this.gameState();
    if (!current.boards || current.currentBoardIndex === undefined) return;
    const nextIdx = current.currentBoardIndex + 1;
    if (nextIdx >= current.boards.length) return;

    const categories = current.boards[nextIdx];

    // Fix turn changing twice: preserve the current active selector when transitioning to the next board.
    // Fall back to calculating next selector if the current active selector is not set.
    const nextSelector = current.activeSelectorId || this.getNextSelectorId({
      ...current,
      categories,
      answeredQuestions: [],
      lockedOutPlayerIds: [],
      lockedOutTeamIds: [],
      currentBoardIndex: nextIdx,
      votes: {}
    });

    const nextState: GameState = {
      ...current,
      phase: 'BOARD',
      activeQuestion: null,
      showAnswer: false,
      buzzedPlayerId: null,
      buzzerLocked: false,
      timerSeconds: null,
      timerActive: false,
      isInitialTurn: false,
      answeredQuestions: [],
      lockedOutPlayerIds: [],
      lockedOutTeamIds: [],
      votes: {},
      categories,
      currentBoardIndex: nextIdx,
      activeSelectorId: nextSelector,
      lastAnswerResult: null,
      audioPlaying: false
    };

    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  async selectQuestion(categoryIndex: number, questionIndex: number) {
    if (!this.isHost()) return;
    const current = this.gameState();
    const seq = ++this.selectQuestionSeq;

    // Find the player representing the active selector
    let initialBuzzedPlayerId: string | null = null;
    if (this.teamMode()) {
      const activeTeamStr = current.activeSelectorId;
      if (activeTeamStr) {
        const teamId = parseInt(activeTeamStr.replace('team-', ''), 10);
        const player = this.players().find(p => !p.isHost && !p.isOffline && p.teamId === teamId);
        initialBuzzedPlayerId = player ? player.id : null;
      }
    } else {
      initialBuzzedPlayerId = current.activeSelectorId;
    }

    // Lookup full question from our local complete copy
    const currentBoardIndex = current.currentBoardIndex || 0;
    const fullCategory = this.hostFullBoards[currentBoardIndex]?.[categoryIndex];
    const question = fullCategory?.questions?.[questionIndex];

    if (!question) {
      console.error('Question not found in hostFullBoards:', { currentBoardIndex, categoryIndex, questionIndex });
      return;
    }

    this.buzzerActiveTime = Date.now();
    const value = question.value;
    const text = question.text;
    const answer = question.answer;
    const image = question.image || undefined;
    const pixelate = question.pixelate || false;
    const pixelateStrength = question.pixelateStrength || 80;
    const reducePixelationOnWrong = question.reducePixelationOnWrong || false;
    const reducePixelationAmount = question.reducePixelationAmount || 5;
    const zoom = question.zoom || 1.0;
    const rotation = question.rotation || 0;
    const audio = question.audio || undefined;
    const audioStart = question.audioStart;
    const audioEnd = question.audioEnd;
    const audioSpeed = question.audioSpeed;
    const audioPitch = question.audioPitch;

    let nextState: GameState = {
      ...current,
      phase: 'QUESTION',
      activeQuestion: {
        categoryIndex,
        questionIndex,
        value,
        text,
        answer,
        image,
        pixelate,
        pixelateStrength,
        reducePixelationOnWrong,
        reducePixelationAmount,
        zoom,
        rotation,
        audio,
        audioStart,
        audioEnd,
        audioSpeed,
        audioPitch,
        hasImage: Boolean(image),
        hasAudio: Boolean(audio)
      },
      buzzedPlayerId: initialBuzzedPlayerId,
      buzzerLocked: true, // Lock the buzzer so others cannot buzz yet
      lockedOutPlayerIds: [],
      lockedOutTeamIds: [],
      showAnswer: false,
      lastAnswerResult: null,
      isInitialTurn: true, // Initial turn is active
      timerSeconds: current.buzzerTimeout === 0 ? null : current.buzzerTimeout,
      timerActive: current.buzzerTimeout > 0 ? (current.autoStartTimer !== false) : false,
      audioPlaying: true
    };
    this.gameState.set(nextState);

    // Upload heavy media once to ephemeral backend cache so WebRTC & HTTP Relay GAME_STATE stays < 5 KB
    if ((image || audio) && this.roomCode()) {
      try {
        const uploadPromise = firstValueFrom(
          this.http.post<{ mediaId: string }>('/api/p2p/media', {
            roomCode: this.roomCode(),
            image,
            audio
          })
        );
        const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000));
        const result = await Promise.race([uploadPromise, timeoutPromise]);

        if (seq !== this.selectQuestionSeq || this.gameState().phase !== 'QUESTION') {
          return;
        }

        if (result && result.mediaId && nextState.activeQuestion) {
          nextState = {
            ...this.gameState(),
            activeQuestion: {
              ...nextState.activeQuestion,
              mediaId: result.mediaId
            }
          };
          this.gameState.set(nextState);
        }
      } catch (err) {
        console.warn('Failed to upload P2P question media, falling back to inline payload:', err);
        if (seq !== this.selectQuestionSeq || this.gameState().phase !== 'QUESTION') {
          return;
        }
      }
    }

    // Start timer for the initial selector player if auto start is enabled
    if (current.buzzerTimeout > 0 && current.autoStartTimer !== false) {
      this.startHostTimer();
    } else {
      this.broadcast({
        type: 'GAME_STATE',
        senderId: this.myPlayerId()!,
        payload: nextState
      });
    }
  }

  awardPoints(playerId: string, correct: boolean) {
    if (!this.isHost()) return;
    const current = this.gameState();
    if (!current.activeQuestion || current.showAnswer) return;

    this.stopHostTimer(); // STOP TIMEOUT COUNTDOWN

    // 1. Update score of target player
    const value = current.activeQuestion.value;
    const allowDeduction = current.deductPointsOnWrong !== false;
    const scoreDelta = correct ? value : (allowDeduction ? -value : 0);
    if (scoreDelta !== 0) {
      const updatedPlayers = this.players().map(p => {
        if (p.id === playerId) {
          return { ...p, score: p.score + scoreDelta };
        }
        return p;
      });
      this.players.set(updatedPlayers);
      this.broadcastPlayerList();
    }

    // 2. Compute next game state
    const questionKey = `${current.activeQuestion.categoryIndex}-${current.activeQuestion.questionIndex}`;
    const withAnswered = current.answeredQuestions.includes(questionKey)
      ? current.answeredQuestions
      : [...current.answeredQuestions, questionKey];

    let nextState: GameState;
    if (correct) {
      const winnerName = this.players().find(p => p.id === playerId)?.name || 'Ein Spieler';
      nextState = {
        ...current,
        showAnswer: true,
        buzzedPlayerId: null,
        buzzerLocked: true,
        timerSeconds: null,
        isInitialTurn: false,
        answeredQuestions: withAnswered,
        lastAnswerResult: {
          correct: true,
          playerName: winnerName,
          value
        }
      };
    } else {
      let updatedActiveQuestion = current.activeQuestion;
      if (updatedActiveQuestion && updatedActiveQuestion.pixelate && updatedActiveQuestion.reducePixelationOnWrong) {
        const currentStrength = updatedActiveQuestion.pixelateStrength ?? 80;
        const amount = updatedActiveQuestion.reducePixelationAmount ?? 5;
        const newStrength = Math.max(1, currentStrength - amount);
        updatedActiveQuestion = {
          ...updatedActiveQuestion,
          pixelateStrength: newStrength
        };
      }

      const lockedOutPlayers = [...(current.lockedOutPlayerIds || [])];
      if (!lockedOutPlayers.includes(playerId)) {
        lockedOutPlayers.push(playerId);
      }

      const lockedOutTeams = [...(current.lockedOutTeamIds || [])];
      const player = this.players().find(p => p.id === playerId);
      if (this.teamMode() && player && player.teamId !== undefined) {
        if (!lockedOutTeams.includes(player.teamId)) {
          lockedOutTeams.push(player.teamId);
        }
      }

      const activePlayers = this.players().filter(p => !p.isHost && !p.isOffline);
      const allLockedOut = this.teamMode()
        ? this.teamsArray().every(teamId => {
            const teamPlayers = activePlayers.filter(p => p.teamId === teamId);
            if (teamPlayers.length === 0) return true;
            return lockedOutTeams.includes(teamId);
          })
        : activePlayers.every(p => lockedOutPlayers.includes(p.id));

      if (allLockedOut) {
        nextState = {
          ...current,
          activeQuestion: updatedActiveQuestion,
          showAnswer: true,
          buzzedPlayerId: null,
          buzzerLocked: true,
          timerSeconds: null,
          isInitialTurn: false,
          lockedOutPlayerIds: lockedOutPlayers,
          lockedOutTeamIds: lockedOutTeams,
          answeredQuestions: withAnswered,
          lastAnswerResult: {
            correct: false,
            playerName: '',
            value
          }
        };
      } else {
        if (!current.isInitialTurn) {
          this.buzzerActiveTime = Date.now();
        }
        nextState = {
          ...current,
          activeQuestion: updatedActiveQuestion,
          buzzedPlayerId: null,
          buzzerLocked: current.isInitialTurn,
          timerSeconds: null,
          isInitialTurn: false,
          lockedOutPlayerIds: lockedOutPlayers,
          lockedOutTeamIds: lockedOutTeams,
          audioPlaying: false
        };
      }
    }

    const player = this.players().find(p => p.id === playerId);
    const categoryName = current.categories[current.activeQuestion.categoryIndex]?.name || 'Unbekannt';
    const awardEvent: GameEvent = {
      type: 'AWARD',
      timestamp: Date.now(),
      playerId,
      playerName: player ? player.name : 'Spieler',
      value: scoreDelta,
      categoryName
    };

    nextState = {
      ...nextState,
      history: [...(nextState.history || []), awardEvent]
    };

    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  skipQuestion() {
    if (!this.isHost()) return;
    const current = this.gameState();
    if (!current.activeQuestion || current.showAnswer) return;
    this.stopHostTimer();

    const questionKey = `${current.activeQuestion.categoryIndex}-${current.activeQuestion.questionIndex}`;
    const answeredQuestions = current.answeredQuestions.includes(questionKey)
      ? current.answeredQuestions
      : [...current.answeredQuestions, questionKey];

    const nextState: GameState = {
      ...current,
      showAnswer: true,
      buzzedPlayerId: null,
      buzzerLocked: true,
      timerSeconds: null,
      isInitialTurn: false,
      answeredQuestions,
      lastAnswerResult: {
        correct: false,
        playerName: '',
        value: current.activeQuestion.value
      }
    };

    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  backToBoard() {
    if (!this.isHost()) return;
    this.stopHostTimer();
    
    const current = this.gameState();
    
    // Check if the game is completely over (no more questions and no more boards left)
    const totalQuestions = current.categories ? current.categories.reduce((sum, cat) => sum + (cat.questions?.length || 0), 0) : 0;
    const isBoardComplete = current.answeredQuestions.length >= totalQuestions;
    const hasNextBoard = current.boards && current.currentBoardIndex !== undefined && (current.currentBoardIndex + 1 < current.boards.length);

    if (isBoardComplete && !hasNextBoard) {
      this.endGame();
      return;
    }
    
    // Advance active selector
    const nextSelector = this.getNextSelectorId(current);

    const nextState: GameState = {
      ...current,
      phase: 'BOARD',
      activeQuestion: null,
      showAnswer: false,
      buzzedPlayerId: null,
      buzzerLocked: false,
      timerSeconds: null,
      timerActive: false,
      isInitialTurn: false,
      lockedOutPlayerIds: [],
      lockedOutTeamIds: [],
      votes: {}, // Clear votes for the next round
      activeSelectorId: nextSelector,
      lastAnswerResult: null
    };

    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  endGame() {
    if (!this.isHost()) return;
    this.stopHostTimer();
    
    const current = this.gameState();
    const nextState: GameState = {
      ...current,
      phase: 'SUMMARY',
      activeQuestion: null,
      buzzedPlayerId: null,
      buzzerLocked: false,
      timerSeconds: null,
      timerActive: false,
      isInitialTurn: false
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  cancelGame() {
    if (!this.isHost()) return;
    this.stopHostTimer();
    this.hostPriceGuesses.clear();

    const current = this.gameState();
    const isAuction = current.gameMode === 'was_letzte_preis' && current.priceGame?.playStyle === 'auction' && Boolean(current.priceGame?.auction);
    const nextAuction = isAuction ? this.buildAuctionStart(current.priceGame) : null;

    if (isAuction && nextAuction) {
      this.players.set(this.players().map(p => (p.isHost ? p : { ...p, score: nextAuction.startBudget })));
      this.broadcastPlayerList();
    }

    const nextState: GameState = {
      ...current,
      phase: 'LOBBY',
      activeQuestion: null,
      buzzedPlayerId: null,
      buzzerLocked: false,
      timerSeconds: null,
      isInitialTurn: false,
      votes: {},
      priceGame: current.gameMode === 'was_letzte_preis' ? {
        subPhase: 'GUESSING',
        currentRoundIndex: 0,
        totalRounds: 0,
        currentItem: null,
        submittedPlayerIds: [],
        revealedGuesses: [],
        allOverbid: false,
        roundWinners: [],
        overbidRule: current.priceGame?.overbidRule ?? true,
        exactBonus: current.priceGame?.exactBonus ?? 1,
        playStyle: current.priceGame?.playStyle ?? 'guess',
        auction: nextAuction
      } : null
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  // --- WAS LETZTE PREIS? GAME FLOW ---

  submitPriceGuess(guess: number) {
    if (this.isHost()) return;
    if (!Number.isFinite(guess) || guess < 0 || guess > 10000000) return;
    const rounded = Math.round(guess * 100) / 100;
    this.sendToHost({
      type: 'SUBMIT_PRICE_GUESS',
      senderId: this.myPlayerId()!,
      payload: { guess: rounded }
    });
  }

  private handleHostPriceGuess(playerId: string, rawGuess: number) {
    if (!this.isHost()) return;
    const current = this.gameState();
    if (
      current.gameMode !== 'was_letzte_preis' ||
      current.phase !== 'QUESTION' ||
      !current.priceGame ||
      current.priceGame.subPhase !== 'GUESSING'
    ) {
      return;
    }

    const player = this.players().find(p => p.id === playerId && !p.isHost);
    if (!player) return;

    const rounded = Math.max(0, Math.min(10000000, Math.round(rawGuess * 100) / 100));
    this.hostPriceGuesses.set(playerId, rounded);

    const submittedIds = Array.from(this.hostPriceGuesses.keys());
    const nextState: GameState = {
      ...current,
      priceGame: {
        ...current.priceGame,
        submittedPlayerIds: submittedIds
      }
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  private async loadPriceRound(roundIndex: number, isInitialStart: boolean = false) {
    if (!this.isHost()) return;
    const seq = ++this.selectQuestionSeq;
    const items = this.getFlattenedPriceItems();
    const item = items[roundIndex];
    if (!item) {
      this.endGame();
      return;
    }

    this.stopHostTimer(false);
    this.hostPriceGuesses.clear();

    const current = this.gameState();
    const overbidRule = current.priceGame?.overbidRule ?? true;
    const exactBonus = current.priceGame?.exactBonus ?? 1;
    const playStyle: PricePlayStyle = current.priceGame?.playStyle ?? 'guess';
    const isAuction = playStyle === 'auction' && Boolean(current.priceGame?.auction);

    const itemState: PriceItemState = {
      roundIndex,
      totalRounds: items.length,
      title: item.text,
      description: item.description,
      platform: item.platform,
      condition: item.condition,
      category: item.category,
      location: item.location,
      isNegotiable: item.isNegotiable,
      note: item.answer,
      actualPrice: item.value,
      image: item.image || undefined,
      pixelate: item.pixelate || false,
      pixelateStrength: item.pixelateStrength || 80,
      zoom: item.zoom || 1.0,
      rotation: item.rotation || 0,
      hasImage: Boolean(item.image)
    };

    let nextState: GameState = {
      ...current,
      phase: 'QUESTION',
      gameMode: 'was_letzte_preis',
      timerSeconds: current.buzzerTimeout === 0 ? null : current.buzzerTimeout,
      timerActive: current.buzzerTimeout > 0 ? (current.autoStartTimer !== false) : false,
      priceGame: {
        subPhase: isAuction ? 'AUCTION_BIDDING' : 'GUESSING',
        currentRoundIndex: roundIndex,
        totalRounds: items.length,
        currentItem: itemState,
        submittedPlayerIds: [],
        revealedGuesses: [],
        allOverbid: false,
        roundWinners: [],
        overbidRule,
        exactBonus,
        playStyle,
        auction: isAuction
          ? {
              ...current.priceGame!.auction!,
              currentBid: 0,
              highBidderId: null,
              highBidderName: '',
              highBidderColor: '',
              highBidderAvatar: undefined,
              bidCount: 0,
              countdownStage: 0,
              lastBidTimestamp: undefined
            }
          : null
      }
    };
    this.gameState.set(nextState);

    if (item.image && this.roomCode()) {
      try {
        const uploadPromise = firstValueFrom(
          this.http.post<{ mediaId: string }>('/api/p2p/media', {
            roomCode: this.roomCode(),
            image: item.image
          })
        );
        const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000));
        const result = await Promise.race([uploadPromise, timeoutPromise]);

        if (seq !== this.selectQuestionSeq || this.gameState().phase !== 'QUESTION') {
          return;
        }

        if (result && result.mediaId && nextState.priceGame?.currentItem) {
          nextState = {
            ...this.gameState(),
            priceGame: {
              ...this.gameState().priceGame!,
              currentItem: {
                ...nextState.priceGame.currentItem,
                mediaId: result.mediaId
              }
            }
          };
          this.gameState.set(nextState);
        }
      } catch (err) {
        console.warn('Failed to upload P2P price item image:', err);
        if (seq !== this.selectQuestionSeq || this.gameState().phase !== 'QUESTION') {
          return;
        }
      }
    }

    if (current.buzzerTimeout > 0 && current.autoStartTimer !== false) {
      this.startHostTimer();
      if (isInitialStart) {
        this.broadcast({
          type: 'START_GAME',
          senderId: this.myPlayerId()!,
          payload: this.gameState()
        });
      }
    } else {
      this.broadcast({
        type: isInitialStart ? 'START_GAME' : 'GAME_STATE',
        senderId: this.myPlayerId()!,
        payload: this.gameState()
      });
    }
  }

  revealPriceGuesses() {
    if (!this.isHost()) return;
    this.stopHostTimer();
    const current = this.gameState();
    if (current.gameMode !== 'was_letzte_preis' || !current.priceGame) return;

    const nonHostPlayers = this.players().filter(p => !p.isHost);
    const guesses: PriceGuess[] = [];

    for (const p of nonHostPlayers) {
      if (this.hostPriceGuesses.has(p.id)) {
        const val = this.hostPriceGuesses.get(p.id)!;
        guesses.push({
          playerId: p.id,
          playerName: p.name,
          playerColor: p.color,
          playerAvatar: p.avatar,
          guess: val,
          diff: 0,
          isOverbid: false,
          pointsAwarded: 0,
          isWinner: false,
          isExact: false
        });
      }
    }

    guesses.sort((a, b) => a.guess - b.guess);

    const nextState: GameState = {
      ...current,
      timerSeconds: null,
      timerActive: false,
      priceGame: {
        ...current.priceGame,
        subPhase: 'REVEAL_GUESSES',
        revealedGuesses: guesses
      }
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  revealActualPrice() {
    if (!this.isHost()) return;
    this.stopHostTimer();
    const current = this.gameState();
    if (current.gameMode !== 'was_letzte_preis' || !current.priceGame?.currentItem) return;
    if (current.priceGame.subPhase === 'REVEAL_PRICE') return;

    const actualPrice = current.priceGame.currentItem.actualPrice ?? 0;
    const overbidRule = current.priceGame.overbidRule;
    const exactBonus = current.priceGame.exactBonus ?? 1;

    const nonHostPlayers = this.players().filter(p => !p.isHost);
    const rawEntries: PriceGuess[] = [];

    for (const p of nonHostPlayers) {
      if (this.hostPriceGuesses.has(p.id)) {
        const guess = this.hostPriceGuesses.get(p.id)!;
        const diff = Math.round(Math.abs(actualPrice - guess) * 100) / 100;
        const isOverbid = guess > actualPrice + 0.0001;
        const isExact = Math.abs(actualPrice - guess) < 0.01;
        rawEntries.push({
          playerId: p.id,
          playerName: p.name,
          playerColor: p.color,
          playerAvatar: p.avatar,
          guess,
          diff,
          isOverbid,
          pointsAwarded: 0,
          isWinner: false,
          isExact
        });
      }
    }

    const eligible = overbidRule ? rawEntries.filter(e => !e.isOverbid) : rawEntries;
    const allOverbid = overbidRule && rawEntries.length > 0 && eligible.length === 0;
    let winners: string[] = [];

    if (eligible.length > 0) {
      const minDiff = Math.min(...eligible.map(e => e.diff));
      winners = eligible.filter(e => Math.abs(e.diff - minDiff) < 0.001).map(e => e.playerId);
    }

    const scoredEntries = rawEntries.map(e => {
      const isWinner = winners.includes(e.playerId);
      let pointsAwarded = 0;
      if (isWinner) {
        pointsAwarded = 1 + (e.isExact ? exactBonus : 0);
      }
      return {
        ...e,
        isWinner,
        pointsAwarded
      };
    });

    // Sort: valid guesses closest first, then overbids sorted by smallest diff
    scoredEntries.sort((a, b) => {
      if (a.isOverbid !== b.isOverbid) return a.isOverbid ? 1 : -1;
      return a.diff - b.diff;
    });

    // Update player scores & history
    const newEvents: GameEvent[] = [];
    const updatedPlayers = this.players().map(p => {
      const entry = scoredEntries.find(e => e.playerId === p.id);
      if (entry && entry.pointsAwarded > 0) {
        newEvents.push({
          type: 'AWARD',
          timestamp: Date.now(),
          playerId: p.id,
          playerName: p.name,
          value: entry.pointsAwarded,
          categoryName: current.priceGame?.currentItem?.title || 'Produkt'
        });
        return { ...p, score: p.score + entry.pointsAwarded };
      }
      return p;
    });

    this.players.set(updatedPlayers);
    this.broadcastPlayerList();

    const nextState: GameState = {
      ...current,
      timerSeconds: null,
      timerActive: false,
      history: [...(current.history || []), ...newEvents],
      priceGame: {
        ...current.priceGame,
        subPhase: 'REVEAL_PRICE',
        revealedGuesses: scoredEntries,
        allOverbid,
        roundWinners: winners
      }
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  nextPriceRound() {
    if (!this.isHost()) return;
    const current = this.gameState();
    if (current.gameMode !== 'was_letzte_preis' || !current.priceGame) return;
    const nextIdx = current.priceGame.currentRoundIndex + 1;
    if (nextIdx >= current.priceGame.totalRounds) {
      if (current.priceGame.playStyle === 'auction') {
        this.startAuctionReveal();
      } else {
        this.endGame();
      }
      return;
    }
    this.loadPriceRound(nextIdx, false);
  }

  // --- WAS LETZTE PREIS? AUCTION MODE (start budget, ascending bids, reveal at the end) ---

  private round2(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private freshAuction(base: { startBudget: number; step: number }): AuctionState {
    return {
      startBudget: base.startBudget,
      step: base.step,
      currentBid: 0,
      highBidderId: null,
      highBidderName: '',
      highBidderColor: '',
      highBidderAvatar: undefined,
      bidCount: 0,
      countdownStage: 0,
      lastBidTimestamp: undefined,
      budgets: {},
      lots: [],
      revealIndex: -1
    };
  }

  private buildAuctionStart(pg: PriceGameState | null | undefined): AuctionState | null {
    if ((pg?.playStyle ?? 'guess') !== 'auction' || !pg?.auction) return null;
    const fresh = this.freshAuction(pg.auction);
    for (const p of this.players()) {
      if (!p.isHost) fresh.budgets[p.id] = fresh.startBudget;
    }
    return fresh;
  }

  private applyAuctionStartBudgets() {
    const a = this.gameState().priceGame?.auction;
    if (!a) return;
    this.players.set(this.players().map(p => (p.isHost ? p : { ...p, score: a.budgets[p.id] ?? a.startBudget })));
    this.broadcastPlayerList();
  }

  /** Client: place a bid. `amount` is the new total bid (custom bazar bids >= currentBid + step allowed, capped at remaining budget). */
  placeBid(amount: number) {
    if (this.isHost()) return;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) return;
    this.sendToHost({
      type: 'SUBMIT_BID',
      senderId: this.myPlayerId()!,
      payload: { amount: this.round2(amount) }
    });
  }

  private handleHostBid(playerId: string, rawAmount: number) {
    if (!this.isHost()) return;
    const current = this.gameState();
    const pg = current.priceGame;
    const a = pg?.auction;
    if (current.gameMode !== 'was_letzte_preis' || current.phase !== 'QUESTION' || !pg || !a || pg.subPhase !== 'AUCTION_BIDDING') return;

    const player = this.players().find(p => p.id === playerId && !p.isHost);
    if (!player) return;
    const budget = a.budgets[playerId];
    if (budget === undefined) return;
    if (a.highBidderId === playerId) return; // cannot outbid yourself
    if (!Number.isFinite(rawAmount)) return;

    const amount = this.round2(rawAmount);
    const step = a.step || 1;
    const minNextBid = a.currentBid === 0 ? Math.min(step, 1) : this.round2(a.currentBid + step);
    if (amount <= 0 || amount < minNextBid || amount > budget) return;

    const nextState: GameState = {
      ...current,
      priceGame: {
        ...pg,
        auction: {
          ...a,
          currentBid: amount,
          highBidderId: player.id,
          highBidderName: player.name,
          highBidderColor: player.color,
          highBidderAvatar: player.avatar,
          bidCount: a.bidCount + 1,
          countdownStage: 0,
          lastBidTimestamp: Date.now()
        }
      }
    };
    this.gameState.set(nextState);

    if (current.buzzerTimeout > 0) {
      // every new bid restarts the countdown (startHostTimer broadcasts the new state)
      this.stopHostTimer(false);
      this.startHostTimer();
    } else {
      this.broadcast({
        type: 'GAME_STATE',
        senderId: this.myPlayerId()!,
        payload: nextState
      });
    }
  }

  /** Host: advance the manual auctioneer call ("Zum Ersten!" -> "Zum Zweiten!" -> "Zum Dritten!" -> sold). */
  advanceAuctionCountdown() {
    if (!this.isHost()) return;
    const current = this.gameState();
    const pg = current.priceGame;
    const a = pg?.auction;
    if (current.gameMode !== 'was_letzte_preis' || current.phase !== 'QUESTION' || !pg || !a || pg.subPhase !== 'AUCTION_BIDDING') return;

    if (a.countdownStage < 3) {
      const nextStage = (a.countdownStage + 1) as 0 | 1 | 2 | 3;
      const nextState: GameState = {
        ...current,
        priceGame: {
          ...pg,
          auction: {
            ...a,
            countdownStage: nextStage
          }
        }
      };
      this.gameState.set(nextState);
      this.broadcast({
        type: 'GAME_STATE',
        senderId: this.myPlayerId()!,
        payload: nextState
      });
    } else {
      this.closeAuctionLot();
    }
  }

  /** Host: reset the manual auctioneer call back to normal bidding (stage 0). */
  resetAuctionCountdown() {
    if (!this.isHost()) return;
    const current = this.gameState();
    const pg = current.priceGame;
    const a = pg?.auction;
    if (current.gameMode !== 'was_letzte_preis' || current.phase !== 'QUESTION' || !pg || !a || pg.subPhase !== 'AUCTION_BIDDING') return;
    if (a.countdownStage === 0) return;

    const nextState: GameState = {
      ...current,
      priceGame: {
        ...pg,
        auction: {
          ...a,
          countdownStage: 0
        }
      }
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  /** Host (or timer / 3rd call): the hammer falls. Highest bidder pays and keeps the item; no bid = unsold. */
  closeAuctionLot() {
    if (!this.isHost()) return;
    const before = this.gameState().priceGame;
    if (!before?.auction || before.subPhase !== 'AUCTION_BIDDING' || !before.currentItem) return;

    this.stopHostTimer();
    const current = this.gameState();
    const pg = current.priceGame!;
    const a = pg.auction!;
    const item = pg.currentItem!;

    const budgets = { ...a.budgets };
    const baseLotFields = {
      roundIndex: item.roundIndex,
      title: item.title,
      image: item.image,
      mediaId: item.mediaId,
      hasImage: item.hasImage ?? Boolean(item.image || item.mediaId),
      revealed: false
    };

    let lot: AuctionLot;
    if (a.highBidderId && a.currentBid > 0) {
      budgets[a.highBidderId] = this.round2(Math.max(0, (budgets[a.highBidderId] ?? 0) - a.currentBid));
      lot = {
        ...baseLotFields,
        winnerId: a.highBidderId,
        winnerName: a.highBidderName,
        winnerColor: a.highBidderColor,
        winnerAvatar: a.highBidderAvatar,
        paid: a.currentBid
      };
    } else {
      lot = {
        ...baseLotFields,
        winnerId: null,
        winnerName: '',
        winnerColor: '',
        paid: 0
      };
    }

    this.players.set(this.players().map(p => (!p.isHost && budgets[p.id] !== undefined ? { ...p, score: budgets[p.id] } : p)));
    this.broadcastPlayerList();

    const nextState: GameState = {
      ...current,
      timerSeconds: null,
      timerActive: false,
      priceGame: {
        ...pg,
        subPhase: 'AUCTION_SOLD',
        auction: { ...a, budgets, lots: [...a.lots, lot], countdownStage: 0 }
      }
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  private startAuctionReveal() {
    if (!this.isHost()) return;
    this.stopHostTimer();
    const current = this.gameState();
    const pg = current.priceGame;
    if (!pg?.auction) {
      this.endGame();
      return;
    }
    const nextState: GameState = {
      ...current,
      timerSeconds: null,
      timerActive: false,
      priceGame: {
        ...pg,
        subPhase: 'AUCTION_REVEAL',
        currentItem: null,
        auction: { ...pg.auction, revealIndex: -1 }
      }
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  /** Host: reveal the real price of the next lot; the winner's total (= budget left + real values) grows. */
  revealNextAuctionLot() {
    if (!this.isHost()) return;
    const current = this.gameState();
    const pg = current.priceGame;
    const a = pg?.auction;
    if (!pg || !a || pg.subPhase !== 'AUCTION_REVEAL') return;

    const idx = a.revealIndex + 1;
    if (idx >= a.lots.length) {
      this.endGame();
      return;
    }

    const lot = a.lots[idx];
    const item = this.getFlattenedPriceItems()[lot.roundIndex];
    const price = this.round2(item?.value ?? 0);
    const lots = a.lots.map((l, i) => (i === idx ? { ...l, actualPrice: price, revealed: true } : l));

    if (lot.winnerId) {
      this.players.set(this.players().map(p => (p.id === lot.winnerId ? { ...p, score: this.round2(p.score + price) } : p)));
      this.broadcastPlayerList();
    }

    const nextState: GameState = {
      ...current,
      priceGame: { ...pg, auction: { ...a, lots, revealIndex: idx } }
    };
    this.gameState.set(nextState);
    this.broadcast({
      type: 'GAME_STATE',
      senderId: this.myPlayerId()!,
      payload: nextState
    });
  }

  adjustPlayerScore(playerId: string, delta: number) {
    if (!this.isHost()) return;
    const updated = this.players().map(p => {
      if (p.id === playerId && !p.isHost) {
        return { ...p, score: p.score + delta };
      }
      return p;
    });
    this.players.set(updated);
    this.broadcastPlayerList();
  }

  private handleHostSelectTeam(playerId: string, teamId: number) {
    if (!this.isHost()) return;
    // Prevent mid-game team switching & invalid team IDs
    if (this.gameState().phase !== 'LOBBY' || !this.teamMode()) return;
    if (!Number.isInteger(teamId) || teamId < 1 || teamId > this.maxTeamsLimit()) return;

    // Check space limit
    const teamCount = this.players().filter(p => p.teamId === teamId).length;
    if (teamCount < this.maxPlayersPerTeam()) {
      const updated = this.players().map(p => {
        if (p.id === playerId) {
          return { ...p, teamId };
        }
        return p;
      });
      this.players.set(updated);
      this.broadcastPlayerList();
    }
  }

  selectTeam(teamId: number) {
    if (this.isHost()) return;
    this.sendToHost({
      type: 'SELECT_TEAM',
      senderId: this.myPlayerId()!,
      payload: { teamId }
    });
  }

  sendChatMessage(text: string, isTeam: boolean = false) {
    const trimmed = text.trim();
    if (!trimmed) return;

    const me = this.me();
    const senderName = me ? me.name : (this.isHost() ? 'Host' : 'Spieler');
    const senderColor = me ? me.color : '#f1b814';
    const senderAvatar = me ? (me.avatar || '') : '';
    const teamId = (isTeam && me && me.teamId !== undefined) ? me.teamId : undefined;

    const chatMsg: ChatMessage = {
      id: Math.random().toString(36).substring(2, 9),
      senderId: this.myPlayerId() || 'unknown',
      senderName,
      senderColor,
      senderAvatar,
      text: trimmed,
      timestamp: Date.now(),
      teamId
    };

    if (this.isHost()) {
      this.chatMessages.update(msgs => [...msgs.slice(-199), chatMsg]);
      this.broadcast({
        type: 'CHAT_MSG',
        senderId: this.myPlayerId()!,
        payload: chatMsg
      });
    } else {
      this.sendToHost({
        type: 'CHAT_MSG',
        senderId: this.myPlayerId()!,
        payload: {
          text: trimmed,
          isTeam: Boolean(isTeam)
        }
      });
    }
  }

  private handleHostChatMessage(verifiedPlayerId: string, msg: P2pMessage) {
    if (!this.isHost()) return;

    const rawText = msg.payload?.text;
    if (typeof rawText !== 'string' || !rawText.trim() || rawText.trim().length > 200) {
      return;
    }

    // Derive sender identity and team strictly from Host's authoritative player list
    const senderPlayer = this.players().find(p => p.id === verifiedPlayerId && !p.isHost);
    if (!senderPlayer) return;

    const wantsTeamChat = msg.payload?.isTeam === true || typeof msg.payload?.teamId === 'number';
    const teamId = wantsTeamChat && this.teamMode() && senderPlayer.teamId !== undefined
      ? senderPlayer.teamId
      : undefined;

    const chatMsg: ChatMessage = {
      id: Math.random().toString(36).substring(2, 9),
      senderId: senderPlayer.id,
      senderName: senderPlayer.name,
      senderColor: this.sanitizeColor(senderPlayer.color),
      senderAvatar: this.sanitizeAvatar(senderPlayer.avatar),
      text: rawText.trim(),
      timestamp: Date.now(),
      teamId
    };

    this.chatMessages.update(msgs => [...msgs.slice(-199), chatMsg]);

    if (teamId !== undefined) {
      this.broadcastToTeam({
        type: 'CHAT_MSG',
        senderId: this.myPlayerId()!,
        payload: chatMsg
      }, teamId);
    } else {
      this.broadcast({
        type: 'CHAT_MSG',
        senderId: this.myPlayerId()!,
        payload: chatMsg
      });
    }
  }

  private heartbeatIntervalId: any = null;

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatIntervalId = setInterval(() => {
      this.sendToHost({
        type: 'HEARTBEAT',
        senderId: this.myPlayerId()!,
        payload: {}
      });
    }, 3000);
  }

  private stopHeartbeat() {
    if (this.heartbeatIntervalId) {
      clearInterval(this.heartbeatIntervalId);
      this.heartbeatIntervalId = null;
    }
  }

  private lastSeenMap = new Map<string, number>();
  private hostHeartbeatCheckIntervalId: any = null;

  private startHostHeartbeatCheck() {
    this.stopHostHeartbeatCheck();
    this.lastHeartbeatCheckTime = Date.now();
    this.hostHeartbeatCheckIntervalId = setInterval(() => {
      const now = Date.now();
      const elapsedSinceLastCheck = now - this.lastHeartbeatCheckTime;
      this.lastHeartbeatCheckTime = now;

      // If the Host tab itself was throttled/asleep in background, shift client lastSeen timestamps
      // so queued heartbeats get processed instead of mass-kicking every player on wakeup.
      if (elapsedSinceLastCheck > 8000) {
        const shift = elapsedSinceLastCheck - 4000;
        this.lastSeenMap.forEach((seen, id) => {
          this.lastSeenMap.set(id, seen + shift);
        });
        return;
      }

      const timedOutIds: string[] = [];

      const updatedPlayers = this.players().map(p => {
        if (p.isHost || p.isOffline) return p;

        const lastSeen = this.lastSeenMap.get(p.id);
        if (!lastSeen || now - lastSeen > 35000) {
          timedOutIds.push(p.id);
          return { ...p, isOffline: true };
        }
        return p;
      });

      if (timedOutIds.length > 0) {
        // Update players list FIRST so handlePlayerDisconnect sees isOffline === true
        this.players.set(updatedPlayers);
        for (const id of timedOutIds) {
          const staleConn = this.hostConnectionMap.get(id);
          this.hostConnectionMap.delete(id);
          this.lastSeenMap.delete(id);
          if (staleConn) {
            try {
              if (staleConn instanceof HttpRelayConnection) {
                if (staleConn.open && this.myPlayerId()) {
                  staleConn.send({
                    type: 'FORCE_RECONNECT',
                    senderId: this.myPlayerId()!,
                    payload: {}
                  });
                }
                staleConn.close(true);
              } else {
                staleConn.close();
              }
            } catch (e) {}
          }
          this.handlePlayerDisconnect(id);
        }
        this.broadcastPlayerList();
      }
    }, 4000);
  }

  private stopHostHeartbeatCheck() {
    if (this.hostHeartbeatCheckIntervalId) {
      clearInterval(this.hostHeartbeatCheckIntervalId);
      this.hostHeartbeatCheckIntervalId = null;
    }
    this.lastSeenMap.clear();
  }

  private logDebug(_message: string, _data?: any) {
    // Debug logging disabled in production to avoid leaking session state
  }
}
