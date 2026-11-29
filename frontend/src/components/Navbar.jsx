import { Film, LogOut, Camera, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function Navbar({ onNavigateHome }) {
  const { user, logout, uploadAvatar } = useAuth();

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
    </header>
  );
}
