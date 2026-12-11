# Security Summary

- **Same-Origin API & WebSocket Guard (`server.ts`)**: All `/api/*` endpoints and `/api/live` WebSocket handshakes validate the request `Origin` header against the active server host, `APP_URL`, or local loopback origins. Disallowed third-party origins are rejected with HTTP `403`, preventing cross-site request abuse and cross-site WebSocket hijacking.
- **Security Headers & Cache Isolation (`server.ts`, `vite.config.ts`)**: Disabled `X-Powered-By`, applied `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: microphone=(self), camera=()`, set `Cache-Control: no-store` on all `/api/*` responses, and configured Workbox `NetworkOnly` routing for `/api/` so private API payloads are never stored in the service worker cache.
- **SSRF & Secret Protection (`server.ts`)**: `GEMINI_API_KEY` stays strictly server-side with lazy client initialization and redacted error logging. Public webpage inspection (`fetchPublicPage`) restricts URLs to `http:`/`https:`, blocks private/loopback IP ranges before fetching, and disables automatic redirects.
- **Client Input & Output Safety (`src/App.tsx`, `src/hooks/useAudioEngine.ts`)**: Added `isSafeHttpUrl` filtering on external source links rendered in conversation transcripts and validated `content-type: application/json` before parsing API responses.
- **Database Access Rules (`firestore.rules`)**: Default-deny catch-all rule combined with strict `request.auth.uid` ownership checks, verified-email gates, and immutable `uid` field enforcement across user profiles, conversations, and messages.

## PoC Verification

- **CORS & WebSocket Origin Rejection (Verified)**:
  - `GET http://localhost:3000/api/health` with `Origin: https://evil.example` returned HTTP `403` JSON (`{"error":"مصدر الطلب غير مصرح به."}`).
  - `GET http://localhost:3000/api/health` with `Origin: http://localhost:3000` returned HTTP `200` with `access-control-allow-origin: http://localhost:3000`, `cache-control: no-store`, and `x-content-type-options: nosniff`.
  - WebSocket upgrade to `ws://localhost:3000/api/live` with `Origin: https://evil.example` was rejected during handshake with HTTP `403`.
- **JSON-Only Error Handling (Verified)**:
  - `POST /api/chat`, `POST /api/chat/stream`, `POST /api/tts`, `POST /api/transcribe`, and `GET /api/nonexistent` all returned `application/json` payloads (`503` when `GEMINI_API_KEY` is absent, `404` for unknown routes) rather than HTML fallbacks.
- **Firestore Security & Unit Tests (Verified)**:
  - `npx eslint firestore.rules` passed cleanly.
  - `npx tsx --test src/shared/*.test.ts firestore.rules.test.ts` passed 13/13 tests.
- **Production Static & PWA Headers (Verified)**:
  - Ephemeral production boot (`NODE_ENV=production`) served `/offline.html`, `/manifest.webmanifest` (`application/manifest+json`), and `/sw.js` with `Cache-Control: no-cache`, and hashed `/assets/*.js` chunks with `Cache-Control: public, max-age=31536000, immutable`.
