FROM node:22-bookworm-slim

# Install system FFmpeg for reliable 1080p MKV/HEVC transcoding
RUN apt-get update && apt-get install -y ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Build React frontend
COPY frontend/package*.json ./frontend/
RUN cd frontend && npm install
COPY frontend ./frontend
RUN cd frontend && npm run build

# Install backend dependencies
COPY backend/package*.json ./backend/
RUN cd backend && npm install --omit=dev
COPY backend ./backend
COPY database ./database

# Ensure upload/transcode directories are writable by non-root HF Spaces user (uid 1000)
RUN mkdir -p /app/backend/uploads/avatars /app/backend/uploads/transcode && chmod -R 777 /app/backend/uploads

ENV PORT=7860
EXPOSE 7860

WORKDIR /app/backend
CMD ["node", "src/server.js"]
