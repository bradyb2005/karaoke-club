# Stage display setup (KaraFun confidence monitor)

Goal: a lyrics screen facing the singers, without giving up the big screen, while all audio still comes from the MacBook.

## Decision

Use a physical display output, not screen sharing over Wi-Fi. Streaming the KaraFun window through the site would be compressed video, a bit soft and 0.2–0.5 s behind the audio, and it depends on venue Wi-Fi. A cable or wireless HDMI kit gives a sharp picture with no delay.

## Hardware

- **MacBook Air M3** with the lid open supports only **one** external display on its own (two only with the lid closed, which leaves no laptop screen for the host page).
- A **DisplayLink** USB adapter adds another display. The listing must say **DisplayLink** and mention **Mac / M1–M4** support. Plain "dual HDMI" USB-C adapters (e.g. KOZYC) just mirror one screen on a Mac.
  - Good options: **Plugable** (most recommended for Macs), **ACASIS DisplayLink** (about $86 on Amazon.ca), StarTech / Targus / j5create / Wavlink, but only models that say DisplayLink.
- To reach the stage: a long HDMI cable (up to about 15 m; longer needs an active cable) or a **wireless HDMI transmitter** kit (about $150–300, near-zero lag).

## Wiring

| Output | Connection | Shows |
| --- | --- | --- |
| Laptop screen | built in | Host page (Live Dashboard) |
| USB-C port 1 | plain USB-C → HDMI adapter | Projector: big screen (`?screen`) |
| USB-C port 2 | DisplayLink adapter → HDMI / wireless kit | Stage TV: KaraFun second-screen lyrics |
| MagSafe | charger | |

## Setup steps

1. Install **DisplayLink Manager**: https://www.synaptics.com/products/displaylink-graphics/downloads/macos
2. System Settings → Privacy & Security → **Screen Recording**: allow DisplayLink Manager (that's how DisplayLink works on Macs).
3. In KaraFun, turn on the second screen and put it on the stage TV.
4. Test all three screens together at home, then at the venue before show night.

## Backup idea (not built)

A "Stage monitor" page (`?monitor`) that receives the KaraFun window shared from the host page over WebRTC. Only worth building if a cable or wireless HDMI kit isn't possible. ubcsecure would need to allow device-to-device connections; a phone hotspot is the fallback.
