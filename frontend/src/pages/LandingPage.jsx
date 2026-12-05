import { useState } from 'react';
import { Film, Play, Users, ShieldCheck, Zap, Sparkles, ArrowRight, ArrowLeft, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, getApiErrorMessage } from '../utils/api';

export default function LandingPage({ pendingJoinInfo, onAuthenticated }) {
  const { login, register, joinAsGuest } = useAuth();
  const [mode, setMode] = useState('guest'); // 'guest' | 'login' | 'register' | 'forgot'
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [resetStep, setResetStep] = useState(1);
  const [infoMsg, setInfoMsg] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const focusAuth = (nextMode) => {
    if (nextMode) setMode(nextMode);
    document.getElementById('auth-card')?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setInfoMsg('');
    setSubmitting(true);
    try {
      if (mode === 'guest') {
        await joinAsGuest(username);
        onAuthenticated?.();
      } else if (mode === 'login') {
        await login(email, password);
        onAuthenticated?.();
      } else if (mode === 'register') {
        await register(username, email, password);
        onAuthenticated?.();
      } else if (mode === 'forgot') {
        if (resetStep === 1) {
          const res = await api.post('/auth/forgot-password', { email });
          setInfoMsg(
            res.data.emailSent
              ? res.data.message
              : `${res.data.message} ${res.data.resetCode}`
          );
          setResetStep(2);
        } else {
          await api.post('/auth/reset-password', { email, code: resetCode, newPassword: password });
          setMode('login');
          setResetStep(1);
          setResetCode('');
          setPassword('');
          setInfoMsg('Password reset successfully! Please log in.');
        }
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Authentication failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#09090f]">
      {/* Ambient background glow */}
      <div className="pointer-events-none absolute -left-40 -top-40 h-96 w-96 rounded-full bg-purple-600/20 blur-[120px]" />
      <div className="pointer-events-none absolute -bottom-40 -right-40 h-96 w-96 rounded-full bg-blue-600/20 blur-[120px]" />

      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:py-14">
        {/* Top bar */}
        <div className="mb-12 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl gradient-accent shadow-lg shadow-purple-600/30">
              <Film className="h-6 w-6 text-white" />
            </div>
            <span className="text-xl font-bold tracking-tight text-white">
              Watch <span className="text-purple-400">Together</span>
            </span>
          </div>
          <div className="hidden items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs text-zinc-300 sm:flex">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            Direct P2P WebRTC Streaming
          </div>
        </div>

        <div className="grid items-center gap-12 lg:grid-cols-12">
          {/* Hero Left */}
          <div className="lg:col-span-7">
            {pendingJoinInfo && (
              <div className="mb-6 inline-flex items-center gap-2 rounded-xl border border-purple-500/40 bg-purple-500/15 px-4 py-2 text-sm text-purple-200">
                <Sparkles className="h-4 w-4 text-purple-400" />
                You were invited to join Room <strong className="font-mono">{pendingJoinInfo.roomId}</strong>. Sign in or
                continue as guest below!
              </div>
            )}

            <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-5xl lg:text-6xl">
              Stream local movies with your friend in{' '}
              <span className="bg-gradient-to-r from-purple-400 via-violet-400 to-blue-400 bg-clip-text text-transparent">
                real time.
              </span>
            </h1>

            <p className="mt-5 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
              Pick any MP4, MKV, WebM, MOV, or AVI movie stored on your computer, share a private room link, and watch
              together in perfect sync—no cloud storage uploads, no waiting for downloads.
            </p>

            <div className="mt-8 flex flex-wrap gap-4">
              <button
                onClick={() => focusAuth('guest')}
                className="inline-flex items-center gap-2 rounded-xl gradient-accent px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-purple-600/30 transition hover:opacity-95"
              >
                <Play className="h-4 w-4 fill-current" /> Quick Start
              </button>
              <button
                onClick={() => focusAuth('login')}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-6 py-3.5 text-sm font-semibold text-white transition hover:bg-white/10"
              >
                Sign In <ArrowRight className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-12 grid gap-4 sm:grid-cols-3">
              {[
                { icon: Zap, title: 'Zero Server Storage', desc: 'Streams peer-to-peer directly from host PC.' },
                { icon: Users, title: 'Private 1-on-1', desc: 'Strictly 2 participants per private room.' },
                { icon: ShieldCheck, title: 'Adaptive Sync', desc: 'Auto-pauses & adapts bitrate if partner buffers.' }
              ].map((item) => (
                <div key={item.title} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <item.icon className="mb-2.5 h-5 w-5 text-purple-400" />
                  <h3 className="text-sm font-semibold text-white">{item.title}</h3>
                  <p className="mt-1 text-xs text-zinc-400">{item.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Auth Card Right */}
          <div id="auth-card" className="lg:col-span-5">
            <div className="glass-panel rounded-3xl p-6 shadow-2xl sm:p-8">
              <div className="mb-6 grid grid-cols-3 gap-1.5 rounded-xl bg-black/40 p-1">
                {[
                  { id: 'guest', label: 'Quick Guest' },
                  { id: 'login', label: 'Log In' },
                  { id: 'register', label: 'Sign Up' }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setMode(tab.id);
                      setError('');
                      setInfoMsg('');
                      setResetStep(1);
                    }}
                    className={`rounded-lg py-2 text-xs font-semibold transition ${
                      mode === tab.id ? 'gradient-accent text-white shadow' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === 'forgot' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setResetStep(1);
                      setError('');
                      setInfoMsg('');
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-purple-300 hover:text-purple-200"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> Back to Log In
                  </button>
                )}

                {(mode === 'guest' || mode === 'register') && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                      {mode === 'guest' ? 'Display Name (optional)' : 'Username'}
                    </label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      required={mode === 'register'}
                      maxLength={50}
                      placeholder={mode === 'guest' ? 'e.g. Alex' : 'Choose a username'}
                      className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none focus:border-purple-500"
                    />
                  </div>
                )}

                {mode !== 'guest' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">Email</label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      disabled={mode === 'forgot' && resetStep === 2}
                      placeholder="you@example.com"
                      className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none focus:border-purple-500 disabled:opacity-60"
                    />
                  </div>
                )}

                {mode === 'forgot' && resetStep === 2 && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">6-Digit Reset Code</label>
                    <input
                      type="text"
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value)}
                      required
                      maxLength={6}
                      placeholder="123456"
                      className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 font-mono text-sm tracking-widest text-white placeholder-zinc-500 outline-none focus:border-purple-500"
                    />
                  </div>
                )}

                {(mode === 'login' || mode === 'register' || (mode === 'forgot' && resetStep === 2)) && (
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label className="text-xs font-medium text-zinc-300">
                        {mode === 'forgot' ? 'New Password' : 'Password'}
                      </label>
                      {mode === 'login' && (
                        <button
                          type="button"
                          onClick={() => {
                            setMode('forgot');
                            setResetStep(1);
                            setError('');
                            setInfoMsg('');
                          }}
                          className="text-xs font-medium text-purple-400 hover:text-purple-300"
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        minLength={6}
                        placeholder="••••••••"
                        className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 pr-10 text-sm text-white placeholder-zinc-500 outline-none focus:border-purple-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((s) => !s)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {infoMsg && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
                    {infoMsg}
                  </div>
                )}

                {error && (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-xl gradient-accent py-3 text-sm font-semibold text-white shadow-lg shadow-purple-600/25 transition hover:opacity-95 disabled:opacity-50"
                >
                  {submitting
                    ? 'Please wait...'
                    : mode === 'guest'
                    ? 'Continue as Guest'
                    : mode === 'login'
                    ? 'Log In'
                    : mode === 'register'
                    ? 'Create Account'
                    : resetStep === 1
                    ? 'Send Reset Code'
                    : 'Reset Password'}
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
