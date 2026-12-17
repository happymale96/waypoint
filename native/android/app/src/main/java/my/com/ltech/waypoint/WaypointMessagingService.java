package my.com.ltech.waypoint;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

// Relay 1B-2b. Replaces the push plugin's own MessagingService (removed in the manifest). The relay sends DATA-ONLY pushes
// (Worker 1a-6); this service draws each one itself, also with Waypoint swiped away:
//   - channel "From Notion" (alarm sound), category ALARM: Android 16 plays a channel's alarm sound only for an alarm-category
//     notification, and alarm-category notifications are exempt from Android's notification cooldown;
//   - its own group (one notification per group), so Android's auto-grouping never folds it under the app's other notifications;
//   - a tap opens Waypoint and reaches the page as the plugin's "pushNotificationActionPerformed" (the Plan tab at From Notion);
//   - then hands the message to the plugin as before, so an open page asks the relay at once.
// kind "notion" (tag from_notion) is a real change; kind "test" (tag relay_test) is the status page's "Send test push" and never
// replaces an unread real one. Anything else is not drawn.
public class WaypointMessagingService extends FirebaseMessagingService {
    static final String TAG = "WaypointPush";
    static final int ID = 7101;

    // the longest the service waits for its own ring to finish (push_main is 2.6 s), so the process is not cut short mid-sound
    static final long RING_WAIT_MS = 5000;
    // the player of the last ring, held so it is not collected while it plays (a caller that does not wait)
    static MediaPlayer lastRing;

    @Override
    public void onMessageReceived(@NonNull RemoteMessage m) {
        super.onMessageReceived(m);
        handle(this, m, RING_WAIT_MS);
    }

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        try {
            PushNotificationsPlugin.onNewToken(token);
        } catch (Throwable t) {
            // the page asks for the token itself at its next start
        }
    }

    static void handle(Context c, RemoteMessage m) {
        handle(c, m, 0);
    }

    static void handle(Context c, RemoteMessage m, long waitMs) {
        String[] how = new String[] { null, "none" }; // channel, ring
        try {
            String drawn = draw(c, m.getData(), m.getMessageId(), how);
            Log.i(TAG, "push kind=" + m.getData().get("kind") + " drawn=" + drawn + " channel=" + how[0] + " ring=" + how[1]);
            if (drawn != null && "app".equals(how[1])) ring(c, WaypointApp.soundNow(c), waitMs);
        } catch (Throwable t) {
            Log.w(TAG, "push not drawn: " + t);
        }
        try {
            PushNotificationsPlugin.sendRemoteMessage(m);
        } catch (Throwable t) {
            // no page open: nothing to tell
        }
    }

    // which channel, and whether the app rings itself: NORMAL + no DND -> the sound channel; VIBRATE + no DND -> silent channel
    // + the app's ring; anything else (SILENT, DND on, unknown) -> silent channel, no ring
    static String[] choose(Context c) {
        String sound = WaypointApp.channelNow(c);
        try {
            AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            int f = nm != null ? nm.getCurrentInterruptionFilter() : NotificationManager.INTERRUPTION_FILTER_UNKNOWN;
            boolean dnd = f != NotificationManager.INTERRUPTION_FILTER_ALL && f != NotificationManager.INTERRUPTION_FILTER_UNKNOWN;
            int ringer = am != null ? am.getRingerMode() : -1;
            if (!dnd && ringer == AudioManager.RINGER_MODE_NORMAL) return new String[] { sound, "channel" };
            if (!dnd && ringer == AudioManager.RINGER_MODE_VIBRATE) {
                // never a ring with nothing on screen: notifications allowed and the silent channel not turned off
                android.app.NotificationChannel v = nm != null ? nm.getNotificationChannel(WaypointApp.CH_VIBRATE) : null;
                boolean shows = nm != null && nm.areNotificationsEnabled()
                    && (v == null || v.getImportance() != NotificationManager.IMPORTANCE_NONE);
                return new String[] { WaypointApp.CH_VIBRATE, shows ? "app" : "none" };
            }
            return new String[] { WaypointApp.CH_VIBRATE, "none" };
        } catch (Throwable t) {
            return new String[] { sound, "channel" };
        }
    }

    // the app's own ring: the raw sound on the ALARM stream (alarm volume), released when done; waits up to waitMs for it
    static void ring(Context c, int raw, long waitMs) {
        try {
            AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
            AudioAttributes aa = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            final MediaPlayer mp = MediaPlayer.create(c, raw, aa, am.generateAudioSessionId());
            if (mp == null) { Log.w(TAG, "ring: no player"); return; }
            final CountDownLatch done = new CountDownLatch(1);
            mp.setOnCompletionListener(p -> { try { p.release(); } catch (Throwable t) { } done.countDown(); });
            mp.setOnErrorListener((p, what, extra) -> { Log.w(TAG, "ring error " + what + "/" + extra); try { p.release(); } catch (Throwable t) { } done.countDown(); return true; });
            lastRing = mp;
            mp.start();
            Log.i(TAG, "ring start raw=" + c.getResources().getResourceEntryName(raw) + " alarmVol=" + am.getStreamVolume(AudioManager.STREAM_ALARM));
            if (waitMs > 0) Log.i(TAG, "ring " + (done.await(waitMs, TimeUnit.MILLISECONDS) ? "done" : "still playing after " + waitMs + " ms"));
        } catch (Throwable t) {
            Log.w(TAG, "ring failed: " + t);
        }
    }

    static String draw(Context c, Map<String, String> d, String messageId) {
        return draw(c, d, messageId, new String[2]);
    }

    // -> the tag it was drawn under, or null when the message is not one of ours
    static String draw(Context c, Map<String, String> d, String messageId, String[] how) {
        String kind = d.get("kind");
        String title = d.get("title");
        String body = d.get("body");
        if (title == null || title.isEmpty()) return null;
        String tag;
        if ("notion".equals(kind)) tag = "from_notion";
        else if ("test".equals(kind)) tag = "relay_test";
        else return null;
        if (body == null) body = "";
        WaypointApp.ensureFromNotion(c);
        String[] pick = choose(c);
        how[0] = pick[0];
        how[1] = pick[1];

        Intent open = new Intent(c, MainActivity.class);
        open.setAction("my.com.ltech.waypoint.PUSH_" + tag);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        // the plugin reads a tap from these extras (google.message_id marks it as a push tap)
        open.putExtra("google.message_id", messageId != null ? messageId : "wp-" + System.currentTimeMillis());
        open.putExtra("kind", kind);
        PendingIntent tap = PendingIntent.getActivity(c, "relay_test".equals(tag) ? 7102 : 7101, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        int nl = body.indexOf('\n');
        String first = nl >= 0 ? body.substring(0, nl) : body;
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, pick[0]) // main / spare sound channel, or the silent one (choose())
            .setSmallIcon(R.drawable.ic_stat_waypoint)
            .setColor(ContextCompat.getColor(c, R.color.waypoint_navy))
            .setContentTitle(title)
            .setContentText(first)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setGroup(tag)
            .setOnlyAlertOnce(false)
            .setAutoCancel(true)
            .setShowWhen(true)
            .setWhen(System.currentTimeMillis())
            .setContentIntent(tap);
        Notification n = b.build();
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return null;
        nm.notify(tag, ID, n);
        return tag;
    }
}
