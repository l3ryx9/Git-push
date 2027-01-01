# JSch charge ses algorithmes par leur nom ; ses intégrations facultatives sont absentes d'Android.
-keep class com.jcraft.jsch.** { *; }
-dontwarn com.jcraft.jsch.**

# libarchive (archives du gestionnaire de fichiers) : classes appelées depuis le code natif.
-keep class me.zhanghai.android.libarchive.** { *; }
