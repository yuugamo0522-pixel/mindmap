import { AnimatePresence, motion } from "motion/react";
import { ChevronLeft, Ellipsis, Link2, Palette, Redo2, Scan, Sparkles, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Layout, MapDoc } from "../../shared/doc";
import { ApiError, api, type MapFull } from "../api";
import { MapEngine, PALETTE, type SelInfo } from "../engine/engine";
import { go } from "../router";
import { listCache, mapCache, setListCache } from "../store";
import { IconButton } from "./common";
import { AddChildIcon, AddSiblingIcon, LayoutBothIcon, LayoutRightIcon } from "./icons";
import { toast } from "./toast";

type Sync = "saved" | "saving" | "error";

const spring = { type: "spring" as const, stiffness: 520, damping: 34 };

export function Editor({ id, fresh }: { id: string; fresh: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engRef = useRef<MapEngine | null>(null);
  const [map, setMap] = useState<MapFull | null>(mapCache.get(id) ?? null);
  const [sel, setSel] = useState<SelInfo | null>(null);
  const [editing, setEditing] = useState(false);
  const [hist, setHist] = useState({ canUndo: false, canRedo: false });
  const [sync, setSync] = useState<Sync>("saved");
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [layout, setLayout] = useState<Layout>(map?.doc.layout ?? "both");
  const [shareToken, setShareToken] = useState<string | null>(map?.shareToken ?? null);

  const version = useRef(map?.version ?? 0);
  const pending = useRef<MapDoc | null>(null);
  const inflight = useRef(false);
  const timer = useRef(0);
  const retry = useRef(0);

  // ---- 読み込む ----
  useEffect(() => {
    if (map) return;
    let alive = true;
    api
      .get(id)
      .then(({ map }) => {
        if (!alive) return;
        mapCache.set(id, map);
        version.current = map.version;
        setLayout(map.doc.layout ?? "both");
        setShareToken(map.shareToken);
        setMap(map);
      })
      .catch(() => {
        if (alive) go("/", true);
      });
    return () => {
      alive = false;
    };
  }, [id, map]);

  // ---- 保存(0.6秒まとめて・版がずれたら今の手元を正にして出し直す) ----
  const flush = useCallback(
    async (keepalive = false) => {
      clearTimeout(timer.current);
      if (inflight.current || !pending.current) return;
      const doc = pending.current;
      pending.current = null;
      inflight.current = true;
      try {
        const r = await api.save(id, doc, version.current, keepalive);
        version.current = r.version;
        const cached = mapCache.get(id);
        if (cached) mapCache.set(id, { ...cached, doc, title: doc.title, version: r.version, updatedAt: r.updatedAt });
        retry.current = 0;
        inflight.current = false;
        if (pending.current) void flush();
        else setSync("saved");
      } catch (e) {
        inflight.current = false;
        if (!pending.current) pending.current = doc;
        if (e instanceof ApiError && e.status === 409) {
          const server = (e.data.map as MapFull | undefined)?.version;
          if (typeof server === "number") version.current = server;
          void flush();
          return;
        }
        if (e instanceof ApiError && e.status === 404) {
          go("/", true);
          return;
        }
        setSync("error");
        retry.current = Math.min(retry.current + 1, 5);
        timer.current = window.setTimeout(() => void flush(), 1500 * retry.current);
      }
    },
    [id],
  );

  const queue = useCallback(
    (doc: MapDoc) => {
      pending.current = doc;
      setSync("saving");
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), 600);
    },
    [flush],
  );

  // ---- 描く部分を作る ----
  useEffect(() => {
    if (!map || !hostRef.current) return;
    const eng = new MapEngine(hostRef.current, map.doc, {
      onChange: (doc) => {
        setLayout(doc.layout ?? "both");
        queue(doc);
      },
      onSelect: (s) => {
        setSel(s);
        if (!s) setPalette(false);
      },
      onEditing: setEditing,
      onHistory: setHist,
      onRemoved: () => toast({ undo: () => engRef.current?.undo() }),
    });
    engRef.current = eng;
    if (fresh) {
      eng.select("root");
      eng.startEdit("root", true);
      history.replaceState(null, "", `/m/${id}`);
    }
    return () => {
      eng.destroy();
      engRef.current = null;
    };
    // map の中身が変わるたびに作り直さない(最初の1回だけ)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map?.id]);

  // ---- 閉じる時・隠れる時は、すぐ保存 ----
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        engRef.current?.finishEdit(false);
        void flush(true);
      } else if (!pending.current && !inflight.current) {
        // 戻ってきた時、ほかの端末で変わっていれば取り込む
        api
          .get(id)
          .then(({ map: m }) => {
            if (m.version > version.current && !pending.current && !inflight.current && !engRef.current?.isEditing()) {
              version.current = m.version;
              mapCache.set(id, m);
              engRef.current?.load(m.doc);
            }
          })
          .catch(() => {});
      }
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (pending.current || inflight.current) {
        void flush(true);
        e.preventDefault();
      }
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [flush, id]);

  useEffect(() => {
    engRef.current?.setKeyboard(!menu);
  }, [menu]);

  const back = async () => {
    engRef.current?.finishEdit(false);
    if (pending.current) await flush();
    const cur = engRef.current?.getDoc();
    if (cur && listCache) {
      setListCache(listCache.map((m) => (m.id === id ? { ...m, title: cur.title } : m)));
    }
    go("/");
  };

  const runAi = async () => {
    const eng = engRef.current;
    if (!eng || !sel || aiBusy) return;
    if (sel.root && !sel.text.trim()) {
      eng.startEdit("root");
      return;
    }
    const mode = sel.root && !sel.hasKids ? "tree" : "one";
    setAiBusy(true);
    eng.setLoading(sel.id);
    try {
      const { ideas } = await api.ideas({ path: eng.pathOf(sel.id), existing: eng.kidsOf(sel.id), mode });
      eng.setLoading(null);
      eng.addIdeas(sel.id, ideas);
    } catch (e) {
      eng.setLoading(null);
      toast({ tone: "warn", text: e instanceof ApiError && e.status === 429 ? "今日のAIはここまでです" : "AIが使えませんでした" });
    } finally {
      setAiBusy(false);
    }
  };

  const toggleShare = async () => {
    try {
      const on = !shareToken;
      const { shareToken: t } = await api.share(id, on);
      setShareToken(t);
      const cached = mapCache.get(id);
      if (cached) mapCache.set(id, { ...cached, shareToken: t });
      if (t) {
        const url = `${location.origin}/s/${t}`;
        try {
          await navigator.clipboard.writeText(url);
          toast({ tone: "ok", text: "リンクをコピーしました" });
        } catch {
          toast({ tone: "ok", text: url, ms: 6000 });
        }
      }
    } catch {
      toast({ tone: "warn", text: "できませんでした" });
    }
  };

  const deleteMap = async () => {
    setMenu(false);
    try {
      await api.remove(id);
      pending.current = null;
      mapCache.delete(id);
      if (listCache) setListCache(listCache.filter((m) => m.id !== id));
      go("/");
      toast({
        undo: () => {
          api
            .restore(id)
            .then(() => api.list())
            .then((r) => {
              setListCache(r.maps);
              go(`/m/${id}`);
            })
            .catch(() => toast({ tone: "warn", text: "戻せませんでした" }));
        },
      });
    } catch {
      toast({ tone: "warn", text: "消せませんでした" });
    }
  };

  const tools = sel && !editing;

  return (
    <motion.main
      className="editor"
      initial={{ opacity: 0, scale: 1.02 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ pointerEvents: "none", opacity: 0, scale: 0.98, transition: { duration: 0.16 } }}
      transition={{ type: "spring", stiffness: 240, damping: 28 }}
    >
      <div className="canvas" ref={hostRef} />

      <header className="topbar">
        <div className="tb-left">
          <IconButton label="戻る" className="glass" onClick={back}>
            <ChevronLeft size={24} aria-hidden />
          </IconButton>
          <span className={`sync ${sync}`} role="img" aria-label={sync === "saved" ? "保存済み" : sync === "saving" ? "保存中" : "保存できていません"} />
        </div>
        <div className="tb-right glass pillbar">
          <IconButton label="元に戻す" disabled={!hist.canUndo} onClick={() => engRef.current?.undo()}>
            <Undo2 size={20} aria-hidden />
          </IconButton>
          <IconButton label="やり直す" disabled={!hist.canRedo} onClick={() => engRef.current?.redo()}>
            <Redo2 size={20} aria-hidden />
          </IconButton>
          <div className="menu-anchor">
            <IconButton label="メニュー" active={menu} onClick={() => setMenu((v) => !v)} aria-expanded={menu}>
              <Ellipsis size={20} aria-hidden />
            </IconButton>
            <AnimatePresence>
              {menu && (
                <>
                  <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ pointerEvents: "none", opacity: 0 }} onClick={() => setMenu(false)} />
                  <motion.div
                    className="pop glass"
                    role="menu"
                    initial={{ opacity: 0, scale: 0.85, y: -8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ pointerEvents: "none", opacity: 0, scale: 0.9, y: -6, transition: { duration: 0.14 } }}
                    transition={spring}
                    style={{ transformOrigin: "top right" }}
                  >
                    <div className="seg" role="group" aria-label="並べ方">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={layout === "both"}
                        aria-label="左右に広げる"
                        className={layout === "both" ? "on" : ""}
                        onClick={() => engRef.current?.setLayout("both")}
                      >
                        <LayoutBothIcon size={24} />
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={layout === "right"}
                        aria-label="右に広げる"
                        className={layout === "right" ? "on" : ""}
                        onClick={() => engRef.current?.setLayout("right")}
                      >
                        <LayoutRightIcon size={24} />
                      </button>
                    </div>
                    <button type="button" role="menuitemcheckbox" aria-checked={!!shareToken} className="row" onClick={toggleShare}>
                      <Link2 size={18} aria-hidden />
                      <span>共有リンク</span>
                      <i className={`switch${shareToken ? " on" : ""}`} aria-hidden />
                    </button>
                    <button type="button" role="menuitem" className="row danger" onClick={deleteMap}>
                      <Trash2 size={18} aria-hidden />
                      <span>マップを削除</span>
                    </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {!tools && !editing && map && (
          <motion.div className="corner" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ pointerEvents: "none", opacity: 0, scale: 0.6 }} transition={spring}>
            <IconButton label="全体を見る" className="glass" onClick={() => engRef.current?.fit(true)}>
              <Scan size={21} aria-hidden />
            </IconButton>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {tools && (
          <motion.nav
            key="tools"
            className="toolbar glass refract"
            aria-label="選んだ箱"
            initial={{ opacity: 0, y: 40, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ pointerEvents: "none", opacity: 0, y: 30, scale: 0.94, transition: { duration: 0.16 } }}
            transition={spring}
            style={{ ["--c" as string]: sel.root ? "#4F7DFF" : PALETTE[sel.color % PALETTE.length] }}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              {palette ? (
                <motion.div key="pal" className="tb-row" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ pointerEvents: "none", opacity: 0, x: 24 }} transition={spring}>
                  {PALETTE.map((col, k) => (
                    <motion.button
                      key={col}
                      type="button"
                      className={`swatch${sel.color === k ? " on" : ""}`}
                      style={{ background: col }}
                      aria-label={`色${k + 1}`}
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      transition={{ ...spring, delay: k * 0.025 }}
                      whileTap={{ scale: 0.8 }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => engRef.current?.setColor(sel.id, k)}
                    />
                  ))}
                  <IconButton label="閉じる" onClick={() => setPalette(false)}>
                    <X size={20} aria-hidden />
                  </IconButton>
                </motion.div>
              ) : (
                <motion.div key="main" className="tb-row" initial={{ opacity: 0, x: -24 }} animate={{ opacity: 1, x: 0 }} exit={{ pointerEvents: "none", opacity: 0, x: -24 }} transition={spring}>
                  <IconButton label="右に足す" onClick={() => engRef.current?.addChild(sel.id)}>
                    <AddChildIcon size={24} />
                  </IconButton>
                  {!sel.root && (
                    <IconButton label="下に足す" onClick={() => engRef.current?.addSibling(sel.id)}>
                      <AddSiblingIcon size={24} />
                    </IconButton>
                  )}
                  <IconButton label="AIで広げる" className={`ai${aiBusy ? " busy" : ""}`} onClick={runAi} disabled={aiBusy}>
                    <Sparkles size={22} aria-hidden />
                  </IconButton>
                  {!sel.root && (
                    <IconButton label="色" onClick={() => setPalette(true)}>
                      <Palette size={21} aria-hidden />
                    </IconButton>
                  )}
                  {!sel.root && (
                    <IconButton label="消す" className="danger" onClick={() => engRef.current?.remove(sel.id)}>
                      <Trash2 size={21} aria-hidden />
                    </IconButton>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </motion.nav>
        )}
      </AnimatePresence>
    </motion.main>
  );
}
