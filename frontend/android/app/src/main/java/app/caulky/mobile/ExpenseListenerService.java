package app.caulky.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.NumberFormat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Gastos automáticos: escucha los avisos de Google Wallet y de la app de ING y manda al servidor
 * de Caulky los que traen un importe (POST /api/detected, con una clave API propia). El servidor
 * los entiende y crea un movimiento en borrador. Sin conexión se quedan en cola y se reintentan.
 * El resto de notificaciones ni se lee. Apagado hasta que se activa en Ajustes → Gastos automáticos.
 */
public class ExpenseListenerService extends NotificationListenerService {

    static final String WALLET = "com.google.android.apps.walletnfcrel";
    static final String ING = "www.ingdirect.nativeframe";
    private static final String CHANNEL = "detectados";
    /** Algo que parezca un importe: 12,50 · 1.234,56 */
    private static final Pattern AMOUNT = Pattern.compile("\\d[.,]\\d{2}\\b"); // «12,50 €» y «22.00 EUR» (Bizum de ING)
    /** Un solo aviso de Caulky con todos los borradores nuevos: así Android no los agrupa */
    static final int NOTIF_ID = 73010;
    private static final ExecutorService EXEC = Executors.newSingleThreadExecutor();

    @Override
    public void onListenerConnected() {
        flushAsync(this);
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            handle(sbn);
        } catch (Exception ignored) {
            // una notificación rara no debe tumbar el servicio
        }
    }

    private void handle(StatusBarNotification sbn) throws Exception {
        if (!DetectedStore.enabled(this)) return;
        Notification n = sbn.getNotification();
        if (n == null) return;
        String pkg = sbn.getPackageName();
        String channel = n.getChannelId() != null ? n.getChannelId() : "";

        // Solo en compilaciones de depuración: `adb shell cmd notification post` con tag
        // caulkytest_wallet… o caulkytest_ing… se trata como si viniera de esa app
        if ("com.android.shell".equals(pkg) && isDebuggable() && sbn.getTag() != null) {
            if (sbn.getTag().startsWith("caulkytest_wallet")) {
                pkg = WALLET;
                channel = "tapandpay.transactions.low";
            } else if (sbn.getTag().startsWith("caulkytest_ing")) {
                pkg = ING;
            }
        }

        if (WALLET.equals(pkg)) {
            // Wallet también avisa de otras cosas (tarjetas añadidas, ofertas…): solo los pagos
            if (!channel.startsWith("tapandpay.transactions")) return;
        } else if (!ING.equals(pkg)) {
            return;
        }

        Bundle ex = n.extras != null ? n.extras : new Bundle();
        String title = text(ex.getCharSequence(Notification.EXTRA_TITLE));
        String body = text(ex.getCharSequence(Notification.EXTRA_TEXT));
        String big = text(ex.getCharSequence(Notification.EXTRA_BIG_TEXT));
        String full = big.isEmpty() ? body : big;
        if (!AMOUNT.matcher(title + " " + full).find()) return;

        JSONObject item = new JSONObject();
        item.put("ref", pkg + "|" + sbn.getKey() + "|" + sbn.getPostTime());
        item.put("app", pkg);
        item.put("channel", channel);
        item.put("title", title);
        item.put("text", full);
        // Fecha del aviso en la zona horaria del móvil
        item.put("date", new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(new Date(sbn.getPostTime())));
        if (DetectedStore.add(this, DetectedStore.PENDING, item)) flushAsync(this);
    }

    // ── Envío al servidor ────────────────────────────────────────────────────────

    static Future<?> flushAsync(Context context) {
        Context app = context.getApplicationContext();
        return EXEC.submit(() -> flush(app));
    }

    /** Manda lo pendiente; se para al primer fallo de red o de clave y lo deja para otra vez. */
    private static void flush(Context context) {
        String server = DetectedStore.prefs(context).getString(DetectedStore.KEY_SERVER, "");
        String apiKey = DetectedStore.prefs(context).getString(DetectedStore.KEY_API_KEY, "");
        if (server.isEmpty() || apiKey.isEmpty()) return;
        boolean newDrafts = false;
        while (true) {
            JSONArray pending = DetectedStore.list(context, DetectedStore.PENDING);
            if (pending.length() == 0) break;
            JSONObject item = pending.optJSONObject(0);
            JSONObject result;
            try {
                result = post(server + "/api/detected", apiKey, item);
            } catch (Exception e) {
                break; // sin conexión: se reintenta con el próximo aviso o al abrir la app
            }
            if (result == null) break; // clave no válida o servidor sin la ruta
            String status = result.optString("status");
            try {
                if ("draft".equals(status)) {
                    JSONObject seen = new JSONObject();
                    seen.put("ref", item.optString("ref"));
                    seen.put("name", result.optString("name"));
                    seen.put("money", result.optDouble("money"));
                    DetectedStore.add(context, DetectedStore.NOTICED, seen);
                    newDrafts = true;
                } else if ("unknown".equals(status)) {
                    // No se supo leer: queda en Caulky para que el usuario diga qué es
                    JSONObject seen = new JSONObject();
                    seen.put("ref", item.optString("ref"));
                    seen.put("name", result.optString("name"));
                    if (!result.isNull("money")) seen.put("money", result.optDouble("money"));
                    seen.put("unknown", true);
                    DetectedStore.add(context, DetectedStore.NOTICED, seen);
                    newDrafts = true;
                } else if ("ignored".equals(status)) {
                    DetectedStore.add(context, DetectedStore.UNKNOWN, item);
                }
            } catch (Exception ignored) {
                // nada
            }
            synchronized (DetectedStore.LOCK) {
                JSONArray now = DetectedStore.list(context, DetectedStore.PENDING);
                JSONArray keep = new JSONArray();
                for (int i = 0; i < now.length(); i++) {
                    JSONObject it = now.optJSONObject(i);
                    if (!item.optString("ref").equals(it.optString("ref"))) keep.put(it);
                }
                DetectedStore.save(context, DetectedStore.PENDING, keep);
            }
        }
        if (newDrafts) refreshNotification(context);
    }

    /** POST JSON. Devuelve la respuesta, o null si el servidor la rechaza (clave, ruta…). */
    private static JSONObject post(String url, String apiKey, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(10000);
            c.setReadTimeout(15000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "Bearer " + apiKey);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = c.getResponseCode();
            if (code >= 500) throw new java.io.IOException("Servidor " + code);
            if (code < 200 || code >= 300) {
                // 422: el aviso no tiene el formato esperado; se descarta para no atascar la cola
                return code == 422 ? new JSONObject().put("status", "ignored") : null;
            }
            try (InputStream is = c.getInputStream(); ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[4096];
                int r;
                while ((r = is.read(buf)) != -1) bos.write(buf, 0, r);
                return new JSONObject(bos.toString("UTF-8"));
            }
        } finally {
            c.disconnect();
        }
    }

    // ── Aviso «N gastos en borrador» ────────────────────────────────────────────

    /** Pone al día el aviso con los borradores nuevos (o lo quita si no queda ninguno). */
    static void refreshNotification(Context context) {
        NotificationManagerCompat nm = NotificationManagerCompat.from(context);
        JSONArray noticed = DetectedStore.list(context, DetectedStore.NOTICED);
        if (noticed.length() == 0 || !DetectedStore.notifyEnabled(context) || !nm.areNotificationsEnabled()) {
            nm.cancel(NOTIF_ID);
            return;
        }
        NumberFormat money = NumberFormat.getCurrencyInstance(new Locale("es", "ES"));
        java.util.List<String> lines = new java.util.ArrayList<>();
        int unknown = 0;
        for (int i = noticed.length() - 1; i >= 0; i--) {
            JSONObject it = noticed.optJSONObject(i);
            boolean unk = it.optBoolean("unknown");
            if (unk) unknown++;
            String amount = it.has("money") ? " · " + money.format(it.optDouble("money")) : "";
            lines.add((unk ? "¿? " : "") + it.optString("name") + amount);
        }
        int drafts = lines.size() - unknown;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Gastos detectados", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("Aviso al apuntar en borrador un pago detectado");
            context.getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
        // Con alguno sin reconocer se abre la ventana para decir qué es
        Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse(unknown > 0
                ? "caulky://open/movements?borradores=1&avisos=1" : "caulky://open/movements?borradores=1"));
        open.setPackage(context.getPackageName());
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(context, NOTIF_ID, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String title;
        if (unknown == 0) {
            title = drafts == 1 ? "Gasto en borrador: toca para revisarlo" : drafts + " gastos en borrador: toca para revisarlos";
        } else if (drafts == 0) {
            title = unknown == 1 ? "Aviso sin reconocer: toca para decirme qué es" : unknown + " avisos sin reconocer: toca para decirme qué son";
        } else {
            title = drafts + (drafts == 1 ? " borrador" : " borradores") + " y " + unknown + " sin reconocer: toca para revisarlos";
        }
        NotificationCompat.InboxStyle inbox = new NotificationCompat.InboxStyle();
        for (int i = 0; i < Math.min(lines.size(), 5); i++) inbox.addLine(lines.get(i));
        if (lines.size() > 5) inbox.setSummaryText("y " + (lines.size() - 5) + " más");
        Notification notif = new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_detected)
                .setContentTitle(title)
                .setContentText(lines.get(0))
                .setStyle(lines.size() == 1 ? new NotificationCompat.BigTextStyle().bigText(lines.get(0)) : inbox)
                .setNumber(lines.size())
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build();
        try {
            nm.notify(NOTIF_ID, notif);
        } catch (SecurityException ignored) {
            // sin permiso de notificaciones: el borrador está igualmente en Caulky
        }
    }

    private boolean isDebuggable() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private static String text(CharSequence cs) {
        return cs == null ? "" : cs.toString().trim();
    }
}
