import { useState, useEffect } from 'react';
import { PlusCircle, LogIn, Clock, Film, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, formatTime } from '../utils/api';
import Navbar from '../components/Navbar';

export default function DashboardPage({ onEnterRoom }) {
  const { user } = useAuth();
  const [roomName, setRoomName] = useState('Friday Movie Night');
  const [joinInput, setJoinInput] = useState('');
  const [sessions, setSessions] = useState([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/rooms/history/recent')
      .then((res) => setSessions(res.data.sessions || []))
      .catch(() => {});
  }, []);

  const handleCreateRoom = async (e) => {
    e.preventDefault();
    setError('');
    setCreating(true);
    try {
      const res = await api.post('/rooms/create', { room_name: roomName });
      const { id, invite_token } = res.data.room;
      onEnterRoom(id, invite_token);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not create room');
    } finally {
      setCreating(false);
    }
  };

  const handleJoinRoom = (e) => {
    e.preventDefault();
    setError('');
    const raw = joinInput.trim();
    if (!raw) return;

    // Support pasting full invitation URL or "ROOMID?token=..."
    try {
      if (raw.startsWith('http')) {
        const url = new URL(raw);
        const parts = url.pathname.split('/').filter(Boolean);
        const rId = parts[parts.length - 1];
        const token = url.searchParams.get('token');
        onEnterRoom(rId, token);
        return;
      }
      if (raw.includes('?token=')) {
        const [rId, query] = raw.split('?token=');
        onEnterRoom(rId.trim(), query.trim());
        return;
      }
      onEnterRoom(raw.toUpperCase(), '');
    } catch {
      setError('Invalid room ID or invitation link');
    }
  };

  return (
    <div className="min-h-screen bg-[#09090f]">
      <Navbar onNavigateHome={() => {}} />

      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="mb-10">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-purple-500/30 bg-purple-500/10 px-3 py-1 text-xs font-medium text-purple-300">
            <Sparkles className="h-3.5 w-3.5" /> Ready for Movie Night
          </div>
          <h1 className="mt-3 text-3xl font-bold text-white sm:text-4xl">
            Welcome back, <span className="text-purple-400">{user?.username}</span>
          </h1>
          <p className="mt-1.5 text-sm text-zinc-400">
            Create a private screening room or paste your friend&apos;s invitation link.
          </p>
        </div>

        {error && (
          <div className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
            {error}
          </div>
        )}

        <div className="grid gap-6 md:grid-cols-2">
          {/* Create Room Card */}
          <form onSubmit={handleCreateRoom} className="glass-panel rounded-3xl p-6 sm:p-8">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl gradient-accent shadow-lg shadow-purple-600/25">
              <PlusCircle className="h-6 w-6 text-white" />
            </div>
            <h2 className="text-xl font-bold text-white">Create a Movie Room</h2>
            <p className="mt-1 text-sm text-zinc-400">
              Host a local movie from your computer and invite 1 friend.
            </p>

            <div className="mt-5">
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">Room Title</label>
              <input
                type="text"
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                maxLength={100}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white outline-none focus:border-purple-500"
              />
            </div>

            <button
              type="submit"
              disabled={creating}
              className="mt-5 w-full rounded-xl gradient-accent py-3 text-sm font-semibold text-white transition hover:opacity-95 disabled:opacity-50"
            >
              {creating ? 'Creating Room...' : 'Create Private Room'}
            </button>
          </form>

          {/* Join Room Card */}
          <form onSubmit={handleJoinRoom} className="glass-panel rounded-3xl p-6 sm:p-8">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-blue-500/30 bg-blue-600/20">
              <LogIn className="h-6 w-6 text-blue-400" />
            </div>
            <h2 className="text-xl font-bold text-white">Join Existing Room</h2>
            <p className="mt-1 text-sm text-zinc-400">
              Paste the invitation link shared by your friend.
            </p>

            <div className="mt-5">
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">Invitation Link or Room ID</label>
              <input
                type="text"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                placeholder="https://.../room/A1B2C3D4?token=..."
                required
                className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none focus:border-blue-500"
              />
            </div>

            <button
              type="submit"
              className="mt-5 w-full rounded-xl border border-blue-500/40 bg-blue-600/20 py-3 text-sm font-semibold text-blue-200 transition hover:bg-blue-600/30"
            >
              Join Movie Room
            </button>
          </form>
        </div>

        {/* Recently Watched Sessions */}
        <section className="mt-10">
          <div className="mb-4 flex items-center gap-2">
            <Clock className="h-4 w-4 text-purple-400" />
            <h2 className="text-lg font-semibold text-white">Recently Watched Sessions</h2>
          </div>

          {sessions.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center text-sm text-zinc-500">
              Your recent movie nights will appear here once you watch together.
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center gap-3.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-purple-600/20 text-purple-400">
                    <Film className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{s.movie_title}</p>
                    <p className="text-xs text-zinc-400">
                      With {s.partner_name} • {formatTime(s.duration_watched)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
