import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import BrowserAuth from './BrowserAuth';
import './ios-pwa.css';

const root = createRoot(document.getElementById('root')!);

async function start() {
  const launch = new URLSearchParams(window.location.hash.slice(1));
  if (launch.has('tgWebAppData') || launch.has('tgWebAppVersion')) {
    try {
      await loadTelegramBridge();
    } catch {
      root.render(<p role="alert">Не удалось подключиться к Telegram. Закрой Family Hub и открой его заново из бота.</p>);
      return;
    }
  }

  root.render(<React.StrictMode><BrowserAuth><App/></BrowserAuth></React.StrictMode>);
}

function loadTelegramBridge(): Promise<void> {
  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      script.remove();
      reject(new Error('Telegram bridge timed out'));
    }, 10000);

    script.onload = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    script.onerror = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('Telegram bridge failed to load'));
    };
    document.head.append(script);
  });
}

void start();

// Register only on secure, production deployments. Service worker caches no private API data.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error) => {
      console.warn('Family Hub PWA service worker registration failed:', error);
    });
  });
}
