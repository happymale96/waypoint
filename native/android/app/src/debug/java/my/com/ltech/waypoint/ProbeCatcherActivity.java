package my.com.ltech.waypoint;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.widget.TextView;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

// Debug-only share target: logs one PROBECATCH line describing what it received, shows an opaque full screen, and finishes
// 2000 ms after onResume. It must really cover the app: @capacitor/share reports a completed share only when the app's own
// screen was stopped by another screen.
public class ProbeCatcherActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            Log.i("PROBECATCH", describe(getIntent()));
        } catch (Throwable t) {
            Log.i("PROBECATCH", "PROBECATCH error=" + t);
        }
        TextView v = new TextView(this);
        v.setText("Probe Catcher");
        v.setTextSize(24);
        v.setTextColor(Color.BLACK);
        v.setBackgroundColor(Color.WHITE);
        v.setGravity(Gravity.CENTER);
        setContentView(v);
    }

    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    protected void onResume() {
        super.onResume();
        handler.removeCallbacksAndMessages(null);
        handler.postDelayed(this::finish, 2000);
    }

    @SuppressWarnings("deprecation")
    private String describe(Intent in) {
        List<Uri> streams = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(in.getAction())) {
            ArrayList<Uri> list = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) streams.addAll(list);
        } else {
            Uri u = in.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) streams.add(u);
        }
        CharSequence text = in.getCharSequenceExtra(Intent.EXTRA_TEXT);
        ContentResolver cr = getContentResolver();
        StringBuilder mimes = new StringBuilder();
        StringBuilder sizes = new StringBuilder();
        for (int i = 0; i < streams.size(); i++) {
            Uri u = streams.get(i);
            if (i > 0) { mimes.append(','); sizes.append(','); }
            String type;
            try { type = cr.getType(u); } catch (Throwable t) { type = "error:" + t.getClass().getSimpleName(); }
            mimes.append(type);
            long n = 0;
            try (InputStream is = cr.openInputStream(u)) {
                byte[] buf = new byte[65536];
                int r;
                while (is != null && (r = is.read(buf)) > 0) n += r;
                sizes.append(n);
            } catch (Throwable t) {
                sizes.append("unreadable:").append(t.getClass().getSimpleName());
            }
        }
        String t = text == null ? "none" : text.toString().replace("\n", "\\n");
        return "PROBECATCH action=" + in.getAction() + " type=" + in.getType() + " text=" + t +
            " streams=" + streams.size() + " mimes=[" + mimes + "] bytes=[" + sizes + "]";
    }
}
