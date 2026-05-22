const { createServer } = require('http');
const { Server } = require('socket.io');
const { setupWSConnection } = require('y-websocket/bin/utils');
const http = require('http');

const PORT = process.env.WS_PORT || 1234;

// Track active users per document
const documentUsers = new Map(); // docId -> Map<userId, userData>

const httpServer = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200);
    res.end('OK');
    return;
  }
  res.writeHead(404);
  res.end();
});

const io = new Server(httpServer, {
  cors: {
    origin: process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['websocket', 'polling'],
});

// Yjs WebSocket upgrade for CRDT sync
const wss = new (require('ws').Server)({ noServer: true });

httpServer.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/yjs')) {
    wss.handleUpgrade(request, socket, head, (ws) => {
      setupWSConnection(ws, request, {
        docName: url.searchParams.get('room') || 'default',
        gc: true,
      });
    });
  }
});

// Socket.IO for presence, cursors, notifications
io.on('connection', (socket) => {
  let currentDocId = null;
  let currentUser = null;

  socket.on('join-document', ({ documentId, user }) => {
    currentDocId = documentId;
    currentUser = user;

    socket.join(documentId);

    if (!documentUsers.has(documentId)) {
      documentUsers.set(documentId, new Map());
    }
    documentUsers.get(documentId).set(user.id, user);

    // Send current users to the new joiner
    const users = Array.from(documentUsers.get(documentId).values());
    socket.emit('users-update', users);

    // Notify others
    socket.to(documentId).emit('user-joined', user);

    console.log(`[${new Date().toISOString()}] ${user.name} joined doc ${documentId} (${users.length} online)`);
  });

  socket.on('leave-document', ({ documentId }) => {
    handleLeave(socket, documentId);
  });

  socket.on('typing', ({ documentId, isTyping }) => {
    if (!currentUser) return;
    socket.to(documentId).emit('user-typing', {
      userId: currentUser.id,
      isTyping,
    });
  });

  socket.on('cursor-move', ({ documentId, cursor }) => {
    if (!currentUser) return;
    socket.to(documentId).emit('cursor-update', {
      userId: currentUser.id,
      cursor,
    });
  });

  socket.on('disconnect', () => {
    if (currentDocId) {
      handleLeave(socket, currentDocId);
    }
  });

  function handleLeave(socket, documentId) {
    if (!currentUser || !documentId) return;
    socket.leave(documentId);

    const docUsers = documentUsers.get(documentId);
    if (docUsers) {
      docUsers.delete(currentUser.id);
      if (docUsers.size === 0) {
        documentUsers.delete(documentId);
      } else {
        socket.to(documentId).emit('user-left', currentUser.id, currentUser.name);
      }
    }

    console.log(`[${new Date().toISOString()}] ${currentUser.name} left doc ${documentId}`);
    currentUser = null;
    currentDocId = null;
  }
});

httpServer.listen(PORT, () => {
  console.log(`🚀 SynqDoc collaboration server running on port ${PORT}`);
  console.log(`   Socket.IO:  http://localhost:${PORT}`);
  console.log(`   Yjs/CRDT:   ws://localhost:${PORT}/yjs`);
});
