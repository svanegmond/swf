import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import { store } from "./store.ts";

store.hydrateDetail();
store.connect();
createRoot(document.getElementById("root")!).render(<App />);
