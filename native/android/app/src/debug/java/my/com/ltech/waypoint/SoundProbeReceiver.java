package my.com.ltech.waypoint;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.util.Log;

// Debug builds only (relay 1B-2): the emulator check of "rings on vibrate". adb sends
//   am broadcast -n my.com.ltech.probe/my.com.ltech.waypoint.SoundProbeReceiver --es ch <channel id> --ei id <n> [--es ringer vibrate|normal]
// It sets the ringer mode if asked, then posts one notification on that channel and logs one SOUNDPROBE line with the ringer mode
// and the alarm / notification volumes. Whether Android played its sound is read from the events log (notification_alert).
public class SoundProbeReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent in) {
        try {
            AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
            String ringer = in.getStringExtra("ringer");
            if ("vibrate".equals(ringer)) am.setRingerMode(AudioManager.RINGER_MODE_VIBRATE);
            if ("normal".equals(ringer)) am.setRingerMode(AudioManager.RINGER_MODE_NORMAL);
            String ch = in.getStringExtra("ch");
            int id = in.getIntExtra("id", 9001);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            Notification n = new Notification.Builder(c, ch)
                .setSmallIcon(R.drawable.ic_stat_waypoint)
                .setContentTitle("Sound probe " + id)
                .setContentText("channel " + ch)
                .build();
            nm.notify(id, n);
            Log.i("SOUNDPROBE", "SOUNDPROBE posted id=" + id + " ch=" + ch + " ringer=" + am.getRingerMode()
                + " alarmVol=" + am.getStreamVolume(AudioManager.STREAM_ALARM)
                + " notifVol=" + am.getStreamVolume(AudioManager.STREAM_NOTIFICATION)
                + " channelExists=" + (nm.getNotificationChannel(ch) != null));
        } catch (Throwable t) {
            Log.i("SOUNDPROBE", "SOUNDPROBE error=" + t);
        }
    }
}
