import { AnimatePresence, motion } from "motion/react";
import { FileUp, LogOut, Plus, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type MapSummary, type User } from "../api";
import { IMPORT_ACCEPT, readImportFiles } from "../importer";
import { previewOf } from "../../shared/doc";
import { go } from "../router";
import { listCache, mapCache, setListCache } from "../store";
import { Avatar, IconButton, keepKeyboard, peerColor } from "./common";
import { Mark } from "./icons";
import { MiniMap } from "./MiniMap";
import { toast } from "./toast";

export function Home({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [maps, setMaps] = useState(listCache);
  const [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState(false);
  const [importing, setImporting] = useState<{ done: number; total: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    api
      .list()
      .then((r) => {
        if (!alive.current) return;
        setListCache(r.maps);
        setMaps(r.maps);
      })
      .catch(() => {
        if (alive.current && !maps) setMaps([]);
        toast({ tone: "warn", text: "読み込めませんでした" });
      });
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const create = async () => {
    if (creating) return;
    keepKeyboard();
    setCreating(true);
    try {
      const { map } = await api.create();
      mapCache.set(map.id, map);
      setListCache([{ id: map.id, title: "", preview: { b: [], c: [], s: [] }, updatedAt: map.updatedAt, members: 0 }, ...(listCache ?? [])]);
      go(`/m/${map.id}?new=1`);
    } catch {
      setCreating(false);
      (document.activeElement as HTMLElement | null)?.blur();
      toast({ tone: "warn", text: "作れませんでした" });
    }
  };

  /** 選んだファイルを読み、1つずつマップにする(3つずつ並べて送る) */
  const importFiles = async (files: File[]) => {
    if (!files.length || importing) return;
    setImporting({ done: 0, total: files.length });
    let maps: Awaited<ReturnType<typeof readImportFiles>>["maps"] = [];
    let failed: string[] = [];
    try {
      const r = await readImportFiles(files);
      maps = r.maps;
      failed = r.failed;
    } catch {
      failed = files.map((f) => f.name);
    }
    setImporting({ done: 0, total: maps.length });
    const made: MapSummary[] = [];
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < maps.length) {
        const m = maps[next++];
        try {
          const { map } = await api.create(m.doc);
          made.push({ id: map.id, title: map.title, preview: previewOf(map.doc), updatedAt: map.updatedAt, members: 0 });
        } catch {
          failed.push(m.from);
        }
        done++;
        if (alive.current) setImporting({ done, total: maps.length });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const list = [...made.reverse(), ...(listCache ?? [])];
    setListCache(list);
    if (alive.current) {
      setMaps(list);
      setImporting(null);
    }
    const cut = maps.some((m) => m.cut);
    if (!made.length) toast({ tone: "warn", text: "読めませんでした", ms: 4000 });
    else if (failed.length) toast({ tone: "warn", text: `${made.length}枚 取り込み・${failed.length}個は読めませんでした`, ms: 6000 });
    else toast({ tone: "ok", text: `${made.length}枚 取り込みました${cut ? "(大きい物は途中まで)" : ""}`, ms: 4000 });
  };

  return (
    <motion.main
      className="home"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ pointerEvents: "none", opacity: 0, scale: 0.97, transition: { duration: 0.18 } }}
      transition={{ type: "spring", stiffness: 260, damping: 28 }}
    >
      <header className="topbar">
        <div className="brand">
          <Mark size={34} />
        </div>
        <div className="menu-anchor">
          <IconButton label="アカウント" className="avatar glass" onClick={() => setMenu((v) => !v)} aria-expanded={menu}>
            {user.picture ? (
              <img src={user.picture} alt="" referrerPolicy="no-referrer" width={34} height={34} />
            ) : (
              <span className="initial">{(user.name || user.email || "?").slice(0, 1).toUpperCase()}</span>
            )}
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
                  transition={{ type: "spring", stiffness: 520, damping: 32 }}
                  style={{ transformOrigin: "top right" }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="row"
                    onClick={() => {
                      setMenu(false);
                      fileRef.current?.click();
                    }}
                  >
                    <FileUp size={18} aria-hidden />
                    <span>取り込む</span>
                  </button>
                  <button type="button" role="menuitem" className="row" onClick={onLogout}>
                    <LogOut size={18} aria-hidden />
                    <span>ログアウト</span>
                  </button>
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>
      </header>

      <input
        ref={fileRef}
        type="file"
        multiple
        accept={IMPORT_ACCEPT}
        hidden
        data-testid="import-input"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void importFiles(files);
        }}
      />

      <AnimatePresence>
        {importing && (
          <motion.div
            className="importing glass"
            role="status"
            aria-label="取り込み中"
            initial={{ opacity: 0, y: -12, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ pointerEvents: "none", opacity: 0, y: -8, scale: 0.95 }}
            transition={{ type: "spring", stiffness: 420, damping: 30 }}
          >
            <FileUp size={18} aria-hidden />
            <span className="num">{importing.total ? `${importing.done} / ${importing.total}` : "…"}</span>
            <span className="bar" aria-hidden>
              <motion.i animate={{ scaleX: importing.total ? importing.done / importing.total : 0.08 }} transition={{ type: "spring", stiffness: 200, damping: 30 }} />
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      <section className="grid" aria-label="マップ">
        <AnimatePresence initial={true}>
          {(maps ?? []).map((m, i) => (
            <motion.button
              layout
              key={m.id}
              type="button"
              className={`card glass${m.owner ? " shared" : ""}`}
              aria-label={m.title || "無題"}
              initial={{ opacity: 0, y: 18, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ pointerEvents: "none", opacity: 0, scale: 0.9 }}
              transition={{ type: "spring", stiffness: 380, damping: 30, delay: Math.min(i, 12) * 0.035 }}
              whileTap={{ scale: 0.96 }}
              whileHover={{ y: -3 }}
              onClick={() => go(`/m/${m.id}`)}
            >
              <div className="card-art">
                <MiniMap p={m.preview} />
              </div>
              <span className={`ttl${m.title ? "" : " none"}`}>{m.title || "—"}</span>
              {m.owner ? (
                <span className="card-badge" aria-hidden>
                  <Avatar name={m.owner.name} pic={m.owner.picture} size={24} color={peerColor(m.owner.id)} />
                </span>
              ) : m.members ? (
                <span className="card-badge people" aria-hidden>
                  <Users size={13} strokeWidth={2.4} />
                  {m.members}
                </span>
              ) : null}
            </motion.button>
          ))}
        </AnimatePresence>
      </section>

      <motion.button
        type="button"
        className={`fab glass refract${maps && maps.length === 0 ? " pulse" : ""}`}
        aria-label="新しいマップ"
        onClick={create}
        initial={{ scale: 0, rotate: -90 }}
        animate={{ scale: 1, rotate: 0 }}
        transition={{ type: "spring", stiffness: 300, damping: 18, delay: 0.1 }}
        whileTap={{ scale: 0.88 }}
        whileHover={{ scale: 1.06 }}
        disabled={creating}
      >
        <motion.span animate={creating ? { rotate: 360 } : { rotate: 0 }} transition={creating ? { repeat: Infinity, duration: 0.9, ease: "linear" } : {}}>
          <Plus size={30} strokeWidth={2.2} aria-hidden />
        </motion.span>
      </motion.button>
    </motion.main>
  );
}
