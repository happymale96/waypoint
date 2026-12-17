package my.com.ltech.waypoint;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.util.Log;
import com.google.firebase.messaging.RemoteMessage;

// Debug builds only (relay 1B-2b): the emulator check of the From Notion push, through the SAME code a real push runs
// (WaypointMessagingService.handle). adb sends
//   am broadcast -n my.com.ltech.probe/my.com.ltech.waypoint.PushProbeReceiver --es kind notion|test --es title <t> --es body <b> [--es ringer vibrate|normal] [--es sound main|spare]
// It sets the ringer mode if asked, builds a data-only message like the relay's and hands it over, then logs one PUSHPROBE line.
public class PushProbeReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent in) {
        try {
            AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
            String ringer = in.getStringExtra("ringer");
            if ("vibrate".equals(ringer)) am.setRingerMode(AudioManager.RINGER_MODE_VIBRATE);
            if ("normal".equals(ringer)) am.setRingerMode(AudioManager.RINGER_MODE_NORMAL);
            String sound = in.getStringExtra("sound"); // block 3: main | spare, written where WaypointSoundPlugin keeps it
            if ("main".equals(sound) || "spare".equals(sound))
                c.getSharedPreferences(WaypointApp.PREFS, Context.MODE_PRIVATE).edit().putString(WaypointApp.KEY_SOUND, sound).commit();
            RemoteMessage.Builder mb = new RemoteMessage.Builder("probe@fcm.googleapis.com")
                .setMessageId("probe-" + System.currentTimeMillis());
            for (String k : new String[] { "kind", "title", "body" }) {
                String v = in.getStringExtra(k);
                if (v != null) mb.addData(k, v.replace("\\n", "\n"));
            }
            mb.addData("seq", "0");
            Log.i("PUSHPROBE", "PUSHPROBE handling kind=" + in.getStringExtra("kind") + " ringer=" + am.getRingerMode()
                + " alarmVol=" + am.getStreamVolume(AudioManager.STREAM_ALARM));
            // block 3: the same path as a real push - a background thread that waits for the ring (RING_WAIT_MS), not the main thread
            final RemoteMessage msg = mb.build();
            final PendingResult pr = goAsync();
            final Context app = c.getApplicationContext();
            new Thread(() -> {
                try { WaypointMessagingService.handle(app, msg, WaypointMessagingService.RING_WAIT_MS); }
                finally { Log.i("PUSHPROBE", "PUSHPROBE handled"); pr.finish(); }
            }).start();
        } catch (Throwable t) {
            Log.i("PUSHPROBE", "PUSHPROBE error=" + t);
        }
    }
}
