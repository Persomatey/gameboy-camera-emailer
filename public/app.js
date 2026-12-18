import { decode } from './decoder.js';
import { BAUD_RATE, createSerialConnection, serialSupported } from './serial.js';

// Grayscale RGB for shades 0 (white) .. 3 (black)
const COLORS = [
  [0xff, 0xff, 0xff],
  [0xaa, 0xaa, 0xaa],
  [0x55, 0x55, 0x55],
  [0x00, 0x00, 0x00],
];

const input = document.getElementById('input');
const status = document.getElementById('status');
const imagesEl = document.getElementById('images');

let decoded = [];

function drawImage(image, scale = 1) {
  const colors = COLORS;
  const native = document.createElement('canvas');
  native.width = image.width;
  native.height = image.height;
  const ctx = native.getContext('2d');
  const pixels = ctx.createImageData(image.width, image.height);
  image.shades.forEach((shade, i) => {
    const [r, g, b] = colors[shade];
    pixels.data.set([r, g, b, 255], i * 4);
  });
  ctx.putImageData(pixels, 0, 0);
  if (scale === 1) return native;

  const scaled = document.createElement('canvas');
  scaled.width = image.width * scale;
  scaled.height = image.height * scale;
  const sctx = scaled.getContext('2d');
  sctx.imageSmoothingEnabled = false;
  sctx.drawImage(native, 0, 0, scaled.width, scaled.height);
  return scaled;
}

function render() {
  imagesEl.replaceChildren(
    ...decoded.map((image, index) => {
      const figure = document.createElement('figure');
      const canvas = drawImage(image);
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Decoded print ${index + 1}`);

      const caption = document.createElement('figcaption');
      const label = document.createElement('span');
      label.textContent = `Image ${index + 1} · ${image.width}×${image.height}`;
      caption.append(label);

      figure.append(canvas, caption);
      return figure;
    }),
  );
}

function setStatus(message, isError = false) {
  status.className = isError ? 'error' : '';
  status.textContent = message;
}

function runDecode() {
  const text = input.value.trim();
  if (!text) {
    decoded = [];
    render();
    setStatus('Paste some emulator output first.', true);
    return;
  }

  const result = decode(text);
  decoded = result.images;
  render();

  if (!decoded.length) {
    setStatus('No image data found. Make sure you pasted the full serial output.', true);
    return;
  }

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  setStatus(
    result.mode === 'packets'
      ? `Decoded ${plural(decoded.length, 'image')} from ${plural(result.packetCount, 'packet')}.`
      : `Decoded ${plural(decoded.length, 'image')} from tile data.`,
  );

  const warnings = [];
  if (result.checksumErrors) warnings.push(`${plural(result.checksumErrors, 'packet')} failed the checksum (check your wiring).`);
  if (result.truncated) warnings.push('The paste ends mid-packet, so the last part may be missing.');
  if (warnings.length) {
    const warn = document.createElement('span');
    warn.className = 'warn';
    warn.textContent = ' ' + warnings.join(' ');
    status.append(warn);
  }
}

document.getElementById('decode').addEventListener('click', runDecode);
document.getElementById('clear').addEventListener('click', () => {
  input.value = '';
  decoded = [];
  render();
  setStatus('');
  input.focus();
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runDecode();
});

// Arduino over USB: stream its serial output into the textarea and decode it
// shortly after the data stops arriving.
const connectButton = document.getElementById('connect');
const serialStatus = document.getElementById('serial-status');
let decodeTimer;

function setSerialStatus(message, kind = '') {
  serialStatus.className = kind;
  serialStatus.textContent = message;
}

if (!serialSupported) {
  setSerialStatus('Live Arduino capture needs Chrome or Edge. You can still paste output by hand.');
} else {
  let connected = false;
  let received = 0;
  const connection = createSerialConnection({
    onText(chunk) {
      received += chunk.length;
      setSerialStatus(`Arduino connected (${BAUD_RATE} baud). Received ${received} characters.`, 'success');
      input.value += chunk;
      input.scrollTop = input.scrollHeight;
      clearTimeout(decodeTimer);
      decodeTimer = setTimeout(runDecode, 800);
    },
    onState(state, detail) {
      connected = state === 'connected';
      connectButton.textContent = connected ? 'Disconnect Arduino' : 'Connect Arduino';
      if (state === 'connected') setSerialStatus(`Arduino connected (${BAUD_RATE} baud). Print from the Game Boy and the output will appear here.`, 'success');
      else if (state === 'error') setSerialStatus(detail || 'Serial error.', 'error');
      else setSerialStatus('Arduino disconnected. Plug it in to resume.');
    },
  });
  connectButton.hidden = false;
  connectButton.addEventListener('click', () => (connected ? connection.disconnect() : connection.requestAndOpen()));
  connection.autoConnect();
  setSerialStatus('Plug in the Arduino, then click "Connect Arduino" (needed once).');
}

const emailForm = document.getElementById('email-form');
const emailInput = document.getElementById('email');
const sendButton = document.getElementById('send');
const emailStatus = document.getElementById('email-status');

function setEmailStatus(message, kind = '') {
  emailStatus.className = kind;
  emailStatus.textContent = message;
}

emailForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const email = emailInput.value.trim();
  if (!emailInput.checkValidity() || !email) {
    setEmailStatus('Please enter a valid email address.', 'error');
    emailInput.focus();
    return;
  }
  if (!decoded.length) {
    setEmailStatus('Decode some printer data first, then send it.', 'error');
    return;
  }

  // Each print is emailed at its original size and blown up 10x for viewing
  const images = decoded.map((image) => ({
    original: drawImage(image, 1).toDataURL('image/png'),
    large: drawImage(image, 10).toDataURL('image/png'),
  }));

  sendButton.disabled = true;
  setEmailStatus('Sending…');
  try {
    const response = await fetch('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, images }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      setEmailStatus(result.error || 'The email could not be sent.', 'error');
    } else if (result.delivered) {
      setEmailStatus(`Sent ${images.length === 1 ? 'your print' : `${images.length} prints`} to ${email}.`, 'success');
    } else {
      setEmailStatus('Email is not set up on this server yet, so the message was saved to its outbox folder instead of sent.', 'error');
    }
  } catch {
    setEmailStatus('Could not reach the server. Is it still running?', 'error');
  } finally {
    sendButton.disabled = false;
  }
});
