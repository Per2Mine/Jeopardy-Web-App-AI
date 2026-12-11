import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { P2pService, HttpRelayConnection, GameState } from './p2p.service';

describe('P2pService', () => {
  let service: P2pService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([])
      ]
    });
    service = TestBed.inject(P2pService);
    httpMock = TestBed.inject(HttpTestingController);

    // Flush initial ICE server lookup if issued
    const iceReqs = httpMock.match('/api/webrtc/ice-servers');
    iceReqs.forEach(req => req.flush({ iceServers: [] }));
  });

  afterEach(() => {
    service.disconnect();
    httpMock.match(() => true).forEach(req => {
      if (!req.cancelled) {
        try { req.flush({}); } catch {}
      }
    });
    sessionStorage.clear();
  });

  function setupHostInTeamMode() {
    service.isHost.set(true);
    service.roomCode.set('ROOM42');
    service.myPlayerId.set('ROOM42');
    service.connectionState.set('connected');
    service.teamMode.set(true);
    service.maxTeamsLimit.set(2);
    service.maxPlayersPerTeam.set(2);
    service.players.set([
      { id: 'ROOM42', name: 'Host', color: '#f1b814', isHost: true, score: 0, ping: 0 }
    ]);
  }

  it('should include assignedPlayerId, reconnectToken, and players in JOIN_ACK and allow fast authenticated reconnect', () => {
    setupHostInTeamMode();
    const sentMessages1: any[] = [];
    const conn1 = new HttpRelayConnection('relay_p1', 'ROOM42', (service as any).http, {
      name: 'Alice',
      color: '#3b82f6',
      avatar: 'b1e1m1a0'
    });
    conn1.send = (data: any) => sentMessages1.push(data);

    (service as any).handleIncomingConnection(conn1);

    expect(sentMessages1.length).toBe(1);
    const ack1 = sentMessages1[0];
    expect(ack1.type).toBe('JOIN_ACK');
    expect(ack1.payload.success).toBeTrue();
    expect(ack1.payload.assignedPlayerId).toBe('relay_p1');
    expect(ack1.payload.reconnectToken).toBeTruthy();
    expect(ack1.payload.players.length).toBe(2);

    // Attempt spoofed join with same name without reconnectToken while Alice is still online -> name_taken
    const spoofMessages: any[] = [];
    const spoofConn = new HttpRelayConnection('relay_spoof', 'ROOM42', (service as any).http, {
      name: 'Alice',
      color: '#ef4444',
      avatar: 'b1e1m1a0',
      originalPlayerId: 'relay_p1',
      reconnectToken: 'wrong_token'
    });
    spoofConn.send = (data: any) => spoofMessages.push(data);
    (service as any).handleIncomingConnection(spoofConn);
    expect(spoofMessages[0].payload.success).toBeFalse();
    expect(spoofMessages[0].payload.reason).toBe('name_taken');

    // Legitimate fast reconnect with valid reconnectToken even while isOffline === false
    service.gameState.update(s => ({
      ...s,
      phase: 'BOARD',
      activeSelectorId: 'relay_p1',
      votes: { '0-0': ['relay_p1'] }
    }));

    const sentMessages2: any[] = [];
    const conn2 = new HttpRelayConnection('relay_p1_new', 'ROOM42', (service as any).http, {
      name: 'Alice',
      color: '#3b82f6',
      avatar: 'b1e1m1a0',
      originalPlayerId: 'relay_p1',
      reconnectToken: ack1.payload.reconnectToken
    });
    conn2.send = (data: any) => sentMessages2.push(data);

    (service as any).handleIncomingConnection(conn2);

    expect(sentMessages2[0].type).toBe('JOIN_ACK');
    expect(sentMessages2[0].payload.success).toBeTrue();
    expect(sentMessages2[0].payload.assignedPlayerId).toBe('relay_p1_new');
    expect(service.players().some(p => p.id === 'relay_p1_new' && !p.isOffline)).toBeTrue();
    expect(service.players().some(p => p.id === 'relay_p1')).toBeFalse();
    expect(service.gameState().activeSelectorId).toBe('relay_p1_new');
    expect(service.gameState().votes['0-0']).toEqual(['relay_p1_new']);
  });

  it('should externalize question media via /api/p2p/media and hydrate it on clients without sending base64 in GAME_STATE', async () => {
    setupHostInTeamMode();
    service.players.set([
      { id: 'ROOM42', name: 'Host', color: '#f1b814', isHost: true, score: 0 },
      { id: 'p1', name: 'Bob', color: '#3b82f6', isHost: false, score: 0, teamId: 1, isOffline: false }
    ]);

    const fakeImg = 'data:image/png;base64,AAAA';
    const fakeAudio = 'data:audio/mp3;base64,BBBB';
    (service as any).hostFullBoards = [[
      {
        name: 'Musik',
        questions: [
          { value: 100, text: 'Welcher Song?', answer: 'Test Song', image: fakeImg, audio: fakeAudio }
        ]
      }
    ]];
    service.gameState.set({
      ...(service as any).createInitialGameState(),
      phase: 'BOARD',
      activeSelectorId: 'team-1',
      buzzerTimeout: 0,
      categories: [{ name: 'Musik', questions: [{ value: 100, text: '', answer: '' }] }]
    });

    const sentWebRtc: any[] = [];
    const fakeWebRtcConn = {
      peer: 'p1',
      open: true,
      send: (d: any) => sentWebRtc.push(d),
      close: () => {}
    };
    (service as any).hostConnectionMap.set('p1', fakeWebRtcConn);

    const selectPromise = service.selectQuestion(0, 0);

    // Host immediately sees full question locally
    expect(service.gameState().phase).toBe('QUESTION');
    expect(service.gameState().activeQuestion?.image).toBe(fakeImg);

    const mediaReq = httpMock.expectOne('/api/p2p/media');
    expect(mediaReq.request.method).toBe('POST');
    mediaReq.flush({ mediaId: '11111111-1111-1111-1111-111111111111' });

    await selectPromise;

    expect(sentWebRtc.length).toBe(1);
    const outbound = sentWebRtc[0];
    expect(outbound.type).toBe('GAME_STATE');
    expect(outbound.payload.activeQuestion.mediaId).toBe('11111111-1111-1111-1111-111111111111');
    expect(outbound.payload.activeQuestion.image).toBeUndefined();
    expect(outbound.payload.activeQuestion.audio).toBeUndefined();
    expect(outbound.payload.activeQuestion.answer).toBe('');

    // Now verify client hydration from mediaId
    service.isHost.set(false);
    (service as any).applyClientGameState(outbound.payload as GameState);
    expect(service.gameState().activeQuestion?.text).toBe('Welcher Song?');

    const getMediaReq = httpMock.expectOne('/api/p2p/media/11111111-1111-1111-1111-111111111111');
    getMediaReq.flush({ image: fakeImg, audio: fakeAudio });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(service.gameState().activeQuestion?.image).toBe(fakeImg);
    expect(service.gameState().activeQuestion?.audio).toBe(fakeAudio);
  });

  it('should broadcast lightweight TIMER_TICK messages during countdown and apply them on client', (done) => {
    setupHostInTeamMode();
    const sent: any[] = [];
    (service as any).hostConnectionMap.set('p1', {
      peer: 'p1',
      open: true,
      send: (d: any) => sent.push(d),
      close: () => {}
    });

    service.gameState.update(s => ({
      ...s,
      phase: 'QUESTION',
      buzzerTimeout: 5,
      activeQuestion: { categoryIndex: 0, questionIndex: 0, value: 100, text: 'Q', answer: 'A' }
    }));

    jasmine.clock().install();
    try {
      service.startHostTimer();
      expect(sent.length).toBe(1);
      expect(sent[0].type).toBe('GAME_STATE');

      jasmine.clock().tick(1000);
      expect(sent.length).toBe(2);
      expect(sent[1].type).toBe('TIMER_TICK');
      expect(sent[1].payload).toEqual({ timerSeconds: 4, timerActive: true });

      service.stopHostTimer();
    } finally {
      jasmine.clock().uninstall();
    }
    done();
  });

  it('should advance activeSelectorId in team mode when kicking the last active member of the active team', () => {
    setupHostInTeamMode();
    service.players.set([
      { id: 'ROOM42', name: 'Host', color: '#f1b814', isHost: true, score: 0 },
      { id: 'p1', name: 'T1Player', color: '#3b82f6', isHost: false, score: 0, teamId: 1, isOffline: false },
      { id: 'p2', name: 'T2Player', color: '#ef4444', isHost: false, score: 0, teamId: 2, isOffline: false }
    ]);
    service.gameState.update(s => ({
      ...s,
      phase: 'BOARD',
      activeSelectorId: 'team-1'
    }));

    service.kickPlayer('p1');

    expect(service.players().some(p => p.id === 'p1')).toBeFalse();
    expect(service.gameState().activeSelectorId).toBe('team-2');
  });

  it('should not trigger auto-reconnect when disconnecting intentionally from HttpRelayConnection', () => {
    service.isHost.set(false);
    service.roomCode.set('ROOM42');
    service.myPlayerId.set('relay_p1');
    service.connectionState.set('connected');
    sessionStorage.setItem('jeopardy_p2p_session', JSON.stringify({ role: 'client', roomCode: 'ROOM42' }));

    const relay = new HttpRelayConnection('ROOM42', 'relay_p1', (service as any).http);
    (service as any).setupClientListeners(relay as any, 'ROOM42', () => {}, () => {}, (service as any).connectionAttemptId);

    const restoreSpy = spyOn(service, 'tryRestoreSession').and.callThrough();
    service.disconnect();

    expect(service.connectionState()).toBe('disconnected');
    expect(restoreSpy).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('jeopardy_p2p_session')).toBeNull();
  });

  it('should not deduct points on wrong buzzer answers or timeouts when deductPointsOnWrong is false', () => {
    setupHostInTeamMode();
    service.teamMode.set(false);
    service.players.set([
      { id: 'ROOM42', name: 'Host', color: '#f1b814', isHost: true, score: 0 },
      { id: 'p1', name: 'Alice', color: '#3b82f6', isHost: false, score: 500, isOffline: false },
      { id: 'p2', name: 'Bob', color: '#ef4444', isHost: false, score: 500, isOffline: false }
    ]);
    service.gameState.update(s => ({
      ...s,
      phase: 'QUESTION',
      deductPointsOnTimeout: true,
      deductPointsOnWrong: false,
      isInitialTurn: false,
      buzzedPlayerId: 'p1',
      activeQuestion: { categoryIndex: 0, questionIndex: 0, value: 200, text: 'Q', answer: 'A' },
      categories: [{ name: 'General', questions: [{ value: 200, text: 'Q', answer: 'A' }] }],
      history: []
    }));

    service.awardPoints('p1', false);
    expect(service.players().find(p => p.id === 'p1')?.score).toBe(500);
    expect(service.gameState().history?.slice(-1)[0]?.value).toBe(0);

    // Timeout on second player (buzzed) should also deduct 0 points
    service.gameState.update(s => ({
      ...s,
      buzzedPlayerId: 'p2',
      isInitialTurn: false
    }));
    (service as any).handleHostTimerTimeout();
    expect(service.players().find(p => p.id === 'p2')?.score).toBe(500);
  });

  it('should deduct points on wrong buzzer answers and timeouts when deductPointsOnWrong is true', () => {
    setupHostInTeamMode();
    service.teamMode.set(false);
    service.players.set([
      { id: 'ROOM42', name: 'Host', color: '#f1b814', isHost: true, score: 0 },
      { id: 'p1', name: 'Alice', color: '#3b82f6', isHost: false, score: 500, isOffline: false },
      { id: 'p2', name: 'Bob', color: '#ef4444', isHost: false, score: 500, isOffline: false }
    ]);
    service.gameState.update(s => ({
      ...s,
      phase: 'QUESTION',
      deductPointsOnTimeout: true,
      deductPointsOnWrong: true,
      isInitialTurn: false,
      buzzedPlayerId: 'p1',
      activeQuestion: { categoryIndex: 0, questionIndex: 0, value: 200, text: 'Q', answer: 'A' },
      categories: [{ name: 'General', questions: [{ value: 200, text: 'Q', answer: 'A' }] }],
      history: []
    }));

    service.awardPoints('p1', false);
    expect(service.players().find(p => p.id === 'p1')?.score).toBe(300);
    expect(service.gameState().history?.slice(-1)[0]?.value).toBe(-200);

    service.gameState.update(s => ({
      ...s,
      buzzedPlayerId: 'p2',
      isInitialTurn: false
    }));
    (service as any).handleHostTimerTimeout();
    expect(service.players().find(p => p.id === 'p2')?.score).toBe(300);
  });

  describe('Was letzte Preis? Bazar/Auction engine', () => {
    function setupAuctionHost(startBudget = 1100, step = 10, buzzerTimeout = 0) {
      service.isHost.set(true);
      service.roomCode.set('AUCT01');
      service.myPlayerId.set('AUCT01');
      service.connectionState.set('connected');
      service.teamMode.set(false);
      service.players.set([
        { id: 'AUCT01', name: 'Moderator', color: '#f1b814', isHost: true, score: 0, ping: 0 },
        { id: 'p1', name: 'Alice', color: '#3b82f6', avatar: 'b1e1m1a0', isHost: false, score: 0, isOffline: false, ping: 0 },
        { id: 'p2', name: 'Bob', color: '#ef4444', avatar: 'b2e2m2a1', isHost: false, score: 0, isOffline: false, ping: 0 }
      ]);

      const boards = [[
        {
          name: 'Produkte',
          questions: [
            {
              value: 250,
              text: 'Retro Konsole',
              answer: 'Geheimnotiz Konsole',
              description: 'Nur für Admin zum Vorlesen: OVP mit 2 Controllern',
              image: 'data:image/png;base64,CONSOLEIMG'
            },
            {
              value: 100,
              text: 'Toaster Deluxe',
              answer: 'Geheimnotiz Toaster',
              description: 'Nur für Admin: leicht verbeult'
            }
          ]
        }
      ]];

      const base = (service as any).createInitialGameState();
      service.gameState.set({
        ...base,
        phase: 'LOBBY',
        gameMode: 'was_letzte_preis',
        buzzerTimeout,
        autoStartTimer: false,
        priceGame: {
          subPhase: 'GUESSING',
          currentRoundIndex: 0,
          totalRounds: 0,
          currentItem: null,
          submittedPlayerIds: [],
          revealedGuesses: [],
          allOverbid: false,
          roundWinners: [],
          overbidRule: true,
          exactBonus: 1,
          playStyle: 'auction',
          auction: (service as any).freshAuction({ startBudget, step })
        }
      });

      const sentMessages: any[] = [];
      for (const pid of ['p1', 'p2']) {
        (service as any).hostConnectionMap.set(pid, {
          peer: pid,
          open: true,
          send: (d: any) => sentMessages.push({ to: pid, msg: d }),
          close: () => {}
        });
      }

      return { boards, sentMessages };
    }

    it('should redact description, actualPrice, and note for non-host clients across START_GAME, GAME_STATE, and SYNC_STATE while keeping host state intact', async () => {
      const { boards, sentMessages } = setupAuctionHost(1100, 10);
      service.startGame(boards);

      // Flush media upload request and wait for async loadPriceRound broadcast
      const mediaReq = httpMock.expectOne('/api/p2p/media');
      mediaReq.flush({ mediaId: 'media-lot-0' });
      await new Promise(resolve => setTimeout(resolve, 0));

      // Host retains secret info locally
      const hostItem = service.gameState().priceGame?.currentItem;
      expect(hostItem?.actualPrice).toBe(250);
      expect(hostItem?.description).toContain('Nur für Admin');
      expect(hostItem?.note).toBe('Geheimnotiz Konsole');
      expect(hostItem?.mediaId).toBe('media-lot-0');

      // Sanitized outbound START_GAME / GAME_STATE hides all secrets & stripped media in auction mode
      const outbound = sentMessages.find(m => m.msg.type === 'START_GAME' || m.msg.type === 'GAME_STATE');
      expect(outbound).toBeDefined();
      const clientItem = outbound.msg.payload.priceGame.currentItem;
      expect(clientItem.actualPrice).toBeUndefined();
      expect(clientItem.description).toBeUndefined();
      expect(clientItem.note).toBeUndefined();
      expect(clientItem.image).toBeUndefined();
      expect(clientItem.mediaId).toBe('media-lot-0');

      // SYNC_STATE also sanitizes
      sentMessages.length = 0;
      service.broadcast({
        type: 'SYNC_STATE',
        senderId: 'AUCT01',
        payload: service.gameState()
      });
      const syncMsg = sentMessages.find(m => m.msg.type === 'SYNC_STATE');
      expect(syncMsg.msg.payload.priceGame.currentItem.actualPrice).toBeUndefined();
      expect(syncMsg.msg.payload.priceGame.currentItem.description).toBeUndefined();
      expect(syncMsg.msg.payload.priceGame.currentItem.note).toBeUndefined();

      // Classic 'guess' mode reveals actualPrice & note ONLY in REVEAL_PRICE, while description remains host-only
      const classicState: GameState = {
        ...service.gameState(),
        priceGame: {
          ...service.gameState().priceGame!,
          playStyle: 'guess',
          subPhase: 'GUESSING',
          auction: null
        }
      };
      const sanitizedGuessing = service.sanitizeGameStateForClient(classicState);
      expect(sanitizedGuessing.priceGame?.currentItem?.actualPrice).toBeUndefined();
      expect(sanitizedGuessing.priceGame?.currentItem?.note).toBeUndefined();
      expect(sanitizedGuessing.priceGame?.currentItem?.description).toBeUndefined();

      const classicRevealState: GameState = {
        ...classicState,
        priceGame: {
          ...classicState.priceGame!,
          subPhase: 'REVEAL_PRICE'
        }
      };
      const sanitizedReveal = service.sanitizeGameStateForClient(classicRevealState);
      expect(sanitizedReveal.priceGame?.currentItem?.actualPrice).toBe(250);
      expect(sanitizedReveal.priceGame?.currentItem?.note).toBe('Geheimnotiz Konsole');
      expect(sanitizedReveal.priceGame?.currentItem?.description).toBeUndefined();
    });

    it('should assign startBudget to lobby players and late-joining players in auction mode', () => {
      const { boards } = setupAuctionHost(1500, 25);
      service.startGame(boards);

      const au = service.gameState().priceGame?.auction;
      expect(au?.budgets['p1']).toBe(1500);
      expect(au?.budgets['p2']).toBe(1500);
      expect(service.players().find(p => p.id === 'p1')?.score).toBe(1500);
      expect(service.players().find(p => p.id === 'p2')?.score).toBe(1500);

      // Late-joining player gets startBudget as well
      const lateMessages: any[] = [];
      const lateConn = new HttpRelayConnection('relay_late', 'AUCT01', (service as any).http, {
        name: 'Charlie',
        color: '#10b981',
        avatar: 'b1e1m1a0'
      });
      lateConn.send = (d: any) => lateMessages.push(d);
      (service as any).handleIncomingConnection(lateConn);

      const lateAck = lateMessages.find(m => m.type === 'JOIN_ACK');
      expect(lateAck.payload.success).toBeTrue();
      expect(lateAck.payload.gameState.priceGame.auction.budgets['relay_late']).toBe(1500);
      expect(service.players().find(p => p.id === 'relay_late')?.score).toBe(1500);
    });

    it('should allow custom bazar bids capped at budget, enforce minNextBid, prevent self-outbid, and reset countdownStage on bid', () => {
      const { boards } = setupAuctionHost(300, 10);
      service.startGame(boards);

      // Custom bazar opening bid of 125€ (off-grid for step 10) is accepted
      (service as any).handleHostBid('p1', 125);
      let au = service.gameState().priceGame!.auction!;
      expect(au.currentBid).toBe(125);
      expect(au.highBidderId).toBe('p1');
      expect(au.bidCount).toBe(1);
      expect(au.countdownStage).toBe(0);
      expect(au.lastBidTimestamp).toBeGreaterThan(0);

      // Cannot outbid yourself
      (service as any).handleHostBid('p1', 150);
      au = service.gameState().priceGame!.auction!;
      expect(au.currentBid).toBe(125);
      expect(au.bidCount).toBe(1);

      // Bid smaller than currentBid + step (125 + 10 = 135) is rejected
      (service as any).handleHostBid('p2', 130);
      au = service.gameState().priceGame!.auction!;
      expect(au.currentBid).toBe(125);
      expect(au.highBidderId).toBe('p1');

      // Bid exceeding budget (300) is rejected
      (service as any).handleHostBid('p2', 301);
      au = service.gameState().priceGame!.auction!;
      expect(au.currentBid).toBe(125);

      // Advance countdown to stage 2, then a valid custom bid resets countdownStage to 0
      service.advanceAuctionCountdown();
      service.advanceAuctionCountdown();
      expect(service.gameState().priceGame!.auction!.countdownStage).toBe(2);

      (service as any).handleHostBid('p2', 142);
      au = service.gameState().priceGame!.auction!;
      expect(au.currentBid).toBe(142);
      expect(au.highBidderId).toBe('p2');
      expect(au.bidCount).toBe(2);
      expect(au.countdownStage).toBe(0);
    });

    it('should advance countdownStage 0->1->2->3->AUCTION_SOLD, support resetAuctionCountdown, and redact unrevealed lot actualPrice', () => {
      const { boards } = setupAuctionHost(500, 10);
      service.startGame(boards);

      (service as any).handleHostBid('p1', 150);

      service.advanceAuctionCountdown();
      expect(service.gameState().priceGame!.auction!.countdownStage).toBe(1);
      service.resetAuctionCountdown();
      expect(service.gameState().priceGame!.auction!.countdownStage).toBe(0);

      service.advanceAuctionCountdown();
      expect(service.gameState().priceGame!.auction!.countdownStage).toBe(1);
      service.advanceAuctionCountdown();
      expect(service.gameState().priceGame!.auction!.countdownStage).toBe(2);
      service.advanceAuctionCountdown();
      expect(service.gameState().priceGame!.auction!.countdownStage).toBe(3);

      // Advancing from stage 3 closes the lot and transitions to AUCTION_SOLD
      service.advanceAuctionCountdown();
      const pg = service.gameState().priceGame!;
      expect(pg.subPhase).toBe('AUCTION_SOLD');
      expect(pg.auction!.countdownStage).toBe(0);
      expect(pg.auction!.budgets['p1']).toBe(350);
      expect(service.players().find(p => p.id === 'p1')?.score).toBe(350);
      expect(pg.auction!.lots.length).toBe(1);
      expect(pg.auction!.lots[0].revealed).toBeFalse();
      expect(pg.auction!.lots[0].actualPrice).toBeUndefined();
      expect(pg.auction!.lots[0].paid).toBe(150);
      expect(pg.auction!.lots[0].hasImage).toBeTrue();
    });

    it('should reveal lots one-by-one at AUCTION_REVEAL, apply profit/loss to winner scores, and endGame after last lot', () => {
      const { boards } = setupAuctionHost(1000, 10);
      service.startGame(boards);

      // Round 0: actualPrice = 250, Alice wins for 150 (profit +100 -> final 1100)
      (service as any).handleHostBid('p1', 150);
      service.closeAuctionLot();

      // Round 1: actualPrice = 100, Bob wins for 180 (loss -80 -> final 920)
      service.nextPriceRound();
      expect(service.gameState().priceGame!.currentRoundIndex).toBe(1);
      expect(service.gameState().priceGame!.subPhase).toBe('AUCTION_BIDDING');
      (service as any).handleHostBid('p2', 180);
      service.closeAuctionLot();

      // After last round, nextPriceRound enters AUCTION_REVEAL
      service.nextPriceRound();
      expect(service.gameState().priceGame!.subPhase).toBe('AUCTION_REVEAL');
      expect(service.gameState().priceGame!.auction!.revealIndex).toBe(-1);

      // Reveal Lot 0
      service.revealNextAuctionLot();
      let au = service.gameState().priceGame!.auction!;
      expect(au.revealIndex).toBe(0);
      expect(au.lots[0].revealed).toBeTrue();
      expect(au.lots[0].actualPrice).toBe(250);
      expect(au.lots[1].revealed).toBeFalse();
      expect(au.lots[1].actualPrice).toBeUndefined();
      expect(service.players().find(p => p.id === 'p1')?.score).toBe(1100);
      expect(service.players().find(p => p.id === 'p2')?.score).toBe(820);

      // Verify client sanitization hides lot 1's actualPrice while preserving lot 0's
      const sanitized = service.sanitizeGameStateForClient(service.gameState());
      expect(sanitized.priceGame!.auction!.lots[0].actualPrice).toBe(250);
      expect(sanitized.priceGame!.auction!.lots[1].actualPrice).toBeUndefined();

      // Reveal Lot 1
      service.revealNextAuctionLot();
      au = service.gameState().priceGame!.auction!;
      expect(au.revealIndex).toBe(1);
      expect(au.lots[1].revealed).toBeTrue();
      expect(au.lots[1].actualPrice).toBe(100);
      expect(service.players().find(p => p.id === 'p2')?.score).toBe(920);
      expect(service.gameState().phase).toBe('QUESTION');

      // Next revealNextAuctionLot call ends the game -> SUMMARY
      service.revealNextAuctionLot();
      expect(service.gameState().phase).toBe('SUMMARY');
    });
  });
});
