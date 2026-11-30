package com.gp.crash;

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
        if (!getApplicationInfo().debuggable) {
            getWindow().setFlags(
                    WindowManager.LayoutParams.FLAG_SECURE,
                    WindowManager.LayoutParams.FLAG_SECURE
            );
        }
    }
}
