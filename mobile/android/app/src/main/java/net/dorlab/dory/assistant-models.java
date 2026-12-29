package net.dorlab.dory;

import android.content.Context;
import ai.moonshine.voice.AssetDownloader;
import ai.moonshine.voice.JNI;
import ai.moonshine.voice.ModelSpec;
import java.io.File;

final class AssistantModels {
    static final String ANDROID = "android";
    static final String TINY = "tiny";
    static final String SMALL = "small";
    static final String COHERE_NANO = "cohere-nano";
    static final String ML_KIT = "ml-kit";

    static boolean valid(String id) {
        return ANDROID.equals(id) || TINY.equals(id) || SMALL.equals(id) || COHERE_NANO.equals(id);
    }

    static int arch(String id) {
        if (TINY.equals(id)) return JNI.MOONSHINE_MODEL_ARCH_TINY_STREAMING;
        if (SMALL.equals(id)) return JNI.MOONSHINE_MODEL_ARCH_SMALL_STREAMING;
        throw new IllegalArgumentException("Modelo desconocido");
    }

    static File directory(Context context, String id) {
        return new File(context.getFilesDir(), "assistant-models/" + id);
    }

    static ModelSpec spec(String id) {
        return ModelSpec.stt("es", arch(id), false);
    }

    static boolean installed(Context context, String id) {
        if (ANDROID.equals(id)) return true;
        if (COHERE_NANO.equals(id)) return CohereNanoEngine.isInstalled(context);
        return android.os.Build.VERSION.SDK_INT >= 26 && new AssetDownloader().isModelPresent(directory(context, id), spec(id));
    }

    static String selected(Context context) {
        String id = context.getSharedPreferences("assistant-model", Context.MODE_PRIVATE).getString("selected", ANDROID);
        return valid(id) && (ANDROID.equals(id) || android.os.Build.VERSION.SDK_INT >= 26) && installed(context, id) ? id : ANDROID;
    }

    // Older versions used the assistant's Cohere selection for both features.
    // Snapshot it once, even if the first change is to the assistant.
    static synchronized String dictationModel(Context context) {
        var prefs = context.getSharedPreferences("assistant-model", Context.MODE_PRIVATE);
        String id = prefs.getString("dictation", null);
        if (id == null) {
            id = COHERE_NANO.equals(selected(context)) ? COHERE_NANO : ML_KIT;
            prefs.edit().putString("dictation", id).apply();
        }
        return id;
    }

    static synchronized void selectDictation(Context context, String id) {
        if (ML_KIT.equals(id)) {
            if (android.os.Build.VERSION.SDK_INT < 31) throw new IllegalArgumentException("ML Kit requiere Android 12 o posterior.");
        } else if (!COHERE_NANO.equals(id) || !installed(context, id)) {
            throw new IllegalArgumentException("Descarga primero Cohere Nano.");
        }
        context.getSharedPreferences("assistant-model", Context.MODE_PRIVATE).edit().putString("dictation", id).apply();
    }

    static synchronized void select(Context context, String id) {
        if (!valid(id) || !installed(context, id)) throw new IllegalArgumentException("Descarga primero el modelo.");
        dictationModel(context);
        context.getSharedPreferences("assistant-model", Context.MODE_PRIVATE).edit().putString("selected", id).apply();
    }
}
