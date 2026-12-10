/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

package dev.stashling.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;

/**
 * Stashling TV for a Fire TV stick: one full-screen WebView on the Stashling TV page that your
 * own box (or laptop, or Pi) serves on the home network, and a remote that reaches it.
 *
 * It holds no logic of its own. Channels, schedule and players are the page (apps/tv); this is
 * the television set around it:
 *
 *   - THE REMOTE. A WebView hands a D-pad to the page unreliably (it first tries to move focus),
 *     so every remote key is caught here and passed to `window.stashlingKey(name)`.
 *   - SOUND WITHOUT A CLICK. A browser wants a key press before a video may play with sound; a
 *     television does not. `?autostart=1` plus setMediaPlaybackRequiresUserGesture(false).
 *   - ONE SETTING: the address of the page. Asked on first start, and again by holding the
 *     menu key or when the page cannot be reached. "Adresse merken" keeps it for the next
 *     start; unticked, it is used this once and asked again next time.
 *
 * A debug build (the only kind build.mjs makes) lets Chrome DevTools inspect the page over adb:
 * chrome://inspect on the laptop, or `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`.
 *
 * It stays on the address you gave it: a link to anywhere else is not followed.
 */
public class MainActivity extends Activity {
  private static final String PREFS = "stashling-tv";
  private WebView web;
  private SharedPreferences prefs;
  private boolean asking = false;
  private long lastBack = 0;
  private boolean holding = false;     // ◀ ▶ ⏪ ⏩ held long enough to repeat: scrubbing
  /** The address on screen now; saved in prefs only when "Adresse merken" was ticked. */
  private String current = null;

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);

    web = new WebView(this);
    web.setBackgroundColor(Color.BLACK);
    web.setFocusable(false);            // keys stay with the activity, see dispatchKeyEvent
    web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setUseWideViewPort(true);
    s.setLoadWithOverviewMode(true);
    web.setWebViewClient(new WebViewClient() {
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        // Top-level navigation only ever stays on the configured host. (Frames are the players.)
        if (!request.isForMainFrame()) return false;
        String home = current == null ? null : Uri.parse(current).getHost();
        String host = request.getUrl().getHost();
        return home == null || host == null || !home.equalsIgnoreCase(host);
      }

      @Override
      public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) askUrl("Nicht erreichbar: " + error.getDescription());
      }
    });
    setContentView(web);

    String url = prefs.getString("url", null);
    if (url == null) askUrl(null); else load(normalize(url));
  }

  /**
   * "192.168.1.20" means http://192.168.1.20:8750/. Without a port the stick would ask port 80,
   * where the laptop answers nothing: a black screen and, a minute later, ERR_CONNECTION_TIMED_OUT
   * (seen on the first real stick). Port 80 has to be written out (":80") to be meant.
   */
  static String normalize(String raw) {
    String url = raw.trim();
    if (!url.startsWith("http://") && !url.startsWith("https://")) url = "http://" + url;
    Uri u = Uri.parse(url);
    if (u.getPort() == -1 && "http".equals(u.getScheme()) && u.getEncodedAuthority() != null) {
      url = u.buildUpon().encodedAuthority(u.getEncodedAuthority() + ":8750").build().toString();
    }
    return url;
  }

  private void load(String url) {
    current = url;
    String sep = url.contains("?") ? "&" : "?";
    web.loadUrl(url.contains("autostart=") ? url : url + sep + "autostart=1");
  }

  /** The one setting. `problem` says why it is being asked again, or null on first start. */
  private void askUrl(String problem) {
    if (asking || isFinishing()) return;
    asking = true;
    final EditText input = new EditText(this);
    input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    input.setSingleLine(true);
    String saved = prefs.getString("url", null);
    input.setText(current != null ? current : saved != null ? saved : "http://192.168.");
    input.setSelection(input.getText().length());
    final CheckBox remember = new CheckBox(this);
    remember.setText("Adresse merken (beim nächsten Start direkt einschalten)");
    remember.setChecked(saved != null || current == null);
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    int pad = (int) (20 * getResources().getDisplayMetrics().density);
    box.setPadding(pad, 0, pad, 0);
    box.addView(input);
    box.addView(remember);
    new AlertDialog.Builder(this)
        .setTitle("Stashling TV: Adresse")
        .setMessage((problem == null ? "" : problem + "\n\n")
            + "Wo läuft Stashling TV in deinem Heimnetz? Zum Beispiel 192.168.1.20 (Port 8750 wird ergänzt)")
        .setView(box)
        .setPositiveButton("Einschalten", (d, w) -> {
          String url = normalize(input.getText().toString());
          if (remember.isChecked()) prefs.edit().putString("url", url).apply();
          else prefs.edit().remove("url").apply();
          asking = false;
          load(url);
        })
        .setNegativeButton("Abbrechen", (d, w) -> asking = false)
        .setOnCancelListener(d -> asking = false)
        .show();
  }

  private static String nameOf(int code) {
    switch (code) {
      case KeyEvent.KEYCODE_DPAD_UP: case KeyEvent.KEYCODE_CHANNEL_UP: case KeyEvent.KEYCODE_PAGE_UP: return "up";
      case KeyEvent.KEYCODE_DPAD_DOWN: case KeyEvent.KEYCODE_CHANNEL_DOWN: case KeyEvent.KEYCODE_PAGE_DOWN: return "down";
      case KeyEvent.KEYCODE_DPAD_LEFT: return "left";
      case KeyEvent.KEYCODE_DPAD_RIGHT: return "right";
      case KeyEvent.KEYCODE_DPAD_CENTER: case KeyEvent.KEYCODE_ENTER: case KeyEvent.KEYCODE_NUMPAD_ENTER: return "ok";
      case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: case KeyEvent.KEYCODE_MEDIA_PLAY: case KeyEvent.KEYCODE_MEDIA_PAUSE: return "playpause";
      case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: case KeyEvent.KEYCODE_MEDIA_NEXT: return "ff";
      case KeyEvent.KEYCODE_MEDIA_REWIND: case KeyEvent.KEYCODE_MEDIA_PREVIOUS: return "rw";
      case KeyEvent.KEYCODE_MENU: case KeyEvent.KEYCODE_GUIDE: case KeyEvent.KEYCODE_INFO: return "menu";
      case KeyEvent.KEYCODE_BACK: return "back";
      default:
        if (code >= KeyEvent.KEYCODE_0 && code <= KeyEvent.KEYCODE_9) return "digit" + (code - KeyEvent.KEYCODE_0);
        return null;
    }
  }

  @Override
  public boolean dispatchKeyEvent(KeyEvent event) {
    if (asking) return super.dispatchKeyEvent(event);
    final String name = nameOf(event.getKeyCode());
    if (name == null) return super.dispatchKeyEvent(event);
    // ◀ ▶ ⏪ ⏩ act when let go: held, they scrub. A press sends its name on release; a hold sends
    // scrub-<name> with every key repeat and scrub-end on release.
    if (name.equals("left") || name.equals("right") || name.equals("ff") || name.equals("rw")) {
      if (event.getAction() == KeyEvent.ACTION_DOWN) {
        if (event.getRepeatCount() == 0) holding = false;
        else { holding = true; send("scrub-" + name); }
      } else if (event.getAction() == KeyEvent.ACTION_UP) {
        send(holding ? "scrub-end" : name);
        holding = false;
      }
      return true;
    }
    if (event.getAction() != KeyEvent.ACTION_DOWN) return true;
    if (event.getKeyCode() == KeyEvent.KEYCODE_MENU && event.getRepeatCount() > 0) {
      if (event.getRepeatCount() == 8) askUrl(null);       // held: the address setting
      return true;
    }
    // Held up/down zaps on; every other key acts once per press.
    if (event.getRepeatCount() > 0 && !(name.equals("up") || name.equals("down"))) return true;
    web.evaluateJavascript("(window.stashlingKey ? window.stashlingKey('" + name + "') : false)", result -> {
      if (name.equals("back") && !"true".equals(result)) backUnhandled();
    });
    return true;
  }

  /** A key name to the page; names are this file's own constants, never input. */
  private void send(String name) {
    web.evaluateJavascript("(window.stashlingKey ? window.stashlingKey('" + name + "') : false)", null);
  }

  /** Back with nothing to close on the page: once warns, twice within two seconds leaves. */
  private void backUnhandled() {
    long now = System.currentTimeMillis();
    if (now - lastBack < 2000) { finish(); return; }
    lastBack = now;
    Toast.makeText(this, "Noch einmal Zurück zum Ausschalten", Toast.LENGTH_SHORT).show();
  }

  @Override
  protected void onPause() {
    super.onPause();
    web.onPause();                      // stops the video when the set is left for the home screen
  }

  @Override
  protected void onResume() {
    super.onResume();
    web.onResume();
  }

  @Override
  protected void onDestroy() {
    web.destroy();
    super.onDestroy();
  }
}
