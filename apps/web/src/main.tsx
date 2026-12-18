import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LocaleProvider } from "./locale.js";
import { App } from "./App.js";
import { AuthProvider } from "./AuthContext.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <LocaleProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </LocaleProvider>
    </ErrorBoundary>
  </StrictMode>,
);
