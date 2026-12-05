import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { go } from "../router";
import { setListCache } from "../store";
import { Mark } from "./icons";

/** 書けるリンクから入る(入れたら、そのままマップを開く) */
export function Join({ token }: { token: string }) {
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .join(token)
      .then(({ id }) => {
        if (!alive) return;
        setListCache(null);
        go(`/m/${id}`, true);
      })
      .catch(() => alive && setMissing(true));
    return () => {
      alive = false;
    };
  }, [token]);

  return (
    <motion.main className="join" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ pointerEvents: "none", opacity: 0 }}>
      {missing ? (
        <motion.div className="missing" role="alert" initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}>
          <Mark size={56} />
          <span>このリンクは使えません</span>
          <a className="pill glass" href="/">
            一覧へ
          </a>
        </motion.div>
      ) : (
        <motion.div className="joining" animate={{ scale: [1, 1.08, 1] }} transition={{ repeat: Infinity, duration: 1.4 }}>
          <Mark size={64} />
        </motion.div>
      )}
    </motion.main>
  );
}
