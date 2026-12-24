import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles/base.css';
import './styles/gauge.css';
import './styles/overview.css';
import './styles/flows.css';
import './styles/candles.css';
import './styles/thesis.css';
import './styles/events.css';
import './styles/rates.css';
import './styles/calendar.css';
import './styles/dossier.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
