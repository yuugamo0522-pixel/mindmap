import { AnimatePresence, motion } from "motion/react";
import { ChevronLeft, Ellipsis, Eye, LogOut, Palette, Redo2, Scan, Share, Sparkles, Trash2, Undo2, Users, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Layout, MapDoc } from "../../shared/doc";
import { ApiError, api, type MapFull, type Person, type User } from "../api";
import { MapEngine, PALETTE, type SelInfo } from "../engine/engine";
import { LiveSync, type LiveStatus, type Peer } from "../live";
import { go } from "../router";
import { listCache, mapCache, setListCache } from "../store";
import { Avatar, IconButton, peerColor } from "./common";
import { AddChildIcon, AddSiblingIcon, LayoutBothIcon, LayoutRightIcon } from "./icons";
import { toast } from "./toast";

const spring = { type: "spring" as const, stiffness: 520, damping: 34 };

const SYNC_LABEL: Record<LiveStatus, string> = { saved: "保存済み", saving: "保存中", offline: "保存できていません" };

/** スマホなら共有の画面(LINE など)を開き、ほかはリンクをコピーする */
async function sendLink(url: string) {
  const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
  if (nav.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await nav.share({ url });
      return;
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast({ tone: "ok", text: "リンクをコピーしました" });
  } catch {
    toast({ tone: "ok", text: url, ms: 6000 });
  }
}

export function Editor({ id, fresh, user }: { id: string; fresh: boolean; user: User }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engRef = useRef<MapEngine | null>(null);
  const liveRef = useRef<LiveSync | null>(null);
  const [map, setMap] = useState<MapFull | null>(mapCache.get(id) ?? null);
  const [sel, setSel] = useState<SelInfo | null>(null);
  const [editing, setEditing] = useState(false);
  const [hist, setHist] = useState({ canUndo: false, canRedo: false });
  const [sync, setSync] = useState<LiveStatus>("saved");
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [layout, setLayout] = useState<Layout>(map?.doc.layout ?? "both");
  const [shareToken, setShareToken] = useState<string | null>(map?.shareToken ?? null);
  const [editToken, setEditToken] = useState<string | null>(map?.editToken ?? null);
  const [members, setMembers] = useState<Person[]>(map?.members ?? []);
  const [peers, setPeers] = useState<Peer[]>([]);
  const owner = (map?.role ?? "owner") === "owner";

  const cacheDoc = (doc: MapDoc) => {
    const cached = mapCache.get(id);
    if (cached) mapCache.set(id, { ...cached, doc, title: doc.title });
  };

  const leave = (text?: string) => {
    mapCache.delete(id);
    if (listCache) setListCache(listCache.filter((m) => m.id !== id));
    go("/", true);
    if (text) toast({ tone: "warn", text });
  };

  // ---- 読み込む(手元の控えがあれば先に出し、持ち主・共有の様子は毎回取り直す) ----
  useEffect(() => {
    let alive = true;
    api
      .get(id)
      .then(({ map: m }) => {
        if (!alive) return;
        setShareToken(m.shareToken);
        setEditToken(m.editToken);
        setMembers(m.members);
        const cached = mapCache.get(id);
        mapCache.set(id, cached ? { ...m, doc: cached.doc, title: cached.doc.title } : m);
        setMap((cur) => (cur ? { ...m, doc: cur.doc } : m));
        if (!cached) setLayout(m.doc.layout ?? "both");
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && (e.status === 404 || e.status === 401)) leave();
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // ---- 描く部分と、みんなで書く通信を作る ----
  useEffect(() => {
    if (!map || !hostRef.current) return;
    const live = new LiveSync(id, map.doc, {
      onRemote: (doc, ops) => {
        engRef.current?.applyRemote(doc, ops);
        setLayout(doc.layout ?? "both");
        cacheDoc(doc);
      },
      onStatus: setSync,
      onPeers: setPeers,
      onGone: (why) => leave(why === "deleted" ? "このマップは消されました" : "このマップは書けなくなりました"),
      onTooLarge: () => toast({ tone: "warn", text: "これ以上は入りません" }),
    });
    liveRef.current = live;
    const eng = new MapEngine(hostRef.current, map.doc, {
      onChange: (doc) => {
        setLayout(doc.layout ?? "both");
        cacheDoc(doc);
        liveRef.current?.update(doc);
      },
      onSelect: (s) => {
        setSel(s);
        if (!s) setPalette(false);
        liveRef.current?.select(s?.id ?? null);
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
      live.close();
      liveRef.current = null;
      eng.destroy();
      engRef.current = null;
    };
    // map の中身が変わるたびに作り直さない(最初の1回だけ)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map?.id]);

  // ---- 隠れる時は、書きかけを確定して送る ----
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") engRef.current?.finishEdit(false);
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      engRef.current?.finishEdit(false);
      if (sync !== "saved") e.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide, { capture: true });
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide, { capture: true });
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [sync]);

  useEffect(() => {
    engRef.current?.setKeyboard(!menu && !sheet);
  }, [menu, sheet]);

  // 同じマップを開いている他の人(自分の別の端末は出さない)
  const others = useMemo(() => {
    const seen = new Set<string>();
    return peers.filter((p) => p.uid !== user.id && !seen.has(p.uid) && (seen.add(p.uid), true));
  }, [peers, user.id]);

  useEffect(() => {
    engRef.current?.setPeers(
      peers
        .filter((p) => p.uid !== user.id && p.sel)
        .map((p) => ({ sel: p.sel!, color: peerColor(p.uid), label: (p.name || "?").slice(0, 1).toUpperCase(), name: p.name })),
    );
  }, [peers, user.id]);

  const back = async () => {
    engRef.current?.finishEdit(false);
    await liveRef.current?.settle(3000);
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

  const openSheet = () => {
    setMenu(false);
    setSheet(true);
    // 入った人を取り直す
    api
      .get(id)
      .then(({ map: m }) => {
        setMembers(m.members);
        setEditToken(m.editToken);
        setShareToken(m.shareToken);
      })
      .catch(() => {});
  };

  const toggleView = async () => {
    try {
      const { shareToken: t } = await api.share(id, !shareToken);
      setShareToken(t);
      if (t) await sendLink(`${location.origin}/s/${t}`);
    } catch {
      toast({ tone: "warn", text: "できませんでした" });
    }
  };

  const toggleEdit = async () => {
    try {
      const { editToken: t } = await api.editShare(id, !editToken);
      setEditToken(t);
      if (!t) setMembers([]);
      if (t) await sendLink(`${location.origin}/j/${t}`);
    } catch {
      toast({ tone: "warn", text: "できませんでした" });
    }
  };

  const deleteMap = async () => {
    setMenu(false);
    try {
      liveRef.current?.close();
      await api.remove(id);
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

  const leaveMap = async () => {
    setMenu(false);
    try {
      engRef.current?.finishEdit(false);
      await liveRef.current?.settle(2000);
      liveRef.current?.close();
      await api.remove(id);
      leave();
    } catch {
      toast({ tone: "warn", text: "できませんでした" });
    }
  };

  const tools = sel && !editing;
  const shown = others.slice(0, 3);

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
          <span className={`sync ${sync === "offline" ? "error" : sync}`} role="img" aria-label={SYNC_LABEL[sync]} />
        </div>
        <div className="tb-right">
          <div className="peers" role="group" aria-label="いま開いている人">
            <AnimatePresence initial={false}>
              {shown.map((p, k) => (
                <motion.span
                  key={p.uid}
                  className="peer-av"
                  style={{ zIndex: 10 - k, ["--pc" as string]: peerColor(p.uid) }}
                  initial={{ scale: 0, opacity: 0, x: 12 }}
                  animate={{ scale: 1, opacity: 1, x: 0 }}
                  exit={{ pointerEvents: "none", scale: 0, opacity: 0 }}
                  transition={{ type: "spring", stiffness: 420, damping: 22 }}
                  layout
                >
                  <Avatar name={p.name} pic={p.pic} size={30} label={p.name || "だれか"} color={peerColor(p.uid)} />
                </motion.span>
              ))}
              {others.length > 3 && (
                <motion.span key="more" className="peer-more" initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ pointerEvents: "none", scale: 0 }}>
                  +{others.length - 3}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
          <div className="glass pillbar">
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
                      {owner ? (
                        <>
                          <button type="button" role="menuitem" className="row" onClick={openSheet}>
                            <Users size={18} aria-hidden />
                            <span>共有</span>
                            {(editToken || shareToken) && <i className="dot-on" aria-hidden />}
                          </button>
                          <button type="button" role="menuitem" className="row danger" onClick={deleteMap}>
                            <Trash2 size={18} aria-hidden />
                            <span>マップを削除</span>
                          </button>
                        </>
                      ) : (
                        <button type="button" role="menuitem" className="row danger" onClick={leaveMap}>
                          <LogOut size={18} aria-hidden />
                          <span>抜ける</span>
                        </button>
                      )}
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {sheet && (
          <>
            <motion.div className="scrim dim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ pointerEvents: "none", opacity: 0 }} onClick={() => setSheet(false)} />
            <motion.div
              className="sheet glass"
              role="dialog"
              aria-label="共有"
              initial={{ y: "110%" }}
              animate={{ y: 0 }}
              exit={{ pointerEvents: "none", y: "110%", transition: { duration: 0.22 } }}
              transition={{ type: "spring", stiffness: 380, damping: 34 }}
              drag="y"
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0, bottom: 0.6 }}
              onDragEnd={(_, info) => {
                if (info.offset.y > 80 || info.velocity.y > 500) setSheet(false);
              }}
            >
              <span className="grip" aria-hidden />
              <div className="people" role="group" aria-label="書ける人">
                <AnimatePresence initial={true}>
                  {[map?.owner ?? { id: user.id, name: user.name, picture: user.picture }, ...members].map((p, k) => (
                    <motion.span
                      key={p.id}
                      className="person"
                      initial={{ scale: 0, opacity: 0, y: 10 }}
                      animate={{ scale: 1, opacity: 1, y: 0 }}
                      exit={{ pointerEvents: "none", scale: 0, opacity: 0 }}
                      transition={{ type: "spring", stiffness: 420, damping: 22, delay: Math.min(k, 8) * 0.04 }}
                    >
                      <Avatar name={p.name} pic={p.picture} size={40} label={p.name || "だれか"} color={peerColor(p.id)} />
                      {others.some((o) => o.uid === p.id) && <i className="here" aria-hidden />}
                    </motion.span>
                  ))}
                </AnimatePresence>
              </div>
              <div className="share-row">
                <Users size={20} aria-hidden />
                <span>一緒に書く</span>
                <AnimatePresence>
                  {editToken && (
                    <motion.span initial={{ scale: 0, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ pointerEvents: "none", scale: 0, opacity: 0 }} transition={spring}>
                      <IconButton label="書けるリンクを送る" onClick={() => sendLink(`${location.origin}/j/${editToken}`)}>
                        <Share size={19} aria-hidden />
                      </IconButton>
                    </motion.span>
                  )}
                </AnimatePresence>
                <button type="button" role="switch" aria-checked={!!editToken} aria-label="一緒に書く" className={`switch${editToken ? " on" : ""}`} onClick={toggleEdit} />
              </div>
              <div className="share-row">
                <Eye size={20} aria-hidden />
                <span>見るだけ</span>
                <AnimatePresence>
                  {shareToken && (
                    <motion.span initial={{ scale: 0, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ pointerEvents: "none", scale: 0, opacity: 0 }} transition={spring}>
                      <IconButton label="見るリンクを送る" onClick={() => sendLink(`${location.origin}/s/${shareToken}`)}>
                        <Share size={19} aria-hidden />
                      </IconButton>
                    </motion.span>
                  )}
                </AnimatePresence>
                <button type="button" role="switch" aria-checked={!!shareToken} aria-label="見るだけ" className={`switch${shareToken ? " on" : ""}`} onClick={toggleView} />
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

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
