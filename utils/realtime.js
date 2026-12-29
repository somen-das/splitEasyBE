const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const Group = require('../models/Group');

let ioInstance = null;

function initSocket(httpServer, allowedOrigins) {
  const io = new Server(httpServer, {
    cors: {
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/+$/, '');
        if (allowedOrigins.has(normalized)) return callback(null, true);
        return callback(new Error(`Socket CORS blocked origin: ${origin}`));
      },
      credentials: true,
      methods: ['GET', 'POST'],
    },
  });

  io.use(async (socket, next) => {
    try {
      const rawToken =
        socket.handshake.auth?.token ||
        (socket.handshake.headers?.authorization || '').replace(/^Bearer\s+/i, '');
      const token = typeof rawToken === 'string' ? rawToken.trim() : '';

      if (!token) {
        return next(new Error('Authentication required'));
      }
      if (!process.env.JWT_SECRET) {
        return next(new Error('Server authentication misconfigured'));
      }

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded.tokenPurpose) {
        return next(new Error('Invalid authentication token'));
      }

      const user = await User.findById(decoded.userId).select('_id name');
      if (!user) {
        return next(new Error('Account no longer exists'));
      }

      socket.userId = user._id.toString();
      socket.userName = user.name;
      return next();
    } catch {
      return next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);

    socket.on('group:join', async (groupId, ack) => {
      try {
        if (typeof groupId !== 'string' || !mongoose.Types.ObjectId.isValid(groupId)) {
          if (typeof ack === 'function') ack({ ok: false, message: 'Invalid group ID' });
          return;
        }
        const isMember = await Group.exists({
          _id: groupId,
          'members.userId': socket.userId,
        });
        if (!isMember) {
          if (typeof ack === 'function') ack({ ok: false, message: 'Forbidden' });
          return;
        }
        socket.join(`group:${groupId}`);
        if (typeof ack === 'function') ack({ ok: true });
      } catch {
        if (typeof ack === 'function') ack({ ok: false, message: 'Could not join room' });
      }
    });

    socket.on('group:leave', (groupId) => {
      if (typeof groupId === 'string' && mongoose.Types.ObjectId.isValid(groupId)) {
        socket.leave(`group:${groupId}`);
      }
    });
  });

  ioInstance = io;
  return io;
}

function getIO() {
  return ioInstance;
}

module.exports = { initSocket, getIO };
