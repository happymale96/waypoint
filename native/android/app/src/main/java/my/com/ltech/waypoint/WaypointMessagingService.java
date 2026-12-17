package my.com.ltech.waypoint;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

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

    @Override
    public void onMessageReceived(@NonNull RemoteMessage m) {
        super.onMessageReceived(m);
        handle(this, m);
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
        try {
            String drawn = draw(c, m.getData(), m.getMessageId());
            Log.i(TAG, "push kind=" + m.getData().get("kind") + " drawn=" + drawn);
        } catch (Throwable t) {
            Log.w(TAG, "push not drawn: " + t);
        }
        try {
            PushNotificationsPlugin.sendRemoteMessage(m);
        } catch (Throwable t) {
            // no page open: nothing to tell
        }
    }

    // -> the tag it was drawn under, or null when the message is not one of ours
    static String draw(Context c, Map<String, String> d, String messageId) {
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
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, WaypointApp.channelNow(c)) // main or spare sound (Settings "Push sound")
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
