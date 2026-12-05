import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { api, type User } from "./api";
import { go, useRoute } from "./router";
import { mapCache, setListCache } from "./store";
import { Aurora, GlassDefs, KeyboardKeeper } from "./ui/common";
import { Editor } from "./ui/Editor";
import { Home } from "./ui/Home";
import { Join } from "./ui/Join";
import { Mark } from "./ui/icons";
import { Login } from "./ui/Login";
import { Shared } from "./ui/Shared";
import { Toasts, toast } from "./ui/toast";

const LOGIN_MSG: Record<string, string> = {
  error: "ログインできませんでした",
  denied: "このアカウントでは使えません",
  off: "ログインの準備中です",
};

export function App() {
  const route = useRoute();
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [shake, setShake] = useState(0);

  useEffect(() => {
    if (route.name === "share") return;
    api
      .me()
      .then((r) => setUser(r.user))
      .catch(() => setUser(null));
    const q = new URLSearchParams(location.search);
    const r = q.get("login");
    if (r) {
      if (r !== "cancel") {
        toast({ tone: "warn", text: LOGIN_MSG[r] ?? LOGIN_MSG.error });
        setShake((s) => s + 1);
      }
      history.replaceState(null, "", location.pathname);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const logout = async () => {
    await api.logout().catch(() => {});
    mapCache.clear();
    setListCache(null);
    setUser(null);
    go("/", true);
  };

  let screen: ReactNode;
  let key: string;
  if (route.name === "share") {
    screen = <Shared token={route.token} />;
    key = `s-${route.token}`;
  } else if (user === undefined) {
    screen = (
      <motion.div className="splash" key="splash" exit={{ pointerEvents: "none", opacity: 0 }}>
        <motion.div animate={{ scale: [1, 1.06, 1] }} transition={{ repeat: Infinity, duration: 1.6 }}>
          <Mark size={64} />
        </motion.div>
      </motion.div>
    );
    key = "splash";
  } else if (!user) {
    // ログインした後に、開こうとしていたマップ・書けるリンクへ戻る
    const back = route.name === "join" ? `/j/${route.token}` : route.name === "map" ? `/m/${route.id}` : undefined;
    screen = <Login shake={shake} back={back} />;
    key = "login";
  } else if (route.name === "join") {
    screen = <Join token={route.token} />;
    key = `j-${route.token}`;
  } else if (route.name === "map") {
    screen = <Editor id={route.id} fresh={route.fresh} user={user} />;
    key = `m-${route.id}`;
  } else {
    screen = <Home user={user} onLogout={logout} />;
    key = "home";
  }

  return (
    <MotionConfig reducedMotion="user">
      <GlassDefs />
      <Aurora />
      <KeyboardKeeper />
      <AnimatePresence mode="wait">
        <motion.div key={key} className="screen">
          {screen}
        </motion.div>
      </AnimatePresence>
      <Toasts lift={route.name === "map"} />
    </MotionConfig>
  );
}
