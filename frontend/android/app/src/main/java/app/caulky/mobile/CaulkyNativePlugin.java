package app.caulky.mobile;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Lo poco que la app web necesita de Android y no da Capacitor:
 * - el color de la franja de la barra de estado (la deja Android fuera de la WebView), y
 * - los datos que muestran los widgets del escritorio, y
 * - los gastos automáticos: ExpenseListenerService manda al servidor los avisos de pago.
 */
@CapacitorPlugin(name = "CaulkyNative")
public class CaulkyNativePlugin extends Plugin {

    @PluginMethod
    public void setBarColor(PluginCall call) {
        String color = call.getString("color", "#ffffff");
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().getWindow().getDecorView().setBackgroundColor(Color.parseColor(color));
            } catch (IllegalArgumentException ignored) {
                // color no válido: se deja el que había
            }
            call.resolve();
        });
    }

    /** Ids de los widgets de presupuestos puestos en el escritorio (cada uno elige los suyos). */
    @PluginMethod
    public void listWidgets(PluginCall call) {
        AppWidgetManager manager = AppWidgetManager.getInstance(getContext());
        JSArray budgets = new JSArray();
        for (int id : manager.getAppWidgetIds(new ComponentName(getContext(), BudgetsWidget.class))) budgets.put(id);
        JSObject result = new JSObject();
        result.put("budgets", budgets);
        call.resolve(result);
    }

    @PluginMethod
    public void updateWidgets(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("Falta data");
            return;
        }
        Context context = getContext();
        WidgetData.save(context, data);
        WidgetUpdater.updateAll(context);
        call.resolve(new JSObject());
    }

    // ── Gastos automáticos ──────────────────────────────────────────────────────

    /** Acceso a las notificaciones, permiso para avisar, configuración y lo que hay en cola. */
    @PluginMethod
    public void detectStatus(PluginCall call) {
        Context context = getContext();
        JSObject result = new JSObject();
        result.put("access", hasListenerAccess(context));
        result.put("notifications", NotificationManagerCompat.from(context).areNotificationsEnabled());
        result.put("enabled", DetectedStore.enabled(context));
        result.put("notify", DetectedStore.notifyEnabled(context));
        result.put("server", DetectedStore.prefs(context).getString(DetectedStore.KEY_SERVER, ""));
        result.put("hasKey", !DetectedStore.prefs(context).getString(DetectedStore.KEY_API_KEY, "").isEmpty());
        result.put("pending", DetectedStore.list(context, DetectedStore.PENDING).length());
        result.put("unknown", DetectedStore.list(context, DetectedStore.UNKNOWN).length());
        call.resolve(result);
    }

    /** enabled, notify, server (http://…) y apiKey (ck_…): los que vengan se guardan. */
    @PluginMethod
    public void setDetectConfig(PluginCall call) {
        Context context = getContext();
        android.content.SharedPreferences.Editor e = DetectedStore.prefs(context).edit();
        if (call.hasOption("enabled")) e.putBoolean(DetectedStore.KEY_ENABLED, Boolean.TRUE.equals(call.getBoolean("enabled")));
        if (call.hasOption("notify")) e.putBoolean(DetectedStore.KEY_NOTIFY, Boolean.TRUE.equals(call.getBoolean("notify")));
        if (call.hasOption("server")) e.putString(DetectedStore.KEY_SERVER, call.getString("server", ""));
        if (call.hasOption("apiKey")) e.putString(DetectedStore.KEY_API_KEY, call.getString("apiKey", ""));
        e.apply();
        ExpenseListenerService.refreshNotification(context);
        if (hasListenerAccess(context)) {
            NotificationListenerService.requestRebind(new ComponentName(context, ExpenseListenerService.class));
        }
        ExpenseListenerService.flushAsync(context);
        call.resolve();
    }

    /** Pantalla de Android para dar acceso a las notificaciones. */
    @PluginMethod
    public void openListenerSettings(PluginCall call) {
        Intent i;
        if (Build.VERSION.SDK_INT >= 30) {
            i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
            i.putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                    new ComponentName(getContext(), ExpenseListenerService.class).flattenToString());
        } else {
            i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        }
        try {
            getActivity().startActivity(i);
        } catch (Exception ex) {
            getActivity().startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
        }
        call.resolve();
    }

    /** Ajustes de la app (para «Permitir ajustes restringidos» en APKs instaladas a mano). */
    @PluginMethod
    public void openAppDetails(PluginCall call) {
        getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getContext().getPackageName())));
        call.resolve();
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getContext().checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            getActivity().requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 4711);
        } else if (!NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            i.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            getActivity().startActivity(i);
        }
        call.resolve();
    }

    /** Manda ya lo que haya en cola (al abrir la app); devuelve cuántos quedan. */
    @PluginMethod
    public void flushDetected(PluginCall call) {
        Context context = getContext();
        new Thread(() -> {
            try {
                ExpenseListenerService.flushAsync(context).get();
            } catch (Exception ignored) {
                // se reintentará
            }
            JSObject result = new JSObject();
            result.put("pending", DetectedStore.list(context, DetectedStore.PENDING).length());
            call.resolve(result);
        }).start();
    }

    /** Ya se han visto los borradores: quita el aviso. */
    @PluginMethod
    public void ackDetected(PluginCall call) {
        DetectedStore.clear(getContext(), DetectedStore.NOTICED);
        ExpenseListenerService.refreshNotification(getContext());
        call.resolve();
    }

    /** Avisos con importe que el servidor no supo leer (JSON), para añadir la regla. */
    @PluginMethod
    public void getUnknown(PluginCall call) {
        JSObject result = new JSObject();
        result.put("items", DetectedStore.list(getContext(), DetectedStore.UNKNOWN).toString());
        call.resolve(result);
    }

    @PluginMethod
    public void clearUnknown(PluginCall call) {
        DetectedStore.clear(getContext(), DetectedStore.UNKNOWN);
        call.resolve();
    }

    private static boolean hasListenerAccess(Context context) {
        String flat = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
        if (flat == null || flat.isEmpty()) return false;
        String me = new ComponentName(context, ExpenseListenerService.class).flattenToString();
        for (String s : flat.split(":")) if (s.equals(me)) return true;
        return false;
    }
}
