import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Prisma } from "@prisma/client";
import {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async login(email: string, password: string) {
    const normalized = email.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { email: normalized, isAdmin: true },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        status: true,
        authzVersion: true,
      },
    });
    if (!user || !user.passwordHash || user.status !== "ACTIVE")
      throw new UnauthorizedException("Invalid credentials");
    if (!this.matches(user.passwordHash, password))
      throw new UnauthorizedException("Invalid credentials");

    const sessionId = randomUUID();
    const refreshToken = randomBytes(48).toString("base64url");
    await this.prisma.session.create({
      data: {
        id: sessionId,
        userId: user.id,
        tokenHash: this.hashScrypt(refreshToken),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });
    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      sessionId,
      authzVersion: user.authzVersion,
      roles: ["USER", "ADMIN"],
    });
    return {
      accessToken,
      refreshToken,
      user: { id: user.id, email: user.email, isAdmin: true },
    };
  }

  hashPassword(value: string): string {
    return this.hashScrypt(value);
  }

  async getAdminProfile(userId: string) {
    const [user, activeSessions] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          phoneE164: true,
          isAdmin: true,
          status: true,
          preferences: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.session.count({
        where: {
          userId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
      }),
    ]);

    if (!user || !user.isAdmin) {
      throw new NotFoundException("Admin profile not found");
    }

    return {
      ...user,
      role: "ADMIN",
      activeSessions,
    };
  }

  async updateAdminProfile(
    userId: string,
    input: {
      name?: string;
      preferences?: {
        emailNotifications?: boolean;
        darkMode?: boolean;
      };
    },
  ) {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, preferences: true, isAdmin: true },
    });
    if (!existing || !existing.isAdmin) {
      throw new NotFoundException("Admin profile not found");
    }

    const currentPrefs =
      existing.preferences &&
      typeof existing.preferences === "object" &&
      !Array.isArray(existing.preferences)
        ? (existing.preferences as Record<string, unknown>)
        : {};

    const nextPrefs = input.preferences
      ? { ...currentPrefs, ...input.preferences }
      : currentPrefs;

    const nextName =
      input.name !== undefined ? input.name.trim() || null : existing.name;

    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: userId },
        data: {
          name: nextName,
          preferences: nextPrefs as Prisma.InputJsonValue,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phoneE164: true,
          isAdmin: true,
          status: true,
          preferences: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      await tx.auditEvent.create({
        data: {
          actorId: userId,
          action: "ADMIN_SETTINGS_UPDATED",
          entityType: "User",
          entityId: userId,
          beforeJson: {
            name: existing.name,
            preferences: currentPrefs,
          } as Prisma.InputJsonValue,
          afterJson: {
            name: user.name,
            preferences: nextPrefs,
          } as Prisma.InputJsonValue,
        },
      });

      return user;
    });

    const activeSessions = await this.prisma.session.count({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    });

    return {
      ...updated,
      role: "ADMIN",
      activeSessions,
    };
  }

  async changeAdminPassword(
    userId: string,
    currentSessionId: string,
    input: { currentPassword: string; newPassword: string },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, isAdmin: true },
    });
    if (!user || !user.isAdmin || !user.passwordHash) {
      throw new NotFoundException("Admin account not found");
    }
    if (!this.matches(user.passwordHash, input.currentPassword)) {
      throw new BadRequestException("Current password is incorrect");
    }
    if (input.currentPassword === input.newPassword) {
      throw new BadRequestException(
        "New password must be different from current password",
      );
    }

    const nextHash = this.hashScrypt(input.newPassword);
    const now = new Date();

    const revoked = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash: nextHash },
      });

      const result = await tx.session.updateMany({
        where: {
          userId,
          id: { not: currentSessionId },
          revokedAt: null,
        },
        data: { revokedAt: now },
      });

      await tx.auditEvent.create({
        data: {
          actorId: userId,
          action: "ADMIN_PASSWORD_CHANGED",
          entityType: "User",
          entityId: userId,
        },
      });

      return result.count;
    });

    return { updated: true, revokedOtherSessions: revoked };
  }

  async revokeOtherSessions(userId: string, currentSessionId: string) {
    const result = await this.prisma.session.updateMany({
      where: {
        userId,
        id: { not: currentSessionId },
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    return { revokedCount: result.count };
  }

  private hashScrypt(value: string): string {
    return scryptSync(
      value,
      this.config.getOrThrow<string>("JWT_REFRESH_SECRET").slice(0, 16),
      32,
    ).toString("hex");
  }

  private matches(expected: string, value: string): boolean {
    const actual = Buffer.from(this.hashScrypt(value), "hex");
    const stored = Buffer.from(expected, "hex");
    return actual.length === stored.length && timingSafeEqual(actual, stored);
  }
}
