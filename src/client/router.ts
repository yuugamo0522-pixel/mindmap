import { useEffect, useState } from "react";

export type Route =
  | { name: "home" }
  | { name: "map"; id: string; fresh: boolean }
  | { name: "share"; token: string }
  | { name: "join"; token: string };

export function parse(loc: Location = window.location): Route {
  const m = loc.pathname.match(/^\/m\/([a-z0-9]{8,32})\/?$/);
  if (m) return { name: "map", id: m[1], fresh: new URLSearchParams(loc.search).has("new") };
  const s = loc.pathname.match(/^\/s\/([A-Za-z0-9_-]{16,64})\/?$/);
  if (s) return { name: "share", token: s[1] };
  const j = loc.pathname.match(/^\/j\/([A-Za-z0-9_-]{16,64})\/?$/);
  if (j) return { name: "join", token: j[1] };
  return { name: "home" };
}

const listeners = new Set<() => void>();

export function go(path: string, replace = false) {
  if (replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  listeners.forEach((f) => f());
}

export function useRoute(): Route {
  const [r, setR] = useState(parse);
  useEffect(() => {
    const f = () => setR(parse());
    listeners.add(f);
    window.addEventListener("popstate", f);
    return () => {
      listeners.delete(f);
      window.removeEventListener("popstate", f);
    };
  }, []);
  return r;
}
