import { Image } from "expo-image";
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, PixelRatio, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBackground } from "@/components/AppBackground";
import { DiffApprovalModal, useAiSettings } from "@/components/AiUi";
import { CodeKeys, EditorTabs, OutlineModal, type CodeKey } from "@/components/CodeTools";
import { Btn, describeError, IconBtn, MONO, PromptModal, ScreenHeader } from "@/components/GitUi";
import { useI18n } from "@/context/LanguageContext";
import { useRepos } from "@/context/ReposContext";
import { useColors } from "@/hooks/useColors";
import { showAlert, showConfirm } from "@/utils/dialogs";
import { aiErrorText } from "@/utils/ai/providers";
import { aiReady } from "@/utils/ai/settings";
import { aiEditFile } from "@/utils/ai/tasks";
import { exactText, isBinary, unifiedDiff, type DiffResult } from "@/utils/git/diff";
import { decodeUtf8, escapesRepo, pathInfo, readBytes, toUri, writeTextDeep } from "@/utils/git/fs";
import { repoDir } from "@/utils/git/store";
import { runExclusive } from "@/utils/git/sync";
import { completions, diagnose, symbols } from "@/utils/code/analyze";
import { autoIndent, duplicateLines, History, indent, indentUnit, insert, offsetOfLine, outdent, pair, toggleComment, type Edit } from "@/utils/code/edit";
import { closeTab, getDraft, openPaths, openTab, setDraft } from "@/utils/code/tabs";
import { isPreviewable } from "@/utils/code/webPreview";
import { changedSinceLoad } from "@/utils/editorPure";
import { withAlpha } from "@/constants/colors";
import { safeRouteRelPath } from "@/utils/git/securityPure";
import { findMatches, replaceEvery, replaceMatch } from "@/utils/textSearch";

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
const MAX_EDIT = 1024 * 1024;
const LINE_HEIGHT = 19;

// ─── Coloration syntaxique légère ─────────────────────────────────────────────

const KEYWORDS = new Set(
  (
    "abstract as async await break case catch class const continue data def default defer del delete do elif else enum export extends " +
    "false final finally fn for from fun func function go if impl implements import in interface is let match mod module mut new nil " +
    "none not null object of or override package pass private protected pub public raise readonly return sealed self static struct " +
    "super suspend switch this throw throws true try type typeof undefined use val var void when where while with yield"
  ).split(" ")
);
const HASH_COMMENT = /\.(py|sh|bash|zsh|rb|ya?ml|toml|conf|ini|properties|gitignore|dockerfile|r|pl|mk)$|(^|\/)(\.gitignore|exclude|Makefile|Dockerfile|\.env.*)$/i;
const NO_HIGHLIGHT = /\.(md|markdown|txt|csv|log|rst)$/i;

type Tok = { s: string; c?: string };

function tokenize(line: string, hash: boolean, palette: Record<string, string>): Tok[] {
  const re = hash
    ? /(#.*$|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/.*$|\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  const out: Tok[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m.index > last) out.push({ s: line.slice(last, m.index) });
    const w = m[0];
    let c: string | undefined;
    if (w.startsWith("//") || w.startsWith("/*") || w.startsWith("#")) c = palette.comment;
    else if (/^["'`]/.test(w)) c = palette.string;
    else if (/^\d/.test(w)) c = palette.number;
    else if (KEYWORDS.has(w)) c = palette.keyword;
    out.push({ s: w, c });
    last = m.index + w.length;
  }
  if (last < line.length) out.push({ s: line.slice(last) });
  return out;
}

export default function EditorRoute() {
  const { id, path = "", find, line } = useLocalSearchParams<{ id: string; path: string; find?: string; line?: string }>();
  // Un écran neuf par fichier : ni la sélection ni l'historique ne passent d'un onglet à l'autre.
  return <EditorScreen key={`${id}/${path}`} id={id} path={path} find={find} line={line} />;
}

function EditorScreen({ id, path, find, line }: { id: string; path: string; find?: string; line?: string }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t, lang } = useI18n() as ReturnType<typeof useI18n> & { lang: string };
  const navigation = useNavigation();
  const ai = useAiSettings();
  const [askAi, setAskAi] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [proposal, setProposal] = useState<{ text: string; diff: DiffResult; instruction: string } | null>(null);
  const repos = useRepos();
  // AUDIT-008 : un paramètre de route avec « .. » (lien gitcrush://repo/…/editor?path=../..)
  // sortirait du dépôt : il est refusé, l'écran se comporte comme un dépôt introuvable.
  const rel = safeRouteRelPath(path);
  const c = rel === null || rel === "" ? undefined : repos.get(id);
  const abs = c ? `${repoDir(c)}/${rel}` : "";
  const isImage = IMAGE_RE.test(path) && !(abs && escapesRepo(abs));

  const [loading, setLoading] = useState(true);
  const [binary, setBinary] = useState<number | null>(null);
  const [original, setOriginal] = useState("");
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Fichier volumineux : consultation seule (un champ de saisie de plusieurs Mo fige Android). */
  const [readOnly, setReadOnly] = useState(false);
  // Autre encodage que l'UTF-8 : affiché, mais jamais réécrit.
  const [foreignEncoding, setForeignEncoding] = useState(false);
  // Recherche / remplacement : `find` arrive pré-rempli depuis la recherche globale.
  const [searching, setSearching] = useState(!!find);
  const [query, setQuery] = useState(find ?? "");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<FlatList<string>>(null);
  // Hauteur de ligne suivant la taille de police du système (sinon le texte agrandi est rogné).
  const rowHeight = Math.ceil(LINE_HEIGHT * Math.max(1, PixelRatio.getFontScale()));
  const dirtyRef = useRef(false);
  /** L'utilisateur a confirmé la sortie : ne pas redemander pendant qu'elle s'exécute. */
  const leavingRef = useRef(false);
  const loadedRef = useRef(false);
  /** Contenu du fichier sur le téléphone tel que l'éditeur l'a lu ou écrit (null : absent). */
  const diskRef = useRef<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const dirty = text !== original;
  // Saisie : sélection courante, annulations, panneaux.
  const inputRef = useRef<TextInput>(null);
  const selRef = useRef({ start: 0, end: 0 });
  const historyRef = useRef(new History());
  const [cursorAt, setCursorAt] = useState(0);
  const [outline, setOutline] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [mark, setMark] = useState(-1);
  const [, setTabsVersion] = useState(0);
  const keyboardOpen = useKeyboardState().isVisible;
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    if (!c || isImage) {
      setLoading(false);
      return;
    }
    openTab(id, path);
    if (reloadKey) setDraft(id, path, null); // « Recharger » : la saisie est abandonnée
    const draft = getDraft(id, path);
    if (draft) {
      diskRef.current = draft.disk;
      setOriginal(draft.original);
      setText(draft.text);
      setEditing(!find && !line); // venu de la recherche : en lecture, pour voir le résultat
      setLoading(false);
      // Le fichier a pu changer depuis (synchro, conflit, terminal) : le dire tout de suite.
      readBytes(abs)
        .then((bytes) => {
          if ((bytes ? decodeUtf8(bytes) : null) === draft.disk) return;
          showAlert(t("g.editor.changedTitle"), t("g.code.draftStale"), [
            { text: t("g.code.keepDraft"), onPress: () => undefined },
            { text: t("g.editor.reload"), onPress: () => setReloadKey((k) => k + 1) },
          ]);
        })
        .catch(() => undefined);
      return;
    }
    (async () => {
      try {
        const info = await pathInfo(abs);
        if (!info.exists) {
          diskRef.current = null;
          setOriginal("");
          setText("");
          setEditing(true); // fichier à créer (ex : .git/info/exclude)
          return;
        }
        if (info.size > MAX_EDIT * 4) {
          closeTab(id, path); // pas d'onglet pour ce qui ne s'édite pas
          setBinary(info.size);
          return;
        }
        const bytes = (await readBytes(abs)) ?? new Uint8Array(0);
        if (isBinary(bytes)) {
          closeTab(id, path);
          setBinary(bytes.length);
          return;
        }
        const s = decodeUtf8(bytes);
        diskRef.current = s;
        setOriginal(s);
        setText(s);
        const foreign = exactText(bytes) === null;
        setForeignEncoding(foreign);
        setReadOnly(info.size > MAX_EDIT || foreign);
        if (!s.length) setEditing(true);
      } catch (e) {
        showAlert(path, describeError(e, t));
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abs, reloadKey]);

  // La saisie suit l'onglet : elle est retrouvée en revenant sur le fichier.
  useEffect(() => {
    if (!c || loading || isImage || binary !== null) return;
    setDraft(id, path, dirty ? { text, original, disk: diskRef.current } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, original, loading]);

  // Avertit avant de quitter avec des modifications non enregistrées.
  useEffect(() => {
    const unsub = navigation.addListener("beforeRemove" as any, (e: any) => {
      // Changement d'onglet (« REPLACE ») : chaque saisie reste dans le sien.
      if (e.data.action.type === "REPLACE" || leavingRef.current) return;
      if (!dirtyRef.current) {
        const waiting = openPaths(id).filter((p) => p !== path && getDraft(id, p));
        if (!waiting.length) return;
        e.preventDefault();
        showConfirm({
          title: t("g.code.draftsTitle"),
          message: t("g.code.draftsBody", { files: waiting.join(", ") }),
          confirmText: t("g.code.leave"),
          cancelText: t("msg.cancel"),
          onConfirm: () => {
            leavingRef.current = true;
            navigation.dispatch(e.data.action);
          },
        });
        return;
      }
      e.preventDefault();
      showConfirm({
        title: t("g.editor.unsavedTitle"),
        message: t("g.editor.unsavedBody"),
        confirmText: t("g.editor.discard"),
        cancelText: t("msg.cancel"),
        destructive: true,
        onConfirm: () => {
          dirtyRef.current = false;
          setDraft(id, path, null);
          navigation.dispatch(e.data.action);
        },
      });
    });
    return unsub;
  }, [navigation, t, id, path]);

  // Fichier modifié pendant qu'on était ailleurs (remplacement global, terminal, Git) :
  // relu s'il n'y a pas de saisie en cours. Sinon, l'enregistrement préviendra.
  useFocusEffect(
    useCallback(() => {
      if (!c || isImage || !loadedRef.current) return;
      readBytes(abs)
        .then((bytes) => {
          if (!dirtyRef.current && bytes && !isBinary(bytes) && decodeUtf8(bytes) !== diskRef.current) setReloadKey((k) => k + 1);
        })
        .catch(() => undefined);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [abs])
  );
  useEffect(() => {
    if (!loading) loadedRef.current = true;
  }, [loading]);

  // Ouvert sur un symbole : la ligne est montrée une fois le fichier affiché.
  useEffect(() => {
    const target = Number(line);
    if (loading || !line || !Number.isInteger(target) || target < 0) return;
    jumpTo(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const palette = useMemo(
    () => ({ comment: colors.codeComment, string: colors.codeString, number: colors.codeNumber, keyword: colors.codeKeyword }),
    [colors]
  );
  const hash = HASH_COMMENT.test(path);
  const plain = NO_HIGHLIGHT.test(path) || text.length > 400000;
  const lines = useMemo(() => (editing ? [] : text.split("\n")), [text, editing]);
  const gutter = String(lines.length).length * 8 + 14;

  const matches = useMemo(() => (searching && !editing ? findMatches(text, query, caseSensitive) : []), [searching, editing, text, query, caseSensitive]);
  const current = matches.length ? Math.min(cursor, matches.length - 1) : -1;
  const matchedLines = useMemo(() => new Set(matches.map((m) => m.line)), [matches]);
  const currentLine = current >= 0 ? matches[current].line : -1;
  useEffect(() => {
    if (currentLine < 0) return;
    const timer = setTimeout(() => listRef.current?.scrollToIndex({ index: currentLine, viewPosition: 0.3, animated: false }), 50);
    return () => clearTimeout(timer);
  }, [currentLine]);

  const unit = useMemo(() => indentUnit(original, path), [original, path]);
  const suggestions = useMemo(
    () => (editing && !readOnly ? completions(text, cursorAt, path) : { prefix: "", items: [] as string[] }),
    [editing, readOnly, text, cursorAt, path]
  );
  const checked = useDeferredValue(text);
  const problem = useMemo(() => (loading || isImage || binary !== null ? null : diagnose(checked, path)), [checked, loading, isImage, binary, path]);
  const outlineSymbols = useMemo(() => (outline ? symbols(text, path) : []), [outline, text, path]);
  const changes = useMemo(() => (showDiff ? unifiedDiff(original, text) : null), [showDiff, original, text]);

  const selection = () => ({
    start: Math.min(selRef.current.start, text.length),
    end: Math.min(selRef.current.end, text.length),
  });

  function select(start: number, end: number) {
    selRef.current = { start, end };
    setCursorAt(start);
    // Après le rendu du nouveau texte, sinon Android replace le curseur.
    requestAnimationFrame(() => inputRef.current?.setSelection(start, end));
  }

  function place(next: Edit) {
    setText(next.text);
    select(next.start, next.end);
  }

  function apply(operation: (e: Edit) => Edit) {
    const before = { text, ...selection() };
    const next = operation(before);
    if (next === before) return;
    if (next.text !== text) historyRef.current.record(before, Date.now(), false);
    place(next);
  }

  function type(value: string) {
    const before = { text, ...selection() };
    historyRef.current.record(before, Date.now(), true);
    const indented = autoIndent(text, value, before.start, unit, path);
    if (indented) place(indented);
    else setText(value);
  }

  function travel(direction: "undo" | "redo") {
    const state = historyRef.current[direction]({ text, ...selection() });
    if (state) place(state);
  }

  /** Remplacement ou proposition de l'IA : annulable comme une frappe. */
  function change(value: string) {
    historyRef.current.record({ text, ...selection() }, Date.now(), false);
    setText(value);
  }

  function complete(word: string) {
    apply((e) => insert({ ...e, start: e.start - suggestions.prefix.length }, word));
  }

  const keys: CodeKey[] = [
    { label: "⇥", hint: t("g.code.indent"), onPress: () => apply((e) => indent(e, unit)) },
    { label: "⇤", hint: t("g.code.outdent"), onPress: () => apply((e) => outdent(e, unit)) },
    { label: "↶", hint: t("g.code.undo"), onPress: () => travel("undo") },
    { label: "↷", hint: t("g.code.redo"), onPress: () => travel("redo") },
    ...[["(", ")"], ["{", "}"], ["[", "]"], ['"', '"'], ["'", "'"], ["<", ">"]].map(([open, close]) => ({
      label: `${open}${close}`,
      hint: `${open}${close}`,
      onPress: () => apply((e) => pair(e, open, close)),
    })),
    ...[";", "=", "/", "|", "&", "!", "$", "_"].map((c) => ({ label: c, hint: c, onPress: () => apply((e) => insert(e, c)) })),
    { label: "//", hint: t("g.code.comment"), onPress: () => apply((e) => toggleComment(e, path)) },
    { label: "⧉", hint: t("g.code.duplicate"), onPress: () => apply(duplicateLines) },
  ];

  function jumpTo(target: number) {
    setOutline(false);
    // Laisse le panneau se fermer avant de déplacer la vue.
    setTimeout(() => {
      if (editing) {
        const at = offsetOfLine(text, target);
        inputRef.current?.focus();
        select(at, at);
      } else {
        setMark(target);
        // Au-delà de la fin (fichier raccourci depuis la recherche) : dernière ligne.
        const last = Math.max(0, text.split("\n").length - 1);
        listRef.current?.scrollToIndex({ index: Math.min(target, last), viewPosition: 0.3, animated: false });
      }
    }, 300);
  }

  function switchTab(next: string) {
    if (next === path) return;
    router.replace({ pathname: "/repo/[id]/editor", params: { id, path: next } } as any);
  }

  function dismissTab(target: string) {
    const close = () => {
      const others = openPaths(id).filter((p) => p !== target);
      closeTab(id, target);
      setTabsVersion((v) => v + 1);
      if (target !== path) return;
      dirtyRef.current = false;
      if (others.length) router.replace({ pathname: "/repo/[id]/editor", params: { id, path: others[others.length - 1] } } as any);
      else router.back();
    };
    if (!(target === path ? dirty : getDraft(id, target))) return close();
    showConfirm({
      title: t("g.editor.unsavedTitle"),
      message: t("g.editor.unsavedBody"),
      confirmText: t("g.editor.discard"),
      cancelText: t("msg.cancel"),
      destructive: true,
      onConfirm: close,
    });
  }

  function step(delta: number) {
    if (matches.length) setCursor((current + delta + matches.length) % matches.length);
  }

  function replaceCurrent() {
    if (current >= 0 && !readOnly) change(replaceMatch(text, matches[current], replacement));
  }

  function replaceAllMatches() {
    if (!matches.length || readOnly) return;
    showConfirm({
      title: t("g.find.replaceAll"),
      message: t("g.find.replaceAllBody", { n: matches.length }),
      confirmText: t("g.find.replaceAll"),
      cancelText: t("msg.cancel"),
      onConfirm: () => change(replaceEvery(text, query, replacement, caseSensitive).text),
    });
  }

  function toggleSearch() {
    if (!searching) setEditing(false);
    setSearching((v) => !v);
  }

  /** Écrit sous le verrou du dépôt, sans écraser en silence une version plus récente. */
  async function writeFile(next: string, force = false) {
    setSaving(true);
    try {
      const written = await runExclusive(id, async () => {
        if (!force) {
          const bytes = await readBytes(abs);
          if (changedSinceLoad(bytes ? decodeUtf8(bytes) : null, diskRef.current, next)) return false;
        }
        await writeTextDeep(abs, next);
        return true;
      });
      if (!written) {
        showAlert(t("g.editor.changedTitle"), t("g.editor.changedBody"), [
          { text: t("msg.cancel"), onPress: () => undefined },
          { text: t("g.editor.reload"), onPress: () => setReloadKey((k) => k + 1) },
          { text: t("g.editor.overwrite"), onPress: () => void writeFile(next, true) },
        ]);
        return;
      }
      diskRef.current = next;
      setOriginal(next);
      setEditing(false);
    } catch (e) {
      showAlert(t("g.editor.save"), describeError(e, t));
    } finally {
      setSaving(false);
    }
  }

  function save() {
    void writeFile(text);
  }

  async function runAi(values: Record<string, string>) {
    const instruction = (values.instruction ?? "").trim();
    setAskAi(false);
    if (!instruction || !ai) return;
    setAiBusy(true);
    try {
      const next = await aiEditFile(ai, path, text, instruction, lang ?? "fr");
      setProposal({ text: next, diff: unifiedDiff(text, next), instruction });
    } catch (e) {
      showAlert(t("ai.editFile"), aiErrorText(e, t));
    } finally {
      setAiBusy(false);
    }
  }

  async function acceptProposal() {
    const p = proposal;
    setProposal(null);
    if (!p) return;
    change(p.text);
    await writeFile(p.text);
  }

  if (!c) return null;
  const name = path.split("/").pop() ?? path;

  // Les saisies non enregistrées sont affichées : rien à enregistrer avant.
  const previewButton = isPreviewable(path) ? (
    <IconBtn
      icon="play"
      label={t("g.web.open")}
      onPress={() => {
        Keyboard.dismiss();
        router.push({ pathname: "/repo/[id]/web-preview", params: { id, path } } as any);
      }}
    />
  ) : null;

  // Un SVG s'affiche comme image, sans onglets : son bouton d'aperçu est dans l'en-tête.
  const right = isImage ? previewButton : binary !== null ? null : (
    <View style={{ flexDirection: "row" }}>
      {aiReady(ai) && !foreignEncoding && !path.startsWith(".git/") ? (
        aiBusy ? (
          <ActivityIndicator size="small" color={colors.ai} style={{ paddingHorizontal: 8 }} />
        ) : (
          <IconBtn icon="zap" label={t("a11y.askAi")} color={colors.ai} onPress={() => setAskAi(true)} />
        )
      ) : null}
      {dirty ? <IconBtn icon="save" label={t("a11y.save")} color={colors.accent} onPress={save} disabled={saving} /> : null}
      <IconBtn icon="search" label={t("a11y.find")} color={searching ? colors.accent : undefined} onPress={toggleSearch} />
      {readOnly ? null : (
        <IconBtn
          icon={editing ? "eye" : "edit-2"}
          label={t(editing ? "a11y.preview" : "a11y.edit")}
          onPress={() => {
            setSearching(false);
            setEditing((v) => !v);
          }}
        />
      )}
    </View>
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding">
      <AppBackground />
      <ScreenHeader art="editor" title={name + (dirty ? " •" : "")} subtitle={path} right={right} onBack={() => router.back()} />
      {isImage || binary !== null ? null : (
        <EditorTabs paths={openPaths(id)} active={path} isDirty={(p) => (p === path ? dirty : !!getDraft(id, p))} onSelect={switchTab} onClose={dismissTab}>
          {dirty ? <IconBtn icon="file-text" label={t("g.code.myChanges")} onPress={() => setShowDiff(true)} /> : null}
          <IconBtn icon="list" label={t("g.code.outline")} onPress={() => setOutline(true)} />
          {previewButton}
        </EditorTabs>
      )}
      {problem ? (
        <Pressable accessibilityRole="button" onPress={() => jumpTo(problem.line)} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
          <Text style={{ color: colors.warning, fontSize: 12 }}>{t(`g.code.problem.${problem.kind}`, { n: problem.line + 1, c: problem.char ?? "" })}</Text>
        </Pressable>
      ) : null}
      {readOnly ? <Text style={{ color: colors.warning, fontSize: 11, paddingHorizontal: 12, paddingTop: 6 }}>{t(foreignEncoding ? "g.editor.encoding" : "g.editor.readOnly")}</Text> : null}
      {searching && !editing && binary === null && !isImage ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 8, gap: 6, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <TextInput
              accessibilityLabel={t("g.find.query")}
              value={query}
              onChangeText={(v) => {
                setQuery(v);
                setCursor(0);
              }}
              placeholder={t("g.find.query")}
              placeholderTextColor={colors.mutedForeground}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={!find}
              style={{ flex: 1, minHeight: 40, color: colors.foreground, fontFamily: MONO, fontSize: 13, backgroundColor: colors.input, borderRadius: 8, paddingHorizontal: 10 }}
            />
            <Text style={{ color: colors.mutedForeground, fontSize: 11, minWidth: 48, textAlign: "center" }}>
              {matches.length ? `${current + 1}/${matches.length}` : "0"}
            </Text>
            <IconBtn icon="chevron-up" label={t("g.find.previous")} onPress={() => step(-1)} disabled={!matches.length} />
            <IconBtn icon="chevron-down" label={t("g.find.next")} onPress={() => step(1)} disabled={!matches.length} />
            <IconBtn icon="type" label={t("g.find.case")} color={caseSensitive ? colors.accent : colors.mutedForeground} onPress={() => setCaseSensitive((v) => !v)} />
          </View>
          {readOnly ? null : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <TextInput
                accessibilityLabel={t("g.find.replacement")}
                value={replacement}
                onChangeText={setReplacement}
                placeholder={t("g.find.replacement")}
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                style={{ flex: 1, minHeight: 40, color: colors.foreground, fontFamily: MONO, fontSize: 13, backgroundColor: colors.input, borderRadius: 8, paddingHorizontal: 10 }}
              />
              <Btn small label={t("g.find.replace")} onPress={replaceCurrent} disabled={current < 0} />
              <Btn small label={t("g.find.all")} onPress={replaceAllMatches} disabled={!matches.length} />
            </View>
          )}
        </View>
      ) : null}
      {loading ? (
        <ActivityIndicator color={colors.accent} style={{ marginTop: 30 }} />
      ) : isImage ? (
        <ScrollView maximumZoomScale={5} minimumZoomScale={1} contentContainerStyle={{ flexGrow: 1 }} centerContent>
          <Image source={{ uri: toUri(abs) }} style={{ flex: 1, minHeight: 300 }} contentFit="contain" />
        </ScrollView>
      ) : binary !== null ? (
        <Text style={{ color: colors.mutedForeground, padding: 20, textAlign: "center" }}>{t("g.editor.binary", { size: binary })}</Text>
      ) : editing ? (
        <TextInput
          ref={inputRef}
          value={text}
          onChangeText={type}
          onSelectionChange={(e) => {
            selRef.current = e.nativeEvent.selection;
            setCursorAt(e.nativeEvent.selection.start);
          }}
          multiline
          autoFocus={!original}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          textAlignVertical="top"
          style={{
            flex: 1,
            color: colors.foreground,
            fontFamily: MONO,
            fontSize: 13,
            lineHeight: 19,
            padding: 12,
            paddingBottom: 12,
          }}
        />
      ) : (
        <ScrollView horizontal style={{ flex: 1 }} contentContainerStyle={{ minWidth: "100%" }}>
          <FlatList
            ref={listRef}
            data={lines}
            extraData={`${currentLine}|${matchedLines.size}|${query}|${mark}`}
            getItemLayout={(_, index) => ({ length: rowHeight, offset: rowHeight * index + 8, index })}
            keyExtractor={(_, i) => String(i)}
            style={{ flex: 1 }}
            initialNumToRender={60}
            windowSize={15}
            contentContainerStyle={{ paddingVertical: 8, paddingBottom: insets.bottom + 30 }}
            renderItem={({ item, index }) => (
              <View
                style={{
                  flexDirection: "row",
                  height: rowHeight,
                  backgroundColor: index === currentLine || index === mark ? withAlpha(colors.amber, 0.3) : matchedLines.has(index) ? withAlpha(colors.amber, 0.13) : "transparent",
                }}
              >
                <Text style={{ width: gutter, textAlign: "right", paddingRight: 10, color: colors.mutedForeground, fontFamily: MONO, fontSize: 12, lineHeight: 19 }}>
                  {index + 1}
                </Text>
                <Text numberOfLines={1} style={{ color: colors.foreground, fontFamily: MONO, fontSize: 13, lineHeight: LINE_HEIGHT, paddingRight: 16 }}>
                  {plain
                    ? item
                    : tokenize(item, hash, palette).map((tk, i) =>
                        tk.c ? (
                          <Text key={i} style={{ color: tk.c }}>
                            {tk.s}
                          </Text>
                        ) : (
                          tk.s
                        )
                      )}
                </Text>
              </View>
            )}
          />
        </ScrollView>
      )}
      {editing && !readOnly && !loading && binary === null && !isImage ? (
        <View style={{ paddingBottom: keyboardOpen ? 0 : insets.bottom }}>
          <CodeKeys suggestions={suggestions.items} onPick={complete} keys={keys} />
        </View>
      ) : null}
      <OutlineModal visible={outline} symbols={outlineSymbols} lineCount={text.split("\n").length} onPick={jumpTo} onClose={() => setOutline(false)} />
      <DiffApprovalModal
        visible={showDiff}
        title={name}
        diff={changes}
        icon="file-text"
        acceptLabel={t("g.editor.save")}
        rejectLabel={t("g.code.close")}
        onAccept={() => {
          setShowDiff(false);
          save();
        }}
        onReject={() => setShowDiff(false)}
      />
      <PromptModal
        visible={askAi}
        title={t("ai.editFile")}
        fields={[{ key: "instruction", label: t("ai.instruction"), placeholder: t("ai.instructionPh") }]}
        confirmText={t("ai.run")}
        cancelText={t("msg.cancel")}
        onConfirm={runAi}
        onClose={() => setAskAi(false)}
      />
      <DiffApprovalModal
        visible={!!proposal}
        title={proposal ? `${name} — ${proposal.instruction}` : ""}
        diff={proposal?.diff ?? null}
        onAccept={acceptProposal}
        onReject={() => setProposal(null)}
      />
    </KeyboardAvoidingView>
  );
}
