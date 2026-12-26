import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';

const BottomNav = () => {
  const navigate = useNavigate();
  const location = useLocation();

  const helpByRoute = [
    ['/plan', '/guia/#plan-financiero'],
    ['/transactions/import', '/guia/#importar-csv'],
    ['/transactions', '/guia/#movimientos-historial'],
    ['/expenses', '/guia/#movimientos-historial'],
    ['/budgets', '/guia/#presupuestos-metas'],
    ['/budget', '/guia/#presupuestos-metas'],
    ['/cards', '/guia/#tarjetas-credito'],
    ['/loans', '/guia/#prestamos'],
    ['/recurring', '/guia/#gastos-recurrentes'],
    ['/advisor', '/guia/#asesor-ia'],
    ['/profile', '/guia/#configuracion-usuario'],
  ];
  const helpHref = location.pathname === '/' ? '/guia/#5-pantalla-principal' :
    helpByRoute.find(([path]) => location.pathname.startsWith(path))?.[1] || '/guia/#consulta';
  const helpLabel = location.pathname.startsWith('/transactions/import') ? 'Ayuda: importar CSV' :
    location.pathname.startsWith('/transactions') || location.pathname.startsWith('/expenses') ? 'Ayuda: movimientos' :
      location.pathname.startsWith('/budgets') || location.pathname.startsWith('/budget') ? 'Ayuda: presupuestos y metas' :
        location.pathname.startsWith('/cards') ? 'Ayuda: tarjetas' :
          location.pathname.startsWith('/loans') ? 'Ayuda: préstamos' :
            location.pathname.startsWith('/recurring') ? 'Ayuda: gastos recurrentes' :
              location.pathname.startsWith('/advisor') ? 'Ayuda: Asesor IA' :
                location.pathname.startsWith('/profile') ? 'Ayuda: perfil' : 'Ayuda de Freenanzas';

  const sections = [
    { path: '/', title: 'INICIO', icon: 'home' },
    { path: '/budgets', title: 'ANÁLISIS', icon: 'pie_chart', related: ['/budget','/advisor','/plan','/expenses'] },
    { path: '/add', title: 'Registrar movimiento', icon: 'add', related: ['/add-advanced'] },
    { path: '/transactions', title: 'CARTERA', icon: 'account_balance_wallet', related: ['/cards','/loans','/recurring'] },
    { path: '/profile', title: 'PERFIL', icon: 'person', related: ['/security-privacy'] },
  ];
  return (
    <nav className="main-dock" aria-label="Navegación principal" data-dock="true">
      {sections.map(({ path, icon, title, related = [] }) => {
        const active = [path, ...related].some(p => location.pathname === p || location.pathname.startsWith(p + '/'));
        return (
          <button key={path} type="button" className={path === '/add' ? 'dock-new' : undefined}
            aria-label={path === '/add' ? title : undefined}
            aria-current={active ? 'page' : undefined} onClick={() => navigate(path)}>
            <span className="material-symbols-rounded" aria-hidden="true">{icon}</span>
            {path !== '/add' && <span>{title}</span>}
          </button>
        );
      })}
      <a href={helpHref} aria-label={helpLabel}>
        <span className="material-symbols-rounded" aria-hidden="true">help</span>
        <span>AYUDA</span>
      </a>
    </nav>
  );
};

export default BottomNav;
