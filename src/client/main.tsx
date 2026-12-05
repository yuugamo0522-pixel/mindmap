import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// ガラスの屈折(SVG フィルタを背景に当てる)は Chromium だけが描けるので、印を付けて分ける
const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands ?? [];
if (brands.some((b) => /Chromium/i.test(b.brand))) document.documentElement.classList.add("chromium");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
