'use strict';

// Authoritative game persistence shared by the HTTP routes and the MCP server.
// The only code that writes the games table:
// - startGameForRoom creates a room's game.
// - applyGameAction runs every game move: one SQLite transaction with the
//   state_version check, the domain applyAction call, event rows, the
//   game_actions idempotency row, the audit log, and the Socket.IO broadcast
//   (game:state_update, plus room:status_change when the game ends, so My
//   games and the waiting room see the room complete).
// - repairGameState replaces the state wholesale (dev-only host repair).
// Callers authenticate; game rules stay in the domain.

const crypto = require('crypto');
const db = require('../db');
const { getConfig } = require('../config');
const { toSqliteDate } = require('../helpers');
const { buildGameActionAuditRecord, logGameActionAudit } = require('./audit');
const { emitToRoom, notifyRoom } = require('./roomEvents');
const { notifyTurnChange, notifyRuleProposal } = require('./turnAlerts');
const { getRoom, getRoomWithMembers, canViewRoom } = require('./rooms');
const {
    createInitialGame,
    normalizeState,
    applyAction,
    validateRepairedState,
    GameRuleError,
} = require('../domain/gameRules');

const config = getConfig();

// Cached prepared statements on the singleton SQLite connection.
const stmtGetGame = db.prepare(`SELECT * FROM games WHERE id = ?`);
const stmtGetGameByRoom = db.prepare(`SELECT * FROM games WHERE room_id = ?`);
const stmtGetRoomMembers = db.prepare(`SELECT * FROM room_members WHERE room_id = ? ORDER BY joined_at ASC`);
const stmtInsertGame = db.prepare(`INSERT INTO games (id, room_id, game_state, current_player_index) VALUES (?, ?, ?, 0)`);
const stmtSetRoomStatus = db.prepare(`UPDATE rooms SET status = ? WHERE id = ?`);
const stmtGetAction = db.prepare(`SELECT result_json FROM game_actions WHERE game_id = ? AND action_id = ?`);
const stmtUpdateGame = db.prepare(`
    UPDATE games
    SET game_state = ?, current_player_index = ?, state_version = state_version + 1, updated_at = ?
    WHERE id = ?
`);
const stmtRepairGame = db.prepare(`
    UPDATE games
    SET game_state = ?, state_version = state_version + 1, updated_at = ?
    WHERE id = ?
`);
const stmtInsertEvent = db.prepare(`
    INSERT INTO game_events (id, game_id, player_id, event_type, event_data, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
`);
const stmtInsertAction = db.prepare(`
    INSERT INTO game_actions (id, game_id, actor_user_id, action_id, action_type, request_json, result_json, state_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

function parseGame(game) {
    const gameState = normalizeState(JSON.parse(game.game_state));
    return { ...game, game_state: gameState };
}

function extractEndReason(gameState) {
    if (!gameState || !gameState.ended) return '';
    if (typeof gameState.endReason === 'string' && gameState.endReason) return gameState.endReason;
    const log = Array.isArray(gameState.gameLog) ? gameState.gameLog : [];
    for (let i = log.length - 1; i >= 0; i--) {
        const msg = log[i]?.message || '';
        if (/^Game over - /.test(msg)) {
            const reason = msg.replace(/^Game over - /, '');
            if (/^Host ended the game/.test(reason)) return 'The host ended the game. Ranked by net worth.';
            if (/last player standing/.test(reason)) return 'Last player standing';
            if (/draw/.test(reason)) return 'Everyone went bankrupt';
            return reason;
        }
    }
    return '';
}

// Strips server-only fields from client payloads: secret card decks (prevents
// DevTools peeking) and the large gameLog history (clients read game_events).
function projectGameStateForClient(gameState) {
    if (!gameState || typeof gameState !== 'object') return gameState;
    const projected = { ...gameState };
    if (projected.ended && !projected.endReason) {
        const reason = extractEndReason(gameState);
        if (reason) projected.endReason = reason;
    }
    delete projected.chanceCards;
    delete projected.communityChestCards;
    delete projected.gameLog;
    return projected;
}

function projectGameForClient(parsedGame) {
    if (!parsedGame) return parsedGame;
    return {
        ...parsedGame,
        game_state: projectGameStateForClient(parsedGame.game_state),
    };
}

function getGame(gameId) {
    return stmtGetGame.get(gameId);
}

function getGameByRoom(roomId) {
    return stmtGetGameByRoom.get(roomId);
}

function insertEvents(gameId, actorUserId, events, createdAt = toSqliteDate(new Date())) {
    const stored = [];
    for (const event of events) {
        const id = crypto.randomUUID();
        const playerId = event.playerId || actorUserId;
        const data = event.data || {};
        stmtInsertEvent.run(id, gameId, playerId, event.type, JSON.stringify(data), createdAt);
        stored.push({
            id,
            game_id: gameId,
            player_id: playerId,
            event_type: event.type,
            event_data: data,
            created_at: createdAt,
        });
    }
    return stored;
}

function publishGameUpdate(clientGame, recentEvents) {
    const payload = Array.isArray(recentEvents)
        ? { ...clientGame, recent_events: recentEvents }
        : clientGame;
    emitToRoom(clientGame.room_id, 'game:state_update', payload);
    notifyRoom(clientGame.room_id);
}

// Create the game for a room (host only). Returns the client-projected game. If
// a game already exists for the room it is returned unchanged.
function startGameForRoom({ roomId, actorUserId, gameState, settings }) {
    if (!roomId) throw new GameRuleError(400, 'room_id required');

    const room = getRoom(roomId);
    if (!room) throw new GameRuleError(404, 'Game not found.');
    if (room.host_id !== actorUserId) throw new GameRuleError(403, 'Only the host can do that.');

    const existingGame = getGameByRoom(roomId);
    if (existingGame) return projectGameForClient(parseGame(existingGame));

    const gameId = crypto.randomUUID();
    const roomMembers = stmtGetRoomMembers.all(roomId);
    const initialState = normalizeState(gameState || createInitialGame(roomMembers, { loanRate: settings?.loanRate, loanRates: settings?.loanRates, passGoAmount: settings?.passGoAmount }));
    const now = toSqliteDate(new Date());
    db.withTransaction(() => {
        stmtInsertGame.run(gameId, roomId, JSON.stringify(initialState));
        stmtSetRoomStatus.run('in_progress', roomId);
        stmtInsertEvent.run(crypto.randomUUID(), gameId, actorUserId, 'game_started', JSON.stringify({
            player_count: initialState.players.length,
            players: initialState.players.map(player => player.name),
        }), now);
    });

    const game = getGame(gameId);
    const parsedGame = { ...game, game_state: initialState };
    emitToRoom(roomId, 'room:status_change', { ...room, status: 'in_progress' });
    notifyRoom(roomId);
    notifyTurnChange(null, parsedGame, actorUserId);
    return projectGameForClient(parsedGame);
}

// Apply one game action authoritatively. Returns { game, events, recent_events }
// as the HTTP route responds. A replayed actionId returns the current projected
// game with the original action's events. Throws GameRuleError for rule or
// validation failures; a 409 carries err.stateVersion.
function applyGameAction({ gameId, actorUserId, actionId, type, payload, expectedVersion, requestBody }) {
    if (!actionId || !type) throw new GameRuleError(400, 'actionId and type required');
    if (typeof expectedVersion !== 'number') throw new GameRuleError(400, 'expectedVersion required');

    const existing = stmtGetAction.get(gameId, actionId);
    if (existing) {
        const stored = JSON.parse(existing.result_json);
        if (stored && stored.game) {
            return { ...stored, game: projectGameForClient(stored.game) };
        }
        const current = getGame(gameId);
        if (!current) throw new GameRuleError(404, 'Game not found');
        return {
            game: projectGameForClient(parseGame(current)),
            events: stored.events || [],
            recent_events: stored.recent_events || [],
        };
    }

    const { beforeGame, afterGame, afterState, clientGame, events, recentEvents, justEnded } = db.withTransaction(() => {
        const game = getGame(gameId);
        if (!game) throw new GameRuleError(404, 'Game not found');
        if (game.state_version !== expectedVersion) {
            const err = new GameRuleError(409, 'Someone moved first, so nothing changed. Refresh and try again.');
            err.stateVersion = game.state_version;
            throw err;
        }
        const room = getRoom(game.room_id);
        const beforeState = JSON.parse(game.game_state);
        const testDice = config.allowStateRepair && Array.isArray((payload || {}).testDice)
            ? (payload || {}).testDice
            : undefined;
        // applyAction normalizes a clone of beforeState and syncs derived portfolios.
        const { state: afterState, events } = applyAction(beforeState, actorUserId, { type, payload: payload || {} }, { hostId: room.host_id, dice: testDice });
        const now = toSqliteDate(new Date());
        const nextVersion = Number(game.state_version || 0) + 1;
        stmtUpdateGame.run(JSON.stringify(afterState), afterState.currentPlayerIndex, now, gameId);
        const justEnded = !!afterState.ended && room.status !== 'completed';
        if (afterState.ended) {
            stmtSetRoomStatus.run('completed', game.room_id);
        }
        const recentEvents = insertEvents(gameId, actorUserId, events, now);
        const updatedMeta = {
            ...game,
            current_player_index: afterState.currentPlayerIndex,
            state_version: nextVersion,
            updated_at: now,
        };
        const clientGame = projectGameForClient({ ...updatedMeta, game_state: afterState });
        const compactResult = { state_version: nextVersion, events, recent_events: recentEvents };
        stmtInsertAction.run(crypto.randomUUID(), gameId, actorUserId, actionId, type, JSON.stringify(requestBody), JSON.stringify(compactResult), nextVersion);
        return {
            beforeGame: { ...game, game_state: beforeState },
            afterGame: { ...updatedMeta, game_state: afterState },
            afterState,
            clientGame,
            events,
            recentEvents,
            justEnded,
        };
    });

    logGameActionAudit(buildGameActionAuditRecord({
        game: beforeGame,
        updatedGame: afterGame,
        afterState,
        actorUserId,
        actionId,
        actionType: type,
        events,
    }), config);
    publishGameUpdate(clientGame, recentEvents);
    if (justEnded) emitToRoom(afterGame.room_id, 'room:status_change', getRoomWithMembers(afterGame.room_id));
    notifyTurnChange(beforeGame, afterGame, actorUserId);
    notifyRuleProposal(beforeGame, afterGame);
    return { game: clientGame, events, recent_events: recentEvents };
}

// Replace a game's whole state, for a host repairing a stuck game on a dev
// server (the route refuses unless ALLOW_STATE_REPAIR=true). No events or
// audit are recorded. Returns the client-projected game.
function repairGameState({ gameId, actorUserId, gameState, actionType, expectedVersion }) {
    if (!gameState) throw new GameRuleError(400, 'game_state required');
    if (typeof expectedVersion !== 'number') throw new GameRuleError(400, 'expected_version required');

    const game = getGame(gameId);
    if (!game) throw new GameRuleError(404, 'Game not found');
    if (!canViewRoom(game.room_id, actorUserId)) throw new GameRuleError(403, "You're not in this game.");
    const room = getRoom(game.room_id);
    if (!room || room.host_id !== actorUserId) throw new GameRuleError(403, 'Only the host can do that.');
    if (game.state_version !== expectedVersion) {
        const err = new GameRuleError(409, 'Someone moved first, so nothing changed. Refresh and try again.');
        err.stateVersion = game.state_version;
        throw err;
    }
    const currentState = JSON.parse(game.game_state);
    // Preserve server-only fields when a client submits a modified projected state.
    const mergedState = {
        ...gameState,
        chanceCards: gameState.chanceCards !== undefined ? gameState.chanceCards : currentState.chanceCards,
        communityChestCards: gameState.communityChestCards !== undefined ? gameState.communityChestCards : currentState.communityChestCards,
        gameLog: gameState.gameLog !== undefined ? gameState.gameLog : currentState.gameLog,
    };
    const shapeError = validateRepairedState(currentState, mergedState);
    if (shapeError) throw new GameRuleError(400, shapeError);
    if (actionType !== 'host_state_repair') throw new GameRuleError(400, 'Only host_state_repair is allowed');

    const normalized = normalizeState(mergedState);
    const now = toSqliteDate(new Date());
    const nextVersion = Number(game.state_version || 0) + 1;
    stmtRepairGame.run(JSON.stringify(normalized), now, gameId);
    const clientGame = projectGameForClient({
        ...game,
        state_version: nextVersion,
        updated_at: now,
        game_state: normalized,
    });
    publishGameUpdate(clientGame);
    return clientGame;
}

module.exports = {
    parseGame,
    projectGameStateForClient,
    projectGameForClient,
    getGame,
    getGameByRoom,
    startGameForRoom,
    applyGameAction,
    repairGameState,
};
