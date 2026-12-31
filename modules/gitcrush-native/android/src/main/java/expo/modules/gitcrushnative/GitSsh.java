package expo.modules.gitcrushnative;

import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.KeyPair;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.UserInfo;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;

/**
 * Transport SSH pour Git : authentification par clé uniquement, et seule la clé de serveur
 * déjà acceptée par l'utilisateur est admise. Java pur (aucune API Android) pour pouvoir
 * être testé contre un vrai serveur SSH.
 */
public final class GitSsh {
    private GitSsh() {}

    private static final int TIMEOUT_MS = 30_000;
    private static final int IDLE_TIMEOUT_MS = 120_000;
    /** Au-delà, la réponse ne tiendrait pas en mémoire sur un téléphone. */
    private static final int MAX_BYTES = 100 * 1024 * 1024;
    /** Types de clé de serveur vérifiables sans bibliothèque supplémentaire sur Android. */
    private static final String SCAN_TYPES =
        "ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256";

    public static final class SshException extends Exception {
        public final String code;

        SshException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    /** Nouvelle paire ECDSA P-256 : [clé privée (PEM), clé publique au format OpenSSH]. */
    public static String[] generateKey(String comment) throws SshException {
        try {
            KeyPair pair = KeyPair.genKeyPair(new JSch(), KeyPair.ECDSA, 256);
            ByteArrayOutputStream secret = new ByteArrayOutputStream();
            ByteArrayOutputStream open = new ByteArrayOutputStream();
            pair.writePrivateKey(secret);
            pair.writePublicKey(open, comment);
            pair.dispose();
            return new String[] {
                new String(secret.toByteArray(), StandardCharsets.US_ASCII),
                new String(open.toByteArray(), StandardCharsets.UTF_8).trim(),
            };
        } catch (JSchException e) {
            throw new SshException("SshError", String.valueOf(e.getMessage()));
        }
    }

    /** Clé présentée par un serveur, sans s'y connecter davantage : à faire confirmer. */
    public static byte[] hostKey(String host, int port) throws SshException {
        Pinned pinned = new Pinned(null);
        Session session = null;
        try {
            session = new JSch().getSession("git", host, port);
            session.setHostKeyRepository(pinned);
            session.setConfig("StrictHostKeyChecking", "yes");
            session.setConfig("server_host_key", SCAN_TYPES);
            session.connect(TIMEOUT_MS);
        } catch (JSchException e) {
            if (pinned.seen == null) throw new SshException("SshNetwork", String.valueOf(e.getMessage()));
        } finally {
            if (session != null) session.disconnect();
        }
        if (pinned.seen == null) throw new SshException("SshNetwork", "no host key");
        return pinned.seen;
    }

    public static String keyType(byte[] key) {
        if (key.length < 4) return "";
        int n = ((key[0] & 0xff) << 24) | ((key[1] & 0xff) << 16) | ((key[2] & 0xff) << 8) | (key[3] & 0xff);
        return n > 0 && n <= key.length - 4 ? new String(key, 4, n, StandardCharsets.US_ASCII) : "";
    }

    /** « SHA256:… », comme l'affichent ssh et les pages d'aide des hébergeurs. */
    public static String fingerprint(byte[] key) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-256").digest(key);
            String abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            StringBuilder out = new StringBuilder("SHA256:");
            int buffer = 0;
            int bits = 0;
            for (byte b : h) {
                buffer = (buffer << 8) | (b & 0xff);
                bits += 8;
                while (bits >= 6) {
                    bits -= 6;
                    out.append(abc.charAt((buffer >> bits) & 63));
                }
            }
            if (bits > 0) out.append(abc.charAt((buffer << (6 - bits)) & 63));
            return out.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * Lance git-upload-pack ou git-receive-pack. Le serveur annonce d'abord ses références ;
     * sans requête on s'arrête là, sinon on l'envoie et on renvoie toute la réponse.
     */
    public static byte[] exec(
        String host, int port, String user, String privateKey, byte[] serverKey, String command, byte[] request
    ) throws SshException {
        Pinned pinned = new Pinned(serverKey);
        Session session = null;
        ChannelExec channel = null;
        ByteArrayOutputStream errors = new ByteArrayOutputStream();
        try {
            JSch jsch = new JSch();
            jsch.addIdentity("gitpush", privateKey.getBytes(StandardCharsets.US_ASCII), null, null);
            session = jsch.getSession(user, host, port);
            session.setHostKeyRepository(pinned);
            session.setConfig("StrictHostKeyChecking", "yes");
            String type = keyType(serverKey);
            session.setConfig("server_host_key", "ssh-rsa".equals(type) ? "rsa-sha2-512,rsa-sha2-256" : type);
            session.setConfig("PreferredAuthentications", "publickey");
            session.setServerAliveInterval(15_000);
            session.connect(TIMEOUT_MS);
            session.setTimeout(IDLE_TIMEOUT_MS);

            channel = (ChannelExec) session.openChannel("exec");
            channel.setCommand(command);
            channel.setErrStream(errors, true);
            OutputStream out = channel.getOutputStream();
            InputStream in = channel.getInputStream();
            channel.connect(TIMEOUT_MS);

            byte[] advertisement = advertisement(in, errors);
            if (request == null) {
                out.write("0000".getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return advertisement;
            }
            out.write(request);
            out.flush();
            out.close();
            byte[] answer = drain(in);
            if (answer.length == 0) throw new SshException("SshRemote", text(errors));
            return answer;
        } catch (JSchException e) {
            String message = String.valueOf(e.getMessage());
            if (pinned.seen != null && !Arrays.equals(pinned.seen, serverKey)) {
                throw new SshException("SshHostKey", fingerprint(pinned.seen));
            }
            if (message.contains("Auth ")) throw new SshException("SshAuth", message);
            throw new SshException("SshNetwork", message);
        } catch (IOException e) {
            throw new SshException("SshNetwork", String.valueOf(e.getMessage()));
        } finally {
            if (channel != null) channel.disconnect();
            if (session != null) session.disconnect();
        }
    }

    private static String text(ByteArrayOutputStream errors) {
        String s = new String(errors.toByteArray(), StandardCharsets.UTF_8).trim();
        return s.length() > 500 ? s.substring(0, 500) : s;
    }

    private static boolean readFully(InputStream in, byte[] into) throws IOException {
        int at = 0;
        while (at < into.length) {
            int n = in.read(into, at, into.length - at);
            if (n < 0) return false;
            at += n;
        }
        return true;
    }

    /** Paquets « pkt-line » jusqu'au paquet de fin « 0000 » inclus. */
    private static byte[] advertisement(InputStream in, ByteArrayOutputStream errors) throws IOException, SshException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] head = new byte[4];
        while (true) {
            if (!readFully(in, head)) throw new SshException("SshRemote", text(errors));
            int length;
            try {
                length = Integer.parseInt(new String(head, StandardCharsets.US_ASCII), 16);
            } catch (NumberFormatException e) {
                throw new SshException("SshRemote", "not a git server");
            }
            out.write(head);
            if (length == 0) return out.toByteArray();
            if (length < 4) continue;
            byte[] body = new byte[length - 4];
            if (!readFully(in, body)) throw new SshException("SshRemote", text(errors));
            out.write(body);
            if (out.size() > MAX_BYTES) throw new SshException("SshTooBig", "advertisement too large");
        }
    }

    private static byte[] drain(InputStream in) throws IOException, SshException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[65536];
        int n;
        while ((n = in.read(buffer)) >= 0) {
            out.write(buffer, 0, n);
            if (out.size() > MAX_BYTES) throw new SshException("SshTooBig", "repository too large");
        }
        return out.toByteArray();
    }

    /** N'admet que la clé acceptée ; retient celle qui a été présentée. */
    private static final class Pinned implements HostKeyRepository {
        private final byte[] accepted;
        byte[] seen;

        Pinned(byte[] accepted) {
            this.accepted = accepted;
        }

        @Override
        public int check(String host, byte[] key) {
            seen = key.clone();
            if (accepted == null) return NOT_INCLUDED;
            return Arrays.equals(accepted, key) ? OK : CHANGED;
        }

        @Override
        public void add(HostKey hostkey, UserInfo ui) {}

        @Override
        public void remove(String host, String type) {}

        @Override
        public void remove(String host, String type, byte[] key) {}

        @Override
        public String getKnownHostsRepositoryID() {
            return "gitpush";
        }

        @Override
        public HostKey[] getHostKey() {
            return new HostKey[0];
        }

        @Override
        public HostKey[] getHostKey(String host, String type) {
            return new HostKey[0];
        }
    }
}
