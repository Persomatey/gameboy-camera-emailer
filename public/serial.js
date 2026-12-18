// Reads the Arduino's serial output with the browser's Web Serial API (Chrome,
// Edge, Opera), so nothing needs installing on the computer beyond the board's
// USB driver. After the one-time "Connect Arduino" permission prompt, the page
// reconnects by itself whenever a previously allowed board is plugged in.

export const BAUD_RATE = 115200; // the arduino-gameboy-printer-emulator default

export const serialSupported = 'serial' in navigator;

/**
 * @param {{ onText(chunk: string): void, onState(state: 'connected'|'disconnected'|'error', detail?: string): void }} handlers
 */
export function createSerialConnection({ onText, onState }) {
  let port = null;
  let reader = null;

  async function readLoop(openedPort) {
    const decoder = new TextDecoder();
    try {
      while (openedPort.readable) {
        reader = openedPort.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) onText(decoder.decode(value, { stream: true }));
          }
        } finally {
          reader.releaseLock();
          reader = null;
        }
      }
    } catch (err) {
      // Unplugging the board mid-read lands here
      if (port === openedPort) onState('error', err.message);
    }
    await close(openedPort);
  }

  async function close(target) {
    if (port === target) port = null;
    try {
      await target.close();
    } catch {
      // already closed or gone
    }
    onState('disconnected');
  }

  async function open(target) {
    if (port) return;
    try {
      await target.open({ baudRate: BAUD_RATE });
    } catch (err) {
      onState('error', err.name === 'InvalidStateError' ? 'The port is already open in another tab.' : `Could not open the port: ${err.message}`);
      return;
    }
    port = target;
    onState('connected');
    readLoop(target);
  }

  return {
    /** Must be called from a click: asks the user to pick the Arduino. */
    async requestAndOpen() {
      try {
        await open(await navigator.serial.requestPort());
      } catch (err) {
        if (err.name !== 'NotFoundError') onState('error', err.message); // NotFoundError = dialog cancelled
      }
    },
    /** Open a previously allowed board if one is plugged in, and watch for plug-in events. */
    async autoConnect() {
      const [known] = await navigator.serial.getPorts();
      if (known) open(known);
      navigator.serial.addEventListener('connect', (e) => open(e.target));
      navigator.serial.addEventListener('disconnect', () => {
        if (reader) reader.cancel().catch(() => {});
      });
    },
    async disconnect() {
      if (!port) return;
      const target = port;
      port = null;
      if (reader) await reader.cancel().catch(() => {});
      await target.close().catch(() => {});
      onState('disconnected');
    },
  };
}
