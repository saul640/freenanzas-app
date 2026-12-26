import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';

const BottomNav = () => {
  const navigate = useNavigate();
  const location = useLocation();

  // Función helper para determinar si un icono está activo
  const isActive = (path) => {
    // En este caso, si estamos en /, mostramos 'home' activo.
    // Si hay una ruta especifica como /budgets, mostramos budgets.
    if (path === '/' && location.pathname === '/') return true;
    if (path !== '/' && location.pathname.startsWith(path)) return true;
    return false;
  };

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

  return (
    <>
      {/* Floating Action Button (Centrado en el dock) */}
      <div className="fixed left-1/2 -translate-x-1/2 z-20 pointer-events-auto" style={{bottom: 'calc(env(safe-area-inset-bottom, 0px) + 26px)'}} data-dock="true">
        <button
          aria-label="Registrar movimiento" onClick={() => navigate('/add')}
          className="w-14 h-14 bg-primary text-black rounded-2xl flex items-center justify-center shadow-[0_8px_30px_rgb(0,0,0,0.12)] active:scale-90 transition-transform border-4 border-white"
        >
          <span className="material-symbols-rounded text-3xl">add</span>
        </button>
      </div>

      {/* Bottom Navigation */}
      {/* Agregamos pb-6 o env(safe-area-inset-bottom) como un div contenedor o inline style seguro para no cortar íconos en iOS */}
      <nav
        className="fixed bottom-0 left-0 right-0 max-w-md mx-auto bg-white/75 backdrop-blur-lg px-6 pt-3 pb-5 flex justify-between items-center border-t border-gray-100/50 z-10 shadow-[0_-8px_30px_rgba(0,0,0,0.03)]"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 20px) + 12px)' }}
      >
        <button
          onClick={() => navigate('/')}
          className={`flex flex-col items-center gap-1 transition-colors ${isActive('/') ? 'text-primary' : 'text-gray-400 hover:text-gray-600'}`}
        >
          <span className={`material-symbols-rounded text-[24px]`}>home</span>
          <span className={`text-[10px] ${isActive('/') ? 'font-bold' : 'font-medium uppercase'}`}>INICIO</span>
        </button>

        <button
          onClick={() => navigate('/budgets')}
          className={`flex flex-col items-center gap-1 transition-colors ${isActive('/budgets') ? 'text-primary' : 'text-gray-400 hover:text-gray-600'}`}
        >
          <span className={`material-symbols-rounded text-[24px]`}>pie_chart</span>
          <span className={`text-[10px] ${isActive('/budgets') ? 'font-bold uppercase' : 'font-medium uppercase'}`}>ANÁLISIS</span>
        </button>

        <div className="w-16" /> {/* Espaciador central debajo del FAB */}

        <button
          onClick={() => navigate('/transactions')}
          className={`flex flex-col items-center gap-1 transition-colors ${isActive('/transactions') ? 'text-gray-800' : 'text-gray-400 hover:text-gray-600'}`}
        >
          <span className={`material-symbols-rounded text-[24px]`}>account_balance_wallet</span>
          <span className={`text-[10px] ${isActive('/transactions') ? 'font-bold' : 'font-medium uppercase'}`}>CARTERA</span>
        </button>

        <button
          onClick={() => navigate('/profile')}
          className={`flex flex-col items-center gap-1 transition-colors ${isActive('/profile') ? 'text-gray-800' : 'text-gray-400 hover:text-gray-600'}`}
        >
          <span className={`material-symbols-rounded text-[24px]`}>person</span>
          <span className={`text-[10px] ${isActive('/profile') ? 'font-bold' : 'font-medium uppercase'}`}>PERFIL</span>
        </button>

        <a
          href={helpHref}
          aria-label={helpLabel}
          className="flex flex-col items-center gap-1 text-gray-500 hover:text-emerald-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
        >
          <span aria-hidden="true" className="material-symbols-rounded text-[24px]">help</span>
          <span className="text-[10px] font-medium uppercase">AYUDA</span>
        </a>
      </nav>
    </>
  );
};

export default BottomNav;
