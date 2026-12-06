package com.caulky.captura;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

public class MainActivity extends Activity {

    private static final int ACCENT = Color.parseColor("#0F766E");
    private static final int OK = Color.parseColor("#15803D");
    private static final int BAD = Color.parseColor("#B91C1C");
    private static final int MUTED = Color.parseColor("#6B7280");

    /** Palabras que suelen aparecer en el paquete de apps de bancos y pagos: se marcan solas la primera vez. */
    private static final String[] MONEY_HINTS = {
            "bank", "banco", "bbva", "santander", "caixa", "imagin", "ingdirect", "sabadell", "bankinter",
            "openbank", "revolut", "n26", "wallet", "bizum", "paypal", "unicaja", "kutxa", "abanca",
            "ibercaja", "cajamar", "cajarural", "ruralvia", "laboral", "evobanco", "myinvestor",
            "transferwise", "traderepublic", "deutsche", "pibank", "selfbank", "bunq", "vivid"
    };

    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout content;
    private List<JSONObject> records = new ArrayList<>();
    private Set<String> selection = new HashSet<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.WHITE);
        scroll.setFillViewport(true);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int p = dp(16);
        content.setPadding(p, p, p, p);
        scroll.addView(content);
        setContentView(scroll);

        // Respetar barra de estado y de navegación (Android 15+ dibuja de borde a borde)
        scroll.setOnApplyWindowInsetsListener((v, insets) -> {
            int top, bottom;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars());
                top = i.top;
                bottom = i.bottom;
            } else {
                top = insets.getSystemWindowInsetTop();
                bottom = insets.getSystemWindowInsetBottom();
            }
            v.setPadding(0, top, 0, bottom);
            return insets;
        });
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                int f = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(f, f);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (hasListenerAccess()) {
            // Por si Android lo había soltado (p. ej. tras actualizar la app)
            NotificationListenerService.requestRebind(new ComponentName(this, CaptureService.class));
        }
        reload();
    }

    private void reload() {
        new Thread(() -> {
            List<JSONObject> all = CaptureStore.readAll(this);
            ui.post(() -> {
                records = all;
                Set<String> saved = CaptureStore.selection(this);
                selection = saved != null ? saved : suggestedSelection(all);
                render();
            });
        }).start();
    }

    // ── Pantalla ───────────────────────────────────────────────────────────────

    private void render() {
        content.removeAllViews();

        TextView title = text("Captura de notificaciones", 22, Color.BLACK);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        content.addView(title);
        TextView intro = text("Va apuntando el texto de las notificaciones que llegan al móvil. No crea movimientos "
                + "ni manda nada a ningún sitio: todo se queda en el móvil hasta que tú lo copies.", 14, MUTED);
        intro.setPadding(0, dp(4), 0, dp(12));
        content.addView(intro);

        // 1. Permiso
        boolean access = hasListenerAccess();
        LinearLayout c1 = card();
        c1.addView(status("Acceso a las notificaciones", access));
        if (!access) {
            c1.addView(hint("Pulsa el botón y activa «" + getString(R.string.app_name) + "». Si Android no te deja "
                    + "(sale gris o dice «ajuste restringido»), abre los ajustes de la app, pulsa ⋮ arriba a la "
                    + "derecha → «Permitir ajustes restringidos» y vuelve a intentarlo."));
            c1.addView(button("Dar acceso", true, v -> openListenerSettings()));
            c1.addView(button("Abrir ajustes de la app", false, v -> openAppDetails()));
        }
        content.addView(c1);

        // 2. Batería
        boolean battery = ignoresBatteryOptimizations();
        LinearLayout c2 = card();
        c2.addView(status("Sin restricciones de batería", battery));
        if (!battery) {
            c2.addView(hint("Recomendado, para que el sistema no la cierre (sobre todo en Xiaomi y Samsung)."));
            c2.addView(button("Quitar restricción de batería", false, v -> requestBatteryExemption()));
        }
        content.addView(c2);

        // 3. Resumen
        Map<String, Integer> counts = new LinkedHashMap<>();
        Map<String, String> labels = new LinkedHashMap<>();
        for (JSONObject r : records) {
            String pkg = r.optString("paquete");
            counts.put(pkg, counts.getOrDefault(pkg, 0) + 1);
            labels.put(pkg, r.optString("app", pkg));
        }
        int selectedCount = 0;
        for (JSONObject r : records) if (selection.contains(r.optString("paquete"))) selectedCount++;

        LinearLayout c3 = card();
        String since = CaptureStore.prefs(this).getString(CaptureStore.KEY_CONNECTED, null);
        c3.addView(text(records.size() + " notificaciones de " + counts.size() + " apps", 16, Color.BLACK));
        if (since != null) c3.addView(text("Escuchando desde " + pretty(since), 13, MUTED));
        if (!records.isEmpty()) {
            c3.addView(text("Última: " + pretty(records.get(records.size() - 1).optString("hora")), 13, MUTED));
        }
        content.addView(c3);

        // 4. Apps
        content.addView(section("Apps que se incluyen al copiar"));
        content.addView(hint("Marca bancos, Google Wallet, Bizum, PayPal… y desmarca lo personal (WhatsApp, correo…). "
                + "Se apuntan todas igualmente; esto solo decide qué sale al copiar."));
        if (counts.isEmpty()) {
            content.addView(hint("Todavía no ha llegado ninguna notificación."));
        } else {
            List<String> pkgs = new ArrayList<>(counts.keySet());
            Collections.sort(pkgs, (a, b) -> counts.get(b) - counts.get(a));
            for (String pkg : pkgs) {
                CheckBox cb = new CheckBox(this);
                cb.setText(labels.get(pkg) + "  ·  " + counts.get(pkg) + "\n" + pkg);
                cb.setTextSize(14);
                cb.setChecked(selection.contains(pkg));
                cb.setPadding(dp(4), dp(6), 0, dp(6));
                cb.setOnCheckedChangeListener((b, checked) -> {
                    if (checked) selection.add(pkg); else selection.remove(pkg);
                    CaptureStore.saveSelection(this, selection);
                    render();
                });
                content.addView(cb);
            }
        }

        // 5. Acciones
        content.addView(section("Exportar"));
        content.addView(hint(selectedCount + " notificaciones de las apps marcadas."));
        content.addView(button("Copiar log", true, v -> copyLog()));
        if (Build.VERSION.SDK_INT >= 29) {
            content.addView(button("Guardar en Descargas", false, v -> saveToDownloads()));
        }
        content.addView(button("Borrar todo", false, v -> confirmClear()));

        // 6. Últimas
        content.addView(section("Últimas de las apps marcadas"));
        int shown = 0;
        for (int i = records.size() - 1; i >= 0 && shown < 20; i--) {
            JSONObject r = records.get(i);
            if (!selection.contains(r.optString("paquete"))) continue;
            shown++;
            LinearLayout c = card();
            c.addView(text(pretty(r.optString("hora")) + "  ·  " + r.optString("app"), 12, MUTED));
            String t = r.optString("titulo");
            if (!t.isEmpty()) {
                TextView tv = text(t, 14, Color.BLACK);
                tv.setTypeface(Typeface.DEFAULT_BOLD);
                c.addView(tv);
            }
            String body = r.optString("texto_largo", r.optString("texto"));
            if (!body.isEmpty()) c.addView(text(body, 14, Color.DKGRAY));
            content.addView(c);
        }
        if (shown == 0) content.addView(hint("Nada todavía."));
    }

    // ── Exportar ───────────────────────────────────────────────────────────────

    private String buildExport() {
        StringBuilder sb = new StringBuilder();
        try {
            JSONObject h = new JSONObject();
            h.put("captura", "Caulky captura de notificaciones");
            h.put("version_formato", 1);
            h.put("exportado", CaptureStore.now());
            h.put("dispositivo", Build.MANUFACTURER + " " + Build.MODEL);
            h.put("android", Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ")");
            String since = CaptureStore.prefs(this).getString(CaptureStore.KEY_CONNECTED, null);
            String lost = CaptureStore.prefs(this).getString(CaptureStore.KEY_DISCONNECTED, null);
            if (since != null) h.put("escuchando_desde", since);
            if (lost != null) h.put("ultima_desconexion", lost);
            h.put("apps", new org.json.JSONArray(new ArrayList<>(selection)));
            sb.append(h).append('\n');
        } catch (Exception ignored) {
        }
        for (JSONObject r : records) {
            if (selection.contains(r.optString("paquete"))) sb.append(r).append('\n');
        }
        return sb.toString();
    }

    private void copyLog() {
        String data = buildExport();
        if (data.length() > 800_000) {
            toast("Es demasiado grande para el portapapeles. Usa «Guardar en Descargas» o desmarca apps.");
            return;
        }
        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        ClipData clip = ClipData.newPlainText("Log de notificaciones", data);
        if (Build.VERSION.SDK_INT >= 33) {
            // Que Android no enseñe el contenido en la vista previa del portapapeles
            PersistableBundle extras = new PersistableBundle();
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
            clip.getDescription().setExtras(extras);
        }
        cm.setPrimaryClip(clip);
        toast("Copiado (" + (data.length() / 1024 + 1) + " KB)");
    }

    private void saveToDownloads() {
        if (Build.VERSION.SDK_INT < 29) return;
        String name = "notificaciones_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT).format(new Date()) + ".txt";
        ContentValues cv = new ContentValues();
        cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
        cv.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
        cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        ContentResolver cr = getContentResolver();
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
        if (uri == null) {
            toast("No se pudo crear el fichero");
            return;
        }
        try (OutputStream os = cr.openOutputStream(uri)) {
            if (os == null) throw new IllegalStateException();
            os.write(buildExport().getBytes(StandardCharsets.UTF_8));
            toast("Guardado en Descargas: " + name);
        } catch (Exception e) {
            toast("No se pudo guardar: " + e.getMessage());
        }
    }

    private void confirmClear() {
        new AlertDialog.Builder(this)
                .setTitle("¿Borrar todo?")
                .setMessage("Se borran las " + records.size() + " notificaciones apuntadas. No se puede deshacer.")
                .setNegativeButton("Cancelar", null)
                .setPositiveButton("Borrar", (d, w) -> {
                    CaptureStore.clear(this);
                    reload();
                })
                .show();
    }

    // ── Permisos ───────────────────────────────────────────────────────────────

    private boolean hasListenerAccess() {
        String flat = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        if (TextUtils.isEmpty(flat)) return false;
        String me = new ComponentName(this, CaptureService.class).flattenToString();
        for (String s : flat.split(":")) if (s.equals(me)) return true;
        return false;
    }

    private void openListenerSettings() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
                i.putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                        new ComponentName(this, CaptureService.class).flattenToString());
                startActivity(i);
                return;
            }
        } catch (Exception ignored) {
        }
        startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
    }

    private void openAppDetails() {
        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
    }

    private boolean ignoresBatteryOptimizations() {
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    private void requestBatteryExemption() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    private static Set<String> suggestedSelection(List<JSONObject> all) {
        Set<String> out = new HashSet<>();
        for (JSONObject r : all) {
            String pkg = r.optString("paquete").toLowerCase(Locale.ROOT);
            String app = r.optString("app").toLowerCase(Locale.ROOT);
            for (String h : MONEY_HINTS) {
                if (pkg.contains(h) || app.contains(h)) {
                    out.add(r.optString("paquete"));
                    break;
                }
            }
        }
        return out;
    }

    // ── Piezas de interfaz ─────────────────────────────────────────────────────

    private TextView text(String s, int sp, int color) {
        TextView tv = new TextView(this);
        tv.setText(s);
        tv.setTextSize(sp);
        tv.setTextColor(color);
        return tv;
    }

    private TextView hint(String s) {
        TextView tv = text(s, 13, MUTED);
        tv.setPadding(0, dp(4), 0, dp(8));
        return tv;
    }

    private TextView section(String s) {
        TextView tv = text(s, 16, Color.BLACK);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setPadding(0, dp(18), 0, dp(2));
        return tv;
    }

    private TextView status(String label, boolean ok) {
        TextView tv = text((ok ? "✔  " : "✘  ") + label, 15, ok ? OK : BAD);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        return tv;
    }

    private LinearLayout card() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        int p = dp(12);
        l.setPadding(p, p, p, p);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#F3F4F6"));
        bg.setCornerRadius(dp(10));
        l.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);
        l.setLayoutParams(lp);
        return l;
    }

    private Button button(String label, boolean primary, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setGravity(Gravity.CENTER);
        if (primary) {
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(ACCENT);
            bg.setCornerRadius(dp(8));
            b.setBackground(bg);
            b.setTextColor(Color.WHITE);
        }
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
        lp.topMargin = dp(6);
        b.setLayoutParams(lp);
        b.setOnClickListener(onClick);
        return b;
    }

    private static String pretty(String iso) {
        // 2026-12-06T10:15:00+01:00 → 06/12 10:15
        if (iso == null || iso.length() < 16) return iso == null ? "" : iso;
        return iso.substring(8, 10) + "/" + iso.substring(5, 7) + " " + iso.substring(11, 16);
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
