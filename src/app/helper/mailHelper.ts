import nodemailer, { Transporter } from 'nodemailer';
import { envVar } from '../config/env';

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

export async function dispatchSupportEmail(params: {
  to?: string;
  replyTo?: string;
  subject: string;
  text: string;
}): Promise<{ sent: boolean; mode: 'resend' | 'smtp' | 'none' }> {
  const toAddress = (
    params.to ||
    process.env.SUPPORT_EMAIL ||
    envVar.GMAIL_USER ||
    'connect.peacetweet@gmail.com'
  ).trim();

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from:
            process.env.EMAIL_FROM ||
            envVar.EMAIL_FROM ||
            'PeaceTweet <onboarding@resend.dev>',
          to: [toAddress],
          ...(params.replyTo ? { reply_to: params.replyTo } : {}),
          subject: params.subject,
          text: params.text,
        }),
      });
      if (res.ok) {
        return { sent: true, mode: 'resend' };
      }
    } catch {}
  }

  const smtpHost = (
    process.env.SMTP_HOST ||
    envVar.SMTP_HOST ||
    'smtp.gmail.com'
  ).trim();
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

    try {
      const transporter = getSmtpTransporter({
        host: smtpHost,
        port: smtpPort,
        user: smtpUser,
        pass: smtpPass,
      });

      await transporter.sendMail({
        from: fromHeader,
        to: toAddress,
        ...(params.replyTo ? { replyTo: params.replyTo } : {}),
        subject: params.subject,
        text: params.text,
      });
      return { sent: true, mode: 'smtp' };
    } catch (err: any) {
      console.warn('Support SMTP dispatch failed:', err?.message);
    }
  }

  return { sent: false, mode: 'none' };
}
