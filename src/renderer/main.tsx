import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { registerCompanyStoreResets } from './api/registerCompanyStoreResets';

registerCompanyStoreResets();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
