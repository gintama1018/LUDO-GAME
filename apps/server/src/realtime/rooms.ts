import { randomInt } from 'node:crypto';
import { DEFAULT_SEATS_BY_COUNT, type SeatIndex } from '@ludo/engine';
import {
  ERROR_CODES,
  GAME_CONFIG,
  type AckResult,
  type PrivateRoomSnapshot,
} from '@ludo/shared';
import type { AppDatabase } from '../db/client.js';
import type { RedisCommandClient } from '../redis/client.js';
import { REDIS_TTLS, redisKeys } from '../redis/keys.js';
import { AppError, LedgerError } from '../services/errors.js';
import { getUserWallet } from '../services/ledger.js';
import type { MatchManager } from './matchManager.js';
import type { RealtimeTimingConfig, TypedIoServer, TypedSocket } from './types.js';

export function privateLobbyRoomName(roomCode: string): string {
  return `room:${roomCode.toUpperCase()}`;
}

function generateRoomCode(): string {
  const alphabet = GAME_CONFIG.PRIVATE_ROOM_ALPHABET;
  let code = '';
  for (let i = 0; i < GAME_CONFIG.PRIVATE_ROOM_CODE_LENGTH; i++) {
    code += alphabet[randomInt(0, alphabet.length)] ?? 'A';
  }
  return code;
}

export class PrivateRoomService {
  public constructor(
    private readonly db: AppDatabase,
    private readonly redis: RedisCommandClient,
    private readonly io: TypedIoServer,
    private readonly matchManager: MatchManager,
    private readonly publicAppUrl: string,
    private readonly timing: RealtimeTimingConfig,
  ) {}

  private async loadRoom(roomCode: string): Promise<PrivateRoomSnapshot | null> {
    const raw = await this.redis.get(redisKeys.roomCode(roomCode));
    if (!raw) return null;
    return JSON.parse(raw) as PrivateRoomSnapshot;
  }

  private async saveRoom(room: PrivateRoomSnapshot): Promise<void> {
    const remainingSec = Math.max(
      1,
      Math.ceil((room.expiresAtMs - this.timing.nowMs()) / 1000),
    );
    await this.redis.setEx(
      redisKeys.roomCode(room.roomCode),
      JSON.stringify(room),
      remainingSec,
    );
  }

  private pickAvailableSeat(room: PrivateRoomSnapshot): SeatIndex | null {
    const seatPool = DEFAULT_SEATS_BY_COUNT[room.maxPlayers] ?? [0, 1, 2, 3];
    const used = new Set(room.players.map((p) => p.seatIndex));
    for (const seat of seatPool) {
      if (!used.has(seat)) {
        return seat;
      }
    }
    return null;
  }

  public async createRoom(
    host: { userId: string; displayName: string; avatarId: number },
    params: { maxPlayers: 2 | 3 | 4; entryFee: number },
  ): Promise<{ roomCode: string; shareUrl: string; expiresAtMs: number; room: PrivateRoomSnapshot }> {
    const activeMatchId = await this.redis.get(redisKeys.userActiveMatch(host.userId));
    if (activeMatchId) {
      throw new AppError(ERROR_CODES.ALREADY_IN_MATCH, 'Already in an active match', 409);
    }

    if (params.entryFee > 0) {
      const wallet = await getUserWallet(this.db, host.userId);
      if (wallet.balance < BigInt(params.entryFee)) {
        throw new AppError(ERROR_CODES.INSUFFICIENT_COINS, 'Insufficient coins to create room', 409);
      }
    }

    const hostSeat = (DEFAULT_SEATS_BY_COUNT[params.maxPlayers]?.[0] ?? 0) as SeatIndex;
    const expiresAtMs = this.timing.nowMs() + REDIS_TTLS.ROOM_CODE_SEC * 1000;

    for (let attempt = 0; attempt < 10; attempt++) {
      const roomCode = generateRoomCode();
      const snapshot: PrivateRoomSnapshot = {
        roomCode,
        hostId: host.userId,
        maxPlayers: params.maxPlayers,
        entryFee: params.entryFee,
        expiresAtMs,
        players: [
          {
            userId: host.userId,
            displayName: host.displayName,
            avatarId: host.avatarId,
            seatIndex: hostSeat,
            ready: true,
          },
        ],
      };

      const created = await this.redis.setNxPx(
        redisKeys.roomCode(roomCode),
        JSON.stringify(snapshot),
        REDIS_TTLS.ROOM_CODE_SEC * 1000,
      );
      if (created === 'OK') {
        const cleanBase = this.publicAppUrl.replace(/\/+$/, '');
        return {
          roomCode,
          shareUrl: `${cleanBase}/room/${roomCode}`,
          expiresAtMs,
          room: snapshot,
        };
      }
    }

    throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Could not allocate unique room code', 500);
  }

  public async getRoom(roomCode: string): Promise<PrivateRoomSnapshot | null> {
    return this.loadRoom(roomCode.toUpperCase());
  }

  public async joinRoom(
    socket: TypedSocket,
    rawCode: string,
  ): Promise<AckResult<{ room: PrivateRoomSnapshot }>> {
    const roomCode = rawCode.toUpperCase();
    const room = await this.loadRoom(roomCode);
    if (!room) {
      return { ok: false, error: ERROR_CODES.ROOM_NOT_FOUND, message: 'Room not found or expired' };
    }

    const userId = socket.data.userId;
    const activeMatchId = await this.redis.get(redisKeys.userActiveMatch(userId));
    if (activeMatchId) {
      return { ok: false, error: ERROR_CODES.ALREADY_IN_MATCH, message: 'Already in active match' };
    }

    const existing = room.players.find((p) => p.userId === userId);
    if (existing) {
      await socket.join(privateLobbyRoomName(roomCode));
      return { ok: true, room };
    }

    if (room.players.length >= room.maxPlayers) {
      return { ok: false, error: ERROR_CODES.ROOM_FULL, message: 'Room is already full' };
    }

    if (room.entryFee > 0) {
      const wallet = await getUserWallet(this.db, userId);
      if (wallet.balance < BigInt(room.entryFee)) {
        return { ok: false, error: ERROR_CODES.INSUFFICIENT_COINS, message: 'Insufficient coins' };
      }
    }

    const seatIndex = this.pickAvailableSeat(room);
    if (seatIndex === null) {
      return { ok: false, error: ERROR_CODES.ROOM_FULL, message: 'No seats available' };
    }

    const updated: PrivateRoomSnapshot = {
      ...room,
      players: [
        ...room.players,
        {
          userId,
          displayName: socket.data.displayName,
          avatarId: socket.data.avatarId,
          seatIndex,
          ready: true,
        },
      ].sort((a, b) => a.seatIndex - b.seatIndex),
    };

    await this.saveRoom(updated);
    await socket.join(privateLobbyRoomName(roomCode));
    this.io.to(privateLobbyRoomName(roomCode)).emit('room:updated', updated);
    return { ok: true, room: updated };
  }

  public async leaveRoom(socket: TypedSocket, rawCode: string): Promise<AckResult> {
    const roomCode = rawCode.toUpperCase();
    const room = await this.loadRoom(roomCode);
    if (!room) {
      return { ok: true };
    }

    await socket.leave(privateLobbyRoomName(roomCode));
    const remaining = room.players.filter((p) => p.userId !== socket.data.userId);
    if (remaining.length === 0) {
      await this.redis.del(redisKeys.roomCode(roomCode));
      return { ok: true };
    }

    const nextHost =
      room.hostId === socket.data.userId ? remaining[0]!.userId : room.hostId;
    const updated: PrivateRoomSnapshot = {
      ...room,
      hostId: nextHost,
      players: remaining,
    };

    await this.saveRoom(updated);
    this.io.to(privateLobbyRoomName(roomCode)).emit('room:updated', updated);
    return { ok: true };
  }

  public async startRoom(socket: TypedSocket, rawCode: string): Promise<AckResult> {
    const roomCode = rawCode.toUpperCase();
    const room = await this.loadRoom(roomCode);
    if (!room) {
      return { ok: false, error: ERROR_CODES.ROOM_NOT_FOUND, message: 'Room not found or expired' };
    }
    if (room.hostId !== socket.data.userId) {
      return { ok: false, error: ERROR_CODES.UNAUTHORIZED, message: 'Only the host can start the match' };
    }
    if (room.players.length < 2) {
      return {
        ok: false,
        error: ERROR_CODES.VALIDATION_ERROR,
        message: 'At least 2 players are required to start',
      };
    }

    try {
      await this.matchManager.createAndStartMatch({
        mode: 'PRIVATE',
        roomCode,
        entryFee: room.entryFee,
        players: room.players.map((p) => ({
          userId: p.userId,
          isBot: false,
          displayName: p.displayName,
          avatarId: p.avatarId,
          seatIndex: p.seatIndex,
          connected: true,
        })),
      });
      await this.redis.del(redisKeys.roomCode(roomCode));
      return { ok: true };
    } catch (error) {
      if (error instanceof LedgerError && error.code === 'INSUFFICIENT_COINS') {
        return {
          ok: false,
          error: ERROR_CODES.INSUFFICIENT_COINS,
          message: 'One or more players have insufficient coins',
        };
      }
      throw error;
    }
  }
}
