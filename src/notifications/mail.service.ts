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

const ZEPTOMAIL_API_URL = 'https://api.zeptomail.com/v1.1/email';

/**
 * Sends transactional email through ZeptoMail, in one of two ways:
 *  - MAIL_TRANSPORT=smtp (default): classic SMTP on port 465/587.
 *  - MAIL_TRANSPORT=zeptomail-api: an HTTPS request on port 443. Use this on
 *    hosts that block SMTP ports (e.g. Render's free plan).
 * The same ZeptoMail key works for both (SMTP_PASS, or ZEPTOMAIL_TOKEN if set).
 * If email is not configured, messages are skipped, never crashed.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly mode: 'smtp' | 'zeptomail-api' | 'off';
  private readonly from?: string;
  private transporter?: Transporter;
  private apiToken?: string;

  constructor(config: ConfigService) {
    this.from = config.get<string>('MAIL_FROM');
    const wanted = config.get<string>('MAIL_TRANSPORT') ?? 'smtp';

    if (wanted === 'zeptomail-api') {
      this.apiToken = config.get<string>('ZEPTOMAIL_TOKEN') || config.get<string>('SMTP_PASS');
      this.mode = this.apiToken && this.from ? 'zeptomail-api' : 'off';
      return;
    }

    const host = config.get<string>('SMTP_HOST');
    const user = config.get<string>('SMTP_USER');
    const pass = config.get<string>('SMTP_PASS');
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
      this.mode = 'smtp';
    } else {
      this.mode = 'off';
    }
  }

  get enabled(): boolean {
    return this.mode !== 'off';
  }

  async send(message: MailMessage): Promise<MailResult> {
    if (this.mode === 'off') return { status: 'SKIPPED', reason: 'Email is not configured' };
    return this.mode === 'zeptomail-api' ? this.sendViaApi(message) : this.sendViaSmtp(message);
  }

  private async sendViaSmtp(message: MailMessage): Promise<MailResult> {
    try {
      await this.transporter!.sendMail({ from: this.from, ...message });
      return { status: 'SENT' };
    } catch (err) {
      return this.failed(message.to, (err as Error).message);
    }
  }

  /** ZeptoMail's HTTPS API: https://www.zoho.com/zeptomail/help/api/email-sending.html */
  private async sendViaApi(message: MailMessage): Promise<MailResult> {
    try {
      const res = await fetch(ZEPTOMAIL_API_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Zoho-enczapikey ${this.apiToken}`,
        },
        body: JSON.stringify({
          from: parseAddress(this.from!),
          to: [{ email_address: { address: message.to } }],
          subject: message.subject,
          textbody: message.text,
          htmlbody: message.html,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return { status: 'SENT' };
      const body = await res.text().catch(() => '');
      return this.failed(message.to, `ZeptoMail ${res.status}: ${body}`);
    } catch (err) {
      return this.failed(message.to, (err as Error).message);
    }
  }

  private failed(to: string, reason: string): MailResult {
    const error = reason.slice(0, 300);
    this.logger.warn(`Email to ${to} failed: ${error}`);
    return { status: 'FAILED', error };
  }
}

/** "PaySplit <noreply@talentnation.ai>" -> { name: "PaySplit", address: "noreply@talentnation.ai" } */
export function parseAddress(value: string): { address: string; name?: string } {
  const match = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(value);
  if (!match) return { address: value.trim() };
  const name = match[1].replace(/^"|"$/g, '');
  return name ? { name, address: match[2] } : { address: match[2] };
}
