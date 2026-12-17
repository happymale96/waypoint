package my.com.ltech.waypoint;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Push sound build (road note 98, 17 Dec): Settings "Push sound: Main / Spare" -> SharedPreferences, read by
// WaypointMessagingService when it draws a push (also with Waypoint swiped away). The page reaches it as
// Capacitor.Plugins.WaypointSound: set({sound: "main" | "spare"}) and get() -> {sound}.
@CapacitorPlugin(name = "WaypointSound")
public class WaypointSoundPlugin extends Plugin {
    @PluginMethod
    public void set(PluginCall call) {
        String s = "spare".equals(call.getString("sound")) ? "spare" : "main";
        getContext().getSharedPreferences(WaypointApp.PREFS, Context.MODE_PRIVATE).edit().putString(WaypointApp.KEY_SOUND, s).apply();
        JSObject r = new JSObject();
        r.put("sound", s);
        call.resolve(r);
    }

    @PluginMethod
    public void get(PluginCall call) {
        String s = getContext().getSharedPreferences(WaypointApp.PREFS, Context.MODE_PRIVATE).getString(WaypointApp.KEY_SOUND, "main");
        JSObject r = new JSObject();
        r.put("sound", "spare".equals(s) ? "spare" : "main");
        call.resolve(r);
    }
}
