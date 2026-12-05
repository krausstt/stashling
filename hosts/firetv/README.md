# Stashling TV on a Fire TV stick

One full-screen WebView around the [Stashling TV](../../apps/tv/README.md) page, so that the
stick's remote works and sound plays without a click. It contains no logic: channels, schedule
and players are the page, served by your own box, laptop or Pi on the home network.

**Status (2026-11-15): runs on the owner's Fire TV Stick 4K (Fire OS 8.1, Amazon WebView 150).**
Measured over adb: the page loads, two players come up, channel 1 plays and the stick reports an
active media audio stream; the saved address starts it straight away on the next launch. Keys,
double-tap like and zap speed are still the owner's to try (the table below).

The first real run showed one trap: the address was typed without a port, so the stick asked
port 80, got no answer and showed a black screen, then `ERR_CONNECTION_TIMED_OUT`. The app now
adds `:8750` when no port is given (write `:80` to mean port 80), and repairs a saved address
the same way.

## Build — no Gradle

```
node hosts/firetv/build.mjs            # -> dist/firetv/stashling-tv.apk  (about 17 KB)
node hosts/firetv/build.mjs --check    # which tools were found
```

Needs an Android SDK (build-tools and one platform) and a JDK. Both are found where Android
Studio puts them (`%LOCALAPPDATA%\Android\Sdk`, `…\Android Studio\jbr`); `ANDROID_HOME` and
`JAVA_HOME` override. The steps are `aapt2` → `javac` → `d8` → `aapt add` → `zipalign` →
`apksigner`, written out in `build.mjs`. The launcher banner (a yellow television with a test
card, "STASHLING TV") and the icon are drawn by the script with anti-aliased distance functions,
at the density the stick shows them (xhdpi: banner 320x180, icon 96; larger copies for xxhdpi
and up), so the repository has no binary. `node hosts/firetv/build.mjs --art` writes only the
pictures to `dist/firetv/` to look at. `dist/` is gitignored.

The APK is built **debuggable**, so the page inside can be inspected from the laptop while it
runs on the stick: `chrome://inspect` in Chrome (with the stick connected by `adb connect`), or

```
adb shell pidof dev.stashling.tv
adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>
# then http://127.0.0.1:9333/json lists the page and its DevTools socket
```

Screenshots of the TV: `adb exec-out screencap -p > tv.png`.

The debug signing key is created once at `~/.stashling/firetv-debug.keystore` and reused, so a
new build installs over the old one. It is **not** in the repository. Lose it and the stick
needs an uninstall first (`adb uninstall dev.stashling.tv`).

## First run

1. **Serve the page on the home network** from the machine that has the box data:

   ```
   node apps/tv/server.mjs --data <box dir> --host 0.0.0.0 --allow-host <this machine's LAN address>
   ```

   Check from another device: `http://<address>:8750/`. Windows will ask to allow Node through
   the firewall (private networks only).
2. **On the stick:** Settings → My Fire TV → About → click the device name seven times
   (developer options) → Developer options → **ADB debugging: on**. Settings → My Fire TV →
   About → Network shows the stick's IP address.
3. **Install** (the stick shows a "allow debugging?" prompt on the TV the first time — accept):

   ```
   adb connect <stick address>:5555
   adb install -r dist/firetv/stashling-tv.apk
   ```

4. **Start** "Stashling TV" from the stick's apps. It asks for the address from step 1: the IP
   alone is enough (`192.168.1.20` becomes `http://192.168.1.20:8750/`). **Adresse merken**
   (ticked by default) keeps it and switches straight on at the next start; unticked, the
   address is used this once. Hold the **menu key (≡)** about two seconds to change it later.
   Start the server before the app: an address that does not answer brings the dialog back
   with the error, after the WebView's own timeout (about a minute).

## What to check on the first run (page load and autoplay verified 2026-11-15; the rest not yet)

| Check | If it fails |
|---|---|
| The page loads | The dialog comes back with the error. Address, firewall, `--allow-host` (a 421 means the Host check). |
| Video plays **with sound** without a key press | `setMediaPlaybackRequiresUserGesture(false)` and `?autostart=1` are meant to do this. If it starts muted or not at all, press OK once and note it. |
| ▲▼ zap, ◀▶, OK, Play/Pause, Menu, Back | Every key goes through `dispatchKeyEvent` → `window.stashlingKey(name)`. A dead key: `adb logcat` while pressing it, read the key code, add it to `nameOf` in `MainActivity.java`. |
| OK twice quickly shows a heart (like) | The wrapper passes each press; the page counts two within 0.35 s. Too slow on this remote: add `?tap=500` to the address (hold ≡ to change it). |
| A zap takes about a second | The stick keeps two players (`?players=2`). Too slow or the app dies: put `?players=1` in the address (no preloading). Smooth and plenty of memory: `?players=3`. |
| Error 153 on screen | YouTube got no referrer. The page must be loaded over http(s) from the server, not from a file. |
| Old Fire OS (5/6) | Its system WebView may be too old for the page (ES modules). Not tried. The Silk browser on the stick is the fallback: open the address there. |

## Design notes

- `web.setFocusable(false)`: keys stay with the activity. A focused WebView eats the D-pad for
  its own focus navigation before the page sees it.
- Back is offered to the page first (it closes the guide). Unhandled, the first press warns and
  the second within two seconds leaves.
- Top-level navigation never leaves the configured host; the players are frames and unaffected.
- `usesCleartextTraffic`: the page is plain http on the home network. There is nothing to
  encrypt it with there; do not point the app at an address on the internet.
- minSdk 22 (Fire OS 5), target 34. No Google or Amazon libraries.

The remote's keys and what they do are in [apps/tv/README.md](../../apps/tv/README.md#keys).
