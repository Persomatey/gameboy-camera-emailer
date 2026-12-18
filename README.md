# gameboy-camera-emailer

Paste the serial output from a Game Boy Printer emulator (such as
[arduino-gameboy-printer-emulator](https://github.com/mofosyne/arduino-gameboy-printer-emulator)),
see the printed images in your browser, and email them to yourself.

## Running

Requires Node 22 or newer.

```bash
npm install
npm start
```

Then open http://localhost:3000. Set `PORT` to use a different port.

## Capturing from an Arduino

The page reads the Arduino's USB serial output directly, so **no Arduino
libraries or drivers are needed on the computer running this app** (the browser
does the serial reading). Use Chrome, Edge or Opera; Firefox and Safari don't
support Web Serial.

1. Plug in the Arduino and open http://localhost:3000.
2. Click **Connect Arduino** and pick the board's port. This is needed once
   per browser; afterwards the page reconnects automatically whenever the
   board is plugged in while the page is open.
3. Print from the Game Boy. The output streams into the "Emulator output"
   field and is decoded about 0.8 s after the data stops.

The port opens at 115200 baud, the default of the emulator sketch. Only one
program can hold the port at a time, so close the Arduino IDE's Serial Monitor
first.

### One-time Arduino setup (flashing the board)

The board itself still needs the emulator sketch uploaded once, which is the
only step that needs the Arduino IDE:

1. Install the [Arduino IDE](https://www.arduino.cc/en/software).
2. Download
   [arduino-gameboy-printer-emulator](https://github.com/mofosyne/arduino-gameboy-printer-emulator)
   and open `GameBoyPrinterEmulator/GameBoyPrinterEmulator.ino`
   (use its "raw packet" capture output, not the tile mode).
3. Select your board and port, then Upload.

## Email setup

To actually send email, copy `.env.example` to `.env` and fill in your SMTP
provider's details (host, port, username, password). `npm start` loads `.env`
automatically. For Gmail, use `smtp.gmail.com`, port 587, and an
[app password](https://support.google.com/accounts/answer/185833) rather than
your normal password.

Without `SMTP_HOST`, nothing is sent: each email is saved as an `.eml` file in
`outbox/` so you can open it in a mail client and check what it looks like.

The send endpoint accepts one recipient and up to 20 PNG images per request,
and allows 5 sends per IP address every 10 minutes.

## How it works

- `server.js` serves `public/` and handles `POST /api/send`.
- `mailer.js` validates the request and sends the email with Nodemailer, with
  each print attached as a PNG at original size and enlarged 10x (the 10x
  version is also shown in the email body).
- `public/decoder.js` decodes the pasted text: it parses printer packets
  (`88 33 …`), undoes RLE compression, applies each print's palette, and splits
  the stream into separate images at the end of each print. Older tile-mode
  output (one 16-byte tile per line) is also accepted.
- `public/app.js` draws the images in grayscale and sends them to the email
  address entered at the bottom.
