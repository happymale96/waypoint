package my.com.ltech.waypoint;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WaypointSoundPlugin.class); // push sound build: Settings "Push sound"
        super.onCreate(savedInstanceState);
    }
}
