package com.caulky.captura;

import android.app.Notification;
import android.content.ComponentName;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Parcelable;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Escucha todas las notificaciones del móvil y guarda su texto. No crea nada ni manda nada fuera:
 * solo apunta en el fichero local de {@link CaptureStore}.
 */
public class CaptureService extends NotificationListenerService {

    /** Última versión vista de cada notificación (clave → contenido), para no apuntar actualizaciones idénticas. */
    private final Map<String, String> seen = new LinkedHashMap<String, String>(256, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
            return size() > 500;
        }
    };

    @Override
    public void onListenerConnected() {
        CaptureStore.prefs(this).edit().putString(CaptureStore.KEY_CONNECTED, CaptureStore.now()).apply();
        try {
            StatusBarNotification[] active = getActiveNotifications();
            if (active != null) {
                for (StatusBarNotification sbn : active) record(sbn, true);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onListenerDisconnected() {
        CaptureStore.prefs(this).edit().putString(CaptureStore.KEY_DISCONNECTED, CaptureStore.now()).apply();
        requestRebind(new ComponentName(this, CaptureService.class));
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            record(sbn, false);
        } catch (Exception ignored) {
        }
    }

    private void record(StatusBarNotification sbn, boolean atConnect) throws Exception {
        String pkg = sbn.getPackageName();
        if (getPackageName().equals(pkg)) return;

        Notification n = sbn.getNotification();
        if (n == null) return;
        // Reproductores, descargas, VPN…: notificaciones fijas que no son avisos
        if ((n.flags & Notification.FLAG_ONGOING_EVENT) != 0) return;
        if ((n.flags & Notification.FLAG_FOREGROUND_SERVICE) != 0) return;

        Bundle ex = n.extras != null ? n.extras : new Bundle();
        JSONObject o = new JSONObject();
        putText(o, "titulo", ex.getCharSequence(Notification.EXTRA_TITLE));
        putText(o, "titulo_grande", ex.getCharSequence(Notification.EXTRA_TITLE_BIG));
        putText(o, "texto", ex.getCharSequence(Notification.EXTRA_TEXT));
        putText(o, "texto_largo", ex.getCharSequence(Notification.EXTRA_BIG_TEXT));
        putText(o, "subtexto", ex.getCharSequence(Notification.EXTRA_SUB_TEXT));
        putText(o, "info", ex.getCharSequence(Notification.EXTRA_INFO_TEXT));
        putText(o, "resumen", ex.getCharSequence(Notification.EXTRA_SUMMARY_TEXT));
        putText(o, "ticker", n.tickerText);

        CharSequence[] lines = ex.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        if (lines != null && lines.length > 0) {
            JSONArray arr = new JSONArray();
            for (CharSequence l : lines) if (l != null) arr.put(l.toString());
            if (arr.length() > 0) o.put("lineas", arr);
        }
        Parcelable[] msgs = ex.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (msgs != null && msgs.length > 0) {
            JSONArray arr = new JSONArray();
            for (Parcelable p : msgs) {
                if (p instanceof Bundle) {
                    CharSequence t = ((Bundle) p).getCharSequence("text");
                    if (t != null) arr.put(t.toString());
                }
            }
            if (arr.length() > 0) o.put("mensajes", arr);
        }

        if (o.length() == 0) return; // sin texto: no aporta nada
        String content = o.toString();
        String key = sbn.getKey();
        if (content.equals(seen.get(key))) return;
        seen.put(key, content);

        JSONObject rec = new JSONObject();
        rec.put("hora", CaptureStore.now());
        rec.put("publicada", CaptureStore.isoTime(sbn.getPostTime()));
        if (n.when > 0) rec.put("when", CaptureStore.isoTime(n.when));
        rec.put("app", appLabel(pkg));
        rec.put("paquete", pkg);
        if (n.category != null) rec.put("categoria", n.category);
        if (n.getChannelId() != null) rec.put("canal", n.getChannelId());
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) rec.put("resumen_grupo", true);
        if (atConnect) rec.put("ya_estaba", true);
        rec.put("id", sbn.getId());
        if (sbn.getTag() != null) rec.put("tag", sbn.getTag());
        for (java.util.Iterator<String> it = o.keys(); it.hasNext(); ) {
            String k = it.next();
            rec.put(k, o.get(k));
        }
        CaptureStore.append(this, rec);
    }

    private static void putText(JSONObject o, String name, CharSequence cs) throws Exception {
        if (cs == null) return;
        String s = cs.toString().trim();
        if (!s.isEmpty()) o.put(name, s);
    }

    private String appLabel(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            return pm.getApplicationLabel(ai).toString();
        } catch (Exception e) {
            return pkg;
        }
    }
}
