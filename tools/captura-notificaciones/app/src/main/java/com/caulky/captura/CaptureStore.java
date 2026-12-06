package com.caulky.captura;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/** Guarda las notificaciones capturadas en un fichero JSONL (una por línea) dentro de la app. */
final class CaptureStore {

    private static final String FILE = "capturas.jsonl";
    private static final long MAX_BYTES = 15L * 1024 * 1024; // si pasa de 15 MB se quita la mitad más antigua
    private static final Object LOCK = new Object();

    static final String PREFS = "captura";
    static final String KEY_SELECTION = "seleccion";
    static final String KEY_CONNECTED = "conectado_desde";
    static final String KEY_DISCONNECTED = "ultima_desconexion";

    private CaptureStore() {}

    static File file(Context ctx) {
        return new File(ctx.getFilesDir(), FILE);
    }

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String now() {
        return isoTime(System.currentTimeMillis());
    }

    static String isoTime(long millis) {
        return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.ROOT).format(new Date(millis));
    }

    static void append(Context ctx, JSONObject record) {
        synchronized (LOCK) {
            File f = file(ctx);
            try (Writer w = new OutputStreamWriter(new FileOutputStream(f, true), StandardCharsets.UTF_8)) {
                w.write(record.toString());
                w.write('\n');
            } catch (Exception ignored) {
                return;
            }
            if (f.length() > MAX_BYTES) trim(f);
        }
    }

    static List<JSONObject> readAll(Context ctx) {
        List<JSONObject> out = new ArrayList<>();
        synchronized (LOCK) {
            File f = file(ctx);
            if (!f.exists()) return out;
            try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) {
                    if (line.isEmpty()) continue;
                    try {
                        out.add(new JSONObject(line));
                    } catch (Exception ignored) {
                        // línea a medias: se salta
                    }
                }
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    static void clear(Context ctx) {
        synchronized (LOCK) {
            //noinspection ResultOfMethodCallIgnored
            file(ctx).delete();
        }
    }

    /** Apps marcadas para exportar. null = el usuario aún no ha tocado nada. */
    static Set<String> selection(Context ctx) {
        Set<String> s = prefs(ctx).getStringSet(KEY_SELECTION, null);
        return s == null ? null : new HashSet<>(s);
    }

    static void saveSelection(Context ctx, Set<String> sel) {
        prefs(ctx).edit().putStringSet(KEY_SELECTION, new HashSet<>(sel)).apply();
    }

    private static void trim(File f) {
        List<String> lines = new ArrayList<>();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) lines.add(line);
        } catch (Exception e) {
            return;
        }
        List<String> keep = lines.subList(lines.size() / 2, lines.size());
        try (Writer w = new OutputStreamWriter(new FileOutputStream(f, false), StandardCharsets.UTF_8)) {
            for (String l : keep) {
                w.write(l);
                w.write('\n');
            }
        } catch (Exception ignored) {
        }
    }
}
