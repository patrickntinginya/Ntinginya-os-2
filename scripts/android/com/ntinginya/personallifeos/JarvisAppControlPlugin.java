package com.ntinginya.personallifeos;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Collections;
import java.util.List;

@CapacitorPlugin(name = "JarvisAppControl")
public class JarvisAppControlPlugin extends Plugin {

    private static final String TAG = "NtinginyaAppControl";

    @PluginMethod
    public void getLaunchableApps(PluginCall call) {
        Log.d(TAG, "getLaunchableApps request received");
        try {
            PackageManager pm = getContext().getPackageManager();

            Intent intent = new Intent(Intent.ACTION_MAIN);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);

            List<ResolveInfo> activities =
                pm.queryIntentActivities(intent, 0);

            Collections.sort(activities, (a, b) ->
                a.loadLabel(pm).toString()
                    .compareToIgnoreCase(b.loadLabel(pm).toString())
            );

            JSArray apps = new JSArray();

            for (ResolveInfo info : activities) {
                if (info.activityInfo == null) continue;

                String packageName = info.activityInfo.packageName;

                if (packageName == null ||
                    packageName.equals(getContext().getPackageName())) {
                    continue;
                }

                JSObject app = new JSObject();
                app.put("name", info.loadLabel(pm).toString());
                app.put("packageName", packageName);
                apps.put(app);
            }

            Log.d(TAG, "Returning " + apps.length() + " launchable apps");
            call.resolve(new JSObject().put("apps", apps));

        } catch (Exception e) {
            Log.e(TAG, "Unable to read installed apps", e);
            call.reject("Unable to read installed apps: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void launchApp(PluginCall call) {
        String packageName = call.getString("packageName");

        if (packageName == null || packageName.trim().isEmpty()) {
            call.reject("Package name is required");
            return;
        }

        try {
            PackageManager pm = getContext().getPackageManager();

            Intent launchIntent =
                pm.getLaunchIntentForPackage(packageName);

            if (launchIntent == null) {
                call.reject("App is not launchable");
                return;
            }

            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(launchIntent);

            call.resolve(new JSObject().put("launched", true));

        } catch (Exception e) {
            call.reject("Unable to launch app", e);
        }
    }
}
