import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import { applyTheme, readThemePreference } from './utils/themePreference';
import './index.css';

const theme = readThemePreference();
applyTheme(theme === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : theme === "dark");

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
