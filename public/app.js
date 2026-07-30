// ===== State =====
let currentUser = null;
let socket = null;
let activeChat = null; // { type: 'private'|'group', id: number, name: string }
let contacts = [];
let groups = [];
let onlineUserIds = new Set();
let currentTab = 'private';
let typingTimer = null;
let isTyping = false;

// ===== DOM Helpers =====
const $ = (id) => document.getElementById(id);

function getAvatarText(name) {
  if (!name) return '?';
  return name.charAt(0).toUpperCase();
}

function setAvatar(el, name) {
  el.textContent = getAvatarText(name);
}

function formatTime(dateStr) {
  const date = new Date(dateStr);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (isToday) return time;
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text || '';
  return div.innerHTML;
}

// ===== Auth =====
function getToken() {
  return localStorage.getItem('chat_token') || '';
}

async function api(url, options = {}) {
  const token = getToken();
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Auth-Token': token,
      ...(options.headers || {}),
    },
    credentials: 'include',
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data;
}

async function checkAuth() {
  try {
    const data = await api('/api/me');
    if (data.ok) {
      currentUser = data.user;
      showChatScreen();
      return true;
    }
  } catch (e) {
    // Not logged in
  }
  return false;
}

function showChatScreen() {
  $('loginScreen').style.display = 'none';
  $('chatScreen').style.display = 'flex';
  
  // Set profile
  setAvatar($('myAvatar'), currentUser.nickname);
  $('myNickname').textContent = currentUser.nickname;
  
  // Initialize socket
  initSocket();
  
  // Load contacts and groups
  loadContacts();
  loadGroups();
}

// ===== Socket =====
function initSocket() {
  socket = io({ auth: { token: getToken() } });

  socket.on('connect', () => {
    console.log('[Socket] 已连接');
  });

  socket.on('connect_error', (err) => {
    console.error('[Socket] 连接失败:', err.message);
  });

  // Online users update
  socket.on('online:count', (data) => {
    $('onlineCount').textContent = `${data.count} 人在线`;
    onlineUserIds = new Set(data.users.map(u => u.userId));
    updateContactList();
  });

  socket.on('user:online', (data) => {
    onlineUserIds.add(data.userId);
    updateContactList();
  });

  socket.on('user:offline', (data) => {
    onlineUserIds.delete(data.userId);
    updateContactList();
  });

  // Private messages
  socket.on('private:message', (msg) => {
    if (activeChat && activeChat.type === 'private' && (activeChat.id === msg.sender_id || activeChat.id === msg.receiver_id)) {
      renderMessage(msg, msg.sender_id === currentUser.id);
      scrollToBottom();
    } else {
      // Show notification on contact
      flashContact(msg.sender_id, 'private');
    }
  });

  // Group messages
  socket.on('group:message', (msg) => {
    if (activeChat && activeChat.type === 'group' && activeChat.id === msg.group_id) {
      renderMessage(msg, msg.sender_id === currentUser.id, true);
      scrollToBottom();
    } else {
      flashContact(msg.group_id, 'group');
    }
  });

  // Typing indicator
  socket.on('typing', (data) => {
    if (activeChat) {
      if (activeChat.type === 'private' && activeChat.id === data.userId) {
        showTypingIndicator(data.nickname);
      } else if (activeChat.type === 'group' && activeChat.groupId === data.groupId && data.userId !== currentUser.id) {
        showTypingIndicator(data.nickname);
      }
    }
  });
}

// ===== Load Data =====
async function loadContacts() {
  try {
    const data = await api('/api/users');
    contacts = data.users || [];
    updateContactList();
  } catch (e) {
    console.error('加载联系人失败:', e.message);
  }
}

async function loadGroups() {
  try {
    const data = await api('/api/groups');
    groups = data.groups || [];
    if (currentTab === 'group') updateContactList();
  } catch (e) {
    console.error('加载群聊失败:', e.message);
  }
}

// ===== Contact List =====
function updateContactList() {
  const list = $('contactList');
  list.innerHTML = '';
  
  let items = [];
  
  if (currentTab === 'private') {
    items = contacts.map(c => ({
      id: c.id,
      name: c.nickname || c.username,
      type: 'private',
      online: onlineUserIds.has(c.id),
      sub: onlineUserIds.has(c.id) ? '在线' : '离线',
    }));
  } else {
    items = groups.map(g => ({
      id: g.id,
      name: g.name,
      type: 'group',
      online: false,
      sub: '群聊',
    }));
  }

  // Filter by search
  const searchTerm = $('searchInput').value.trim().toLowerCase();
  if (searchTerm) {
    items = items.filter(i => i.name.toLowerCase().includes(searchTerm));
  }

  if (items.length === 0) {
    list.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px;">${
      currentTab === 'private' ? '暂无联系人' : '暂无群聊，点击 + 创建'
    }</div>`;
    return;
  }

  items.forEach(item => {
    const div = document.createElement('div');
    div.className = 'contact-item';
    if (activeChat && activeChat.type === item.type && activeChat.id === item.id) {
      div.classList.add('active');
    }
    div.innerHTML = `
      <div class="avatar small ${item.online ? 'online' : ''}">${getAvatarText(item.name)}</div>
      <div class="contact-info">
        <div class="contact-name">${escapeHtml(item.name)}</div>
        <div class="contact-last-msg">${item.sub}</div>
      </div>
    `;
    div.onclick = () => openChat(item.type, item.id, item.name);
    list.appendChild(div);
  });
}

function flashContact(id, type) {
  // Could add a badge or notification here
  const list = $('contactList');
  const items = list.querySelectorAll('.contact-item');
  items.forEach(item => {
    if (item.dataset.id == id) {
      item.style.animation = 'flash 0.5s';
    }
  });
}

// ===== Open Chat =====
async function openChat(type, id, name) {
  activeChat = { type, id, name };
  
  // Update UI
  $('chatEmpty').style.display = 'none';
  $('chatActive').style.display = 'flex';
  $('chatPeerName').textContent = name;
  setAvatar($('chatPeerAvatar'), name);
  
  if (type === 'private') {
    const online = onlineUserIds.has(id);
    $('chatPeerStatus').textContent = online ? '在线' : '离线';
  } else {
    try {
      const data = await api(`/api/groups/${id}/members`);
      $('chatPeerStatus').textContent = `${data.members.length} 人`;
    } catch (e) {
      $('chatPeerStatus').textContent = '群聊';
    }
  }
  
  // Update active contact
  updateContactList();
  
  // Clear messages
  $('messagesContainer').innerHTML = '';
  
  // Load history
  try {
    let messages;
    if (type === 'private') {
      messages = await api(`/api/messages/${id}`);
    } else {
      messages = await api(`/api/groups/${id}/messages`);
      // Join group room
      socket.emit('group:join', id);
    }
    
    if (messages.ok && messages.messages) {
      messages.messages.forEach(msg => {
        const isMine = msg.sender_id === currentUser.id;
        renderMessage(msg, isMine, type === 'group');
      });
      scrollToBottom();
    }
  } catch (e) {
    console.error('加载消息失败:', e.message);
  }
}

// ===== Render Message =====
function renderMessage(msg, isMine, isGroup) {
  const container = $('messagesContainer');
  const group = document.createElement('div');
  group.className = `message-group ${isMine ? 'mine' : ''}`;
  
  let contentHtml = '';
  
  if (msg.msg_type === 'image') {
    contentHtml = `<img class="msg-image" src="${msg.file_url}" alt="图片" onclick="viewImage('${msg.file_url}')">`;
  } else if (msg.msg_type === 'video') {
    contentHtml = `<video class="msg-video" src="${msg.file_url}" controls></video>`;
  } else {
    contentHtml = `<div>${escapeHtml(msg.content)}</div>`;
  }
  
  const senderName = isGroup && !isMine ? `<div class="message-sender-name">${escapeHtml(msg.sender_nickname)}</div>` : '';
  
  group.innerHTML = `
    <div class="avatar small">${getAvatarText(msg.sender_nickname)}</div>
    <div>
      ${senderName}
      <div class="message-bubble">${contentHtml}</div>
      <div class="message-meta">${formatTime(msg.created_at)}</div>
    </div>
  `;
  
  container.appendChild(group);
}

function scrollToBottom() {
  const container = $('messagesContainer');
  container.scrollTop = container.scrollHeight;
}

// ===== Send Message =====
function sendMessage() {
  const input = $('messageInput');
  const content = input.value.trim();
  if (!content || !activeChat) return;
  
  if (activeChat.type === 'private') {
    socket.emit('private:message', {
      receiverId: activeChat.id,
      content,
      msgType: 'text',
    });
  } else {
    socket.emit('group:message', {
      groupId: activeChat.id,
      content,
      msgType: 'text',
    });
  }
  
  input.value = '';
  input.style.height = 'auto';
  stopTyping();
}

// ===== File Upload =====
function handleFileSelect(file) {
  if (!file || !activeChat) return;
  
  const isImage = file.type.startsWith('image/');
  const isVideo = file.type.startsWith('video/');
  
  if (!isImage && !isVideo) {
    alert('仅支持图片和视频文件');
    return;
  }
  
  if (file.size > 100 * 1024 * 1024) {
    alert('文件大小不能超过100MB');
    return;
  }
  
  // Show upload preview
  $('uploadPreview').style.display = 'block';
  $('uploadFileName').textContent = file.name;
  $('uploadProgress').textContent = '上传中...';
  
  const formData = new FormData();
  formData.append('file', file);
  
  const xhr = new XMLHttpRequest();
  
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded / e.total) * 100);
      $('uploadProgress').textContent = `上传中 ${pct}%`;
    }
  };
  
  xhr.onload = () => {
    if (xhr.status === 200) {
      const data = JSON.parse(xhr.responseText);
      if (data.ok) {
        $('uploadProgress').textContent = '已上传';
        
        // Send message with file
        if (activeChat.type === 'private') {
          socket.emit('private:message', {
            receiverId: activeChat.id,
            content: '',
            msgType: data.msgType,
            fileUrl: data.fileUrl,
            fileName: data.fileName,
            fileSize: data.fileSize,
          });
        } else {
          socket.emit('group:message', {
            groupId: activeChat.id,
            content: '',
            msgType: data.msgType,
            fileUrl: data.fileUrl,
            fileName: data.fileName,
            fileSize: data.fileSize,
          });
        }
        
        setTimeout(() => {
          $('uploadPreview').style.display = 'none';
        }, 500);
      } else {
        alert(data.error || '上传失败');
        $('uploadPreview').style.display = 'none';
      }
    } else {
      alert('上传失败');
      $('uploadPreview').style.display = 'none';
    }
  };
  
  xhr.onerror = () => {
    alert('上传失败，网络错误');
    $('uploadPreview').style.display = 'none';
  };
  
  const token = getToken();
  xhr.open('POST', '/api/upload');
  xhr.setRequestHeader('X-Auth-Token', token);
  xhr.send(formData);
}

// ===== Typing Indicator =====
function startTyping() {
  if (!activeChat || !socket) return;
  
  if (!isTyping) {
    isTyping = true;
    socket.emit('typing', {
      receiverId: activeChat.id,
      isGroup: activeChat.type === 'group',
    });
  }
  
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    isTyping = false;
  }, 2000);
}

function stopTyping() {
  isTyping = false;
  clearTimeout(typingTimer);
}

function showTypingIndicator(nickname) {
  const container = $('messagesContainer');
  let indicator = container.querySelector('.typing-indicator');
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.className = 'typing-indicator';
    container.appendChild(indicator);
  }
  indicator.innerHTML = `${nickname} 正在输入<span>.</span><span>.</span><span>.</span>`;
  clearTimeout(indicator.timer);
  indicator.timer = setTimeout(() => {
    indicator.remove();
  }, 3000);
  scrollToBottom();
}

// ===== Image Viewer =====
window.viewImage = function(url) {
  $('imageViewerImg').src = url;
  $('imageViewer').style.display = 'flex';
};

// ===== Create Group =====
async function openCreateGroupModal() {
  $('memberSelectList').innerHTML = '';
  
  // Ensure contacts are loaded
  if (contacts.length === 0) {
    await loadContacts();
  }
  
  contacts.forEach(c => {
    const div = document.createElement('div');
    div.className = 'member-select-item';
    div.innerHTML = `
      <div class="avatar small">${getAvatarText(c.nickname || c.username)}</div>
      <span class="name">${escapeHtml(c.nickname || c.username)}</span>
      <input type="checkbox" value="${c.id}">
    `;
    $('memberSelectList').appendChild(div);
  });
  
  $('groupNameInput').value = '';
  $('groupModal').style.display = 'flex';
}

async function confirmCreateGroup() {
  const name = $('groupNameInput').value.trim();
  if (!name) {
    alert('请输入群聊名称');
    return;
  }
  
  const memberIds = Array.from($('memberSelectList').querySelectorAll('input:checked'))
    .map(cb => parseInt(cb.value));
  
  try {
    const data = await api('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ name, memberIds }),
    });
    
    if (data.ok) {
      $('groupModal').style.display = 'none';
      await loadGroups();
      // Open the new group
      openChat('group', data.groupId, name);
    }
  } catch (e) {
    alert('创建群聊失败: ' + e.message);
  }
}

// ===== Event Listeners =====
document.addEventListener('DOMContentLoaded', () => {
  // Tab switching (login/register)
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      
      const tab = btn.dataset.tab;
      document.querySelectorAll('.auth-form').forEach(f => f.classList.remove('active'));
      $(tab + 'Form').classList.add('active');
    };
  });
  
  // Login form
  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    $('loginError').textContent = '';
    
    const username = $('loginUsername').value.trim();
    const password = $('loginPassword').value;
    
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      
      if (data.ok) {
        localStorage.setItem('chat_token', data.token);
        currentUser = { id: data.userId, username: data.username, nickname: data.nickname };
        showChatScreen();
      }
    } catch (err) {
      $('loginError').textContent = err.message;
    }
  };
  
  // Register form
  $('registerForm').onsubmit = async (e) => {
    e.preventDefault();
    $('regError').textContent = '';
    
    const username = $('regUsername').value.trim();
    const nickname = $('regNickname').value.trim();
    const password = $('regPassword').value;
    
    try {
      const data = await api('/api/register', {
        method: 'POST',
        body: JSON.stringify({ username, password, nickname }),
      });
      
      if (data.ok) {
        localStorage.setItem('chat_token', data.token);
        currentUser = { id: data.userId, username: data.username, nickname: data.nickname };
        showChatScreen();
      }
    } catch (err) {
      $('regError').textContent = err.message;
    }
  };
  
  // Logout
  $('logoutBtn').onclick = async () => {
    if (!confirm('确定要退出登录吗？')) return;
    await api('/api/logout', { method: 'POST' });
    localStorage.removeItem('chat_token');
    location.reload();
  };
  
  // Sidebar tabs
  document.querySelectorAll('.sidebar-tab').forEach(tab => {
    if (tab.id === 'createGroupBtn') return;
    tab.onclick = () => {
      document.querySelectorAll('.sidebar-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentTab = tab.dataset.type;
      updateContactList();
    };
  });
  
  // Create group
  $('createGroupBtn').onclick = openCreateGroupModal;
  $('confirmCreateGroup').onclick = confirmCreateGroup;
  
  // Search
  $('searchInput').oninput = () => updateContactList();
  
  // Message input
  const input = $('messageInput');
  
  input.oninput = () => {
    // Auto-resize
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
    
    if (input.value.trim()) {
      startTyping();
    } else {
      stopTyping();
    }
  };
  
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };
  
  // Send button
  $('sendBtn').onclick = sendMessage;
  
  // File upload
  $('imageBtn').onclick = () => {
    $('fileInput').accept = 'image/*';
    $('fileInput').click();
  };
  
  $('videoBtn').onclick = () => {
    $('fileInput').accept = 'video/*';
    $('fileInput').click();
  };
  
  $('fileInput').onchange = (e) => {
    if (e.target.files[0]) {
      handleFileSelect(e.target.files[0]);
      e.target.value = '';
    }
  };
  
  $('uploadCancel').onclick = () => {
    $('uploadPreview').style.display = 'none';
  };
  
  // Check auth on load
  checkAuth();
});
