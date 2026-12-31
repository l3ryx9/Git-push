import expo.modules.gitcrushnative.GitSsh;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;

/** Accès en ligne de commande à GitSsh, pour le tester contre un vrai serveur (tests/ssh.test.mjs). */
public class GitSshCli {
    public static void main(String[] args) throws Exception {
        try {
            if (args[0].equals("keygen")) {
                String[] pair = GitSsh.generateKey(args[1]);
                System.out.println(Base64.getEncoder().encodeToString(pair[0].getBytes(StandardCharsets.US_ASCII)));
                System.out.println(pair[1]);
            } else if (args[0].equals("hostkey")) {
                byte[] key = GitSsh.hostKey(args[1], Integer.parseInt(args[2]));
                System.out.println(Base64.getEncoder().encodeToString(key));
                System.out.println(GitSsh.keyType(key));
                System.out.println(GitSsh.fingerprint(key));
            } else {
                // exec hôte port utilisateur fichier-clé clé-serveur commande [requête]
                byte[] request = args[7].equals("-") ? null : System.in.readAllBytes();
                byte[] out = GitSsh.exec(args[1], Integer.parseInt(args[2]), args[3], Files.readString(Path.of(args[4])),
                    Base64.getDecoder().decode(args[5]), args[6], request);
                System.out.write(out);
                System.out.flush();
            }
        } catch (GitSsh.SshException e) {
            System.err.println("SSHCODE=" + e.code + " " + e.getMessage());
            System.exit(2);
        }
    }
}
