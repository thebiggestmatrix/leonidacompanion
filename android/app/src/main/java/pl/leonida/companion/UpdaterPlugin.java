package pl.leonida.companion;

import android.app.DownloadManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    private static final String ACTION_INSTALL_STATUS = BuildConfig.APPLICATION_ID + ".INSTALL_STATUS";
    private static final int MAX_MANIFEST_BYTES = 4096;

    private DownloadManager downloads;
    private long downloadId = -1;
    private String version;
    private PluginCall checkCall;
    private PluginCall installCall;

    private final BroadcastReceiver downloadReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            settleCheck();
        }
    };

    private final BroadcastReceiver installReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            settleInstall(intent);
        }
    };

    @Override
    public void load() {
        downloads = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
        ContextCompat.registerReceiver(getContext(), downloadReceiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), ContextCompat.RECEIVER_EXPORTED);
        ContextCompat.registerReceiver(getContext(), installReceiver, new IntentFilter(ACTION_INSTALL_STATUS), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(downloadReceiver);
        getContext().unregisterReceiver(installReceiver);
    }

    @PluginMethod
    public void check(PluginCall call) {
        new Thread(() -> {
            try {
                JSONObject latest = new JSONObject(fetchManifest());
                String name = latest.getString("version");
                if (!name.matches("\\d{1,3}\\.\\d{1,2}\\.\\d{1,2}")) throw new IOException("Bad version");
                startDownload(call, name, latest.getInt("versionCode") > BuildConfig.VERSION_CODE);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        new Thread(() -> {
            PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
            int sessionId = -1;
            try {
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(getContext().getPackageName());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                }
                sessionId = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                    writeApk(session);
                    installCall = call;
                    session.commit(installStatusIntent().getIntentSender());
                }
            } catch (Exception e) {
                if (sessionId != -1) installer.abandonSession(sessionId);
                downloads.remove(downloadId);
                call.reject(e.getMessage());
            }
        }).start();
    }

    private String fetchManifest() throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(BuildConfig.RELEASES_URL + "/latest/download/update.json").openConnection();
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(10000);
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            for (int n; (n = in.read(buffer)) != -1;) {
                body.write(buffer, 0, n);
                if (body.size() > MAX_MANIFEST_BYTES) throw new IOException("Manifest too large");
            }
            return body.toString("UTF-8");
        } finally {
            connection.disconnect();
        }
    }

    private synchronized void startDownload(PluginCall call, String name, boolean newer) {
        String url = newer ? BuildConfig.RELEASES_URL + "/download/v" + name + "/leonida-companion.apk" : null;
        downloadId = -1;
        try (Cursor rows = downloads.query(new DownloadManager.Query())) {
            while (rows.moveToNext()) {
                long id = rows.getLong(rows.getColumnIndexOrThrow(DownloadManager.COLUMN_ID));
                boolean failed = rows.getInt(rows.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_FAILED;
                if (!failed && rows.getString(rows.getColumnIndexOrThrow(DownloadManager.COLUMN_URI)).equals(url)) downloadId = id;
                else downloads.remove(id);
            }
        }
        if (!newer) {
            call.resolve();
            return;
        }
        if (downloadId == -1) {
            downloadId = downloads.enqueue(new DownloadManager.Request(Uri.parse(url))
                .setTitle(getContext().getString(R.string.app_name) + " " + name)
                .setAllowedOverMetered(false)
                .setDestinationInExternalFilesDir(getContext(), null, "update.apk"));
        }
        version = name;
        checkCall = call;
        settleCheck();
        if (checkCall != null) notifyListeners("downloading", new JSObject().put("version", name));
    }

    private synchronized void settleCheck() {
        if (checkCall == null) return;
        int status = DownloadManager.STATUS_FAILED;
        try (Cursor row = downloads.query(new DownloadManager.Query().setFilterById(downloadId))) {
            if (row.moveToFirst()) status = row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
        }
        if (status == DownloadManager.STATUS_SUCCESSFUL) checkCall.resolve(new JSObject().put("version", version));
        else if (status == DownloadManager.STATUS_FAILED) checkCall.reject("Download failed");
        else return;
        checkCall = null;
    }

    private void writeApk(PackageInstaller.Session session) throws IOException {
        try (
            ParcelFileDescriptor apk = downloads.openDownloadedFile(downloadId);
            InputStream in = new FileInputStream(apk.getFileDescriptor());
            OutputStream out = session.openWrite("apk", 0, -1)
        ) {
            byte[] buffer = new byte[1 << 16];
            for (int n; (n = in.read(buffer)) != -1;) out.write(buffer, 0, n);
            session.fsync(out);
        }
    }

    private PendingIntent installStatusIntent() {
        Intent intent = new Intent(ACTION_INSTALL_STATUS).setPackage(getContext().getPackageName());
        int mutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
        return PendingIntent.getBroadcast(getContext(), 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | mutable);
    }

    private void settleInstall(Intent result) {
        int status = result.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            getActivity().startActivity(IntentCompat.getParcelableExtra(result, Intent.EXTRA_INTENT, Intent.class));
        } else if (installCall == null) {
            return;
        } else if (status == PackageInstaller.STATUS_SUCCESS || status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            installCall.resolve();
        } else {
            downloads.remove(downloadId);
            installCall.reject(result.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        }
    }
}
