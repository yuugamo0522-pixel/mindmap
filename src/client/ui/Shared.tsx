import { motion } from "motion/react";
import { Scan } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MapDoc } from "../../shared/doc";
import { api } from "../api";
import { MapEngine } from "../engine/engine";
import { IconButton } from "./common";
import { Mark } from "./icons";

/** 見るだけのリンク(ログインなし・書き換えはできない) */
export function Shared({ token }: { token: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engRef = useRef<MapEngine | null>(null);
  const [doc, setDoc] = useState<MapDoc | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    api
      .shared(token)
      .then((r) => {
        setDoc(r.doc);
        document.title = r.title || "マインドマップ";
      })
      .catch(() => setMissing(true));
  }, [token]);

  useEffect(() => {
    if (!doc || !hostRef.current) return;
    const eng = new MapEngine(hostRef.current, doc, { readOnly: true });
    engRef.current = eng;
    return () => eng.destroy();
  }, [doc]);

  return (
    <motion.main className="editor shared" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
      <div className="canvas" ref={hostRef} />
      <header className="topbar">
        <a className="brand glass ibtn" href="/" aria-label="マインドマップ">
          <Mark size={30} />
        </a>
      </header>
      {missing && (
        <div className="missing" role="alert">
          <Mark size={56} />
          <span>このリンクは使えません</span>
        </div>
      )}
      {doc && (
        <div className="corner">
          <IconButton label="全体を見る" className="glass" onClick={() => engRef.current?.fit(true)}>
            <Scan size={21} aria-hidden />
          </IconButton>
        </div>
      )}
    </motion.main>
  );
}
