import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type MailResult =
  { status: 'SENT' } | { status: 'SKIPPED'; reason: string } | { status: 'FAILED'; error: string };

/**
 * Sends transactional email over SMTP (ZeptoMail in our setup).
 * Credentials come only from environment variables (SMTP_HOST, SMTP_USER, SMTP_PASS…).
 * If SMTP is not configured the email is skipped, not crashed.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter?: Transporter;
  private readonly from?: string;

  constructor(config: ConfigService) {
    const host = config.get<string>('SMTP_HOST');
    const user = config.get<string>('SMTP_USER');
    const pass = config.get<string>('SMTP_PASS');
    this.from = config.get<string>('MAIL_FROM');
    if (host && user && pass && this.from) {
      const port = Number(config.get<string>('SMTP_PORT') ?? 465);
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465, // 465 = SSL from the start; 587 = STARTTLS upgrade
        auth: { user, pass },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
    }
  }

  get enabled(): boolean {
    return !!this.transporter;
  }

  async send(message: MailMessage): Promise<MailResult> {
    if (!this.transporter) return { status: 'SKIPPED', reason: 'SMTP is not configured' };
    try {
      await this.transporter.sendMail({ from: this.from, ...message });
      return { status: 'SENT' };
    } catch (err) {
      const error = (err as Error).message.slice(0, 300);
      this.logger.warn(`Email to ${message.to} failed: ${error}`);
      return { status: 'FAILED', error };
    }
  }
}
