import React, { useState, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import BottomNav from './BottomNav';
import { doc, updateDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../firebase';
import { storage } from '../firebaseStorage';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { toast, Toaster } from 'react-hot-toast';
import PaywallModal from './PaywallModal';
import SubscriptionCard from './SubscriptionCard';
import { legalLinks, SUPPORT_MAILTO } from '../data/legalPolicies';

export default function Profile() {
    const navigate = useNavigate();
    const {
        currentUser,
        userData,
        isProUser: isPro,
        isTrialUser,
        logout,
        updateProfile,
        sendEmailVerification,
        updatePassword,
        linkWithCredential,
        EmailAuthProvider,
        reauthenticateWithCredential
    } = useAuth();

    const [loading, setLoading] = useState(false);
    const [isEditingName, setIsEditingName] = useState(false);
    const [newName, setNewName] = useState(currentUser?.displayName || userData?.name || '');

    // Security states
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [isSecurityOpen, setIsSecurityOpen] = useState(false);

    const fileInputRef = useRef(null);
    const [showPaywall, setShowPaywall] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);

    const userName = currentUser?.displayName || userData?.name || 'Usuario de Freenanzas';
    const userEmail = currentUser?.email || '';
    const userPhoto = currentUser?.photoURL || null;
    const isVerified = currentUser?.emailVerified || false;
    const hasPasswordProvider = currentUser?.providerData?.some(({ providerId }) => providerId === 'password') ?? false;

    const handleLogout = async () => {
        try {
            await logout();
            navigate('/onboarding');
        } catch (e) {
            console.error('Error al cerrar sesión', e);
            toast.error("Error al cerrar sesión.");
        }
    };

    const handleAvatarClick = () => {
        fileInputRef.current?.click();
    };

    const handleFileChange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
        const maxAvatarSize = 2 * 1024 * 1024;
        const avatarExtensionsByType = {
            'image/jpeg': 'jpg',
            'image/jpg': 'jpg',
            'image/png': 'png',
            'image/webp': 'webp',
        };

        if (!allowedTypes.includes(file.type)) {
            toast.error("Por favor, selecciona una imagen válida.");
            return;
        }

        if (file.size > maxAvatarSize) {
            toast.error("La imagen no puede superar 2 MB.");
            return;
        }

        const toastId = toast.loading("Subiendo foto de perfil...");
        setLoading(true);

        try {
            const avatarExtension = avatarExtensionsByType[file.type];
            const storageRef = ref(storage, `avatars/${currentUser.uid}.${avatarExtension}`);

            await uploadBytes(storageRef, file, { contentType: file.type });
            const downloadURL = await getDownloadURL(storageRef);

            // Update Auth
            if (updateProfile) {
                await updateProfile(currentUser, { photoURL: downloadURL });
            }

            // Update Firestore additively
            const userRef = doc(db, 'users', currentUser.uid);
            await updateDoc(userRef, { photoURL: downloadURL });

            toast.success("Foto de perfil actualizada", { id: toastId });
        } catch (error) {
            console.error("Error uploading avatar:", error);
            toast.error("Hubo un error al subir la foto.", { id: toastId });
        } finally {
            setLoading(false);
        }
    };

    const handleSaveName = async () => {
        if (!newName.trim()) {
            setIsEditingName(false);
            return;
        }

        const toastId = toast.loading("Actualizando nombre...");
        setLoading(true);

        try {
            // Update Auth
            if (updateProfile) {
                await updateProfile(currentUser, { displayName: newName.trim() });
            }

            // Update Firestore additively
            const userRef = doc(db, 'users', currentUser.uid);
            await updateDoc(userRef, { name: newName.trim() });

            setIsEditingName(false);
            toast.success("Nombre actualizado", { id: toastId });
        } catch (error) {
            console.error("Error updating name:", error);
            toast.error("Hubo un error al actualizar el nombre.", { id: toastId });
        } finally {
            setLoading(false);
        }
    };

    const handleVerifyEmail = async () => {
        const toastId = toast.loading("Enviando correo de verificación...");
        setLoading(true);
        try {
            if (sendEmailVerification) {
                const actionCodeSettings = {
                    url: window.location.origin + '/auth/action',
                    handleCodeInApp: false
                };
                await sendEmailVerification(currentUser, actionCodeSettings);
                toast.success("Correo enviado. Revisa tu bandeja de entrada o spam.", { id: toastId, duration: 5000 });
            } else {
                toast.error("Error de dependencia al verificar.", { id: toastId });
            }
        } catch (error) {
            console.error("Email verification error:", error);
            if (error.code === 'auth/too-many-requests') {
                toast.error("Demasiados intentos. Espera unos minutos.", { id: toastId });
            } else {
                toast.error("Error al enviar el correo.", { id: toastId });
            }
        } finally {
            setLoading(false);
        }
    };

    const handlePasswordChange = async (e) => {
        e.preventDefault();

        if (!newPassword || (hasPasswordProvider ? !currentPassword : !confirmPassword)) {
            toast.error("Completa todos los campos de contraseña.");
            return;
        }

        if (newPassword.length < 6) {
            toast.error("La nueva contraseña debe tener al menos 6 caracteres.");
            return;
        }

        if (!hasPasswordProvider && newPassword !== confirmPassword) {
            toast.error("Las contraseñas no coinciden.");
            return;
        }

        const toastId = toast.loading(hasPasswordProvider ? "Cambiando contraseña..." : "Creando contraseña...");
        setLoading(true);

        try {
            if (!reauthenticateWithCredential || !updatePassword || !linkWithCredential || !EmailAuthProvider) {
                toast.error("Error de configuración externa.", { id: toastId });
                return;
            }

            if (hasPasswordProvider) {
                const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
                await reauthenticateWithCredential(currentUser, credential);
                await updatePassword(currentUser, newPassword);
            } else {
                const credential = EmailAuthProvider.credential(currentUser.email, newPassword);
                await linkWithCredential(currentUser, credential);
            }

            toast.success(hasPasswordProvider ? "Contraseña actualizada exitosamente." : "Contraseña creada. Ya puedes entrar con Google o con tu contraseña.", { id: toastId });
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
            setIsSecurityOpen(false);
        } catch (error) {
            console.error("Password update error:", error);
            if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password') {
                toast.error("La contraseña actual es incorrecta.", { id: toastId });
            } else if (error.code === 'auth/provider-already-linked') {
                toast.error("Esta cuenta ya tiene una contraseña vinculada. Recarga la página e intenta cambiarla.", { id: toastId });
            } else if (error.code === 'auth/requires-recent-login') {
                toast.error("Por seguridad, cierra sesión y vuelve a entrar antes de continuar.", { id: toastId });
            } else {
                toast.error(hasPasswordProvider ? "Error al cambiar la contraseña." : "Error al crear la contraseña.", { id: toastId });
            }
        } finally {
            setLoading(false);
        }
    };

    // isPro ya viene del contexto centralizado (isProUser)

    const handleDeleteAccount = async () => {
        if (!currentUser) return;
        setIsDeleting(true);
        const toastId = toast.loading('Eliminando cuenta y datos...');
        try {
            const deleteAccount = httpsCallable(functions, 'deleteMyAccountData');
            await deleteAccount();
            await logout();
            toast.success('Tu cuenta y datos han sido eliminados.', { id: toastId });
            navigate('/onboarding');
        } catch (error) {
            console.error('Account deletion error:', error);
            if (error.code === 'functions/unauthenticated') {
                toast.error('Por seguridad, inicia sesión de nuevo antes de eliminar tu cuenta.', { id: toastId });
            } else if (error.code === 'functions/failed-precondition') {
                toast.error(error.message, { id: toastId, duration: 9000 });
            } else {
                toast.error('Error al eliminar la cuenta. Intenta de nuevo o contacta soporte.', { id: toastId });
            }
        } finally {
            setIsDeleting(false);
            setShowDeleteConfirm(false);
        }
    };

    return (
        <div className="flex flex-col min-h-screen bg-[#f7f9f8] dark:bg-slate-900 transition-colors duration-200 max-w-md mx-auto relative shadow-2xl overflow-hidden pb-32">
            <Toaster position="top-center" />

            <header className="bg-primary text-black px-6 pt-12 pb-6 rounded-b-[2rem] shadow-sm relative z-10">
                <h1 className="text-2xl font-bold tracking-tight">Configuración</h1>
            </header>

            <div className="flex-1 mt-6 px-6 relative z-10 flex flex-col items-center">
                {/* Avatar Section */}
                <div className="relative mb-4">
                    <div
                        className={`w-28 h-28 rounded-full bg-white dark:bg-slate-800 transition-colors duration-200 shadow-md border-4 border-white dark:border-slate-800 flex items-center justify-center overflow-hidden ${loading ? 'opacity-50' : ''}`}
                    >
                        {userPhoto ? (
                            <img src={userPhoto} alt="Foto de perfil" className="w-full h-full object-cover" />
                        ) : (
                            <span className="material-symbols-rounded text-6xl text-gray-300 dark:text-slate-600 transition-colors duration-200">person</span>
                        )}
                    </div>
                    <button
                        onClick={handleAvatarClick}
                        disabled={loading}
                        className="absolute bottom-0 right-0 bg-primary text-black w-10 h-10 rounded-full shadow-lg flex items-center justify-center hover:bg-yellow-400 transition-colors border-2 border-white"
                        aria-label="Cambiar foto de perfil"
                    >
                        <span className="material-symbols-rounded text-[20px]">photo_camera</span>
                    </button>
                    <input
                        type="file"
                        ref={fileInputRef}
                        onChange={handleFileChange}
                        accept="image/*"
                        className="hidden"
                    />
                </div>

                {/* Name / Basic Info */}
                <div className="flex flex-col items-center w-full mb-8">
                    {isEditingName ? (
                        <div className="flex items-center gap-2 w-full max-w-xs mb-2">
                            <input
                                type="text"
                                value={newName}
                                onChange={(e) => setNewName(e.target.value)}
                                className="flex-1 px-3 py-2 border border-gray-200 dark:border-slate-700 dark:bg-slate-800 dark:text-zinc-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary text-center font-bold transition-colors duration-200"
                                disabled={loading}
                            />
                            <button
                                onClick={handleSaveName}
                                disabled={loading}
                                className="bg-green-500 text-white w-10 h-10 rounded-xl flex items-center justify-center shadow-sm"
                            >
                                <span className="material-symbols-rounded">check</span>
                            </button>
                            <button
                                onClick={() => { setIsEditingName(false); setNewName(userName); }}
                                disabled={loading}
                                className="bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-300 transition-colors duration-200 w-10 h-10 rounded-xl flex items-center justify-center shadow-sm"
                            >
                                <span className="material-symbols-rounded">close</span>
                            </button>
                        </div>
                    ) : (
                        <div className="flex items-center gap-2 mb-1">
                            <h2 className="text-2xl font-bold text-gray-800 dark:text-zinc-100 transition-colors duration-200">{userName}</h2>
                            <button
                                onClick={() => setIsEditingName(true)}
                                className="text-gray-400 dark:text-slate-500 hover:text-primary transition-colors duration-200"
                            >
                                <span className="material-symbols-rounded text-[18px]">edit</span>
                            </button>
                        </div>
                    )}

                    <p className="text-sm text-gray-500 dark:text-slate-400 transition-colors duration-200 mb-3">{userEmail}</p>

                    {isPro && !isTrialUser && (
                        <div className="flex items-center gap-1.5 bg-gradient-to-r from-yellow-400 to-amber-500 text-white text-[10px] font-bold px-3 py-1 rounded-full shadow-sm">
                            <span className="material-symbols-rounded text-[14px]">crown</span>
                            USUARIO PRO
                        </div>
                    )}

                    {isTrialUser && userData?.trialEndsAt && (
                        <div className="flex items-center gap-1.5 bg-gradient-to-r from-blue-400 to-indigo-500 text-white text-[10px] font-bold px-3 py-1 rounded-full shadow-sm">
                            <span className="material-symbols-rounded text-[14px]">hourglass_top</span>
                            PRUEBA GRATUITA
                        </div>
                    )}

                    {!isPro && (
                        <button
                            onClick={() => setShowPaywall(true)}
                            className="flex items-center gap-1.5 bg-gradient-to-r from-yellow-400 to-amber-500 text-white text-[10px] font-bold px-3 py-1.5 rounded-full shadow-sm active:scale-95 transition-transform mt-2"
                        >
                            <span className="material-symbols-rounded text-[14px]">crown</span>
                            Hazte PRO
                        </button>
                    )}
                </div>

                {/* Settings Cards */}
                <div className="w-full space-y-4">

                    {/* Account Verification Card */}
                    <div className="bg-white dark:bg-slate-800 transition-colors duration-200 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 p-4">
                        <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                                <div className="w-8 h-8 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-500 flex items-center justify-center transition-colors duration-200">
                                    <span className="material-symbols-rounded text-[20px]">verified_user</span>
                                </div>
                                <h3 className="font-semibold text-gray-800 dark:text-zinc-100 transition-colors duration-200">Estado de la cuenta</h3>
                            </div>
                            {isVerified ? (
                                <span className="flex items-center text-xs font-bold text-green-500 bg-green-50 px-2 py-1 rounded-full">
                                    <span className="material-symbols-rounded text-[14px] mr-1">check_circle</span>
                                    Verificada
                                </span>
                            ) : (
                                <span className="flex items-center text-xs font-bold text-orange-500 bg-orange-50 px-2 py-1 rounded-full">
                                    <span className="material-symbols-rounded text-[14px] mr-1">pending</span>
                                    Pendiente
                                </span>
                            )}
                        </div>

                        {!isVerified && (
                            <div className="mt-3">
                                <p className="text-xs text-gray-500 dark:text-slate-400 transition-colors duration-200 mb-3">Tu cuenta no está verificada. Verifica tu correo para asegurar tu acceso.</p>
                                <button
                                    onClick={handleVerifyEmail}
                                    disabled={loading}
                                    className="w-full py-2 bg-blue-50 text-blue-600 font-medium rounded-xl text-sm hover:bg-blue-100 transition-colors disabled:opacity-50"
                                >
                                    Enviar correo de verificación
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Subscription Management Card */}
                    <SubscriptionCard onOpenPaywall={() => setShowPaywall(true)} />

                    {/* Security Card */}
                    <div className="bg-white dark:bg-slate-800 transition-colors duration-200 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 overflow-hidden">
                        <button
                            onClick={() => setIsSecurityOpen(!isSecurityOpen)}
                            className="w-full flex items-center justify-between p-4 text-left hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors duration-200"
                        >
                            <div className="flex items-center gap-2">
                                <div className="w-8 h-8 rounded-full bg-gray-50 dark:bg-slate-700 text-gray-600 dark:text-slate-300 flex items-center justify-center transition-colors duration-200">
                                    <span className="material-symbols-rounded text-[20px]">lock</span>
                                </div>
                                <h3 className="font-semibold text-gray-800 dark:text-zinc-100 transition-colors duration-200">Seguridad</h3>
                            </div>
                            <span className={`material-symbols-rounded text-gray-400 dark:text-slate-500 transition-transform duration-200 ${isSecurityOpen ? 'rotate-180' : ''}`}>
                                expand_more
                            </span>
                        </button>

                        {isSecurityOpen && (
                            <div className="px-4 pb-4 pt-1 border-t border-gray-50 dark:border-slate-700 animate-fade-in transition-colors duration-200">
                                <p className="text-xs text-gray-500 dark:text-slate-400 transition-colors duration-200 mb-4">
                                    {hasPasswordProvider
                                        ? 'Actualiza tu contraseña. Por seguridad, te pediremos la contraseña actual.'
                                        : 'Tu cuenta usa Google. Crea una contraseña para poder entrar también con correo electrónico.'}
                                </p>
                                <form onSubmit={handlePasswordChange} className="space-y-3">
                                    {hasPasswordProvider && (
                                        <div>
                                            <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 transition-colors duration-200 mb-1">Contraseña Actual</label>
                                            <input
                                                type="password"
                                                value={currentPassword}
                                                onChange={(e) => setCurrentPassword(e.target.value)}
                                                className="w-full px-3 py-2 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 dark:text-zinc-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary transition-colors duration-200"
                                                placeholder="••••••••"
                                                disabled={loading}
                                            />
                                        </div>
                                    )}
                                    <div>
                                        <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 transition-colors duration-200 mb-1">Nueva Contraseña</label>
                                        <input
                                            type="password"
                                            value={newPassword}
                                            onChange={(e) => setNewPassword(e.target.value)}
                                            className="w-full px-3 py-2 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 dark:text-zinc-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary transition-colors duration-200"
                                            placeholder="••••••••"
                                            disabled={loading}
                                        />
                                    </div>
                                    {!hasPasswordProvider && (
                                        <div>
                                            <label className="block text-xs font-medium text-gray-600 dark:text-slate-400 transition-colors duration-200 mb-1">Confirmar Contraseña</label>
                                            <input
                                                type="password"
                                                value={confirmPassword}
                                                onChange={(e) => setConfirmPassword(e.target.value)}
                                                className="w-full px-3 py-2 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 dark:text-zinc-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary transition-colors duration-200"
                                                placeholder="••••••••"
                                                disabled={loading}
                                            />
                                        </div>
                                    )}
                                    <button
                                        type="submit"
                                        disabled={loading || !newPassword || (hasPasswordProvider ? !currentPassword : !confirmPassword)}
                                        className="w-full py-2 bg-gray-900 text-white font-medium rounded-xl text-sm hover:bg-black transition-colors disabled:opacity-50 mt-2"
                                    >
                                        {hasPasswordProvider ? 'Cambiar Contraseña' : 'Crear Contraseña'}
                                    </button>
                                </form>
                            </div>
                        )}
                    </div>

                    <a href="/mcp/connect" className="flex items-center gap-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
                        <span aria-hidden="true" className="material-symbols-rounded rounded-full bg-indigo-50 p-2 text-indigo-600">hub</span>
                        <div className="flex-1">
                            <h3 className="font-semibold">Asistentes conectados</h3>
                            <p className="text-xs text-gray-500 dark:text-slate-300">Revisar permisos y revocar accesos MCP</p>
                        </div>
                        <span aria-hidden="true" className="material-symbols-rounded">chevron_right</span>
                    </a>

                    {/* Trust & Privacy Card */}
                    <Link
                        to="/security-privacy"
                        className="bg-white dark:bg-slate-800 transition-colors duration-200 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 p-4 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-slate-700/50"
                    >
                        <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-full bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-300 flex items-center justify-center transition-colors duration-200">
                                <span className="material-symbols-rounded text-[20px]">shield_lock</span>
                            </div>
                            <div>
                                <h3 className="font-semibold text-gray-800 dark:text-zinc-100 transition-colors duration-200">Seguridad y privacidad</h3>
                                <p className="text-xs text-gray-400 dark:text-slate-500 transition-colors duration-200">Datos, IA, descargas y eliminación</p>
                            </div>
                        </div>
                        <span className="material-symbols-rounded text-gray-300 dark:text-slate-600 transition-colors duration-200">chevron_right</span>
                    </Link>

                    {/* Help & Legal Card */}
                    <div className="bg-white dark:bg-slate-800 transition-colors duration-200 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 overflow-hidden">
                        <div className="flex items-center gap-2 p-4 pb-2">
                            <div className="w-8 h-8 rounded-full bg-indigo-50 dark:bg-indigo-900/30 text-indigo-500 flex items-center justify-center transition-colors duration-200">
                                <span className="material-symbols-rounded text-[20px]">help</span>
                            </div>
                            <h3 className="font-semibold text-gray-800 dark:text-zinc-100 transition-colors duration-200">Ayuda y Legal</h3>
                        </div>

                        <a
                            href={SUPPORT_MAILTO}
                            className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors duration-200"
                        >
                            <div className="flex items-center gap-3 text-gray-700 dark:text-slate-300 text-sm font-medium transition-colors duration-200">
                                <span className="material-symbols-rounded text-[18px] text-gray-400 dark:text-slate-500 transition-colors duration-200">mail</span>
                                Contactar Soporte
                            </div>
                            <span className="material-symbols-rounded text-gray-300 dark:text-slate-600 transition-colors duration-200 text-[18px]">chevron_right</span>
                        </a>

                        {legalLinks.map((item) => (
                            <Link
                                key={item.path}
                                to={item.path}
                                className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors duration-200 border-t border-gray-50 dark:border-slate-700"
                            >
                                <div className="flex items-center gap-3 text-gray-700 dark:text-slate-300 text-sm font-medium transition-colors duration-200">
                                    <span className="material-symbols-rounded text-[18px] text-gray-400 dark:text-slate-500 transition-colors duration-200">{item.icon}</span>
                                    {item.title}
                                </div>
                                <span className="material-symbols-rounded text-gray-300 dark:text-slate-600 transition-colors duration-200 text-[18px]">chevron_right</span>
                            </Link>
                        ))}
                    </div>

                    {/* Logout Card */}
                    <div className="bg-white dark:bg-slate-800 transition-colors duration-200 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 overflow-hidden mt-4">
                        <button
                            onClick={handleLogout}
                            className="w-full flex items-center justify-between p-4 text-left hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors duration-200 cursor-pointer"
                        >
                            <div className="flex items-center gap-3 text-red-500 dark:text-red-400 font-medium transition-colors duration-200">
                                <span className="material-symbols-rounded">logout</span>
                                Cerrar Sesión
                            </div>
                            <span className="material-symbols-rounded text-gray-300 dark:text-slate-600 transition-colors duration-200">chevron_right</span>
                        </button>
                    </div>

                    {/* Delete Account */}
                    <div className="mt-8 mb-4">
                        {!showDeleteConfirm ? (
                            <button
                                onClick={() => setShowDeleteConfirm(true)}
                                className="w-full py-2.5 text-xs text-red-400 hover:text-red-600 dark:hover:text-red-300 font-medium transition-colors flex items-center justify-center gap-1"
                            >
                                <span className="material-symbols-rounded text-[14px]">delete_forever</span>
                                Eliminar mi cuenta
                            </button>
                        ) : (
                            <div className="bg-red-50 dark:bg-red-900/20 rounded-2xl border border-red-200 dark:border-red-900/50 p-4 animate-fade-in transition-colors duration-200">
                                <p className="text-sm text-red-700 dark:text-red-400 font-semibold text-center mb-1 transition-colors duration-200">¿Eliminar tu cuenta?</p>
                                <p className="text-xs text-red-500 dark:text-red-400/80 text-center mb-4 transition-colors duration-200">
                                    Esta acción es permanente. Se borrarán tus datos financieros, avatar y cuenta de acceso. Primero verificaremos la cancelación de tu suscripción PayPal vinculada. No podrás recuperar los datos.
                                </p>
                                <Link
                                    to="/data-deletion"
                                    className="block text-center text-xs font-semibold text-red-600 dark:text-red-300 underline mb-4"
                                >
                                    Ver política de eliminación de datos
                                </Link>
                                <div className="flex gap-2">
                                    <button
                                        onClick={() => setShowDeleteConfirm(false)}
                                        disabled={isDeleting}
                                        className="flex-1 py-2 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700/50 text-gray-700 dark:text-slate-300 font-medium rounded-xl text-sm transition-colors duration-200 border border-gray-200 dark:border-slate-700 disabled:opacity-50"
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        onClick={handleDeleteAccount}
                                        disabled={isDeleting}
                                        className="flex-1 py-2 bg-red-500 hover:bg-red-600 text-white font-semibold rounded-xl text-sm transition-colors disabled:opacity-50 flex items-center justify-center gap-1"
                                    >
                                        {isDeleting ? (
                                            <>
                                                <span className="animate-spin material-symbols-rounded text-[14px]">progress_activity</span>
                                                Eliminando...
                                            </>
                                        ) : (
                                            'Sí, eliminar'
                                        )}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                </div>
            </div>

            <PaywallModal isOpen={showPaywall} onClose={() => setShowPaywall(false)} />
            <BottomNav />
        </div>
    );
}
