const express = require('express');
const path = require('path');
const { createProxyMiddleware } = require('http-proxy-middleware');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const BACKEND_URL = process.env.BACKEND_URL || 'http://127.0.0.1:3001';

app.disable('x-powered-by');
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'streamfix.html'));
});

app.use(createProxyMiddleware({
    target: BACKEND_URL,
    changeOrigin: true,
    proxyTimeout: 30000,
    pathFilter: requestPath => ['/api', '/images', '/videos'].some(prefix =>
        requestPath === prefix || requestPath.startsWith(`${prefix}/`)
    ),
    on: {
        error(error, req, res) {
            console.error('Backend proxy error:', error.message);
            if (!res.headersSent) {
                res.status(502).json({
                    error: {
                        code: 'BACKEND_UNAVAILABLE',
                        message: 'Layanan StreamFix sedang tidak tersedia.'
                    }
                });
            }
        }
    }
}));

app.use((req, res) => {
    res.status(404).json({
        error: {
            code: 'NOT_FOUND',
            message: 'Halaman tidak ditemukan.'
        }
    });
});

app.listen(PORT, () => {
    console.log(`StreamFix frontend running on port ${PORT}.`);
});
