import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from './store';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<AppProvider><App /></AppProvider>);
