/** Adresses SSH et transport Git sur SSH : logique sans dépendance Android (testée sous Node). */

export interface SshTarget {
  user: string;
  host: string;
  port: number;
  /** Chemin du dépôt tel que le serveur l'attend. */
  path: string;
}

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const USER = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

function target(user: string, host: string, port: number, path: string): SshTarget | null {
  if (!USER.test(user) || !HOST.test(host) || !(port > 0 && port < 65536)) return null;
  // Aucun caractère de contrôle, et rien que git-upload-pack prendrait pour une option.
  if (!path || path === "/" || /[\u0000-\u001f\u007f]/.test(path) || path.replace(/^\/+/, "").startsWith("-")) return null;
  return { user, host: host.toLowerCase(), port, path };
}

/** « git@hôte:propriétaire/dépôt.git » ou « ssh://git@hôte:22/propriétaire/dépôt.git ». */
export function parseSshUrl(raw: string): SshTarget | null {
  const url = raw.trim();
  const full = /^(?:ssh|git\+ssh):\/\/(?:([^@/]*)@)?([^/:@]+)(?::(\d+))?(\/.*)$/i.exec(url);
  if (full) {
    const path = full[4].startsWith("/~") ? full[4].slice(1) : full[4];
    return target(full[1] ?? "git", full[2], full[3] ? Number(full[3]) : 22, path);
  }
  // Forme courte « utilisateur@hôte:chemin » : l'utilisateur est obligatoire.
  const short = /^([^@/:\s]+)@([^/:\s]+):(?!\/\/)(.+)$/.exec(url);
  return short ? target(short[1], short[2], 22, short[3]) : null;
}

export const isSshUrl = (url: string) => parseSshUrl(url) !== null;

/**
 * Empreintes publiées par GitHub (relevées sur docs.github.com, « GitHub's SSH key
 * fingerprints »), pour les types de clé que l'app sait vérifier.
 */
export const GITHUB_FINGERPRINTS = [
  "SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM", // ECDSA
  "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s", // RSA
];

/** Équivalent https d'une adresse SSH : sert à reconnaître le dépôt auprès des API de la forge. */
export function webUrlOf(url: string): string {
  const t = parseSshUrl(url);
  return t ? `https://${t.host}/${t.path.replace(/^\/+/, "")}` : url;
}

/** Commande distante, avec le chemin entre apostrophes comme le fait git. */
export function sshCommand(service: "git-upload-pack" | "git-receive-pack", path: string): string {
  return `${service} '${path.split("'").join("'\\''")}'`;
}

// ─── Client « HTTP » pour isomorphic-git ──────────────────────────────────────
//
// isomorphic-git ne parle que HTTP. On lui donne une adresse factice contenant l'adresse SSH ;
// ce client traduit chaque requête en une session SSH.

const FAKE = "http://gitpush-ssh.invalid/";

export const transportUrl = (sshUrl: string) => FAKE + encodeURIComponent(sshUrl.trim());

export interface SshRunner {
  /** Sans requête : annonce des références. Avec : réponse du serveur à cette requête. */
  (target: SshTarget, command: string, request: Uint8Array | null): Promise<Uint8Array>;
}

async function join(body: AsyncIterable<Uint8Array> | Uint8Array[] | undefined): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  if (body) for await (const p of body as AsyncIterable<Uint8Array>) parts.push(p);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

export function sshHttpClient(run: SshRunner) {
  return {
    async request(req: { url: string; method?: string; body?: AsyncIterable<Uint8Array> | Uint8Array[] }) {
      const m = req.url.startsWith(FAKE)
        ? /^([^/?]+)\/(info\/refs\?service=)?(git-upload-pack|git-receive-pack)$/.exec(req.url.slice(FAKE.length))
        : null;
      const t = m ? parseSshUrl(decodeURIComponent(m[1])) : null;
      if (!m || !t) throw new Error("Invalid SSH request");
      const service = m[3] as "git-upload-pack" | "git-receive-pack";
      const discovery = !!m[2];
      const answer = await run(t, sshCommand(service, t.path), discovery ? null : await join(req.body));
      let body = [answer];
      if (discovery) {
        // Sur HTTP le serveur annonce d'abord le service ; sur SSH non : on l'ajoute.
        const head = `# service=${service}\n`;
        body = [ascii((head.length + 4).toString(16).padStart(4, "0") + head + "0000"), answer];
      }
      return {
        url: req.url,
        method: req.method,
        statusCode: 200,
        statusMessage: "OK",
        headers: { "content-type": `application/x-${service}-${discovery ? "advertisement" : "result"}` },
        body: (async function* () {
          yield* body;
        })(),
      };
    },
  };
}
