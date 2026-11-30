import { useState } from 'react';
import { Film, LogOut, Camera, Sparkles, HelpCircle, X, Keyboard, Subtitles, Languages, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function Navbar({ onNavigateHome }) {
  const { user, logout, uploadAvatar } = useAuth();
  const [showHelp, setShowHelp] = useState(false);

  const handleAvatarChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await uploadAvatar(file);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to update avatar');
    }
  };

  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#09090f]/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
        <button
          onClick={onNavigateHome}
          className="flex items-center gap-2.5 text-left transition hover:opacity-90"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-xl gradient-accent shadow-lg shadow-purple-600/30">
            <Film className="h-5 w-5 text-white" />
          </div>
          <div>
            <span className="text-lg font-bold tracking-tight text-white">
              Watch <span className="text-purple-400">Together</span>
            </span>
            <p className="hidden text-[11px] text-zinc-400 sm:block">P2P Real-Time Cinema</p>
          </div>
        </button>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowHelp(true)}
            className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-2 text-xs font-medium text-zinc-300 transition hover:bg-white/10 hover:text-white"
            title="Help & Keyboard Shortcuts"
          >
            <HelpCircle className="h-4 w-4 text-purple-400" />
            <span className="hidden sm:inline">Help</span>
          </button>

          {user && (
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2.5 rounded-full border border-white/10 bg-white/5 py-1 pl-1.5 pr-3">
                <label className="group relative cursor-pointer" title="Change profile picture">
                  <img
                    src={user.avatar_url || `https://api.dicebear.com/7.x/avataaars/svg?seed=${user.username}`}
                    alt={user.username}
                    className="h-8 w-8 rounded-full object-cover ring-2 ring-purple-500/50"
                  />
                  <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/60 opacity-0 transition group-hover:opacity-100">
                    <Camera className="h-3.5 w-3.5 text-white" />
                  </span>
                  <input type="file" accept="image/*" className="hidden" onChange={handleAvatarChange} />
                </label>
                <div className="leading-tight">
                  <div className="flex items-center gap-1.5 text-sm font-medium text-white">
                    {user.username}
                    {user.is_guest && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">
                        <Sparkles className="h-2.5 w-2.5" /> Guest
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                onClick={logout}
                className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
                title="Log out"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {showHelp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="glass-panel w-full max-w-lg rounded-3xl p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">How Watch Together Works</h2>
              <button
                type="button"
                onClick={() => setShowHelp(false)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs text-zinc-300">
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5">
                <p className="mb-1.5 flex items-center gap-1.5 font-semibold text-white">
                  <ShieldCheck className="h-4 w-4 text-purple-400" /> Quick 3-Step Guide
                </p>
                <ol className="list-inside list-decimal space-y-1 text-zinc-400">
                  <li>Host creates a private room and clicks <strong className="text-zinc-200">Copy Invite Link</strong>.</li>
                  <li>Host picks any movie (<strong className="text-zinc-200">MP4, WebM, MKV, AVI, MOV</strong>) from their computer.</li>
                  <li>Friend opens the link—playback, speed, chat, and reactions stay in sync!</li>
                </ol>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5">
                  <p className="mb-1.5 flex items-center gap-1.5 font-semibold text-white">
                    <Keyboard className="h-4 w-4 text-blue-400" /> Shortcuts
                  </p>
                  <ul className="space-y-1 text-zinc-400">
                    <li><code className="text-zinc-200">Space / K</code> — Play / Pause</li>
                    <li><code className="text-zinc-200">← / →</code> — Skip ±10s</li>
                    <li><code className="text-zinc-200">F</code> — Fullscreen</li>
                    <li><code className="text-zinc-200">M</code> — Mute / Unmute</li>
                  </ul>
                </div>

                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5">
                  <p className="mb-1.5 flex items-center gap-1.5 font-semibold text-white">
                    <Languages className="h-4 w-4 text-emerald-400" /> Audio & Subtitles
                  </p>
                  <ul className="space-y-1 text-zinc-400">
                    <li>Use <strong className="text-zinc-200">Audio</strong> to switch multi-language tracks (Tamil, Telugu, Hindi, English).</li>
                    <li className="flex items-start gap-1">
                      <Subtitles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-300" />
                      <span>Load <code className="text-zinc-200">.srt</code> or <code className="text-zinc-200">.vtt</code> subtitles anytime.</span>
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
