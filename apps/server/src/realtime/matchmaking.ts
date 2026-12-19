import type { CreatePlayerInput } from '@ludo/engine';
import {
  ERROR_CODES,
  GAME_CONFIG,
  QUICK_MATCH_MODES,
  type AckResult,
} from '@ludo/shared';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { matchPlayers, matches } from '../db/schema.js';
import type { RedisCommandClient } from '../redis/client.js';
import { REDIS_TTLS, redisKeys } from '../redis/keys.js';
import { LedgerError } from '../services/errors.js';
import { getUserWallet } from '../services/ledger.js';
import type { MatchManager } from './matchManager.js';
import type { RealtimeTimingConfig, TypedSocket } from './types.js';

type QuickMode = (typeof QUICK_MATCH_MODES)[number];

interface QueueMeta {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarId: number;
  readonly mode: QuickMode;
  readonly tier: number;
  readonly ip: string;
  readonly joinedAtMs: number;
  readonly recentOpponents: readonly string[];
}

function extractClientIp(socket: TypedSocket): string {
  const cfIp = socket.handshake.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim().length > 0) {
    return cfIp.trim();
  }
  const forwarded = socket.handshake.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return socket.handshake.address || 'unknown';
}

const BOT_NAMES = ['Bot_Ravi', 'Bot_Ananya', 'Bot_Arjun', 'Bot_Kavya'] as const;

export class MatchmakingService {
  private intervalHandle: NodeJS.Timeout | null = null;
  private isTicking = false;
  private stopped = false;
  private enqueueGeneration = 0;

  public constructor(
    private readonly db: AppDatabase,
    private readonly redis: RedisCommandClient,
    private readonly matchManager: MatchManager,
    private readonly timing: RealtimeTimingConfig,
    private readonly logError: (err: unknown, message: string) => void,
  ) {}

  public start(): void {
    if (this.stopped) return;
    // Run one startup sweep to resume any entries persisted before a restart;
    // when queues are empty, stay idle (zero Redis commands) until enqueue() wakes the loop.
    void this.tick();
  }

  private ensureTimer(): void {
    if (this.intervalHandle || this.stopped) return;
    this.intervalHandle = setInterval(() => {
      void this.tick();
    }, this.timing.matchmakingTickMs);
  }

  private clearTimer(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  public stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  private async getRecentOpponents(userId: string): Promise<string[]> {
    const recentMatches = await this.db
      .select({ matchId: matchPlayers.matchId })
      .from(matchPlayers)
      .innerJoin(matches, eq(matchPlayers.matchId, matches.id))
      .where(and(eq(matchPlayers.userId, userId), eq(matches.status, 'COMPLETED')))
      .orderBy(desc(matches.endedAt))
      .limit(3);

    const ids = recentMatches.map((m) => m.matchId);
    if (ids.length === 0) return [];

    const opponents = await this.db
      .select({ userId: matchPlayers.userId })
      .from(matchPlayers)
      .where(
        and(
          inArray(matchPlayers.matchId, ids),
          eq(matchPlayers.isBot, false),
          ne(matchPlayers.userId, userId),
        ),
      );

    return [...new Set(opponents.map((o) => o.userId).filter((id): id is string => id !== null))];
  }

  public async enqueue(
    socket: TypedSocket,
    mode: QuickMode,
    tier: number,
  ): Promise<AckResult> {
    if (!(GAME_CONFIG.ALLOWED_ENTRY_FEES as readonly number[]).includes(tier)) {
      return {
        ok: false,
        error: ERROR_CODES.VALIDATION_ERROR,
        message: `Unsupported tier ${tier}`,
      };
    }

    const userId = socket.data.userId;
    const activeMatchId = await this.redis.get(redisKeys.userActiveMatch(userId));
    if (activeMatchId) {
      return { ok: false, error: ERROR_CODES.ALREADY_IN_MATCH, message: 'Already in active match' };
    }

    if (tier > 0) {
      const wallet = await getUserWallet(this.db, userId);
      if (wallet.balance < BigInt(tier)) {
        return {
          ok: false,
          error: ERROR_CODES.INSUFFICIENT_COINS,
          message: 'Insufficient coins for selected tier',
        };
      }
    }

    // Remove from any previous queue cleanly before adding to the new one.
    await this.dequeue(userId);

    const recentOpponents = await this.getRecentOpponents(userId);
    const joinedAtMs = this.timing.nowMs();
    const meta: QueueMeta = {
      userId,
      displayName: socket.data.displayName,
      avatarId: socket.data.avatarId,
      mode,
      tier,
      ip: extractClientIp(socket),
      joinedAtMs,
      recentOpponents,
    };

    await this.redis.setEx(
      redisKeys.queueMeta(userId),
      JSON.stringify(meta),
      REDIS_TTLS.QUEUE_META_SEC,
    );
    await this.redis.zadd(redisKeys.queue(mode, tier), joinedAtMs, userId);
    this.enqueueGeneration += 1;
    this.ensureTimer();
    return { ok: true };
  }

  public async dequeue(userId: string): Promise<void> {
    const rawMeta = await this.redis.get(redisKeys.queueMeta(userId));
    if (rawMeta) {
      try {
        const meta = JSON.parse(rawMeta) as QueueMeta;
        await this.redis.zrem(redisKeys.queue(meta.mode, meta.tier), userId);
      } catch {
        // Best-effort cleanup across known queues.
      }
      await this.redis.del(redisKeys.queueMeta(userId));
      return;
    }

    for (const mode of QUICK_MATCH_MODES) {
      for (const tier of GAME_CONFIG.ALLOWED_ENTRY_FEES) {
        await this.redis.zrem(redisKeys.queue(mode, tier), userId);
      }
    }
  }

  public async getQueuedPlayerCount(): Promise<number> {
    let total = 0;
    for (const mode of QUICK_MATCH_MODES) {
      for (const tier of GAME_CONFIG.ALLOWED_ENTRY_FEES) {
        total += await this.redis.zcard(redisKeys.queue(mode, tier));
      }
    }
    return total;
  }

  private areCompatible(a: QueueMeta, b: QueueMeta): boolean {
    if (a.ip !== 'unknown' && b.ip !== 'unknown' && a.ip === b.ip) {
      return false;
    }
    if (a.recentOpponents.includes(b.userId) || b.recentOpponents.includes(a.userId)) {
      return false;
    }
    return true;
  }

  private selectDisjointGroup(candidates: QueueMeta[], needed: number): QueueMeta[] | null {
    const group: QueueMeta[] = [];
    for (const candidate of candidates) {
      if (group.every((member) => this.areCompatible(member, candidate))) {
        group.push(candidate);
        if (group.length === needed) {
          return group;
        }
      }
    }
    return null;
  }

  public async tick(): Promise<void> {
    if (this.stopped || this.isTicking) return;
    this.isTicking = true;
    const genAtStart = this.enqueueGeneration;
    let sawPending = false;
    let sawError = false;
    try {
      for (const mode of QUICK_MATCH_MODES) {
        for (const tier of GAME_CONFIG.ALLOWED_ENTRY_FEES) {
          if (await this.processQueue(mode, tier)) {
            sawPending = true;
          }
        }
      }
    } catch (error) {
      sawError = true;
      this.logError(error, 'Matchmaking tick error');
    } finally {
      this.isTicking = false;
    }

    if (sawPending || genAtStart !== this.enqueueGeneration) {
      this.ensureTimer();
    } else if (!sawError) {
      this.clearTimer();
    }
  }

  private async processQueue(mode: QuickMode, tier: number): Promise<boolean> {
    const queueKey = redisKeys.queue(mode, tier);
    const needed = mode === 'QUICK_2P' ? 2 : 4;
    const rawEntries = await this.redis.zrangeWithScores(queueKey, 0, -1);
    if (rawEntries.length === 0) return false;

    const candidates: QueueMeta[] = [];
    for (const entry of rawEntries) {
      const activeMatch = await this.redis.get(redisKeys.userActiveMatch(entry.member));
      const rawMeta = await this.redis.get(redisKeys.queueMeta(entry.member));
      if (activeMatch || !rawMeta) {
        await this.redis.zrem(queueKey, entry.member);
        if (rawMeta) await this.redis.del(redisKeys.queueMeta(entry.member));
        continue;
      }
      try {
        candidates.push(JSON.parse(rawMeta) as QueueMeta);
      } catch {
        await this.redis.zrem(queueKey, entry.member);
        await this.redis.del(redisKeys.queueMeta(entry.member));
      }
    }

    if (candidates.length === 0) return false;

    let requeued = false;
    // 1. Pair FIFO humans, preferring distinct IPs & non-recent opponents when other candidates exist.
    while (candidates.length >= needed) {
      const group =
        this.selectDisjointGroup(candidates, needed) ?? candidates.slice(0, needed);

      for (const member of group) {
        const idx = candidates.findIndex((c) => c.userId === member.userId);
        if (idx >= 0) candidates.splice(idx, 1);
      }

      if (await this.launchGroup(queueKey, mode, tier, group, needed)) {
        requeued = true;
      }
    }

    // 2. Bot fallback if the oldest waiting human exceeded botFallbackMs.
    const nowMs = this.timing.nowMs();
    const oldest = candidates[0];
    if (oldest && nowMs - oldest.joinedAtMs >= this.timing.botFallbackMs) {
      const group = candidates.splice(0, Math.min(candidates.length, needed - 1));
      if (await this.launchGroup(queueKey, mode, tier, group, needed)) {
        requeued = true;
      }
    }

    return candidates.length > 0 || requeued;
  }

  private async launchGroup(
    queueKey: string,
    mode: QuickMode,
    tier: number,
    humans: QueueMeta[],
    needed: number,
  ): Promise<boolean> {
    if (humans.length === 0) return false;

    // Dequeue humans before starting match so concurrent ticks cannot double-match them.
    for (const human of humans) {
      await this.redis.zrem(queueKey, human.userId);
      await this.redis.del(redisKeys.queueMeta(human.userId));
    }

    const players: CreatePlayerInput[] = humans.map((h) => ({
      userId: h.userId,
      isBot: false,
      displayName: h.displayName,
      avatarId: h.avatarId,
      connected: true,
    }));

    const botCount = needed - humans.length;
    for (let i = 0; i < botCount; i++) {
      players.push({
        userId: null,
        isBot: true,
        displayName: BOT_NAMES[i % BOT_NAMES.length] ?? `Bot_${i + 1}`,
        avatarId: (i % 8) + 1,
        connected: true,
      });
    }

    try {
      await this.matchManager.createAndStartMatch({
        mode,
        entryFee: tier,
        players,
      });
      return false;
    } catch (error) {
      if (error instanceof LedgerError && error.code === 'INSUFFICIENT_COINS') {
        let requeuedCount = 0;
        // Re-queue only players who still have sufficient balance.
        for (const human of humans) {
          const wallet = await getUserWallet(this.db, human.userId);
          if (wallet.balance >= BigInt(tier)) {
            await this.redis.setEx(
              redisKeys.queueMeta(human.userId),
              JSON.stringify(human),
              REDIS_TTLS.QUEUE_META_SEC,
            );
            await this.redis.zadd(queueKey, human.joinedAtMs, human.userId);
            requeuedCount += 1;
          }
        }
        return requeuedCount > 0;
      }
      throw error;
    }
  }
}
