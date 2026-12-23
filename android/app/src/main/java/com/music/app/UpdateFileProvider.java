package com.music.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.Locale;

/**
 * 仅暴露应用私有缓存目录 updates/ 下 APK 的只读 ContentProvider。
 * 安卓 7.0+ 禁止通过 file:// URI 触发系统安装器，这里提供 content:// 只读访问。
 */
public class UpdateFileProvider extends ContentProvider {
    public static final String AUTHORITY = "com.music.app.updatefile";

    @Override
    public boolean onCreate() {
        return true;
    }

    private File resolveFile(Uri uri) throws FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null) throw new FileNotFoundException("no context");
        String name = uri == null ? null : uri.getLastPathSegment();
        if (name == null || name.isEmpty()) throw new FileNotFoundException("empty name");
        if (name.contains("/") || name.contains("\\") || name.equals(".") || name.equals("..")) {
            throw new FileNotFoundException("invalid name");
        }
        if (!name.toLowerCase(Locale.ROOT).endsWith(".apk")) throw new FileNotFoundException("not apk");
        File dir = new File(ctx.getCacheDir(), "updates");
        File file = new File(dir, name);
        try {
            String canonicalDir = dir.getCanonicalPath() + File.separator;
            if (!file.getCanonicalPath().startsWith(canonicalDir)) throw new FileNotFoundException("outside updates dir");
        } catch (FileNotFoundException e) {
            throw e;
        } catch (Exception e) {
            throw new FileNotFoundException("invalid path");
        }
        if (!file.isFile()) throw new FileNotFoundException("not found");
        return file;
    }

    @Override
    public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (mode == null || !mode.startsWith("r")) throw new FileNotFoundException("read only");
        File file = resolveFile(uri);
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file;
        try {
            file = resolveFile(uri);
        } catch (FileNotFoundException e) {
            return null;
        }
        if (projection == null) {
            projection = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        }
        String[] cols = new String[projection.length];
        Object[] vals = new Object[projection.length];
        for (int i = 0; i < projection.length; i++) {
            String col = projection[i];
            cols[i] = col;
            if (OpenableColumns.DISPLAY_NAME.equals(col)) vals[i] = file.getName();
            else if (OpenableColumns.SIZE.equals(col)) vals[i] = file.length();
            else vals[i] = null;
        }
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        cursor.addRow(vals);
        return cursor;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
