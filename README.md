# Watch Together — Real-Time Peer-to-Peer Movie Streaming

**Watch Together** is a full-stack real-time movie streaming application that lets two friends watch a locally stored movie together over the internet with synchronized playback, WebRTC peer-to-peer streaming, zero server movie storage, and live chat.

## Key Features
- **Zero-Server-Storage Streaming:** Movies are NEVER saved onto the server hard drive. Browser-compatible MP4/WebM/MKV files stream directly peer-to-peer via WebRTC; incompatible containers/codecs (e.g., MKV with EAC3/AC3 audio or H.265/HEVC) stream on-demand via an HTTP byte-range **Zero-Disk Source Bridge** into FFmpeg (`0 MB` disk used on server).
- **Adaptive Partner Buffering Protection:** Automatic ICE candidate queuing, runtime STUN/TURN configuration (`/api/rooms/rtc-config`), automatic adaptive bitrate scaling on network congestion, debounced buffering detection, automatic pause-and-wait when a partner buffers, and one-click stream recovery.
- **Multi-Audio & Subtitles:** Instant header probing detects embedded multi-language audio tracks (Tamil, Telugu, Hindi, English, etc.) and embedded SRT/ASS/VTT subtitles, alongside external `.vtt`/`.srt` file loading.
- **Private Rooms (Max 2 Participants):** Unique room IDs + cryptographic invite tokens enforce strict 1-on-1 private access, with invite rotation, active room rejoining, and session watch history.
- **Real-Time Chat & Reactions:** Live side chat with typing indicators, timestamps, quick emojis, and floating video reactions.
- **Authentication & Profiles:** Register/Login with MySQL + JWT (plus automatic in-memory fallback for local testing), Guest join, profile editing, avatar upload, and OTP password reset.

## Installation & Running

### 1. Database Setup (Optional MySQL — falls back to in-memory store automatically)
```bash
mysql -u root -p < database/schema.sql
```
Configure `backend/.env` (see `backend/.env.example`).

### 2. Backend Setup
```bash
cd backend
npm install
npm start
```

### 3. Frontend Setup (Development)
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`.

### 4. Production Build & Deployment

#### Option A: Single Server (Render, Railway, VPS)
1. Build frontend: `cd frontend && npm install && npm run build`
2. Start server: `cd backend && npm start` (serves API, Socket.IO, and `frontend/dist` on `PORT`, default `5000`).

#### Option B: Vercel (Frontend) + Render/Railway/VPS (Backend)
> **Important:** Vercel hosts the React frontend (`frontend/dist`), while the Node.js backend (Socket.IO signaling + FFmpeg Zero-Disk Source Bridge) must run on a persistent Node host like Render, Railway, Koyeb, or a VPS because Vercel Serverless Functions do not support persistent WebSocket servers or streaming FFmpeg processes.
1. Deploy `backend/` to Render (using `render.yaml`), Railway, or a Node VPS and copy its `https://...` URL.
2. Deploy the repo to Vercel (`vercel.json` and `frontend/vercel.json` handle SPA `/room/:id` routing automatically).
3. In Vercel **Project Settings -> Environment Variables**, set:
   - `VITE_API_URL=https://your-backend-url.onrender.com`
4. In your backend environment variables, set `CLIENT_URL=https://your-app.vercel.app`.
5. For strict corporate/mobile CGNATs, set `TURN_URL`, `TURN_USERNAME`, `TURN_PASSWORD` (or `METERED_DOMAIN` + `METERED_API_KEY`) in backend environment variables (no frontend rebuild required).

