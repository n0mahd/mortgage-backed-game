'use strict';

// Rooms: create, join, leave, look up, my games and archiving, rejoin
// requests, agent invites, the host's Manage players tools (seat links, agent
// re-invites, host transfer), and room-code emails. Rule and storage logic lives in services/; handlers only
// authenticate, call a service, broadcast, and answer. Errors carrying a 4xx
// status (RoomError) are answered by the error handler in server.js.

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');
const { getConfig } = require('../config');
const { createRateLimiter, getRequestActorKey } = require('../rateLimit');
const { emitToRoom } = require('../services/roomEvents');
const {
    RoomError,
    createRoom,
    joinRoom,
    getRoomWithMembers,
    getRoomByInviteCode,
    canViewRoom,
} = require('../services/rooms');
const {
    isWholeRoomRejoinable,
    createRejoinRequest,
    listApprovableRequests,
    decideRejoinRequest,
    collectRejoinRequest,
    cancelRejoinRequest,
} = require('../services/rejoinRequests');
const {
    createAgentSeat,
    listAgentSeats,
    renameAgentSeat,
    revokeAgentSeat,
    reissueAgentSeat,
    agentInvitePrompt,
} = require('../services/agentSeats');
const { listMyRooms, setArchived, leaveRoom, getManageView } = require('../services/roomManagement');
const { createSeatLink } = require('../services/seatLinks');
const { offerHostTransfer, cancelHostTransfer } = require('../services/hostTransfers');
const { sendInviteCodeEmail, sendForgotRoomCodes } = require('../services/roomEmails');

const router = express.Router();
const config = getConfig();
const VALID_ROOM_STATUSES = new Set(['waiting', 'in_progress', 'completed']);
const roomCreateRateLimit = createRateLimiter({ name: 'room_create', ...config.rateLimits.roomCreate });
const rejoinRequestRateLimit = createRateLimiter({ name: 'rejoin_request', ...config.rateLimits.rejoinRequest });
const rejoinCollectRateLimit = createRateLimiter({ name: 'rejoin_collect', ...config.rateLimits.rejoinCollect });

// POST /api/rooms — create room
router.post('/', requireAuth, roomCreateRateLimit, (req, res) => {
    const { name, max_players, player_name, spectate } = req.body;
    res.json(createRoom({ hostUserId: req.userId, name, maxPlayers: max_players, playerName: player_name, spectate: spectate === true }));
});

// GET /api/rooms/by-code/:code — find room by invite code, with
// whole_room_rejoin (true for a same-device game)
router.get('/by-code/:code', (req, res) => {
    const room = getRoomByInviteCode(req.params.code);
    if (!room) return res.status(404).json({ error: 'Game not found. Check the room code and try again.' });
    const withMembers = getRoomWithMembers(room.id);
    // Whether "Everyone on this phone" can ask for every seat (a hotseat game).
    res.json({ ...withMembers, whole_room_rejoin: isWholeRoomRejoinable(withMembers.room_members) });
});

// Rejoining a started room after losing your token: see
// services/rejoinRequests.js. The asking browser creates a request and polls
// it with its secret; a signed-in player in the room approves or denies it.
function notifyRejoinChange(roomId) {
    emitToRoom(roomId, 'room:rejoin_request', { roomId });
}

// POST /api/rooms/by-code/:code/rejoin-requests — ask to take over one guest
// seat ({ member_id }) or, with no member_id, every seat of a same-device game.
router.post('/by-code/:code/rejoin-requests', rejoinRequestRateLimit, (req, res) => {
    const memberId = req.body?.member_id ? String(req.body.member_id) : null;
    const result = createRejoinRequest({ inviteCode: req.params.code, memberId });
    notifyRejoinChange(result.room.id);
    res.json({ request_id: result.requestId, secret: result.secret, expires_at: result.expiresAt });
});

// POST /api/rooms/rejoin-requests/:requestId/collect — the asking browser polls.
router.post('/rejoin-requests/:requestId/collect', rejoinCollectRateLimit, (req, res) => {
    res.json(collectRejoinRequest({ requestId: req.params.requestId, secret: req.body?.secret }));
});

// POST /api/rooms/rejoin-requests/:requestId/cancel
router.post('/rejoin-requests/:requestId/cancel', rejoinCollectRateLimit, (req, res) => {
    const { roomId } = cancelRejoinRequest({ requestId: req.params.requestId, secret: req.body?.secret });
    notifyRejoinChange(roomId);
    res.json({ ok: true });
});

// GET /api/rooms/mine — rooms the current user is in or hosts, with archived,
// is_host and my_member_id
router.get('/mine', requireAuth, (req, res) => {
    res.json(listMyRooms(req.userId));
});

// GET /api/rooms/:id
router.get('/:id', requireAuth, (req, res) => {
    const room = getRoomWithMembers(req.params.id);
    if (!room) return res.status(404).json({ error: 'Game not found.' });
    if (!canViewRoom(room.id, req.userId)) return res.status(403).json({ error: "You're not in this game." });
    res.json(room);
});

// GET /api/rooms/:id/rejoin-requests — pending requests the caller can answer.
router.get('/:id/rejoin-requests', requireAuth, (req, res) => {
    res.json(listApprovableRequests(req.params.id, req.userId));
});

// POST /api/rooms/:id/rejoin-requests/:requestId/(approve|deny)
router.post('/:id/rejoin-requests/:requestId/:decision(approve|deny)', requireAuth, (req, res) => {
    decideRejoinRequest({
        roomId: req.params.id,
        requestId: req.params.requestId,
        userId: req.userId,
        approve: req.params.decision === 'approve',
    });
    notifyRejoinChange(req.params.id);
    res.json({ ok: true });
});

// POST /api/rooms/:id/join — join by room ID (already authenticated)
router.post('/:id/join', requireAuth, (req, res) => {
    const { player_name } = req.body;
    res.json(joinRoom({ roomId: req.params.id, userId: req.userId, playerName: player_name }));
});

// Agent invites (host only). The key is in the create response only.

// POST /api/rooms/:id/agent-seats — create an invite for one AI agent. The
// optional label is the agent's player name.
router.post('/:id/agent-seats', requireAuth, (req, res) => {
    const { seat, key } = createAgentSeat({ roomId: req.params.id, hostUserId: req.userId, label: req.body?.label });
    const room = getRoomWithMembers(req.params.id);
    const mcpUrl = `${config.publicAppUrl}/api/mcp`;
    res.status(201).json({ seat, key, mcp_url: mcpUrl, prompt: agentInvitePrompt({ roomName: room.name, key, name: seat.label }) });
});

// GET /api/rooms/:id/agent-seats — the host's live agent invites
router.get('/:id/agent-seats', requireAuth, (req, res) => {
    res.json(listAgentSeats({ roomId: req.params.id, hostUserId: req.userId }));
});

// PATCH /api/rooms/:id/agent-seats/:seatId — rename an agent before the game starts
router.patch('/:id/agent-seats/:seatId', requireAuth, (req, res) => {
    res.json(renameAgentSeat({ roomId: req.params.id, seatId: req.params.seatId, hostUserId: req.userId, name: req.body?.label }));
});

// POST /api/rooms/:id/agent-seats/:seatId/reissue — a new key for the same
// seat; the old key stops working.
router.post('/:id/agent-seats/:seatId/reissue', requireAuth, (req, res) => {
    const { seat, key, rejoining } = reissueAgentSeat({ roomId: req.params.id, seatId: req.params.seatId, hostUserId: req.userId });
    const room = getRoomWithMembers(req.params.id);
    const mcpUrl = `${config.publicAppUrl}/api/mcp`;
    const prompt = agentInvitePrompt({ roomName: room.name, key, name: seat.player_name || seat.label, rejoining });
    res.status(201).json({ seat, key, mcp_url: mcpUrl, prompt });
});

// DELETE /api/rooms/:id/agent-seats/:seatId — revoke an agent's key
router.delete('/:id/agent-seats/:seatId', requireAuth, (req, res) => {
    res.json(revokeAgentSeat({ roomId: req.params.id, seatId: req.params.seatId, hostUserId: req.userId }));
});

// DELETE /api/rooms/:id/leave — leave a room that has not started
router.delete('/:id/leave', requireAuth, (req, res) => {
    leaveRoom({ roomId: req.params.id, userId: req.userId });
    res.json({ ok: true });
});

// POST/DELETE /api/rooms/:id/archive — hide or show a game in my own list
router.post('/:id/archive', requireAuth, (req, res) => {
    setArchived({ roomId: req.params.id, userId: req.userId, archived: true });
    res.json({ ok: true });
});

router.delete('/:id/archive', requireAuth, (req, res) => {
    setArchived({ roomId: req.params.id, userId: req.userId, archived: false });
    res.json({ ok: true });
});

// Manage players (host only).

// GET /api/rooms/:id/manage — members, agent invites and the pending host offer
router.get('/:id/manage', requireAuth, (req, res) => {
    res.json(getManageView({ roomId: req.params.id, userId: req.userId }));
});

// POST /api/rooms/:id/members/:memberId/link — a personal link back to one
// player's seat; replaces that seat's older links.
router.post('/:id/members/:memberId/link', requireAuth, (req, res) => {
    const { token, expiresAt } = createSeatLink({ roomId: req.params.id, memberId: req.params.memberId, hostUserId: req.userId });
    res.json({ url: `${config.publicAppUrl}/index.html?seat=${token}`, expires_at: expiresAt.toISOString() });
});

// POST /api/rooms/:id/host-transfer { member_id } — offer host rights
router.post('/:id/host-transfer', requireAuth, (req, res) => {
    const hostTransfer = offerHostTransfer({ roomId: req.params.id, hostUserId: req.userId, memberId: String(req.body?.member_id || '') });
    res.json({ host_transfer: hostTransfer });
});

// DELETE /api/rooms/:id/host-transfer — cancel the pending offer
router.delete('/:id/host-transfer', requireAuth, (req, res) => {
    cancelHostTransfer({ roomId: req.params.id, hostUserId: req.userId });
    res.json({ ok: true });
});

// PATCH /api/rooms/:id/status — update room status
router.patch('/:id/status', requireAuth, (req, res) => {
    const { status } = req.body;
    const room = getRoomWithMembers(req.params.id);
    if (!room) return res.status(404).json({ error: 'Game not found.' });
    if (room.host_id !== req.userId) return res.status(403).json({ error: 'Only the host can do that.' });
    if (!VALID_ROOM_STATUSES.has(status)) return res.status(400).json({ error: "That game status isn't valid." });

    db.prepare(`UPDATE rooms SET status = ? WHERE id = ?`).run(status, req.params.id);
    const updatedRoom = { ...room, status };
    emitToRoom(req.params.id, 'room:status_change', updatedRoom);
    res.json({ ok: true });
});

// POST /api/rooms/send-code — { action: 'forgot_code', email } mails the codes
// of every room that email is in (no sign-in needed); otherwise a signed-in
// member mails { inviteCode } to { email }. A failed send still answers ok.
router.post('/send-code', async (req, res) => {
    if (req.body?.action === 'forgot_code') {
        try {
            await sendForgotRoomCodes({ email: req.body.email, requesterKey: getRequestActorKey(req) });
        } catch (err) {
            if (err instanceof RoomError) return res.status(err.status).json({ error: err.message });
            console.error('Forgot room code email error:', err.message);
        }
        return res.json({ ok: true });
    }

    requireAuth(req, res, async () => {
        const { email, inviteCode } = req.body || {};
        try {
            await sendInviteCodeEmail({ senderUserId: req.userId, email, inviteCode });
        } catch (err) {
            if (err instanceof RoomError) return res.status(err.status).json({ error: err.message });
            console.error('Invite email error:', err.message);
        }
        res.json({ ok: true });
    });
});

module.exports = router;
