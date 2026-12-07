# StreamFix API

The playback service owns the catalog, account, favorite, and playlist APIs. PostgreSQL stores accounts and each listener's private library; passwords are stored as bcrypt hashes. The browser receives a 12-hour HttpOnly session cookie. The frontend's Nginx config proxies `/api`, `/images`, and `/videos` to this service so browser requests remain same-origin.

## Configuration

Set `POSTGRES_PASSWORD`, an alphanumeric `REPLICATION_PASSWORD`, and a random `JWT_SECRET` of at least 32 characters in the deployment environment. Never commit real values. `POSTGRES_USER`, `SHARD_DB_NAME`, and `AUTH_DB_NAME` default to `streamfix_user`, `streamfix_db`, and `streamfix_auth`. Set `COOKIE_SECURE=true` when serving the frontend over HTTPS; the local HTTP failover demo defaults to `false`.

Registration requires a display name, valid email, and password of at least 8 characters and no more than 72 UTF-8 bytes.

The service writes account, favorite, and playlist records to the separate Auth DB. Catalog songs are stored only on the shard selected by `SHA-256(video_id) mod 3`; catalog reads fan out to all three shards. On startup, an advisory lock initializes the Auth DB and each shard, and the six sample songs are seeded into their assigned shards. Pool size is configurable with `DB_POOL_MAX` (default `3` per database pool). Redis is an optional cache and is not the source of truth.

Build the updated backend image before deploying the stack:

```sh
docker build -t streamfix-playback:1.3 ./backend
```

For Docker Swarm, make the image available on Node1 before deploying `docker-compose.yml`. The main frontend is served at `http://NODE1:8080`; backend API port `3001` is bound on Node1.

The new stack uses fresh, explicitly named `streamfix_3node_*` volumes. Existing two-shard volumes are left untouched and are not migrated automatically. The four PostgreSQL standby services use `pg_basebackup` on first start, then follow their primary via physical streaming replication.

## API

JSON errors use `{ "error": { "code": "...", "message": "..." } }`. Authenticated routes require the session cookie set by registration or login. All playlist and favorite operations are scoped to the signed-in user.

| Method | Path | Access | Behavior |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Database and optional cache health |
| `GET` | `/api/catalog?q=&genre=&limit=&offset=` | Public | Searchable, paginated song catalog |
| `POST` | `/api/auth/register` | Public | Create an account and sign in; body: `name`, `email`, `password` |
| `POST` | `/api/auth/login` | Public | Sign in; body: `email`, `password` |
| `POST` | `/api/auth/logout` | Public | Clear the session cookie |
| `GET` | `/api/auth/me` | Signed in | Current account |
| `GET` | `/api/me/dashboard` | Signed in | Current account, favorites, and playlist summaries |
| `GET` | `/api/me/favorites` | Signed in | List the account's favorite songs |
| `PUT` | `/api/me/favorites/:songId` | Signed in | Add a favorite (idempotent) |
| `DELETE` | `/api/me/favorites/:songId` | Signed in | Remove a favorite |
| `GET` | `/api/me/playlists` | Signed in | List the account's playlists |
| `POST` | `/api/me/playlists` | Signed in | Create a playlist; body: `name`, optional `description` |
| `GET` | `/api/me/playlists/:playlistId` | Signed in | Get a playlist and its songs |
| `PATCH` | `/api/me/playlists/:playlistId` | Signed in | Update `name` and/or `description` |
| `DELETE` | `/api/me/playlists/:playlistId` | Signed in | Delete a playlist |
| `PUT` | `/api/me/playlists/:playlistId/songs/:songId` | Signed in | Add a song to a playlist (idempotent) |
| `DELETE` | `/api/me/playlists/:playlistId/songs/:songId` | Signed in | Remove a song from a playlist |
| `GET` | `/api/stream/status` | Public | Playback service status |
| `GET` | `/api/stream/data?id=:songId` | Public | Song metadata, using Redis when available |

## Integration checks

`npm test` runs the API flow against the three shard databases and the Auth DB. Configure `SHARD1_HOST`, `SHARD2_HOST`, `SHARD3_HOST`, `AUTH_DB_HOST`, `DB_USER`, `DB_PASSWORD`, `SHARD_DB_NAME`, and `AUTH_DB_NAME` for an isolated test environment. Use `SHARD1_PORT` through `SHARD3_PORT` and `AUTH_DB_PORT` if their ports differ from `DB_PORT`/5432. It creates and removes test accounts; do not point it at production data. The shard-router unit tests do not require PostgreSQL.

These are functional integration checks, not a 1,000-user load test. Run any load test only against an environment you own or are authorized to test, and monitor the API, PostgreSQL, Redis, and host resource limits.
