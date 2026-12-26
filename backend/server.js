'use strict';

// HTTP and Socket.IO server: mounts the API routes and authenticates sockets.

const express = require('express');
const http = require('http');
const zlib = require('zlib');
const { Server } = require('socket.io');
const cors = require('cors');
const { getConfig, getCorsOptions } = require('./config');
const db = require('./db');
const presence = require('./services/presence');
const { canViewRoom } = require('./services/rooms');
const { setSocketServer } = require('./services/roomEvents');
const { readToken, makeToken } = require('./auth');
const { createMcpRouter } = require('./mcp/server');

const config = getConfig();
const COMPRESS_MIN_BYTES = 512;

function pickResponseEncoding(acceptEncoding) {
    const header = String(acceptEncoding || '').toLowerCase();
    if (/\bbr\b/.test(header)) return 'br';
    if (/\bgzip\b/.test(header)) return 'gzip';
    return null;
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: getCorsOptions(config),
    perMessageDeflate: { threshold: 1024 },
});
setSocketServer(io);

if (config.trustProxy !== false) {
    app.set('trust proxy', config.trustProxy);
}

function createCompressionMiddleware() {
    return (req, res, next) => {
        const encoding = pickResponseEncoding(req.headers['accept-encoding']);
        if (!encoding || req.method === 'HEAD') return next();
        const origSend = res.send.bind(res);
        let compressing = false;
        res.send = function compressedSend(body) {
            if (compressing) {
                return res;
            }
            if (res.headersSent || res.getHeader('Content-Encoding') || body == null) {
                return origSend(body);
            }
            const ct = String(res.getHeader('Content-Type') || '');
            if (ct && !/json|text|javascript|svg/i.test(ct)) {
                return origSend(body);
            }
            const buf = Buffer.isBuffer(body)
                ? body
                : (typeof body === 'string' ? Buffer.from(body) : null);
            if (!buf || buf.length < COMPRESS_MIN_BYTES) {
                return origSend(body);
            }
            if (typeof body === 'string' && !res.getHeader('Content-Type')) {
                res.type('html');
            }
            compressing = true;
            const finish = (err, compressed) => {
                compressing = false;
                if (res.headersSent || res.writableEnded || res.destroyed) return;
                if (err || !compressed) {
                    origSend(buf);
                    return;
                }
                res.setHeader('Content-Encoding', encoding);
                res.vary('Accept-Encoding');
                res.removeHeader('Content-Length');
                origSend(compressed);
            };
            if (encoding === 'br') {
                zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }, finish);
            } else {
                zlib.gzip(buf, { level: 6 }, finish);
            }
            return res;
        };
        next();
    };
}

app.use(cors(getCorsOptions(config)));
app.use(createCompressionMiddleware());
app.use(express.json({ limit: config.requestBodyLimit }));

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/rooms', require('./routes/rooms'));
app.use('/api/games', require('./routes/games'));
app.use('/api/mcp', createMcpRouter());
app.use('/api/push', require('./routes/push'));
app.use('/api/seat-links', require('./routes/seatLinks'));
app.use('/api/host-transfers', require('./routes/hostTransfers'));

// Health check
app.get('/api/health', (_req, res) => {
    try {
        const ping = db.prepare(`SELECT 1 AS ok`).get();
        const migrations = db.prepare(`SELECT COUNT(*) AS count FROM schema_migrations`).get();
        res.json({
            ok: ping.ok === 1,
            env: config.env,
            uptimeSeconds: Math.floor(process.uptime()),
            db: {
                ok: ping.ok === 1,
                migrationsApplied: Number(migrations.count || 0),
            },
        });
    } catch (err) {
        res.status(503).json({
            ok: false,
            env: config.env,
            db: { ok: false },
            error: err.message,
        });
    }
});

// Errors with a 4xx status (RoomError, GameRuleError, bad JSON) answer with
// their message; anything else is a 500. Never a stack or server path.
app.use((err, _req, res, _next) => {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error('Unhandled request error:', err.message);
    if (res.headersSent) return;
    const body = { error: status === 500 ? 'Something went wrong on our end. Nothing changed; try again in a moment.' : err.message };
    if (status === 409 && err.stateVersion !== undefined) body.state_version = err.stateVersion;
    if (status < 500 && typeof err.errorCode === 'string') body.code = err.errorCode;
    res.status(status).json(body);
});

// ----------------------------------------------------------------
// Socket.io — real-time events
// ----------------------------------------------------------------

// Authenticate socket via token query param or auth header
io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) return next(); // connects, but join_room refuses it
    const result = readToken(token);
    if (!result) return next(new Error('Your sign-in expired. Sign in again.'));
    socket.userId = result.userId;
    socket.staleToken = result.stale;
    next();
});

io.on('connection', (socket) => {
    // Hand a replacement to clients still holding a previous-secret token.
    if (socket.staleToken) socket.emit('auth:token_refreshed', makeToken(socket.userId));

    // Join a room's Socket.io channel
    socket.on('join_room', (roomId, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!socket.userId) {
            reply({ ok: false, error: 'Sign in to continue.' });
            return;
        }
        if (!canViewRoom(roomId, socket.userId)) {
            reply({ ok: false, error: "You're not in this game." });
            return;
        }
        socket.join(`room:${roomId}`);
        reply({ ok: true });
    });

    // Leave a room's channel
    socket.on('leave_room', (roomId) => {
        socket.leave(`room:${roomId}`);
    });

    // The game page reports whether it is on screen, so turn alerts are only
    // pushed to players who aren't looking at the game.
    socket.on('presence', (state) => {
        if (!socket.userId) return;
        presence.setVisible(socket.userId, socket.id, !!state?.visible);
    });

    socket.on('disconnect', () => presence.forgetSocket(socket.userId, socket.id));
});


if (require.main === module) {
    server.listen(config.port, config.host, () => {
        console.log(`Mortgage Backed Game backend running env=${config.env} host=${config.host} port=${config.port} db=${config.dbPath}`);
    });
}

module.exports = { app, server, io, createCompressionMiddleware, COMPRESS_MIN_BYTES, pickResponseEncoding };
