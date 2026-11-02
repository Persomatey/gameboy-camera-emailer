import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_IMAGES, decodePng, isValidEmail, sendPrints, smtpConfigured } from './mailer.js';

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const MAX_BODY_BYTES = 10 * 1024 * 1024;

// Basic abuse protection for the email endpoint: a few sends per IP per window
const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const recentSends = new Map(); // ip -> timestamps

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

function isRateLimited(ip) {
  const now = Date.now();
  const sends = (recentSends.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  recentSends.set(ip, sends);
  if (sends.length >= RATE_LIMIT) return true;
  sends.push(now);
  return false;
}

async function handleSend(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, err.status ?? 400, { error: err.message });
    return;
  }

  const { email, images } = body ?? {};
  if (!isValidEmail(email)) {
    sendJson(res, 400, { error: 'Please enter a valid email address.' });
    return;
  }
  if (!Array.isArray(images) || images.length === 0) {
    sendJson(res, 400, { error: 'There are no images to send. Decode some printer data first.' });
    return;
  }
  if (images.length > MAX_IMAGES) {
    sendJson(res, 400, { error: `You can send at most ${MAX_IMAGES} images at once.` });
    return;
  }
  const prints = images.map((image) => ({ original: decodePng(image?.original), large: decodePng(image?.large) }));
  if (prints.some((p) => !p.original || !p.large)) {
    sendJson(res, 400, { error: 'One of the images is not a valid PNG.' });
    return;
  }
  if (isRateLimited(req.socket.remoteAddress)) {
    sendJson(res, 429, { error: 'Too many emails sent. Please wait a few minutes and try again.' });
    return;
  }

  try {
    const result = await sendPrints(email, prints);
    if (!result.delivered) console.log(`SMTP not configured; saved email to ${result.savedTo}`);
    sendJson(res, 200, result);
  } catch (err) {
    console.error('Failed to send email:', err);
    sendJson(res, 502, { error: 'The email could not be sent. Please try again later.' });
  }
}

async function serveStatic(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).slice(1);
  const filePath = normalize(join(PUBLIC_DIR, relative));

  // Refuse anything that escapes the public directory (e.g. "/../server.js")
  if (!filePath.startsWith(PUBLIC_DIR.endsWith(sep) ? PUBLIC_DIR : PUBLIC_DIR + sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[extname(filePath)] ?? 'application/octet-stream',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/api/send') {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    await handleSend(req, res);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  await serveStatic(req, res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop whatever is using it, or pick another port (e.g. $env:PORT = 3001 in PowerShell).`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  console.log(`Game Boy Printer decoder running at http://localhost:${PORT}`);
  if (!smtpConfigured) {
    console.log('SMTP is not configured: emails will be saved to ./outbox instead of sent. See README.md.');
  }
});
