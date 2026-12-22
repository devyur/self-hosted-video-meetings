import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { applyTheme } from './config/ui';
import { createServices, ServicesProvider } from './services';
import { createBrowserMedia } from './services/media/browserMedia';
import './styles/global.css';

applyTheme();

const services = { backend: createServices(), media: createBrowserMedia() };

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ServicesProvider services={services}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ServicesProvider>
  </StrictMode>,
);
