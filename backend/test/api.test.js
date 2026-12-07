process.env.JWT_SECRET ||= 'streamfix-integration-test-secret-32-characters-minimum';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, test } = require('node:test');
const { app, initializeSchema, authPool, shardPools } = require('../app');

const email = `streamfix-${randomUUID()}@example.test`;
const secondEmail = `streamfix-${randomUUID()}@example.test`;
const password = 'test-password-123';
let server;
let baseUrl;
let userId;
let secondUserId;

async function request(url, { method = 'GET', body, cookie } = {}) {
    const response = await fetch(`${baseUrl}${url}`, {
        method,
        headers: {
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(cookie ? { Cookie: cookie } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = response.status === 204 ? null : await response.json();
    const setCookie = response.headers.get('set-cookie');
    return {
        response,
        data,
        cookie: setCookie ? setCookie.split(';')[0] : cookie
    };
}

before(async () => {
    await Promise.all([initializeSchema(), initializeSchema()]);
    await new Promise(resolve => {
        server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (userId) await authPool.query('DELETE FROM users WHERE id = $1', [userId]);
    if (secondUserId) await authPool.query('DELETE FROM users WHERE id = $1', [secondUserId]);
    if (server) {
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
        });
    }
    await Promise.all([authPool.end(), ...shardPools.map(shardPool => shardPool.end())]);
});

test('auth, private dashboard, favorites, playlist CRUD, and playback endpoints', async () => {
    const health = await request('/api/health');
    assert.equal(health.response.status, 200);
    for (const dependency of ['auth', 'shard1', 'shard2', 'shard3']) {
        assert.equal(health.data.dependencies[dependency], 'available');
    }
    const streamStatus = await request('/api/stream/status');
    assert.equal(streamStatus.response.status, 200);
    const streamData = await request('/api/stream/data?id=1');
    assert.equal(streamData.response.status, 200);
    assert.equal(streamData.data.data.id, 1);

    const unauthenticated = await request('/api/me/dashboard');
    assert.equal(unauthenticated.response.status, 401);

    const invalidRegistration = await request('/api/auth/register', {
        method: 'POST',
        body: { name: 'A', email: 'not-an-email', password: 'short' }
    });
    assert.equal(invalidRegistration.response.status, 400);
    const oversizedPassword = await request('/api/auth/register', {
        method: 'POST',
        body: { name: 'Test Listener', email, password: 'x'.repeat(73) }
    });
    assert.equal(oversizedPassword.response.status, 400);

    const registration = await request('/api/auth/register', {
        method: 'POST',
        body: { name: 'Test Listener', email: email.toUpperCase(), password }
    });
    assert.equal(registration.response.status, 201);
    assert.ok(registration.cookie?.startsWith('streamfix_session='));
    assert.equal(registration.data.user.email, email);
    userId = registration.data.user.id;

    const duplicateRegistration = await request('/api/auth/register', {
        method: 'POST',
        body: { name: 'Test Listener', email, password }
    });
    assert.equal(duplicateRegistration.response.status, 409);

    const me = await request('/api/auth/me', { cookie: registration.cookie });
    assert.equal(me.response.status, 200);
    assert.equal(me.data.user.id, userId);

    const dashboard = await request('/api/me/dashboard', { cookie: registration.cookie });
    assert.equal(dashboard.response.status, 200);
    assert.deepEqual(dashboard.data.favorites, []);
    assert.deepEqual(dashboard.data.playlists, []);

    const catalog = await request('/api/catalog?limit=10');
    assert.equal(catalog.response.status, 200);
    assert.deepEqual(catalog.data.items.map(song => song.id), [1, 2, 3, 4, 5, 6]);
    assert.ok(catalog.data.items[0].posterUrl);

    const emptyPlaylists = await request('/api/me/playlists', { cookie: registration.cookie });
    assert.deepEqual(emptyPlaylists.data.items, []);

    const addFavorite = await request('/api/me/favorites/1', {
        method: 'PUT',
        cookie: registration.cookie
    });
    assert.equal(addFavorite.response.status, 204);
    const favorites = await request('/api/me/favorites', { cookie: registration.cookie });
    assert.deepEqual(favorites.data.items.map(song => song.id), [1]);

    const createdPlaylist = await request('/api/me/playlists', {
        method: 'POST',
        cookie: registration.cookie,
        body: { name: 'Test Playlist', description: 'Private collection' }
    });
    assert.equal(createdPlaylist.response.status, 201);
    const playlistId = createdPlaylist.data.playlist.id;
    const playlists = await request('/api/me/playlists', { cookie: registration.cookie });
    assert.equal(playlists.data.items[0].id, playlistId);

    const addSong = await request(`/api/me/playlists/${playlistId}/songs/2`, {
        method: 'PUT',
        cookie: registration.cookie
    });
    assert.equal(addSong.response.status, 204);
    const playlist = await request(`/api/me/playlists/${playlistId}`, {
        cookie: registration.cookie
    });
    assert.equal(playlist.response.status, 200);
    assert.deepEqual(playlist.data.songs.map(song => song.id), [2]);

    const updatedPlaylist = await request(`/api/me/playlists/${playlistId}`, {
        method: 'PATCH',
        cookie: registration.cookie,
        body: { name: 'Updated Playlist' }
    });
    assert.equal(updatedPlaylist.data.playlist.name, 'Updated Playlist');

    const secondRegistration = await request('/api/auth/register', {
        method: 'POST',
        body: { name: 'Other Listener', email: secondEmail, password }
    });
    assert.equal(secondRegistration.response.status, 201);
    secondUserId = secondRegistration.data.user.id;

    const privatePlaylist = await request(`/api/me/playlists/${playlistId}`, {
        cookie: secondRegistration.cookie
    });
    assert.equal(privatePlaylist.response.status, 404);
    const privateFavorites = await request('/api/me/favorites', {
        cookie: secondRegistration.cookie
    });
    assert.deepEqual(privateFavorites.data.items, []);

    const removeSong = await request(`/api/me/playlists/${playlistId}/songs/2`, {
        method: 'DELETE',
        cookie: registration.cookie
    });
    assert.equal(removeSong.response.status, 204);

    const removeFavorite = await request('/api/me/favorites/1', {
        method: 'DELETE',
        cookie: registration.cookie
    });
    assert.equal(removeFavorite.response.status, 204);
    const noFavorites = await request('/api/me/favorites', { cookie: registration.cookie });
    assert.deepEqual(noFavorites.data.items, []);

    const deletePlaylist = await request(`/api/me/playlists/${playlistId}`, {
        method: 'DELETE',
        cookie: registration.cookie
    });
    assert.equal(deletePlaylist.response.status, 204);
    const deletedPlaylist = await request(`/api/me/playlists/${playlistId}`, {
        cookie: registration.cookie
    });
    assert.equal(deletedPlaylist.response.status, 404);

    const login = await request('/api/auth/login', {
        method: 'POST',
        body: { email: email.toUpperCase(), password }
    });
    assert.equal(login.response.status, 200);
    assert.ok(login.cookie?.startsWith('streamfix_session='));

    const wrongPassword = await request('/api/auth/login', {
        method: 'POST',
        body: { email, password: 'wrong-password' }
    });
    assert.equal(wrongPassword.response.status, 401);
    const oversizedLoginPassword = await request('/api/auth/login', {
        method: 'POST',
        body: { email, password: 'x'.repeat(73) }
    });
    assert.equal(oversizedLoginPassword.response.status, 400);

    const logout = await request('/api/auth/logout', {
        method: 'POST',
        cookie: login.cookie
    });
    assert.equal(logout.response.status, 204);
    const signedOut = await request('/api/auth/me', { cookie: logout.cookie });
    assert.equal(signedOut.response.status, 401);

    const invalidStreamId = await request('/api/stream/data?id=invalid');
    assert.equal(invalidStreamId.response.status, 400);
});
