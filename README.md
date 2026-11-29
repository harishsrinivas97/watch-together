# Watch Together — Real-Time Peer-to-Peer Movie Streaming

**Watch Together** is a full-stack real-time movie streaming application that lets two friends watch a locally stored movie together over the internet with synchronized playback, WebRTC peer-to-peer streaming, and live chat—without uploading the movie to any central server.

## Features
- **Peer-to-Peer Local Movie Streaming (WebRTC):** Host selects an MP4 or WebM file from their computer; it streams directly to the guest via encrypted WebRTC `MediaStream` tracks (`video.captureStream()`). Local file paths are never exposed.
- **Frame-Accurate Synchronization:** Play, pause, seek, playback speed (`0.5x`–`2x`), periodic drift heartbeat, buffering indicators, and automatic reconnection sync.
- **Private Rooms (Max 2 Participants):** Unique room IDs + cryptographic invite tokens enforce strict 1-on-1 private access.
- **Modern Video Player:** Custom controls with Play/Pause, Volume/Mute, Progress Bar, Skip ±10s, Playback Speed, `.vtt`/`.srt` Subtitle loader, Picture-in-Picture, and Fullscreen.
- **Real-Time Chat:** Integrated side chat with sender name, timestamp, and quick emoji picker.
- **Authentication:** Register/Login with MySQL + JWT, profile picture upload, or instant Guest login.

## Project Structure
```
watch-together/
├── database/
│   └── schema.sql            # MySQL schema (users, rooms, watch_sessions, chat_messages)
├── backend/
│   ├── .env                  # Server & MySQL configuration
│   ├── package.json
│   └── src/
│       ├── config/db.js      # MySQL pool + automatic in-memory fallback
│       ├── middleware/auth.js
│       ├── routes/
│       │   ├── auth.js       # Register, Login, Guest, Avatar upload
│       │   └── rooms.js      # Create room, Validate invite, Watch history
│       ├── socket/
│       │   └── signaling.js  # Socket.IO WebRTC signaling, sync, chat
│       └── server.js         # Express + Socket.IO + static production serving
└── frontend/
    ├── package.json
    ├── vite.config.js
    └── src/
        ├── context/AuthContext.jsx
        ├── utils/
        │   ├── api.js
        │   └── webrtc.js     # STUN/TURN config, captureStream, metadata/thumbnail
        ├── components/
        │   ├── Navbar.jsx
        │   ├── VideoPlayer.jsx
        │   └── ChatPanel.jsx
        └── pages/
            ├── LandingPage.jsx
            ├── DashboardPage.jsx
            └── MovieRoomPage.jsx
```

## Installation & Running

### 1. Database Setup (MySQL)
Run the schema in MySQL:
```bash
mysql -u root -p < database/schema.sql
```
Configure `backend/.env` with your MySQL credentials (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`).
> Note: If MySQL is not running, the backend automatically falls back to an in-memory store for quick testing.

### 2. Backend Setup
```bash
cd backend
npm install
npm start
```
The server starts on `http://localhost:5000` (and serves the built frontend from `frontend/dist` in production).

### 3. Frontend Setup (Development)
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`.

### 4. Production Build & Internet Deployment (Two Different Computers)
1. Build the frontend:
   ```bash
   cd frontend && npm run build
   ```
2. Start the unified backend server (serves API, Socket.IO, and built React app on port `5000`):
   ```bash
   cd backend && npm start
   ```
3. **Connecting across different networks over the internet:**
   - Expose port `5000` over HTTPS (e.g., via Nginx/Caddy, Render, Railway, or `ngrok http 5000` for instant testing). WebRTC `captureStream()` and `MediaStream` require HTTPS on non-localhost origins.
   - STUN servers (`stun.l.google.com:19302`, `stun.cloudflare.com:3478`) are preconfigured. For strict corporate/mobile symmetric NATs, set `VITE_TURN_URL`, `VITE_TURN_USERNAME`, and `VITE_TURN_PASSWORD` in `frontend/.env` before building.
