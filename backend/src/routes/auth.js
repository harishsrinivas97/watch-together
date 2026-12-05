const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');
const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');
const { getPool, isMemoryMode, memoryStore } = require('../config/db');
const { generateToken, authMiddleware } = require('../middleware/auth');

const router = express.Router();

// In-memory store for 15-minute password reset codes (email -> { code, expiresAt, attempts })
const resetCodes = new Map();

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif'
};

// Configure avatar uploads (small profile images only; movies NEVER upload to server disk)
const uploadsDir = path.join(__dirname, '../../uploads/avatars');
fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    const ext = MIME_TO_EXT[file.mimetype] || '.png';
    cb(null, `${uuidv4()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype && MIME_TO_EXT[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG, PNG, WebP, or GIF image files are allowed for profile pictures'));
    }
  }
});

function sanitizeUserResponse(u) {
  return {
    id: u.id,
    username: u.username,
    email: u.email || null,
    avatar_url: u.avatar_url || null,
    is_guest: Boolean(u.is_guest)
  };
}

function pruneExpiredResetCodes() {
  const now = Date.now();
  for (const [email, entry] of resetCodes.entries()) {
    if (now > entry.expiresAt) {
      resetCodes.delete(email);
    }
  }
}

// Register a new user
router.post('/register', async (req, res) => {
  try {
    const { username, email, password, avatar_url } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || '').trim().slice(0, 50);

    if (!cleanUsername || !cleanEmail || !password) {
      return res.status(400).json({ error: 'Username, email, and password are required' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const id = uuidv4();
    const finalAvatar =
      avatar_url || `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(cleanUsername)}`;

    if (isMemoryMode()) {
      if (memoryStore.usersByEmail.has(cleanEmail)) {
        return res.status(409).json({ error: 'Email already registered' });
      }
      const user = {
        id,
        username: cleanUsername,
        email: cleanEmail,
        password_hash: passwordHash,
        avatar_url: finalAvatar,
        is_guest: false,
        created_at: new Date()
      };
      memoryStore.users.set(id, user);
      memoryStore.usersByEmail.set(cleanEmail, user);
      const token = generateToken(user);
      return res.status(201).json({ token, user: sanitizeUserResponse(user) });
    }

    const pool = getPool();
    const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [cleanEmail]);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    await pool.query(
      'INSERT INTO users (id, username, email, password_hash, avatar_url, is_guest) VALUES (?, ?, ?, ?, ?, ?)',
      [id, cleanUsername, cleanEmail, passwordHash, finalAvatar, false]
    );

    const user = { id, username: cleanUsername, email: cleanEmail, avatar_url: finalAvatar, is_guest: false };
    const token = generateToken(user);
    return res.status(201).json({ token, user });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Failed to register user' });
  }
});

// Login with email and password
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    let user = null;

    if (isMemoryMode()) {
      user = memoryStore.usersByEmail.get(cleanEmail);
    } else {
      const pool = getPool();
      const [rows] = await pool.query('SELECT * FROM users WHERE email = ? AND is_guest = FALSE', [cleanEmail]);
      user = rows[0] || null;
    }

    if (!user || !user.password_hash) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = generateToken(user);
    return res.json({ token, user: sanitizeUserResponse(user) });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Failed to log in' });
  }
});

// Join as Guest for a quick watching session
router.post('/guest', async (req, res) => {
  try {
    const rawName = String(req.body?.username || '').trim();
    const username = (rawName || `Guest_${Math.floor(1000 + Math.random() * 9000)}`).slice(0, 50);
    const id = uuidv4();
    const avatar_url = `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(username + id.slice(0, 4))}`;

    if (isMemoryMode()) {
      const user = { id, username, email: null, password_hash: null, avatar_url, is_guest: true, created_at: new Date() };
      memoryStore.users.set(id, user);
    } else {
      const pool = getPool();
      await pool.query(
        'INSERT INTO users (id, username, avatar_url, is_guest) VALUES (?, ?, ?, ?)',
        [id, username, avatar_url, true]
      );
    }

    const user = { id, username, avatar_url, is_guest: true };
    const token = generateToken(user);
    return res.status(201).json({ token, user });
  } catch (err) {
    console.error('Guest login error:', err);
    return res.status(500).json({ error: 'Failed to create guest session' });
  }
});

// Upload profile picture and refresh JWT so Socket.IO reflects the new avatar
router.post('/avatar', authMiddleware, upload.single('avatar'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }
    const avatarUrl = `/uploads/avatars/${req.file.filename}`;
    let updatedUser = null;

    if (isMemoryMode()) {
      const u = memoryStore.users.get(req.user.id);
      if (u) {
        if (u.avatar_url?.startsWith('/uploads/avatars/')) {
          const oldPath = path.join(uploadsDir, path.basename(u.avatar_url));
          fs.unlink(oldPath, () => {});
        }
        u.avatar_url = avatarUrl;
        updatedUser = sanitizeUserResponse(u);
      } else {
        updatedUser = { ...req.user, avatar_url: avatarUrl };
      }
    } else {
      const pool = getPool();
      const [existing] = await pool.query('SELECT id, username, email, avatar_url, is_guest FROM users WHERE id = ?', [
        req.user.id
      ]);
      if (existing[0]?.avatar_url?.startsWith('/uploads/avatars/')) {
        const oldPath = path.join(uploadsDir, path.basename(existing[0].avatar_url));
        fs.unlink(oldPath, () => {});
      }
      await pool.query('UPDATE users SET avatar_url = ? WHERE id = ?', [avatarUrl, req.user.id]);
      updatedUser = existing[0] ? { ...sanitizeUserResponse(existing[0]), avatar_url: avatarUrl } : { ...req.user, avatar_url: avatarUrl };
    }

    const token = generateToken(updatedUser);
    return res.json({ avatar_url: avatarUrl, token, user: updatedUser });
  } catch (err) {
    console.error('Avatar upload error:', err);
    return res.status(500).json({ error: 'Failed to upload avatar' });
  }
});

// Update profile display name
router.patch('/profile', authMiddleware, async (req, res) => {
  try {
    const cleanUsername = String(req.body?.username || '').trim().slice(0, 50);
    if (!cleanUsername) {
      return res.status(400).json({ error: 'Username cannot be empty' });
    }

    let updatedUser = null;
    if (isMemoryMode()) {
      const u = memoryStore.users.get(req.user.id);
      if (!u) return res.status(404).json({ error: 'User not found' });
      u.username = cleanUsername;
      updatedUser = sanitizeUserResponse(u);
    } else {
      const pool = getPool();
      await pool.query('UPDATE users SET username = ? WHERE id = ?', [cleanUsername, req.user.id]);
      const [rows] = await pool.query('SELECT id, username, email, avatar_url, is_guest FROM users WHERE id = ?', [
        req.user.id
      ]);
      if (!rows[0]) return res.status(404).json({ error: 'User not found' });
      updatedUser = sanitizeUserResponse(rows[0]);
    }

    const token = generateToken(updatedUser);
    return res.json({ token, user: updatedUser });
  } catch (err) {
    console.error('Profile update error:', err);
    return res.status(500).json({ error: 'Failed to update profile' });
  }
});

// Get current user profile
router.get('/me', authMiddleware, async (req, res) => {
  try {
    if (isMemoryMode()) {
      const u = memoryStore.users.get(req.user.id);
      if (!u) return res.status(404).json({ error: 'Session expired' });
      return res.json({ user: sanitizeUserResponse(u) });
    }
    const pool = getPool();
    const [rows] = await pool.query('SELECT id, username, email, avatar_url, is_guest FROM users WHERE id = ?', [req.user.id]);
    if (!rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json({ user: sanitizeUserResponse(rows[0]) });
  } catch (err) {
    console.error('Get me error:', err);
    return res.status(500).json({ error: 'Failed to fetch user' });
  }
});

// Request password reset code
router.post('/forgot-password', async (req, res) => {
  try {
    pruneExpiredResetCodes();
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    if (!cleanEmail) {
      return res.status(400).json({ error: 'Email is required' });
    }

    let user = null;
    if (isMemoryMode()) {
      user = memoryStore.usersByEmail.get(cleanEmail) || null;
    } else {
      const pool = getPool();
      const [rows] = await pool.query('SELECT id, email FROM users WHERE email = ? AND is_guest = FALSE', [cleanEmail]);
      user = rows[0] || null;
    }

    if (!user) {
      return res.status(404).json({ error: 'No registered account found with that email' });
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    resetCodes.set(cleanEmail, { code, expiresAt: Date.now() + 15 * 60 * 1000, attempts: 0 });

    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;

    if (smtpUser && smtpPass && !smtpUser.includes('your_gmail')) {
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: Number(process.env.SMTP_PORT || 587),
        secure: Number(process.env.SMTP_PORT || 587) === 465,
        auth: { user: smtpUser, pass: smtpPass }
      });

      await transporter.sendMail({
        from: `"Watch Together" <${smtpUser}>`,
        to: cleanEmail,
        subject: 'Watch Together — Your Password Reset OTP',
        html: `
          <div style="font-family:sans-serif;background:#09090f;color:#fff;padding:24px;border-radius:12px">
            <h2 style="color:#a855f7;margin:0 0 12px">Watch Together</h2>
            <p>Use this 6-digit OTP to reset your password (valid for 15 minutes):</p>
            <div style="font-size:28px;font-weight:bold;letter-spacing:6px;background:#141422;padding:12px 20px;border-radius:8px;display:inline-block;margin:12px 0;color:#c084fc">${code}</div>
            <p style="color:#a1a1aa;font-size:12px">If you didn't request this, you can safely ignore this email.</p>
          </div>
        `
      });

      return res.json({
        ok: true,
        emailSent: true,
        message: 'OTP sent to your email! Check your inbox (or spam folder).'
      });
    }

    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEV_OTP !== 'true') {
      resetCodes.delete(cleanEmail);
      return res.status(503).json({
        error: 'Email service (SMTP) is not configured on this server. Contact the administrator.'
      });
    }

    return res.json({
      ok: true,
      emailSent: false,
      message: 'SMTP is not configured in backend/.env. Using local dev OTP:',
      resetCode: code
    });
  } catch (err) {
    console.error('Forgot password error:', err);
    return res.status(500).json({ error: 'Failed to generate reset code' });
  }
});

// Reset password using 6-digit code (with brute-force protection)
router.post('/reset-password', async (req, res) => {
  try {
    pruneExpiredResetCodes();
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!cleanEmail || !code || newPassword.length < 6) {
      return res.status(400).json({ error: 'Email, 6-digit code, and new password (min 6 chars) are required' });
    }

    const entry = resetCodes.get(cleanEmail);
    if (!entry || Date.now() > entry.expiresAt) {
      resetCodes.delete(cleanEmail);
      return res.status(400).json({ error: 'Invalid or expired reset code' });
    }

    if (entry.code !== code) {
      entry.attempts += 1;
      if (entry.attempts >= 5) {
        resetCodes.delete(cleanEmail);
        return res.status(429).json({ error: 'Too many invalid attempts. Please request a new code.' });
      }
      return res.status(400).json({ error: 'Invalid reset code' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    if (isMemoryMode()) {
      const u = memoryStore.usersByEmail.get(cleanEmail);
      if (!u) return res.status(404).json({ error: 'User not found' });
      u.password_hash = passwordHash;
    } else {
      const pool = getPool();
      await pool.query('UPDATE users SET password_hash = ? WHERE email = ? AND is_guest = FALSE', [
        passwordHash,
        cleanEmail
      ]);
    }

    resetCodes.delete(cleanEmail);
    return res.json({ ok: true, message: 'Password updated! You can now log in.' });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ error: 'Failed to reset password' });
  }
});

module.exports = router;
