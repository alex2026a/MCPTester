import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { bootstrapLocale } from "./i18n/bootstrap";
import { applyLocale } from "./stores/locale";

async function bootstrap() {
  // render 前确定语言，避免英文用户先看到中文闪屏；失败回退缓存/默认英文。
  applyLocale(await bootstrapLocale());
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
