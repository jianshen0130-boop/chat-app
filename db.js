const fs = require('fs');
const path = require('path');

const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const dbFile = path.join(dataDir, 'store.json');

// In-memory data store
let store = {
  users: [],
  messages: [],
  groups: [],
  groupMembers: [], // { groupId, userId, joinedAt }
  groupMessages: [],
  nextUserId: 1,
  nextMessageId: 1,
  nextGroupId: 1,
  nextGroupMessageId: 1,
};

// Load existing data
function load() {
  try {
    if (fs.existsSync(dbFile)) {
      const raw = fs.readFileSync(dbFile, 'utf-8');
      store = JSON.parse(raw);
    }
  } catch (e) {
    console.error('[DB] 加载数据失败，使用空数据库:', e.message);
  }
}

// Save to disk (synchronous to prevent data loss)
function save() {
  try {
    fs.writeFileSync(dbFile, JSON.stringify(store, null, 2), 'utf-8');
  } catch (e) {
    console.error('[DB] 保存数据失败:', e.message);
  }
}

load();

function now() {
  return new Date().toISOString();
}

// --- User operations ---
function createUser(username, hashedPassword, nickname) {
  const id = store.nextUserId++;
  const user = {
    id,
    username,
    password: hashedPassword,
    nickname: nickname || username,
    avatar: '',
    created_at: now(),
  };
  store.users.push(user);
  save();
  return id;
}

function getUserByUsername(username) {
  return store.users.find(u => u.username === username) || null;
}

function getUserById(id) {
  const u = store.users.find(u => u.id === id);
  if (!u) return null;
  return { id: u.id, username: u.username, nickname: u.nickname, avatar: u.avatar, created_at: u.created_at };
}

function getAllUsers() {
  return store.users
    .map(u => ({ id: u.id, username: u.username, nickname: u.nickname, avatar: u.avatar }))
    .sort((a, b) => (a.nickname || '').localeCompare(b.nickname || ''));
}

function updateUserAvatar(userId, avatarPath) {
  const u = store.users.find(u => u.id === userId);
  if (u) { u.avatar = avatarPath; save(); }
}

// --- Private messages ---
function savePrivateMessage(senderId, receiverId, content, msgType, fileUrl, fileName, fileSize) {
  const id = store.nextMessageId++;
  const msg = {
    id,
    sender_id: senderId,
    receiver_id: receiverId,
    content: content || '',
    msg_type: msgType || 'text',
    file_url: fileUrl || '',
    file_name: fileName || '',
    file_size: fileSize || 0,
    created_at: now(),
  };
  store.messages.push(msg);
  save();
  return id;
}

function getPrivateMessages(userId1, userId2, limit = 500) {
  return store.messages
    .filter(m =>
      (m.sender_id === userId1 && m.receiver_id === userId2) ||
      (m.sender_id === userId2 && m.receiver_id === userId1)
    )
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
    .slice(-limit)
    .map(m => {
      const sender = store.users.find(u => u.id === m.sender_id);
      return {
        ...m,
        sender_nickname: sender ? sender.nickname : '未知',
        sender_avatar: sender ? sender.avatar : '',
      };
    });
}

// --- Group operations ---
function createGroup(name, creatorId) {
  const id = store.nextGroupId++;
  store.groups.push({
    id,
    name,
    creator_id: creatorId,
    avatar: '',
    created_at: now(),
  });
  // Creator is automatically a member
  store.groupMembers.push({ groupId: id, userId: creatorId, joinedAt: now() });
  save();
  return id;
}

function addGroupMember(groupId, userId) {
  const exists = store.groupMembers.find(gm => gm.groupId === groupId && gm.userId === userId);
  if (!exists) {
    store.groupMembers.push({ groupId, userId, joinedAt: now() });
    save();
  }
}

function getGroupsByUserId(userId) {
  const groupIds = store.groupMembers
    .filter(gm => gm.userId === userId)
    .map(gm => gm.groupId);
  return store.groups
    .filter(g => groupIds.includes(g.id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(g => {
      const gm = store.groupMembers.find(gm => gm.groupId === g.id && gm.userId === userId);
      return { ...g, joined_at: gm ? gm.joinedAt : '' };
    });
}

function getGroupMembers(groupId) {
  const userIds = store.groupMembers
    .filter(gm => gm.groupId === groupId)
    .map(gm => gm.userId);
  return store.users
    .filter(u => userIds.includes(u.id))
    .map(u => ({ id: u.id, username: u.username, nickname: u.nickname, avatar: u.avatar }));
}

function saveGroupMessage(groupId, senderId, content, msgType, fileUrl, fileName, fileSize) {
  const id = store.nextGroupMessageId++;
  const msg = {
    id,
    group_id: groupId,
    sender_id: senderId,
    content: content || '',
    msg_type: msgType || 'text',
    file_url: fileUrl || '',
    file_name: fileName || '',
    file_size: fileSize || 0,
    created_at: now(),
  };
  store.groupMessages.push(msg);
  save();
  return id;
}

function getGroupMessages(groupId, limit = 500) {
  return store.groupMessages
    .filter(m => m.group_id === groupId)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
    .slice(-limit)
    .map(m => {
      const sender = store.users.find(u => u.id === m.sender_id);
      return {
        ...m,
        sender_nickname: sender ? sender.nickname : '未知',
        sender_avatar: sender ? sender.avatar : '',
      };
    });
}

module.exports = {
  createUser,
  getUserByUsername,
  getUserById,
  getAllUsers,
  updateUserAvatar,
  savePrivateMessage,
  getPrivateMessages,
  createGroup,
  addGroupMember,
  getGroupsByUserId,
  getGroupMembers,
  saveGroupMessage,
  getGroupMessages,
};
