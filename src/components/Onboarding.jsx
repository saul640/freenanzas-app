import React, { useState, useRef } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

const slides = [
    {
        image: '/piggy-bank.png',
        title: '¡Bienvenido a tu',
        titleHighlight: 'libertad financiera!',
        description: 'Registra ingresos y gastos en pesos o dólares. Consulta cada moneda por separado.'
    },
    {
        icon: 'pie_chart',
        title: 'Presupuestos',
        titleHighlight: 'inteligentes',
        description: 'Define un límite mensual y revisa las alertas antes de superarlo.'
    },
    {
        icon: 'savings',
        title: 'Metas de',
        titleHighlight: 'ahorro reales',
        description: 'Abre Mi plan financiero para reservar tu ahorro y ver los pagos de los próximos 90 días.'
    }
];

export default function Onboarding() {
    const navigate = useNavigate();
    const { login, signup, resetPassword, loginWithGoogle, currentUser } = useAuth();
    const [currentSlide, setCurrentSlide] = useState(0);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [showGoogleRecovery, setShowGoogleRecovery] = useState(false);
    const [resetMessage, setResetMessage] = useState('');
    const gesture = useRef(null);
    const [showOnboarding, setShowOnboarding] = useState(() => {
        try { return localStorage.getItem('hasSeenOnboarding') !== 'true'; }
        catch { return true; }
    });
    function rememberIntro(done) {
        try {
            if (done) localStorage.setItem('hasSeenOnboarding', 'true');
            else localStorage.removeItem('hasSeenOnboarding');
        } catch { /* Private browsing may disable storage. */ }
        if (!done) setCurrentSlide(0);
        setShowOnboarding(!done);
    }

    // Auth form state
    const [authMode, setAuthMode] = useState('login'); // 'login' | 'register'
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [name, setName] = useState('');
    const [showPassword, setShowPassword] = useState(false);

    if (currentUser) {
        return <Navigate to="/" />;
    }

    const markOnboardingSeen = () => {
        rememberIntro(true);
    };

    const handleNext = () => {
        if (currentSlide < slides.length - 1) {
            setCurrentSlide(currentSlide + 1);
        } else {
            markOnboardingSeen();
        }
    };

    const handleSkip = () => {
        markOnboardingSeen();
    };

    const handleEmailAuth = async (e) => {
        e.preventDefault();
        if (!email.trim() || !password.trim()) return;
        if (authMode === 'register' && !name.trim()) return;

        try {
            setError('');
            setShowGoogleRecovery(false);
            setResetMessage('');
            setLoading(true);
            if (authMode === 'register') {
                await signup(email.trim(), password, name.trim());
            } else {
                await login(email.trim(), password);
            }
            navigate('/');
        } catch (err) {
            const code = err.code || '';
            if (code === 'auth/user-not-found' || code === 'auth/invalid-credential') {
                setError('No pudimos iniciar sesión con esa contraseña. Si creaste tu cuenta con Google, continúa con Google para conservar tus datos.');
                setShowGoogleRecovery(true);
            }
            else if (code === 'auth/email-already-in-use') setError('Este correo ya está registrado. Intenta iniciar sesión.');
            else if (code === 'auth/weak-password') setError('La contraseña debe tener al menos 6 caracteres.');
            else if (code === 'auth/invalid-email') setError('El correo electrónico no es válido.');
            else if (code === 'auth/too-many-requests') setError('Demasiados intentos. Espera unos minutos e intenta de nuevo.');
            else if (code === 'auth/network-request-failed') setError('Sin conexión a internet. Verifica tu red.');
            else if (code === 'auth/operation-not-allowed') setError('Este método de autenticación no está habilitado. Contacta al administrador.');
            else setError(err.message || 'Error de autenticación. Intenta de nuevo.');
        } finally {
            setLoading(false);
        }
    };

    const handlePasswordReset = async () => {
        const normalizedEmail = email.trim();
        if (!normalizedEmail) {
            setError('Escribe tu correo para enviarte el enlace de recuperación.');
            return;
        }

        try {
            setError('');
            setResetMessage('');
            setLoading(true);
            await resetPassword(normalizedEmail);
            setResetMessage('Si esa cuenta usa contraseña, recibirás un enlace para restablecerla. Revisa también correo no deseado.');
        } catch (err) {
            const code = err.code || '';
            if (code === 'auth/invalid-email') setError('El correo electrónico no es válido.');
            else if (code === 'auth/too-many-requests') setError('Demasiados intentos. Espera unos minutos e intenta de nuevo.');
            else if (code === 'auth/network-request-failed') setError('Sin conexión a internet. Verifica tu red.');
            else setError('No pudimos enviar el enlace de recuperación. Intenta de nuevo.');
        } finally {
            setLoading(false);
        }
    };

    const handleGoogleLogin = async () => {
        try {
            setError('');
            setLoading(true);
            const result = await loginWithGoogle();
            // Si result es null, estamos en flujo de redirect — la página va a navegar
            // No desactivar loading para no mostrar flash de UI antes del redirect
            if (result) navigate('/');
            else return; // redirect en progreso, no hacer setLoading(false)
        } catch (err) {
            const code = err.code || '';
            if (code === 'auth/popup-closed-by-user') setError('Cerraste la ventana de Google. Intenta de nuevo.');
            else if (code === 'auth/popup-blocked') setError('Tu navegador bloqueó la ventana emergente. Permite pop-ups para esta página.');
            else if (code === 'auth/cancelled-popup-request') { /* ignore duplicate popup */ }
            else if (code === 'auth/network-request-failed') setError('Sin conexión a internet. Verifica tu red.');
            else if (code === 'auth/unauthorized-domain') setError('Este dominio no está autorizado para Google Sign-In. Contacta al administrador.');
            else if (code === 'auth/internal-error') setError('No pudimos completar el acceso con Google. Abre la app en Safari/Chrome e intenta de nuevo; si persiste, contacta soporte.');
            else setError(err.message || 'Error al iniciar sesión con Google.');
        } finally {
            setLoading(false);
        }
    };


    // ─── Auth Screen (after onboarding slides) ───
    if (!showOnboarding) {
        return (
            <div className="flex flex-col min-h-screen bg-[#f7f9f8] items-center justify-center px-4 py-6 relative auth-screen text-slate-900">
                {/* Decorative background */}
                <div className="absolute top-0 left-0 w-full h-72 bg-gradient-to-br from-primary/20 to-emerald-100 rounded-b-[40%] -z-0" />
                <div className="absolute top-20 right-10 w-20 h-20 bg-primary/20 rounded-full blur-2xl -z-0" />
                <div className="absolute bottom-20 left-10 w-32 h-32 bg-primary/15 rounded-full blur-3xl -z-0" />

                {/* Logo */}
                <div className="w-24 h-24 shrink-0 rounded-[1.5rem] overflow-hidden shadow-xl mb-6 bg-white flex items-center justify-center relative z-10 border-4 border-white">
                    <img src="/piggy-bank.png" alt="Logo" width={80} height={80} className="w-20 h-20 object-contain" />
                </div>

                <div className="relative z-10 text-center mb-6">
                    <h1 className="text-3xl font-extrabold text-gray-900 leading-tight mb-1">
                        <span className="text-emerald-900">Freenanzas</span>
                    </h1>
                    <p className="text-slate-600 text-sm font-medium">Tu planificador financiero personal</p>
                </div>

                {/* Auth Card */}
                <div className="relative z-10 w-full max-w-sm bg-white rounded-[28px] shadow-[0_8px_40px_rgba(0,0,0,0.06)] p-6 space-y-5">
                    {/* Tabs */}
                    <div className="flex bg-gray-100 rounded-2xl p-1">
                        <button
                            aria-pressed={authMode === 'login'} onClick={() => { setAuthMode('login'); setError(''); setShowGoogleRecovery(false); setResetMessage(''); }}
                            className={`flex-1 py-2.5 rounded-xl text-sm font-bold transition-all ${authMode === 'login' ? 'bg-white text-gray-900 shadow-sm' : 'text-slate-600'}`}
                        >
                            Iniciar Sesión
                        </button>
                        <button
                            aria-pressed={authMode === 'register'} onClick={() => { setAuthMode('register'); setError(''); setShowGoogleRecovery(false); setResetMessage(''); }}
                            className={`flex-1 py-2.5 rounded-xl text-sm font-bold transition-all ${authMode === 'register' ? 'bg-white text-gray-900 shadow-sm' : 'text-slate-600'}`}
                        >
                            Registrarse
                        </button>
                    </div>

                    {/* Error */}
                    {error && (
                        <div className="bg-red-50 text-red-600 px-4 py-3 rounded-xl border border-red-100 text-sm font-medium">
                            <div className="flex items-start gap-2">
                                <span className="material-symbols-rounded text-lg">error</span>
                                <span>{error}</span>
                            </div>
                            {showGoogleRecovery && (
                                <button
                                    type="button"
                                    onClick={handleGoogleLogin}
                                    disabled={loading}
                                    className="mt-3 w-full rounded-lg bg-white border border-red-200 py-2 text-red-700 font-bold hover:bg-red-100 disabled:opacity-50"
                                >
                                    Entrar con Google
                                </button>
                            )}
                        </div>
                    )}

                    {resetMessage && (
                        <div className="bg-emerald-50 text-emerald-700 px-4 py-3 rounded-xl border border-emerald-100 flex items-start gap-2 text-sm font-medium" role="status">
                            <span className="material-symbols-rounded text-lg">mark_email_read</span>
                            <span>{resetMessage}</span>
                        </div>
                    )}

                    {/* Email/Password Form */}
                    <form onSubmit={handleEmailAuth} className="space-y-3">
                        {authMode === 'register' && (
                            <div className="relative">
                                <span className="material-symbols-rounded absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 text-xl">person</span>
                                <input
                                    type="text" value={name} onChange={e => setName(e.target.value)}
                                    aria-label="Nombre completo" name="name" autoComplete="name" placeholder="Nombre completo" required
                                    className="w-full bg-gray-50 rounded-2xl pl-12 pr-4 py-3.5 text-sm font-medium outline-none focus:ring-2 focus:ring-primary/30 border-none"
                                />
                            </div>
                        )}
                        <div className="relative">
                            <span className="material-symbols-rounded absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 text-xl">mail</span>
                            <input
                                type="email" value={email} onChange={e => setEmail(e.target.value)}
                                aria-label="Correo electrónico" name="email" autoComplete="username" placeholder="Correo electrónico" required
                                className="w-full bg-gray-50 rounded-2xl pl-12 pr-4 py-3.5 text-sm font-medium outline-none focus:ring-2 focus:ring-primary/30 border-none"
                            />
                        </div>
                        <div className="relative">
                            <span className="material-symbols-rounded absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 text-xl">lock</span>
                            <input
                                type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                                aria-label="Contraseña" name="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} placeholder="Contraseña" required minLength={6}
                                className="w-full bg-gray-50 rounded-2xl pl-12 pr-12 py-3.5 text-sm font-medium outline-none focus:ring-2 focus:ring-primary/30 border-none"
                            />
                            <button type="button" aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'} onClick={() => setShowPassword(!showPassword)} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 hover:text-gray-500">
                                <span className="material-symbols-rounded text-xl">{showPassword ? 'visibility_off' : 'visibility'}</span>
                            </button>
                        </div>
                        {authMode === 'login' && (
                            <button
                                type="button"
                                onClick={handlePasswordReset}
                                disabled={loading}
                                className="block ml-auto text-xs font-semibold text-gray-500 hover:text-gray-700 disabled:opacity-50"
                            >
                                ¿Olvidaste tu contraseña?
                            </button>
                        )}
                        <button
                            type="submit" disabled={loading}
                            className="w-full bg-gradient-to-r from-primary to-emerald-500 text-black font-bold py-4 rounded-2xl transition-all active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-2 text-base shadow-lg shadow-primary/20"
                        >
                            {loading ? (
                                <span className="material-symbols-rounded animate-spin">progress_activity</span>
                            ) : authMode === 'register' ? (
                                <><span className="material-symbols-rounded">person_add</span> Crear Cuenta</>
                            ) : (
                                <><span className="material-symbols-rounded">login</span> Entrar</>
                            )}
                        </button>
                    </form>

                    {/* Divider */}
                    <div className="flex items-center gap-3">
                        <div className="flex-1 h-px bg-gray-200" />
                        <span className="text-xs text-slate-600 font-medium">o</span>
                        <div className="flex-1 h-px bg-gray-200" />
                    </div>

                    {/* Google Sign-In */}
                    <button
                        onClick={handleGoogleLogin}
                        disabled={loading}
                        className="w-full flex items-center justify-center gap-3 bg-white border-2 border-gray-200 hover:border-gray-300 hover:bg-gray-50 text-gray-700 font-bold py-3.5 rounded-2xl transition-all active:scale-[0.98] disabled:opacity-50 text-sm shadow-sm"
                    >
                        {loading ? (
                            <span className="material-symbols-rounded animate-spin text-lg">progress_activity</span>
                        ) : (
                            <>
                                <svg width="20" height="20" viewBox="0 0 48 48">
                                    <path fill="#FFC107" d="M43.611,20.083H42V20H24v8h11.303c-1.649,4.657-6.08,8-11.303,8c-6.627,0-12-5.373-12-12c0-6.627,5.373-12,12-12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C12.955,4,4,12.955,4,24c0,11.045,8.955,20,20,20c11.045,0,20-8.955,20-20C44,22.659,43.862,21.35,43.611,20.083z" />
                                    <path fill="#FF3D00" d="M6.306,14.691l6.571,4.819C14.655,15.108,18.961,12,24,12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C16.318,4,9.656,8.337,6.306,14.691z" />
                                    <path fill="#4CAF50" d="M24,44c5.166,0,9.86-1.977,13.409-5.192l-6.19-5.238C29.211,35.091,26.715,36,24,36c-5.202,0-9.619-3.317-11.283-7.946l-6.522,5.025C9.505,39.556,16.227,44,24,44z" />
                                    <path fill="#1976D2" d="M43.611,20.083H42V20H24v8h11.303c-0.792,2.237-2.231,4.166-4.087,5.571c0.001-0.001,0.002-0.001,0.003-0.002l6.19,5.238C36.971,39.205,44,34,44,24C44,22.659,43.862,21.35,43.611,20.083z" />
                                </svg>
                                Continuar con Google
                            </>
                        )}
                    </button>

                </div>

                {/* Replay onboarding */}
                <button
                    onClick={() => rememberIntro(false)}
                    className="relative z-10 mt-4 text-[13px] font-semibold text-slate-600 hover:text-gray-600 transition-colors"
                >
                    Ver introducción de nuevo
                </button>
            </div>
        );
    }

    // ─── Onboarding Slides ───
    const slide = slides[currentSlide];
    const isLastSlide = currentSlide === slides.length - 1;

    return (
        <div className="flex flex-col min-h-screen bg-[#f7f9f8] text-slate-900">
            {/* Top bar */}
            <div className="flex items-center justify-between px-6 pt-6">
                <div className="flex items-center gap-2">
                    {slides.map((_, i) => (
                        <div
                            key={i}
                            className={`h-2 rounded-full transition-all duration-300 ${i === currentSlide ? 'w-6 bg-primary' : 'w-2 bg-gray-300'}`}
                        />
                    ))}
                </div>
                <button onClick={handleSkip} className="text-sm text-gray-500 font-medium hover:text-gray-700 transition-colors">
                    Omitir
                </button>
            </div>

            {/* Content */}
            <div className="flex-1 flex flex-col items-center justify-center px-6 py-6 touch-pan-y"
                onTouchStart={e => { gesture.current = e.touches.length === 1 ? e.touches[0] : null; }}
                onTouchCancel={() => { gesture.current = null; }}
                onTouchEnd={e => {
                    const start = gesture.current;
                    gesture.current = null;
                    if (!start || !e.changedTouches.length) return;
                    const end = e.changedTouches[0], dx = end.clientX - start.clientX;
                    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(end.clientY - start.clientY) * 1.5)
                        setCurrentSlide(i => Math.max(0, Math.min(slides.length - 1, i + (dx < 0 ? 1 : -1))));
                }}>
                {slide.image ? (
                    <div className="w-[min(15rem,58vw,32svh)] aspect-square rounded-3xl overflow-hidden shadow-lg mb-10">
                        <img src={slide.image} alt="" className="w-full h-full object-cover" />
                    </div>
                ) : (
                    <div className="w-40 h-40 rounded-full bg-primary/10 flex items-center justify-center mb-10">
                        <span className="material-symbols-rounded text-emerald-800" style={{ fontSize: '72px' }}>{slide.icon}</span>
                    </div>
                )}

                <h1 aria-live="polite" className="text-3xl font-bold text-center leading-tight mb-4">
                    {slide.title}<br />
                    <span className="text-emerald-800">{slide.titleHighlight}</span>
                </h1>
                <p className="text-gray-500 text-center text-base leading-relaxed max-w-xs">
                    {slide.description}
                </p>
            </div>

            {/* Bottom */}
            <div className="px-8 pb-8 space-y-4">
                {currentSlide > 0 && <button type="button" className="w-full min-h-11 font-semibold text-emerald-900"
                    onClick={() => setCurrentSlide(value => value - 1)}>Anterior</button>}
                <button
                    onClick={handleNext}
                    className="w-full bg-primary hover:bg-primary-dark text-black font-semibold py-4 rounded-2xl transition-all active:scale-[0.98] flex items-center justify-center gap-2 text-lg shadow-lg shadow-primary/20"
                >
                    {isLastSlide ? 'Comenzar' : <>Continuar <span className="material-symbols-rounded">arrow_forward</span></>}
                </button>
                <p className="text-center text-sm text-slate-600">Paso {currentSlide + 1} de {slides.length}</p>
            </div>
        </div>
    );
}
