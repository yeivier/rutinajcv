import React from "react";
import { createRoot } from "react-dom/client";
import App, { VisorMedia } from "./App.jsx";

createRoot(document.getElementById("root")).render(<><App /><VisorMedia /></>);
