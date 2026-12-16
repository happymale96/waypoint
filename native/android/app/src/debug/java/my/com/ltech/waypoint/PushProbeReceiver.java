package my.com.ltech.waypoint;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.util.Log;
import com.google.firebase.messaging.RemoteMessage;

// Debug builds only (relay 1B-2b): the emulator check of the From Notion push, through the SAME code a real push runs
// (WaypointMessagingService.handle). adb sends
//   am broadcast -n my.com.ltech.probe/my.com.ltech.waypoint.PushProbeReceiver --es kind notion|test --es title <t> --es body <b> [--es ringer vibrate|normal]
// It sets the ringer mode if asked, builds a data-only message like the relay's and hands it over, then logs one PUSHPROBE line.
public class PushProbeReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent in) {
        try {
            AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
            String ringer = in.getStringExtra("ringer");
            if ("vibrate".equals(ringer)) am.setRingerMode(AudioManager.RINGER_MODE_VIBRATE);
            if ("normal".equals(ringer)) am.setRingerMode(AudioManager.RINGER_MODE_NORMAL);
            RemoteMessage.Builder mb = new RemoteMessage.Builder("probe@fcm.googleapis.com")
                .setMessageId("probe-" + System.currentTimeMillis());
            for (String k : new String[] { "kind", "title", "body" }) {
                String v = in.getStringExtra(k);
                if (v != null) mb.addData(k, v.replace("\\n", "\n"));
            }
            mb.addData("seq", "0");
            WaypointMessagingService.handle(c, mb.build());
            Log.i("PUSHPROBE", "PUSHPROBE handled kind=" + in.getStringExtra("kind") + " ringer=" + am.getRingerMode()
                + " alarmVol=" + am.getStreamVolume(AudioManager.STREAM_ALARM));
        } catch (Throwable t) {
            Log.i("PUSHPROBE", "PUSHPROBE error=" + t);
        }
    }
}
