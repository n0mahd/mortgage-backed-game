function buildGameActionAuditRecord({ game, updatedGame, afterState, actorUserId, actionId, actionType, events }) {
    const state = afterState !== undefined
        ? afterState
        : (typeof updatedGame.game_state === 'string' ? JSON.parse(updatedGame.game_state) : updatedGame.game_state);
    return {
        event: 'game_action',
        gameId: updatedGame.id,
        roomId: updatedGame.room_id,
        actorUserId,
        actionId,
        actionType,
        oldVersion: Number(game.state_version || 0),
        newVersion: Number(updatedGame.state_version || 0),
        eventCount: Array.isArray(events) ? events.length : 0,
        ended: !!state?.ended,
        createdAt: new Date().toISOString(),
    };
}

function logGameActionAudit(record, config) {
    if (!config?.actionAuditLogEnabled) return;
    console.info(`[game_action] ${JSON.stringify(record)}`);
}

module.exports = {
    buildGameActionAuditRecord,
    logGameActionAudit,
};
