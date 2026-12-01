import * as crypto from 'crypto';
import nodemailer, { Transporter } from 'nodemailer';
import httpStatus from 'http-status-codes';
import { prisma } from '../../config/prisma';
import { cacheService } from '../../config/cache';
import { envVar } from '../../config/env';
import AppError from '../../utils/appError';
import { authServices } from '../auth/auth.services';
import { pointsServices } from '../points/points.services';
import { usersServices } from './users.services';

const OTP_TTL_SECONDS = 600; // 10 minutes
const RESEND_COOLDOWN_SECONDS = 45;
const MAX_OTP_ATTEMPTS = 5;
const HOURLY_WINDOW_SECONDS = 3600;
const MAX_HOURLY_OTP_SENDS = 5;

const otpCacheKey = (userId: string) => `email-verify:otp:${userId}`;
const cooldownCacheKey = (userId: string) => `email-verify:cooldown:${userId}`;
const hourlyRateCacheKey = (userId: string) => `email-verify:hourly:${userId}`;

const hashOtpCode = (userId: string, email: string, code: string) =>
  crypto
    .createHash('sha256')
    .update(`${userId}:${email.toLowerCase().trim()}:${code}`)
    .digest('hex');

const safeCompareHex = (a: string, b: string) => {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

interface CachedOtpRecord {
  codeHash: string;
  email: string;
  attempts: number;
  expiresAt: number;
}

interface HourlyOtpWindow {
  count: number;
  expiresAt: number;
}

let cachedTransporter: Transporter | null = null;
let cachedTransporterKey = '';

const getSmtpTransporter = (params: {
  host: string;
  port: number;
  user: string;
  pass: string;
}): Transporter => {
  const key = `${params.host}:${params.port}:${params.user}:${params.pass}`;
  if (cachedTransporter && cachedTransporterKey === key) {
    return cachedTransporter;
  }

  cachedTransporter = nodemailer.createTransport({
    host: params.host,
    port: params.port,
    secure: params.port === 465,
    pool: true,
    maxConnections: 3,
    auth: {
      user: params.user,
      pass: params.pass,
    },
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  cachedTransporterKey = key;
  return cachedTransporter;
};

const dispatchVerificationEmail = async (params: {
  to: string;
  name: string;
  code: string;
}): Promise<'resend' | 'smtp' | 'dev'> => {
  const { to, name, code } = params;
  const safeName = escapeHtml(name || 'Member');
  const subject = 'PeaceTweet — Verify your email (+30 Points)';
  const text = `Assalamu Alaikum ${name || 'Member'},\n\nYour PeaceTweet email verification code is: ${code}\n\nThis code expires in 10 minutes. Completing verification awards +30 points and unlocks eligibility for the green verified icon.\n\nSent from PeaceTweet (connect.peacetweet@gmail.com). If you did not request this, you can safely ignore this message.`;
  const html = `<div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e4e6eb;border-radius:14px;background:#ffffff;">
    <h2 style="color:#059669;margin:0 0 12px 0;font-size:20px;">PeaceTweet Email Verification</h2>
    <p style="margin:0 0 12px 0;color:#1c1e21;font-size:15px;">Assalamu Alaikum <strong>${safeName}</strong>,</p>
    <p style="margin:0 0 16px 0;color:#4b5563;font-size:14px;line-height:1.5;">Use the 6-digit verification code below to verify your email address, earn <strong>+30 points</strong>, and qualify for the <strong>Green Verified Icon</strong>:</p>
    <div style="font-size:30px;font-weight:800;letter-spacing:8px;text-align:center;padding:16px 20px;background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;border-radius:12px;margin:18px 0;">${code}</div>
    <p style="font-size:13px;color:#65676b;margin:0 0 16px 0;">This code expires in <strong>10 minutes</strong>.</p>
    <hr style="border:none;border-top:1px solid #f0f2f5;margin:16px 0;" />
    <p style="font-size:12px;color:#8a8d91;margin:0;">PeaceTweet • connect.peacetweet@gmail.com<br/>If you did not request this code, you can safely ignore this email.</p>
  </div>`;

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || envVar.EMAIL_FROM || 'PeaceTweet <onboarding@resend.dev>',
        to: [to],
        subject,
        html,
        text,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new AppError(
        httpStatus.BAD_GATEWAY,
        `Failed sending verification email: ${errText || res.statusText}`,
      );
    }
    return 'resend';
  }

  const smtpHost = (process.env.SMTP_HOST || envVar.SMTP_HOST || 'smtp.gmail.com').trim();
  const smtpPort = Number(process.env.SMTP_PORT || envVar.SMTP_PORT || 465);
  const smtpUser = (
    process.env.SMTP_USER ||
    envVar.GMAIL_USER ||
    process.env.GMAIL_USER ||
    ''
  ).trim();
  const rawPass = (
    process.env.SMTP_PASS ||
    envVar.GMAIL_APP_PASSWORD ||
    process.env.GMAIL_APP_PASSWORD ||
    ''
  ).trim();
  const smtpPass = smtpHost.toLowerCase().includes('gmail.com')
    ? rawPass.replace(/\s+/g, '')
    : rawPass;

  if (smtpUser && smtpPass) {
    const fromHeader = (
      process.env.SMTP_FROM ||
      process.env.EMAIL_FROM ||
      envVar.EMAIL_FROM ||
      `PeaceTweet <${smtpUser}>`
    ).trim();

    const transporter = getSmtpTransporter({
      host: smtpHost,
      port: smtpPort,
      user: smtpUser,
      pass: smtpPass,
    });

    try {
      await transporter.sendMail({
        from: fromHeader,
        to,
        subject,
        text,
        html,
      });
    } catch (err: any) {
      if (err?.code === 'EAUTH' || err?.responseCode === 535) {
        throw new AppError(
          httpStatus.BAD_GATEWAY,
          'Gmail SMTP authentication failed. Please verify GMAIL_APP_PASSWORD for connect.peacetweet@gmail.com.',
        );
      }
      throw new AppError(
        httpStatus.BAD_GATEWAY,
        `Failed sending verification email via SMTP: ${err?.message || 'Unknown error'}`,
      );
    }
    return 'smtp';
  }

  if (envVar.NODE_ENV !== 'production') {
    console.info(
      `[DEV EMAIL VERIFICATION] Set GMAIL_APP_PASSWORD in .env to send from connect.peacetweet@gmail.com — OTP for ${to}: ${code}`,
    );
    return 'dev';
  }

  throw new AppError(
    httpStatus.SERVICE_UNAVAILABLE,
    'Email OTP service is not configured yet. Please verify instantly using Google Sign-In.',
  );
};

const finalizeVerifiedEmail = async (
  userId: string,
  rawEmail: string,
  method: 'otp' | 'google',
  googleSub?: string,
) => {
  const normalizedEmail = rawEmail.trim().toLowerCase();

  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, username: true, googleId: true },
  });
  if (!currentUser) {
    throw new AppError(httpStatus.NOT_FOUND, 'User not found.');
  }

  const conflictEmail = await prisma.user.findFirst({
    where: { email: normalizedEmail, NOT: { id: userId } },
    select: { id: true },
  });
  if (conflictEmail) {
    throw new AppError(
      httpStatus.CONFLICT,
      'This email address is already registered to another account.',
    );
  }

  if (googleSub) {
    const conflictGoogle = await prisma.user.findFirst({
      where: { googleId: googleSub, NOT: { id: userId } },
      select: { id: true },
    });
    if (conflictGoogle) {
      throw new AppError(
        httpStatus.CONFLICT,
        'This Google account is already linked to another PeaceTweet account.',
      );
    }
  }

  await prisma.user.update({
    where: { id: userId },
    data: {
      email: normalizedEmail,
      emailVerified: true,
      emailVerifiedAt: new Date(),
      ...(googleSub && !currentUser.googleId ? { googleId: googleSub } : {}),
    },
  });

  // Grant +50 pts for VERIFY_EMAIL (idempotent per user) & evaluate profile completion -> VERIFIED badge
  const awardRes = await pointsServices.awardTaskPoints({
    userId,
    taskCode: 'VERIFY_EMAIL',
    sourceKey: `VERIFY_EMAIL:${userId}`,
    metadata: { email: normalizedEmail, method },
  });

  await pointsServices.syncProfileCompletionTasks(userId).catch(() => {});

  await Promise.all([
    cacheService.delPattern(`user:*:${userId}*`).catch(() => {}),
    cacheService.delPattern(`user:me:${userId}`).catch(() => {}),
    cacheService.delPattern(`user:username:${currentUser.username.toLowerCase()}`).catch(() => {}),
    cacheService.delPattern(`points:*:${userId}*`).catch(() => {}),
    cacheService.delPattern('feed:*').catch(() => {}),
    cacheService.delPattern('posts:*').catch(() => {}),
  ]);

  const updatedUser = await usersServices.findById(userId);
  return {
    user: updatedUser,
    emailVerified: true,
    pointsAwarded: awardRes.pointsDelta || 0,
    alreadyAwarded: !awardRes.awarded,
    userStatus: (updatedUser as any)?.userStatus,
  };
};

export const sendEmailVerificationCode = async (userId: string, requestedEmail?: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, emailVerified: true },
  });
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, 'User not found.');
  }

  const targetEmail = (requestedEmail || user.email || '').trim().toLowerCase();
  if (
    !targetEmail ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail) ||
    targetEmail.endsWith('@social.placeholder')
  ) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Please enter a valid Gmail or email address to verify.',
    );
  }

  if (user.emailVerified && targetEmail === user.email.toLowerCase()) {
    return {
      alreadyVerified: true,
      sent: false,
      email: targetEmail,
      emailVerified: true,
    };
  }

  if (targetEmail !== user.email.toLowerCase()) {
    const existing = await prisma.user.findFirst({
      where: { email: targetEmail, NOT: { id: userId } },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(
        httpStatus.CONFLICT,
        'This email address is already registered to another account.',
      );
    }
  }

  const cooldownUntil = await cacheService.get<number>(cooldownCacheKey(userId));
  const now = Date.now();
  if (cooldownUntil && now < cooldownUntil) {
    const waitSec = Math.max(1, Math.ceil((cooldownUntil - now) / 1000));
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      `Please wait ${waitSec}s before requesting another verification code.`,
    );
  }

  const hourly = await cacheService.get<HourlyOtpWindow>(hourlyRateCacheKey(userId));
  if (hourly && now < hourly.expiresAt && hourly.count >= MAX_HOURLY_OTP_SENDS) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      'Too many verification code requests. Please try again later.',
    );
  }

  const code = crypto.randomInt(100000, 999999).toString();
  const record: CachedOtpRecord = {
    codeHash: hashOtpCode(userId, targetEmail, code),
    email: targetEmail,
    attempts: 0,
    expiresAt: now + OTP_TTL_SECONDS * 1000,
  };

  await cacheService.set(otpCacheKey(userId), record, OTP_TTL_SECONDS);
  await cacheService.set(
    cooldownCacheKey(userId),
    now + RESEND_COOLDOWN_SECONDS * 1000,
    RESEND_COOLDOWN_SECONDS,
  );

  let deliveryMode: 'resend' | 'smtp' | 'dev';
  try {
    deliveryMode = await dispatchVerificationEmail({
      to: targetEmail,
      name: user.name,
      code,
    });
  } catch (err) {
    await cacheService.del(otpCacheKey(userId)).catch(() => {});
    await cacheService.del(cooldownCacheKey(userId)).catch(() => {});
    throw err;
  }

  const activeHourly = hourly && Date.now() < hourly.expiresAt ? hourly : null;
  const hourlyExpiresAt = activeHourly
    ? activeHourly.expiresAt
    : Date.now() + HOURLY_WINDOW_SECONDS * 1000;
  const hourlyTtl = Math.max(1, Math.ceil((hourlyExpiresAt - Date.now()) / 1000));
  await cacheService
    .set(
      hourlyRateCacheKey(userId),
      {
        count: (activeHourly?.count || 0) + 1,
        expiresAt: hourlyExpiresAt,
      },
      hourlyTtl,
    )
    .catch(() => {});

  return {
    alreadyVerified: false,
    sent: true,
    email: targetEmail,
    deliveryMode,
    expiresInSeconds: OTP_TTL_SECONDS,
    cooldownSeconds: RESEND_COOLDOWN_SECONDS,
    ...(deliveryMode === 'dev' ? { devCode: code } : {}),
  };
};

export const confirmEmailVerificationCode = async (
  userId: string,
  code: string,
  requestedEmail?: string,
) => {
  const cleanCode = (code || '').trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Please enter a valid 6-digit verification code.');
  }

  const cached = await cacheService.get<CachedOtpRecord>(otpCacheKey(userId));
  if (!cached || (cached.expiresAt && Date.now() > cached.expiresAt)) {
    if (cached) {
      await cacheService.del(otpCacheKey(userId)).catch(() => {});
    }
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Verification code expired or not found. Please request a new code.',
    );
  }

  if (requestedEmail && requestedEmail.trim().toLowerCase() !== cached.email) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Email address changed. Please request a new verification code for this email.',
    );
  }

  if (cached.attempts >= MAX_OTP_ATTEMPTS) {
    await cacheService.del(otpCacheKey(userId)).catch(() => {});
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      'Too many invalid attempts. Please request a new verification code.',
    );
  }

  const candidateHash = hashOtpCode(userId, cached.email, cleanCode);
  if (!safeCompareHex(candidateHash, cached.codeHash)) {
    const nextAttempts = cached.attempts + 1;
    if (nextAttempts >= MAX_OTP_ATTEMPTS) {
      await cacheService.del(otpCacheKey(userId)).catch(() => {});
      throw new AppError(
        httpStatus.TOO_MANY_REQUESTS,
        'Too many invalid attempts. Please request a new verification code.',
      );
    }

    const remainingTtl = cached.expiresAt
      ? Math.max(1, Math.ceil((cached.expiresAt - Date.now()) / 1000))
      : OTP_TTL_SECONDS;
    await cacheService.set(
      otpCacheKey(userId),
      { ...cached, attempts: nextAttempts },
      remainingTtl,
    );
    const remainingAttempts = MAX_OTP_ATTEMPTS - nextAttempts;
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Invalid verification code. ${remainingAttempts} attempts remaining.`,
    );
  }

  await Promise.all([
    cacheService.del(otpCacheKey(userId)).catch(() => {}),
    cacheService.del(cooldownCacheKey(userId)).catch(() => {}),
  ]);

  return finalizeVerifiedEmail(userId, cached.email, 'otp');
};

export const verifyEmailWithGoogle = async (
  userId: string,
  dto: { accessToken?: string; idToken?: string; code?: string; redirectUri?: string },
) => {
  const googleProfile = await authServices.resolveGoogleProfile(dto);
  if (!googleProfile.email || !googleProfile.email_verified) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Google account did not return a verified Gmail address.',
    );
  }

  return finalizeVerifiedEmail(userId, googleProfile.email, 'google', googleProfile.sub);
};

export const emailVerificationService = {
  sendEmailVerificationCode,
  confirmEmailVerificationCode,
  verifyEmailWithGoogle,
};
