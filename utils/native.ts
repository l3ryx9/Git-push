/**
 * Pont vers le module natif Android « GitCrushNative » (modules/gitcrush-native) :
 * tuile des Réglages rapides, widget, service d'accessibilité et HTTP sans
 * vérification SSL. Absent (null) dans Expo Go, sur le web ou dans un build
 * réalisé avant l'ajout du module : toute utilisation doit tester `Native`.
 */
import { requireOptionalNativeModule } from "expo-modules-core";

export interface WatchRule {
  pkg: string;
  label: string;
  /** Identifiant du dépôt (conteneur) ; vide = tous les dépôts. */
  repo: string;
  onOpen: boolean;
  onClose: boolean;
}

export interface NativeHttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string; // base64
}

interface NativeApi {
  isAccessibilityEnabled(): boolean;
  /** Temps écoulé depuis le lancement du processus (absent des anciens APK). */
  msSinceProcessStart?(): number;
  openAccessibilitySettings(): void;
  getWatchRules(): string;
  setWatchRules(json: string): void;
  getLaunchableApps(): Promise<{ pkg: string; label: string }[]>;
  /** 2 = ajoutée, 1 = déjà présente, 0 / 3 = refusée ou fermée, ≥ 1000 = erreur, -1 = non prise en charge (Android < 13). */
  requestAddTile(): Promise<number>;
  requestPinWidget(): boolean;
  setWidgetStatus(timestampMs: number, ok: boolean): void;
  /** Clé secrète des liens gitcrush://sync internes (absente des anciens builds). */
  getSyncKey?(): string;
  /** Chemin réel, liens symboliques résolus (absente des anciens builds). */
  realPath?(path: string): string;
  /** Cible d'un lien symbolique, ou null ; suppression qui ne suit aucun lien (absentes des anciens builds). */
  linkTarget?(path: string): string | null;
  /** Comme getInfoAsync, sans calculer la taille des dossiers ; null si absent. */
  statPath?(path: string): Promise<{ isDirectory: boolean; size: number; modificationTime: number } | null>;
  removeTree?(path: string): Promise<void>;
  /** Git sur SSH (absentes des APK construits avant). Clés et réponses en base64 sauf la clé PEM. */
  sshGenerateKey?(comment: string): Promise<{ privateKey: string; publicKey: string }>;
  sshHostKey?(host: string, port: number): Promise<{ key: string; type: string; fingerprint: string }>;
  sshExec?(
    host: string,
    port: number,
    user: string,
    privateKey: string,
    serverKey: string,
    command: string,
    requestBase64: string | null
  ): Promise<string>;
  httpRequest(
    url: string,
    method: string,
    headers: Record<string, string>,
    bodyBase64: string,
    insecure: boolean
  ): Promise<NativeHttpResponse>;
}

export interface TerminalApi {
  /** Absentes des APK construits avant l'ajout du terminal. */
  terminalStart?(key: string, command: string, cwd: string): Promise<void>;
  terminalRead?(key: string): import("./terminal/sessions").Chunk | null;
  terminalWrite?(key: string, text: string): Promise<boolean>;
  terminalCloseInput?(key: string): Promise<void>;
  terminalStop?(key: string): Promise<void>;
  terminalCommands?(): Promise<string[]>;
  /** git, Node et Python livrés dans l'APK ; `versions` est null s'il n'en contient pas. */
  terminalPrepare?(): Promise<{ versions: Record<string, string> | null }>;
}

export interface FmNode {
  name: string;
  dir: boolean;
  link: boolean;
  size: number;
  mtime: number;
}

export interface FmItem {
  path: string;
  dir: boolean;
  size: number;
  encrypted: boolean;
}

export interface FmReport {
  done: number;
  skipped: number;
  git: number;
  unsafe: number;
  cancelled: boolean;
  errors: string[];
}

export type FmPolicy = "replace" | "keep" | "skip";

/** Gestionnaire de fichiers (absent des APK construits avant son ajout). */
export interface FileApi {
  fmAccess?(): "granted" | "settings" | "runtime";
  fmOpenAccessSettings?(): void;
  fmRoots?(): { path: string; kind: "internal" | "sd" }[];
  fmProgress?(): { files: number; bytes: number; current: string } | null;
  fmCancel?(): void;
  fmList?(path: string): Promise<FmNode[]>;
  fmCreateFolder?(parent: string, name: string): Promise<void>;
  fmCreateFile?(parent: string, name: string): Promise<void>;
  fmRename?(path: string, name: string): Promise<void>;
  fmReadText?(path: string, max: number): Promise<string>;
  fmWriteText?(path: string, text: string): Promise<void>;
  fmTransfer?(sources: string[], destination: string, policy: FmPolicy, move: boolean): Promise<FmReport>;
  fmDelete?(paths: string[]): Promise<FmReport>;
  fmZip?(sources: string[], destination: string, name: string): Promise<FmReport>;
  fmEntries?(path: string, password: string | null): Promise<FmItem[]>;
  fmExtract?(path: string, destination: string, base: string, include: string[], policy: FmPolicy, password: string | null): Promise<FmReport>;
}

export const Native: (NativeApi & TerminalApi & FileApi) | null = requireOptionalNativeModule<NativeApi & TerminalApi & FileApi>("GitCrushNative");

export function getWatchRules(): WatchRule[] {
  if (!Native) return [];
  try {
    const list = JSON.parse(Native.getWatchRules());
    return Array.isArray(list) ? (list as WatchRule[]) : [];
  } catch {
    return [];
  }
}

export function saveWatchRules(rules: WatchRule[]) {
  Native?.setWatchRules(JSON.stringify(rules));
}

/** Met à jour l'état affiché par le widget (jamais bloquant). */
export function reportSyncToWidget(ok: boolean) {
  try {
    Native?.setWidgetStatus(Date.now(), ok);
  } catch {
    /* widget indisponible : sans importance */
  }
}

/** Clé attendue sur les liens gitcrush://sync lancés par la tuile, le widget ou l'accessibilité (AUDIT-003). */
export function getSyncKey(): string | null {
  try {
    return Native?.getSyncKey?.() ?? null;
  } catch {
    return null;
  }
}
