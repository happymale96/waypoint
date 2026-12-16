package my.com.ltech.waypoint;

import android.app.Application;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;

// Relay 1B-2. Made when the app's process starts (before any screen, and before a push can be drawn), so a push from the relay
// always lands on this channel.
// "From Notion": its sound plays as an ALARM, so it rings while the phone is on vibrate (vibrate mutes the ring and notification
// volumes, not the alarm volume); loudness follows the phone's alarm volume. Android 16 honours the alarm sound only for a
// notification whose category is "alarm" - WaypointMessagingService (1B-2b) draws every From Notion push with that category.
// Contents hidden on the lock screen until unlocked. A channel's sound can never be changed once it exists, so this is made once
// and only when missing. Never deleted.
public class WaypointApp extends Application {
    public static final String CH_FROM_NOTION = "from_notion";

    @Override
    public void onCreate() {
        super.onCreate();
        ensureFromNotion(this);
    }

    // also called right before a push is drawn (1B-2b); never in the way of anything
    static void ensureFromNotion(Context c) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm == null || nm.getNotificationChannel(CH_FROM_NOTION) != null) return;
            NotificationChannel ch = new NotificationChannel(CH_FROM_NOTION, "From Notion", NotificationManager.IMPORTANCE_HIGH);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            ch.enableVibration(true);
            AudioAttributes alarm = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), alarm);
            nm.createNotificationChannel(ch);
        } catch (Throwable t) {
            // never in the way of the app starting
        }
    }
}
