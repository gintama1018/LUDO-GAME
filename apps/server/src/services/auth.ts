import { ERROR_CODES } from '@ludo/shared';
import { and, eq } from 'drizzle-orm';
import { OAuth2Client } from 'google-auth-library';
import { SignJWT, jwtVerify } from 'jose';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/client.js';
import { authIdentities, users, walletAccounts, type UserRow } from '../db/schema.js';
import { AppError } from './errors.js';
import { creditSignupBonus, toSafeCoinNumber } from './ledger.js';

export const SESSION_TTL = '7d';
export const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;
export const SOCKET_TTL = '15m';

export interface VerifiedGoogleProfile {
  readonly sub: string;
  readonly email: string;
  readonly displayName: string;
}

export interface GoogleTokenVerifier {
  verifyIdToken(idToken: string): Promise<VerifiedGoogleProfile>;
}

export interface TokenClaims {
  readonly userId: string;
  readonly role: 'PLAYER' | 'ADMIN';
  readonly typ: 'session' | 'socket';
}

export interface PublicUserDto {
  readonly id: string;
  readonly displayName: string;
  readonly avatarId: number;
  readonly role: 'PLAYER' | 'ADMIN';
  readonly status: 'ACTIVE' | 'BANNED';
  readonly gamesPlayed: number;
  readonly gamesWon: number;
}

export function toPublicUser(row: UserRow): PublicUserDto {
  return {
    id: row.id,
    displayName: row.displayName,
    avatarId: row.avatarId,
    role: row.role === 'ADMIN' ? 'ADMIN' : 'PLAYER',
    status: row.status === 'BANNED' ? 'BANNED' : 'ACTIVE',
    gamesPlayed: row.gamesPlayed,
    gamesWon: row.gamesWon,
  };
}

function secretKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signSessionToken(
  config: AppConfig,
  input: { userId: string; role: 'PLAYER' | 'ADMIN' },
): Promise<string> {
  return new SignJWT({ typ: 'session', role: input.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setIssuer(config.jwtIssuer)
    .setAudience(config.jwtAudience)
    .setIssuedAt()
    .setExpirationTime(SESSION_TTL)
    .sign(secretKey(config.jwtSessionSecret));
}

export async function verifySessionToken(config: AppConfig, token: string): Promise<TokenClaims> {
  try {
    const { payload } = await jwtVerify(token, secretKey(config.jwtSessionSecret), {
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
      algorithms: ['HS256'],
    });
    if (
      payload.typ !== 'session' ||
      typeof payload.sub !== 'string' ||
      (payload.role !== 'PLAYER' && payload.role !== 'ADMIN')
    ) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid session token claims', 401);
    }
    return { userId: payload.sub, role: payload.role, typ: 'session' };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid or expired session token', 401);
  }
}

export async function signSocketToken(
  config: AppConfig,
  input: { userId: string; role: 'PLAYER' | 'ADMIN' },
): Promise<string> {
  return new SignJWT({ typ: 'socket', role: input.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setIssuer(config.jwtIssuer)
    .setAudience(config.jwtAudience)
    .setIssuedAt()
    .setExpirationTime(SOCKET_TTL)
    .sign(secretKey(config.jwtSocketSecret));
}

export async function verifySocketToken(config: AppConfig, token: string): Promise<TokenClaims> {
  try {
    const { payload } = await jwtVerify(token, secretKey(config.jwtSocketSecret), {
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
      algorithms: ['HS256'],
    });
    if (
      payload.typ !== 'socket' ||
      typeof payload.sub !== 'string' ||
      (payload.role !== 'PLAYER' && payload.role !== 'ADMIN')
    ) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid socket token claims', 401);
    }
    return { userId: payload.sub, role: payload.role, typ: 'socket' };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid or expired socket token', 401);
  }
}

export function createGoogleTokenVerifier(clientId: string): GoogleTokenVerifier {
  const client = new OAuth2Client(clientId);
  return {
    async verifyIdToken(idToken: string): Promise<VerifiedGoogleProfile> {
      try {
        const ticket = await client.verifyIdToken({
          idToken,
          audience: clientId,
        });
        const payload = ticket.getPayload();
        if (!payload || !payload.sub || !payload.email || payload.email_verified !== true) {
          throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Google token missing verified email', 401);
        }
        const rawName = (payload.name ?? payload.email.split('@')[0] ?? 'Player').trim();
        return {
          sub: payload.sub,
          email: payload.email.toLowerCase(),
          displayName: rawName.slice(0, 32) || 'Player',
        };
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid Google ID token', 401);
      }
    },
  };
}

export interface AuthProvisionResult {
  readonly user: PublicUserDto;
  readonly wallet: { readonly balance: number };
  readonly isNewUser: boolean;
}

export async function findOrCreateIdentityUser(
  db: AppDatabase,
  params: {
    provider: 'GOOGLE' | 'DEV';
    providerUid: string;
    email: string;
    displayName: string;
    role?: 'PLAYER' | 'ADMIN' | undefined;
  },
): Promise<AuthProvisionResult> {
  return db.transaction(async (tx) => {
    const [existingIdentity] = await tx
      .select()
      .from(authIdentities)
      .where(
        and(
          eq(authIdentities.provider, params.provider),
          eq(authIdentities.providerUid, params.providerUid),
        ),
      )
      .limit(1);

    if (existingIdentity) {
      let [user] = await tx
        .select()
        .from(users)
        .where(eq(users.id, existingIdentity.userId))
        .limit(1);

      if (!user) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Account not found', 401);
      }
      if (user.status === 'BANNED') {
        throw new AppError(ERROR_CODES.USER_BANNED, 'This account is suspended', 403);
      }

      // Allow local DEV provider only to switch role on re-login for quick RBAC testing.
      if (params.provider === 'DEV' && params.role && user.role !== params.role) {
        const [updated] = await tx
          .update(users)
          .set({ role: params.role, updatedAt: new Date() })
          .where(eq(users.id, user.id))
          .returning();
        if (updated) {
          user = updated;
        }
      }

      const [wallet] = await tx
        .select()
        .from(walletAccounts)
        .where(and(eq(walletAccounts.userId, user.id), eq(walletAccounts.accountType, 'USER_COINS')))
        .limit(1);

      if (!wallet) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'User wallet missing', 500);
      }

      return {
        user: toPublicUser(user),
        wallet: { balance: toSafeCoinNumber(wallet.balance) },
        isNewUser: false,
      };
    }

    const assignedRole = params.provider === 'DEV' ? (params.role ?? 'PLAYER') : 'PLAYER';
    const [newUser] = await tx
      .insert(users)
      .values({
        displayName: params.displayName.slice(0, 32),
        avatarId: 1,
        role: assignedRole,
        status: 'ACTIVE',
      })
      .returning();

    if (!newUser) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Failed to create user', 500);
    }

    await tx.insert(authIdentities).values({
      userId: newUser.id,
      provider: params.provider,
      providerUid: params.providerUid,
      email: params.email.toLowerCase(),
    });

    const [newWallet] = await tx
      .insert(walletAccounts)
      .values({
        userId: newUser.id,
        accountType: 'USER_COINS',
        balance: 0n,
      })
      .returning();

    if (!newWallet) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Failed to create user wallet', 500);
    }

    // Credit 500 welcome virtual coins atomically in the same transaction.
    const bonus = await creditSignupBonus(tx, newUser.id);
    const updatedBalance = bonus.balances[newWallet.id] ?? 0n;

    return {
      user: toPublicUser(newUser),
      wallet: { balance: toSafeCoinNumber(updatedBalance) },
      isNewUser: true,
    };
  });
}

export async function getUserPrimaryEmail(db: AppDatabase, userId: string): Promise<string | null> {
  const [identity] = await db
    .select({ email: authIdentities.email })
    .from(authIdentities)
    .where(eq(authIdentities.userId, userId))
    .limit(1);
  return identity?.email?.toLowerCase() ?? null;
}
