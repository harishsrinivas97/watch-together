-- Watch Together MySQL Database Schema
CREATE DATABASE IF NOT EXISTS watch_together CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE watch_together;

-- Users table (registered accounts & guest profiles)
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) PRIMARY KEY,
  username VARCHAR(50) NOT NULL,
  email VARCHAR(120) UNIQUE NULL,
  password_hash VARCHAR(255) NULL,
  avatar_url VARCHAR(500) NULL,
  is_guest BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_email (email),
  INDEX idx_username (username)
);

-- Movie Rooms table (strictly max 2 participants: host + 1 friend)
CREATE TABLE IF NOT EXISTS rooms (
  id VARCHAR(12) PRIMARY KEY,
  invite_token VARCHAR(64) NOT NULL UNIQUE,
  host_id VARCHAR(36) NOT NULL,
  guest_id VARCHAR(36) NULL,
  room_name VARCHAR(120) NOT NULL DEFAULT 'Movie Night',
  movie_title VARCHAR(255) NULL,
  movie_duration FLOAT NULL,
  movie_size BIGINT NULL,
  movie_type VARCHAR(100) NULL,
  status ENUM('waiting', 'active', 'closed') NOT NULL DEFAULT 'waiting',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  closed_at TIMESTAMP NULL,
  FOREIGN KEY (host_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (guest_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_status (status),
  INDEX idx_host (host_id)
);

-- Watch Sessions History (for Dashboard "Recently Watched Sessions")
CREATE TABLE IF NOT EXISTS watch_sessions (
  id VARCHAR(36) PRIMARY KEY,
  room_id VARCHAR(12) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  partner_name VARCHAR(50) NULL,
  movie_title VARCHAR(255) NOT NULL DEFAULT 'Untitled Movie',
  duration_watched FLOAT DEFAULT 0,
  watched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_user_watched (user_id, watched_at DESC)
);

-- Chat Messages table (optional persistence for active rooms)
CREATE TABLE IF NOT EXISTS chat_messages (
  id VARCHAR(36) PRIMARY KEY,
  room_id VARCHAR(12) NOT NULL,
  sender_id VARCHAR(36) NOT NULL,
  sender_name VARCHAR(50) NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
  INDEX idx_room_time (room_id, created_at)
);
