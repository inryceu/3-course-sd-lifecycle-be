import { Inject, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { isUUID } from 'class-validator';
import { Namespace, Socket } from 'socket.io';
import { BOARD_ACCESS, BoardAccess } from '../../../common/ports';
import { AUTH_FACADE, AuthFacade } from '../../auth';
import { boardRoom, userRoom } from '../application/rooms';

export interface JoinAck {
  ok: boolean;
  error?: 'forbidden' | 'bad-request';
}

interface SocketData {
  userId: string;
}

/** Sent just before the server closes a socket whose access token has expired. */
export const AUTH_EXPIRED_EVENT = 'auth.expired';

/**
 * Socket.IO gateway on the HTTP port, namespace `/realtime` (see docs/api/ws-events.md).
 *
 * - Handshake: a valid access token in `auth.token` (or an Authorization header) is required, the
 *   verification happens in a namespace middleware so an unauthenticated socket never connects.
 * - Rooms: `board:{boardId}` after an access check, and the personal room `user:{userId}`.
 * - Expiry: the socket is closed when its access token's `exp` passes (after `auth.expired`).
 * - Heartbeat (ping interval/timeout) is set by RealtimeIoAdapter. The gateway keeps no
 *   per-socket state besides `socket.data`; Socket.IO drops a closed socket from all its rooms.
 */
@WebSocketGateway({ namespace: '/realtime' })
export class RealtimeGateway implements OnGatewayInit {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server: Namespace;

  constructor(
    @Inject(AUTH_FACADE) private readonly auth: AuthFacade,
    @Inject(BOARD_ACCESS) private readonly boardAccess: BoardAccess,
  ) {}

  afterInit(namespace: Namespace): void {
    namespace.use((socket, next) => {
      void this.authenticate(socket).then(
        (auth) => {
          if (!auth) {
            next(new Error('unauthorized'));
            return;
          }
          (socket.data as SocketData).userId = auth.userId;
          if (auth.expiresAt !== undefined) this.closeOnExpiry(socket, auth.expiresAt);
          void socket.join(userRoom(auth.userId));
          next();
        },
        () => next(new Error('unauthorized')),
      );
    });
  }

  @SubscribeMessage('board:join')
  async handleJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { boardId?: unknown },
  ): Promise<JoinAck> {
    const boardId = body?.boardId;
    if (typeof boardId !== 'string' || !isUUID(boardId)) {
      return { ok: false, error: 'bad-request' };
    }
    const { userId } = client.data as SocketData;
    if (!(await this.boardAccess.canView(userId, boardId))) {
      return { ok: false, error: 'forbidden' };
    }
    // ponytail: a removal committed between this check and the join is missed (one query wide);
    // re-check canView after joining if that window ever matters.
    await client.join(boardRoom(boardId));
    return { ok: true };
  }

  @SubscribeMessage('board:leave')
  async handleLeave(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { boardId?: unknown },
  ): Promise<JoinAck> {
    const boardId = body?.boardId;
    if (typeof boardId !== 'string' || !isUUID(boardId)) {
      return { ok: false, error: 'bad-request' };
    }
    await client.leave(boardRoom(boardId));
    return { ok: true };
  }

  /** Delivers an event once to every client in the room(s), except the socket `exceptSocketId`. */
  emitToRoom(
    room: string | string[],
    event: string,
    payload: unknown,
    exceptSocketId?: string,
  ): void {
    const target = this.server.to(room);
    (exceptSocketId ? target.except(exceptSocketId) : target).emit(event, payload);
  }

  /** Makes every socket in room `from` leave room `to`. */
  leaveRoom(from: string, to: string): void {
    this.server.in(from).socketsLeave(to);
  }

  /** True when `socketId` is a socket connected to this namespace by `userId`. */
  isSocketOf(socketId: string, userId: string): boolean {
    return (this.server.sockets.get(socketId)?.data as SocketData | undefined)?.userId === userId;
  }

  /** The token is checked only at the handshake, so the socket must not outlive it. */
  private closeOnExpiry(socket: Socket, expiresAt: number): void {
    const timer = setTimeout(
      () => {
        socket.emit(AUTH_EXPIRED_EVENT, { expiredAt: new Date(expiresAt).toISOString() });
        socket.disconnect(true);
      },
      Math.max(0, expiresAt - Date.now()),
    );
    // A client that drops before `connect` never emits `disconnect`; don't keep the process alive for it.
    timer.unref();
    socket.once('disconnect', () => clearTimeout(timer));
  }

  private async authenticate(
    socket: Socket,
  ): Promise<{ userId: string; expiresAt?: number } | null> {
    const handshakeToken = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    const header = socket.handshake.headers.authorization;
    const token =
      typeof handshakeToken === 'string'
        ? handshakeToken
        : header?.startsWith('Bearer ')
          ? header.slice('Bearer '.length)
          : undefined;
    if (!token) {
      return null;
    }
    const user = await this.auth.verifyToken(token);
    if (!user) {
      this.logger.debug('Rejected a realtime handshake with an invalid token');
    }
    return user ? { userId: user.id, expiresAt: expiryOf(token) } : null;
  }
}

/** `exp` (ms) of a JWT the auth facade has already verified; undefined if it carries none. */
function expiryOf(token: string): number | undefined {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as {
      exp?: unknown;
    };
    return typeof exp === 'number' ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}
