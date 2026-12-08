package app.caulky.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Gastos automáticos: configuración y colas de {@link ExpenseListenerService}.
 * - pending: avisos de pago aún sin mandar al servidor (sin conexión, sin clave…)
 * - noticed: borradores creados desde la última vez que se abrió la lista (para el aviso)
 * - unknown: avisos con importe que el servidor no supo leer (para mandarlos y añadir la regla)
 */
final class DetectedStore {

    private static final String PREFS = "caulky_detected";
    static final String KEY_ENABLED = "enabled";
    static final String KEY_NOTIFY = "notify";
    static final String KEY_SERVER = "server";
    static final String KEY_API_KEY = "api_key";
    static final String PENDING = "pending";
    static final String NOTICED = "noticed";
    static final String UNKNOWN = "unknown";
    private static final int MAX_PENDING = 300;
    private static final int MAX_UNKNOWN = 50;
    static final Object LOCK = new Object();

    private DetectedStore() {}

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return prefs(context).getBoolean(KEY_ENABLED, false);
    }

    static boolean notifyEnabled(Context context) {
        return prefs(context).getBoolean(KEY_NOTIFY, true);
    }

    static JSONArray list(Context context, String key) {
        synchronized (LOCK) {
            String raw = prefs(context).getString(key, null);
            if (raw == null) return new JSONArray();
            try {
                return new JSONArray(raw);
            } catch (JSONException e) {
                return new JSONArray();
            }
        }
    }

    static void save(Context context, String key, JSONArray items) {
        synchronized (LOCK) {
            int max = UNKNOWN.equals(key) ? MAX_UNKNOWN : MAX_PENDING;
            while (items.length() > max) items.remove(0);
            prefs(context).edit().putString(key, items.toString()).apply();
        }
    }

    /** Añade al final; si ya hay uno con el mismo «ref», no hace nada. */
    static boolean add(Context context, String key, JSONObject item) {
        synchronized (LOCK) {
            JSONArray items = list(context, key);
            String ref = item.optString("ref");
            for (int i = 0; i < items.length(); i++) {
                if (ref.equals(items.optJSONObject(i).optString("ref"))) return false;
            }
            items.put(item);
            save(context, key, items);
            return true;
        }
    }

    static void clear(Context context, String key) {
        synchronized (LOCK) {
            prefs(context).edit().remove(key).apply();
        }
    }
}
