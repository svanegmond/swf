import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import { defaultFocus } from "./focus/model.ts";
import { store } from "./store.ts";

store.hydrateFocus(defaultFocus());
store.connect();
createRoot(document.getElementById("root")!).render(<App />);
