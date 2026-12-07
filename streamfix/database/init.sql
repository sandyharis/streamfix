-- init.sql — PostgreSQL 15 · Week 3 standalone demo
-- Database streamfix_db dibuat otomatis oleh POSTGRES_DB env var
-- File ini dijalankan sekali saat container postgres pertama kali inisialisasi

CREATE TABLE IF NOT EXISTS videos (
    id      SERIAL PRIMARY KEY,
    title   VARCHAR(160) NOT NULL,
    filename VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO videos (title, filename) VALUES
    ('Aku Ada Untukmu', 'aku-ada-untukmu.mp4'),
    ('Gemilang',        'gemilang.mp4'),
    ('Ini Abadi',       'ini_abadi.mp4')
ON CONFLICT DO NOTHING;
