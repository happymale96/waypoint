package my.com.ltech.waypoint;

import android.app.Application;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

// Relay 1B-2, push sound build (road note 98, 17 Dec). Made when the app's process starts (before any screen, and before a push
// can be drawn), so a push from the relay always has its channel.
// Sounds play as an ALARM, so they ring while the phone is on vibrate (vibrate mutes the ring and notification volumes, not the
// alarm volume); loudness follows the phone's alarm volume. Android 16 honours the alarm sound only for a notification whose
// category is "alarm" - WaypointMessagingService draws every From Notion push with that category. Contents hidden on the lock
// screen until unlocked. A channel's sound can never be changed once it exists, and a sound picked by hand in Android's settings
// lost the alarm ring (road note 98), so the sounds are built into the APK on channels of their own:
//   from_notion_main  "From Notion"          res/raw/push_main  (the main sound, 2.6 s)
//   from_notion_spare "From Notion (spare)"  res/raw/push_spare (the spare, 1.2 s)
//   from_notion       "From Notion (old)"    the 1B-2b channel, renamed, never deleted, nothing posts on it any more
// The two sound files are NOT in the public repo (Pixabay licence): the build copies them in from ~/android-toolchain/relay-private.
// Which of the two is used: Settings "Push sound: Main / Spare", kept in SharedPreferences by WaypointSoundPlugin. Never deleted.
// Block 3 (road note 105, 17 Dec): on his Samsung a channel's own sound is muted on VIBRATE unless it is Android's default sound
// (seen three times: default rang, a hand-picked sound and both built-in sounds only vibrated; in Sound mode push_main played).
// So a fourth channel with NO sound:
//   from_notion_vibrate "From Notion (vibrate)"  silent, vibrates
// and WaypointMessagingService chooses per push: ringer NORMAL and Do Not Disturb off -> main / spare channel (Android plays it);
// ringer VIBRATE and Do Not Disturb off -> the silent channel + the app plays the picked sound itself on the ALARM stream
// (an alarm-clock style ring, alarm volume); SILENT or Do Not Disturb on -> the silent channel, no sound (his choice 22:02).
// A silent channel (not "play on top of the sound channel") so a phone that already rings on vibrate never rings twice.
public class WaypointApp extends Application {
    public static final String CH_OLD = "from_notion";
    public static final String CH_MAIN = "from_notion_main";
    public static final String CH_SPARE = "from_notion_spare";
    public static final String CH_VIBRATE = "from_notion_vibrate";
    static final String PREFS = "waypoint_push";
    static final String KEY_SOUND = "sound";

    @Override
    public void onCreate() {
        super.onCreate();
        ensureFromNotion(this);
    }

    // the channel a push goes on now: the spare one only when "Spare" is picked
    static String channelNow(Context c) {
        try {
            SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            return "spare".equals(p.getString(KEY_SOUND, "main")) ? CH_SPARE : CH_MAIN;
        } catch (Throwable t) {
            return CH_MAIN;
        }
    }

    // the picked sound as a raw resource id (for the app's own ring on vibrate)
    static int soundNow(Context c) {
        return CH_SPARE.equals(channelNow(c)) ? R.raw.push_spare : R.raw.push_main;
    }

    // also called right before a push is drawn; never in the way of anything
    static void ensureFromNotion(Context c) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm == null) return;
            AudioAttributes alarm = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            // the old channel: renamed when it exists (creating it again with the same id changes only its name); made with its
            // old sound when missing, so a phone that never had it ends with the same list
            NotificationChannel old = nm.getNotificationChannel(CH_OLD);
            if (old == null || !"From Notion (old)".equals(String.valueOf(old.getName()))) {
                NotificationChannel ch = new NotificationChannel(CH_OLD, "From Notion (old)", NotificationManager.IMPORTANCE_HIGH);
                ch.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
                ch.enableVibration(true);
                ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), alarm);
                nm.createNotificationChannel(ch);
            }
            make(c, nm, CH_MAIN, "From Notion", R.raw.push_main, alarm);
            make(c, nm, CH_SPARE, "From Notion (spare)", R.raw.push_spare, alarm);
            if (nm.getNotificationChannel(CH_VIBRATE) == null) {
                NotificationChannel v = new NotificationChannel(CH_VIBRATE, "From Notion (vibrate)", NotificationManager.IMPORTANCE_HIGH);
                v.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
                v.enableVibration(true);
                v.setSound(null, null);
                nm.createNotificationChannel(v);
            }
        } catch (Throwable t) {
            // never in the way of the app starting
        }
    }

    static void make(Context c, NotificationManager nm, String id, String name, int raw, AudioAttributes alarm) {
        if (nm.getNotificationChannel(id) != null) return;
        NotificationChannel ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        ch.enableVibration(true);
        Uri sound = new Uri.Builder().scheme(ContentResolver.SCHEME_ANDROID_RESOURCE)
            .authority(c.getPackageName()).appendPath("raw").appendPath(c.getResources().getResourceEntryName(raw)).build();
        ch.setSound(sound, alarm);
        nm.createNotificationChannel(ch);
    }
}
