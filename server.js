const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');

const db = require('./db');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 100 * 1024 * 1024, // 100MB for video uploads
  transports: ['websocket', 'polling'], // Cloud-friendly fallback
  allowEIO3: true,
  cors: { origin: '*', methods: ['GET', 'POST'] },
});

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

// Ensure upload directory exists
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// --- Session management (simple token-based) ---
const sessions = new Map(); // token -> { userId, username }

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function createSession(userId, username) {
  const token = generateToken();
  sessions.set(token, { userId, username });
  return token;
}

function getSession(token) {
  return sessions.get(token);
}

function destroySession(token) {
  sessions.delete(token);
}

// --- Middleware ---
app.use(express.json({ limit: '120mb' }));
app.use(express.urlencoded({ extended: true, limit: '120mb' }));
app.use(cookieParser());
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, 'public')));

// Auth middleware
function authMiddleware(req, res, next) {
  const token = req.cookies.token || req.headers['x-auth-token'];
  const session = getSession(token);
  if (!session) {
    return res.status(401).json({ error: '未登录或登录已过期' });
  }
  req.userId = session.userId;
  req.username = session.username;
  next();
}

// --- File upload config ---
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const typeDir = file.mimetype.startsWith('image/') ? 'images' : file.mimetype.startsWith('video/') ? 'videos' : 'files';
    const dir = path.join(UPLOAD_DIR, typeDir);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const name = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, name);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 }, // 100MB max
  fileFilter: (req, file, cb) => {
    const allowed = [
      'image/jpeg', 'image/png', 'image/gif', 'image/webp',
      'video/mp4', 'video/webm', 'video/quicktime',
    ];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('不支持的文件类型，仅支持图片和视频'));
    }
  },
});

// --- Routes ---

// Register
app.post('/api/register', (req, res) => {
  const { username, password, nickname } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码不能为空' });
  }
  if (username.length < 2 || username.length > 20) {
    return res.status(400).json({ error: '用户名长度需在2-20个字符之间' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: '密码长度不能少于6位' });
  }

  const existing = db.getUserByUsername(username);
  if (existing) {
    return res.status(409).json({ error: '用户名已存在' });
  }

  const hashed = bcrypt.hashSync(password, 10);
  const userId = db.createUser(username, hashed, nickname || username);
  const token = createSession(userId, username);

  res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
  res.json({ ok: true, userId, username, nickname: nickname || username, token });
});

// Login
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码不能为空' });
  }

  const user = db.getUserByUsername(username);
  if (!user) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }

  if (!bcrypt.compareSync(password, user.password)) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }

  const token = createSession(user.id, user.username);
  res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
  res.json({ ok: true, userId: user.id, username: user.username, nickname: user.nickname, token });
});

// Logout
app.post('/api/logout', (req, res) => {
  const token = req.cookies.token;
  if (token) destroySession(token);
  res.clearCookie('token');
  res.json({ ok: true });
});

// Check auth status
app.get('/api/me', authMiddleware, (req, res) => {
  const user = db.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: '用户不存在' });
  res.json({ ok: true, user });
});

// Get all users
app.get('/api/users', authMiddleware, (req, res) => {
  const users = db.getAllUsers().filter(u => u.id !== req.userId);
  res.json({ ok: true, users });
});

// Get private messages
app.get('/api/messages/:userId', authMiddleware, (req, res) => {
  const otherUserId = parseInt(req.params.userId);
  const messages = db.getPrivateMessages(req.userId, otherUserId, 500);
  res.json({ ok: true, messages });
});

// Upload file
app.post('/api/upload', authMiddleware, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '没有上传文件' });
  const fileUrl = `/uploads/${req.file.path.split(path.sep).slice(-2).join('/')}`;
  res.json({
    ok: true,
    fileUrl,
    fileName: req.file.originalname,
    fileSize: req.file.size,
    msgType: req.file.mimetype.startsWith('image/') ? 'image' : 'video',
  });
});

// --- Group routes ---
app.post('/api/groups', authMiddleware, (req, res) => {
  const { name, memberIds } = req.body;
  if (!name) return res.status(400).json({ error: '群聊名称不能为空' });
  const groupId = db.createGroup(name, req.userId);
  if (memberIds && Array.isArray(memberIds)) {
    memberIds.forEach(uid => db.addGroupMember(groupId, uid));
  }
  res.json({ ok: true, groupId });
});

app.get('/api/groups', authMiddleware, (req, res) => {
  const groups = db.getGroupsByUserId(req.userId);
  res.json({ ok: true, groups });
});

app.get('/api/groups/:groupId/members', authMiddleware, (req, res) => {
  const groupId = parseInt(req.params.groupId);
  const members = db.getGroupMembers(groupId);
  res.json({ ok: true, members });
});

app.get('/api/groups/:groupId/messages', authMiddleware, (req, res) => {
  const groupId = parseInt(req.params.groupId);
  const messages = db.getGroupMessages(groupId, 500);
  res.json({ ok: true, messages });
});

app.post('/api/groups/:groupId/members', authMiddleware, (req, res) => {
  const groupId = parseInt(req.params.groupId);
  const { userIds } = req.body;
  if (userIds && Array.isArray(userIds)) {
    userIds.forEach(uid => db.addGroupMember(groupId, uid));
  }
  res.json({ ok: true });
});

// --- Online users tracking ---
const onlineUsers = new Map(); // userId -> { socketId, username, nickname }

// --- Periodic online status broadcast ---
function broadcastOnlineStatus() {
  io.emit('online:count', {
    count: onlineUsers.size,
    users: Array.from(onlineUsers.entries()).map(([id, u]) => ({ userId: id, nickname: u.nickname })),
  });
}

// Broadcast every 5 seconds so all clients stay in sync
setInterval(broadcastOnlineStatus, 5000);
io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  const session = getSession(token);
  if (!session) {
    return next(new Error('未认证'));
  }
  socket.userId = session.userId;
  socket.username = session.username;
  next();
});

io.on('connection', (socket) => {
  const userId = socket.userId;
  const user = db.getUserById(userId);
  const nickname = user ? user.nickname : socket.username;

  console.log(`[连接] ${nickname} (ID: ${userId}) 已上线`);

  // Track online user
  onlineUsers.set(userId, { socketId: socket.id, username: socket.username, nickname });
  
  // Broadcast online status to all clients
  broadcastOnlineStatus();

  // Join personal room for private messages
  socket.join(`user:${userId}`);

  // --- Private message ---
  socket.on('private:message', (data) => {
    const { receiverId, content, msgType, fileUrl, fileName, fileSize } = data;
    
    const msgId = db.savePrivateMessage(userId, receiverId, content, msgType, fileUrl, fileName, fileSize);
    const message = {
      id: msgId,
      sender_id: userId,
      receiver_id: receiverId,
      content,
      msg_type: msgType,
      file_url: fileUrl,
      file_name: fileName,
      file_size: fileSize,
      sender_nickname: nickname,
      sender_avatar: user ? user.avatar : '',
      created_at: new Date().toISOString(),
    };

    // Send to receiver
    io.to(`user:${receiverId}`).emit('private:message', message);
    // Send back to sender
    socket.emit('private:message', message);
  });

  // --- Typing indicator ---
  socket.on('typing', (data) => {
    const { receiverId, isGroup } = data;
    if (isGroup) {
      socket.to(`group:${data.receiverId}`).emit('typing', { userId, nickname, groupId: receiverId });
    } else {
      io.to(`user:${receiverId}`).emit('typing', { userId, nickname });
    }
  });

  // --- Group message ---
  socket.on('group:message', (data) => {
    const { groupId, content, msgType, fileUrl, fileName, fileSize } = data;
    
    const msgId = db.saveGroupMessage(groupId, userId, content, msgType, fileUrl, fileName, fileSize);
    const message = {
      id: msgId,
      group_id: groupId,
      sender_id: userId,
      content,
      msg_type: msgType,
      file_url: fileUrl,
      file_name: fileName,
      file_size: fileSize,
      sender_nickname: nickname,
      sender_avatar: user ? user.avatar : '',
      created_at: new Date().toISOString(),
    };

    io.to(`group:${groupId}`).emit('group:message', message);
  });

  // --- Join group room ---
  socket.on('group:join', (groupId) => {
    socket.join(`group:${groupId}`);
  });

  // --- Leave group room ---
  socket.on('group:leave', (groupId) => {
    socket.leave(`group:${groupId}`);
  });

  // --- Disconnect ---
  socket.on('disconnect', () => {
    console.log(`[断开] ${nickname} (ID: ${userId}) 已离线`);
    onlineUsers.delete(userId);
    broadcastOnlineStatus();
  });
});

// Serve index.html for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  console.error('[错误]', err.message);
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: '文件大小不能超过100MB' });
    }
  }
  res.status(400).json({ error: err.message || '服务器错误' });
});

server.listen(PORT, '0.0.0.0', () => {
  const os = require('os');
  const ifaces = os.networkInterfaces();
  const addresses = [];
  Object.keys(ifaces).forEach(name => {
    ifaces[name].forEach(iface => {
      if (iface.family === 'IPv4' && !iface.internal) addresses.push(iface.address);
    });
  });
  console.log(`\n========================================`);
  console.log(`  社交聊天应用已启动!`);
  console.log(`  本机访问: http://localhost:${PORT}`);
  addresses.forEach(addr => console.log(`  局域网访问: http://${addr}:${PORT}`));
  console.log(`  适合约50人同时在线使用`);
  console.log(`========================================\n`);
});
