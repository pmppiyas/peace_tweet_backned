import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { JwtPayload } from 'jsonwebtoken';
import { envVar } from '../app/config/env';
import { verifyToken } from '../app/helper/verifyToken';
import { prisma } from '../app/config/prisma';
import { chatServices } from '../app/modules/chat/chat.services';
import { isOriginAllowed } from '../app/helper/corsHelper';

let io: SocketIOServer | null = null;

// Track online users connection count: userId -> active sockets
const onlineUsers = new Map<string, number>();

export const initSocket = (httpServer: HttpServer): SocketIOServer => {
  io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      credentials: true,
    },
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  // Authentication Middleware for Socket.io
  io.use(async (socket: Socket, next) => {
    try {
      const authHeader = socket.handshake.auth?.token || socket.handshake.headers?.authorization;

      const cookieHeader = socket.handshake.headers?.cookie;
      let cookieToken: string | undefined;
      if (cookieHeader) {
        const match = cookieHeader.match(/accessToken=([^;]+)/);
        if (match) cookieToken = match[1];
      }

      const rawToken = authHeader?.startsWith('Bearer ')
        ? authHeader.split(' ')[1]
        : authHeader || cookieToken;

      if (!rawToken) {
        return next(new Error('Authentication error: No token provided'));
      }

      const decoded = verifyToken(rawToken, envVar.JWT_SOLT) as JwtPayload;
      const userId = (decoded.id || decoded.sub) as string;

      if (!userId) {
        return next(new Error('Authentication error: Invalid token payload'));
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          username: true,
          avatarUrl: true,
        },
      });

      if (!user) {
        return next(new Error('Authentication error: User not found'));
      }

      socket.data.user = user;
      next();
    } catch (err: any) {
      next(new Error(`Authentication error: ${err.message}`));
    }
  });

  io.on('connection', (socket: Socket) => {
    const user = socket.data.user;
    const userId = user.id;

    // Join personal private room for direct messaging & notifications
    socket.join(`user:${userId}`);

    // Update online status
    const currentCount = onlineUsers.get(userId) || 0;
    onlineUsers.set(userId, currentCount + 1);

    if (currentCount === 0) {
      // First connection -> Broadcast online status to others
      socket.broadcast.emit('user:status', {
        userId,
        status: 'online',
      });
    }

    // Send current list of online user IDs to the newly connected client
    const onlineUserIds = Array.from(onlineUsers.keys());
    socket.emit('users:online_list', onlineUserIds);

    // Allow clients to explicitly request the fresh online list at any time
    socket.on('users:get_online', () => {
      socket.emit('users:online_list', Array.from(onlineUsers.keys()));
    });

    // 1. Send Message Event
    socket.on(
      'message:send',
      async (
        payload: {
          receiverId: string;
          text: string;
          conversationId?: string;
        },
        callback?: (res: any) => void,
      ) => {
        try {
          if (!payload.receiverId || !payload.text?.trim()) {
            if (callback) callback({ success: false, error: 'Invalid message payload' });
            return;
          }

          const savedMessage = await chatServices.saveMessage(userId, payload);
          const isReceiverOnline = (onlineUsers.get(payload.receiverId) || 0) > 0;

          // Emit to receiver's private room
          io?.to(`user:${payload.receiverId}`).emit('message:received', savedMessage);

          // Emit to sender's own socket
          socket.emit('message:sent', savedMessage);

          // If receiver is currently connected, notify sender immediately that it was delivered
          if (isReceiverOnline) {
            socket.emit('message:delivered', {
              conversationId: savedMessage.conversationId,
              messageId: savedMessage.id,
              receiverId: payload.receiverId,
            });
          }

          // Emit conversation update (last message, timestamp) to both users
          const convUpdate = {
            conversationId: savedMessage.conversationId,
            lastMessageText: savedMessage.text,
            lastMessageAt: savedMessage.createdAt,
            senderId: userId,
          };

          io?.to(`user:${payload.receiverId}`).emit('conversation:updated', {
            ...convUpdate,
            unreadDelta: 1,
          });
          socket.emit('conversation:updated', {
            ...convUpdate,
            unreadDelta: 0,
          });

          if (callback) callback({ success: true, data: savedMessage });
        } catch (error: any) {
          if (callback) callback({ success: false, error: error.message });
        }
      },
    );

    // 2. Typing Indicator Event
    socket.on(
      'message:typing',
      (payload: { receiverId: string; conversationId: string; isTyping: boolean }) => {
        if (!payload.receiverId) return;
        io?.to(`user:${payload.receiverId}`).emit('message:typing', {
          senderId: userId,
          senderName: user.name,
          conversationId: payload.conversationId,
          isTyping: payload.isTyping,
        });
      },
    );

    // 2.1 Message Delivered Acknowledgment Event
    socket.on(
      'message:delivered',
      (payload: { conversationId: string; senderId: string; messageId?: string }) => {
        if (!payload.senderId) return;
        io?.to(`user:${payload.senderId}`).emit('message:delivered', {
          conversationId: payload.conversationId,
          messageId: payload.messageId,
          deliveredTo: userId,
        });
      },
    );

    // 3. Mark As Read / Seen Event
    socket.on(
      'message:read',
      async (
        payload: {
          conversationId: string;
          receiverId: string;
        },
        callback?: (res: any) => void,
      ) => {
        try {
          if (!payload.conversationId) return;

          await chatServices.markAsRead(payload.conversationId, userId);

          // Inform the other user that their sent messages were seen
          if (payload.receiverId) {
            io?.to(`user:${payload.receiverId}`).emit('message:seen', {
              conversationId: payload.conversationId,
              seenBy: userId,
              seenAt: new Date(),
            });
          }

          if (callback) callback({ success: true });
        } catch (error: any) {
          if (callback) callback({ success: false, error: error.message });
        }
      },
    );

    // 4. Edit Message Event
    socket.on(
      'message:edit',
      async (
        payload: { messageId: string; text: string },
        callback?: (res: any) => void,
      ) => {
        try {
          if (!payload.messageId || !payload.text?.trim()) {
            if (callback) callback({ success: false, error: 'Invalid edit payload' });
            return;
          }

          const updated = await chatServices.editMessage(userId, payload.messageId, payload.text);

          io?.to(`user:${updated.receiverId}`).emit('message:updated', updated);
          socket.emit('message:updated', updated);

          const convUpdatePayload = {
            conversationId: updated.conversationId,
            lastMessageText: updated.text,
            lastMessageAt: updated.updatedAt,
            senderId: userId,
          };
          io?.to(`user:${updated.receiverId}`).emit('conversation:updated', convUpdatePayload);
          socket.emit('conversation:updated', convUpdatePayload);

          if (callback) callback({ success: true, data: updated });
        } catch (error: any) {
          if (callback) callback({ success: false, error: error.message });
        }
      },
    );

    // 5. Delete Message Event
    socket.on(
      'message:delete',
      async (
        payload: { messageId: string },
        callback?: (res: any) => void,
      ) => {
        try {
          if (!payload.messageId) {
            if (callback) callback({ success: false, error: 'Message ID is required' });
            return;
          }

          const deleted = await chatServices.deleteMessage(userId, payload.messageId);

          io?.to(`user:${deleted.receiverId}`).emit('message:deleted', deleted);
          socket.emit('message:deleted', deleted);

          const convDeletePayload = {
            conversationId: deleted.conversationId,
            lastMessageText: deleted.text,
            lastMessageAt: deleted.updatedAt,
            senderId: userId,
          };
          io?.to(`user:${deleted.receiverId}`).emit('conversation:updated', convDeletePayload);
          socket.emit('conversation:updated', convDeletePayload);

          if (callback) callback({ success: true, data: deleted });
        } catch (error: any) {
          if (callback) callback({ success: false, error: error.message });
        }
      },
    );

    // Handle Disconnect
    socket.on('disconnect', () => {
      const activeCount = onlineUsers.get(userId) || 1;
      if (activeCount <= 1) {
        onlineUsers.delete(userId);
        // Broadcast offline status
        socket.broadcast.emit('user:status', {
          userId,
          status: 'offline',
          lastSeen: new Date(),
        });
      } else {
        onlineUsers.set(userId, activeCount - 1);
      }
    });
  });

  return io;
};

export const getIO = (): SocketIOServer => {
  if (!io) {
    throw new Error('Socket.io has not been initialized!');
  }
  return io;
};

export const getSafeIO = (): SocketIOServer | null => io;

/**
 * Emit a new notification to a specific user
 */
export const emitNotificationToUser = (recipientId: string, notification: any) => {
  try {
    if (!io || !recipientId) return;
    io.to(`user:${recipientId}`).emit('notification:received', notification);
    io.to(`user:${recipientId}`).emit('notification:new', notification);
  } catch (err: any) {
    console.warn('Socket error on emitNotificationToUser:', err?.message);
  }
};

/**
 * Emit updated unread notification count to a specific user
 */
export const emitUnreadNotificationCount = (recipientId: string, unreadCount: number) => {
  try {
    if (!io || !recipientId) return;
    io.to(`user:${recipientId}`).emit('notification:unread_count', { unreadCount });
  } catch (err: any) {
    console.warn('Socket error on emitUnreadNotificationCount:', err?.message);
  }
};

/**
 * Emit message sent/received to both participants
 */
export const emitMessageToUsers = (message: any) => {
  try {
    if (!io || !message) return;
    const { receiverId, senderId, conversationId, text, createdAt } = message;
    if (receiverId) {
      const isReceiverOnline = (onlineUsers.get(receiverId) || 0) > 0;
      io.to(`user:${receiverId}`).emit('message:received', message);
      io.to(`user:${receiverId}`).emit('conversation:updated', {
        conversationId,
        lastMessageText: text,
        lastMessageAt: createdAt,
        senderId,
        unreadDelta: 1,
      });

      if (senderId && isReceiverOnline) {
        io.to(`user:${senderId}`).emit('message:delivered', {
          conversationId,
          messageId: message.id,
          receiverId,
        });
      }
    }
    if (senderId) {
      io.to(`user:${senderId}`).emit('message:sent', message);
      io.to(`user:${senderId}`).emit('conversation:updated', {
        conversationId,
        lastMessageText: text,
        lastMessageAt: createdAt,
        senderId,
        unreadDelta: 0,
      });
    }
  } catch (err: any) {
    console.warn('Socket error on emitMessageToUsers:', err?.message);
  }
};

/**
 * Emit message seen status to the other user
 */
export const emitMessageSeen = (conversationId: string, seenBy: string, receiverId: string) => {
  try {
    if (!io || !receiverId) return;
    io.to(`user:${receiverId}`).emit('message:seen', {
      conversationId,
      seenBy,
      seenAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.warn('Socket error on emitMessageSeen:', err?.message);
  }
};

/**
 * Emit message update (edit) to both participants
 */
export const emitMessageUpdated = (updated: any) => {
  try {
    if (!io || !updated) return;
    const { receiverId, senderId, conversationId, text, updatedAt } = updated;
    const convUpdate = {
      conversationId,
      lastMessageText: text,
      lastMessageAt: updatedAt,
      senderId,
    };
    if (receiverId) {
      io.to(`user:${receiverId}`).emit('message:updated', updated);
      io.to(`user:${receiverId}`).emit('conversation:updated', convUpdate);
    }
    if (senderId) {
      io.to(`user:${senderId}`).emit('message:updated', updated);
      io.to(`user:${senderId}`).emit('conversation:updated', convUpdate);
    }
  } catch (err: any) {
    console.warn('Socket error on emitMessageUpdated:', err?.message);
  }
};

/**
 * Emit message deletion to both participants
 */
export const emitMessageDeleted = (deleted: any) => {
  try {
    if (!io || !deleted) return;
    const { receiverId, senderId, conversationId, text, updatedAt } = deleted;
    const convUpdate = {
      conversationId,
      lastMessageText: text,
      lastMessageAt: updatedAt,
      senderId,
    };
    if (receiverId) {
      io.to(`user:${receiverId}`).emit('message:deleted', deleted);
      io.to(`user:${receiverId}`).emit('conversation:updated', convUpdate);
    }
    if (senderId) {
      io.to(`user:${senderId}`).emit('message:deleted', deleted);
      io.to(`user:${senderId}`).emit('conversation:updated', convUpdate);
    }
  } catch (err: any) {
    console.warn('Socket error on emitMessageDeleted:', err?.message);
  }
};

/**
 * Emit conversation deletion to all participants
 */
export const emitConversationDeleted = (
  conversationId: string,
  participantIds: string[],
) => {
  try {
    if (!io || !conversationId) return;
    participantIds.forEach((pid) => {
      io?.to(`user:${pid}`).emit('conversation:deleted', { conversationId });
    });
  } catch (err: any) {
    console.warn('Socket error on emitConversationDeleted:', err?.message);
  }
};

/**
 * Broadcast real-time post reaction count update to connected clients
 */
export const emitPostReactionUpdated = (payload: {
  postId: string;
  reactionCount: number;
  actorId: string;
  hasReacted: boolean;
}) => {
  try {
    if (!io || !payload?.postId) return;
    io.emit('post:reaction_updated', payload);
  } catch (err: any) {
    console.warn('Socket error on emitPostReactionUpdated:', err?.message);
  }
};

/**
 * Broadcast real-time new comment & count to connected clients
 */
export const emitPostCommentCreated = (payload: {
  postId: string;
  commentCount: number;
  comment?: any;
}) => {
  try {
    if (!io || !payload?.postId) return;
    io.emit('post:comment_created', payload);
  } catch (err: any) {
    console.warn('Socket error on emitPostCommentCreated:', err?.message);
  }
};

/**
 * Broadcast real-time comment deletion & updated count to connected clients
 */
export const emitPostCommentDeleted = (payload: {
  postId: string;
  commentCount: number;
  commentId: string;
  deletedIds?: string[];
}) => {
  try {
    if (!io || !payload?.postId) return;
    io.emit('post:comment_deleted', payload);
  } catch (err: any) {
    console.warn('Socket error on emitPostCommentDeleted:', err?.message);
  }
};
