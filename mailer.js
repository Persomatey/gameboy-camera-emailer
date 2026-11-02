import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';

const OUTBOX_DIR = new URL('./outbox/', import.meta.url);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const MAX_IMAGES = 20;

// Without SMTP settings, emails are written to ./outbox as .eml files instead of
// being sent, so the whole flow can be tried out locally.
export const smtpConfigured = Boolean(process.env.SMTP_HOST);

const transport = smtpConfigured
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });

const FROM = process.env.MAIL_FROM || process.env.SMTP_USER || 'Game Boy Printer <gameboy-printer@localhost>';

/** A single plain address: no display names, lists or line breaks. */
export function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[a-z]{2,}$/i.test(email);
}

/** Decode a base64 PNG (optionally a data URL) and check it really is a PNG. */
export function decodePng(value) {
  if (typeof value !== 'string') return null;
  const buffer = Buffer.from(value.replace(/^data:image\/png;base64,/, ''), 'base64');
  return buffer.subarray(0, 8).equals(PNG_SIGNATURE) ? buffer : null;
}

/** Email the given PNG buffers to one recipient. */
/**
 * Email prints to one recipient. Each print is { original, large }: PNG buffers
 * at 1x and 10x. Both are attached; the 10x one is also shown in the body.
 */
export async function sendPrints(email, prints) {
  const attachments = prints.flatMap(({ original, large }, i) => [
    {
      filename: `gameboy-print-${i + 1}.png`,
      content: original,
      contentType: 'image/png',
    },
    {
      filename: `gameboy-print-${i + 1}@10x.png`,
      content: large,
      contentType: 'image/png',
      cid: `print-${i + 1}@gameboy-printer`,
    },
  ]);
  const inline = attachments.filter((a) => a.cid);
  const count = prints.length === 1 ? 'Your Game Boy print' : `Your ${prints.length} Game Boy prints`;
  const verb = prints.length === 1 ? 'is' : 'are';

  const info = await transport.sendMail({
    from: FROM,
    to: { name: '', address: email },
    subject: count,
    text: `${count} ${verb} attached, at original size and enlarged 10x.`,
    html: [
      `<p>${count} ${verb} attached, at original size and enlarged 10x.</p>`,
      ...inline.map((a) => `<p><img src="cid:${a.cid}" alt="${a.filename}" style="max-width: 100%; height: auto;"></p>`),
    ].join('\n'),
    attachments,
  });

  if (smtpConfigured) return { delivered: true };

  await mkdir(OUTBOX_DIR, { recursive: true });
  const file = new URL(`${new Date().toISOString().replace(/[:.]/g, '-')}.eml`, OUTBOX_DIR);
  await writeFile(file, info.message);
  return { delivered: false, savedTo: fileURLToPath(file) };
}
