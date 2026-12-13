import { createRoot } from "react-dom/client";
import { App } from "./App";
// Noto Sans bundled locally so the app renders identically offline (Tauri).
// 400 = body/diagram text, 500 = medium, 700 = entity names & headers.
import "@fontsource/noto-sans/400.css";
import "@fontsource/noto-sans/500.css";
import "@fontsource/noto-sans/700.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);