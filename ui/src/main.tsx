import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppRoot } from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppRoot />
  </StrictMode>
);
