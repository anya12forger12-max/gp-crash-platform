package com.gp.crash;

import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Release builds hold real-money balances and TOTP step-up codes. Blocking
        // screenshots/Recents thumbnails is enforceable with platform APIs; the
        // debug build keeps normal screenshots for local QA.
        // ApplicationInfo exposes no `debuggable` field in the SDK stubs; the
        // platform answers through FLAG_DEBUGGABLE in `flags`.
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            getWindow().setFlags(
                    WindowManager.LayoutParams.FLAG_SECURE,
                    WindowManager.LayoutParams.FLAG_SECURE
            );
        }
    }
}
