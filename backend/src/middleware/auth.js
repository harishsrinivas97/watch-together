const jwt = require('jsonwebtoken');

const DEFAULT_DEV_SECRET = 'watch_together_super_secret_key_change_in_prod';
const JWT_SECRET = process.env.JWT_SECRET || DEFAULT_DEV_SECRET;

if (process.env.NODE_ENV === 'production' && JWT_SECRET === DEFAULT_DEV_SECRET) {
  console.warn('⚠️  JWT_SECRET is using the default fallback in production. Set JWT_SECRET in your environment!');
}

function generateToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      avatar_url: user.avatar_url || null,
      is_guest: Boolean(user.is_guest)
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const token = authHeader.split(' ')[1];
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = {
  generateToken,
  verifyToken,
  authMiddleware
};
