const express = require('express');
const path = require('path');
const fs = require('fs/promises');
const { exec } = require('child_process');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const { Pool } = require('pg');
const { createClient } = require('redis');
const { SHARD_COUNT, getShardIndex } = require('./shard-router');

const PORT = Number(process.env.PORT || 3001);
const SESSION_COOKIE = 'streamfix_session';
const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;
const JWT_ISSUER = 'streamfix';
const JWT_SECRET = process.env.JWT_SECRET;
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const USER_CACHE_TTL = 12 * 60 * 60; // 12 jam, dalam detik (sama dengan durasi JWT)
const STREAM_CACHE_TTL = 60 * 60;

// CDN_EDGE_PUBLIC_URL : URL yang dikirim ke browser untuk load video (contoh: http://localhost:8083)
// CDN_EDGE_INTERNAL_URL: URL internal Docker untuk ping/cek status Edge (contoh: http://media_edge:80)
// Jika tidak diset, backend serve video langsung (tanpa CDN)
const CDN_EDGE_PUBLIC_URL = (
    process.env.CDN_EDGE_PUBLIC_URL ||
    process.env.CDN_EDGE_URL
)
    ?.trim()
    .replace(/\/+$/, '') || null;
const CDN_EDGE_INTERNAL_URL = process.env.CDN_EDGE_INTERNAL_URL
    ? process.env.CDN_EDGE_INTERNAL_URL.replace(/\/$/, '')
    : CDN_EDGE_PUBLIC_URL; // fallback ke public jika tidak diset
const CDN_ACTIVE = CDN_EDGE_PUBLIC_URL !== null;

if (!JWT_SECRET || Buffer.byteLength(JWT_SECRET) < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 characters.');
}

const dbPoolOptions = {
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    max: Number(process.env.DB_POOL_MAX || 3),
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000
};

const authPool = new Pool({
    ...dbPoolOptions,
    host: process.env.AUTH_DB_HOST || process.env.DB_HOST || 'db_auth',
    port: Number(process.env.AUTH_DB_PORT || process.env.DB_PORT || 5432),
    database: process.env.AUTH_DB_NAME || 'streamfix_auth'
});
const pool = authPool;
const shardPools = Array.from({ length: SHARD_COUNT }, (_, index) => {
    const shardNumber = index + 1;
    return new Pool({
        ...dbPoolOptions,
        host: process.env[`SHARD${shardNumber}_HOST`] || `db_shard${shardNumber}`,
        port: Number(process.env[`SHARD${shardNumber}_PORT`] || process.env.DB_PORT || 5432),
        database: process.env.SHARD_DB_NAME || process.env.DB_NAME || 'streamfix_db'
    });
});
const [pool1, pool2, pool3] = shardPools;

function getShardPool(videoId) {
    return shardPools[getShardIndex(videoId)];
}

function getAllPools() {
    return shardPools;
}

const seedSongs = [
    [1, 'Aku Ada Untukmu', 'Indie Rock', 2024, 9.0, '/images/aku-ada-untukmu.png', '/videos/aku-ada-untukmu.mp4'],
    [2, 'Gemilang', 'Indie', 2006, 7.8, '/images/gemilang.png', 'https://storage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4'],
    [3, 'Ini Abadi', 'Indie Rock', 2013, 8.2, '/images/ini_abadi.png', 'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4'],
    [4, '33x', 'Indie', 2013, 7.9, '/images/33x.png', 'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4'],
    [5, 'Kalibata 2012', 'Indie Rock', 2013, 8.1, '/images/kalibata-2012.png', 'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4'],
    [6, 'Biang Lara', 'Indie Rock', 2013, 7.7, '/images/biang-lara.png', 'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerMeltdowns.mp4']
];

const redisClient = createClient({
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    socket: {
        connectTimeout: 2000,
        reconnectStrategy: retries => retries > 5 ? false : Math.min(retries * 200, 1000)
    }
});

redisClient.on('error', error => {
    console.error('Redis connection error:', error.message);
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        req.body = {};
    }
    next();
});
app.use(cookieParser());
app.use('/images', express.static(path.join(__dirname, 'images')));
app.use('/videos', express.static(path.join(__dirname, 'videos')));

function sendError(res, status, code, message) {
    return res.status(status).json({ error: { code, message } });
}

function asyncRoute(handler) {
    return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parseId(value) {
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
        return null;
    }

    const id = Number(value);
    return Number.isSafeInteger(id) ? id : null;
}

function normalizeEmail(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function createSession(res, user) {
    const token = jwt.sign(
        { sub: String(user.id) },
        JWT_SECRET,
        { expiresIn: '12h', issuer: JWT_ISSUER }
    );

    res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,
        secure: COOKIE_SECURE,
        sameSite: 'lax',
        path: '/',
        maxAge: SESSION_DURATION_MS
    });
}

function userCacheKey(userId) {
    return `user:${userId}`;
}

async function requireAuth(req, res, next) {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) {
        return sendError(res, 401, 'UNAUTHENTICATED', 'Silakan masuk terlebih dahulu.');
    }

    let userId;
    try {
        const payload = jwt.verify(token, JWT_SECRET, { issuer: JWT_ISSUER });
        userId = parseId(payload.sub);
        if (!userId) {
            return sendError(res, 401, 'UNAUTHENTICATED', 'Sesi tidak valid.');
        }
    } catch {
        return sendError(res, 401, 'UNAUTHENTICATED', 'Sesi tidak valid atau sudah berakhir.');
    }

    // Coba ambil data user dari Redis cache
    if (redisClient.isReady) {
        try {
            const cached = await redisClient.get(userCacheKey(userId));
            if (cached) {
                req.userId = userId;
                req.user = JSON.parse(cached);
                return next();
            }
        } catch (error) {
            console.error('Redis user cache read failed:', error.message);
        }
    }

    // Cache miss — ambil dari PostgreSQL lalu simpan ke Redis
    try {
        const result = await pool.query(
            'SELECT id, display_name, email FROM users WHERE id = $1',
            [userId]
        );
        if (!result.rows[0]) {
            return sendError(res, 401, 'UNAUTHENTICATED', 'Sesi tidak valid.');
        }
        const user = publicUser(result.rows[0]);
        if (redisClient.isReady) {
            try {
                await redisClient.setEx(userCacheKey(userId), USER_CACHE_TTL, JSON.stringify(user));
            } catch (error) {
                console.error('Redis user cache write failed:', error.message);
            }
        }
        req.userId = userId;
        req.user = user;
        return next();
    } catch (error) {
        return next(error);
    }
}

function publicUser(user) {
    return { id: user.id, name: user.display_name, email: user.email };
}

function parseSong(row) {
    return {
        id: row.id,
        title: row.title,
        genre: row.genre,
        year: row.release_year,
        rating: Number(row.rating),
        posterUrl: row.poster_path,
        videoUrl: row.video_url
    };
}

// Jika CDN aktif dan video adalah path lokal (/videos/...),
// ganti videoUrl ke URL publik CDN Edge agar browser bisa akses.
// Video eksternal (http/https) dibiarkan apa adanya.
function resolveVideoUrl(videoUrl) {
    if (!CDN_EDGE_PUBLIC_URL) return videoUrl;
    if (videoUrl.startsWith('http://') || videoUrl.startsWith('https://')) return videoUrl;
    if (CDN_EDGE_PUBLIC_URL.startsWith('/')) {
        if (videoUrl.startsWith(`${CDN_EDGE_PUBLIC_URL}/`)) return videoUrl;
        return `${CDN_EDGE_PUBLIC_URL}${videoUrl.startsWith('/') ? '' : '/'}${videoUrl}`;
    }
    return `${CDN_EDGE_PUBLIC_URL}${videoUrl}`;
}

async function getSongsByIds(songIds, { requireAll = false } = {}) {
    const idsByShard = new Map();
    for (const songId of new Set(songIds)) {
        const shardIndex = getShardIndex(songId);
        const ids = idsByShard.get(shardIndex) || [];
        ids.push(songId);
        idsByShard.set(shardIndex, ids);
    }

    const results = await Promise.all(Array.from(idsByShard, ([shardIndex, ids]) =>
        shardPools[shardIndex].query(
            `SELECT id, title, genre, release_year, rating, poster_path, video_url
             FROM songs WHERE id = ANY($1::integer[])`,
            [ids]
        )
    ));
    const songsById = new Map();
    for (const result of results) {
        for (const row of result.rows) {
            songsById.set(row.id, parseSong(row));
        }
    }

    const requestedIds = new Set(songIds);
    if (requireAll && songsById.size !== requestedIds.size) {
        throw new Error('A referenced song is missing from its assigned shard.');
    }
    return songsById;
}

async function getSongById(songId) {
    const songs = await getSongsByIds([songId]);
    return songs.get(songId) || null;
}

function validateSongId(req, res, next) {
    const songId = parseId(req.params.songId);
    if (!songId) {
        return sendError(res, 400, 'INVALID_ID', 'ID lagu harus berupa bilangan bulat positif.');
    }

    req.songId = songId;
    return next();
}

function validatePlaylistId(req, res, next) {
    const playlistId = parseId(req.params.playlistId);
    if (!playlistId) {
        return sendError(res, 400, 'INVALID_ID', 'ID playlist harus berupa bilangan bulat positif.');
    }

    req.playlistId = playlistId;
    return next();
}

async function getOwnedPlaylist(playlistId, userId) {
    const result = await pool.query(
        `SELECT id, name, description, created_at, updated_at
         FROM playlists
         WHERE id = $1 AND user_id = $2`,
        [playlistId, userId]
    );
    return result.rows[0] || null;
}

// --- Health: check Auth DB, all catalog shards, and Redis ---
app.get('/api/health', asyncRoute(async (req, res) => {
    const databaseStatuses = {};
    const databases = [['auth', authPool], ...getAllPools().map((p, i) => [`shard${i + 1}`, p])];
    await Promise.all(databases.map(async ([name, databasePool]) => {
        try {
            await databasePool.query('SELECT 1');
            databaseStatuses[name] = 'available';
        } catch {
            databaseStatuses[name] = 'unavailable';
        }
    }));

    const databaseHealth = Object.values(databaseStatuses).every(status => status === 'available');
    res.status(databaseHealth ? 200 : 503).json({
        status: databaseHealth ? 'ok' : 'degraded',
        service: 'streamfix-api',
        dependencies: {
            ...databaseStatuses,
            cache: redisClient.isReady ? 'available' : 'unavailable'
        }
    });
}));

// --- Catalog: query all shards, merge and sort by id ---
app.get('/api/catalog', asyncRoute(async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim().slice(0, 60) : '';
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const requestedOffset = Number.parseInt(req.query.offset, 10);
    const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 50;
    const offset = Number.isInteger(requestedOffset) ? Math.max(requestedOffset, 0) : 0;

    const sqlQuery = `
        SELECT id, title, genre, release_year, rating, poster_path, video_url
        FROM songs
        WHERE ($1 = '' OR title ILIKE '%' || $1 || '%' OR genre ILIKE '%' || $1 || '%')
          AND ($2 = '' OR genre = $2)
        ORDER BY id`;

    const shardResults = await Promise.all(
        getAllPools().map(shardPool => shardPool.query(sqlQuery, [query, genre]))
    );

    const allRowsMap = new Map();
    for (const result of shardResults) {
        for (const row of result.rows) {
            if (!allRowsMap.has(row.id)) {
                allRowsMap.set(row.id, row);
            }
        }
    }
    const allRows = Array.from(allRowsMap.values()).sort((a, b) => a.id - b.id);
    const paginatedRows = allRows.slice(offset, offset + limit);

    res.json({
        items: paginatedRows.map(parseSong),
        pagination: { limit, offset }
    });
}));

app.post('/api/auth/register', asyncRoute(async (req, res) => {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const email = normalizeEmail(req.body.email);
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (name.length < 2 || name.length > 80) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Nama harus terdiri dari 2 sampai 80 karakter.');
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Masukkan alamat email yang valid.');
    }
    if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Kata sandi harus minimal 8 karakter dan maksimal 72 byte.');
    }

    const passwordHash = await bcrypt.hash(password, 12);
    try {
        const result = await pool.query(
            `INSERT INTO users (display_name, email, password_hash)
             VALUES ($1, $2, $3)
             RETURNING id, display_name, email`,
            [name, email, passwordHash]
        );
        const user = publicUser(result.rows[0]);
        createSession(res, user);
        // Simpan data user ke Redis cache setelah register
        if (redisClient.isReady) {
            try {
                await redisClient.setEx(userCacheKey(user.id), USER_CACHE_TTL, JSON.stringify(user));
            } catch (error) {
                console.error('Redis user cache write failed on register:', error.message);
            }
        }
        return res.status(201).json({ user });
    } catch (error) {
        if (error.code === '23505') {
            return sendError(res, 409, 'EMAIL_IN_USE', 'Email tersebut sudah terdaftar.');
        }
        throw error;
    }
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
    const email = normalizeEmail(req.body.email);
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!email || !password) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Email dan kata sandi wajib diisi.');
    }
    if (Buffer.byteLength(password, 'utf8') > 72) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Kata sandi maksimal 72 byte.');
    }

    const result = await pool.query(
        'SELECT id, display_name, email, password_hash FROM users WHERE email = $1',
        [email]
    );
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
        return sendError(res, 401, 'INVALID_CREDENTIALS', 'Email atau kata sandi tidak sesuai.');
    }

    const safeUser = publicUser(user);
    createSession(res, safeUser);
    // Simpan data user ke Redis cache setelah login
    if (redisClient.isReady) {
        try {
            await redisClient.setEx(userCacheKey(safeUser.id), USER_CACHE_TTL, JSON.stringify(safeUser));
        } catch (error) {
            console.error('Redis user cache write failed on login:', error.message);
        }
    }
    return res.json({ user: safeUser });
}));

app.post('/api/auth/logout', requireAuth, asyncRoute(async (req, res) => {
    // Hapus cache user dari Redis saat logout
    if (redisClient.isReady) {
        try {
            await redisClient.del(userCacheKey(req.userId));
        } catch (error) {
            console.error('Redis user cache delete failed on logout:', error.message);
        }
    }
    res.clearCookie(SESSION_COOKIE, {
        httpOnly: true,
        secure: COOKIE_SECURE,
        sameSite: 'lax',
        path: '/'
    });
    return res.status(204).end();
}));

app.get('/api/auth/me', requireAuth, asyncRoute(async (req, res) => {
    // req.user sudah diisi oleh requireAuth (dari Redis cache atau PostgreSQL)
    return res.json({ user: req.user });
}));

app.get('/api/me/dashboard', requireAuth, asyncRoute(async (req, res) => {
    const [userResult, favoritesResult, playlistsResult] = await Promise.all([
        pool.query(
            'SELECT id, display_name, email FROM users WHERE id = $1',
            [req.userId]
        ),
        pool.query(
            `SELECT song_id FROM favorites
             WHERE user_id = $1
             ORDER BY created_at DESC`,
            [req.userId]
        ),
        pool.query(
            `SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
                    COUNT(ps.song_id)::integer AS song_count
             FROM playlists p
             LEFT JOIN playlist_songs ps ON ps.playlist_id = p.id
             WHERE p.user_id = $1
             GROUP BY p.id
             ORDER BY p.updated_at DESC, p.id DESC`,
            [req.userId]
        )
    ]);

    if (!userResult.rows[0]) {
        return sendError(res, 401, 'UNAUTHENTICATED', 'Akun tidak ditemukan.');
    }
    const favoritesById = await getSongsByIds(
        favoritesResult.rows.map(row => row.song_id),
        { requireAll: true }
    );
    return res.json({
        user: publicUser(userResult.rows[0]),
        favorites: favoritesResult.rows.map(row => favoritesById.get(row.song_id)),
        playlists: playlistsResult.rows
    });
}));

app.get('/api/me/favorites', requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT song_id FROM favorites
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.userId]
    );
    const songsById = await getSongsByIds(
        result.rows.map(row => row.song_id),
        { requireAll: true }
    );
    return res.json({ items: result.rows.map(row => songsById.get(row.song_id)) });
}));

app.put('/api/me/favorites/:songId', requireAuth, validateSongId, asyncRoute(async (req, res) => {
    if (!await getSongById(req.songId)) {
        return sendError(res, 404, 'SONG_NOT_FOUND', 'Lagu tidak ditemukan.');
    }
    await pool.query(
        `INSERT INTO favorites (user_id, song_id)
         VALUES ($1, $2)
         ON CONFLICT (user_id, song_id) DO NOTHING`,
        [req.userId, req.songId]
    );
    return res.status(204).end();
}));

app.delete('/api/me/favorites/:songId', requireAuth, validateSongId, asyncRoute(async (req, res) => {
    await pool.query(
        'DELETE FROM favorites WHERE user_id = $1 AND song_id = $2',
        [req.userId, req.songId]
    );
    return res.status(204).end();
}));

app.get('/api/me/playlists', requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
        `SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
                COUNT(ps.song_id)::integer AS song_count
         FROM playlists p
         LEFT JOIN playlist_songs ps ON ps.playlist_id = p.id
         WHERE p.user_id = $1
         GROUP BY p.id
         ORDER BY p.updated_at DESC, p.id DESC`,
        [req.userId]
    );
    return res.json({ items: result.rows });
}));

app.post('/api/me/playlists', requireAuth, asyncRoute(async (req, res) => {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
    if (name.length < 1 || name.length > 80 || description.length > 300) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Nama playlist wajib diisi (maksimal 80 karakter) dan deskripsi maksimal 300 karakter.');
    }

    const result = await pool.query(
        `INSERT INTO playlists (user_id, name, description)
         VALUES ($1, $2, $3)
         RETURNING id, name, description, created_at, updated_at`,
        [req.userId, name, description || null]
    );
    return res.status(201).json({ playlist: result.rows[0] });
}));

app.get('/api/me/playlists/:playlistId', requireAuth, validatePlaylistId, asyncRoute(async (req, res) => {
    const playlist = await getOwnedPlaylist(req.playlistId, req.userId);
    if (!playlist) {
        return sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist tidak ditemukan.');
    }

    const result = await pool.query(
        `SELECT song_id FROM playlist_songs
         WHERE playlist_id = $1
         ORDER BY position, added_at, song_id`,
        [req.playlistId]
    );
    const songsById = await getSongsByIds(
        result.rows.map(row => row.song_id),
        { requireAll: true }
    );
    return res.json({
        playlist,
        songs: result.rows.map(row => songsById.get(row.song_id))
    });
}));

app.patch('/api/me/playlists/:playlistId', requireAuth, validatePlaylistId, asyncRoute(async (req, res) => {
    const hasName = Object.prototype.hasOwnProperty.call(req.body, 'name');
    const hasDescription = Object.prototype.hasOwnProperty.call(req.body, 'description');
    if (!hasName && !hasDescription) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Isi nama atau deskripsi playlist yang akan diubah.');
    }

    const name = hasName && typeof req.body.name === 'string' ? req.body.name.trim() : null;
    const description = hasDescription && typeof req.body.description === 'string'
        ? req.body.description.trim()
        : null;
    if ((hasName && (!name || name.length > 80)) ||
        (hasDescription && (description === null || description.length > 300))) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Nama playlist wajib diisi (maksimal 80 karakter) dan deskripsi maksimal 300 karakter.');
    }

    const result = await pool.query(
        `UPDATE playlists
         SET name = COALESCE($3, name),
             description = CASE WHEN $4 THEN $5 ELSE description END,
             updated_at = NOW()
         WHERE id = $1 AND user_id = $2
         RETURNING id, name, description, created_at, updated_at`,
        [req.playlistId, req.userId, name, hasDescription, description || null]
    );
    if (!result.rows[0]) {
        return sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist tidak ditemukan.');
    }
    return res.json({ playlist: result.rows[0] });
}));

app.delete('/api/me/playlists/:playlistId', requireAuth, validatePlaylistId, asyncRoute(async (req, res) => {
    const result = await pool.query(
        'DELETE FROM playlists WHERE id = $1 AND user_id = $2 RETURNING id',
        [req.playlistId, req.userId]
    );
    if (result.rowCount === 0) {
        return sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist tidak ditemukan.');
    }
    return res.status(204).end();
}));

app.put('/api/me/playlists/:playlistId/songs/:songId', requireAuth, validatePlaylistId, validateSongId, asyncRoute(async (req, res) => {
    const playlist = await getOwnedPlaylist(req.playlistId, req.userId);
    if (!playlist) {
        return sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist tidak ditemukan.');
    }

    if (!await getSongById(req.songId)) {
        return sendError(res, 404, 'SONG_NOT_FOUND', 'Lagu tidak ditemukan.');
    }

    await pool.query(
        `INSERT INTO playlist_songs (playlist_id, song_id, position)
         VALUES ($1, $2, COALESCE(
             (SELECT MAX(position) + 1 FROM playlist_songs WHERE playlist_id = $1),
             0
         ))
         ON CONFLICT (playlist_id, song_id) DO NOTHING
        `,
        [req.playlistId, req.songId]
    );

    await pool.query('UPDATE playlists SET updated_at = NOW() WHERE id = $1', [req.playlistId]);
    return res.status(204).end();
}));

app.delete('/api/me/playlists/:playlistId/songs/:songId', requireAuth, validatePlaylistId, validateSongId, asyncRoute(async (req, res) => {
    const playlist = await getOwnedPlaylist(req.playlistId, req.userId);
    if (!playlist) {
        return sendError(res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist tidak ditemukan.');
    }

    await pool.query(
        'DELETE FROM playlist_songs WHERE playlist_id = $1 AND song_id = $2',
        [req.playlistId, req.songId]
    );
    await pool.query('UPDATE playlists SET updated_at = NOW() WHERE id = $1', [req.playlistId]);
    return res.status(204).end();
}));

app.get('/api/stream/status', asyncRoute(async (req, res) => {
    await pool.query('SELECT 1');
    return res.json({
        status: 'active',
        service: 'StreamFix Playback Engine',
        message: 'Streaming backend is fully operational',
        cache: redisClient.isReady ? 'available' : 'unavailable'
    });
}));

// --- CDN status: cek apakah CDN Edge aktif dan konfigurasinya ---
app.get('/api/cdn/status', asyncRoute(async (req, res) => {
    if (!CDN_ACTIVE) {
        return res.json({
            cdn: 'disabled',
            message: 'CDN tidak diset. Backend serve video langsung.',
            publicUrl: null,
            internalUrl: null
        });
    }

    // Ping Edge via URL internal Docker
    try {
        const http = require('http');
        await new Promise((resolve, reject) => {
            const pingReq = http.get(`${CDN_EDGE_INTERNAL_URL}/`, pingRes => {
                pingRes.resume();
                resolve();
            });
            pingReq.setTimeout(3000, () => reject(new Error('timeout')));
            pingReq.on('error', reject);
        });
        return res.json({
            cdn: 'active',
            message: 'CDN Edge aktif. Video lokal diarahkan ke Edge CDN.',
            publicUrl: CDN_EDGE_PUBLIC_URL,
            internalUrl: CDN_EDGE_INTERNAL_URL
        });
    } catch {
        return res.status(503).json({
            cdn: 'unreachable',
            message: 'CDN diset tapi Edge tidak dapat dijangkau.',
            publicUrl: CDN_EDGE_PUBLIC_URL,
            internalUrl: CDN_EDGE_INTERNAL_URL
        });
    }
}));

// --- Stream data: route to correct shard based on videoId ---
app.get('/api/stream/data', asyncRoute(async (req, res) => {
    const videoId = parseId(typeof req.query.id === 'string' ? req.query.id : '1');
    if (!videoId) {
        return sendError(res, 400, 'INVALID_ID', 'ID lagu harus berupa bilangan bulat positif.');
    }

    const cacheKey = `video:${videoId}`;
    if (redisClient.isReady) {
        try {
            const cachedData = await redisClient.get(cacheKey);
            if (cachedData) {
                const data = JSON.parse(cachedData);
                // Terapkan CDN URL saat membaca dari cache juga
                data.videoUrl = resolveVideoUrl(data.videoUrl);
                return res.json({ source: 'cache', cdn: CDN_ACTIVE ? 'active' : 'disabled', data });
            }
        } catch (error) {
            console.error('Redis cache read failed:', error.message);
        }
    }

    const shardPool = getShardPool(videoId);
    const result = await shardPool.query(
        `SELECT id, title, genre, release_year, rating, poster_path, video_url
         FROM songs WHERE id = $1`,
        [videoId]
    );
    if (result.rowCount === 0) {
        return sendError(res, 404, 'SONG_NOT_FOUND', 'Lagu tidak ditemukan.');
    }

    const data = parseSong(result.rows[0]);

    // Simpan ke Redis dengan videoUrl asli (path lokal), bukan URL CDN
    // agar saat CDN_EDGE_URL berubah, cache tidak perlu di-flush
    if (redisClient.isReady) {
        try {
            await redisClient.setEx(cacheKey, STREAM_CACHE_TTL, JSON.stringify(data));
        } catch (error) {
            console.error('Redis cache write failed:', error.message);
        }
    }

    // Terapkan CDN URL setelah cache disimpan
    data.videoUrl = resolveVideoUrl(data.videoUrl);
    return res.json({ source: 'database', cdn: CDN_ACTIVE ? 'active' : 'disabled', data });
}));

// --- Demo UAS Soal 1: Cluster Info ---
app.get('/api/demo/cluster-info', requireAuth, asyncRoute(async (req, res) => {
    const os = require('os');
    const { exec } = require('child_process');

    // Ambil daftar replica backend dari Docker (jika tersedia)
    const replicas = await new Promise(resolve => {
        exec('docker service ps streamfix_stack_backend --filter "desired-state=running" --format "{{.ID}}|{{.Name}}|{{.Node}}|{{.CurrentState}}" 2>/dev/null || echo ""', (err, stdout) => {
            if (err || !stdout.trim()) return resolve([]);
            const rows = stdout.trim().split('\n').filter(Boolean).map(line => {
                const [id, name, node, state] = line.split('|');
                return { id: (id||'').substring(0,12), name: name||'', node: node||'', state: state||'' };
            });
            resolve(rows);
        });
    });

    return res.json({
        servedBy: os.hostname(),
        nodeRole: process.env.NODE_ENV || 'production',
        timestamp: new Date().toISOString(),
        authenticated: true,
        user: req.user,
        replicas
    });
}));

// --- Demo UAS Soal 1: Scale Control ---
app.post('/api/demo/scale', requireAuth, asyncRoute(async (req, res) => {
    const { exec } = require('child_process');
    const { action } = req.body;

    const commands = {
        'scale_1': 'docker service scale streamfix_stack_backend=1',
        'scale_2': 'docker service scale streamfix_stack_backend=2',
        'scale_0': 'docker service scale streamfix_stack_backend=0',
        'scale_4': 'docker service scale streamfix_stack_backend=4',
        'scale_5': 'docker service scale streamfix_stack_backend=5',
        'force_restart': 'docker service update --force streamfix_stack_backend'
    };

    const cmd = commands[action];
    if (!cmd) {
        return sendError(res, 400, 'INVALID_ACTION', `Action tidak valid. Pilih: ${Object.keys(commands).join(', ')}`);
    }

    // Jalankan perintah (non-blocking)
    exec(cmd, (err, stdout, stderr) => {
        if (err) console.error('Scale command error:', err.message);
    });

    return res.json({
        ok: true,
        action,
        command: cmd,
        message: `Perintah "${cmd}" dikirim. Tunggu 10-15 detik.`
    });
}));

// --- Demo UAS Soal 2: CDN Test (Flush → MISS → HIT, dengan pengukuran waktu) ---
app.post('/api/demo/cdn', requireAuth, asyncRoute(async (req, res) => {
    const http = require('http');
    const { exec } = require('child_process');
    const videoPath = '/videos/aku-ada-untukmu.mp4';

    // Helper: request video ke Edge, ukur durasi + total bytes + X-Cache-Status
    function fetchViaEdge(path) {
        return new Promise((resolve, reject) => {
            const start = Date.now();
            let bytes = 0;
            const r = http.get(`${CDN_EDGE_INTERNAL_URL}${path}`, edgeRes => {
                const cacheStatus = edgeRes.headers['x-cache-status'] || 'UNKNOWN';
                edgeRes.on('data', chunk => { bytes += chunk.length; });
                edgeRes.on('end', () => resolve({
                    cacheStatus: cacheStatus.toUpperCase(),
                    status: edgeRes.statusCode,
                    durationMs: Date.now() - start,
                    bytes
                }));
            });
            r.setTimeout(10000, () => { r.destroy(); reject(new Error('timeout')); });
            r.on('error', reject);
        });
    }

    // Helper: flush cache Edge via docker exec (backend punya docker.sock)
    function flushEdgeCache() {
        return new Promise(resolve => {
            exec(
                `docker ps --filter "name=streamfix_stack_media_edge" --format "{{.ID}}" | head -1`,
                (err, cidOut) => {
                    const cid = (cidOut || '').trim().split('\n')[0];
                    if (err || !cid) return resolve({ ok: false, message: 'Edge container tidak ditemukan' });
                    exec(
                        `docker exec ${cid} sh -c "rm -rf /var/cache/nginx/cache/* 2>/dev/null; echo flushed"`,
                        (err2, out2) => resolve({
                            ok: !err2 && /flushed/.test(out2 || ''),
                            message: err2 ? err2.message : 'Cache Edge dikosongkan'
                        })
                    );
                }
            );
        });
    }

    try {
        // STEP 1: Flush cache Edge
        const flush = await flushEdgeCache();

        // STEP 2: Request pertama — harus MISS (cache kosong)
        const miss = await fetchViaEdge(videoPath);

        // STEP 3: Request kedua, URL PERSIS SAMA — harus HIT
        const hit = await fetchViaEdge(videoPath);

        const faster = hit.durationMs < miss.durationMs;
        const speedup = miss.durationMs > 0
            ? Math.round((1 - hit.durationMs / miss.durationMs) * 100)
            : 0;

        return res.json({
            cdn: 'active',
            edgeUrl: CDN_EDGE_PUBLIC_URL,
            steps: {
                flush: { label: '1. Flush Cache Edge', ...flush },
                miss: { label: '2. Request Pertama (cache kosong)', ...miss, expected: 'MISS' },
                hit: { label: '3. Request Kedua (URL persis sama)', ...hit, expected: 'HIT' }
            },
            isMissOk: miss.cacheStatus.includes('MISS'),
            isHitOk: hit.cacheStatus.includes('HIT'),
            faster,
            speedup,
            conclusion: (miss.cacheStatus.includes('MISS') && hit.cacheStatus.includes('HIT'))
                ? `✅ CDN BEKERJA: request pertama MISS (${miss.durationMs} ms, dari Origin), request kedua HIT (${hit.durationMs} ms, dari cache Edge${faster ? ` — ${speedup}% lebih cepat` : ''}).`
                : `⚠ Hasil: req1=${miss.cacheStatus}, req2=${hit.cacheStatus}. Pastikan video sudah ada di Origin.`
        });
    } catch (err) {
        return res.status(503).json({
            error: { code: 'CDN_UNREACHABLE', message: `Edge CDN tidak dapat dijangkau: ${err.message}` }
        });
    }
}));

// --- Demo UAS Soal 2: CDN Status ringan (GET) ---
app.get('/api/demo/cdn/status', asyncRoute(async (req, res) => {
    if (!CDN_ACTIVE) {
        return res.json({ cdn: 'disabled', message: 'CDN tidak aktif. Set CDN_EDGE_PUBLIC_URL di .env' });
    }
    const http = require('http');
    try {
        await new Promise((resolve, reject) => {
            const r = http.get(`${CDN_EDGE_INTERNAL_URL}/`, r2 => { r2.resume(); resolve(); });
            r.setTimeout(3000, () => { r.destroy(); reject(new Error('timeout')); });
            r.on('error', reject);
        });
        return res.json({ cdn: 'active', publicUrl: CDN_EDGE_PUBLIC_URL, internalUrl: CDN_EDGE_INTERNAL_URL });
    } catch {
        return res.status(503).json({ cdn: 'unreachable', publicUrl: CDN_EDGE_PUBLIC_URL, internalUrl: CDN_EDGE_INTERNAL_URL });
    }
}));

// --- Demo UAS Soal 3: Load endpoint (dihajar load generator, counter di Redis) ---
app.get('/api/demo/load', asyncRoute(async (req, res) => {
    if (redisClient.isReady) {
        try { await redisClient.incr('demo:load:count'); } catch {}
    }
    return res.json({ ok: true, t: Date.now() });
}));

// --- Demo UAS Soal 3: Autoscaler engine ---
const AS_INTERVAL_MS = 5000;

async function asGetConfig() {
    const defaults = { running: 'off', min: '1', max: '5', up: '10', down: '2' };
    if (!redisClient.isReady) return defaults;
    try {
        const keys = Object.keys(defaults);
        const vals = await redisClient.mGet(keys.map(k => `demo:as:${k}`));
        keys.forEach((k, i) => { if (vals[i] !== null) defaults[k] = vals[i]; });
    } catch {}
    return defaults;
}

async function asSetConfig(patch) {
    if (!redisClient.isReady) return;
    for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined && v !== null) {
            await redisClient.set(`demo:as:${k}`, String(v));
        }
    }
}

async function asLogEvent(msg, type = 'info') {
    if (!redisClient.isReady) return;
    try {
        await redisClient.lPush('demo:as:log', JSON.stringify({
            time: new Date().toISOString(), type, msg
        }));
        await redisClient.lTrim('demo:as:log', 0, 49);
    } catch {}
}

function asGetDesiredReplicas() {
    return new Promise(resolve => {
        exec('docker service ls --filter "name=streamfix_stack_backend" --format "{{.Replicas}}"',
            (err, out) => {
                const m = (out || '').trim().match(/^(\d+)\/(\d+)/);
                resolve(err || !m ? 1 : Number(m[2])); // angka kanan = desired
            });
    });
}

function asScaleTo(n) {
    return new Promise(resolve => {
        exec(`docker service scale streamfix_stack_backend=${n}`,
            { timeout: 15000 },
            err => resolve(!err));
    });
}

// Loop autoscaler — jalan di semua replica, tapi hanya LEADER (Redis lock) yang bertindak
let asLastCount = null;
setInterval(async () => {
    if (!redisClient.isReady) return;
    const os = require('os');
    const cfg = await asGetConfig();

    if (cfg.running !== 'on') { asLastCount = null; return; }

    // Ambil lock leader (hanya satu replica yang boleh mengatur scale)
    let isLeader = false;
    try {
        const got = await redisClient.set('demo:as:lock', os.hostname(), { EX: 8, NX: true });
        isLeader = got === 'OK';
    } catch { return; }
    if (!isLeader) return;

    // Hitung rate
    const countStr = await redisClient.get('demo:load:count').catch(() => null);
    const count = Number(countStr || 0);
    if (asLastCount === null) {
        asLastCount = count; // interval pertama: baseline saja
        await redisClient.set('demo:as:rate', '0');
        return;
    }
    const rate = (count - asLastCount) / (AS_INTERVAL_MS / 1000);
    asLastCount = count;
    await redisClient.set('demo:as:rate', rate.toFixed(1));

    // Reset counter agar tidak overflow
    if (count > 1000000) {
        await redisClient.set('demo:load:count', '0');
        asLastCount = 0;
    }

    const min = Number(cfg.min), max = Number(cfg.max);
    const up = Number(cfg.up), down = Number(cfg.down);
    const replicas = await asGetDesiredReplicas();

    if (rate > up && replicas < max) {
        const ok = await asScaleTo(replicas + 1);
        await asLogEvent(
            `🔺 SCALE UP: ${replicas} → ${replicas + 1} replica (beban ${rate.toFixed(1)} req/s > ${up})`,
            'up'
        );
        if (ok) await asLogEvent(`   ✅ Sekarang ${replicas + 1} replica aktif`, 'up');
    } else if (rate < down && replicas > min) {
        // Grace: 2 siklus berturut-turut rate rendah baru scale down
        const low = await redisClient.get('demo:as:low').catch(() => null);
        if (low === '1') {
            const ok = await asScaleTo(replicas - 1);
            await asLogEvent(
                `🔻 SCALE DOWN: ${replicas} → ${replicas - 1} replica (beban ${rate.toFixed(1)} req/s < ${down})`,
                'down'
            );
            if (ok) await asLogEvent(`   ✅ Sekarang ${replicas - 1} replica aktif`, 'down');
            await redisClient.set('demo:as:low', '0');
        } else {
            await redisClient.set('demo:as:low', '1');
            await asLogEvent(`Beban rendah terdeteksi (${rate.toFixed(1)} req/s) — menunggu 1 siklus lagi untuk scale down`, 'wait');
        }
    } else {
        await redisClient.set('demo:as:low', '0');
    }
}, AS_INTERVAL_MS);

// --- Demo UAS Soal 3: kontrol & status autoscaler ---
app.get('/api/demo/autoscale', asyncRoute(async (req, res) => {
    const cfg = await asGetConfig();
    const rate = await redisClient.get('demo:as:rate').catch(() => '0');
    const count = await redisClient.get('demo:load:count').catch(() => '0');
    const replicas = await asGetDesiredReplicas();
    let events = [];
    try {
        const raw = await redisClient.lRange('demo:as:log', 0, 19);
        events = raw.map(e => JSON.parse(e));
    } catch {}
    return res.json({
        running: cfg.running === 'on',
        min: Number(cfg.min), max: Number(cfg.max),
        upThreshold: Number(cfg.up), downThreshold: Number(cfg.down),
        rate: Number(rate || 0),
        totalRequests: Number(count || 0),
        replicas,
        events
    });
}));

app.post('/api/demo/autoscale', requireAuth, asyncRoute(async (req, res) => {
    const { action, min, max, up, down } = req.body;

    if (action === 'start') {
        await asSetConfig({ running: 'on' });
        await asSetConfig({ min: min || 1, max: max || 5, up: up || 10, down: down || 2 });
        await asLogEvent('⚡ Autoscaler DIAKTIFKAN — memantau beban setiap 5 detik', 'start');
        return res.json({ ok: true, message: 'Autoscaler aktif' });
    }
    if (action === 'stop') {
        await asSetConfig({ running: 'off' });
        await asLogEvent('⏹ Autoscaler DIMATIKAN', 'stop');
        return res.json({ ok: true, message: 'Autoscaler berhenti' });
    }
    if (action === 'clearlog') {
        try { await redisClient.del('demo:as:log'); } catch {}
        return res.json({ ok: true, message: 'Log dibersihkan' });
    }
    return sendError(res, 400, 'INVALID_ACTION', 'Action harus: start, stop, atau clearlog');
}));

// --- Demo UAS Soal 4 (v2): Dynamic Shard Router & Auto-Manager ---
// Shard logis = SCHEMA di dalam 1 instance PostgreSQL (db_shard1) — hemat RAM di 1 node
const SH_MAX_SHARDS = 3;
const SH_THRESHOLD = 3; // playlist per shard sebelum scale out

const shCrypto = require('crypto');

async function shInit() {
    const pool = shardPools[0];
    await pool.query(`CREATE TABLE IF NOT EXISTS public.shard_registry (
        schema_name text PRIMARY KEY,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS public.shard_events (
        id bigserial PRIMARY KEY,
        time timestamptz NOT NULL DEFAULT now(),
        type text NOT NULL,
        msg text NOT NULL
    )`);
    const c = await pool.query(`SELECT count(*)::int AS n FROM public.shard_registry`);
    if (c.rows[0].n === 0) {
        await shCreateShard(1);
        await shEv('init', '⚙️ Sistem sharding dimulai dengan 1 shard aktif (shard_1)');
    }
}

async function shCreateShard(n) {
    const pool = shardPools[0];
    await pool.query(`CREATE SCHEMA IF NOT EXISTS shard_${n}`);
    await pool.query(`CREATE TABLE IF NOT EXISTS shard_${n}.playlists (
        id bigserial PRIMARY KEY,
        user_id integer NOT NULL,
        name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`INSERT INTO public.shard_registry (schema_name, active)
        VALUES ('shard_${n}', true)
        ON CONFLICT (schema_name) DO UPDATE SET active = true`);
}

async function shEv(type, msg) {
    await shardPools[0].query(
        `INSERT INTO public.shard_events (type, msg) VALUES ($1, $2)`, [type, msg]
    );
}

async function shAllSchemas() {
    const r = await shardPools[0].query(
        `SELECT schema_name, active FROM public.shard_registry ORDER BY schema_name`
    );
    return r.rows;
}

async function shActive() {
    const r = await shardPools[0].query(
        `SELECT schema_name FROM public.shard_registry WHERE active ORDER BY schema_name`
    );
    return r.rows.map(row => row.schema_name);
}

async function shCountIn(schema) {
    const r = await shardPools[0].query(`SELECT count(*)::int AS n FROM ${schema}.playlists`);
    return r.rows[0].n;
}

async function shTotal() {
    const all = await shAllSchemas();
    let total = 0;
    for (const s of all) total += await shCountIn(s.schema_name);
    return total;
}

// Router: hash user_id + sequence → shard aktif (deterministik + tersebar)
async function shRoute(userId, seq) {
    const actives = await shActive();
    const h = shCrypto.createHash('sha256').update(`${userId}:${seq}`).digest();
    return actives[h.readUInt32BE(0) % actives.length];
}

// Cek & eksekusi auto-scale (dipanggil setelah tiap tulis/hapus)
async function shAutoscale(afterAction) {
    const actives = await shActive();
    const total = await shTotal();

    // SCALE OUT: data melewati kapasitas shard aktif → buat shard baru
    if (total > SH_THRESHOLD * actives.length && actives.length < SH_MAX_SHARDS) {
        const n = actives.length + 1;
        await shCreateShard(n);
        await shEv('scaleout', `🔺 SCALE OUT: total ${total} playlist > ${SH_THRESHOLD * actives.length} (kapasitas ${actives.length} shard) → shard_${n} DIBUAT & DIAKTIFKAN otomatis`);
        return { action: 'scaleout', newShard: `shard_${n}` };
    }

    // SCALE IN: data muat di shard lebih sedikit → merge & nonaktifkan shard terakhir
    const recheck = await shActive();
    const t = await shTotal();
    while (recheck.length > 1 && t < SH_THRESHOLD * (recheck.length - 1)) {
        const last = recheck[recheck.length - 1];
        const movingCount = await shCountIn(last);
        if (movingCount > 0) {
            await shardPools[0].query(
                `INSERT INTO shard_1.playlists (user_id, name, created_at)
                 SELECT user_id, name, created_at FROM ${last}.playlists`
            );
            await shardPools[0].query(`DELETE FROM ${last}.playlists`);
        }
        await shardPools[0].query(
            `UPDATE public.shard_registry SET active = false WHERE schema_name = $1`, [last]
        );
        const after = await shTotal();
        await shEv('scalein', `🔻 SCALE IN: total ${t} playlist cukup di ${recheck.length - 1} shard → ${movingCount} data dari ${last} di-MERGE ke shard_1, ${last} dinonaktifkan (data kini ${after}, tidak ada yang hilang)`);
        recheck.splice(recheck.length - 1, 1);
    }
    return { action: afterAction };
}

// Status lengkap untuk panel
async function shStatus() {
    await shInit();
    const schemas = await shAllSchemas();
    const shards = [];
    let total = 0;
    for (const s of schemas) {
        const count = await shCountIn(s.schema_name);
        total += count;
        shards.push({ name: s.schema_name, active: s.active, count });
    }
    const events = (await shardPools[0].query(
        `SELECT time, type, msg FROM public.shard_events ORDER BY id DESC LIMIT 25`
    )).rows.map(r => ({ time: r.time, type: r.type, msg: r.msg }));

    return {
        total,
        threshold: SH_THRESHOLD,
        maxShards: SH_MAX_SHARDS,
        activeCount: shards.filter(s => s.active).length,
        shards,
        events
    };
}

app.get('/api/demo/sharding', requireAuth, asyncRoute(async (req, res) => {
    return res.json(await shStatus());
}));

// Tambah playlist — routing otomatis + auto scale out
app.post('/api/demo/sharding/playlist', requireAuth, asyncRoute(async (req, res) => {
    await shInit();
    const seq = (await shTotal()) + 1;
    const name = `Playlist Demo ${seq}`;
    const target = await shRoute(req.userId, seq);
    await shardPools[0].query(
        `INSERT INTO ${target}.playlists (user_id, name) VALUES ($1, $2)`,
        [req.userId, name]
    );
    await shEv('add', `＋ "${name}" (user ${req.userId}) ditulis ke ${target} (routing hash otomatis)`);
    const scale = await shAutoscale('add');
    return res.json({ ok: true, name, target: target, scale, status: await shStatus() });
}));

// Hapus playlist terbaru — auto scale in (merge)
app.post('/api/demo/sharding/playlist/delete', requireAuth, asyncRoute(async (req, res) => {
    await shInit();
    // Cari playlist terbaru di semua schema (aktif atau tidak — hanya aktif yang punya data)
    const schemas = await shAllSchemas();
    let newest = null;
    for (const s of schemas) {
        const r = await shardPools[0].query(
            `SELECT id, user_id, name, created_at FROM ${s.schema_name}.playlists ORDER BY created_at DESC, id DESC LIMIT 1`
        );
        const row = r.rows[0];
        if (row && (!newest || row.created_at > newest.created_at)) {
            newest = { ...row, schema: s.schema_name };
        }
    }
    if (!newest) {
        return res.json({ ok: false, message: 'Tidak ada playlist demo tersisa.', status: await shStatus() });
    }
    await shardPools[0].query(`DELETE FROM ${newest.schema}.playlists WHERE id = $1`, [newest.id]);
    await shEv('delete', `－ "${newest.name}" dihapus dari ${newest.schema}`);
    const scale = await shAutoscale('delete');
    return res.json({ ok: true, deleted: { name: newest.name, schema: newest.schema }, scale, status: await shStatus() });
}));

// Reset demo sharding
app.post('/api/demo/sharding/reset', requireAuth, asyncRoute(async (req, res) => {
    const pool = shardPools[0];
    const schemas = await shAllSchemas();
    for (const s of schemas) {
        if (s.schema_name !== 'shard_1') {
            await pool.query(`DROP SCHEMA IF EXISTS ${s.schema_name} CASCADE`);
        } else {
            await pool.query(`DELETE FROM shard_1.playlists`);
        }
    }
    await pool.query(`DELETE FROM public.shard_registry`);
    await pool.query(`DELETE FROM public.shard_events`);
    await shInit();
    await shEv('reset', '↺ Demo sharding direset — 1 shard aktif, 0 playlist');
    return res.json({ ok: true, status: await shStatus() });
}));

app.use((req, res) => sendError(res, 404, 'NOT_FOUND', 'Endpoint tidak ditemukan.'));

app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }
    if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
        return sendError(res, 400, 'INVALID_JSON', 'Format JSON tidak valid.');
    }
    if (error.type === 'entity.too.large') {
        return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Ukuran request terlalu besar.');
    }
    console.error('Request failed:', error);
    return sendError(res, 500, 'INTERNAL_ERROR', 'Terjadi kesalahan pada server.');
});

// --- Initialize Auth DB and distribute catalog seed data across the shards ---
async function initializeSchema() {
    const [authSchema, shardSchema] = await Promise.all([
        fs.readFile(path.join(__dirname, 'auth-schema.sql'), 'utf8'),
        fs.readFile(path.join(__dirname, 'schema.sql'), 'utf8')
    ]);

    async function applySchema(databasePool, schema, name, seed = []) {
        const client = await databasePool.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock($1)', ['814573102']);
            await client.query(schema);
            for (const song of seed) {
                await client.query(
                    `INSERT INTO songs
                        (id, title, genre, release_year, rating, poster_path, video_url)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)
                     ON CONFLICT (id) DO UPDATE SET
                        title = EXCLUDED.title,
                        genre = EXCLUDED.genre,
                        release_year = EXCLUDED.release_year,
                        rating = EXCLUDED.rating,
                        poster_path = EXCLUDED.poster_path,
                        video_url = EXCLUDED.video_url`,
                    song
                );
            }
            if (seed.length > 0) {
                await client.query(
                    `SELECT setval(
                        pg_get_serial_sequence('songs', 'id'),
                        GREATEST(COALESCE((SELECT MAX(id) FROM songs), 1), 1),
                        true
                    )`
                );
            }
            await client.query('COMMIT');
            console.log(`Schema initialized on ${name}.`);
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error(`PostgreSQL schema rollback failed on ${name}:`, rollbackError);
            }
            throw error;
        } finally {
            client.release();
        }
    }

    await applySchema(authPool, authSchema, 'auth');
    await Promise.all(shardPools.map((shardPool, index) => {
        const shardSeed = seedSongs.filter(song => getShardIndex(song[0]) === index);
        return applySchema(shardPool, shardSchema, `shard${index + 1}`, shardSeed);
    }));
}

async function startServer() {
    // Retry init schema — DB mungkin belum siap saat container start
    let lastErr = null;
    for (let attempt = 1; attempt <= 12; attempt++) {
        try {
            await initializeSchema();
            lastErr = null;
            break;
        } catch (error) {
            lastErr = error;
            console.error(`Init schema gagal (percobaan ${attempt}/12): ${error.message}. Menunggu 5 detik...`);
            await new Promise(r => setTimeout(r, 5000));
        }
    }
    if (lastErr) throw lastErr;
    console.log('Auth schema and three catalog shard schemas are ready.');

    try {
        await redisClient.connect();
        console.log('Connected to Redis.');
    } catch (error) {
        console.error('Redis unavailable; continuing without cache:', error.message);
    }

    const server = app.listen(PORT, () => {
        console.log(`StreamFix API running on port ${PORT}.`);
    });

    const shutdown = signal => {
        console.log(`${signal} received; shutting down.`);
        server.close(async error => {
            if (error) {
                console.error('HTTP server shutdown failed:', error);
                process.exitCode = 1;
            }
            await Promise.all([
                authPool.end(),
                ...shardPools.map(shardPool => shardPool.end()),
                redisClient.isOpen ? redisClient.quit() : Promise.resolve()
            ]);
        });
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
    return server;
}

if (require.main === module) {
    startServer().catch(error => {
        console.error('StreamFix startup failed:', error);
        process.exitCode = 1;
    });
}

module.exports = {
    app,
    pool,
    authPool,
    pool1,
    pool2,
    pool3,
    shardPools,
    redisClient,
    getShardPool,
    getAllPools,
    getSongsByIds,
    initializeSchema,
    startServer
};
