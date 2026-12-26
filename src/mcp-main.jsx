import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContextProvider';
import McpConnections from './components/McpConnections';
import McpImportApproval from './components/McpImportApproval';
import './index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthProvider>
      <BrowserRouter>
        <main className="min-h-screen mx-auto max-w-md bg-white dark:bg-slate-900">
          <Routes>
            <Route path="/mcp/reconcile" element={<McpImportApproval />} />
            <Route path="*" element={<McpConnections />} />
          </Routes>
        </main>
      </BrowserRouter>
    </AuthProvider>
  </StrictMode>,
);
